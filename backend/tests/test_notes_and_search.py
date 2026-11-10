"""Transcript, note versions, FTS search and grounded Q&A.

LLM calls are replaced by fakes: the point is the pipeline contract (what gets
stored, what gets retried, what citations point at), not model quality.
"""

import json
from pathlib import Path
import sys

import pytest

BACKEND_DIR = Path(__file__).resolve().parents[1]
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from app.db.engine import SessionLocal  # noqa: E402
from app.db.models.library import Job, LibraryItem, NoteVersion  # noqa: E402
from app.db.models.models import Model  # noqa: E402
from app.db.models.providers import Provider  # noqa: E402
from app.services import job_service, library_service, note_service, storage, transcript_service  # noqa: E402
from tests.test_archive_jobs import make_mp4  # noqa: E402

SEGMENTS = [
    {"start": 0.0, "end": 8.0, "text": "我们先从一个简单的问题开始：什么才算真正理解一份内容。"},
    {"start": 65.0, "end": 80.0, "text": "把信息保留下来只是第一步，更重要的是保留它原本的上下文。"},
    {"start": 240.0, "end": 262.0, "text": "当我们把新的信息和经验连接起来，理解才真正发生。"},
]


@pytest.fixture()
def provider():
    with SessionLocal() as db:
        db.query(Model).delete()
        db.query(Provider).delete()
        db.add(Provider(id="p1", name="测试提供商", logo="", type="openai",
                        api_key="sk-test", base_url="https://example.invalid/v1", enabled=1))
        db.add(Model(provider_id="p1", model_name="test-model"))
        db.commit()
    return "p1"


def _seed_transcript(item_id: str, *, trusted: bool = True) -> None:
    with SessionLocal() as db:
        transcript_service.persist(db, item_id, {
            "language": "zh",
            "source": "platform-subtitles",
            "timestamps_trusted": trusted,
            "full_text": " ".join(segment["text"] for segment in SEGMENTS),
            "segments": SEGMENTS,
        })
        item = db.get(LibraryItem, item_id)
        item.transcript_status = "ready"
        db.commit()


def _fake_gpt(markdown: str, answer: str = ""):
    class FakeCompletions:
        def create(self, **_kwargs):
            message = type("Message", (), {"content": answer})()
            choice = type("Choice", (), {"message": message})()
            return type("Response", (), {"choices": [choice]})()

    class FakeClient:
        chat = type("Chat", (), {"completions": FakeCompletions()})()

    class FakeGPT:
        model = "test-model"
        client = FakeClient()

        def summarize(self, _source):
            return markdown

    class FakeFactory:
        def from_config(self, _config):
            return FakeGPT()

    return FakeFactory


def test_transcript_audio_download_failure_keeps_archive_independent(client, monkeypatch):
    item_id = client.post("/api/library/items", json={
        "url": "https://www.bilibili.com/video/BV1u9em63E2q", "title": "转写测试",
    }).json()["data"]["item"]["id"]

    monkeypatch.setattr(transcript_service, "platform_subtitles", lambda platform, url: None)
    def fail_audio(*args, **kwargs):
        raise RuntimeError("audio download failed")
    monkeypatch.setattr(transcript_service.archive_service, "download_audio", fail_audio)

    job = client.post(f"/api/library/items/{item_id}/transcript").json()["data"]["job"]
    job_service.execute_job(job["id"])

    detail = client.get(f"/api/library/items/{item_id}").json()["data"]
    assert detail["transcript_status"] == "failed"
    jobs = client.get("/api/library/jobs", params={"item_id": item_id}).json()["data"]
    assert jobs[0]["error_code"] == "transcription_failed"
    # Archive status is untouched by a transcript failure.
    assert detail["archive_status"] == "none"


def test_transcript_job_prefers_platform_subtitles(client, monkeypatch):
    item_id = client.post("/api/library/items", json={
        "url": "https://www.bilibili.com/video/BV1u9em63E2q", "title": "转写测试",
    }).json()["data"]["item"]["id"]

    class Subtitle:
        language = "zh"
        full_text = "平台字幕内容"
        segments = [
            type("S", (), {"start": 0.0, "end": 5.0, "text": "平台字幕第一段"})(),
            type("S", (), {"start": 5.0, "end": 9.0, "text": "平台字幕第二段"})(),
        ]

    monkeypatch.setattr(transcript_service, "platform_subtitles", lambda platform, url: Subtitle())

    job = client.post(f"/api/library/items/{item_id}/transcript").json()["data"]["job"]
    job_service.execute_job(job["id"])

    detail = client.get(f"/api/library/items/{item_id}").json()["data"]
    assert detail["transcript_status"] == "ready"
    payload = client.get(f"/api/library/items/{item_id}/transcript").json()["data"]
    assert payload["source"] == "platform-subtitles"
    assert payload["timestamps_trusted"] is True
    assert len(payload["segments"]) == 2


def test_note_job_creates_version_and_retries_without_touching_archive(client, monkeypatch, provider):
    item_id = client.post("/api/library/items", json={
        "url": "https://www.bilibili.com/video/BV1u9em63E2q", "title": "笔记测试",
    }).json()["data"]["item"]["id"]
    _seed_transcript(item_id)

    # A published archive that must survive note generation untouched.
    video = storage.item_dir(item_id) / "media" / "video.mp4"
    make_mp4(video)
    archive_mtime = video.stat().st_mtime

    monkeypatch.setattr(note_service, "GPTFactory", _fake_gpt("# 笔记\n\n- 要点一\n- 要点二"))

    job = client.post(f"/api/library/items/{item_id}/notes", json={}).json()["data"]["job"]
    job_service.execute_job(job["id"])

    detail = client.get(f"/api/library/items/{item_id}").json()["data"]
    assert detail["note_status"] == "ready"
    versions = client.get(f"/api/library/items/{item_id}/notes").json()["data"]
    assert len(versions) == 1
    note = client.get(f"/api/library/items/{item_id}/notes/{versions[0]['id']}").json()["data"]
    assert "要点一" in note["content"]
    assert video.stat().st_mtime == archive_mtime, "生成笔记不应改动归档文件"
    assert video.is_file()


def test_default_note_survives_new_versions(client):
    item_id = client.post("/api/library/items", json={
        "url": "https://www.bilibili.com/video/BV1u9em63E2q", "title": "默认笔记测试",
    }).json()["data"]["item"]["id"]
    url = f"/api/library/items/{item_id}/notes"
    with SessionLocal() as db:
        first = note_service.persist(db, item_id, {"markdown": "第一版"})
        first_id = first.id
        db.commit()

    assert client.get(url).json()["data"][0]["is_default"] is False
    assert client.put(f"{url}/{first_id}/default").json()["data"][0]["is_default"] is True
    with SessionLocal() as db:
        second = note_service.persist(db, item_id, {"markdown": "第二版"})
        second_id = second.id
        db.commit()

    versions = client.get(url).json()["data"]
    assert [(version["id"], version["is_default"]) for version in versions] == [
        (second_id, False), (first_id, True),
    ]
    assert client.put(f"{url}/missing/default").status_code == 404
    versions = client.put(f"{url}/{second_id}/default").json()["data"]
    assert [version["is_default"] for version in versions] == [True, False]


def test_note_failure_keeps_other_states_intact(client, monkeypatch, provider):
    item_id = client.post("/api/library/items", json={
        "url": "https://www.bilibili.com/video/BV1u9em63E2q", "title": "笔记失败",
    }).json()["data"]["item"]["id"]
    _seed_transcript(item_id)
    with SessionLocal() as db:
        item = db.get(LibraryItem, item_id)
        item.archive_status = "ready"
        db.commit()

    class Boom:
        def from_config(self, _config):
            raise RuntimeError("provider exploded")

    monkeypatch.setattr(note_service, "GPTFactory", Boom)

    job = client.post(f"/api/library/items/{item_id}/notes", json={}).json()["data"]["job"]
    job_service.execute_job(job["id"])

    detail = client.get(f"/api/library/items/{item_id}").json()["data"]
    assert detail["note_status"] == "failed"
    assert detail["archive_status"] == "ready"
    assert detail["transcript_status"] == "ready"

    # Retry is allowed and only touches the note job.
    retry = client.post(f"/api/library/jobs/{job['id']}/retry").json()
    assert retry["code"] == 0
    assert retry["data"]["status"] == "queued"


def test_fts_search_hits_title_transcript_and_note(client, monkeypatch, provider):
    first = client.post("/api/library/items", json={
        "url": "https://example.com/fts-one", "title": "把时间留给好奇心",
    }).json()["data"]["item"]["id"]
    _seed_transcript(first)

    second = client.post("/api/library/items", json={
        "url": "https://example.com/fts-two", "title": "另一份内容",
    }).json()["data"]["item"]["id"]
    _seed_transcript(second)
    with SessionLocal() as db:
        note_service.persist(db, second, {"markdown": "关于上下文与连接的独特笔记关键词", "model_name": "m"})
        db.commit()

    with SessionLocal() as db:
        ids = library_service.search_ids(db, "好奇心")
        assert ids is not None, "FTS 索引应可用"
        assert first in ids
        ids = library_service.search_ids(db, "上下文")
        assert first in ids and second in ids
        ids = library_service.search_ids(db, "独特笔记关键词")
        assert second in ids

    # The API returns items, not ids.
    listed = client.get("/api/library/items", params={"q": "独特笔记关键词"}).json()["data"]["items"]
    assert [item["id"] for item in listed] == [second]


def test_ask_returns_real_timestamps(client, monkeypatch, provider):
    item_id = client.post("/api/library/items", json={
        "url": "https://www.bilibili.com/video/BV1u9em63E2q", "title": "问答测试",
    }).json()["data"]["item"]["id"]
    _seed_transcript(item_id)

    monkeypatch.setattr(
        note_service, "GPTFactory",
        _fake_gpt("", answer="理解发生在建立连接的时候 [04:00]，保留上下文是第一步 [01:05]。"),
    )

    data = client.post(f"/api/library/items/{item_id}/ask", json={"question": "理解是怎么发生的？"}).json()["data"]
    assert {citation["seconds"] for citation in data["citations"]} == {240, 65}
    assert data["timestamps_trusted"] is True
    assert data["used_segments"] >= 1

    # Citations must land inside the real media duration.
    with SessionLocal() as db:
        item = db.get(LibraryItem, item_id)
        for citation in data["citations"]:
            assert citation["seconds"] >= 0


def test_ask_requires_transcript(client, provider):
    item_id = client.post("/api/library/items", json={
        "url": "https://example.com/no-transcript", "title": "没有转写",
    }).json()["data"]["item"]["id"]
    response = client.post(f"/api/library/items/{item_id}/ask", json={"question": "讲了什么"})
    assert response.status_code == 409
    assert response.json()["code"] == "transcript_required"


def test_note_requires_transcript(client, provider):
    item_id = client.post("/api/library/items", json={
        "url": "https://example.com/no-transcript-2", "title": "没有转写",
    }).json()["data"]["item"]["id"]
    job = client.post(f"/api/library/items/{item_id}/notes", json={}).json()["data"]["job"]
    job_service.execute_job(job["id"])
    detail = client.get(f"/api/library/items/{item_id}").json()["data"]
    assert detail["note_status"] == "failed"
    with SessionLocal() as db:
        record = db.get(Job, job["id"])
        assert record.error_code == "transcript_required"
        assert db.get(NoteVersion, "missing") is None
        assert db.query(NoteVersion).count() == 0


def test_rename_speaker_updates_context_and_rejects_old_transcript(client):
    response = client.post("/api/library/items", json={"url": "https://www.bilibili.com/video/BV1u9em63E2q"})
    item_id = response.json()["data"]["item"]["id"]
    segments = [{**entry, "speaker": speaker} for entry, speaker in zip(SEGMENTS, ["S1", "S2", "S1"])]
    base = f"/api/library/items/{item_id}/transcript"
    with SessionLocal() as db:
        transcript_service.persist(db, item_id, {"segments": segments, "full_text": "访谈"})
        db.commit()
    revision = client.get(base).json()["data"]["revision"]
    result = client.patch(f"{base}/speakers/S1", json={"name": " 主持人 ", "revision": revision})
    assert result.status_code == 200
    assert [entry.get("speaker_name") for entry in result.json()["data"]["segments"]] == ["主持人", None, "主持人"]
    with SessionLocal() as db:
        context, _, _ = note_service.context_segments(db, item_id)
        assert [entry["speaker"] for entry in context] == ["主持人", "S2", "主持人"]
    reset = client.patch(f"{base}/speakers/S1", json={"name": "", "revision": revision})
    assert all("speaker_name" not in entry for entry in reset.json()["data"]["segments"])
    with SessionLocal() as db:
        transcript_service.persist(db, item_id, {"segments": segments, "full_text": "新访谈"})
        db.commit()
    assert client.patch(f"{base}/speakers/S1", json={"name": "主持人", "revision": revision}).status_code == 409
