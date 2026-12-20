"""Download, verify and publish a complete local copy of a video.

The promise to the user is narrow and strict: an item is marked ``ready`` only
after a full, decodable file with both tracks is on disk and recorded in the
manifest. A partial or preview-only download must fail loudly instead.
"""

from __future__ import annotations

from datetime import datetime, timezone
import json
import math
import os
from pathlib import Path
import shutil
import subprocess
from urllib.parse import urlparse

import ffmpeg
import yt_dlp

from app.downloaders import douyin_share
from app.downloaders.base import YDL_RETRY_OPTS
from app.downloaders.bilibili_archive import BilibiliArchiveDL
from app.downloaders.shared_audio import SharedAudioDL
from app.services import storage
from app.services.processing_progress import report
from app.services.cookie_manager import CookieConfigManager

ARCHIVABLE_PLATFORMS = {"bilibili", "youtube", "douyin", "kuaishou"}
REFERERS = {
    "bilibili": "https://www.bilibili.com",
    "youtube": "https://www.youtube.com",
    "douyin": "https://www.douyin.com",
    "kuaishou": "https://www.kuaishou.com",
}


class ArchiveError(Exception):
    def __init__(self, code: str, message: str, retryable: bool = True):
        super().__init__(message)
        self.code = code
        self.message = message
        self.retryable = retryable


def ensure_archivable(platform: str) -> None:
    if platform not in ARCHIVABLE_PLATFORMS:
        raise ArchiveError(
            "source_unsupported",
            "这个来源暂不支持自动归档，收藏与笔记仍然可用",
            retryable=False,
        )


def _ydl_options(platform: str, output_dir: Path, max_height: int | None = None) -> dict:
    max_height = max_height or storage.archive_max_height()
    height = f"[height<={max_height}]"
    options = {
        **YDL_RETRY_OPTS,
        "format": (
            f"bestvideo{height}[vcodec^=avc1][ext=mp4]+bestaudio[ext=m4a]/"
            f"best{height}[ext=mp4]/bestvideo{height}+bestaudio/best{height}"
        ),
        "outtmpl": str(output_dir / "video.%(ext)s"),
        "merge_output_format": "mp4",
        "noplaylist": True,
        "skip_unavailable_fragments": False,
        "quiet": True,
        "noprogress": True,
    }
    if platform in REFERERS:
        options["http_headers"] = {"Referer": REFERERS[platform]}

    cookie = CookieConfigManager().get(platform)
    if cookie:
        cookie_file = output_dir / "cookies.txt"
        domain = "." + urlparse(REFERERS[platform]).hostname.removeprefix("www.")
        lines = ["# Netscape HTTP Cookie File\n"]
        for pair in cookie.split(";"):
            if not pair.strip():
                continue
            name, separator, value = pair.strip().partition("=")
            if not separator or not name or any(c in name + value for c in "\r\n\t"):
                raise ArchiveError("cookie_invalid", "Cookie 格式无效，请重新从浏览器复制", retryable=False)
            lines.append(f"{domain}\tTRUE\t/\tFALSE\t0\t{name}\t{value}\n")
        with os.fdopen(os.open(cookie_file, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600), "w") as handle:
            os.chmod(cookie_file, 0o600)
            handle.writelines(lines)
        options["cookiefile"] = str(cookie_file)
    return options


def source_metadata(info: dict) -> dict:
    return {"title": info.get("title") or "", "author": info.get("uploader") or info.get("channel") or "",
            "duration": info.get("duration"), "excerpt": (info.get("description") or "")[:180]}


def fetch_metadata(platform: str, url: str, output_dir: Path) -> dict:
    if platform == "douyin":
        try:
            video = douyin_share.resolve(url)
        except douyin_share.ShareError as exc:
            raise ArchiveError("douyin_share_failed", str(exc)) from exc
        if video:
            return video.metadata
    output_dir.mkdir(parents=True, exist_ok=True)
    options = _ydl_options(platform, output_dir)
    options.update(skip_download=True, socket_timeout=15, retries=1, extractor_retries=1)
    with yt_dlp.YoutubeDL(options) as ydl:
        return source_metadata(ydl.extract_info(url, download=False))


def _download_progress(output_dir: Path):
    def update(event):
        info = event.get("info_dict") or {}
        metadata = source_metadata(info)
        if metadata["title"]:
            (output_dir / "source.json").write_text(json.dumps(metadata, ensure_ascii=False), encoding="utf-8")
        downloaded = event.get("downloaded_bytes") or 0
        total = event.get("total_bytes") or event.get("total_bytes_estimate")
        message = ("正在下载音轨" if info.get("vcodec") == "none" else
                   "正在下载视频画面" if info.get("acodec") == "none" else "正在下载音视频文件")
        report("downloading", downloaded_bytes=downloaded, total_bytes=total,
               percent=round(min(100, 100 * downloaded / total), 1) if total else None,
               speed=event.get("speed"), eta=event.get("eta"),
               format_id=info.get("format_id"), cdn=urlparse(info.get("url") or "").hostname,
               download_finished=event.get("status") == "finished",
               message=message, metadata=metadata)
    return update


def _postprocess_progress(event):
    if event.get("status") == "started" and event.get("postprocessor") == "Merger":
        report("merging", message="正在合并音视频")


def _download_douyin(url: str, output_dir: Path, *, audio_only: bool = False,
                     max_height: int | None = None) -> Path | None:
    """A public share has one muxed stream. Keep only audio for ASR-only jobs."""
    source = output_dir / "share.mp4"
    try:
        report("reading_metadata", message="正在读取抖音分享页")
        video = douyin_share.resolve(url)
        if video is None:
            return None
        report("downloading", message="正在下载抖音分享视频", metadata=video.metadata)
        douyin_share.download(video, source)
    except douyin_share.ShareError as exc:
        raise ArchiveError("douyin_share_failed", str(exc)) from exc

    media = probe_media(source)
    if audio_only:
        target = output_dir / "audio.m4a"
        report("extracting_audio", message="正在提取抖音视频音轨")
        args = ["-map", "0:a:0", "-c:a", "copy" if media["audio_codec"] == "aac" else "aac"]
    else:
        target = output_dir / "video.mp4"
        metadata = dict(video.metadata)
        if urlparse(video.url).path.rstrip("/") == "/aweme/v1/playwm":
            metadata["douyin_watermarked"] = True
        (output_dir / "source.json").write_text(json.dumps(metadata, ensure_ascii=False), encoding="utf-8")
        # A portrait 1080p recording is 1080x1920. Limit the short edge as for Xiaohongshu.
        width, height = media["width"], media["height"]
        limit = max_height or storage.archive_max_height()
        resize = min(width, height) > limit
        if not resize and media["video_codec"] == "h264" and media["audio_codec"] == "aac":
            return source.replace(target)
        report("merging", message="正在转换抖音视频格式")
        args = ["-map", "0:v:0", "-map", "0:a:0", "-c:v", "libx264", "-pix_fmt", "yuv420p",
                "-c:a", "aac", "-movflags", "+faststart"]
        if resize:
            args += ["-vf", f"scale={limit}:-2" if width < height else f"scale=-2:{limit}"]
    try:
        subprocess.run(["ffmpeg", "-nostdin", "-v", "error", "-xerror", "-y", "-i", str(source),
                        *args, str(target)], capture_output=True, check=True, timeout=1800)
    except (OSError, subprocess.SubprocessError) as exc:
        raise ArchiveError("douyin_convert_failed", "无法转换抖音分享视频或提取音轨") from exc
    return target


def download_media(platform: str, url: str, output_dir: Path, max_height: int | None = None,
                   *, item_id: str | None = None) -> Path:
    output_dir.mkdir(parents=True, exist_ok=True)
    if platform == "douyin" and (video := _download_douyin(url, output_dir, max_height=max_height)):
        return video
    try:
        options = _ydl_options(platform, output_dir, max_height)
        if item_id:
            options["_shared_audio_dir"] = storage.item_dir(item_id) / "audio_cache"
        options["progress_hooks"] = [_download_progress(output_dir)]
        options["postprocessor_hooks"] = [_postprocess_progress]
        downloader = BilibiliArchiveDL if platform == "bilibili" else SharedAudioDL
        with downloader(options) as ydl:
            info = ydl.extract_info(url, download=True)
            metadata = source_metadata(info)
            (output_dir / "source.json").write_text(json.dumps(metadata, ensure_ascii=False), encoding="utf-8")
    except Exception as exc:  # yt-dlp raises DownloadError and friends
        if platform == "douyin":
            raise ArchiveError("douyin_unavailable", "抖音分享页和详情接口均未能取得视频，请检查原链接是否可播放") from exc
        raise ArchiveError("download_failed", f"下载原始内容失败：{exc}", retryable=True) from exc

    video = output_dir / "video.mp4"
    if not video.is_file() or video.stat().st_size == 0:
        raise ArchiveError("download_incomplete", "下载没有生成完整的 mp4 文件", retryable=True)
    return video


def download_audio(platform: str, url: str, output_dir: Path, *, item_id: str | None = None) -> Path:
    """Fetch only the audio needed for ASR, without requiring an archive."""
    ensure_archivable(platform)
    output_dir.mkdir(parents=True, exist_ok=True)
    if platform == "douyin" and (audio := _download_douyin(url, output_dir, audio_only=True)):
        return audio
    options = _ydl_options(platform, output_dir)
    if item_id:
        options["_shared_audio_dir"] = storage.item_dir(item_id) / "audio_cache"
    options.update(format="bestaudio[ext=m4a]/bestaudio/best", outtmpl=str(output_dir / "audio.%(ext)s"),
                   progress_hooks=[_download_progress(output_dir)])
    try:
        with SharedAudioDL(options) as ydl:
            info = ydl.extract_info(url, download=True)
            audio = Path(ydl.prepare_filename(info))
    except Exception as exc:
        raise ArchiveError("audio_download_failed", "下载转写所需音轨失败", retryable=True) from exc
    if not audio.is_file() or audio.stat().st_size == 0:
        raise ArchiveError("audio_download_incomplete", "未能取得完整音轨", retryable=True)
    return audio


def probe_media(path: Path, *, allow_silent: bool = False) -> dict:
    try:
        info = ffmpeg.probe(str(path))
    except Exception as exc:
        raise ArchiveError("media_unreadable", f"无法读取归档媒体：{exc}", retryable=True) from exc

    streams = info.get("streams", [])
    video = next((s for s in streams if s.get("codec_type") == "video"), None)
    audio = next((s for s in streams if s.get("codec_type") == "audio"), None)
    if video is None:
        raise ArchiveError("media_no_video", "归档文件缺少视频轨道", retryable=True)
    if audio is None and not allow_silent:
        raise ArchiveError("media_no_audio", "归档文件缺少音轨，不是完整视频", retryable=True)

    try:
        duration = float(info["format"]["duration"])
    except (KeyError, TypeError, ValueError):
        raise ArchiveError("media_duration_unknown", "无法确认归档时长", retryable=True)

    return {
        "duration": duration,
        "width": video.get("width"),
        "height": video.get("height"),
        "video_codec": video.get("codec_name"),
        "audio_codec": audio.get("codec_name") if audio else None,
        "bytes": path.stat().st_size,
    }


def validate_media(path: Path, expected_duration: float | None, *, allow_silent: bool = False,
                   douyin_watermarked: bool = False) -> dict:
    media = probe_media(path, allow_silent=True) if allow_silent else probe_media(path)
    if not math.isfinite(media["duration"]) or media["duration"] <= 0:
        raise ArchiveError("media_duration_invalid", "归档时长为 0，可能是空文件", retryable=True)

    if expected_duration is not None:
        if not math.isfinite(float(expected_duration)) or float(expected_duration) <= 0:
            raise ArchiveError("media_duration_invalid", "原内容时长无效", retryable=True)
        tolerance = max(2.0, float(expected_duration) * 0.01)
        delta = media["duration"] - float(expected_duration)
        # Douyin's watermarked share MP4 can append a three-second creator card
        # beyond the advertised duration. Never widen the tolerance for short files.
        has_outro = douyin_watermarked and 2.5 <= delta <= 3.5
        if abs(delta) > tolerance and not has_outro:
            message = "归档时长与原内容不符，可能只下载到预览片段"
            if douyin_watermarked:
                message = f"抖音视频时长（{media['duration']:.2f} 秒）与原内容（{float(expected_duration):.2f} 秒）不符"
            raise ArchiveError(
                "media_duration_mismatch",
                message,
                retryable=True,
            )
    # ffprobe can read the complete duration from an MP4 header even when half
    # the media packets are missing. Decode both tracks before promising ready.
    try:
        decoded = subprocess.run(
            ["ffmpeg", "-nostdin", "-hide_banner", "-loglevel", "error", "-xerror",
             "-err_detect", "explode", "-i", str(path), "-map", "0:v:0", "-map", "0:a:0?" if allow_silent else "0:a:0", "-f", "null", "-"],
            capture_output=True, timeout=max(1800, media["duration"] * 2),
        )
    except (OSError, subprocess.TimeoutExpired) as exc:
        raise ArchiveError("media_decode_failed", "无法完成归档媒体解码校验", retryable=True) from exc
    if decoded.returncode != 0:
        raise ArchiveError("media_decode_failed", "归档媒体无法完整解码，文件可能损坏或截断", retryable=True)
    if douyin_watermarked:
        media["douyin_watermarked"] = True
    return media


def sha256_of(path: Path) -> str:
    import hashlib

    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def make_poster(video: Path, target: Path) -> bool:
    """Best-effort cover frame. A missing poster never blocks an archive."""
    try:
        result = subprocess.run(
            [
                "ffmpeg", "-hide_banner", "-loglevel", "error",
                "-ss", "2", "-i", str(video),
                "-frames:v", "1", "-vf", "scale=960:-2", "-y", str(target),
            ],
            capture_output=True,
            timeout=60,
        )
    except (OSError, subprocess.TimeoutExpired):
        return False
    return result.returncode == 0 and target.is_file() and target.stat().st_size > 0


def publish(
    item_id: str,
    downloaded: Path,
    *,
    media: dict,
    source: dict,
) -> dict:
    """Move a verified file into the archive and write the manifest.

    Staging happens inside the archive root so the final step is a same-file
    system rename: readers never observe a half-written archive.
    """
    final_dir = storage.item_dir(item_id)
    staging = final_dir / f".staging-{os.getpid()}-{datetime.now(timezone.utc).timestamp():.0f}"
    (staging / "media").mkdir(parents=True, exist_ok=True)

    staged_video = staging / "media" / "video.mp4"
    try:
        shutil.copy2(downloaded, staged_video)
        poster_source = staging / "media" / "poster.jpg"
        has_poster = make_poster(staged_video, poster_source)

        files = {
            "media/video.mp4": {
                "bytes": staged_video.stat().st_size,
                "sha256": sha256_of(staged_video),
            }
        }
        if has_poster:
            files["media/poster.jpg"] = {
                "bytes": poster_source.stat().st_size,
                "sha256": sha256_of(poster_source),
            }

        manifest = {
            "item_id": item_id,
            "kind": "video",
            "title": source.get("title") or "",
            "platform": source.get("platform") or "",
            "source_url": source.get("source_url") or "",
            "archived_at": datetime.now(timezone.utc).isoformat(),
            "media": media,
            "files": files,
        }
        if "description" in source:
            manifest["description"] = source["description"]
        (staging / "manifest.json").write_text(
            json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8"
        )

        (final_dir / "media").mkdir(parents=True, exist_ok=True)
        os.replace(staged_video, final_dir / "media" / "video.mp4")
        if has_poster:
            os.replace(poster_source, final_dir / "media" / "poster.jpg")
        os.replace(staging / "manifest.json", final_dir / "manifest.json")
    finally:
        shutil.rmtree(staging, ignore_errors=True)

    return {
        "media": media,
        "manifest": manifest,
        "video": final_dir / "media" / "video.mp4",
        "poster": (final_dir / "media" / "poster.jpg") if has_poster else None,
    }


def existing_archive(item_id: str, expected_duration: float | None) -> dict | None:
    """Already-archived content: skip the download entirely.

    This is what makes a crashed or restarted worker cheap — the second attempt
    verifies the existing file instead of fetching it again.
    """
    final_dir = storage.item_dir(item_id)
    video = final_dir / "media" / "video.mp4"
    manifest_path = final_dir / "manifest.json"
    if not video.is_file() or not manifest_path.is_file():
        return None
    try:
        manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
        expected = manifest["files"]["media/video.mp4"]
        if video.stat().st_size != expected["bytes"] or sha256_of(video) != expected["sha256"]:
            return None
        platform = manifest.get("platform")
        recorded = manifest.get("media")
        media = validate_media(
            video, expected_duration, allow_silent=platform == "xiaohongshu",
            douyin_watermarked=(platform == "douyin" and isinstance(recorded, dict)
                                and recorded.get("douyin_watermarked") is True),
        )
    except (ArchiveError, ValueError, OSError, KeyError, TypeError):
        return None
    poster = final_dir / "media" / "poster.jpg"
    return {
        "media": media,
        "manifest": manifest,
        "video": video,
        "poster": poster if poster.is_file() else None,
        "reused": True,
    }
