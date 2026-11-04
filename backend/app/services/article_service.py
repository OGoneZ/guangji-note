"""Fetch a public article, keep a structured offline snapshot.

The snapshot is block JSON (heading / paragraph / quote / code / image / list)
rather than raw upstream HTML. That gives the reader real section anchors and
reading progress, and it means no upstream script ever runs in our origin.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import datetime, timezone
import hashlib
import ipaddress
import json
import mimetypes
from pathlib import Path
import re
import socket
from typing import Protocol
from urllib.parse import urljoin, urlparse

import requests
from bs4 import BeautifulSoup, NavigableString, Tag

from app.services import storage
from app.utils.logger import get_logger

logger = get_logger(__name__)

USER_AGENT = (
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/124.0 Safari/537.36"
)
MAX_HTML_BYTES = 6 * 1024 * 1024
MAX_IMAGES = 40
MAX_IMAGE_BYTES = 12 * 1024 * 1024
FETCH_TIMEOUT = (5, 20)
MAX_REDIRECTS = 5
MIN_TEXT_CHARS = 120

STRIP_TAGS = (
    "script", "style", "noscript", "iframe", "form", "nav", "aside",
    "header", "footer", "svg", "canvas", "video", "audio", "template",
)
BOILERPLATE_HINTS = re.compile(
    r"(comment|sidebar|footer|header|nav|advert|banner|share|related|recommend|subscribe|popup|modal)",
    re.I,
)


class ArticleError(Exception):
    def __init__(self, code: str, message: str, retryable: bool = False):
        super().__init__(message)
        self.code = code
        self.message = message
        self.retryable = retryable


@dataclass
class Extracted:
    title: str = ""
    author: str = ""
    site: str = ""
    blocks: list[dict] = field(default_factory=list)
    images: list[dict] = field(default_factory=list)


class ArticleSource(Protocol):
    """What ``publish_article`` needs; the WeChat extractor satisfies it too."""

    title: str
    author: str
    site: str
    blocks: list[dict]
    images: list[dict]


def _assert_public_host(url: str) -> None:
    """Refuse anything that could reach our own network (SSRF)."""
    parsed = urlparse(url)
    if parsed.scheme not in ("http", "https"):
        raise ArticleError("invalid_url", "只支持 http 或 https 链接")
    host = parsed.hostname or ""
    if not host:
        raise ArticleError("invalid_url", "链接缺少主机名")

    try:
        addresses = {info[4][0] for info in socket.getaddrinfo(host, None)}
    except socket.gaierror as exc:
        raise ArticleError("dns_failed", f"无法解析这个域名：{host}", retryable=True) from exc

    for address in addresses:
        ip = ipaddress.ip_address(address)
        # Teredo / 6to4 are IPv6 transition formats that map to an IPv4 peer;
        # Python reports some of them as private, which would wrongly reject
        # public sites. They cannot address our own network, so skip them.
        if ip.version == 6 and (ip in ipaddress.ip_network("2001::/32") or ip in ipaddress.ip_network("2002::/16")):
            continue
        if ip.is_private or ip.is_loopback or ip.is_link_local or ip.is_reserved or ip.is_multicast:
            raise ArticleError("blocked_host", "出于安全考虑，不能抓取内网地址")


def _detect_encoding(body: bytes, header_encoding: str | None) -> str:
    """Prefer the document's own declaration over a bare ISO-8859-1 default."""
    head = body[:4096].decode("ascii", errors="ignore")
    match = re.search(r'charset=["\']?([A-Za-z0-9_\-]+)', head, re.I)
    if match:
        candidate = match.group(1).lower()
        if candidate not in ("iso-8859-1", "latin-1", "us-ascii"):
            return candidate
    if header_encoding and header_encoding.lower() not in ("iso-8859-1", "latin-1", "us-ascii"):
        return header_encoding
    return "utf-8"


def fetch_html(url: str) -> tuple[str, str]:
    """Return (final_url, html). Redirects are re-validated hop by hop."""
    current = url
    for _ in range(MAX_REDIRECTS + 1):
        _assert_public_host(current)
        try:
            response = requests.get(
                current,
                timeout=FETCH_TIMEOUT,
                allow_redirects=False,
                headers={"User-Agent": USER_AGENT, "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.6"},
                stream=True,
            )
        except requests.RequestException as exc:
            raise ArticleError("fetch_failed", f"抓取页面失败：{exc}", retryable=True) from exc

        if response.status_code in (301, 302, 303, 307, 308):
            location = response.headers.get("location")
            response.close()
            if not location:
                raise ArticleError("fetch_failed", "重定向缺少目标地址", retryable=True)
            current = urljoin(current, location)
            continue

        if response.status_code >= 400:
            response.close()
            raise ArticleError(
                "http_error",
                f"原页面返回 {response.status_code}，可能已下架或需要登录",
                retryable=response.status_code >= 500,
            )

        content_type = (response.headers.get("content-type") or "").lower()
        if "html" not in content_type and "text/plain" not in content_type:
            response.close()
            raise ArticleError("not_html", "这个链接返回的不是网页内容", retryable=False)

        body = bytearray()
        for chunk in response.iter_content(65536):
            body.extend(chunk)
            if len(body) > MAX_HTML_BYTES:
                response.close()
                raise ArticleError("too_large", "页面体积过大，已停止抓取", retryable=False)
        response.close()

        encoding = _detect_encoding(bytes(body), response.encoding)
        try:
            html = body.decode(encoding, errors="replace")
        except LookupError:
            html = body.decode("utf-8", errors="replace")
        return current, html

    raise ArticleError("too_many_redirects", "重定向次数过多", retryable=False)


def _decomposed(tag: Tag) -> bool:
    return getattr(tag, "decomposed", False) or tag.attrs is None


PROTECTED_TAGS = ("html", "body", "main", "article")


def _strip_noise(soup: BeautifulSoup) -> None:
    # Snapshot the tree first: decomposing during iteration leaves detached
    # nodes whose attrs are None and crashes later lookups.
    for tag in list(soup.find_all(STRIP_TAGS)):
        if not _decomposed(tag):
            tag.decompose()

    # A class name is only a hint. Removing a wrapper that actually holds the
    # article body (Wikipedia's <html> carries "...-in-header...") would erase
    # the page, so anything holding a large share of the text is kept.
    paragraphs = [p for p in soup.find_all("p") if not _decomposed(p)]
    total_text = sum(len(p.get_text(strip=True)) for p in paragraphs) or 1

    for tag in list(soup.find_all(True)):
        if _decomposed(tag):
            continue
        if tag.name in PROTECTED_TAGS or tag.name in ("p", "h1", "h2", "h3", "article", "main"):
            continue
        classes = " ".join(tag.get("class") or []) + " " + (tag.get("id") or "")
        if not classes.strip() or not BOILERPLATE_HINTS.search(classes):
            continue
        held = sum(len(p.get_text(strip=True)) for p in tag.find_all("p"))
        if held / total_text > 0.25:
            continue
        tag.decompose()

    for tag in list(soup.find_all(True)):
        if _decomposed(tag):
            continue
        for attribute in list(tag.attrs):
            if attribute.lower().startswith("on") or attribute.lower() in ("style", "srcset", "ping"):
                del tag.attrs[attribute]


def _pick_container(soup: BeautifulSoup) -> Tag:
    article = soup.find("article")
    if isinstance(article, Tag) and len(article.get_text(strip=True)) > MIN_TEXT_CHARS:
        return article

    best: Tag | None = None
    best_score = 0.0
    for candidate in soup.find_all(["div", "section", "main"]):
        paragraphs = candidate.find_all("p", recursive=True)
        if not paragraphs:
            continue
        text_len = sum(len(p.get_text(strip=True)) for p in paragraphs)
        # Penalise wrappers that mostly hold navigation and repeated furniture.
        score = text_len - 25 * max(0, len(candidate.find_all(["nav", "form", "button"])))
        if score > best_score:
            best, best_score = candidate, score
    if best is None or best_score < MIN_TEXT_CHARS:
        body = soup.body or soup
        return body
    return best


def _absolute(url: str, base: str) -> str:
    try:
        return urljoin(base, url.strip())
    except ValueError:
        return ""


def extract(html: str, base_url: str) -> Extracted:
    soup = BeautifulSoup(html, "lxml")
    _strip_noise(soup)

    result = Extracted()
    meta = soup.find("meta", attrs={"property": "og:title"}) or soup.find("meta", attrs={"name": "title"})
    title_tag = soup.find("h1") or soup.find("title")
    result.title = (
        (meta.get("content") if meta else "")
        or (title_tag.get_text(strip=True) if title_tag else "")
        or urlparse(base_url).path
    ).strip()

    result.site = urlparse(base_url).hostname or ""
    author_meta = (
        soup.find("meta", attrs={"name": "author"})
        or soup.find("meta", attrs={"property": "article:author"})
        or soup.find(attrs={"rel": "author"})
    )
    if author_meta is not None:
        result.author = (author_meta.get("content") or author_meta.get_text(strip=True) or "").strip()
    if not result.author:
        # Many blogs only expose the publication name; better than an empty byline.
        site_meta = soup.find("meta", attrs={"property": "og:site_name"})
        if site_meta is not None:
            result.author = (site_meta.get("content") or "").strip()

    container = _pick_container(soup)
    index = 0
    seen_texts: set[str] = set()

    def push(kind: str, text: str = "", **extra) -> None:
        nonlocal index
        cleaned = re.sub(r"\s+", " ", text).strip()
        if kind != "image" and not cleaned:
            return
        if kind == "paragraph":
            fingerprint = cleaned[:80]
            if fingerprint in seen_texts:
                return
            seen_texts.add(fingerprint)
        index += 1
        result.blocks.append({"id": f"b{index}", "type": kind, "text": cleaned, **extra})

    def walk(node: Tag) -> None:
        for child in node.children:
            if isinstance(child, NavigableString):
                text = str(child).strip()
                if len(text) > 40 and not isinstance(child.parent, Tag):
                    push("paragraph", text)
                continue
            if not isinstance(child, Tag):
                continue

            name = child.name
            if name in ("h1", "h2", "h3", "h4"):
                if child.get_text(strip=True) != result.title:
                    push("heading", child.get_text(" ", strip=True), level=int(name[1]))
            elif name == "p":
                image = child.find("img")
                if image is not None and len(child.get_text(strip=True)) < 10:
                    register_image(image)
                else:
                    push("paragraph", child.get_text(" ", strip=True))
            elif name == "blockquote":
                push("quote", child.get_text(" ", strip=True))
            elif name == "pre":
                push("code", child.get_text("\n", strip=True))
            elif name in ("ul", "ol"):
                for item in child.find_all("li", recursive=False):
                    push("list", item.get_text(" ", strip=True), ordered=name == "ol")
            elif name == "figure":
                image = child.find("img")
                caption = child.find("figcaption")
                if image is not None:
                    register_image(image, caption.get_text(" ", strip=True) if caption else "")
            elif name == "img":
                register_image(child)
            elif name in ("div", "section", "article", "main", "span", "td"):
                walk(child)
            elif name in ("table",):
                text = child.get_text(" ", strip=True)
                if len(text) > 60:
                    push("paragraph", text)

    def register_image(node: Tag, caption: str = "") -> None:
        nonlocal index
        if len(result.images) >= MAX_IMAGES:
            return
        src = node.get("data-src") or node.get("data-original") or node.get("src") or ""
        absolute = _absolute(str(src), base_url)
        if not absolute.startswith(("http://", "https://")):
            return
        slot = f"img{len(result.images) + 1}"
        result.images.append({"slot": slot, "url": absolute, "caption": caption, "alt": node.get("alt") or ""})
        # Share the same counter as text blocks: two independent counters used to
        # produce duplicate ids (b5 … b5), which broke anchors and highlights.
        index += 1
        result.blocks.append(
            {"id": f"b{index}", "type": "image", "slot": slot,
             "text": caption or node.get("alt") or "", "src": ""}
        )

    walk(container)

    text_chars = sum(len(block["text"]) for block in result.blocks if block["type"] != "image")
    if text_chars < MIN_TEXT_CHARS:
        raise ArticleError(
            "content_not_extracted",
            "没有提取到正文，可能是动态页面、需要登录或已被限制访问",
            retryable=False,
        )
    return result


def _open_public(url: str, headers: dict | None = None):
    """GET with redirects followed manually, re-validating every hop.

    ``requests`` would follow redirects internally, which lets a public URL
    bounce to an internal address; each hop is checked here instead.
    """
    current = url
    for _ in range(MAX_REDIRECTS + 1):
        _assert_public_host(current)
        response = requests.get(
            current,
            timeout=(5, 20),
            stream=True,
            allow_redirects=False,
            headers={"User-Agent": USER_AGENT, **(headers or {})},
        )
        if response.status_code in (301, 302, 303, 307, 308):
            location = response.headers.get("location")
            response.close()
            if not location:
                raise ArticleError("fetch_failed", "图片重定向缺少目标地址")
            current = urljoin(current, location)
            continue
        return response
    raise ArticleError("too_many_redirects", "图片重定向次数过多")


#: Hosts that answer a third-party Referer with a placeholder image, HTTP 200
#: and a couple of KB: measured on mmbiz.qpic.cn, where the original is served
#: only when no Referer is sent at all.
NO_REFERER_HOSTS = ("mmbiz.qpic.cn", "mmbiz.qlogo.cn")
PLACEHOLDER_BYTES = 3000


def _image_headers(url: str, referer: str = "") -> dict:
    """Per-host Referer policy, plus never sending an empty Referer header."""
    host = (urlparse(url).hostname or "").lower()
    if any(host == suffix or host.endswith("." + suffix) for suffix in NO_REFERER_HOSTS):
        return {}
    # An explicitly empty Referer is not the same as no Referer header; some
    # CDNs treat it as a third-party request.
    return {"Referer": referer} if referer else {}


def download_images(images: list[dict], item_id: str) -> dict[str, str]:
    """Save images next to the article; return slot → served path."""
    folder = storage.item_dir(item_id) / "article" / "resources"
    folder.mkdir(parents=True, exist_ok=True)
    saved: dict[str, str] = {}

    for image in images:
        url = image["url"]
        try:
            response = _open_public(url, headers=_image_headers(url, image.get("referer", "")))
        except (requests.RequestException, ArticleError) as exc:
            logger.info(f"skip image {url[:80]}: {exc}")
            continue

        if response is None or response.status_code >= 400:
            if response is not None:
                response.close()
            continue

        content_type = (response.headers.get("content-type") or "").split(";")[0].strip().lower()
        extension = mimetypes.guess_extension(content_type) or Path(urlparse(url).path).suffix or ".jpg"
        if extension in (".jpe", ".jpeg"):
            extension = ".jpg"
        if extension not in (".jpg", ".png", ".webp", ".gif", ".avif"):
            response.close()
            continue

        body = bytearray()
        for chunk in response.iter_content(65536):
            body.extend(chunk)
            if len(body) > MAX_IMAGE_BYTES:
                break
        response.close()
        if not body:
            continue
        if len(body) < PLACEHOLDER_BYTES:
            # A 200 with a tiny body is how these CDNs serve a placeholder. We
            # keep it (better than a hole) but the log makes it traceable.
            logger.info(f"small image {len(body)}B for {url[:80]}")

        digest = hashlib.sha256(body).hexdigest()[:16]
        filename = f"{digest}{extension}"
        (folder / filename).write_bytes(body)
        saved[image["slot"]] = f"/api/library/items/{item_id}/resources/{filename}"

    return saved


def publish_article(
    item_id: str,
    extracted: ArticleSource,
    source: dict,
    *,
    extra: dict | None = None,
    min_text_chars: int | None = None,
    local_images: dict[str, str] | None = None,
) -> dict:
    """Write the offline snapshot.

    ``extra`` adds top-level metadata (``heading_source``, ``kind``, ``account``,
    ``published_at``) for source-specific extractors; block shape stays the
    reader's contract. ``min_text_chars`` relaxes the thin-page guard for short
    shares, where a 13-character body is the whole content.
    """
    served = download_images(extracted.images, item_id) if local_images is None else local_images
    threshold = MIN_TEXT_CHARS if min_text_chars is None else min_text_chars

    blocks = []
    for block in extracted.blocks:
        if block["type"] == "image":
            path = served.get(block["slot"])
            if not path:
                continue  # never render a broken or remote image
            blocks.append({**block, "src": path})
        else:
            blocks.append(block)

    text_chars = sum(len(block["text"]) for block in blocks if block["type"] != "image")
    if text_chars < threshold:
        raise ArticleError("content_not_extracted", "正文内容不足，无法作为文章归档", retryable=False)

    reading_seconds = max(60, int(text_chars / 400 * 60))

    article = {
        "item_id": item_id,
        "title": extracted.title,
        "author": extracted.author,
        "site": extracted.site,
        "source_url": source.get("source_url") or "",
        "archived_at": datetime.now(timezone.utc).isoformat(),
        "reading_seconds": reading_seconds,
        "text_chars": text_chars,
        "blocks": blocks,
    }
    # Source-specific metadata is additive and may not shadow the fields above.
    for key, value in (extra or {}).items():
        article.setdefault(key, value)

    target_dir = storage.item_dir(item_id) / "article"
    target_dir.mkdir(parents=True, exist_ok=True)
    staging = target_dir / ".staging.json"
    staging.write_text(json.dumps(article, ensure_ascii=False, indent=2), encoding="utf-8")

    manifest = {
        "item_id": item_id,
        "kind": "article",
        "title": extracted.title,
        "platform": source.get("platform") or "web",
        "source_url": source.get("source_url") or "",
        "archived_at": article["archived_at"],
        "files": {"article/article.json": {"bytes": staging.stat().st_size}},
        "images": len(served),
    }
    if local_images is not None:
        for block in blocks:
            for key in ("src", "live_src"):
                if block.get(key):
                    resource = resolve_resource(item_id, block[key].rsplit("/", 1)[-1])
                    manifest["files"][f"article/resources/{resource.name}"] = {"bytes": resource.stat().st_size}
    (storage.item_dir(item_id) / "manifest.json").write_text(
        json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8"
    )
    final = target_dir / "article.json"
    staging.replace(final)

    return {"article": article, "path": final, "manifest": manifest}


def load_article(item_id: str) -> dict | None:
    path = storage.item_dir(item_id) / "article" / "article.json"
    if not path.is_file():
        return None
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None


def resolve_resource(item_id: str, filename: str) -> Path:
    """Only flat filenames inside this item's resource folder are servable."""
    if not re.fullmatch(r"[A-Za-z0-9._-]{1,80}", filename or ""):
        raise ValueError("非法的资源名")
    folder = storage.item_dir(item_id) / "article" / "resources"
    path = (folder / filename).resolve()
    if path.parent != folder.resolve():
        raise ValueError("资源路径越界")
    return path
