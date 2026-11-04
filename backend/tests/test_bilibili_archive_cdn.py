from contextlib import ExitStack
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from threading import Thread
import time

import pytest

from app.downloaders import bilibili_archive
from app.services.processing_progress import reporting


@pytest.mark.parametrize("mode", ["switch", "wrong_overlap", "wrong_resume", "truncated_backup", "fast_primary"])
def test_bilibili_download_switches_only_to_a_verified_backup(tmp_path, monkeypatch, mode):
    body = bytes(range(256)) * 768
    requests = []

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *_args):
            pass

        def do_GET(self):
            range_header = self.headers.get("Range")
            start, end = range_header.removeprefix("bytes=").split("-") if range_header else ("0", "")
            resume = range_header and not end
            start, end = int(start), int(end) if end else len(body) - 1
            is_backup = self.server.is_backup
            requests.append((is_backup, range_header))
            wrong_resume = is_backup and resume and mode == "wrong_resume"
            self.send_response(206 if range_header and not wrong_resume else 200)
            if range_header and not wrong_resume:
                self.send_header("Content-Range", f"bytes {start}-{end}/{len(body)}")
            self.send_header("Content-Length", str(end - start + 1))
            self.end_headers()
            if is_backup and resume and mode == "truncated_backup":
                end = min(end, start + 32 * 1024 - 1)
            payload = body if not is_backup or mode != "wrong_overlap" else b"x" * len(body)
            try:
                for offset in range(start, end + 1, 4096):
                    self.wfile.write(payload[offset:min(offset + 4096, end + 1)])
                    if not is_backup and mode != "fast_primary":
                        time.sleep(0.025)
            except (BrokenPipeError, ConnectionResetError):
                pass

    monkeypatch.setattr(bilibili_archive, "SLOW_WINDOW_SECONDS", 0.08)
    monkeypatch.setattr(bilibili_archive, "MIN_REMAINING_BYTES", 64 * 1024)
    monkeypatch.setattr(bilibili_archive, "PROBE_BYTES", 32 * 1024)
    monkeypatch.setattr(bilibili_archive, "OVERLAP_BYTES", 1024)
    events = []
    target = tmp_path / "video.mp4"
    with ExitStack() as stack:
        servers = []
        for is_backup in (False, True):
            server = stack.enter_context(ThreadingHTTPServer(("127.0.0.1", 0), Handler))
            server.is_backup = is_backup
            Thread(target=server.serve_forever, kwargs={"poll_interval": 0.05}, daemon=True).start()
            stack.callback(server.shutdown)
            servers.append(server)
        primary = f"http://127.0.0.1:{servers[0].server_port}/track"
        backup = f"http://localhost:{servers[1].server_port}/track"
        with bilibili_archive.BilibiliArchiveDL({"quiet": True, "noprogress": True, "proxy": "", "retries": 0}) as ydl:
            with reporting(lambda stage, details: events.append((stage, details))):
                ok, _ = ydl.dl(str(target), {
                    "url": primary, "ext": "mp4", "protocol": "http",
                    "_archive_backup_urls": [backup],
                })

    assert ok and target.read_bytes() == body
    assert not (tmp_path / "video.mp4.part").exists()
    if mode == "fast_primary":
        assert requests == [(False, None)]
        assert not events
        return
    stage, details = events[0]
    assert stage == "checking_cdn"
    offset = details["downloaded_bytes"]
    assert 0 < offset < len(body)
    assert requests[-1] == (mode == "switch", f"bytes={offset}-")
    assert [stage for stage, _ in events] == {
        "switch": ["checking_cdn", "switching_cdn"],
        "wrong_overlap": ["checking_cdn"],
        "wrong_resume": ["checking_cdn", "switching_cdn", "cdn_fallback"],
        "truncated_backup": ["checking_cdn", "switching_cdn", "cdn_fallback"],
    }[mode]
