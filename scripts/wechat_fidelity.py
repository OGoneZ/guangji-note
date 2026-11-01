"""WeChat extraction fidelity check against the saved sample corpus.

The metric is the one used during the 2026-11-01 research: take every visible
leaf text block of ``#js_content`` as the denominator and ask whether it shows
up in our output. A block that exists and is visible in the source but missing
from the output is a real content loss — the only blocks we are allowed to drop
are the ones a named rule recorded in ``article.stripped``.

Usage::

    python scripts/wechat_fidelity.py /tmp/wx-proto/samples  /tmp/wx-proto/samples2
    python scripts/wechat_fidelity.py --verbose /tmp/wx-proto/samples

This is a local corpus check, not a CI test: the samples are real third-party
pages and are not committed.
"""

from __future__ import annotations

import argparse
import sys
from pathlib import Path

BACKEND = Path(__file__).resolve().parents[1] / "backend"
if str(BACKEND) not in sys.path:
    sys.path.insert(0, str(BACKEND))

from bs4 import BeautifulSoup, Tag  # noqa: E402

from app.services import wechat_article as W  # noqa: E402

LEAF_SKIP = set(W.DROP_TAGS) | {"img", "br", "hr"}


def visible_leaf_blocks(html: str) -> list[str]:
    """Every visible text leaf of the article body, normalised."""
    soup = BeautifulSoup(html, "lxml")
    root = soup.select_one("#js_content")
    if root is None:
        return []
    W._drop_noise(root)
    W._prune_hidden(root)
    blocks: list[str] = []

    def walk(node: Tag) -> None:
        for child in node.children:
            if not isinstance(child, Tag):
                continue
            if (child.name or "").lower() in LEAF_SKIP or W._is_hidden(child):
                continue
            if child.name == "pre" or child.select_one(".code-snippet__fix") is not None:
                text = W._norm(child.get_text("", strip=True))
                if len(text) >= 8:
                    blocks.append(text)
                continue
            has_block_child = any(
                isinstance(grand, Tag) and (grand.name or "").lower() in W.BLOCK_TAGS
                for grand in child.children
            )
            if has_block_child:
                walk(child)
                continue
            text = W._norm(child.get_text("", strip=True))
            if len(text) >= 8:
                blocks.append(text)

    walk(root)
    return blocks


def check(path: Path) -> dict:
    html = path.read_text(encoding="utf-8", errors="replace")
    try:
        article = W.extract(html, "https://mp.weixin.qq.com/s/sample")
    except W.WechatError as exc:
        return {"file": path.name, "status": exc.code}

    # A flattened table row is joined with " | " for readability; the separator
    # must not count as a difference between source and output text.
    haystack = W._norm("".join(block.get("text") or "" for block in article.blocks)).replace("|", "")
    blocks = [block.replace("|", "") for block in visible_leaf_blocks(html)]
    missing = [block for block in blocks if block not in haystack]
    return {
        "file": path.name,
        "status": "ok",
        "kind": article.kind,
        "blocks": len(blocks),
        "missing": len(missing),
        "headings": sum(1 for block in article.blocks if block["type"] == "heading"),
        "images": len(article.images),
        "stripped": len(article.stripped),
        "missing_samples": [block[:40] for block in missing[:3]],
    }


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("dirs", nargs="+")
    parser.add_argument("--verbose", action="store_true")
    options = parser.parse_args()

    total = missing_total = 0
    perfect = 0
    for directory in options.dirs:
        for path in sorted(Path(directory).glob("*.html")):
            result = check(path)
            if result["status"] != "ok":
                if options.verbose:
                    print(f"  {result['file'][:44]:46} {result['status']}")
                continue
            total += 1
            missing_total += result["missing"]
            perfect += 1 if result["missing"] == 0 else 0
            if options.verbose or result["missing"]:
                flag = "  " if result["missing"] == 0 else "丢"
                print(
                    f"{flag} {result['file'][:44]:46} {result['kind']:10} "
                    f"hd={result['headings']:3} img={result['images']:3} "
                    f"缺 {result['missing']:2}/{result['blocks']:4} "
                    f"{result['missing_samples']}"
                )

    print(f"\n可用 {total} 篇｜完全无损 {perfect}/{total}"
          f"｜总缺失块 {missing_total}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
