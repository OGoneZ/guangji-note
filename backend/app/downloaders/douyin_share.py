"""Read the public MP4 advertised by a Douyin share page.

The desktop detail API can reject even a configured session. The share page
publishes its own playback URL. Keep it intact (including the watermark) and
never send the configured account Cookie to the share page or its CDNs.
"""

from __future__ import annotations

import json
import re
from dataclasses import dataclass
from pathlib import Path
from time import monotonic, sleep
from urllib.parse import urljoin, urlsplit

import requests

from app.services import article_service
from app.services.processing_progress import report

_MOBILE = (
    "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 "
    "(KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1"
)
_PAGE_HOSTS = {"v.douyin.com", "douyin.com", "www.douyin.com", "iesdouyin.com", "www.iesdouyin.com"}
# The two observed VOD edge networks use dedicated TLS ports.
_EDGE_PORTS = {".ydycdn.cn": 58001, ".qtaeixd.com": 18043}
_VIDEO_PATH = re.compile(r"/(?:share/)?video/([0-9]+)/?")
_STATE = re.compile(r"window\._ROUTER_DATA\s*=\s*")
_PAGE_LIMIT = 4 * 1024 * 1024
_VIDEO_LIMIT = 2 * 1024 * 1024 * 1024


class ShareError(Exception):
    """A user-facing error without account data or signed media URLs."""


@dataclass(frozen=True)
class ShareVideo:
    metadata: dict
    url: str


def _open(session: requests.Session, url: str, offset: int | None = None) -> requests.Response:
    headers = {"User-Agent": _MOBILE}
    if offset is not None:
        headers["User-Agent"] = "Guangji/0.1.0"
        headers["Range"] = f"bytes={offset}-{offset + 1024 * 1024 - 1}"
        headers["Accept-Encoding"] = "identity"
        headers["Referer"] = "https://www.iesdouyin.com/"
    for _ in range(6):
        parsed = urlsplit(url)
        host = parsed.hostname or ""
        allowed = host in _PAGE_HOSTS
        edge_port = None
        if offset is not None:
            edge_port = next((port for suffix, port in _EDGE_PORTS.items() if host.endswith(suffix)), None)
            allowed = host == "aweme.snssdk.com" or host.endswith(".douyinvod.com") or edge_port is not None
        if (not allowed or parsed.scheme != "https" or parsed.port not in (None, 443, edge_port)
                or parsed.username is not None or "\\" in parsed.netloc):
            raise ShareError("抖音分享跳转到了不受支持的地址")
        article_service._assert_public_host(url)
        response = session.get(url, headers=headers, stream=True, timeout=(12, 20), allow_redirects=False)
        if not response.is_redirect:
            return response
        with response:
            url = urljoin(url, response.headers["Location"])
    raise ShareError("抖音分享跳转次数过多")


def _parse(html: str, video_id: str) -> ShareVideo | None:
    match = _STATE.search(html)
    if not match:
        return None
    state, _ = json.JSONDecoder().raw_decode(html, match.end())
    for page in state["loaderData"].values():
        if not isinstance(page, dict) or not page.get("videoInfoRes"):
            continue
        result = page["videoInfoRes"]
        if result.get("status_code") != 0:
            return None
        for item in result.get("item_list") or []:
            if str(item.get("aweme_id")) != video_id:
                continue
            if (item.get("images") or item.get("is_preview") or item.get("is_private")
                    or (item.get("risk_infos") or {}).get("reflow_unplayable")
                    or (item.get("video_control") or {}).get("allow_download") is False):
                raise ShareError("这条抖音分享未开放完整视频下载")
            video = item.get("video") or {}
            urls = (video.get("play_addr") or {}).get("url_list") or []
            duration_ms = video.get("duration")
            if not urls or not isinstance(duration_ms, int) or duration_ms <= 0:
                return None
            desc = (item.get("desc") or "").strip()
            author = (item.get("author") or {}).get("nickname") or ""
            return ShareVideo({
                "title": desc[:500] or f"抖音视频 {video_id}",
                "author": author, "excerpt": desc[:180], "duration": duration_ms / 1000,
            }, urls[0])
        if result.get("item_list"):
            raise ShareError("抖音分享页的视频与链接不一致")
    return None


def resolve(url: str) -> ShareVideo | None:
    """Return None for links or page layouts still handled by yt-dlp."""
    try:
        parsed = urlsplit(url)
        if (parsed.hostname not in _PAGE_HOSTS or parsed.username is not None
                or parsed.scheme not in ("http", "https") or parsed.port not in (None, 80, 443)):
            raise ShareError("抖音分享地址无效")
        match = _VIDEO_PATH.fullmatch(parsed.path)
        if match:
            url = f"https://www.iesdouyin.com/share/video/{match[1]}/"
        elif parsed.hostname == "v.douyin.com" and re.fullmatch(r"/[\w-]+/?", parsed.path):
            url = f"https://v.douyin.com{parsed.path}"
        else:
            return None
        with requests.Session() as session, _open(session, url) as response:
            final = _VIDEO_PATH.fullmatch(urlsplit(response.url).path)
            if response.status_code != 200 or not final:
                return None
            if match and match[1] != final[1]:
                raise ShareError("抖音分享跳转到了其他视频")
            body = bytearray()
            for chunk in response.iter_content(65536):
                body.extend(chunk)
                if len(body) > _PAGE_LIMIT:
                    raise ShareError("抖音分享页超过大小限制")
            return _parse(body.decode("utf-8"), final[1])
    except (ValueError, KeyError, TypeError, AttributeError, requests.RequestException):
        return None
    except article_service.ArticleError as exc:
        raise ShareError(exc.message) from exc


def _bounds(response: requests.Response, offset: int) -> tuple[int, int]:
    if response.status_code == 200 and offset == 0:
        total = int(response.headers.get("Content-Length") or 0)
        return total, total
    if response.status_code == 206:
        match = re.fullmatch(r"bytes ([0-9]+)-([0-9]+)/([0-9]+)", response.headers.get("Content-Range", ""))
        if match:
            start, end, total = map(int, match.groups())
            if start == offset and start <= end < total:
                return end + 1, total
        raise ShareError("抖音分享视频返回的下载区间有误")
    raise ShareError(f"抖音分享视频下载失败（HTTP {response.status_code}）")


def _transfer(session, url, output):
    started = monotonic()
    total = 0
    retries = 0
    origin = url
    while True:
        try:
            with _open(session, url, output.tell()) as response:
                if response.status_code in (502, 503, 504):
                    raise requests.ConnectionError("CDN temporarily unavailable")
                end, length = _bounds(response, output.tell())
                if not response.headers.get("Content-Type", "").startswith(("video/mp4", "application/octet-stream")):
                    raise ShareError("抖音分享返回的内容不是视频")
                if total and total != length:
                    raise ShareError("抖音分享视频在下载过程中发生了变化")
                total = length
                if total > _VIDEO_LIMIT:
                    raise ShareError("抖音分享视频超过大小限制")
                url = response.url
                for chunk in response.iter_content(64 * 1024):
                    size = output.tell() + len(chunk)
                    if size > (end or _VIDEO_LIMIT):
                        raise ShareError("抖音分享视频超出预期大小")
                    output.write(chunk)
                    speed = size / max(monotonic() - started, 0.01)
                    report("downloading", downloaded_bytes=size, total_bytes=total or None,
                           percent=round(size * 100 / total, 1) if total else None,
                           speed=round(speed), eta=round((total - size) / speed) if total else None,
                           format_id="douyin-share", cdn=urlsplit(url).hostname,
                           download_finished=size == total, message="正在下载抖音分享视频")
                if not output.tell() or (end and output.tell() != end):
                    raise ShareError("抖音分享视频下载不完整")
                if not total or output.tell() == total:
                    return
                retries = 0
        except requests.RequestException:
            if retries >= 5:
                raise
            # Obtain a fresh CDN redirect and resume at the first unwritten byte.
            retries += 1
            url = origin
            report("downloading", downloaded_bytes=output.tell(), total_bytes=total or None,
                   percent=round(output.tell() * 100 / total, 1) if total else None,
                   message="抖音视频连接中断，正在续传")
            sleep(retries)


def download(video: ShareVideo, target: Path) -> None:
    """Only expose complete transfers. The archive worker also decodes both tracks."""
    partial = target.with_suffix(".part")
    try:
        with requests.Session() as session, partial.open("wb") as output:
            _transfer(session, video.url, output)
        partial.replace(target)
    except (ValueError, requests.RequestException, article_service.ArticleError) as exc:
        raise ShareError("下载抖音分享视频失败，请稍后重试") from exc
    finally:
        partial.unlink(missing_ok=True)
