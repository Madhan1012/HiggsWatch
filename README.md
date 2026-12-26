# HiggsWatch

A lightweight, self-hosted personal media ledger for tracking **Anime**, **Manga** (including Manhwa, Manhua, and Novels), and **Movies** — designed with a strict monochrome Apple TV / visionOS frosted-glass interface, a single static Go + SQLite binary, and a low-RAM runtime footprint.

---

## Features

- **Frosted Glass UI & Customizable Home**
  - **Customizable Home** with an icon-only frosted Customize drawer persisted via SQLite `home_layout_json`: toggle and reorder 11 modular rails (**Continue Watching**, **Continue Reading**, **Ready to Watch (YouTube)**, **Marinate**, **Up Next**, **Rewatch & Reread**, **Top Rated**, **Recently Updated**, and **Browse Anime / Manga / Movies**), pick the Hero Spotlight source (or Compact Mode to hide the hero), auto-hide sparse rails (`< 2` items), and configure per-rail item caps (`6 / 10 / 15`).
  - **Two-Tier Pill System & Glass Chrome:** Solid high-contrast primary CTAs, translucent frosted glass secondary pills with `1px` specular borders, circular glass icon buttons, and `backdrop-blur-xl` floating panels/drawers across Dark & Light themes (zero native `<select>` elements).
  - **Category Views** (Anime, Manga, Movies) with **List** and **Kanban** modes persisted per category, custom intra-column manual ordering, drag-and-drop + touch move sheet, frosted collapsible filter rail, and section/subcategory management.
  - **Clean Poster Cards** (`2:3` vertical Manga, `16:9` widescreen Anime/Movies) with below-card translucent frosted hover actions (`Watch` / `Open` + circular `+1` quick-increment), viewport-windowed lazy loading, and zero-pillarbox cover fallbacks.
  - **Rich Detail Pages:** Seamless 2-column atmospheric hero with 2:3 cover poster preserved on all categories, right-side **Frosted Info Card**, collapsible inline **Personal Notes**, sticky frosted mini-bar on scroll, portalized **1–10 Star Rating Popover**, distinct pure-monochrome **Status Badges**, and category-specific lower bodies:
    - **Anime:** Interactive frosted **Episode Grid** (watched/next-up/unwatched tiles with cleaned episode titles & durations), cour-aligned steppers (`+1 / +3 / +12`), and **Next Airing Episode** pill.
    - **Movies:** **Cinematic Showcase** with prominent synopsis, **Film Specs** card, `Watched` toggle, and **Related** row.
    - **Manga:** **Reading Dashboard Split** with chapter-aligned steppers (`+1 / +5 / +10 / +25` + `Catch Up`), Arc/Volume breakdown, and Marinate notes.
  - **Spotlight Search (`⌘K`)**, **Undo Delete** (`Ctrl+Z` / 6-second toast), and **Installable PWA** with mobile-safe typography (`>= 16px` inputs, `>= 44px` touch targets).

- **Zero-Key Metadata Auto-Fill & Ongoing Chapter Tracking**
  - **Anime:** AniList GraphQL search with franchise deduplication, step-through `PREQUEL`/`SEQUEL` BFS multi-season resolution, split-cour labeling, and automatic plain-text `synopsis` + `release_year` persistence (zero extra API calls).
  - **Manga:** AniList + MangaDex (Volume 1 cover preference, `synopsis` & `release_year`) + **MangaUpdates API v1** for ongoing `latest_chapter` counts (`Ch. 116 / 145+` vs. finished `Ch. 303 / 303`).
  - **Movies:** TMDb (`overview`, `release_date`, official posters/backdrops when `HIGGSWATCH_TMDB_TOKEN` is configured) and Fanart.tv v3.2 (when `HIGGSWATCH_FANART_KEY` is configured).
  - **Non-Destructive Refresh:** Edit-mode `Refresh Metadata` preserves custom display titles by default, protects `manual` artwork unless explicitly overwritten, and never overwrites user progress (`current_ep`).

- **Routine Metadata Scanner & Review Queue**
  - Configurable background scanner with field-level toggles (`cover`, `banner`, `parts`, `subcategory`, `labels`, `related`), scope filters, and batch sizes (`10 | 15 | 20 | 50 | All`).
  - Pinned external IDs (`anilist_id`, `mangadex_id`, `tmdb_id`, `mangaupdates_id`) bypass title search.
  - Ambiguous or low-confidence matches are queued in a visual **Review & Pick Match** panel instead of overwriting data.

- **Two-Stage Official YouTube Discovery, Unified Import & `MediaTheater`**
  - **Local Channel Catalog:** Keyless `/playlists` indexer covering **Muse Asia** (primary, treated as burned-in English-sub by default) and **Ani-One Asia** (fallback), with optional **Muse India** / **Ani-One India** channels, 21-day verification caching (`ep1_status`/`verified_at`), fast incremental weekly sync, and manual `Full Re-Index` (`?full=1`).
  - **Strict Verification & Guards:** Episode 1 caption/playability check + Episode 2 paywall/ULTRA spot-check probe, minimum episode coverage floor (`max(3, 25% of total_eps)`) + 1-episode sampler drop, Roman numeral / `Cour` / `Part` / `X` sequel hint parsing, cross-season spillover guard, and `?debug=1` decision trace.
  - **Unified Link Import Pipeline:** Instant `0 ms` local catalog preview pill + auto-link on Add Entry save; universal manual paste box with dry-run season mapping preview, **Auto-distribute** vs. **Pin-to-season** toggle, and `youtube_source_locked` protection; plus JSON backup/import paced background hydration and smart airing-only resync.
  - **Source-Agnostic `MediaTheater`:** Frosted inline theater shell (desktop) or external YouTube launch with return prompt, plus channel-scoped manual fallback links (`Search Muse Asia ↗` & `Search Ani-One ↗`). Optional read-only Jellyfin integration remains disabled by default.

- **Automated Rotating SQLite Backups**
  - Live-safe snapshots via `VACUUM INTO` written to `~/.local/share/higgswatch/backups/`, keeping the latest `N` copies (default `7`) on an `off | daily | weekly` schedule, plus full JSON export/import.

---

## Architecture

```mermaid
flowchart LR
    Browser["Browser / Mobile PWA"] -->|HTTPS via Tailscale or HTTP localhost| Server["higgswatch (Go net/http)"]
    Server --> Static["Embedded React SPA (embed.FS)"]
    Server --> SQLite["SQLite (modernc.org/sqlite, DELETE mode)"]
    Server --> Meta["AniList / MangaDex / MangaUpdates / TMDb / Fanart.tv"]
    Server --> YT["Official YouTube Channel Catalog"]
    Server -. optional .-> JF["Local Jellyfin Server"]
```

| Layer | Technology |
| --- | --- |
| **Backend** | Go `1.26` (`CGO_ENABLED=0`), stdlib `net/http` (`http.ServeMux`) |
| **Database** | Pure-Go SQLite (`modernc.org/sqlite`), single file (`PRAGMA journal_mode = DELETE`) |
| **Frontend** | React `19`, TypeScript, Vite `8`, Tailwind CSS `4`, `lucide-react` |
| **Packaging** | Single static binary (`~13 MB`) with embedded `frontend/dist` via `embed.FS` |
| **Runtime Footprint** | `GOMEMLIMIT=28MiB`, `MemoryHigh=32M`, `MemoryMax=45M` (typical RSS: `~15–17 MB`) |

### SQLite Pragmas & Migrations

SQLite is configured with `SetMaxOpenConns(1)`, `journal_mode = DELETE` (no `-wal`/`-shm` sidecars), `foreign_keys = ON`, `busy_timeout = 5000`, and `cache_size = -2000` (~2 MB cache cap). Embedded migrations in [`backend/migrations/`](backend/migrations/) run automatically via `PRAGMA user_version`:

| Version | File | Summary |
| --- | --- | --- |
| `1` | `001_init.sql` | Core `sections`, `subcategories`, `media`, `parts`, `media_labels`, `media_relations`, `preferences` |
| `2` | `002_artwork_provenance.sql` | Split `banner_url`, provenance columns, artwork flags, and scanner preferences |
| `3` | `003_v1_1_upgrades.sql` | Intra-column `position`, pinned external IDs, next airing fields, `scanner_review_queue`, backup prefs |
| `4` | `004_manga_latest_chapter.sql` | Ongoing Manga `latest_chapter`, `mangaupdates_id`, and `chapter_count_source` |
| `5` | `005_playback_sources.sql` | YouTube playlist/video IDs, episode mappings, and optional Jellyfin linkage |
| `6` | `006_youtube_catalog.sql` | Persisted AniList `alt_titles_json`, `youtube_catalog`, and `youtube_candidates` queue |
| `7` | `007_alpha_schema.sql` | `media.{synopsis,release_year,notes}`, `parts.youtube_source_locked`, `youtube_catalog.{ep1_status,verified_at}`, and `home_layout_json` |

---

## Official Artwork Provenance Policy

Automated lookups and the routine scanner only accept **HTTPS** URLs from four allow-listed CDNs and validate MIME type and real image header dimensions without decoding full pixel buffers into RAM:

- `s4.anilist.co`
- `uploads.mangadex.org` (`/covers/` paths only — chapter `/data/` and `/data-saver/` paths are rejected)
- `image.tmdb.org`
- `assets.fanart.tv`

- **Portrait covers:** `height > width`, aspect ratio in `[0.55, 0.85]`, `width >= 300px`.
- **Hero banners:** `width > height`, aspect ratio `>= 1.5`, `width >= 1000px`.
- **Manual protection:** User-provided artwork is tagged `manual` and never overwritten unless explicitly allowed.
- **No blobs on disk:** Only validated URLs are stored; MangaUpdates is used strictly for chapter counts and publication status, never images.

---

## Quick Start

### Build the Single Binary

```bash
./scripts/build.sh
```

This builds `frontend/dist`, syncs assets into `backend/internal/web/dist`, and compiles `bin/higgswatch` (`CGO_ENABLED=0 -trimpath -ldflags="-s -w"`).

### Local Development

```bash
# Terminal 1: Go backend on http://127.0.0.1:6021
cd backend && go run ./cmd/higgswatch

# Terminal 2: Vite dev server with /api & /healthz proxy to :6021
cd frontend && npm install --legacy-peer-deps && npm run dev
```

### Run as a `systemd --user` Service

Copy [`systemd/higgswatch.service`](systemd/higgswatch.service) to `~/.config/systemd/user/higgswatch.service`, adjust paths if needed, and enable it:

```bash
systemctl --user daemon-reload
systemctl --user enable --now higgswatch

# Day-to-day operations
systemctl --user status higgswatch
systemctl --user restart higgswatch
systemctl --user stop higgswatch
journalctl --user -u higgswatch -f
```

### Expose via Tailscale Serve (Optional)

Expose localhost port `6021` over HTTPS on your Tailnet (e.g., `https://<node>.<tailnet>.ts.net:6021`) without conflicting with services bound to `:443`:

```bash
# First time (requires root, or configure `sudo tailscale set --operator=$USER` once)
sudo tailscale serve --bg --https=6021 http://127.0.0.1:6021

# Helper script once operator permissions are configured
./scripts/tailscale-expose.sh status
./scripts/tailscale-expose.sh enable
./scripts/tailscale-expose.sh disable
```

---

## Configuration

See [`.env.example`](.env.example) for a starter template.

### Environment Variables

| Variable | Default | Purpose |
| --- | --- | --- |
| `HIGGSWATCH_HOST` | `127.0.0.1` | Listen address (localhost-first by default) |
| `HIGGSWATCH_PORT` | `6021` | TCP port (fails loudly if already bound) |
| `HIGGSWATCH_DB` | `$XDG_DATA_HOME/higgswatch/higgswatch.db` (`~/.local/share/higgswatch/higgswatch.db`) | SQLite database path (parent dir created `0700`) |
| `HIGGSWATCH_LOG` | `info` | Log level (`debug`, `info`, `warn`, `error`) |
| `HIGGSWATCH_TMDB_TOKEN` | *(unset)* | Optional TMDb API Bearer token for Movie/TV metadata & artwork |
| `HIGGSWATCH_FANART_KEY` | *(unset)* | Optional Fanart.tv v3.2 API key for Movie/TV artwork |

### CLI Flags

| Flag | Default | Purpose |
| --- | --- | --- |
| `--cover-source-priority` | *(unset)* | Override source priority (e.g. `manga=anilist,mangadex;anime=anilist,tmdb;movie=tmdb,fanart`) |
| `--force-overwrite-manual` | `false` | Allow the routine scanner to overwrite `manual`-tagged artwork |

---

## REST API Overview

All JSON endpoints live under `/api/v1` (plus `GET /healthz`).

| Group | Endpoints |
| --- | --- |
| **Health & Bootstrap** | `GET /healthz`, `GET /api/v1/bootstrap` |
| **Media & Ordering** | `POST /api/v1/media`, `GET /api/v1/media/{id}`, `PATCH /api/v1/media/{id}`, `DELETE /api/v1/media/{id}`, `PUT /api/v1/media/reorder`, `POST /api/v1/media/undo-delete` |
| **Parts & Relations** | `POST /api/v1/media/{id}/parts`, `PATCH /api/v1/parts/{id}`, `DELETE /api/v1/parts/{id}`, `POST /api/v1/media/{id}/relations/{targetId}`, `DELETE /api/v1/media/{id}/relations/{targetId}` |
| **Taxonomy** | `POST /api/v1/sections`, `PUT /api/v1/sections/reorder`, `PATCH /api/v1/sections/{id}`, `DELETE /api/v1/sections/{id}`, `POST /api/v1/subcategories`, `PATCH /api/v1/subcategories/{id}`, `DELETE /api/v1/subcategories/{id}` |
| **Preferences & Data** | `GET /api/v1/preferences`, `PATCH /api/v1/preferences`, `GET /api/v1/export`, `POST /api/v1/import`, `POST /api/v1/reset` |
| **Metadata Lookup** | `GET /api/v1/lookup?category=<anime\|manga\|movie>&q=<query>`, `GET /api/v1/lookup/detail?category=...&provider=...&id=...` |
| **Routine Scanner** | `GET /api/v1/scanner/status`, `POST /api/v1/scanner/run`, `POST /api/v1/scanner/stop`, `PATCH /api/v1/scanner/config`, `GET /api/v1/scanner/review`, `POST /api/v1/scanner/review/{mediaId}/search`, `POST /api/v1/scanner/review/{mediaId}/resolve`, `DELETE /api/v1/scanner/review/{mediaId}` |
| **Backups** | `GET /api/v1/backups`, `POST /api/v1/backups/run`, `PATCH /api/v1/backups/config` |
| **YouTube Playback** | `POST /api/v1/parts/{partId}/youtube`, `POST /api/v1/parts/{partId}/youtube/sync`, `DELETE /api/v1/parts/{partId}/youtube`, `POST /api/v1/media/{id}/youtube`, `POST /api/v1/media/{id}/youtube/preview`, `POST /api/v1/media/{id}/youtube/discover[?debug=1]`, `GET /api/v1/youtube/catalog/status`, `POST /api/v1/youtube/catalog/sync[?full=1]`, `POST /api/v1/youtube/catalog/preview`, `PATCH /api/v1/youtube/config`, `GET /api/v1/youtube/candidates`, `POST /api/v1/youtube/candidates/{id}/approve`, `DELETE /api/v1/youtube/candidates/{id}` |
| **Jellyfin (Optional)** | `GET /api/v1/jellyfin/config`, `PATCH /api/v1/jellyfin/config`, `POST /api/v1/jellyfin/test`, `GET /api/v1/jellyfin/search`, `POST /api/v1/jellyfin/sync`, `POST /api/v1/media/{id}/jellyfin`, `DELETE /api/v1/media/{id}/jellyfin` |

---

## Project Layout

```text
HiggsWatch/
├── backend/
│   ├── cmd/higgswatch/      # Main entrypoint & CLI flags
│   ├── internal/
│   │   ├── api/             # HTTP handlers & routing
│   │   ├── artwork/         # CDN allow-list & low-RAM header geometry validator
│   │   ├── backup/          # Rotating VACUUM INTO SQLite backups
│   │   ├── config/          # Environment configuration loader
│   │   ├── db/              # SQLite init, pragmas, migrations, seeding
│   │   ├── jellyfin/        # Optional local Jellyfin client
│   │   ├── lookup/          # AniList, MangaDex, MangaUpdates, TMDb, Fanart.tv
│   │   ├── models/          # Domain structs & JSON DTOs
│   │   ├── scanner/         # Background metadata scanner & review queue
│   │   ├── service/         # Business logic, transactions, undo ring buffer
│   │   ├── web/             # Embedded SPA static asset handler
│   │   └── youtube/         # Playlist catalog indexer, matcher & verifier
│   └── migrations/          # Embedded numbered SQL migrations (001–007)
├── docs/                    # Roadmap notes & release verification reports
├── frontend/
│   ├── public/              # PWA manifest, monochrome icons, service worker
│   ├── scripts/             # Playback logic verification script
│   └── src/                 # React components, hooks, API client, types
├── scripts/
│   ├── build.sh             # Production frontend + static Go binary build
│   ├── migrate_opentodo.py  # One-time OpenToDo import helper (stdlib only)
│   └── tailscale-expose.sh  # Tailscale Serve enable/disable/status helper
└── systemd/
    └── higgswatch.service   # systemd --user unit template
```

---

## Backup & Restore

```bash
# Single-file SQLite copy (safe because journal_mode = DELETE)
cp ~/.local/share/higgswatch/higgswatch.db ~/higgswatch-backup-$(date +%F).db

# Trigger an immediate rotating VACUUM INTO backup via API
curl -fsS -X POST http://127.0.0.1:6021/api/v1/backups/run

# Export full JSON snapshot
curl -fsS http://127.0.0.1:6021/api/v1/export -o ~/higgswatch-backup-$(date +%F).json

# Check SQLite integrity (read-only)
sqlite3 "file:$HOME/.local/share/higgswatch/higgswatch.db?mode=ro" "PRAGMA integrity_check;"
```

---

## Verification & Tests

```bash
# Backend static analysis & race-enabled unit tests
cd backend && go vet ./... && go test -race ./...

# Frontend type-check, production build & playback logic checks
cd frontend && npx tsc --noEmit && npm run build && npm run test:playback
```
