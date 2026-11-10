"""Share completed audio tracks between independent archive and ASR downloads.

Each caller still owns its output file: yt-dlp may remove merge inputs and ASR
may transform its input. Only the immutable, atomically published cache copy
is shared. A filesystem lock also deduplicates downloads across workers.
"""

from __future__ import annotations

import hashlib
import json
import os
from pathlib import Path
import shutil
from tempfile import TemporaryDirectory

from filelock import FileLock, Timeout
from yt_dlp import YoutubeDL

from app.services.processing_progress import report


def _track_key(info: dict) -> str | None:
    extractor = info.get("extractor_key") or info.get("extractor")
    if not all((extractor, info.get("id"), info.get("format_id"), info.get("ext"))):
        return None
    # CDN URLs are signed and can change between requests. The extractor's
    # media/format identifiers identify the track without retaining credentials.
    identity = {
        "version": 1,
        "extractor": extractor,
        **{key: info.get(key) for key in (
            "id", "format_id", "ext", "acodec", "language", "audio_channels", "asr",
        )},
    }
    return hashlib.sha256(json.dumps(identity, sort_keys=True).encode()).hexdigest()


def _fingerprint(path: Path) -> dict:
    digest = hashlib.sha256()
    size = 0
    with path.open("rb") as source:
        for block in iter(lambda: source.read(1024 * 1024), b""):
            size += len(block)
            digest.update(block)
    return {"bytes": size, "sha256": digest.hexdigest()}


def _valid_cache(audio: Path, manifest: Path) -> bool:
    try:
        expected = json.loads(manifest.read_text(encoding="utf-8"))
        if not isinstance(expected, dict) or not expected.get("bytes"):
            return False
        if audio.stat().st_size != expected["bytes"]:
            return False
        return _fingerprint(audio) == expected
    except (OSError, ValueError, TypeError):
        return False


def _publish(source: Path, audio: Path, manifest: Path) -> None:
    # A crash before both renames leaves a missing or mismatching manifest,
    # which the next reader rejects. Partial downloads never reach this path.
    with TemporaryDirectory(prefix=f".{audio.stem}-", dir=audio.parent) as temporary:
        staged_audio = Path(temporary) / "audio"
        staged_manifest = Path(temporary) / "manifest.json"
        shutil.copyfile(source, staged_audio)
        staged_manifest.write_text(json.dumps(_fingerprint(staged_audio)), encoding="utf-8")
        os.replace(staged_audio, audio)
        os.replace(staged_manifest, manifest)


class SharedAudioMixin:
    """Opt into per-item track sharing with the ``_shared_audio_dir`` option."""

    def dl(self, name, info, subtitle=False, test=False):
        root = self.params.get("_shared_audio_dir")
        if (not root or subtitle or test or name == "-" or info.get("requested_formats")
                or info.get("vcodec") != "none" or info.get("acodec") in (None, "", "none")
                or info.get("is_live") or info.get("live_status") in ("is_live", "is_upcoming", "post_live")):
            return super().dl(name, info, subtitle, test)
        key = _track_key(info)
        if key is None:
            return super().dl(name, info, subtitle, test)

        root = Path(root)
        root.mkdir(parents=True, exist_ok=True)
        # Do not use upstream extensions or media IDs as path components.
        audio = root / f"{key}.audio"
        manifest = root / f"{key}.json"
        lock = FileLock(root / f"{key}.lock")
        try:
            lock.acquire(timeout=0)
        except Timeout:
            report("waiting_audio", message="正在等待共享音轨下载完成")
            lock.acquire()
        try:
            target = Path(name)
            if _valid_cache(audio, manifest):
                report("reusing_audio", message="正在复用已下载的音轨")
                target.parent.mkdir(parents=True, exist_ok=True)
                shutil.copyfile(audio, target)
                # This is a fresh raw file in the caller's scratch directory.
                # yt-dlp uses real_download to decide whether DASH/HLS fixups
                # are needed, so keep those enabled even without a network fetch.
                return True, True

            result = super().dl(name, info, subtitle, test)
            if result[0] and target.is_file() and target.stat().st_size > 0:
                _publish(target, audio, manifest)
            return result
        finally:
            lock.release()


class SharedAudioDL(SharedAudioMixin, YoutubeDL):
    pass
