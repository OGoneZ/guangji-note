"""Resume a persistently slow Bilibili video track on a verified backup CDN."""

from pathlib import Path
from time import monotonic
from urllib.parse import urlsplit

from yt_dlp import YoutubeDL
from yt_dlp.extractor.bilibili import BiliBiliIE
from yt_dlp.networking import Request
from yt_dlp.networking.exceptions import HTTPError, RequestError
from yt_dlp.utils import DownloadError, parse_http_range
from yt_dlp.utils.traversal import traverse_obj

from app.downloaders.shared_audio import SharedAudioMixin
from app.services.processing_progress import report

SLOW_BYTES_PER_SECOND = 512 * 1024
SLOW_WINDOW_SECONDS = 10
MIN_REMAINING_BYTES = 8 * 1024 * 1024
OVERLAP_BYTES = 64 * 1024
PROBE_BYTES = 512 * 1024
PROBE_SECONDS = 2


class _ArchiveExtractor(BiliBiliIE):
    @classmethod
    def ie_key(cls):
        return BiliBiliIE.ie_key()

    def extract_formats(self, play_info):
        formats = super().extract_formats(play_info)
        backups = {
            track.get("baseUrl") or track.get("base_url") or track.get("url"):
            track.get("backupUrl") or track.get("backup_url")
            for track in traverse_obj(play_info, ("dash", "video", ..., {dict}))
        }
        for fmt in formats:
            urls = backups.get(fmt.get("url"))
            if isinstance(urls, list):
                fmt["_archive_backup_urls"] = urls
        return formats


class _SlowTransfer(Exception):
    pass


class _InvalidResume(Exception):
    pass


class BilibiliArchiveDL(SharedAudioMixin, YoutubeDL):
    _resume_total = None

    def __init__(self, options):
        super().__init__(options)
        self.add_info_extractor(_ArchiveExtractor())

    def dl(self, name, info, subtitle=False, test=False):
        download = super().dl
        if (subtitle or test or name == "-" or info.get("protocol") not in ("http", "https")
                or not info.get("_archive_backup_urls")):
            return download(name, info, subtitle, test)

        sample_start = None
        sample_bytes = 0
        slow_speed = total = 0
        partial = None

        def watch(event):
            nonlocal sample_start, sample_bytes, slow_speed, total, partial
            if event["status"] != "downloading":
                return
            now = monotonic()
            downloaded = event["downloaded_bytes"]
            if sample_start is None:
                sample_start, sample_bytes = now, downloaded
                return
            elapsed = now - sample_start
            if elapsed < SLOW_WINDOW_SECONDS:
                return
            slow_speed = (downloaded - sample_bytes) / elapsed
            sample_start, sample_bytes = now, downloaded
            total = event.get("total_bytes") or 0
            if (slow_speed < SLOW_BYTES_PER_SECOND and total - downloaded >= MIN_REMAINING_BYTES
                    and event.get("tmpfilename") and event["tmpfilename"] != event["filename"]):
                partial = Path(event["tmpfilename"])
                raise _SlowTransfer

        def download_watched(track):
            nonlocal sample_start
            sample_start = None
            self.add_progress_hook(watch)
            try:
                return download(name, track)
            finally:
                self._progress_hooks.remove(watch)

        try:
            return download_watched(info)
        except _SlowTransfer:
            # HttpFD closes its output stream as the hook unwinds, flushing the part.
            pass

        offset = partial.stat().st_size
        current = urlsplit(info["url"]).hostname
        progress = {"downloaded_bytes": offset, "total_bytes": total, "percent": round(100 * offset / total, 1)}
        report("checking_cdn", **progress, cdn=current,
               speed=slow_speed, message="下载持续缓慢，正在检查备用节点")
        candidate = self._pick_backup(info, partial, offset, total, slow_speed)
        if candidate is not None:
            speed, url = candidate
            report("switching_cdn", **progress, cdn=current,
                   next_cdn=urlsplit(url).hostname, speed=speed, message="已找到更快的节点，继续下载")
            self._resume_total = total
            try:
                result = download_watched({**info, "url": url})
                if result[0]:
                    return result
            except (DownloadError, RequestError, _InvalidResume, _SlowTransfer):
                pass
            finally:
                self._resume_total = None
            with partial.open("r+b") as file:
                file.truncate(offset)
            report("cdn_fallback", **progress,
                   cdn=urlsplit(url).hostname, next_cdn=current,
                   message="备用节点续传失败，已回到原节点")
        return download(name, info)

    def _pick_backup(self, info, partial, offset, total, slow_speed):
        overlap = min(OVERLAP_BYTES, offset)
        if not overlap:
            return None
        start, end = offset - overlap, offset - overlap + PROBE_BYTES - 1
        with partial.open("rb") as file:
            file.seek(start)
            prefix = file.read(overlap)
        seen = {urlsplit(info["url"]).hostname}
        best = None
        for url in info["_archive_backup_urls"]:
            if len(seen) >= 3:
                break
            if not isinstance(url, str):
                continue
            try:
                parsed = urlsplit(url)
            except ValueError:
                continue
            if parsed.scheme not in ("https", "http") or not parsed.hostname or parsed.hostname in seen:
                continue
            seen.add(parsed.hostname)
            headers = {**(info.get("http_headers") or {}), "Accept-Encoding": "identity",
                       "Range": f"bytes={start}-{end}"}
            began = monotonic()
            try:
                with self.urlopen(Request(url, headers=headers, extensions={"timeout": PROBE_SECONDS})) as response:
                    if (response.status != 206 or
                            parse_http_range(response.headers.get("Content-Range")) != (start, end, total)):
                        continue
                    if response.read(overlap) != prefix:
                        continue
                    remaining = PROBE_BYTES - overlap
                    while remaining > 0 and monotonic() - began < PROBE_SECONDS:
                        block = response.read(min(32 * 1024, remaining))
                        if not block:
                            break
                        remaining -= len(block)
                elapsed = monotonic() - began
                speed = PROBE_BYTES / max(elapsed, 0.001)
                if remaining == 0 and elapsed <= PROBE_SECONDS and speed >= max(SLOW_BYTES_PER_SECOND, 1.5 * slow_speed):
                    best = max(best, (speed, url)) if best else (speed, url)
            except HTTPError as exc:
                exc.close()
            except RequestError:
                pass
        return best

    def urlopen(self, req):
        if self._resume_total is None:
            return super().urlopen(req)
        start, _, _ = parse_http_range(req.headers.get("Range"))
        if not start:
            raise _InvalidResume
        req.extensions["timeout"] = 5
        try:
            response = super().urlopen(req)
        except HTTPError as exc:
            exc.close()
            raise _InvalidResume from exc
        if (response.status == 206 and
                parse_http_range(response.headers.get("Content-Range")) == (
                    start, self._resume_total - 1, self._resume_total)):
            return response
        response.close()
        raise _InvalidResume
