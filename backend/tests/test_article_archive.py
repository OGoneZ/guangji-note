"""Article extraction, offline snapshot and reader endpoints.

Network is never used: HTML comes from fixtures and the downloader is either
monkeypatched or expected to fail.
"""

from pathlib import Path
import sys

import pytest

BACKEND_DIR = Path(__file__).resolve().parents[1]
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from app.db.engine import SessionLocal  # noqa: E402
from app.db.models.library import Job  # noqa: E402
from app.services import article_service, job_service, storage  # noqa: E402

ARTICLE_HTML = """
<!doctype html><html><head>
<title>收藏不是终点</title>
<meta property="og:title" content="收藏不是终点：建立一个真正会用的知识系统">
<meta name="author" content="日常思考">
<script>window.tracker = 1;</script>
<style>body{color:red}</style>
</head><body>
<nav><a href="/">首页</a><a href="/about">关于</a></nav>
<article>
  <h1>收藏不是终点</h1>
  <h2>从收藏到理解</h2>
  <p>把值得留下的内容收进来，把注意力留给真正想读的文字。我们常常在看到一篇好文章时先点下收藏，
     那一刻收藏像是一种承诺：等到有时间的时候，我会回来认真读完。</p>
  <p onclick="steal()">但一个好的收藏库不应该只是链接的仓库。它应该让你在下一次打开时仍能记得
     自己为什么留下它，也能迅速找到想要继续的位置。</p>
  <figure><img src="/images/reading.jpg" alt="阅读室"><figcaption>一张图说明</figcaption></figure>
  <blockquote>保存，不是把内容藏起来，而是给未来的自己留下一条回来的路。</blockquote>
  <ul><li>第一条要点，说明收藏需要上下文。</li><li>第二条要点，说明笔记应该属于自己。</li></ul>
  <pre>archive.keep(original);</pre>
  <h2>回到生活与实践</h2>
  <p>当阅读不再被下载表单打断，我们才有机会真正进入内容。读完后把一个想法带到生活里尝试，
     再回来补上一句新的观察，这样才算是真的读过。</p>
</article>
<footer>版权所有</footer>
</body></html>
"""

THIN_HTML = "<html><body><nav>菜单</nav><p>太短</p></body></html>"


def test_extract_keeps_structure_and_drops_scripts():
    extracted = article_service.extract(ARTICLE_HTML, "https://example.com/posts/why")
    assert extracted.title == "收藏不是终点：建立一个真正会用的知识系统"
    assert extracted.author == "日常思考"

    kinds = [block["type"] for block in extracted.blocks]
    assert kinds.count("heading") >= 2
    assert "quote" in kinds
    assert "list" in kinds
    assert "code" in kinds
    assert "image" in kinds

    text = " ".join(block["text"] for block in extracted.blocks)
    assert "window.tracker" not in text
    assert "首页" not in text
    assert "版权所有" not in text
    assert all("%" not in block["id"] for block in extracted.blocks)
    assert extracted.images[0]["url"] == "https://example.com/images/reading.jpg"


def test_extract_rejects_thin_pages():
    with pytest.raises(article_service.ArticleError) as info:
        article_service.extract(THIN_HTML, "https://example.com/empty")
    assert info.value.code == "content_not_extracted"


@pytest.mark.parametrize(
    "url",
    [
        "http://127.0.0.1/admin",
        "http://localhost:8483/api/library/items",
        "http://10.0.0.5/internal",
        "http://169.254.169.254/latest/meta-data/",
        "file:///etc/passwd",
    ],
)
def test_private_and_non_http_targets_are_blocked(url):
    with pytest.raises(article_service.ArticleError):
        article_service._assert_public_host(url)


def test_publish_writes_snapshot_and_manifest(client):
    item_id = client.post("/api/library/items", json={"url": "https://example.com/posts/why"}).json()["data"]["item"]["id"]
    extracted = article_service.extract(ARTICLE_HTML, "https://example.com/posts/why")
    published = article_service.publish_article(
        item_id, extracted, {"platform": "web", "source_url": "https://example.com/posts/why"}
    )

    assert published["article"]["reading_seconds"] > 0
    on_disk = storage.item_dir(item_id) / "article" / "article.json"
    assert on_disk.is_file()
    assert (storage.item_dir(item_id) / "manifest.json").is_file()

    # Images that could not be localised must not be rendered as remote URLs.
    for block in published["article"]["blocks"]:
        if block["type"] == "image":
            assert block["src"].startswith(f"/api/library/items/{item_id}/resources/")


def test_article_job_reaches_ready_and_serves_blocks(client, monkeypatch):
    item_id = client.post(
        "/api/library/items",
        json={"url": "https://example.com/posts/why", "title": "收藏不是终点"},
    ).json()["data"]["item"]["id"]

    monkeypatch.setattr(article_service, "fetch_html", lambda url: ("https://example.com/posts/why", ARTICLE_HTML))
    monkeypatch.setattr(article_service, "download_images", lambda images, iid: {})

    job = client.post(f"/api/library/items/{item_id}/archive").json()["data"]["job"]
    job_service.execute_archive(job["id"])

    detail = client.get(f"/api/library/items/{item_id}").json()["data"]
    assert detail["archive_status"] == "ready"
    assert detail["reading_seconds"] > 0

    article = client.get(f"/api/library/items/{item_id}/article").json()["data"]
    assert article["blocks"], "reader needs structured blocks"
    assert any(block["type"] == "heading" for block in article["blocks"])


def test_extraction_failure_keeps_collection_as_link(client, monkeypatch):
    item_id = client.post("/api/library/items", json={"url": "https://example.com/dynamic"}).json()["data"]["item"]["id"]

    monkeypatch.setattr(article_service, "fetch_html", lambda url: ("https://example.com/dynamic", THIN_HTML))

    job = client.post(f"/api/library/items/{item_id}/archive").json()["data"]["job"]
    job_service.execute_archive(job["id"])

    detail = client.get(f"/api/library/items/{item_id}").json()["data"]
    assert detail["archive_status"] == "failed"
    with SessionLocal() as db:
        record = db.get(Job, job["id"])
        assert record.error_code == "content_not_extracted"
    # The bookmark itself is untouched.
    assert client.get("/api/library/items").json()["data"]["items"][0]["id"] == item_id
    missing = client.get(f"/api/library/items/{item_id}/article")
    assert missing.status_code == 404
    assert missing.json()["code"] == "article_not_archived"


def test_resource_endpoint_rejects_path_traversal(client):
    item_id = client.post("/api/library/items", json={"url": "https://example.com/x"}).json()["data"]["item"]["id"]
    response = client.get(f"/api/library/items/{item_id}/resources/..%2F..%2Fmanifest.json")
    assert response.status_code in (400, 404)


def test_resource_endpoint_serves_local_image(client):
    item_id = client.post("/api/library/items", json={"url": "https://example.com/y"}).json()["data"]["item"]["id"]
    folder = storage.item_dir(item_id) / "article" / "resources"
    folder.mkdir(parents=True, exist_ok=True)
    (folder / "abc123.jpg").write_bytes(b"\xff\xd8\xff\xe0fake-jpeg")

    response = client.get(f"/api/library/items/{item_id}/resources/abc123.jpg")
    assert response.status_code == 200
    assert response.headers["content-type"] == "image/jpeg"
    assert "immutable" in response.headers["cache-control"]


def test_block_ids_are_unique_in_mixed_articles():
    extracted = article_service.extract(ARTICLE_HTML, "https://example.com/posts/why")
    ids = [block["id"] for block in extracted.blocks]
    assert len(ids) == len(set(ids)), f"重复的 block id: {len(ids) - len(set(ids))} 个"
