#!/usr/bin/env python3
"""Check publishable files for local paths, runtime data and private key material.

This is a repository hygiene check, not a comprehensive secret scanner. It reads
Git-tracked files and non-ignored additions; ignored user data is never opened.
Only filenames and line numbers are reported, never matching contents.
"""
from __future__ import annotations

import re
import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
PRIVATE_SUFFIXES = {".pem", ".key", ".p12", ".pfx", ".db", ".sqlite", ".sqlite3"}
RUNTIME_PREFIXES = (
    ".local/", "archive/", "work/", "config/", "logs/", "note_results/",
    "backend/data/", "backend/config/", "backend/static/", "backend/models/",
    "backend/uploads/", "backend/vector_db/", "backend/bin/",
    "guangji_frontend/src-tauri/bin/",
)
GENERATED_PARTS = {"node_modules", "dist", "dist-ssr", "__pycache__", ".venv", ".pytest_cache", "test-results", "playwright-report"}
LOCAL_PATH = re.compile(r"/(?:Users|home)/[A-Za-z0-9_.-]+/(?:dev|Desktop|Documents|Downloads|projects|\.codex)(?:/|\b)")
PRIVATE_KEY = re.compile(r"-----BEGIN (?:RSA |EC |OPENSSH |DSA )?PRIVATE KEY-----")


def main() -> int:
    output = subprocess.check_output(
        ["git", "ls-files", "--cached", "--others", "--exclude-standard", "-z"], cwd=ROOT,
    )
    files = sorted(set(output.decode().split("\0")) - {""})
    problems: list[str] = []
    checked = 0
    for relative in files:
        path = ROOT / relative
        if not path.is_file():  # A deletion not yet staged is harmless.
            continue
        checked += 1
        name = path.name
        allowed_env = name == ".env.example" or name.endswith(".example") or relative == "guangji_frontend/.env.tauri"
        if name.startswith(".env") and not allowed_env:
            problems.append(f"{relative}: local environment file")
            continue
        if (relative.startswith(RUNTIME_PREFIXES) or set(Path(relative).parts) & GENERATED_PARTS
                or path.suffix in PRIVATE_SUFFIXES or re.search(r"\.(?:db|sqlite3?)-(?:wal|shm|journal)$", name)):
            problems.append(f"{relative}: runtime, generated or private file")
            continue
        raw = path.read_bytes()
        if b"\0" in raw:
            continue
        try:
            content = raw.decode("utf-8")
        except UnicodeDecodeError:
            continue
        for number, line in enumerate(content.splitlines(), 1):
            if LOCAL_PATH.search(line):
                problems.append(f"{relative}:{number}: machine-specific path")
            if PRIVATE_KEY.search(line):
                problems.append(f"{relative}:{number}: private key material")
    if problems:
        print("Repository hygiene check failed:")
        print("\n".join(problems))
        return 1
    print(f"Repository hygiene passed for {checked} publishable files (ignored user data not scanned).")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
