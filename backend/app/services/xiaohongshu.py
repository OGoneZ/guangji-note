"""Read a public Xiaohongshu share page and localise its media in one job."""

from __future__ import annotations

from dataclasses import dataclass
import json
from pathlib import Path
import re
import shutil
import subprocess
from time import monotonic
from urllib.parse import urljoin, urlsplit, urlunsplit

from PIL import Image
import requests
from yt_dlp.utils import js_to_json

from app.services import archive_service, article_service, storage
from app.services.ingestion_service import XHS_NOTE_HOSTS, XHS_NOTE_PATH, XHS_SHORT_HOSTS
from app.services.processing_progress import report

SITE = "https://www.xiaohongshu.com/"
MOBILE = (
    "Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 "
    "(KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1"
)
DESKTOP = (
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
)
STATE = re.compile(r"window\.__INITIAL_STATE__\s*=\s*(.*?)</script\s*>", re.S)
PAGE_BYTES = 4 * 1024 * 1024
VIDEO_BYTES = 512 * 1024 * 1024
PLATFORM = "xiaohongshu"
IMAGE_SUFFIX = {"JPEG": ".jpg", "PNG": ".png", "GIF": ".gif", "WEBP": ".webp", "AVIF": ".avif"}


@dataclass
class Note:
    note_id: str
    data: dict

    @property
    def kind(self) -> str:
        return "video" if self.data["type"] == "video" else "article"

    @property
    def description(self) -> str:
        return _string(self.data.get("desc"))

    @property
    def title(self) -> str:
        return _string(self.data.get("title")) or self.description[:60] or "小红书笔记"

    @property
    def author(self) -> str:
        user = _object(self.data.get("user"))
        return _string(user.get("nickname") or user.get("nickName"))


def _object(value) -> dict:
    return value if isinstance(value, dict) else {}


def _objects(value) -> list[dict]:
    return [entry for entry in value if isinstance(entry, dict)] if isinstance(value, list) else []


def _string(value) -> str:
    return value.strip() if isinstance(value, str) else ""


def _access_error() -> article_service.ArticleError:
    return article_service.ArticleError(
        "xhs_access_restricted", "暂时无法读取这篇小红书笔记，请从小红书重新复制分享链接后重试", retryable=True
    )


def _target(url: str, *, media: bool = False) -> str:
    parsed = urlsplit(url)
    host = parsed.hostname or ""
    allowed = host.endswith(".xhscdn.com") if media else host in XHS_NOTE_HOSTS | XHS_SHORT_HOSTS
    if not allowed or parsed.scheme not in ("http", "https") or parsed.username is not None or (
        parsed.password is not None or parsed.port not in (None, 80, 443)
    ):
        raise article_service.ArticleError("xhs_invalid_target", "小红书链接跳转到了不支持的地址")
    result = urlunsplit(("https", host, parsed.path or "/", parsed.query, ""))
    article_service._assert_public_host(result)
    return result


def _open(session: requests.Session, url: str, *, agent: str = MOBILE, media: bool = False):
    for _ in range(5):
        url = _target(url, media=media)
        response = session.get(
            url, headers={"User-Agent": agent, "Referer": SITE},
            timeout=(5, 15), allow_redirects=False, stream=True,
        )
        if not response.is_redirect:
            return response, url
        with response:
            url = urljoin(url, response.headers["Location"])
        if not media and urlsplit(url).path.startswith(("/login", "/404", "/website-login", "/captcha")):
            raise _access_error()
    raise article_service.ArticleError("xhs_redirect_limit", "小红书链接跳转次数过多", retryable=True)


def _read(response: requests.Response, limit: int) -> bytes:
    result = bytearray()
    for chunk in response.iter_content(65536):
        result.extend(chunk)
        if len(result) > limit:
            raise article_service.ArticleError("xhs_resource_too_large", "小红书资源超过大小限制")
    return bytes(result)


def extract_note(html: str, note_id: str) -> Note | None:
    match = STATE.search(html)
    if not match:
        return None
    try:
        state = _object(json.loads(js_to_json(match[1].strip().rstrip(";"))))
    except ValueError:
        return None
    mobile = _object(_object(state.get("noteData")).get("data")).get("noteData")
    detail_map = _object(_object(state.get("note")).get("noteDetailMap"))
    desktop = _object(detail_map.get(note_id)).get("note")
    for candidate in (mobile, desktop):
        data = _object(candidate)
        if (data.get("noteId") or data.get("id")) == note_id and data.get("type") in ("normal", "video"):
            return Note(note_id, data)
    return None


def fetch_note(session: requests.Session, url: str) -> Note:
    try:
        for agent in (MOBILE, DESKTOP):
            response, final = _open(session, url, agent=agent)
            with response:
                path = urlsplit(final).path
                if response.status_code in (401, 403, 404, 429) or path in ("/", "/explore"):
                    raise _access_error()
                match = XHS_NOTE_PATH.fullmatch(path)
                if not match:
                    raise article_service.ArticleError("xhs_not_a_note", "请分享单篇小红书笔记链接")
                response.raise_for_status()
                note = extract_note(_read(response, PAGE_BYTES).decode("utf-8", errors="replace"), match[1])
            if note:
                return note
        raise _access_error()
    except (requests.RequestException, ValueError) as exc:
        raise article_service.ArticleError("xhs_fetch_failed", "读取小红书笔记失败，请稍后重试", retryable=True) from exc


def _urls(*values):
    return list(dict.fromkeys(value for value in values if isinstance(value, str) and value))


def _image_urls(image: dict) -> list[str]:
    file_id = _string(image.get("fileId"))
    original = (
        f"https://sns-img-qc.xhscdn.com/{file_id}?imageView2/2/w/1920/format/jpg"
        if re.fullmatch(r"[A-Za-z0-9_/-]+", file_id) and not file_id.startswith("/") else ""
    )
    return _urls(original, image.get("urlDefault"), image.get("url"),
                 *[item.get("url") for item in _objects(image.get("infoList"))], image.get("urlPre"))


def _stream_candidates(media: dict, max_height: int | None = None):
    streams = _object(media.get("stream"))
    seen = set()
    for codec in ("h264", "h265", "av1"):
        formats = _objects(streams.get(codec))
        formats.sort(key=lambda f: _height(f), reverse=True)
        for stream in formats:
            if max_height and _height(stream) > max_height:
                continue
            backups = stream.get("backupUrls")
            for url in _urls(stream.get("masterUrl"), *(backups if isinstance(backups, list) else [])):
                if url not in seen:
                    seen.add(url)
                    yield url


def _duration(media: dict) -> float | None:
    for formats in _object(media.get("stream")).values():
        for stream in _objects(formats):
            milliseconds = stream.get("duration")
            if isinstance(milliseconds, (int, float)) and milliseconds > 0:
                return milliseconds / 1000
    return None


def _height(stream: dict) -> int:
    dimensions = [stream.get(key) for key in ("width", "height")]
    numbers = [value for value in dimensions if isinstance(value, int) and value > 0]
    return min(numbers, default=0)


def _download(session, url: str, path: Path, kind: str, limit: int, cancelled, *, progress=False) -> bool:
    try:
        response, _ = _open(session, urljoin(SITE, url), media=True)
        with response, path.open("wb") as file:
            declared = response.headers.get("Content-Length", "")
            if declared.isdigit() and int(declared) > limit:
                return False
            if response.status_code != 200 or not response.headers.get("Content-Type", "").startswith(
                (kind + "/", "application/octet-stream")
            ):
                return False
            next_check = monotonic()
            for chunk in response.iter_content(256 * 1024):
                file.write(chunk)
                size = file.tell()
                if size > limit:
                    return False
                now = monotonic()
                if now >= next_check:
                    if cancelled():
                        return False
                    if progress:
                        report("downloading", downloaded_bytes=size,
                               total_bytes=int(declared) if declared.isdigit() else None)
                    next_check = now + 1
            return file.tell() > 0 and (not declared.isdigit() or int(declared) == file.tell())
    except (requests.RequestException, article_service.ArticleError, ValueError):
        return False


def _store_resource(item_id: str, path: Path, extension: str) -> str:
    folder = storage.item_dir(item_id) / "article" / "resources"
    folder.mkdir(parents=True, exist_ok=True)
    name = f"{archive_service.sha256_of(path)[:24]}{extension}"
    target = folder / name
    if not target.exists():
        staging = target.with_suffix(".part")
        with path.open("rb") as source, staging.open("wb") as output:
            shutil.copyfileobj(source, output)
        staging.replace(target)
    return f"/api/library/items/{item_id}/resources/{name}"


def archive_article(session, note: Note, item_id: str, scratch: Path, cancelled):
    blocks = [
        {"id": f"p-{index}", "type": "paragraph", "text": line}
        for index, line in enumerate(note.description.splitlines(), 1) if line.strip()
    ]
    resources = {}
    images = _objects(note.data.get("imageList"))
    target = scratch / "resource"
    for index, image in enumerate(images, 1):
        if cancelled():
            break
        slot = f"image-{index}"
        for url in _image_urls(image):
            if not _download(session, url, target, "image", article_service.MAX_IMAGE_BYTES, cancelled):
                continue
            try:
                with Image.open(target) as file:
                    extension = IMAGE_SUFFIX.get(file.format)
                    file.verify()
            except (OSError, SyntaxError, ValueError, Image.DecompressionBombError):
                continue
            if extension:
                resources[slot] = _store_resource(item_id, target, extension)
                break
        if slot not in resources:
            continue
        block = {"id": slot, "slot": slot, "type": "image", "text": ""}
        if image.get("livePhoto"):
            for url in _stream_candidates(image):
                if _download(session, url, target, "video", 32 * 1024 * 1024, cancelled):
                    try:
                        archive_service.probe_media(target, allow_silent=True)
                    except archive_service.ArchiveError:
                        continue
                    block["live_src"] = _store_resource(item_id, target, ".mp4")
                    break
        blocks.append(block)
    if not cancelled() and ((images and not resources) or not blocks):
        raise article_service.ArticleError("xhs_images_unavailable", "没有取得可归档的小红书图文", retryable=True)
    article = article_service.Extracted(note.title, note.author, "小红书", blocks)
    extra = {"kind": "short" if note.description else "image_only", "images_expected": len(images)}
    return article, extra, resources


def download_video(session, note: Note, scratch: Path, max_height: int | None, cancelled):
    video = _object(note.data.get("video"))
    origin = _string(_object(video.get("consumer")).get("originVideoKey"))
    media_info = _object(video.get("media"))
    expected_duration = _duration(media_info)
    candidates = list(_stream_candidates(media_info, max_height))[:9]
    if origin:
        candidates.append(origin if origin.startswith(("https://", "http://")) else
                          f"https://sns-video-bd.xhscdn.com/{origin.lstrip('/')}")
    target = scratch / "candidate.mp4"
    output = scratch / "video.mp4"
    for url in dict.fromkeys(candidates[:10]):
        if cancelled():
            return None
        if not _download(session, url, target, "video", VIDEO_BYTES, cancelled, progress=True):
            continue
        report("verifying", message="正在校验小红书视频")
        try:
            media = archive_service.probe_media(target, allow_silent=True)
            if max_height and _height(media) > max_height:
                continue
            if media["video_codec"] != "h264" or media["audio_codec"] not in (None, "aac"):
                result = subprocess.run(
                    ["ffmpeg", "-nostdin", "-v", "error", "-y", "-i", str(target),
                     "-map", "0:v:0", "-map", "0:a:0?", "-c:v", "libx264", "-pix_fmt", "yuv420p",
                     "-c:a", "aac", "-movflags", "+faststart", str(output)],
                    capture_output=True, timeout=900,
                )
                if result.returncode:
                    continue
            else:
                target.replace(output)
            return output, archive_service.validate_media(output, expected_duration, allow_silent=True)
        except (archive_service.ArchiveError, OSError, subprocess.TimeoutExpired):
            continue
    if cancelled():
        return None
    raise archive_service.ArchiveError("xhs_video_unavailable", "未取得可播放的小红书视频，请稍后重试")
