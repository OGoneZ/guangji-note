"""Coverage for the gaps found in the P1-P4 audit.

Each test targets a concrete failure the auditor reproduced: an empty search
index, URL-as-title on articles, missing chapters/subtitles, no highlights, no
bulk organisation, collection that cannot queue work, and article notes.
"""

import json
from pathlib import Path
import sys

import pytest
from sqlalchemy import select
from sqlalchemy import text

BACKEND_DIR = Path(__file__).resolve().parents[1]
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from app.db.engine import SessionLocal  # noqa: E402
from app.db.models.library import Asset, ItemSource, LibraryItem, NoteVersion  # noqa: E402
from app.services import (  # noqa: E402
    article_service,
    job_service,
    library_service,
    note_service,
    storage,
    transcript_service,
)
from tests.test_notes_and_search import SEGMENTS, _fake_gpt, _seed_transcript, provider  # noqa: E402,F401
from tests.test_article_archive import ARTICLE_HTML  # noqa: E402


def _item(client, url: str, title: str = "") -> str:
    return client.post("/api/library/items", json={"url": url, "title": title}).json()["data"]["item"]["id"]


def _clear_search_index() -> None:
    with SessionLocal() as db:
        try:
            db.execute(text("DELETE FROM library_search"))
            db.commit()
        except Exception:  # noqa: BLE001
            pytest.skip("FTS 不可用")


# --------------------------------------------------------------------------
# 1. search index must include rows that predate the migration
# --------------------------------------------------------------------------

def test_reindex_makes_pre_existing_items_searchable(client):
    first = _item(client, "https://example.com/pre-existing", "把时间留给好奇心")
    _seed_transcript(first)
    _clear_search_index()

    with SessionLocal() as db:
        assert library_service.search_ids(db, "好奇心") == set(), "索引应为空（模拟迁移前数据）"

    with SessionLocal() as db:
        assert library_service.reindex_search(db) >= 1
        db.commit()

    with SessionLocal() as db:
        ids = library_service.search_ids(db, "好奇心")
        assert ids is not None and first in ids

    listed = client.get("/api/library/items", params={"q": "好奇心"}).json()["data"]["items"]
    assert [item["id"] for item in listed] == [first]


# --------------------------------------------------------------------------
# 2. article archiving must replace the URL placeholder title/author
# --------------------------------------------------------------------------

def test_article_archive_replaces_url_title(client, monkeypatch):
    # A bare-host URL is stored as kind=link, so use a path that parses as an
    # article but still keeps the URL as the placeholder title.
    created = client.post("/api/library/items", json={"url": "https://example.com/posts/why"}).json()["data"]
    item_id = created["item"]["id"]
    assert created["item"]["title"] == "https://example.com/posts/why", "初始标题就是 URL 占位"

    monkeypatch.setattr(article_service, "fetch_html", lambda url: ("https://example.com/posts/why", ARTICLE_HTML))
    monkeypatch.setattr(article_service, "download_images", lambda images, iid: {})

    job = client.post(f"/api/library/items/{item_id}/archive").json()["data"]["job"]
    job_service.execute_job(job["id"])

    detail = client.get(f"/api/library/items/{item_id}").json()["data"]
    assert detail["title"].startswith("收藏不是终点")
    assert detail["author"] == "日常思考"
    assert detail["archive_status"] == "ready"


# --------------------------------------------------------------------------
# 3 & 4. chapters and a real subtitle track come from the transcript
# --------------------------------------------------------------------------

def test_chapters_and_vtt_from_trusted_transcript(client):
    item_id = _item(client, "https://www.bilibili.com/video/BV1u9em63E2q", "章节测试")
    long_segments = [
        {"start": 0.0, "end": 60.0, "text": "开场：这一期的主题"},
        {"start": 300.0, "end": 360.0, "text": "第二段：留存与上下文"},
        {"start": 620.0, "end": 700.0, "text": "第三段：建立连接"},
    ]
    with SessionLocal() as db:
        transcript_service.persist(db, item_id, {
            "language": "zh", "source": "remote-asr", "timestamps_trusted": True,
            "full_text": " ".join(s["text"] for s in long_segments), "segments": long_segments,
        })
        db.commit()

    chapters = client.get(f"/api/library/items/{item_id}/chapters").json()["data"]
    assert len(chapters) == 3
    assert chapters[0]["start"] == 0.0
    assert chapters[1]["start"] == 300.0
    assert all(chapter["end"] > chapter["start"] for chapter in chapters)

    # Subtitle track is written when a transcript job finishes.
    vtt = transcript_service.write_vtt(item_id, long_segments)
    assert vtt is not None and vtt.is_file()
    body = vtt.read_text(encoding="utf-8")
    assert body.startswith("WEBVTT")
    assert "00:05:00.000 --> 00:06:00.000" in body


def test_chapters_are_empty_without_trusted_timestamps(client):
    item_id = _item(client, "https://www.bilibili.com/video/BV1u9em63E2q", "无时间戳")
    with SessionLocal() as db:
        transcript_service.persist(db, item_id, {
            "language": "zh", "source": "asr", "timestamps_trusted": False,
            "full_text": "一段没有时间戳的文本", "segments": SEGMENTS,
        })
        db.commit()
    assert client.get(f"/api/library/items/{item_id}/chapters").json()["data"] == []


def test_subtitle_asset_is_served_as_vtt(client):
    item_id = _item(client, "https://www.bilibili.com/video/BV1u9em63E2q", "字幕服务")
    vtt = transcript_service.write_vtt(item_id, SEGMENTS)
    with SessionLocal() as db:
        asset = Asset(item_id=item_id, kind="subtitle", rel_path=storage.relative_to_archive(vtt), bytes=vtt.stat().st_size)
        db.add(asset)
        db.commit()
        asset_id = asset.id

    response = client.get(f"/api/library/assets/{asset_id}")
    assert response.status_code == 200
    assert response.headers["content-type"].startswith("text/vtt")


# --------------------------------------------------------------------------
# 5. highlights
# --------------------------------------------------------------------------

def test_annotations_roundtrip(client):
    item_id = _item(client, "https://example.com/posts/highlight", "标记测试")

    created = client.post(f"/api/library/items/{item_id}/annotations",
                          json={"block_id": "b7", "quote": "保存，不是把内容藏起来", "note": "核心句"})
    assert created.status_code == 200
    annotation = created.json()["data"]
    assert annotation["block_id"] == "b7"

    listed = client.get(f"/api/library/items/{item_id}/annotations").json()["data"]
    assert len(listed) == 1

    # Same block twice updates instead of duplicating.
    client.post(f"/api/library/items/{item_id}/annotations",
                json={"block_id": "b7", "note": "改过的想法"})
    listed = client.get(f"/api/library/items/{item_id}/annotations").json()["data"]
    assert len(listed) == 1 and listed[0]["note"] == "改过的想法"

    client.delete(f"/api/library/items/{item_id}/annotations/{annotation['id']}")
    assert client.get(f"/api/library/items/{item_id}/annotations").json()["data"] == []


# --------------------------------------------------------------------------
# 6. bulk organisation
# --------------------------------------------------------------------------

def test_bulk_actions(client):
    ids = [_item(client, f"https://example.com/bulk-{index}", f"批量 {index}") for index in range(3)]
    folder = client.post("/api/library/collections", json={"name": "批量夹"}).json()["data"]

    updated = client.post("/api/library/items/bulk",
                          json={"item_ids": ids, "action": "add_collection", "collection_id": folder["id"]})
    assert updated.json()["data"]["updated"] == 3
    listed = client.get("/api/library/items", params={"collection_id": folder["id"]}).json()["data"]["items"]
    assert len(listed) == 3

    client.post("/api/library/items/bulk", json={"item_ids": ids, "action": "later"})
    assert client.get("/api/library/items", params={"later": "true"}).json()["data"]["items"]

    client.post("/api/library/items/bulk", json={"item_ids": ids, "action": "trash"})
    assert client.get("/api/library/items").json()["data"]["items"] == []

    client.post("/api/library/items/bulk", json={"item_ids": ids, "action": "restore"})
    assert len(client.get("/api/library/items").json()["data"]["items"]) == 3

    bad = client.post("/api/library/items/bulk", json={"item_ids": ids, "action": "explode"})
    assert bad.status_code == 400


# --------------------------------------------------------------------------
# 7. collecting can queue follow-up work
# --------------------------------------------------------------------------

def test_collect_can_queue_archive_and_note(client):
    data = client.post("/api/library/items", json={
        "url": "https://www.bilibili.com/video/BV1u9em63E2q",
        "title": "收集即排队",
        "archive": True,
        "note": True,
    }).json()["data"]

    kinds = {job["kind"] for job in data["jobs"]}
    assert kinds == {"archive", "note"}
    detail = client.get(f"/api/library/items/{data['item']['id']}").json()["data"]
    assert detail["archive_status"] == "queued"
    assert detail["note_status"] == "queued"


def test_collect_without_flags_queues_nothing(client):
    data = client.post("/api/library/items", json={"url": "https://example.com/posts/quiet"}).json()["data"]
    assert data["jobs"] == []
    assert client.get("/api/library/jobs", params={"item_id": data["item"]["id"]}).json()["data"] == []


# --------------------------------------------------------------------------
# 8. articles can be summarised and asked about without a transcript
# --------------------------------------------------------------------------

def test_article_note_uses_article_body(client, monkeypatch, provider):
    item_id = _item(client, "https://example.com/posts/why")
    monkeypatch.setattr(article_service, "fetch_html", lambda url: ("https://example.com/posts/why", ARTICLE_HTML))
    monkeypatch.setattr(article_service, "download_images", lambda images, iid: {})
    job = client.post(f"/api/library/items/{item_id}/archive").json()["data"]["job"]
    job_service.execute_job(job["id"])

    captured = {}

    class RecordingFactory(_fake_gpt("# 文章笔记\n\n- 要点", answer="文章回答了这一点")):
        def from_config(self, config):
            instance = super().from_config(config)
            original = instance.summarize

            def summarize(source):
                captured["segments"] = len(source.segment)
                return original(source)

            instance.summarize = summarize
            return instance

    monkeypatch.setattr(note_service, "GPTFactory", RecordingFactory)

    note_job = client.post(f"/api/library/items/{item_id}/notes", json={}).json()["data"]["job"]
    job_service.execute_job(note_job["id"])

    detail = client.get(f"/api/library/items/{item_id}").json()["data"]
    jobs = client.get("/api/library/jobs", params={"item_id": item_id}).json()["data"]
    note_job_row = next(row for row in jobs if row["kind"] == "note")
    assert detail["note_status"] == "ready", note_job_row["error_code"] + " " + note_job_row["error_message"][:200]
    assert captured["segments"] > 5, "文章笔记应由正文段落组成"

    answer = client.post(f"/api/library/items/{item_id}/ask", json={"question": "核心是什么"}).json()["data"]
    assert answer["timestamps_trusted"] is False
    assert answer["citations"] == [], "没有时间线就不应给出可跳转时间点"
    assert answer["source"] == "article-body"


# --------------------------------------------------------------------------
# 9. "continue watching" is a server-side filter, not a page-local one
# --------------------------------------------------------------------------

def test_in_progress_filter_semantics(client):
    from app.services import library_service

    def make(url: str, duration: float | None = None) -> str:
        item_id = _item(client, url)
        with SessionLocal() as db:
            item = db.get(LibraryItem, item_id)
            item.duration_seconds = duration
            db.commit()
        return item_id

    barely = make("https://example.com/ip-barely", 600.0)      # 3s: effectively unstarted
    middle = make("https://example.com/ip-middle", 600.0)      # halfway
    finished = make("https://example.com/ip-finished", 600.0)  # 1s left
    no_duration = make("https://example.com/ip-article", None) # article: no duration
    trashed = make("https://example.com/ip-trashed", 600.0)

    with SessionLocal() as db:
        library_service.save_progress(db, barely, position_seconds=3)
        library_service.save_progress(db, middle, position_seconds=300)
        library_service.save_progress(db, finished, position_seconds=599)
        library_service.save_progress(db, no_duration, position_seconds=60)
        library_service.save_progress(db, trashed, position_seconds=120)
        db.commit()
    client.post(f"/api/library/items/{trashed}/trash")

    # A page of 2 keeps the resumable items off page one; the filter must not care.
    ids = {item["id"] for item in
           client.get("/api/library/items", params={"in_progress": "true", "limit": 10}).json()["data"]["items"]}
    assert middle in ids, "进行中的条目应出现"
    assert no_duration in ids, "没有时长的内容按可续看处理"
    assert barely not in ids, "刚开头的不算继续观看"
    assert finished not in ids, "已看完的不算继续观看"
    assert trashed not in ids, "回收站里的不出现"

    with SessionLocal() as db:
        page = library_service.list_items(db, in_progress=True, limit=10)
        assert len(page["items"]) == len({item["id"] for item in page["items"]}), "不应出现重复行"

    # Same item appended after page one of the normal list must still be returned.
    first_page = client.get("/api/library/items", params={"limit": 2}).json()["data"]["items"]
    first_ids = {item["id"] for item in first_page}
    assert middle not in first_ids, "该条目应落在第二页，才能证明过滤与分页无关"
    assert middle in ids


# --------------------------------------------------------------------------
# 10. article reading counts as progress (not only video seconds)
# --------------------------------------------------------------------------

def test_article_anchor_makes_item_resumable(client):
    from app.services import library_service

    item_id = _item(client, "https://example.com/posts/resume-me", "阅读中的文章")
    with SessionLocal() as db:
        library_service.save_progress(db, item_id, anchor={"block": "b40", "offset": 0.5})
        db.commit()

    resumed = client.get("/api/library/items", params={"in_progress": "true"}).json()["data"]["items"]
    assert [item["id"] for item in resumed] == [item_id], "只保存段落锚点的文章也应出现在继续阅读里"


# --------------------------------------------------------------------------
# 11. short Chinese queries still search the body (no silent degradation)
# --------------------------------------------------------------------------

def test_two_character_query_searches_transcript_and_notes(client):
    item_id = _item(client, "https://www.bilibili.com/video/BV1u9em63E2q", "短词检索")
    _seed_transcript(item_id)
    with SessionLocal() as db:
        transcript = db.get(transcript_service.Transcript, item_id)
        transcript.full_text = "我们在咖啡厅聊了麻雀与城市的关系"
        db.commit()

    for query in ("咖啡", "麻雀"):
        hits = client.get("/api/library/items", params={"q": query}).json()["data"]["items"]
        assert [item["id"] for item in hits] == [item_id], f"{query} 应命中转写正文"


# --------------------------------------------------------------------------
# 12. export
# --------------------------------------------------------------------------

def _ready_article(client, monkeypatch, item_id):
    monkeypatch.setattr(article_service, "fetch_html", lambda url: (url, ARTICLE_HTML))
    monkeypatch.setattr(article_service, "download_images", lambda images, iid: {})
    job = client.post(f"/api/library/items/{item_id}/archive").json()["data"]["job"]
    job_service.execute_job(job["id"])


def test_export_note_transcript_and_subtitles(client, monkeypatch, provider):
    video = _item(client, "https://www.bilibili.com/video/BV1u9em63E2q", "导出测试")
    _seed_transcript(video)
    null = transcript_service.write_vtt(video, SEGMENTS)
    with SessionLocal() as db:
        db.add(Asset(item_id=video, kind="subtitle", rel_path=storage.relative_to_archive(null),
                     bytes=null.stat().st_size))
        note_service.persist(db, video, {"markdown": "## 要点\n\n- 导出正文", "model_name": "m"})
        db.commit()

    note = client.get(f"/api/library/items/{video}/export/note")
    assert note.status_code == 200 and "导出正文" in note.text
    assert "attachment" in note.headers["content-disposition"]

    transcript = client.get(f"/api/library/items/{video}/export/transcript")
    assert transcript.status_code == 200 and "[01:05]" in transcript.text

    subs = client.get(f"/api/library/items/{video}/export/subtitles")
    assert subs.status_code == 200 and subs.text.startswith("WEBVTT")

    package = client.get(f"/api/library/items/{video}/export-package.zip")
    assert package.status_code == 200
    assert package.headers["content-type"] == "application/zip"
    import io, zipfile
    with zipfile.ZipFile(io.BytesIO(package.content)) as bundle:
        names = bundle.namelist()
    assert any(name.endswith("subtitles.vtt") for name in names)
    assert "笔记.md" in names


def test_export_reports_missing_artifacts_instead_of_faking(client):
    item_id = _item(client, "https://example.com/posts/nothing-yet", "还没内容")
    for kind in ("note", "transcript", "subtitles"):
        response = client.get(f"/api/library/items/{item_id}/export/{kind}")
        assert response.status_code == 404, kind
        assert response.json()["code"] == "export_not_ready"
    package = client.get(f"/api/library/items/{item_id}/export-package.zip")
    assert package.status_code == 404


# --------------------------------------------------------------------------
# 13. trash purge actually deletes (rows and files)
# --------------------------------------------------------------------------

def test_trash_purge_removes_rows_and_files(client):
    item_id = _item(client, "https://example.com/posts/purge-me", "待清空")
    folder = storage.item_dir(item_id)
    (folder / "media").mkdir(parents=True, exist_ok=True)
    (folder / "media" / "video.mp4").write_bytes(b"x" * 32)

    client.post(f"/api/library/items/{item_id}/trash")
    preview = client.get("/api/library/trash/preview").json()["data"]
    assert preview["items"] == 1

    # Requires an explicit confirmation.
    assert client.post("/api/library/trash/purge").status_code == 400

    purged = client.post("/api/library/trash/purge?confirm=true").json()["data"]
    assert purged["items"] == 1

    # The row is gone from both lists and the files are gone from disk.
    assert client.get("/api/library/items", params={"trashed": "true"}).json()["data"]["items"] == []
    assert client.get(f"/api/library/items/{item_id}").status_code == 404
    assert not folder.exists()


# --------------------------------------------------------------------------
# 14. a failing note job must not hide an existing note version
# --------------------------------------------------------------------------

def test_failed_note_job_keeps_ready_status_when_version_exists(client, monkeypatch, provider):
    item_id = _item(client, "https://www.bilibili.com/video/BV1u9em63E2q", "已有笔记")
    _seed_transcript(item_id)
    with SessionLocal() as db:
        note_service.persist(db, item_id, {"markdown": "# 已有笔记\n\n- 正文", "model_name": "m"})
        item = db.get(LibraryItem, item_id)
        item.note_status = "ready"
        db.commit()

    # A retry that cannot succeed (unknown provider) must not flip the item to
    # failed while the earlier note is still readable.
    job = client.post(
        f"/api/library/items/{item_id}/notes",
        json={"provider_id": "does-not-exist"},
    ).json()["data"]["job"]
    job_service.execute_job(job["id"])

    detail = client.get(f"/api/library/items/{item_id}").json()["data"]
    assert detail["note_status"] == "ready", "旧笔记仍可读，状态不应变成 failed"
    versions = client.get(f"/api/library/items/{item_id}/notes").json()["data"]
    assert len(versions) == 1
    assert client.get(f"/api/library/items/{item_id}/export/note").status_code == 200


# --------------------------------------------------------------------------
# 15. article body is searchable, citations are validated
# --------------------------------------------------------------------------

def test_article_body_is_searchable(client, monkeypatch):
    item_id = _item(client, "https://example.com/posts/searchable")
    monkeypatch.setattr(article_service, "fetch_html", lambda url: (url, ARTICLE_HTML))
    monkeypatch.setattr(article_service, "download_images", lambda images, iid: {})
    job = client.post(f"/api/library/items/{item_id}/archive").json()["data"]["job"]
    job_service.execute_job(job["id"])

    # A phrase that only exists in the article body snapshot.
    with SessionLocal() as db:
        library_service.index_item_search(db, item_id)
        db.commit()
        ids = library_service.search_ids(db, "未来的自己留下")
        assert ids is not None and item_id in ids, "文章正文应进入检索索引"

    hits = client.get("/api/library/items", params={"q": "未来的自己留下"}).json()["data"]["items"]
    assert [item["id"] for item in hits] == [item_id]


def test_citations_are_validated_against_transcript(client, monkeypatch, provider):
    item_id = _item(client, "https://www.bilibili.com/video/BV1u9em63E2q", "引用校验")
    _seed_transcript(item_id)
    with SessionLocal() as db:
        item = db.get(LibraryItem, item_id)
        item.duration_seconds = 300.0  # shorter than the fabricated citation
        db.commit()

    monkeypatch.setattr(
        note_service, "GPTFactory",
        _fake_gpt("", answer="真的点 [01:05]，越界点 [99:00]，不存在的点 [02:00]。"),
    )
    data = client.post(f"/api/library/items/{item_id}/ask", json={"question": "重点是什么"}).json()["data"]
    seconds = {citation["seconds"] for citation in data["citations"]}
    assert 65 in seconds, "真实存在的时间点应保留"
    assert 5940 not in seconds, "超出时长的时间点必须丢弃"
    assert 120 not in seconds, "转写里没有的时间点必须丢弃"


def test_article_anchors_use_real_block_ids(client, monkeypatch, provider):
    item_id = _item(client, "https://example.com/posts/anchors")
    monkeypatch.setattr(article_service, "fetch_html", lambda url: (url, ARTICLE_HTML))
    monkeypatch.setattr(article_service, "download_images", lambda images, iid: {})
    job = client.post(f"/api/library/items/{item_id}/archive").json()["data"]["job"]
    job_service.execute_job(job["id"])

    article = client.get(f"/api/library/items/{item_id}/article").json()["data"]
    real_ids = [block["id"] for block in article["blocks"]]

    monkeypatch.setattr(note_service, "GPTFactory", _fake_gpt("", answer="参见 [§2] 与 [§999]。"))
    data = client.post(f"/api/library/items/{item_id}/ask", json={"question": "讲什么"}).json()["data"]

    anchors = data["anchors"]
    assert anchors, "文章回答应给出段落锚点"
    for anchor in anchors:
        assert anchor["block_id"] in real_ids, f"锚点必须是真实 block id，得到 {anchor['block_id']}"
    assert len(anchors) == 1, "不存在的段落号应被丢弃"


# --------------------------------------------------------------------------
# 16. article search survives ordinary item updates
# --------------------------------------------------------------------------

def test_article_search_survives_item_updates(client, monkeypatch):
    item_id = _item(client, "https://example.com/posts/durable-search")
    monkeypatch.setattr(article_service, "fetch_html", lambda url: (url, ARTICLE_HTML))
    monkeypatch.setattr(article_service, "download_images", lambda images, iid: {})
    job = client.post(f"/api/library/items/{item_id}/archive").json()["data"]["job"]
    job_service.execute_job(job["id"])

    phrase = "未来的自己留下"
    assert [i["id"] for i in client.get("/api/library/items", params={"q": phrase}).json()["data"]["items"]] == [item_id]

    # A star / tag / later / trash cycle must not blank the indexed body.
    client.patch(f"/api/library/items/{item_id}", json={"starred": True})
    assert [i["id"] for i in client.get("/api/library/items", params={"q": phrase}).json()["data"]["items"]] == [item_id]

    client.patch(f"/api/library/items/{item_id}", json={"tags": ["搜索"]})
    assert [i["id"] for i in client.get("/api/library/items", params={"q": phrase}).json()["data"]["items"]] == [item_id]

    client.post(f"/api/library/items/{item_id}/trash")
    trashed = client.get("/api/library/items", params={"q": phrase, "trashed": "true"}).json()["data"]["items"]
    assert [i["id"] for i in trashed] == [item_id]


def test_short_query_matches_article_body(client, monkeypatch):
    item_id = _item(client, "https://example.com/posts/short-query")
    monkeypatch.setattr(article_service, "fetch_html", lambda url: (url, ARTICLE_HTML))
    monkeypatch.setattr(article_service, "download_images", lambda images, iid: {})
    job = client.post(f"/api/library/items/{item_id}/archive").json()["data"]["job"]
    job_service.execute_job(job["id"])

    # Two characters go through the LIKE fallback, which must include the body.
    hits = client.get("/api/library/items", params={"q": "收藏"}).json()["data"]["items"]
    assert [i["id"] for i in hits] == [item_id]


# --------------------------------------------------------------------------
# 17. canonical URLs dedupe, and a second share appends a source
# --------------------------------------------------------------------------

def test_article_urls_dedupe_across_tracking_params(client):
    first = client.post("/api/library/items", json={
        "url": "https://example.com/posts/dedupe?utm_source=weibo#section",
    }).json()["data"]
    second = client.post("/api/library/items", json={
        "url": "https://example.com/posts/dedupe?utm_medium=email",
    }).json()["data"]

    assert first["created"] is True
    assert second["created"] is False, "只有跟踪参数不同应视为同一条内容"
    assert second["item"]["id"] == first["item"]["id"]

    with SessionLocal() as db:
        rows = db.execute(
            select(ItemSource).where(ItemSource.item_id == first["item"]["id"])
        ).scalars().all()
        urls = {row.source_url for row in rows}
    assert len(urls) == 2, "第二次分享的链接应作为附加来源保留"


# --------------------------------------------------------------------------
# 18. progress: the newest explicit event wins
# --------------------------------------------------------------------------

def test_progress_ignores_older_event(client):
    from datetime import datetime, timedelta, timezone

    item_id = _item(client, "https://example.com/posts/progress-order", "进度顺序")
    newer = datetime.now(timezone.utc)
    older = newer - timedelta(minutes=5)

    applied = client.put(f"/api/library/items/{item_id}/progress", json={
        "position_seconds": 120, "event_time": newer.isoformat(),
    }).json()["data"]
    assert applied["applied"] is True and applied["position_seconds"] == 120

    stale = client.put(f"/api/library/items/{item_id}/progress", json={
        "position_seconds": 30, "event_time": older.isoformat(),
    }).json()["data"]
    assert stale["applied"] is False, "较旧的事件不应覆盖较新的进度"
    assert stale["position_seconds"] == 120


# --------------------------------------------------------------------------
# 19. image downloads re-validate every redirect hop
# --------------------------------------------------------------------------

def test_image_redirect_to_private_host_is_rejected(monkeypatch):
    class Redirect:
        status_code = 302
        headers = {"location": "http://127.0.0.1/internal.png"}

        def close(self):
            pass

    monkeypatch.setattr(article_service.requests, "get", lambda *a, **k: Redirect())
    with pytest.raises(article_service.ArticleError):
        article_service._open_public("https://example.com/public.png")
