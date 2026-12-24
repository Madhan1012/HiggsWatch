#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

echo "==> Building React frontend..."
(
  cd "$ROOT_DIR/frontend"
  npm run build
)

echo "==> Syncing frontend/dist into backend/internal/web/dist..."
WEB_DIST="$ROOT_DIR/backend/internal/web/dist"
mkdir -p "$WEB_DIST"
find "$WEB_DIST" -mindepth 1 ! -name '.gitkeep' -delete
cp -r "$ROOT_DIR/frontend/dist/"* "$WEB_DIST/"

echo "==> Compiling single static Go binary (CGO_ENABLED=0)..."
mkdir -p "$ROOT_DIR/bin"
(
  cd "$ROOT_DIR/backend"
  CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o "$ROOT_DIR/bin/higgswatch" ./cmd/higgswatch
)

ls -lh "$ROOT_DIR/bin/higgswatch"
echo "==> Build complete: $ROOT_DIR/bin/higgswatch"
