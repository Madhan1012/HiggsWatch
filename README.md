# HiggsWatch

Personal media ledger for tracking anime, manga, and movies with multi-part progress, rewatch shelf, and cross-category related links.

## Architecture

- **Backend:** Single static Go binary (`CGO_ENABLED=0`) using `net/http` (`http.ServeMux` routing) and pure-Go SQLite (`modernc.org/sqlite`).
- **Frontend:** React + TypeScript + Vite + Tailwind app in [`frontend/`](frontend/), embedded directly into the Go binary via `embed.FS` at build time.
- **Database:** Single copy-safe SQLite file (no `-wal`/`-shm` sidecars) with `PRAGMA journal_mode = DELETE`, `PRAGMA foreign_keys = ON`, `PRAGMA busy_timeout = 5000`, and `PRAGMA cache_size = -2000`.
- **Memory Caps:** `GOMEMLIMIT=28MiB`, `MemoryHigh=32M`, `MemoryMax=45M` (typical live RSS: ~13–17 MB).
- **Cover Art:** Stores validated `http://` or `https://` URLs only (zero image blobs on disk or in SQLite). Uses browser lazy loading + native HTTP caching (`loading="lazy"`, `decoding="async"`, `referrerPolicy="no-referrer"`).

## Configuration

| Variable | Default | Purpose |
| --- | --- | --- |
| `HIGGSWATCH_HOST` | `127.0.0.1` | Listen address (localhost-first by default) |
| `HIGGSWATCH_PORT` | `6021` | Production TCP port (fails loudly if occupied) |
| `HIGGSWATCH_DB` | `~/.local/share/higgswatch/higgswatch.db` | SQLite database file path (parent dir created `0700`) |
| `HIGGSWATCH_LOG` | `info` | Log level (`debug`, `info`, `warn`, `error`) |

## Build

```bash
./scripts/build.sh
```

Builds `frontend/dist`, syncs assets into `backend/internal/web/dist`, and compiles `bin/higgswatch`.

## `systemd --user` Service

Installed at `~/.config/systemd/user/higgswatch.service` (source template: [`systemd/higgswatch.service`](systemd/higgswatch.service)):

```bash
systemctl --user status higgswatch
systemctl --user restart higgswatch
systemctl --user stop higgswatch
journalctl --user -u higgswatch -f
```

## Tailscale Exposure (Localhost → Tailnet)

OpenToDo already uses `tailscale serve` at root `/` on port `443`, so HiggsWatch exposes its own dedicated HTTPS port `6021` (`https://madhan-zenbook.tail4f7c3f.ts.net:6021`):

```bash
# Requires root (or run `sudo tailscale set --operator=$USER` once)
sudo tailscale serve --bg --https=6021 http://127.0.0.1:6021

# Helper script once operator is configured:
./scripts/tailscale-expose.sh status
./scripts/tailscale-expose.sh enable
./scripts/tailscale-expose.sh disable
```

## Local Development

```bash
# Run backend on :6021
cd backend && go run ./cmd/higgswatch

# Run Vite dev server with /api & /healthz proxy to :6021
cd frontend && npm run dev
```

## Backup

Because SQLite runs with `journal_mode = DELETE`, backing up is a single-file copy (or via the REST API):

```bash
# File backup
cp ~/.local/share/higgswatch/higgswatch.db ~/higgswatch-backup-$(date +%F).db

# JSON snapshot export via API
curl -fsS http://127.0.0.1:6021/api/v1/export -o ~/higgswatch-backup-$(date +%F).json
```

## Tests

```bash
cd backend && go vet ./... && go test -v ./...
cd frontend && npx tsc --noEmit && npm run build
```
