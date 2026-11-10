#!/usr/bin/env bash
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$REPO_ROOT"

TARGET_TRIPLE="$(rustc -Vv | awk '$1 == "host:" { print $2; exit }')"
if [[ -z "$TARGET_TRIPLE" || "$TARGET_TRIPLE" == *[!a-zA-Z0-9_.-]* ]]; then
  echo "无法确定 Rust target triple。" >&2
  exit 1
fi

# Only the public template enters the bundle. Never overwrite or read either
# the root .env or backend/.env, which may contain a developer's credentials.
BUILD_STAGE="$(mktemp -d "${TMPDIR:-/tmp}/guangji-backend-build.XXXXXX")"
trap 'rm -rf "$BUILD_STAGE"' EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
cp "$REPO_ROOT/.env.example" "$BUILD_STAGE/.env"

echo "开始构建 GuangjiBackend ($TARGET_TRIPLE)..."
pyinstaller \
  -y \
  --name GuangjiBackend \
  --paths "$REPO_ROOT/backend" \
  --distpath "$REPO_ROOT/guangji_frontend/src-tauri/bin" \
  --workpath "$BUILD_STAGE/work" \
  --specpath "$BUILD_STAGE" \
  --hidden-import uvicorn \
  --hidden-import fastapi \
  --hidden-import starlette \
  --add-data "$REPO_ROOT/backend/app/db/builtin_providers.json:." \
  --add-data "$REPO_ROOT/backend/app/db/builtin_providers.json:app/db" \
  --add-data "$BUILD_STAGE/.env:." \
  "$REPO_ROOT/backend/main.py"

# The root copy supports provider_dao; app/db supports model_fallback's
# module-relative resource lookup in a frozen application.
mv \
  "$REPO_ROOT/guangji_frontend/src-tauri/bin/GuangjiBackend/GuangjiBackend" \
  "$REPO_ROOT/guangji_frontend/src-tauri/bin/GuangjiBackend/GuangjiBackend-$TARGET_TRIPLE"

echo "PyInstaller 打包完成，临时配置与构建文件将在退出时清理。"
