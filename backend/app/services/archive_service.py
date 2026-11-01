"""Download, verify and publish a complete local copy of a video.

The promise to the user is narrow and strict: an item is marked ``ready`` only
after a full, decodable file with both tracks is on disk and recorded in the
manifest. A partial or preview-only download must fail loudly instead.
"""

from __future__ import annotations

from datetime import datetime, timezone
import json
import os
from pathlib import Path
import shutil
import subprocess

import ffmpeg
import yt_dlp

from app.downloaders.base import YDL_RETRY_OPTS
from app.services import storage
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
        "quiet": True,
        "noprogress": True,
    }
    if platform in REFERERS:
        options["http_headers"] = {"Referer": REFERERS[platform]}

    cookie = CookieConfigManager().get(platform)
    if cookie:
        cookie_file = output_dir / "cookies.txt"
        cookie_file.write_text(cookie, encoding="utf-8")
        options["cookiefile"] = str(cookie_file)
    return options


def download_media(platform: str, url: str, output_dir: Path, max_height: int | None = None) -> Path:
    output_dir.mkdir(parents=True, exist_ok=True)
    try:
        with yt_dlp.YoutubeDL(_ydl_options(platform, output_dir, max_height)) as ydl:
            ydl.extract_info(url, download=True)
    except Exception as exc:  # yt-dlp raises DownloadError and friends
        raise ArchiveError("download_failed", f"下载原始内容失败：{exc}", retryable=True) from exc

    video = output_dir / "video.mp4"
    if not video.is_file() or video.stat().st_size == 0:
        raise ArchiveError("download_incomplete", "下载没有生成完整的 mp4 文件", retryable=True)
    return video


def probe_media(path: Path) -> dict:
    try:
        info = ffmpeg.probe(str(path))
    except Exception as exc:
        raise ArchiveError("media_unreadable", f"无法读取归档媒体：{exc}", retryable=True) from exc

    streams = info.get("streams", [])
    video = next((s for s in streams if s.get("codec_type") == "video"), None)
    audio = next((s for s in streams if s.get("codec_type") == "audio"), None)
    if video is None:
        raise ArchiveError("media_no_video", "归档文件缺少视频轨道", retryable=True)
    if audio is None:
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
        "audio_codec": audio.get("codec_name"),
        "bytes": path.stat().st_size,
    }


def validate_media(path: Path, expected_duration: float | None) -> dict:
    media = probe_media(path)
    if media["duration"] <= 0:
        raise ArchiveError("media_duration_invalid", "归档时长为 0，可能是空文件", retryable=True)

    if expected_duration:
        tolerance = max(2.0, float(expected_duration) * 0.01)
        if abs(media["duration"] - float(expected_duration)) > tolerance:
            raise ArchiveError(
                "media_duration_mismatch",
                "归档时长与原内容不符，可能只下载到预览片段",
                retryable=True,
            )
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
        media = validate_media(video, expected_duration)
        manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    except (ArchiveError, ValueError, OSError):
        return None
    poster = final_dir / "media" / "poster.jpg"
    return {
        "media": media,
        "manifest": manifest,
        "video": video,
        "poster": poster if poster.is_file() else None,
        "reused": True,
    }
