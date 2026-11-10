from datetime import datetime, timedelta

from app.db.engine import SessionLocal
from app.db.models.library import Job
from tests.test_library_api import ok


def save(client, path, **fields):
    return ok(client.post("/api/library/items", json={"url": f"https://example.org/{path}", **fields}))["item"]


def test_duplicate_preview_and_organize_preserves_existing_collections(client):
    folders = [
        ok(client.post("/api/library/collections", json={"name": name}))["id"]
        for name in ("原收藏夹", "新收藏夹")
    ]
    item = save(client, "article", title="已有文章", collection_ids=folders[:1], tags=["旧标签"])
    preview = ok(client.post("/api/library/items/preview", json={"url": item["source_url"] + "?utm_source=share"}))
    assert preview["existing"]["id"] == item["id"]
    updated = save(client, "article", collection_ids=folders[1:], tags=["新标签"])
    assert {entry["id"] for entry in updated["collections"]} == set(folders)
    assert set(updated["tags"]) == {"新标签", "旧标签"}
    assert updated["title"] == item["title"]


def test_clear_confirmation_rejects_changed_snapshot(client):
    first = save(client, "first")
    second = save(client, "second")
    ok(client.post(f"/api/library/items/{first['id']}/trash"))
    preview = ok(client.get("/api/library/trash/preview"))
    assert preview["items"] == 1
    ok(client.post(f"/api/library/items/{second['id']}/trash"))
    response = client.post("/api/library/trash/purge", params={"confirm": True, "snapshot": preview["snapshot"]})
    assert response.status_code == 409
    assert ok(client.get("/api/library/trash/preview"))["items"] == 2
    current = ok(client.get("/api/library/trash/preview"))
    assert ok(client.post("/api/library/trash/purge", params={"confirm": True, "snapshot": current["snapshot"]}))["items"] == 2


def test_search_priority_cursor_and_recent_reading(client):
    title = save(client, "title", title="阅读测试 搜索命中")
    body = save(client, "body", title="其他文章", author="阅读测试")
    page = ok(client.get("/api/library/items", params={"q": "阅读测试", "limit": 1}))
    assert page["total"] == 2 and page["items"][0]["id"] == title["id"]
    assert page["items"][0]["search_match"]["source"] == "标题"
    next_page = ok(client.get("/api/library/items", params={"q": "阅读测试", "limit": 1, "cursor": page["next_cursor"]}))
    assert next_page["items"][0]["id"] == body["id"]
    assert next_page["items"][0]["search_match"]["text"] == "阅读测试"
    for item, label in [(body, "第二节"), (title, "第三节")]:
        ok(client.put(f"/api/library/items/{item['id']}/progress", json={
            "anchor": {"block": "b3", "section": label, "percent": 42},
        }))
    resume = ok(client.get("/api/library/items", params={"in_progress": True}))
    assert [item["id"] for item in resume["items"]] == [title["id"], body["id"]]
    assert resume["items"][0]["reading_location"] == "第三节"
    assert resume["items"][0]["reading_percent"] == 42


def test_queue_keeps_old_active_jobs_visible_and_groups_each_page(client):
    active = save(client, "active", title="进行中的旧收藏")
    done = save(client, "done")
    now = datetime(2026, 11, 5)
    with SessionLocal() as db:
        db.add_all([
            Job(item_id=active["id"], kind="archive", status="running", created_at=now,
                stage="downloading", payload='{"_progress":{"stage":"downloading","percent":42}}'),
            Job(item_id=active["id"], kind="note", status="queued", created_at=now),
            Job(item_id=done["id"], kind="archive", status="failed", created_at=now),
            *[Job(item_id=done["id"], kind="archive", status="ready", created_at=now + timedelta(seconds=i + 1))
              for i in range(55)],
        ])
        db.commit()
    page = ok(client.get("/api/library/queue", params={"tab": "active", "limit": 1}))
    assert page["counts"] == {"active": 2, "attention": 0, "history": 55}
    assert len(page["jobs"]) == 2 and page["next_offset"] is None
    with SessionLocal() as db:
        db.add_all([
            Job(item_id=active["id"], kind="note", status="ready", created_at=now + timedelta(minutes=i + 1))
            for i in range(60)
        ])
        db.commit()
    current = ok(client.get("/api/library/jobs", params={"item_id": active["id"], "current": True}))
    assert len(current) == 2
    assert {job["status"] for job in current} == {"running", "queued"}
    archive = next(job for job in page["jobs"] if job["kind"] == "archive")
    assert archive["item_title"] == "进行中的旧收藏"
    assert archive["progress"]["percent"] == 42


def test_recollect_completed_item_does_not_restart_processing(client):
    from app.db.models.library import LibraryItem

    item = save(client, "ready")
    with SessionLocal() as db:
        row = db.get(LibraryItem, item["id"])
        row.archive_status = "ready"
        row.note_status = "ready"
        db.commit()
    result = ok(client.post("/api/library/items", json={
        "url": item["source_url"], "archive": True, "note": True,
    }))
    assert result["created"] is False
    assert result["jobs"] == []
    assert result["warnings"] == []


def test_collection_survives_enqueue_failure_with_actionable_warning(client, monkeypatch):
    from app.services import job_service

    def unavailable(*args, **kwargs):
        raise RuntimeError("queue unavailable")

    monkeypatch.setattr(job_service, "enqueue_archive", unavailable)
    result = ok(client.post("/api/library/items", json={
        "url": "https://example.org/enqueue-failure", "archive": True,
    }))
    assert result["created"] is True
    assert result["jobs"] == []
    assert result["warnings"] == ["保存本地副本未能排队，可在详情页重试"]
    assert ok(client.get("/api/library/items/" + result["item"]["id"]))["id"] == result["item"]["id"]


def test_search_snippets_identify_archived_sources(client):
    from app.db.models.library import LibraryItem, NoteVersion, Transcript

    body = save(client, "body-source")
    transcript = save(client, "transcript-source")
    note = save(client, "note-source")
    tagged = save(client, "tag-source", tags=["摘录"])
    with SessionLocal() as db:
        db.get(LibraryItem, body["id"]).body_text = "前文，可靠摘录正文，后文"
        db.add(Transcript(item_id=transcript["id"], full_text="可靠摘录逐字稿"))
        db.add(NoteVersion(item_id=note["id"], content="可靠摘录笔记"))
        db.commit()
    page = ok(client.get("/api/library/items", params={"q": "可靠摘录"}))
    sources = {item["id"]: item["search_match"]["source"] for item in page["items"]}
    assert sources == {body["id"]: "正文", transcript["id"]: "逐字稿", note["id"]: "笔记"}
    page = ok(client.get("/api/library/items", params={"q": "摘录"}))
    tag_match = next(item for item in page["items"] if item["id"] == tagged["id"])
    assert tag_match["search_match"]["source"] == "标签"


def test_link_only_collection_does_not_schedule_unusable_tasks(client):
    result = ok(client.post("/api/library/items", json={
        "url": "https://example.org", "archive": True, "note": True,
    }))
    assert result["item"]["kind"] == "link"
    assert result["jobs"] == []
