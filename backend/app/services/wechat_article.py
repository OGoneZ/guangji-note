"""WeChat MP (公众号) article extraction.

Ported from the 2026-11-01 offline prototype. Three rules drive every choice
here, each of them backed by the 97-sample corpus:

1. **Fidelity first.** Losing a paragraph, duplicating one, or emitting
   ``counter(line)`` garbage is a hard failure. Structure is only marked up
   where the signal is unambiguous (semantic tags, numbering, centring); the
   rest is left to the model.
2. **Page state is data, not an extraction failure.** WeChat serves deleted,
   violation and closed-account pages with HTTP 200 and an empty shell. Treating
   them as "no text found" silently produces empty notes, so they are classified
   and surfaced as first-class statuses.
3. **Short content is success.** Image/text shares have no ``#js_content``: the
   body lives in ``<meta name="description">`` and inline JS. Two thirds of the
   corpus pages are like this, and none of them need a headless browser.

The fetch layer is *not* ported: callers pass HTML obtained through
``article_service.fetch_html`` so SSRF checks and redirect validation stay in
one place.
"""

from __future__ import annotations

import html as html_lib
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone
import re

from bs4 import BeautifulSoup, NavigableString, Tag

from app.services.article_service import ArticleError

WECHAT_HOST = "mp.weixin.qq.com"

DROP_TAGS = {
    "script", "style", "noscript", "mp-style-type", "iframe", "svg",
    "button", "form", "input", "textarea", "select", "template",
}
DROP_CLASSES = {
    "qr_code_pc", "qr_code_pc_outer", "reward_area", "reward_qrcode_area",
    "js_ad_link", "js_article_comment", "js_temp_bottom_area",
}

MEDIA_PREFIX = ("mp-", "mp_", "qqmusic", "wx-")
#: Bare tag names that carry an embedded player/card rather than text.
MEDIA_TAGS = {"mpvoice", "mpaudio", "mpvideo", "mpminiprogram", "mp-common-profile", "mpcpc"}
MEDIA_LABEL = [
    ("videosnap", "[视频号视频]"), ("mpaudio", "[音频]"), ("mpvoice", "[语音]"),
    ("miniprogram", "[小程序卡片]"), ("profile", "[公众号名片]"), ("mpvideo", "[视频]"),
    ("qrcode", "[二维码]"), ("vote", "[投票]"), ("channels", "[视频号]"),
]

BLOCK_TAGS = {
    "p", "div", "section", "article", "header", "footer", "main", "aside",
    "h1", "h2", "h3", "h4", "h5", "h6", "ul", "ol", "li", "table", "dl",
    "blockquote", "pre", "figure", "figcaption", "dd", "dt", "center",
}

RE_NUM = re.compile(r"^(\d+(?:\.\d+)*)\s*[.、．]?\s+\S")
RE_CN = re.compile(r"^[（(]?[一二三四五六七八九十百]+[)）、.．]\s*\S")
RE_CHAPTER = re.compile(r"^第\s*[一二三四五六七八九十百\d]+\s*[章节条部分篇讲]")

#: Tail furniture we remove on purpose. Kept as a named rule so ``stripped``
#: records which rule dropped what — a legal/medical account may legitimately
#: carry a "免责声明" paragraph in its body.
RE_BOILERPLATE = re.compile(
    r"^(©\s*THE END|THE END\s*$|转载请联系|投稿或寻求报道|点个[\s\S]{0,6}在看|"
    r"点击[\s\S]{0,10}关注我|长按[\s\S]{0,10}二维码|免责声明[:：]|声明[:：])"
)

#: WeChat renders every platform failure as HTTP 200.
PAGE_STATES = [
    (("该内容已被发布者删除", "该内容已被删除"), "deleted", "文章已被作者删除"),
    (("此内容因违规无法查看", "违反《互联网用户公众账号信息服务管理规定"), "violation", "内容违规，平台已下架"),
    (("此账号已自主注销", "该账号已注销"), "account_closed", "公众号已注销"),
    (("环境异常", "完成验证", "操作验证", "访问过于频繁"), "risk_control", "触发微信风控，需要人工验证"),
    (("链接已过期", "该链接已过期"), "expired", "链接已过期"),
    (("此内容发送失败无法查看", "参数错误"), "bad_request", "链接参数无效"),
    (("该公众号已迁移", "帐号已迁移", "账号已迁移"), "migrated", "公众号已迁移"),
]

SHORT_CONTENT_HINTS = ("cgiDataNew", "picture_page_info_list", "img_swiper_content")

#: ``source_status`` is VARCHAR(16); every value here fits.
SOURCE_STATUS = {
    "deleted": "deleted",
    "violation": "violation",
    "account_closed": "account_closed",
    "risk_control": "risk_control",
    "expired": "expired",
    "bad_request": "bad_request",
    "migrated": "migrated",
    "empty_page": "empty_page",
    "no_content": "empty_page",
    "short_content_empty": "empty_page",
    "extraction_low_yield": "low_yield",
    "paid_preview": "paid_preview",
}

LOW_YIELD_CHARS = 80

ALT_IMAGE_LABELS = {"图片", "image", "img", ""}


class WechatError(ArticleError):
    """Extraction failure carrying the page state the reader should show."""

    def __init__(self, code: str, message: str, retryable: bool = False):
        super().__init__(code, message, retryable)
        self.source_status = SOURCE_STATUS.get(code, "unknown")


@dataclass
class WechatArticle:
    """Extraction result shaped like ``article_service.Extracted``."""

    url: str = ""
    title: str = ""
    account: str = ""
    author: str = ""
    site: str = "微信公众号"
    published_at: str = ""
    kind: str = "article"  # article | short | image_only
    heading_source: str = "none"  # semantic | heuristic | none
    blocks: list[dict] = field(default_factory=list)
    images: list[dict] = field(default_factory=list)
    warnings: list[str] = field(default_factory=list)
    stripped: list[dict] = field(default_factory=list)

    @property
    def text_chars(self) -> int:
        return sum(len(block.get("text") or "") for block in self.blocks if block["type"] != "image")

    def plain_text(self) -> str:
        """Whitespace-free body text, used by the fidelity script."""
        return "".join(
            re.sub(r"\s+", "", block.get("text") or "")
            for block in self.blocks
            if block["type"] != "image"
        )


def is_wechat_url(url: str) -> bool:
    host = (url or "").split("://")[-1].split("/")[0].split(":")[0].lower()
    return host == WECHAT_HOST or host.endswith("." + WECHAT_HOST)


# --------------------------------------------------------------------------
# JS constants (short-content pages keep the body in inline script)
# --------------------------------------------------------------------------

def _js_var(html: str, name: str) -> str:
    match = re.search(rf"(?:window\.)?{name}\s*=\s*'([^']*)'", html)
    return match.group(1).strip() if match else ""


def _js_unescape(value: str) -> str:
    """Escapes used by WeChat's inline payloads; ``\\x0a`` is a newline."""
    value = (
        value.replace("\\x0a", "\n").replace("\\n", "\n").replace("\\t", "  ")
        .replace("\\x26", "&").replace("\\x3c", "<").replace("\\x3e", ">")
        .replace("\\x22", '"').replace("\\x27", "'").replace("\\/", "/")
    )
    return html_lib.unescape(value)


# --------------------------------------------------------------------------
# page state
# --------------------------------------------------------------------------

def classify_page(soup: BeautifulSoup, html: str) -> str:
    """"article" for a normal post, "short" for image/text shares.

    Raises :class:`WechatError` for the platform's 200-with-error-body pages.
    """
    messages: list[str] = []
    for selector in (
        ".weui-msg__title", ".weui-msg__desc", "#js_error_msg",
        ".global_error_msg", ".msg_title", ".weui-msg",
    ):
        for element in soup.select(selector):
            messages.append(element.get_text(" ", strip=True))
    if soup.title:
        messages.append(soup.title.get_text(strip=True))
    blob = " ".join(messages)

    for keys, code, message in PAGE_STATES:
        if any(key in blob for key in keys):
            raise WechatError(code, message)

    # 付费/预览文章的正文在服务端只返回前面一段，后面的要靠微信内付费解锁。
    # 带着半截正文成功归档，用户拿到的是一份「看起来完整」的残缺笔记，
    # 比显式失败糟糕得多。
    preview = re.search(r"preview_percent\s*:\s*'?\*?\s*(\d+)", html)
    paid = re.search(r"is_pay_subscribe\s*[:=]\s*['\"]?(\d)", html)
    if (paid and paid.group(1) == "1") or (preview and int(preview.group(1)) > 0):
        percent = f"前 {preview.group(1)}% " if preview and int(preview.group(1)) > 0 else ""
        raise WechatError(
            "paid_preview",
            f"这篇文章是付费或预览内容，服务端只返回{percent}正文，未归档以免产出残缺笔记",
        )

    body = soup.select_one("#js_content")
    body_empty = body is not None and not body.get_text(strip=True)

    # An empty #js_content does not mean "no body": holiday posters carry an
    # empty container while the real images sit in picture_page_info_list.
    if body_empty and any(hint in html for hint in SHORT_CONTENT_HINTS):
        return "short"

    if body is None:
        title = _js_var(html, "title") or _js_var(html, "msg_title")
        show_type = _js_var(html, "item_show_type") or _js_var(html, "appmsg_type")
        if any(hint in html for hint in SHORT_CONTENT_HINTS) or show_type in ("8", "9", "10", "10002"):
            return "short"
        shell = soup.get_text(" ", strip=True)
        if len(shell) < 200:
            suffix = f"：{title}" if title else ""
            raise WechatError("empty_page", f"页面没有正文（链接失效或被拦截）{suffix}")
        raise WechatError("no_content", "页面结构异常：缺少正文容器")
    return "article"


def read_meta(soup: BeautifulSoup, html: str, url: str) -> WechatArticle:
    article = WechatArticle(url=url)

    def meta(selector: str) -> str:
        element = soup.select_one(selector)
        return _attr(element, "content").strip() if element else ""

    element = soup.select_one("#activity-name")
    article.title = (element.get_text(strip=True) if element else "") or meta('meta[property="og:title"]')
    element = soup.select_one("#js_name")
    article.account = (
        (element.get_text(strip=True) if element else "")
        or meta('meta[property="og:article:author"]')
    )
    article.author = meta('meta[name="author"]')

    match = re.search(r"create_time\s*:\s*['\"](\d{4}-\d{2}-\d{2}[^'\"]*)['\"]", html)
    if match:
        article.published_at = match.group(1).strip()
    else:
        match = (
            re.search(r"create_timestamp\s*:\s*['\"](\d{9,})['\"]", html)
            or re.search(r"create_time\s*:\s*JsDecode\(['\"](\d{9,})['\"]\)", html)
            or re.search(r"create_time\s*=\s*['\"](\d{9,})['\"]", html)
        )
        if match:
            article.published_at = datetime.fromtimestamp(
                int(match.group(1)), tz=timezone(timedelta(hours=8))
            ).strftime("%Y-%m-%d %H:%M")
    return article


# --------------------------------------------------------------------------
# DOM helpers
# --------------------------------------------------------------------------

def _attr(element: Tag, name: str) -> str:
    """bs4 attribute values are ``str | list[str] | None``; normalise to str."""
    value = element.get(name)
    if isinstance(value, str):
        return value
    if isinstance(value, list):
        return " ".join(str(part) for part in value)
    return ""


def _style(element: Tag) -> str:
    return _attr(element, "style").replace(" ", "").lower()


def _is_hidden(element: Tag) -> bool:
    style = _style(element)
    return (
        "display:none" in style
        or "visibility:hidden" in style
        or "opacity:0" in style
        or element.get("hidden") is not None
    )


def _norm(text: str) -> str:
    return re.sub(r"\s+", "", text)


def _visible_text(root: Tag) -> str:
    """Text that is not inside a hidden subtree, used as the duplicate oracle."""
    chunks: list[str] = []

    def walk(node: Tag) -> None:
        for child in node.children:
            if isinstance(child, NavigableString):
                chunks.append(str(child))
            elif isinstance(child, Tag) and not _is_hidden(child):
                walk(child)

    walk(root)
    return _norm("".join(chunks))


def _overlap_ratio(text: str, haystack: str, chunk: int = 40) -> float:
    if not text:
        return 1.0
    pieces = [text[i:i + chunk] for i in range(0, len(text), chunk)]
    if not pieces:
        return 1.0
    return sum(1 for piece in pieces if piece in haystack) / len(pieces)


def _prune_hidden(root: Tag) -> None:
    """WeChat renders some paragraphs twice, one copy hidden.

    Deleting every hidden node loses the paragraph when the hidden copy is the
    only one (animation start state); keeping them duplicates the body. The
    measured rule: a chunked overlap ratio of >=50% means "duplicate copy".
    """
    visible = _visible_text(root)
    for element in list(root.find_all(True)):
        if element.parent is None or not _is_hidden(element):
            continue
        if element.parent is not root and _is_hidden(element.parent):
            continue  # the outermost hidden node owns the decision
        own = _norm(element.get_text("", strip=True))
        if not own:
            element.decompose()
            continue
        if _overlap_ratio(own, visible) >= 0.5:
            element.decompose()
        else:
            # Keep the only copy, but make it visible: `visibility:hidden` is
            # the value WeChat actually emits, and leaving it in place made the
            # next walk skip the paragraph we just decided to keep.
            element["style"] = re.sub(
                r"(display\s*:\s*none|visibility\s*:\s*(hidden|none)|opacity\s*:\s*0|user-select\s*:\s*none)\s*;?",
                "",
                _attr(element, "style"),
                flags=re.I,
            )
            if element.get("hidden") is not None:
                del element["hidden"]
            visible += own


def _drop_noise(root: Tag) -> None:
    for name in DROP_TAGS:
        for element in root.find_all(name):
            element.decompose()
    for css_class in DROP_CLASSES:
        for element in root.select(f".{css_class}"):
            element.decompose()


def _is_media(element: Tag) -> bool:
    name = (element.name or "").lower()
    return name in MEDIA_TAGS or name.startswith(MEDIA_PREFIX)


def _media_label(element: Tag) -> str:
    name = (element.name or "").lower()
    for key, label in MEDIA_LABEL:
        if key in name:
            return label
    return "[嵌入内容]"


def _replace_media(root: Tag, soup: BeautifulSoup) -> None:
    for element in list(root.find_all(True)):
        name = (element.name or "").lower()
        if element.parent is None or not _is_media(element):
            continue
        desc = (_attr(element, "data-desc") or _attr(element, "data-title")).strip()
        label = _media_label(element) + (f" {desc[:60]}" if desc else "")
        replacement = soup.new_tag("p")
        replacement.string = label
        element.replace_with(replacement)


def _placeholder_frames(root: Tag, soup: BeautifulSoup) -> None:
    """An embedded video is content; leaving a hole where it was is not.

    ``iframe`` is dropped as noise, so a real player has to become a placeholder
    before that runs. Measured on the corpus the players live outside
    ``#js_content``, so this only guards pages that inline one.
    """
    for element in list(root.find_all("iframe")):
        if element.parent is None:
            continue
        source = (_attr(element, "data-src") or _attr(element, "src")).strip()
        classes = _attr(element, "class")
        label = "[视频]" if "video" in classes or "v.qq.com" in source else "[嵌入内容]"
        replacement = soup.new_tag("p")
        replacement.string = label
        element.replace_with(replacement)


def _code_text(element: Tag) -> str:
    """``.code-snippet__fix`` hides a CSS ``counter(line)`` column in the DOM."""
    for index in element.select(".code-snippet__line-index"):
        index.decompose()
    lines: list[str] = []
    for code in element.find_all("code"):
        for line in code.get_text().split("\n"):
            if re.match(r"^\s*[ce]?ounter\(line", line):
                continue
            lines.append(line.rstrip())
    return "\n".join(lines).strip() or element.get_text().strip()


def _absolute_image(element: Tag) -> str:
    src = (_attr(element, "data-src") or _attr(element, "src")).strip()
    if src.startswith("//"):
        src = "https:" + src
    return src if src.startswith("http") else ""


def _heading_level(element: Tag, text: str, has_semantic: bool) -> int | None:
    """Only signals that survive the corpus are accepted.

    Font size and ``font-weight`` were measured and rejected: some accounts use
    16px for both title and body, and "点击上方关注我" is fully bold as well.
    """
    if not text or len(text) > 50:
        return None
    if element.name in ("h1", "h2", "h3", "h4", "h5", "h6"):
        return int(element.name[1])

    if len(text) <= 45:
        # "1. 从最少信息开始：最初只提供…。" is an example in a list, not a
        # section: a real heading does not end like a sentence.
        sentence_like = text[-1] in "。！？；，"
        numbered = RE_NUM.match(text)
        if numbered and not sentence_like:
            return min(2 + numbered.group(1).count("."), 6)
        if (RE_CN.match(text) or RE_CHAPTER.match(text)) and not sentence_like:
            return 2

    # Centred and short: common in accounts that never use headings. Inside a
    # post that does use semantic tags, a centred short line is a caption.
    if len(text) <= 40 and "text-align:center" in _style(element) and not has_semantic:
        return 2
    return None


# --------------------------------------------------------------------------
# block collection
# --------------------------------------------------------------------------

def _tidy(text: str) -> str:
    """Undo the damage of joining inline spans with a space.

    WeChat splits "1." and "计算、" across spans, so ``get_text(" ")`` yields
    "1 . 双层架构" and "计算 、状态"; the original text had neither space.
    """
    cleaned = re.sub(r"[ \t]+", " ", text).strip()
    cleaned = re.sub(r"(?<=\d)\s+\.\s+", ". ", cleaned)
    cleaned = re.sub(r"\s+([，。、；：！？）】」』])", r"\1", cleaned)
    return cleaned


class _Blocks:
    """Assigns the ``bN`` ids and image slots the reader and citations expect."""

    def __init__(self) -> None:
        self.blocks: list[dict] = []
        self.images: list[dict] = []
        self.stripped: list[dict] = []
        self.index = 0
        self._seen_images: set[str] = set()
        self._seen_long: set[str] = set()

    def push(self, kind: str, text: str = "", **extra) -> None:
        cleaned = _tidy(text or "")
        if kind != "image" and not cleaned:
            return
        if kind in ("paragraph", "heading", "quote"):
            key = _norm(cleaned)
            if len(key) > 40:
                if key in self._seen_long:
                    self.stripped.append({"rule": "dedupe", "text": cleaned[:60]})
                    return
                self._seen_long.add(key)
            if self.blocks:
                previous = self.blocks[-1]
                if previous["type"] != "image" and _norm(previous.get("text") or "") == key:
                    return
        self.index += 1
        self.blocks.append({"id": f"b{self.index}", "type": kind, "text": cleaned, **extra})

    def image(self, url: str, caption: str = "", alt: str = "") -> None:
        if not url or url in self._seen_images:
            return
        self._seen_images.add(url)
        slot = f"img{len(self.images) + 1}"
        self.images.append({"slot": slot, "url": url, "caption": caption, "alt": alt})
        self.index += 1
        self.blocks.append({
            "id": f"b{self.index}", "type": "image", "slot": slot,
            "text": caption or alt, "src": "",
        })


def _has_block_child(element: Tag) -> bool:
    return any(
        isinstance(child, Tag)
        and (child.name in BLOCK_TAGS or _is_media(child))
        for child in element.children
    )


def _walk(element: Tag, sink: _Blocks, has_semantic: bool) -> None:
    for child in element.children:
        if isinstance(child, NavigableString):
            text = str(child).strip()
            if text:
                sink.push("paragraph", text)
            continue
        if not isinstance(child, Tag):
            continue
        name = (child.name or "").lower()

        if name in DROP_TAGS or _is_hidden(child):
            continue
        if name == "img":
            alt = _attr(child, "alt").strip()
            sink.image(_absolute_image(child), alt=alt if alt not in ALT_IMAGE_LABELS else "")
            continue
        if _is_media(child):
            sink.push("paragraph", _media_label(child))
            continue
        if name == "figcaption":
            caption = child.get_text(" ", strip=True)
            if sink.blocks and sink.blocks[-1]["type"] == "image" and not sink.blocks[-1]["text"]:
                sink.blocks[-1]["text"] = caption
                for image in sink.images:
                    if image["slot"] == sink.blocks[-1].get("slot"):
                        image["caption"] = caption
            elif caption:
                sink.push("paragraph", caption)
            continue
        if name == "figure":
            images = list(child.find_all("img"))
            caption_element = child.find("figcaption")
            caption = caption_element.get_text(" ", strip=True) if caption_element is not None else ""
            for image_element in images:
                alt = _attr(image_element, "alt").strip()
                sink.image(
                    _absolute_image(image_element),
                    caption=caption,
                    alt=alt if alt not in ALT_IMAGE_LABELS else "",
                )
            if not images:
                if caption:
                    sink.push("paragraph", caption)
                else:
                    _walk(child, sink, has_semantic)
            continue
        if name in ("ul", "ol"):
            for item in child.find_all("li"):
                sink.push("list", item.get_text(" ", strip=True), ordered=name == "ol")
            continue
        if name == "table":
            for row in child.find_all("tr"):
                cells = [cell.get_text(" ", strip=True) for cell in row.find_all(["td", "th"])]
                line = " | ".join(cell for cell in cells if cell)
                if line:
                    sink.push("list", line)
            continue
        if name == "blockquote":
            sink.push("quote", child.get_text(" ", strip=True))
            continue
        if name == "pre":
            code = child.get_text().strip()
            if code:
                sink.push("code", code)
            continue
        if _has_block_child(child):
            _walk(child, sink, has_semantic)
            continue

        # An inline image must be hoisted to its own block, so a container whose
        # only interesting child is an <img> is walked instead of flattened.
        if child.find("img") is not None:
            _walk(child, sink, has_semantic)
            continue

        text = child.get_text(" ", strip=True)
        if not text:
            continue
        level = _heading_level(child, text, has_semantic)
        if level is not None:
            sink.push("heading", text, level=level)
            continue
        sink.push("paragraph", text)


def _trim_tail(sink: _Blocks) -> None:
    """Drop promo blocks in the closing stretch, one block at a time.

    Truncating from the first match to the end of the post was measured to eat
    real content: a newsletter account repeats its "长按识别二维码" template
    between every episode recommendation, so a truncating rule dropped the
    recommendations themselves. Only matched blocks go.
    """
    tail_start = max(0, len(sink.blocks) - 12)
    kept: list[dict] = sink.blocks[:tail_start]
    for block in sink.blocks[tail_start:]:
        text = (block.get("text") or "").strip()
        if block["type"] in ("paragraph", "heading") and RE_BOILERPLATE.match(text):
            sink.stripped.append({"rule": "boilerplate_tail", "text": text[:60]})
            continue
        kept.append(block)
    sink.blocks = kept
    # Images are never trimmed as "decoration": a podcast account's episode
    # covers looked exactly like decoration and were real content. Only the
    # first-party is_qr_code flag (short shares) is trusted to drop an image.
    slots = {block.get("slot") for block in sink.blocks if block["type"] == "image"}
    sink.images = [image for image in sink.images if image["slot"] in slots]


def _renumber(blocks: list[dict]) -> list[dict]:
    """Ids must stay unique and ordered after tail trimming."""
    for position, block in enumerate(blocks, start=1):
        block["id"] = f"b{position}"
    return blocks


# --------------------------------------------------------------------------
# long-form posts
# --------------------------------------------------------------------------

def _parse_body(soup: BeautifulSoup, html: str, url: str) -> WechatArticle:
    article = read_meta(soup, html, url)
    root = soup.select_one("#js_content")
    if root is None:  # classify_page guarantees otherwise; defensive for tests
        raise WechatError("no_content", "页面结构异常：缺少正文容器")

    # Code snippets carry a CSS counter column; capture them before noise removal.
    code_blocks: dict[str, str] = {}
    for element in list(root.select(".code-snippet__fix")):
        token = f"ZZCODE{len(code_blocks)}ZZ"
        code_blocks[token] = _code_text(element)
        element.replace_with(soup.new_tag("p", string=token))

    _placeholder_frames(root, soup)
    _drop_noise(root)
    _prune_hidden(root)
    _replace_media(root, soup)

    has_semantic = any(root.find(name) for name in ("h1", "h2", "h3", "h4", "h5", "h6"))
    sink = _Blocks()
    _walk(root, sink, has_semantic)

    # A code placeholder was pushed as a paragraph; swap it for a code block.
    for block in sink.blocks:
        if block["type"] == "paragraph" and block["text"] in code_blocks:
            block["type"] = "code"
            block["text"] = code_blocks[block["text"]]

    _trim_tail(sink)

    # WeChat's own h1 is a section name, not the document title: start at h2 so
    # the reader's outer title never collides with a section heading.
    levels = [block["level"] for block in sink.blocks if block["type"] == "heading"]
    if levels and min(levels) < 2:
        shift = 2 - min(levels)
        for block in sink.blocks:
            if block["type"] == "heading":
                block["level"] = min(block["level"] + shift, 6)

    article.blocks = _renumber(sink.blocks)
    article.images = sink.images
    article.stripped = sink.stripped

    headings = sum(1 for block in article.blocks if block["type"] == "heading")
    if has_semantic:
        article.heading_source = "semantic"
    elif headings:
        article.heading_source = "heuristic"
    else:
        article.heading_source = "none"

    text_chars = article.text_chars
    images = len(article.images)
    # Low yield is neither a known error state nor a successful read: fail
    # loudly instead of publishing a note made of nothing.
    if text_chars < LOW_YIELD_CHARS and images == 0:
        raise WechatError(
            "extraction_low_yield",
            f"只提取到 {text_chars} 字、0 张图，疑似页面结构变化或被拦截",
        )
    if text_chars < 200 and images >= 2:
        article.kind = "image_only"
    elif text_chars < 400:
        article.kind = "short"
    else:
        article.kind = "article"
    return article


# --------------------------------------------------------------------------
# short content (image / text shares)
# --------------------------------------------------------------------------

def _short_meta(html: str, soup: BeautifulSoup) -> dict:
    def og(prop: str) -> str:
        element = soup.find("meta", attrs={"property": prop})
        return _attr(element, "content").strip() if element else ""

    def var(name: str) -> str:
        match = re.search(rf"(?:window\.)?{name}\s*=\s*'([^']*)'", html)
        return match.group(1) if match else ""

    title = _js_unescape(og("og:title")) or _js_unescape(var("msg_title")) or _js_unescape(var("title"))
    description_element = soup.find("meta", attrs={"name": "description"})
    description = _js_unescape((description_element.get("content") or "") if description_element else "")
    created = re.search(r"d\.ct_str\s*=.*?'(\d{4}-\d{2}-\d{2} \d{2}:\d{2})'", html)
    # The account name is not in window.nickname on these pages; it lives in the
    # cgiData payload as nick_name.
    name = (
        re.search(r"d\.nick_name\s*=[^:]*?:\s*'([^']*)'", html)
        or re.search(r"nick_name:\s*'([^']*)'", html)
        or re.search(r"window\.nickname\s*=\s*'([^']*)'", html)
    )
    account = _js_unescape(name.group(1)) if name else og("og:article:author")
    return {
        "title": title,
        "description": description,
        "published_at": created.group(1) if created else "",
        "account": account,
    }


def _short_images(html: str) -> list[str]:
    """Images from ``picture_page_info_list``, minus the ones flagged as QR codes.

    ``is_qr_code`` is a first-party flag, far more reliable than guessing from a
    trailing lonely image. The window is a fixed slice because each element has
    nested ``[]`` (poi_info / live_photo) that a non-greedy match would cut.
    """
    start = html.find("picture_page_info_list:")
    if start < 0:
        return []
    block = html[start:start + 400_000]
    end = re.search(r"\n\s{0,8}\}\s*;?\s*\n", block)
    if end:
        block = block[:end.start()]
    urls: list[str] = []
    for match in re.finditer(r"cdn_url:\s*'([^']+)'(.*?)(?=cdn_url:|\Z)", block, re.S):
        url = _js_unescape(match.group(1))
        if re.search(r"is_qr_code:\s*'?\*?\s*1", match.group(2)[:500]):
            continue
        if url.startswith("//"):
            url = "https:" + url
        if url.startswith("http") and url not in urls:
            urls.append(url)
    return urls


def _parse_short(html: str, url: str) -> WechatArticle:
    soup = BeautifulSoup(html, "lxml")
    meta = _short_meta(html, soup)

    article = WechatArticle(url=url)
    article.title = meta["title"]
    article.account = meta["account"]
    article.published_at = meta["published_at"]
    article.heading_source = "none"

    description = re.sub(r"\n{3,}", "\n\n", meta["description"]).strip()
    paragraphs = [part.strip() for part in description.split("\n") if part.strip()]
    image_urls = _short_images(html)

    sink = _Blocks()
    for index, paragraph in enumerate(paragraphs):
        # A text share repeats its only sentence as the page title.
        if index == 0 and article.title and article.title.strip() == paragraph:
            continue
        sink.push("paragraph", paragraph)
    for image_url in image_urls:
        sink.image(image_url)

    article.blocks = _renumber(sink.blocks)
    article.images = sink.images

    if not paragraphs and not image_urls:
        # Text shares put the whole body in the title field with an empty
        # description; that is the complete content, not a failure.
        body = _js_unescape(article.title or "").strip()
        if not body:
            raise WechatError("short_content_empty", f"短内容页未取到任何内容：{url}")
        sink = _Blocks()
        for part in re.split(r"\n+", body):
            sink.push("paragraph", part)
        article.blocks = _renumber(sink.blocks)
        article.kind = "short"
        return article

    text_chars = article.text_chars
    if text_chars < 200 and len(image_urls) >= 2:
        article.kind = "image_only"
    elif text_chars < 400:
        article.kind = "short"
    else:
        article.kind = "article"
    return article


# --------------------------------------------------------------------------
# entry point
# --------------------------------------------------------------------------

def extract(html: str, url: str = "") -> WechatArticle:
    """Classify and extract one WeChat page.

    ``html`` must come from ``article_service.fetch_html`` (SSRF validated).
    Raises :class:`WechatError` for platform error pages and low-yield output.
    """
    soup = BeautifulSoup(html, "lxml")
    state = classify_page(soup, html)
    if state == "short":
        return _parse_short(html, url)
    return _parse_body(soup, html, url)
