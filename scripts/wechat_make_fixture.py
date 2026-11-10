"""Reduce a full WeChat page to a small, semantics-preserving test fixture.

A real 公众号 page is 2–3 MB of inline CSS/JS, which is too heavy to commit for
every label. What the extractor actually reads is a narrow slice: the meta
tags, ``#js_content``, the title/account nodes and a handful of inline
constants. This script keeps exactly those and verifies the reduced page
extracts to the same blocks as the original. It does not anonymize the text or
account metadata: keep outputs in ignored local storage, not public fixtures.

Usage::

    python scripts/wechat_make_fixture.py SOURCE.html .local/wechat/reduced.html
"""

from __future__ import annotations

import argparse
import re
import sys
from pathlib import Path

BACKEND = Path(__file__).resolve().parents[1] / "backend"
if str(BACKEND) not in sys.path:
    sys.path.insert(0, str(BACKEND))

from bs4 import BeautifulSoup  # noqa: E402

from app.services import wechat_article as W  # noqa: E402

#: Inline constants the extractor reads out of the raw HTML.
SCRIPT_PATTERNS = (
    r"create_time\s*:\s*['\"][^'\"]*['\"]",
    r"create_timestamp\s*:\s*['\"][^'\"]*['\"]",
    r"d\.ct_str\s*=[^;]*;",
    r"d\.nick_name\s*=[^;]*;",
    r"(?:window\.)?(?:msg_title|title)\s*=\s*'[^']*'",
    r"(?:window\.)?item_show_type\s*=\s*'\d+'",
    r"picture_page_info_list:\s*\[[\s\S]{0,200000}?\n\s{0,8}\]",
)

KEEP_META = (
    ("property", "og:title"),
    ("property", "og:article:author"),
    ("property", "og:image"),
    ("name", "author"),
    ("name", "description"),
)


def _snippet(html: str, pattern: str) -> str:
    match = re.search(pattern, html)
    return match.group(0) if match else ""


def reduce_page(html: str) -> str:
    soup = BeautifulSoup(html, "lxml")
    parts: list[str] = ["<!doctype html><html><head><meta charset=\"utf-8\">"]

    if soup.title and soup.title.string:
        parts.append(f"<title>{soup.title.string}</title>")
    for attribute, value in KEEP_META:
        element = soup.find("meta", attrs={attribute: value})
        if element is not None:
            parts.append(str(element))
    parts.append("</head><body>")

    for selector in ("#activity-name", "#js_name"):
        element = soup.select_one(selector)
        if element is not None:
            parts.append(str(element))

    body = soup.select_one("#js_content")
    if body is not None:
        parts.append(str(body))

    scripts = [_snippet(html, pattern) for pattern in SCRIPT_PATTERNS]
    scripts = [f"{script};" for script in scripts if script]
    if scripts:
        parts.append("<script>" + "\n".join(scripts) + "</script>")

    parts.append("</body></html>")
    return "".join(parts)


def _signature(html: str) -> tuple:
    """Comparable extraction result: type, text and level of every block."""
    try:
        article = W.extract(html, "https://mp.weixin.qq.com/s/fixture")
    except W.WechatError as exc:
        return ("error", exc.code, exc.message)
    return (
        "ok",
        article.kind,
        article.heading_source,
        article.title,
        article.account,
        article.published_at,
        tuple((block["type"], block.get("text") or "", block.get("level") or 0) for block in article.blocks),
        tuple(image["url"] for image in article.images),
    )


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("source")
    parser.add_argument("target")
    options = parser.parse_args()

    source = Path(options.source).read_text(encoding="utf-8", errors="replace")
    reduced = reduce_page(source)
    if _signature(source) != _signature(reduced):
        print("reduced page does not extract identically — refusing to write")
        before, after = _signature(source), _signature(reduced)
        for index, (left, right) in enumerate(zip(before, after, strict=False)):
            if left != right:
                print(f"  field {index} differs")
        return 1

    target = Path(options.target)
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text(reduced + "\n", encoding="utf-8")
    print(f"{target}  {len(source) // 1024}KB → {len(reduced) // 1024}KB")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
