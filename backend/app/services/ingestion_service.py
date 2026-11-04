"""Turn a pasted link into a content identity.

Collection must never require a platform adapter: anything we cannot recognise
is stored as a link so the user's intent is preserved, with an explicit
"unsupported for archiving" outcome instead of a failed collection.
"""

from __future__ import annotations

from dataclasses import dataclass
import re
from urllib.parse import ParseResult, parse_qs, urlencode, urlparse, urlunparse

URL_IN_TEXT = re.compile(r"https?://[^\s<>\"')]+", re.I)
TRACKING_PARAMS = {
    "utm_source", "utm_medium", "utm_campaign", "utm_term", "utm_content",
    "spm", "spm_id_from", "vd_source", "share_source", "share_medium", "share_plat",
    "from", "from_source", "fbclid", "gclid", "ref", "ref_src", "scene", "isappinstalled",
}


def canonical_web_url(url: str) -> str:
    """Stable identity for a web page: no fragment, no tracking parameters.

    Article ids are URL based, so two shares of the same post must collapse to
    one canonical form instead of creating duplicates.
    """
    parsed = urlparse(url)
    kept = [
        (key, value)
        for key, values in parse_qs(parsed.query, keep_blank_values=True).items()
        if key.lower() not in TRACKING_PARAMS
        for value in values
    ]
    query = urlencode(kept)
    path = parsed.path or "/"
    return urlunparse((parsed.scheme, parsed.netloc.lower(), path, "", query, ""))
BVID = re.compile(r"BV[0-9A-Za-z]{10}(?![0-9A-Za-z])")

VIDEO_HOSTS = {
    "bilibili.com": "bilibili",
    "b23.tv": "bilibili",
    "youtube.com": "youtube",
    "youtu.be": "youtube",
    "douyin.com": "douyin",
    "iesdouyin.com": "douyin",
    "kuaishou.com": "kuaishou",
}

XHS_SHORT_HOSTS = {"xhslink.com", "xhslink.cn"}
XHS_NOTE_HOSTS = {"www.xiaohongshu.com", "xiaohongshu.com", "www.rednote.com", "rednote.com"}
XHS_NOTE_PATH = re.compile(r"/(?:explore|discovery/item|user/profile/[a-f0-9]{24})/([a-f0-9]{24})/?$")
XHS_SHORT_PATH = re.compile(r"/(?:[ao]/)?[A-Za-z0-9]+/?$")


def xhs_canonical_url(note_id: str) -> str:
    return f"https://www.xiaohongshu.com/discovery/item/{note_id}"


def _xhs_link(url: str) -> ParsedLink | None:
    parsed = urlparse(url)
    if parsed.hostname not in XHS_SHORT_HOSTS | XHS_NOTE_HOSTS:
        return None
    if parsed.username is not None or parsed.password is not None or parsed.port not in (None, 80, 443):
        return None
    if parsed.hostname in XHS_SHORT_HOSTS and XHS_SHORT_PATH.fullmatch(parsed.path):
        canonical = f"https://{parsed.hostname}{parsed.path.rstrip('/')}"
        return ParsedLink("link", "xiaohongshu", None, canonical, url)
    if parsed.hostname in XHS_NOTE_HOSTS and (note := XHS_NOTE_PATH.fullmatch(parsed.path)):
        return ParsedLink("link", "xiaohongshu", note[1], xhs_canonical_url(note[1]), url)
    return None


WECHAT_HOST = "mp.weixin.qq.com"
#: Identity parameters of a WeChat post; everything else (scene/chksm/srcid/…)
#: is per-share noise that would otherwise create duplicate items.
WECHAT_IDENTITY_PARAMS = ("__biz", "mid", "idx", "sn")


@dataclass(frozen=True)
class ParsedLink:
    kind: str
    platform: str
    source_id: str | None
    canonical_url: str
    original_url: str


def _platform_for(host: str) -> str:
    host = host.lower().split(":")[0]
    for suffix, platform in VIDEO_HOSTS.items():
        if host == suffix or host.endswith("." + suffix):
            return platform
    return ""


def _first_url(text: str) -> str:
    text = (text or "").strip()
    if not text:
        raise ValueError("请输入内容链接")
    match = URL_IN_TEXT.search(text)
    if match:
        return match.group(0)
    if BVID.search(text) or re.fullmatch(r"BV[0-9A-Za-z]{10}", text):
        return text  # bare BV id
    raise ValueError("没有识别到有效链接，请粘贴完整的 http(s) 地址")


def parse_link(text: str) -> ParsedLink:
    for match in URL_IN_TEXT.finditer(text or ""):
        candidate = re.split(r"[，。！？；：）】》」』〗”]", match.group(0), maxsplit=1)[0].rstrip(".,!?;:")
        try:
            if (xhs := _xhs_link(candidate)) is not None:
                return xhs
        except ValueError:
            continue
    raw = _first_url(text)

    if not raw.lower().startswith(("http://", "https://")):
        found = BVID.search(raw)
        if not found:
            raise ValueError("没有识别到有效链接，请粘贴完整的 http(s) 地址")
        return _bilibili_from_bvid(found.group(0), None, raw)

    parsed = urlparse(raw)
    if parsed.scheme not in ("http", "https") or not parsed.hostname:
        raise ValueError("只支持 http 或 https 链接")

    platform = _platform_for(parsed.hostname)
    query = parse_qs(parsed.query)

    if platform == "bilibili":
        found = BVID.search(raw) or (BVID.search(parsed.path) if parsed.path else None)
        if found:
            page = query.get("p", [None])[0]
            return _bilibili_from_bvid(found.group(0), page, raw)
        # Short links (b23.tv) stay unresolved here; resolution happens in the
        # archive job so collection stays fast and offline-tolerant.
        return ParsedLink("video", "bilibili", None, f"https://{parsed.hostname}{parsed.path}", raw)

    if platform == "youtube":
        video_id = query.get("v", [None])[0]
        if not video_id and parsed.hostname.endswith("youtu.be"):
            video_id = parsed.path.strip("/").split("/")[0] or None
        if not video_id and parsed.path.startswith("/shorts/"):
            video_id = parsed.path.strip("/").split("/")[1]
        canonical = (
            f"https://www.youtube.com/watch?v={video_id}" if video_id else raw.split("#")[0]
        )
        return ParsedLink("video", "youtube", video_id, canonical, raw)

    if platform in ("douyin", "kuaishou"):
        segments = [s for s in parsed.path.split("/") if s]
        source_id = segments[-1] if segments and re.fullmatch(r"[\w-]{6,}", segments[-1]) else None
        return ParsedLink("video", platform, source_id, raw.split("#")[0], raw)

    if (parsed.hostname or "").lower() == WECHAT_HOST:
        return _wechat_article(parsed, raw)

    # Any other http(s) page is treated as an article candidate. Whether it can
    # be archived is decided by the article adapter, not by collection.
    path = parsed.path or "/"
    kind = "article" if path not in ("", "/") or query else "link"
    canonical = canonical_web_url(raw)
    return ParsedLink(kind, "web", None, canonical, raw)


def _bilibili_from_bvid(bvid: str, page: str | None, raw: str) -> ParsedLink:
    page_no = 1
    if page:
        try:
            page_no = int(page)
        except ValueError:
            page_no = 1
    if not 1 <= page_no <= 10000:
        raise ValueError("分 P 序号无效")
    source_id = bvid if page_no == 1 else f"{bvid}_p{page_no}"
    canonical = f"https://www.bilibili.com/video/{bvid}"
    if page_no > 1:
        canonical += f"?p={page_no}"
    return ParsedLink("video", "bilibili", source_id, canonical, raw)


def _wechat_article(parsed: ParseResult, raw: str) -> ParsedLink:
    """WeChat posts are articles with their own identity and state machine.

    Two URL shapes exist: ``/s/<token>`` (short share link) and
    ``/s?__biz=..&mid=..&idx=..&sn=..`` (canonical). The token is not derivable
    from the query form, so the two do not collapse into one item; within each
    shape the per-share noise (``scene``, ``chksm``, ``srcid``, ``from``) is
    stripped so forwarding the same post twice stays a duplicate.
    """
    segments = [segment for segment in parsed.path.split("/") if segment]
    token = segments[1] if len(segments) > 1 and segments[0] == "s" else ""

    query = parse_qs(parsed.query, keep_blank_values=False)
    identity = {key: query.get(key, [""])[0] for key in WECHAT_IDENTITY_PARAMS if query.get(key)}

    if token:
        canonical_path = f"/s/{token}"
        source_id = token
    else:
        canonical_path = parsed.path or "/s"
        biz, sn = identity.get("__biz", ""), identity.get("sn", "")
        source_id = f"{biz}:{sn}" if biz and sn else (sn or "")

    canonical = urlunparse((
        "https", WECHAT_HOST, canonical_path, "",
        urlencode(sorted(identity.items())), "",
    ))
    return ParsedLink("article", "wechat", source_id or None, canonical, raw)
