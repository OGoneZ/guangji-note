"""Verify the collection entry point and the archive → analysis handoff."""
from io import BytesIO
import json

from PIL import Image
import pytest
import requests
from sqlalchemy import select

from app.db.engine import SessionLocal
from app.db.models.library import Job
from app.services import job_service, note_service, transcript_service, xiaohongshu
from tests.test_archive_jobs import make_mp4

NOTE_ID = "6adb38830000000025021e79"
SHORT = "https://xhslink.cn/o/demoNote"
LONG = f"https://www.xiaohongshu.com/discovery/item/{NOTE_ID}?xsec_token=share&xsec_source=app_share"
CDN = "https://test.xhscdn.com"


def _response(url, body=b"", mime="text/html", redirect=None):
    response = requests.Response()
    response.url = url
    response.status_code = 302 if redirect else 200
    response.headers["Content-Type"] = mime
    if redirect:
        response.headers["Location"] = redirect
    response.raw = BytesIO(body)
    return response


def _step():
    with SessionLocal() as db:
        job = job_service._claim(db)
        kind, job_id = (job.kind, job.id) if job else (None, None)
        db.commit()
    if job_id:
        job_service.execute_job(job_id)
    return kind


@pytest.mark.parametrize("kind", ["article", "video"])
def test_xhs_collection_archive_and_analysis(client, monkeypatch, tmp_path, kind):
    image = BytesIO()
    Image.new("RGB", (16, 16), "red").save(image, "JPEG")
    video = make_mp4(tmp_path / "video.mp4").read_bytes()
    data = {"noteId": NOTE_ID, "title": "小红书样本", "desc": "" if kind == "article" else "视频说明",
            "type": "normal" if kind == "article" else "video", "user": {"nickname": "作者"}}
    data["imageList"] = [{
        "urlDefault": f"{CDN}/image.jpg",
        "livePhoto": kind == "article",
        "stream": {"h264": [{"masterUrl": f"{CDN}/video.mp4"}]},
    }]
    data["video"] = {"media": {"stream": {"h264": [
        {"height": 360, "masterUrl": f"{CDN}/bad.mp4", "backupUrls": [f"{CDN}/video.mp4"]},
    ]}}}
    state = json.dumps({"noteData": {"data": {"noteData": data}}})
    html = f"<script>window.__INITIAL_STATE__={state};</script>".encode()
    calls = []

    def get(_session, url, **kwargs):
        calls.append(url)
        assert not kwargs["allow_redirects"]
        if url == SHORT:
            return _response(url, redirect=LONG)
        if url == LONG:
            assert "iPhone" in kwargs["headers"]["User-Agent"]
            return _response(url, html)
        if url == f"{CDN}/image.jpg":
            return _response(url, image.getvalue(), "image/jpeg")
        if url == f"{CDN}/bad.mp4":
            return _response(url, b"challenge")
        if url == f"{CDN}/video.mp4":
            return _response(url, video, "video/mp4")
        pytest.fail(f"unexpected request {url}")

    monkeypatch.setattr(requests.Session, "get", get)
    monkeypatch.setattr(xiaohongshu.article_service, "_assert_public_host", lambda _: None)

    class GPT:
        def summarize(self, source):
            if kind == "article":
                assert source.video_img_urls[0].startswith("data:image/jpeg;base64,")
            else:
                assert source.segment[0].text == "转写结果"
            return "测试笔记"

    monkeypatch.setattr(note_service, "resolve_model", lambda *_: (None, "test"))
    monkeypatch.setattr(note_service.GPTFactory, "from_config", lambda *_: GPT())

    def transcribe(item, platform, url):
        assert platform == "xiaohongshu" and transcript_service.archived_video(item.id).is_file()
        return {"language": "zh", "source": "asr", "timestamps_trusted": False,
                "full_text": "转写结果", "segments": [{"start": 0, "end": 1, "text": "转写结果"}]}

    monkeypatch.setattr(transcript_service, "transcribe", transcribe)
    result = client.post("/api/library/items", json={
        "url": f"这篇笔记值得看（{SHORT}）。打开小红书查看", "archive": True, "note": True,
    }).json()["data"]
    item_id = result["item"]["id"]
    assert result["item"]["platform"] == "xiaohongshu"
    assert _step() == "archive"
    with SessionLocal() as db:
        jobs = db.execute(select(Job).where(Job.item_id == item_id)).scalars().all()
        assert len(jobs) == 2, [(job.kind, job.status, job.error_code) for job in jobs]
        assert jobs[0].status == "ready", [(job.kind, job.status, job.error_message) for job in jobs]
    if kind == "video":
        assert _step() is None  # claim attaches the now-known video prerequisite
        assert _step() == "transcript"
    assert _step() == "note"
    item = client.get(f"/api/library/items/{item_id}").json()["data"]
    assert item["kind"] == kind
    assert item["archive_status"] == item["note_status"] == "ready"
    assert item["canonical_url"] == LONG.split("?")[0]
    assert calls.count(LONG) == 1
    duplicate = client.post("/api/library/items", json={"url": LONG}).json()["data"]
    assert not duplicate["created"] and duplicate["item"]["id"] == item_id
    if kind == "article":
        article = client.get(f"/api/library/items/{item_id}/article").json()["data"]
        assert client.get(article["blocks"][0]["src"]).content == image.getvalue()
        assert client.get(article["blocks"][0]["live_src"]).content == video


def test_xhs_access_restriction_keeps_collection(client, monkeypatch):
    monkeypatch.setattr(xiaohongshu.article_service, "_assert_public_host", lambda _: None)
    monkeypatch.setattr(requests.Session, "get", lambda _s, url, **_k: _response(
        url, redirect="https://www.xiaohongshu.com/website-login/captcha",
    ))
    result = client.post("/api/library/items", json={"url": SHORT, "archive": True}).json()["data"]
    assert _step() == "archive"
    item = client.get(f"/api/library/items/{result['item']['id']}").json()["data"]
    assert item["archive_status"] == "failed" and item["source_status"] == "xhs_restricted"
    with SessionLocal() as db:
        job = db.execute(select(Job).where(Job.item_id == item["id"])).scalar_one()
        assert job.error_code == "xhs_access_restricted"
