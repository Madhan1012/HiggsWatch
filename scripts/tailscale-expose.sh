#!/usr/bin/env bash
set -euo pipefail

PORT="${HIGGSWATCH_PORT:-6021}"
ACTION="${1:-status}"

case "$ACTION" in
  status)
    tailscale serve status
    ;;
  enable)
    echo "==> Exposing http://127.0.0.1:${PORT} on Tailnet HTTPS port ${PORT}..."
    tailscale serve --bg --https="${PORT}" "http://127.0.0.1:${PORT}"
    echo "==> Enabled. Current status:"
    tailscale serve status
    ;;
  disable)
    echo "==> Removing Tailnet HTTPS exposure on port ${PORT}..."
    tailscale serve --https="${PORT}" off
    echo "==> Disabled. Current status:"
    tailscale serve status
    ;;
  *)
    echo "Usage: $0 {status|enable|disable}" >&2
    exit 2
    ;;
esac
