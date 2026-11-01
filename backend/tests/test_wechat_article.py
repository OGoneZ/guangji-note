"""WeChat MP extraction: page states, short shares, fidelity rules, wiring.

Fixtures under ``tests/fixtures/wechat`` are reduced real pages: the full
2–3 MB originals were cut down to the slice the extractor reads, and
``scripts/wechat_make_fixture.py`` refuses to write a fixture whose extraction
differs from the original. ``scripts/wechat_fidelity.py`` runs the whole
97-page corpus; that one is not a CI test because the samples are third-party
pages and stay out of the repository.
"""

from pathlib import Path
import sys

import pytest

BACKEND_DIR = Path(__file__).resolve().parents[1]
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from app.db.engine import SessionLocal  # noqa: E402
from app.db.models.library import Job  # noqa: E402
from app.services import article_service, ingestion_service, job_service, wechat_article  # noqa: E402
from app.services.wechat_article import WechatError  # noqa: E402

FIXTURES = Path(__file__).parent / "fixtures" / "wechat"
SAMPLE_URL = "https://mp.weixin.qq.com/s/SuHla75ppkRi6uow-lnWFg"


def fixture(name: str) -> str:
    return (FIXTURES / f"{name}.html").read_text(encoding="utf-8", errors="replace")


def extract(name: str):
    return wechat_article.extract(fixture(name), SAMPLE_URL)


# --------------------------------------------------------------------------
# page states: HTTP 200 pages that are not readable content
# --------------------------------------------------------------------------

@pytest.mark.parametrize(
    "name, code",
    [
        ("page_deleted", "deleted"),
        ("page_violation", "violation"),
        ("page_empty", "empty_page"),
    ],
)
def test_platform_error_pages_are_classified_not_swallowed(name, code):
    with pytest.raises(WechatError) as caught:
        extract(name)
    assert caught.value.code == code
    # The reader shows this instead of a generic "生成失败".
    assert caught.value.source_status
    assert caught.value.message


def test_deleted_status_fits_the_source_status_column():
    with pytest.raises(WechatError) as caught:
        extract("page_deleted")
    # source_status is VARCHAR(16); a longer code would be truncated by SQLite.
    for code, status in wechat_article.SOURCE_STATUS.items():
        assert len(status) <= 16, f"{code} → {status} 超过列宽"


# --------------------------------------------------------------------------
# long-form posts
# --------------------------------------------------------------------------

def test_semantic_article_keeps_structure_code_and_images():
    article = extract("article_semantic")
    kinds = [block["type"] for block in article.blocks]

    assert article.kind == "article"
    assert article.heading_source == "semantic"
    assert kinds.count("heading") >= 5
    assert "code" in kinds, "代码块是这类文章的核心内容"
    assert article.images, "配图不能为空"
    assert article.title and article.account and article.published_at


def test_block_ids_are_unique_and_ordered():
    article = extract("article_semantic")
    ids = [block["id"] for block in article.blocks]
    assert len(ids) == len(set(ids))
    assert ids == [f"b{index}" for index in range(1, len(ids) + 1)]


def test_heading_levels_start_at_two():
    article = extract("article_semantic")
    levels = [block["level"] for block in article.blocks if block["type"] == "heading"]
    # WeChat's own h1 is a section name; the reader renders the title itself.
    assert min(levels) >= 2


def test_article_without_any_heading_signal_declares_none():
    article = extract("article_no_heading")
    assert article.heading_source == "none"
    assert article.text_chars > 500


def test_article_ratio_is_not_inflated_by_code_blocks():
    """A +15% text gap once looked like duplicated content; it was code text."""
    article = extract("article_semantic")
    prose = article.text_chars - sum(
        len(block.get("text") or "") for block in article.blocks if block["type"] == "code"
    )
    assert prose < article.text_chars


# --------------------------------------------------------------------------
# short shares: valid content, no #js_content
# --------------------------------------------------------------------------

def test_text_share_is_content_not_an_empty_page():
    article = extract("short_text")
    assert article.kind == "short"
    assert article.blocks, "文本分享的正文就是那一小段话"
    assert article.published_at, "短内容页也有 d.ct_str"


def test_image_share_reads_description_and_pictures():
    article = extract("short_image")
    assert article.kind in ("article", "short", "image_only")
    assert article.images, "图片分享的主体是图"
    assert article.text_chars > 100, "正文在 meta description 里"
    assert article.account, "号名在 d.nick_name 里，不在 window.nickname"


def test_image_share_drops_flagged_qr_codes():
    article = extract("short_image")
    # The page lists 13 cdn_url entries; 4 carry is_qr_code=1.
    assert len(article.images) == 9


# --------------------------------------------------------------------------
# fidelity rules that the corpus forced
# --------------------------------------------------------------------------

FILLER = "这一段用来让页面越过低产出保护阈值，真实长文的正文量远大于测试片段。"

HIDDEN_COPY_HTML = f"""
<html><body><div id="js_content">
  <p>这一段在页面上可见，是真正的正文内容，长度足够用来做判断依据。{FILLER}</p>
  <p style="visibility:hidden;opacity:0">这一段在页面上可见，是真正的正文内容，长度足够用来做判断依据。{FILLER}</p>
  <p style="visibility:hidden">这一段只在隐藏层出现，可见层没有副本，因此必须保留下来，它的用词与上面两段完全不同，重合率判据应当把它认成唯一副本而不是重复副本。</p>
</div></body></html>
"""

TAIL_PROMO_HTML = f"""
<html><body><div id="js_content">
  <p>第一条真实内容：文章正文从这里开始，叙述了某个值得记录的结论。{FILLER}</p>
  <p>长按识别二维码查看原文</p>
  <p>第二条真实内容：紧跟推广语之后的段落，删掉推广时不能连它一起删。{FILLER}</p>
  <p>点个在看你最好看</p>
</div></body></html>
"""


def test_hidden_duplicate_is_dropped_but_unique_hidden_copy_is_kept():
    article = wechat_article.extract(HIDDEN_COPY_HTML, SAMPLE_URL)
    texts = [block.get("text") or "" for block in article.blocks]

    assert sum("真正的正文内容" in text for text in texts) == 1
    assert any("必须保留下来" in text for text in texts)


def test_tail_promo_is_removed_without_eating_following_content():
    article = wechat_article.extract(TAIL_PROMO_HTML, SAMPLE_URL)
    texts = [block.get("text") or "" for block in article.blocks]

    assert not any("二维码" in text for text in texts)
    assert any("第二条真实内容" in text for text in texts), "推广语之后的正文被误删"


def test_removed_blocks_are_recorded_for_regression():
    article = wechat_article.extract(TAIL_PROMO_HTML, SAMPLE_URL)
    assert article.stripped, "剥离必须留下 provenance，否则无法排查回归"
    assert all("rule" in entry for entry in article.stripped)


MEDIA_HTML = f"""
<html><body><div id="js_content">
  <p>表格前的说明段落，用来保证提取结果不是空的。{FILLER}</p>
  <table>
    <tr><th>维度</th><th>结论</th></tr>
    <tr><td>价格</td><td>跌破 16 万</td></tr>
  </table>
  <mpvoice data-title="访谈音频"></mpvoice>
  <p>表格后的说明段落，同样是有内容的正文，不能被丢掉。{FILLER}</p>
</div></body></html>
"""


def test_table_rows_and_media_placeholders_survive():
    article = wechat_article.extract(MEDIA_HTML, SAMPLE_URL)
    texts = [block.get("text") or "" for block in article.blocks]

    assert any("价格" in text and "跌破 16 万" in text for text in texts)
    assert any("访谈音频" in text for text in texts), "mpvoice 应留占位而不是消失"


# --------------------------------------------------------------------------
# collection wiring
# --------------------------------------------------------------------------

def test_wechat_link_is_collected_as_its_own_platform():
    parsed = ingestion_service.parse_link(
        "https://mp.weixin.qq.com/s?__biz=MzI2NDk5NzA0Mw==&mid=2247508420&idx=1&sn=abc123"
        "&scene=21&chksm=xyz#wechat_redirect"
    )
    assert parsed.platform == "wechat"
    assert parsed.kind == "article"
    assert parsed.source_id == "MzI2NDk5NzA0Mw==:abc123"
    # scene/chksm/fragment are per-share noise and must not create duplicates.
    assert "scene" not in parsed.canonical_url
    assert "chksm" not in parsed.canonical_url
    assert parsed.canonical_url.endswith("__biz=MzI2NDk5NzA0Mw%3D%3D&idx=1&mid=2247508420&sn=abc123")


def test_short_share_link_keeps_its_token():
    parsed = ingestion_service.parse_link(
        "https://mp.weixin.qq.com/s/SuHla75ppkRi6uow-lnWFg?scene=21"
    )
    assert parsed.platform == "wechat"
    assert parsed.source_id == "SuHla75ppkRi6uow-lnWFg"
    assert parsed.canonical_url == "https://mp.weixin.qq.com/s/SuHla75ppkRi6uow-lnWFg"


def test_same_post_shared_twice_collapses_to_one_item(client):
    first = client.post(
        "/api/library/items",
        json={"url": "https://mp.weixin.qq.com/s/SuHla75ppkRi6uow-lnWFg?scene=21&from=timeline"},
    ).json()["data"]
    second = client.post(
        "/api/library/items",
        json={"url": "https://mp.weixin.qq.com/s/SuHla75ppkRi6uow-lnWFg?scene=1#rd"},
    ).json()["data"]

    assert second["created"] is False
    assert second["item"]["id"] == first["item"]["id"]


# --------------------------------------------------------------------------
# archive job: dispatch, metadata, page-state surfacing
# --------------------------------------------------------------------------

def _archive(client, monkeypatch, url: str, html: str) -> tuple[str, dict]:
    item_id = client.post("/api/library/items", json={"url": url}).json()["data"]["item"]["id"]
    monkeypatch.setattr(article_service, "fetch_html", lambda _url: (url, html))
    monkeypatch.setattr(article_service, "download_images", lambda images, iid: {
        image["slot"]: f"/api/library/items/{iid}/resources/{image['slot']}.jpg"
        for image in images
    })
    job = client.post(f"/api/library/items/{item_id}/archive").json()["data"]["job"]
    job_service.execute_archive(job["id"])
    with SessionLocal() as db:
        record = db.get(Job, job["id"])
        outcome = {"code": record.error_code, "status": record.status}
    return item_id, outcome


def test_archive_publishes_wechat_metadata_at_top_level(client, monkeypatch):
    url = "https://mp.weixin.qq.com/s/SuHla75ppkRi6uow-lnWFg"
    item_id, outcome = _archive(client, monkeypatch, url, fixture("short_image"))

    assert outcome == {"code": "", "status": "ready"}
    article = client.get(f"/api/library/items/{item_id}/article").json()["data"]
    assert article["kind"] in ("article", "short", "image_only")
    assert article["heading_source"]
    assert article["account"], "公众号名要能进快照"
    # The reader's block contract is untouched.
    assert set(article["blocks"][0]) <= {"id", "type", "text", "level", "ordered", "src", "slot"}

    detail = client.get(f"/api/library/items/{item_id}").json()["data"]
    assert detail["source_status"] == "accessible"
    with SessionLocal() as db:
        from app.db.models.library import LibraryItem

        # body_text feeds FTS and highlight anchors; short shares need it too.
        assert db.get(LibraryItem, item_id).body_text


def test_short_share_archive_is_not_rejected_for_being_thin(client, monkeypatch):
    url = "https://mp.weixin.qq.com/s/SuHla75ppkRi6uow-lnWFg"
    item_id, outcome = _archive(client, monkeypatch, url, fixture("short_text"))

    assert outcome["status"] == "ready"
    article = client.get(f"/api/library/items/{item_id}/article").json()["data"]
    assert article["blocks"]


def test_deleted_article_surfaces_the_page_state(client, monkeypatch):
    url = "https://mp.weixin.qq.com/s/DeletedExampleToken"
    item_id, outcome = _archive(client, monkeypatch, url, fixture("page_deleted"))

    assert outcome == {"code": "deleted", "status": "failed"}
    detail = client.get(f"/api/library/items/{item_id}").json()["data"]
    assert detail["source_status"] == "deleted"
    # The bookmark itself must survive a dead link.
    assert detail["archive_status"] == "failed"


def test_non_wechat_pages_still_use_the_generic_extractor():
    html = "<html><body><article><p>" + "普通网页正文。" * 40 + "</p></article></body></html>"
    extracted, extra, threshold = job_service._extract_article_by_source(html, "https://example.com/post")
    assert extra is None and threshold is None
    assert extracted.blocks
