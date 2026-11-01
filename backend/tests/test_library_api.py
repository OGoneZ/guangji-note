"""Library service + API tests against a real migrated SQLite database."""

from pathlib import Path
import sys

import pytest

BACKEND_DIR = Path(__file__).resolve().parents[1]
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from app.services.ingestion_service import parse_link  # noqa: E402


def ok(response):
    assert response.status_code == 200, response.text
    payload = response.json()
    assert payload["code"] == 0, payload
    return payload["data"]


# --------------------------------------------------------------------------
# link parsing
# --------------------------------------------------------------------------

def test_parse_bilibili_video_and_part():
    parsed = parse_link("看看这个 https://www.bilibili.com/video/BV1u9em63E2q?share_source=copy")
    assert parsed.kind == "video"
    assert parsed.platform == "bilibili"
    assert parsed.source_id == "BV1u9em63E2q"
    assert parsed.canonical_url == "https://www.bilibili.com/video/BV1u9em63E2q"

    second = parse_link("https://www.bilibili.com/video/BV1u9em63E2q?p=3")
    assert second.source_id == "BV1u9em63E2q_p3"
    assert second.canonical_url.endswith("?p=3")


def test_parse_bare_bv_and_youtube():
    assert parse_link("BV1u9em63E2q").source_id == "BV1u9em63E2q"
    youtube = parse_link("https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=10s")
    assert youtube.platform == "youtube"
    assert youtube.source_id == "dQw4w9WgXcQ"
    assert youtube.canonical_url == "https://www.youtube.com/watch?v=dQw4w9WgXcQ"
    short = parse_link("https://youtu.be/dQw4w9WgXcQ")
    assert short.source_id == "dQw4w9WgXcQ"


def test_parse_article_and_reject_garbage():
    article = parse_link("https://example.com/posts/why-archives-matter?ref=x")
    assert article.kind == "article"
    assert article.platform == "web"
    with pytest.raises(ValueError):
        parse_link("就是一个想法")
    with pytest.raises(ValueError):
        parse_link("ftp://example.com/file")


# --------------------------------------------------------------------------
# collection lifecycle
# --------------------------------------------------------------------------

def test_create_list_and_dedupe(client):
    data = ok(client.post("/api/library/items", json={
        "url": "https://www.bilibili.com/video/BV1u9em63E2q",
        "title": "天之道损有余而补不足",
        "tags": ["道家", " 道家 ", ""],
    }))
    assert data["created"] is True
    item = data["item"]
    assert item["kind"] == "video"
    assert item["platform"] == "bilibili"
    assert item["archive_status"] == "none"
    assert item["note_status"] == "none"
    assert item["tags"] == ["道家"]

    again = ok(client.post("/api/library/items", json={
        "url": "https://www.bilibili.com/video/BV1u9em63E2q?spm_id_from=x",
    }))
    assert again["created"] is False
    assert again["item"]["id"] == item["id"]

    listed = ok(client.get("/api/library/items"))
    assert len(listed["items"]) == 1
    assert listed["next_cursor"] is None


def test_collection_does_not_require_ai_configuration(client):
    """Collection is independent from transcription and note generation."""
    data = ok(client.post("/api/library/items", json={"url": "https://example.com/an-article"}))
    assert data["item"]["kind"] == "article"
    assert data["item"]["archive_status"] == "none"
    assert data["item"]["transcript_status"] == "none"


def test_invalid_link_returns_machine_code(client):
    response = client.post("/api/library/items", json={"url": "不是链接"})
    assert response.status_code == 400
    assert response.json()["code"] == "invalid_link"


def test_star_later_trash_restore(client):
    item = ok(client.post("/api/library/items", json={"url": "https://example.com/a"}))["item"]

    starred = ok(client.patch(f"/api/library/items/{item['id']}", json={"starred": True}))
    assert starred["starred"] is True
    assert starred["revision"] == item["revision"] + 1

    ok(client.patch(f"/api/library/items/{item['id']}", json={"later": True}))

    facets = ok(client.get("/api/library/facets"))
    assert facets["total"] == 1
    assert facets["starred"] == 1
    assert facets["later"] == 1

    ok(client.post(f"/api/library/items/{item['id']}/trash"))
    assert ok(client.get("/api/library/items"))["items"] == []
    trashed = ok(client.get("/api/library/items", params={"trashed": True}))
    assert len(trashed["items"]) == 1

    ok(client.post(f"/api/library/items/{item['id']}/restore"))
    assert len(ok(client.get("/api/library/items"))["items"]) == 1


def test_revision_conflict_is_reported(client):
    item = ok(client.post("/api/library/items", json={"url": "https://example.com/b"}))["item"]
    ok(client.patch(f"/api/library/items/{item['id']}", json={"title": "已改"}))
    conflict = client.patch(
        f"/api/library/items/{item['id']}",
        json={"title": "旧页面提交", "expected_revision": item["revision"]},
    )
    assert conflict.status_code == 409
    assert conflict.json()["code"] == "revision_conflict"


def test_collections_assign_move_and_delete_keeps_items(client):
    folder = ok(client.post("/api/library/collections", json={"name": "AI 与技术"}))
    duplicate = client.post("/api/library/collections", json={"name": "AI 与技术"})
    assert duplicate.status_code == 409

    item = ok(client.post("/api/library/items", json={
        "url": "https://example.com/c",
        "collection_ids": [folder["id"]],
    }))["item"]
    assert [c["name"] for c in item["collections"]] == ["AI 与技术"]

    filtered = ok(client.get("/api/library/items", params={"collection_id": folder["id"]}))
    assert len(filtered["items"]) == 1

    ok(client.delete(f"/api/library/collections/{folder['id']}"))
    remaining = ok(client.get("/api/library/items"))
    assert len(remaining["items"]) == 1, "删除收藏夹不应删除内容"
    assert remaining["items"][0]["collections"] == []


def test_progress_and_personal_note_roundtrip(client):
    item = ok(client.post("/api/library/items", json={"url": "https://example.com/d"}))["item"]

    ok(client.put(f"/api/library/items/{item['id']}/progress", json={"position_seconds": 42.5}))
    ok(client.put(f"/api/library/items/{item['id']}/note", json={"content": "自己的理解"}))
    detail = ok(client.get(f"/api/library/items/{item['id']}"))
    assert detail["progress"]["position_seconds"] == 42.5
    assert detail["personal_note"]["content"] == "自己的理解"


def test_cursor_pagination_is_stable(client):
    for index in range(5):
        ok(client.post("/api/library/items", json={"url": f"https://example.com/p{index}"}))

    seen: list[str] = []
    cursor = ""
    for _ in range(10):
        page = ok(client.get("/api/library/items", params={"limit": 2, "cursor": cursor}))
        assert len(page["items"]) <= 2
        seen.extend(item["id"] for item in page["items"])
        cursor = page["next_cursor"] or ""
        if not cursor:
            break
    assert len(seen) == len(set(seen)) == 5


def test_search_matches_title_author_and_tag(client):
    ok(client.post("/api/library/items", json={
        "url": "https://example.com/search-1", "title": "把时间留给好奇心", "tags": ["科学"],
    }))
    ok(client.post("/api/library/items", json={
        "url": "https://example.com/search-2", "title": "另一篇", "author": "好奇心频道",
    }))
    by_title = ok(client.get("/api/library/items", params={"q": "好奇心"}))
    assert len(by_title["items"]) == 2
    by_tag = ok(client.get("/api/library/items", params={"q": "科学"}))
    assert len(by_tag["items"]) == 1


def test_unknown_item_returns_404_code(client):
    response = client.get("/api/library/items/does-not-exist")
    assert response.status_code == 404
    assert response.json()["code"] == "item_not_found"
