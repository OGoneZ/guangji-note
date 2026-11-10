"""WeChat MP extraction: page states, short shares, fidelity rules, wiring.

Fixtures under ``tests/fixtures/wechat`` are minimal synthetic pages. They
preserve the DOM and inline metadata shapes used by the extractor without
shipping third-party articles, platform scripts or real account identifiers.
Private offline fidelity corpora remain outside the repository; those are
separate from these deterministic CI fixtures.
"""

from pathlib import Path
import re
import sys
from urllib.parse import urlsplit

import pytest

BACKEND_DIR = Path(__file__).resolve().parents[1]
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from app.db.engine import SessionLocal  # noqa: E402
from app.db.models.library import Job  # noqa: E402
from app.gpt import prompt_builder  # noqa: E402
from app.gpt.prompt import ARTICLE_BASE_PROMPT  # noqa: E402
from app.services import article_service, ingestion_service, job_service, wechat_article  # noqa: E402
from app.services.wechat_article import WechatError  # noqa: E402

FIXTURES = Path(__file__).parent / "fixtures" / "wechat"
SAMPLE_URL = "https://mp.weixin.qq.com/s/FixtureArticleToken0001"


def fixture(name: str) -> str:
    return (FIXTURES / f"{name}.html").read_text(encoding="utf-8", errors="replace")


def extract(name: str):
    return wechat_article.extract(fixture(name), SAMPLE_URL)


def test_public_fixtures_are_small_and_use_only_synthetic_resources():
    """Keep third-party full pages and real account metadata out of CI assets."""
    from bs4 import BeautifulSoup

    for path in FIXTURES.glob("*.html"):
        html = path.read_text(encoding="utf-8")
        assert len(html.encode("utf-8")) < 10_000, path.name
        soup = BeautifulSoup(html, "html.parser")
        assert not soup.select("script[src], link[rel=stylesheet]"), path.name
        assert not re.search(r"pass_ticket|appmsg_token|wxtoken|openid|__biz|cookie", html, re.I), path.name
        for url in re.findall(r"(?:https?:)?//[^\s\"'<>]+", html):
            assert urlsplit("https:" + url if url.startswith("//") else url).hostname == "example.invalid", path.name


# --------------------------------------------------------------------------
# page states: HTTP 200 pages that are not readable content
# --------------------------------------------------------------------------

@pytest.mark.parametrize(
    "name, code",
    [
        ("page_deleted", "deleted"),
        ("page_violation", "violation"),
        ("page_empty", "empty_page"),
        ("page_expired", "expired"),
        ("page_risk_control", "risk_control"),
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
    code = next(block["text"] for block in article.blocks if block["type"] == "code")
    assert "for note in notes:" in code
    assert "counter(line)" not in code
    assert all(image["url"].startswith("https://example.invalid/") for image in article.images)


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
    # Synthetic entries preserve all 13 slots; 4 carry is_qr_code=1.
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
        "https://mp.weixin.qq.com/s?__biz=Zml4dHVyZS1hY2NvdW50&mid=1000000001&idx=1&sn=abc123"
        "&scene=21&chksm=xyz#wechat_redirect"
    )
    assert parsed.platform == "wechat"
    assert parsed.kind == "article"
    assert parsed.source_id == "Zml4dHVyZS1hY2NvdW50:abc123"
    # scene/chksm/fragment are per-share noise and must not create duplicates.
    assert "scene" not in parsed.canonical_url
    assert "chksm" not in parsed.canonical_url
    assert parsed.canonical_url.endswith("__biz=Zml4dHVyZS1hY2NvdW50&idx=1&mid=1000000001&sn=abc123")


def test_short_share_link_keeps_its_token():
    parsed = ingestion_service.parse_link(
        "https://mp.weixin.qq.com/s/FixtureArticleToken0001?scene=21"
    )
    assert parsed.platform == "wechat"
    assert parsed.source_id == "FixtureArticleToken0001"
    assert parsed.canonical_url == "https://mp.weixin.qq.com/s/FixtureArticleToken0001"


def test_same_post_shared_twice_collapses_to_one_item(client):
    first = client.post(
        "/api/library/items",
        json={"url": "https://mp.weixin.qq.com/s/FixtureArticleToken0001?scene=21&from=timeline"},
    ).json()["data"]
    second = client.post(
        "/api/library/items",
        json={"url": "https://mp.weixin.qq.com/s/FixtureArticleToken0001?scene=1#rd"},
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
    url = "https://mp.weixin.qq.com/s/FixtureArticleToken0001"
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
    url = "https://mp.weixin.qq.com/s/FixtureArticleToken0001"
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


# --------------------------------------------------------------------------
# note prompt: article branch is isolated from the video branch
# --------------------------------------------------------------------------

#: Hashes of ``generate_base_prompt`` output taken from the code before the
#: article branch existed. Any change here means the video prompt moved.
VIDEO_PROMPT_GOLDEN = {
    ("detailed", ("link", "screenshot", "summary")): "c3b70f5d64c379cb6e178d27c25f7c26dd2200ac747c4459cc242a313604548a",
    ("minimal", ("summary",)): "34a2d6aa651445bf5f25b4443c2b8c4687c203c4c110642e0e893a41aabd578b",
    (None, None): "f995dc9de430d7c501f91d20823f446acdbdcf913691d91d4c50dfbbf29f4436",
    ("tutorial", ("toc",)): "fcbe12be6b2f2b6bd860672e76cc229c2466cce8e6c52e9b48f7436e50f55280",
}


@pytest.mark.parametrize("style, formats", list(VIDEO_PROMPT_GOLDEN))
def test_video_prompt_is_byte_identical(style, formats):
    import hashlib

    prompt = prompt_builder.generate_base_prompt(
        title={"detailed": "示例视频", "minimal": "极简", "tutorial": "教程"}.get(style, "无格式"),
        segment_text={
            "detailed": "00:00:00 - 开场\n00:01:30 - 正文",
            "minimal": "00:00:00 - 一句话",
            "tutorial": "00:00:10 - 步骤一",
        }.get(style, "00:00:05 - 内容"),
        tags={"detailed": "AI,测试", "minimal": "", "tutorial": "a,b"}.get(style, "tag"),
        _format=list(formats) if formats else None,
        style=style,
        extras="额外要求X" if style == "tutorial" else None,
    )
    assert hashlib.sha256(prompt.encode()).hexdigest() == VIDEO_PROMPT_GOLDEN[(style, formats)]


def test_article_prompt_forbids_the_timeline():
    prompt = prompt_builder.generate_base_prompt(
        title="一篇公众号长文",
        segment_text="第一段正文\n第二段正文",
        tags="",
        _format=["link", "screenshot", "summary"],
        style="detailed",
        content_kind="article",
        article_kind="article",
        heading_source="semantic",
        site="示例公众号",
    )
    assert "视频" not in prompt
    assert "禁止任何" in prompt and "[mm:ss]" in prompt
    # Format switches that need a timeline must not leak into the article prompt.
    assert "*Content-[mm:ss]" not in prompt.split("禁止")[0]
    assert "原片截图" not in prompt


@pytest.mark.parametrize(
    "heading_source, expected",
    [
        ("semantic", "沿用原文的标题"),
        ("heuristic", "重新归并"),
        ("none", "自己归纳 3-8 个"),
    ],
)
def test_article_prompt_structure_follows_heading_confidence(heading_source, expected):
    prompt = prompt_builder.generate_base_prompt(
        title="文章", segment_text="正文", tags="", _format=["summary"],
        content_kind="article", heading_source=heading_source,
    )
    assert expected in prompt


def test_article_prompt_length_follows_style_not_a_hardcoded_ratio():
    detailed = prompt_builder.generate_base_prompt(
        title="文章", segment_text="正文", tags="", content_kind="article", style="detailed"
    )
    minimal = prompt_builder.generate_base_prompt(
        title="文章", segment_text="正文", tags="", content_kind="article", style="minimal"
    )
    assert "不设上限" in detailed
    assert "四分之一" in minimal
    assert "60%" not in detailed and "60%" not in minimal


def test_article_template_has_no_video_vocabulary():
    assert "视频分段" not in ARTICLE_BASE_PROMPT
    assert "视频标题" not in ARTICLE_BASE_PROMPT


def test_article_segments_are_rendered_without_fake_timestamps():
    from app.gpt.universal_gpt import UniversalGPT
    from app.models.transcriber_model import TranscriptSegment

    gpt = UniversalGPT(client=None, model="test")
    segments = [TranscriptSegment(start=0, end=1, text="第一段"), TranscriptSegment(start=1, end=2, text="第二段")]

    assert gpt._build_segment_text(segments, with_time=False) == "第一段\n第二段"
    # The video path keeps its timeline prefix.
    assert gpt._build_segment_text(segments).startswith("00:00 - 第一段")


# --------------------------------------------------------------------------
# note generation wiring
# --------------------------------------------------------------------------

def _seed_provider() -> None:
    from app.db.models.models import Model
    from app.db.models.providers import Provider

    with SessionLocal() as db:
        db.query(Model).delete()
        db.query(Provider).delete()
        db.add(Provider(id="p1", name="测试提供商", logo="", type="openai",
                        api_key="sk-test", base_url="https://example.invalid/v1", enabled=1))
        db.add(Model(provider_id="p1", model_name="test-model"))
        db.commit()


def _record_note_source(monkeypatch) -> dict:
    from app.services import note_service

    captured: dict = {}

    class Factory:
        def from_config(self, _config):
            outer = self

            class Client:
                class chat:  # noqa: N801 - mirrors the openai client shape
                    class completions:  # noqa: N801
                        @staticmethod
                        def create(**_kwargs):
                            raise AssertionError("not called")

            class GPT:
                def summarize(self, source):
                    captured["source"] = source
                    return "# 笔记\n\n- 要点"

            return GPT()

    monkeypatch.setattr(note_service, "GPTFactory", Factory)
    return captured


def test_article_note_uses_the_article_prompt_branch(client, monkeypatch):
    url = "https://mp.weixin.qq.com/s/FixtureArticleToken0001"
    item_id, outcome = _archive(client, monkeypatch, url, fixture("article_semantic"))
    assert outcome["status"] == "ready"

    _seed_provider()
    captured = _record_note_source(monkeypatch)
    job = client.post(f"/api/library/items/{item_id}/notes", json={}).json()["data"]["job"]
    job_service.execute_job(job["id"])

    source = captured["source"]
    assert source.content_kind == "article", "文章笔记不能走视频话术"
    assert source.heading_source == "semantic"
    assert source.article_kind == "article"
    assert source.site, "模型需要知道来源是公众号还是网页"


def test_video_note_still_uses_the_video_branch(client, monkeypatch):
    from app.services import note_service

    item_id = client.post(
        "/api/library/items", json={"url": "https://www.bilibili.com/video/BV1xx411c7mD"}
    ).json()["data"]["item"]["id"]
    from app.db.models.library import LibraryItem
    from app.services import transcript_service

    with SessionLocal() as db:
        transcript_service.persist(db, item_id, {
            "language": "zh", "source": "platform-subtitles", "timestamps_trusted": True,
            "segments": [{"start": 0, "end": 5, "text": "开场"}], "full_text": "开场",
        })
        db.commit()
        assert db.get(LibraryItem, item_id) is not None

    _seed_provider()
    captured = _record_note_source(monkeypatch)
    job = client.post(f"/api/library/items/{item_id}/notes", json={}).json()["data"]["job"]
    job_service.execute_job(job["id"])

    assert captured["source"].content_kind == "video"
    assert captured["source"].heading_source == "none"


# --------------------------------------------------------------------------
# states and media that must not be silently reduced
# --------------------------------------------------------------------------

def test_paid_preview_fails_loudly_instead_of_archiving_half_an_article():
    html = f"""
    <html><body><div id="js_content"><p>前半段正文，付费之后才有后半段。{FILLER}</p></div>
    <script>window.cgiData.is_pay_subscribe = '1'; preview_percent: '35';</script>
    </body></html>
    """
    with pytest.raises(WechatError) as caught:
        wechat_article.extract(html, SAMPLE_URL)
    assert caught.value.code == "paid_preview"
    assert "35%" in caught.value.message


def test_paid_flag_is_ignored_when_zero():
    """Every free page carries is_pay_subscribe='0'; only '1' matters."""
    article = extract("article_semantic")
    assert article.kind == "article"


IFRAME_HTML = f"""
<html><body><div id="js_content">
  <p>视频前后的正文段落，用来确认占位符出现在正确的位置。{FILLER}</p>
  <iframe class="video_iframe" data-src="https://v.qq.com/x/page/abc.html"></iframe>
  <p>视频之后的正文段落，同样不能被丢掉。{FILLER}</p>
</div></body></html>
"""


def test_embedded_video_becomes_a_placeholder_not_a_hole():
    article = wechat_article.extract(IFRAME_HTML, SAMPLE_URL)
    texts = [block.get("text") or "" for block in article.blocks]
    assert any("[视频]" in text for text in texts)


def test_article_qa_cites_real_block_anchors(client, monkeypatch):
    """Articles have no timeline: Q&A must land on paragraph anchors."""
    url = "https://mp.weixin.qq.com/s/FixtureArticleToken0001"
    item_id, outcome = _archive(client, monkeypatch, url, fixture("article_semantic"))
    assert outcome["status"] == "ready"

    snapshot = client.get(f"/api/library/items/{item_id}/article").json()["data"]
    block_ids = {block["id"] for block in snapshot["blocks"]}

    _seed_provider()
    from app.services import note_service

    class Factory:
        def from_config(self, _config):
            class Message:
                content = "结论见 [§2] 与 [02:00]。"

            class Choice:
                message = Message

            class Response:
                choices = [Choice]

            class Completions:
                @staticmethod
                def create(**_kwargs):
                    return Response()

            class Chat:
                completions = Completions

            class Client:
                chat = Chat

            class GPT:
                client = Client()
                model = "test-model"

            return GPT()

    monkeypatch.setattr(note_service, "GPTFactory", Factory)
    response = client.post(f"/api/library/items/{item_id}/ask", json={"question": "讲了什么"}).json()
    assert response["data"] is not None, response
    answer = response["data"]

    assert answer["source"] == "article-body"
    assert answer["timestamps_trusted"] is False
    assert answer["citations"] == [], "文章没有时间轴，不能给出可跳转时间点"
    assert answer["anchors"], "段落引用要能定位"
    assert all(anchor["block_id"] in block_ids for anchor in answer["anchors"])


NUMBERED_LIST_HTML = f"""
<html><body><div id="js_content">
  <p>1. 从最少信息开始：最初只提供当前对象的 ID 和内容摘要。</p>
  <p>2. 双层架构</p>
  <p><span>3</span> <span>.</span> <span>事件驱动：上层负责路由，下层负责执行。</span></p>
  <p>正文段落，用来确认上面的判断不会把整页判成低产出。{FILLER}</p>
</div></body></html>
"""


def test_numbered_sentence_is_not_promoted_to_a_heading():
    article = wechat_article.extract(NUMBERED_LIST_HTML, SAMPLE_URL)
    headings = [block["text"] for block in article.blocks if block["type"] == "heading"]

    # A numbered example ends like a sentence; a section heading does not.
    assert not any(text.startswith("1. 从最少信息") for text in headings)
    assert any(text.startswith("2. 双层架构") for text in headings)


def test_inline_spans_do_not_leave_stray_spaces_around_punctuation():
    article = wechat_article.extract(NUMBERED_LIST_HTML, SAMPLE_URL)
    texts = [block.get("text") or "" for block in article.blocks]

    assert any("3. 事件驱动：上层负责路由" in text for text in texts), texts
    assert not any(" . " in text for text in texts)
