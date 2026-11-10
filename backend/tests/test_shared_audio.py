"""Shared audio uses one complete transfer across independent download jobs."""

from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from copy import deepcopy
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import subprocess
from threading import Event, Lock, Thread

import ffmpeg
import pytest
import yt_dlp
from yt_dlp.utils import DownloadError

from app.downloaders.bilibili_archive import BilibiliArchiveDL
from app.downloaders.shared_audio import SharedAudioDL
from app.db.engine import SessionLocal
from app.db.models.library import Job
from app.models.transcriber_model import TranscriptResult, TranscriptSegment
from app.services import archive_service, job_service, storage, transcript_service
from app.services.processing_progress import reporting
from tests.test_archive_jobs import make_mp4


AUDIO = b"one shared audio track" * 4096


@contextmanager
def media_server(payloads=None, *, hold_audio=False, truncate_once=False):
    """An observable local upstream, including incomplete network responses."""
    payloads = payloads or {"/audio": AUDIO, "/video": b"video track" * 1024}
    counts = Counter()
    mutex = Lock()
    started, release = Event(), Event()
    if not hold_audio:
        release.set()

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *_args):
            pass

        def do_GET(self):
            path = self.path.split("?", 1)[0]
            with mutex:
                counts[path] += 1
                attempt = counts[path]
            body = payloads[path]
            self.send_response(200)
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            if path == "/audio":
                started.set()
                if not release.wait(10):
                    return
            if truncate_once and path == "/audio" and attempt == 1:
                self.wfile.write(body[:1024])
                self.close_connection = True
                return
            self.wfile.write(body)

    with ThreadingHTTPServer(("127.0.0.1", 0), Handler) as server:
        thread = Thread(target=server.serve_forever, kwargs={"poll_interval": 0.05}, daemon=True)
        thread.start()
        try:
            yield f"http://127.0.0.1:{server.server_port}", counts, started, release
        finally:
            release.set()
            server.shutdown()
            thread.join(timeout=5)


def track(base, **overrides):
    return {
        "url": f"{base}/audio", "protocol": "http", "ext": "m4a",
        "extractor_key": "BiliBili", "id": "shared-video", "format_id": "audio-1",
        "vcodec": "none", "acodec": "mp4a.40.2", "asr": 44100,
        "audio_channels": 2, "language": "zh",
        **overrides,
    }


def download(cache, target, info, *, cls=SharedAudioDL, waiting=None):
    target.parent.mkdir(parents=True, exist_ok=True)
    options = {
        "_shared_audio_dir": cache, "quiet": True, "noprogress": True,
        "proxy": "", "retries": 0, "socket_timeout": 5,
    }
    def progress(stage, _details):
        if stage == "waiting_audio" and waiting is not None:
            waiting.set()
    with reporting(progress), cls(options) as ydl:
        return ydl.dl(str(target), deepcopy(info))


@pytest.mark.parametrize("first_class", [SharedAudioDL, BilibiliArchiveDL])
def test_parallel_jobs_fetch_one_audio_and_keep_video_parallel(tmp_path, first_class):
    cache = tmp_path / "cache"
    first, second, video = [tmp_path / name / "track.m4a" for name in ("first", "second", "video")]
    waiting = Event()
    second_class = BilibiliArchiveDL if first_class is SharedAudioDL else SharedAudioDL
    with media_server(hold_audio=True) as (base, counts, started, release):
        with ThreadPoolExecutor(max_workers=3) as pool:
            first_job = pool.submit(download, cache, first, track(base), cls=first_class)
            try:
                assert started.wait(5)
                second_job = pool.submit(download, cache, second, track(base), cls=second_class, waiting=waiting)
                assert waiting.wait(5), "the second job should wait for the first audio transfer"
                assert not first_job.done() and not second_job.done()
                video_job = pool.submit(download, cache, video, track(
                    base, url=f"{base}/video", vcodec="avc1", acodec="none", ext="mp4", format_id="video-1",
                ), cls=BilibiliArchiveDL)
                assert video_job.result(timeout=5)[0]
                assert counts == {"/audio": 1, "/video": 1}
            finally:
                release.set()
            assert first_job.result(timeout=5)[0]
            assert second_job.result(timeout=5)[0]
        assert first.read_bytes() == second.read_bytes() == AUDIO
        # yt-dlp's merger may delete or rewrite the job-local copy.
        first.write_bytes(b"postprocessed")
        second.unlink()
        later = tmp_path / "retry" / "audio.m4a"
        assert download(cache, later, track(base, url=f"{base}/audio?signature=renewed"))[0]
        assert later.read_bytes() == AUDIO
        assert counts["/audio"] == 1


def test_failed_audio_transfer_is_not_published_and_retry_can_download(tmp_path):
    cache = tmp_path / "cache"
    with media_server(truncate_once=True) as (base, counts, _started, _release):
        with pytest.raises(DownloadError):
            download(cache, tmp_path / "failed" / "audio.m4a", track(base))
        target = tmp_path / "retry" / "audio.m4a"
        assert download(cache, target, track(base))[0]
        assert target.read_bytes() == AUDIO
        assert counts["/audio"] == 2
        assert download(cache, tmp_path / "other" / "audio.m4a", track(base))[0]
        assert counts["/audio"] == 2


def test_waiting_job_takes_over_after_first_audio_transfer_fails(tmp_path):
    cache = tmp_path / "cache"
    waiting = Event()
    with media_server(hold_audio=True, truncate_once=True) as (base, counts, started, release):
        with ThreadPoolExecutor(max_workers=2) as pool:
            failed = pool.submit(download, cache, tmp_path / "failed" / "audio.m4a", track(base))
            try:
                assert started.wait(5)
                target = tmp_path / "waiting" / "audio.m4a"
                waiter = pool.submit(download, cache, target, track(base), waiting=waiting)
                assert waiting.wait(5)
                assert counts["/audio"] == 1
            finally:
                release.set()
            with pytest.raises(DownloadError):
                failed.result(timeout=5)
            assert waiter.result(timeout=5)[0]
        assert target.read_bytes() == AUDIO
        assert counts["/audio"] == 2


@pytest.mark.parametrize("changed", [
    {"id": "different-video"}, {"extractor_key": "Youtube"},
    {"format_id": "audio-2"}, {"language": "en"}, {"audio_channels": 1},
])
def test_different_media_and_audio_formats_never_share_bytes(tmp_path, changed):
    with media_server() as (base, counts, _started, _release):
        download(tmp_path / "cache", tmp_path / "first" / "audio.m4a", track(base))
        download(tmp_path / "cache", tmp_path / "second" / "audio.m4a", track(base, **changed))
        assert counts["/audio"] == 2


def test_corrupt_cached_audio_is_fetched_again_even_when_size_matches(tmp_path):
    cache = tmp_path / "cache"
    with media_server() as (base, counts, _started, _release):
        download(cache, tmp_path / "first" / "audio.m4a", track(base))
        cached = [path for path in cache.rglob("*") if path.is_file() and path.read_bytes() == AUDIO]
        assert len(cached) == 1
        cached[0].write_bytes(b"x" * len(AUDIO))
        target = tmp_path / "second" / "audio.m4a"
        assert download(cache, target, track(base))[0]
        assert target.read_bytes() == AUDIO
        assert counts["/audio"] == 2


@pytest.fixture()
def encoded_media(tmp_path):
    original = make_mp4(tmp_path / "fixture.mp4", seconds=1)
    audio_path, video_path = tmp_path / "audio.m4a", tmp_path / "video.mp4"
    for path, stream in ((audio_path, "0:a:0"), (video_path, "0:v:0")):
        subprocess.run([
            "ffmpeg", "-hide_banner", "-loglevel", "error", "-i", str(original),
            "-map", stream, "-c", "copy", "-y", str(path),
        ], check=True, capture_output=True)
    return {"/audio": audio_path.read_bytes(), "/video": video_path.read_bytes()}


def media_info(base):
    return {
        "id": "shared-video", "title": "Shared audio integration", "extractor_key": "BiliBili",
        "duration": 1, "webpage_url": "https://www.bilibili.com/video/BV1HWJa61E9M",
        "formats": [
            {"url": f"{base}/audio", "format_id": "audio-1", "ext": "m4a", "protocol": "http",
             "vcodec": "none", "acodec": "mp4a.40.2", "asr": 44100, "audio_channels": 1},
            {"url": f"{base}/video", "format_id": "video-1", "ext": "mp4", "protocol": "http",
             "vcodec": "avc1.64000b", "acodec": "none", "height": 120, "width": 160},
        ],
    }


def use_local_extraction(monkeypatch, info):
    # Keep yt-dlp's real selection/download/postprocessing, replacing only extraction.
    def extract(self, _url, download=True, **_kwargs):
        self.params["proxy"] = ""
        return self.process_ie_result(deepcopy(info), download=download)
    monkeypatch.setattr(yt_dlp.YoutubeDL, "extract_info", extract)


@pytest.mark.parametrize("through_jobs", [False, True])
def test_archive_merges_shared_audio_while_transcript_runs(client, tmp_path, monkeypatch, encoded_media, through_jobs):
    monkeypatch.setenv("LIBRARY_ARCHIVE_DIR", str(tmp_path / "library"))
    monkeypatch.setenv("LIBRARY_WORK_DIR", str(tmp_path / "work"))
    monkeypatch.setattr(archive_service.CookieConfigManager, "get", lambda *_: None)
    waiting = Event()

    with media_server(encoded_media, hold_audio=True) as (base, counts, started, release):
        info = media_info(base)
        use_local_extraction(monkeypatch, info)

        def archive():
            with reporting(lambda stage, _details: waiting.set() if stage == "waiting_audio" else None):
                return archive_service.download_media("bilibili", info["webpage_url"], tmp_path / "archive-job",
                                                      item_id="shared-item")

        def transcript():
            return archive_service.download_audio("bilibili", info["webpage_url"],
                                                  tmp_path / "transcript-job", item_id="shared-item")

        asr_inputs = []
        if through_jobs:
            class ASR:
                def transcript(self, path):
                    assert ffmpeg.probe(path)["streams"][0]["codec_type"] == "audio"
                    asr_inputs.append(Path(path).read_bytes())
                    return TranscriptResult("zh", "共享音轨转写", [TranscriptSegment(0, 1, "共享音轨转写")])
            monkeypatch.setattr(transcript_service, "platform_subtitles", lambda *_: None)
            monkeypatch.setattr(transcript_service, "get_transcriber", lambda **_: ASR())
            data = client.post("/api/library/items", json={
                "url": info["webpage_url"], "title": info["title"], "archive": True,
            }).json()["data"]
            item_id = data["item"]["id"]
            client.post(f"/api/library/items/{item_id}/transcript")
            keys = {}
            for _ in range(2):
                with SessionLocal() as db:
                    job = job_service._claim(db)
                    assert job is not None
                    keys[job.kind] = job.id
                    db.commit()
            assert set(keys) == {"archive", "transcript"}
            original_sink = job_service._progress_sink
            def observe(job_id):
                sink = original_sink(job_id)
                def update(stage, details):
                    sink(stage, details)
                    if stage == "waiting_audio":
                        waiting.set()
                return update
            monkeypatch.setattr(job_service, "_progress_sink", observe)
            archive = lambda: job_service.execute_job(keys["archive"])
            transcript = lambda: job_service.execute_job(keys["transcript"])

        with ThreadPoolExecutor(max_workers=2) as pool:
            audio_job = pool.submit(transcript)
            try:
                assert started.wait(5)
                archive_job = pool.submit(archive)
                assert waiting.wait(10)
                assert counts == {"/audio": 1, "/video": 1}
                assert not audio_job.done() and not archive_job.done()
            finally:
                release.set()
            transcript_audio = audio_job.result(timeout=10)
            archived = archive_job.result(timeout=10)
        assert counts == {"/audio": 1, "/video": 1}
        if through_jobs:
            with SessionLocal() as db:
                assert all(db.get(Job, key).status == "ready" for key in keys.values())
            assert asr_inputs == [encoded_media["/audio"]]
            assert client.get(f"/api/library/items/{item_id}/transcript").json()["data"]["full_text"] == "共享音轨转写"
            archived = storage.item_dir(item_id) / "media" / "video.mp4"
        else:
            assert transcript_audio.read_bytes() == encoded_media["/audio"]
        streams = ffmpeg.probe(str(archived))["streams"]
        assert {stream["codec_type"] for stream in streams} == {"video", "audio"}


def test_cached_dash_audio_runs_real_m4a_fixup_for_each_output(tmp_path, monkeypatch, encoded_media):
    raw_audio = tmp_path / "original.m4a"
    raw_audio.write_bytes(encoded_media["/audio"])
    dash_audio = tmp_path / "dash.m4a"
    subprocess.run([
        "ffmpeg", "-hide_banner", "-loglevel", "error", "-i", str(raw_audio),
        "-c", "copy", "-movflags", "+dash", "-y", str(dash_audio),
    ], check=True, capture_output=True)
    body = dash_audio.read_bytes()
    with media_server({"/audio": body}) as (base, counts, _started, _release):
        info = media_info(base)
        info["formats"] = [{**info["formats"][0], "container": "m4a_dash"}]
        use_local_extraction(monkeypatch, info)
        for folder in ("first", "cached"):
            events = []
            target = tmp_path / folder / "audio.m4a"
            options = {
                "_shared_audio_dir": tmp_path / "cache", "format": "bestaudio",
                "outtmpl": str(target), "quiet": True, "noprogress": True,
                "postprocessor_hooks": [lambda event: events.append((event["postprocessor"], event["status"]))],
            }
            with SharedAudioDL(options) as ydl:
                ydl.extract_info(info["webpage_url"], download=True)
            assert ("FixupM4a", "finished") in events
            assert target.read_bytes() != body
            assert ffmpeg.probe(str(target))["streams"][0]["codec_type"] == "audio"
        assert counts["/audio"] == 1
