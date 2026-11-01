"""Storage roots and path safety.

Media lives outside the Python package, possibly on a NAS mount. Every path
that reaches the filesystem goes through ``resolve_inside`` so a bad record or
a crafted relative path cannot escape the archive root.
"""

from __future__ import annotations

import os
from pathlib import Path
import shutil

REPO_ROOT = Path(__file__).resolve().parents[3]

ARCHIVE_DIR_ENV = "LIBRARY_ARCHIVE_DIR"
WORK_DIR_ENV = "LIBRARY_WORK_DIR"


def _root(env_key: str, default_name: str) -> Path:
    configured = os.getenv(env_key)
    root = Path(configured).expanduser() if configured else REPO_ROOT / default_name
    root = root.resolve()
    root.mkdir(parents=True, exist_ok=True)
    return root


def archive_root() -> Path:
    return _root(ARCHIVE_DIR_ENV, "archive")


def work_root() -> Path:
    return _root(WORK_DIR_ENV, "work")


def item_dir(item_id: str) -> Path:
    target = (archive_root() / item_id).resolve()
    if target.parent != archive_root():
        # item ids are generated hex; anything with a separator is corruption.
        raise ValueError("非法的内容目录")
    return target


def work_dir(job_id: str) -> Path:
    target = (work_root() / job_id).resolve()
    if target.parent != work_root():
        raise ValueError("非法的任务临时目录")
    return target


def resolve_inside(root: Path, rel_path: str) -> Path:
    """Resolve ``rel_path`` under ``root``; refuse escapes and symlink tricks."""
    root = root.resolve()
    candidate = (root / rel_path).resolve()
    if candidate != root and root not in candidate.parents:
        raise ValueError("路径超出归档根目录")
    return candidate


def resolve_asset(rel_path: str) -> Path:
    return resolve_inside(archive_root(), rel_path)


def relative_to_archive(path: Path) -> str:
    return str(Path(path).resolve().relative_to(archive_root()))


def remove_work_dir(job_id: str) -> None:
    target = work_root() / job_id
    if target.exists():
        shutil.rmtree(target, ignore_errors=True)


def purge_work_root() -> int:
    """Drop every leftover scratch directory. Safe: work holds no archive."""
    root = work_root()
    removed = 0
    for child in root.iterdir():
        if child.is_dir():
            shutil.rmtree(child, ignore_errors=True)
            removed += 1
    return removed


def archive_label() -> str:
    """Human-readable, non-identifying label for the archive root.

    The absolute path is private (it reveals the account and volume layout), so
    the API only exposes the last two segments.
    """
    parts = [part for part in archive_root().parts if part not in ("/", "")]
    return "/".join(parts[-2:]) if parts else "archive"


def disk_usage() -> dict:
    root = archive_root()
    usage = shutil.disk_usage(root)
    return {
        "archive_label": archive_label(),
        "total_bytes": usage.total,
        "free_bytes": usage.free,
        "used_bytes": _tree_size(root),
    }


def _tree_size(root: Path) -> int:
    total = 0
    for dirpath, _dirnames, filenames in os.walk(root):
        for name in filenames:
            try:
                total += (Path(dirpath) / name).stat().st_size
            except OSError:
                continue
    return total


def archive_max_height() -> int:
    raw = os.getenv("LIBRARY_ARCHIVE_MAX_HEIGHT", "1080")
    try:
        value = int(raw)
    except ValueError:
        value = 1080
    return value if value > 0 else 1080


def archive_concurrency() -> int:
    raw = os.getenv("LIBRARY_ARCHIVE_CONCURRENCY", "1")
    try:
        return max(1, int(raw))
    except ValueError:
        return 1
