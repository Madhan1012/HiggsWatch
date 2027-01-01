# HiggsWatch — Working Reference

A detailed report on how HiggsWatch works: architecture, data model, API,
background jobs, playback and reading systems, offline caches, settings,
deployment, and the invariants that keep user data safe. For installation and
a quick tour, see the top-level [`README.md`](../README.md).

> Snapshot described: `main` at `0c4227c` (migrations `001`–`010`: includes
> Suwayomi Local Library, `MangaReader`, Phase 1 laptop disk cache & Phase 2
> device IndexedDB offline manga cache, PC upstream reachability caching,
> Jellyfin HLS quality selection, music deduplication & offline IndexedDB MP3
> library, and 5-tab liquid-glass Settings).

---

## Table of contents

1. [What HiggsWatch is](#1-what-higgswatch-is)
2. [System overview](#2-system-overview)
3. [Repository map](#3-repository-map)
4. [Startup sequence](#4-startup-sequence)
5. [Configuration](#5-configuration)
6. [Database and migrations](#6-database-and-migrations)
7. [Backend packages](#7-backend-packages)
8. [HTTP API reference](#8-http-api-reference)
9. [Core library flows](#9-core-library-flows)
10. [Metadata lookup and artwork policy](#10-metadata-lookup-and-artwork-policy)
11. [Routine metadata scanner and review queue](#11-routine-metadata-scanner-and-review-queue)
12. [YouTube discovery and import](#12-youtube-discovery-and-import)
13. [Jellyfin video playback](#13-jellyfin-video-playback)
14. [Music playback](#14-music-playback)
15. [Suwayomi local manga library & offline reading](#15-suwayomi-local-manga-library--offline-reading)
16. [Upstream reachability & offline fallbacks](#16-upstream-reachability--offline-fallbacks)
17. [Frontend architecture](#17-frontend-architecture)
18. [Key user workflows](#18-key-user-workflows)
19. [Settings reference](#19-settings-reference)
20. [Backups, export/import, and data safety](#20-backups-exportimport-and-data-safety)
21. [Build, deployment, and operations](#21-build-deployment-and-operations)
22. [Memory and performance design](#22-memory-and-performance-design)
23. [Security and privacy posture](#23-security-and-privacy-posture)
24. [Testing](#24-testing)
25. [Known constraints and extension points](#25-known-constraints-and-extension-points)

---

## 1. What HiggsWatch is

HiggsWatch is a **single-user, self-hosted media ledger** for three kinds of
entries:

- **Anime** — multi-part (seasons/cours), episode progress, next-airing info.
- **Manga** — including manhwa, manhua, and novels; chapter progress with
  "latest chapter" tracking for ongoing series.
- **Movies** — single-part entries with a watched toggle.

Around that ledger it adds four enrichment/playback layers:

1. **Metadata auto-fill** from AniList, MangaDex, MangaUpdates, and
   (optionally) TMDB/Fanart.tv — artwork, synopsis, release year, parts,
   episode/chapter totals, alt titles, franchise relations.
2. **Video playback linkage** — official-channel YouTube playlists discovered
   automatically or attached manually, and optional local Jellyfin episode/
   movie linkage streamed in-app over HLS.
3. **Suwayomi local manga reading** (optional) — links local `.cbz` series
   from Suwayomi Local Source (`sourceId == "0"`), serves pages through a
   guarded streaming proxy, renders them in a full-screen Strip / Paged RTL
   reader, and supports two-tier offline caching (laptop disk + device
   IndexedDB for Airplane Mode).
4. **Music** (optional) — playlists/albums/artists/tracks from Jellyfin
   and/or a read-only local folder (deduplicated, preferring local playback),
   plus a client-side IndexedDB offline MP3/ZIP library, played through a
   persistent mini-player and full-screen player.

Everything ships as **one static Go binary** (~14 MB) with the React
frontend embedded (`embed.FS`) and a single-file SQLite database. There is
no account system, no telemetry, and no external service required to run it.

## 2. System overview

```mermaid
flowchart LR
    Browser["Browser / installed PWA<br/>(IndexedDB offline manga + music)"]
    Server["higgswatch binary (Go net/http)"]
    Static["Embedded React SPA"]
    DB[("SQLite — single file")]
    DiskCache["Laptop manga disk cache<br/>(optional, PC-offline)"]
    Meta["AniList · MangaDex · MangaUpdates<br/>TMDB · Fanart.tv (optional)"]
    YT["YouTube official channels<br/>(Muse Asia / Ani-One tiers)"]
    JF["Jellyfin server (optional)<br/>video HLS + music"]
    Suw["Suwayomi server (optional)<br/>Local Source (sourceId == 0)"]
    Local["Local music folder (optional, read-only)"]

    Browser --> Server
    Server --> Static
    Server --> DB
    Server -.-> DiskCache
    Server --> Meta
    Server --> YT
    Server -.-> JF
    Server -.-> Suw
    Server -.-> Local
```

Design centre of gravity: **your library data is never collateral damage.**
Automated systems (lookups, scanner, YouTube/Jellyfin/Suwayomi sync, imports)
may refresh metadata and playback/chapter mappings, but they are contractually
barred from overwriting user-owned fields — see the invariant list in §20.

## 3. Repository map

```text
HiggsWatch/
├── backend/
│   ├── cmd/higgswatch/main.go     # entry point, flags, wiring, graceful shutdown
│   ├── internal/
│   │   ├── api/                   # HTTP handlers, route registration, upstream reachability,
│   │   │                          #   Suwayomi image proxy, laptop manga disk cache, music dedupe
│   │   ├── artwork/               # 4-domain CDN allow-list + header-geometry validator
│   │   ├── backup/                # rotating VACUUM INTO snapshots + scheduler
│   │   ├── config/                # environment-variable configuration
│   │   ├── db/                    # SQLite open, pragmas, migrations, seeding
│   │   ├── jellyfin/              # Jellyfin client: video linking, HLS info, music
│   │   ├── lookup/                # AniList/MangaDex/MangaUpdates/TMDB/Fanart clients,
│   │   │                          #   franchise BFS, fuzzy fallback, rate limiting
│   │   ├── models/                # domain structs + validation helpers
│   │   ├── music/                 # read-only local-folder scanner, ID3/metadata tags, path-safe resolver
│   │   ├── scanner/               # background metadata scanner + review queue + YT discovery hooks
│   │   ├── service/               # business logic: CRUD, ordering, undo, playback/Suwayomi linking, cache metadata
│   │   ├── suwayomi/              # typed GraphQL client for Suwayomi Local Source (sourceId == "0")
│   │   ├── web/                   # embedded SPA handler (backend/internal/web/dist is build output)
│   │   └── youtube/               # channel catalog indexer, verifier, matcher, episode distributor
│   └── migrations/                # 001–010 SQL migrations (embedded)
├── frontend/
│   ├── public/                    # PWA manifest, icons, service worker (sw.js)
│   ├── scripts/check-playback.ts  # playback, manga, ordering & offline logic unit checks (npm run test:playback)
│   └── src/
│       ├── App.tsx                # top-level state, routing, undo toasts, Airplane Mode sync, layout shell
│       ├── components/            # 36 UI components (see §17)
│       ├── contexts/              # AudioPlayerContext (music + Media Session), UpstreamStatusContext
│       ├── hooks/useTheme.ts      # dark/light/system theme hook
│       ├── services/              # api.ts, storage.ts, search.ts, offlineManga.ts,
│       │                          #   offlineMusicDb.ts, offlineMusicZip.ts, offlineSnapshot.ts
│       ├── types/media.ts         # shared TypeScript domain types
│       └── utils/                 # playback.ts, mangaReading.ts, homeLayout.ts, id3.ts, formatDate.ts
├── docs/
│   ├── WORKING.md                 # this document
│   └── TESTS.md                   # manual + automated QA test suite
├── scripts/
│   ├── build.sh                   # frontend build → embed sync → static Go binary
│   ├── tailscale-expose.sh        # Tailscale Serve enable/disable/status helper
│   └── migrate_opentodo.py        # one-time stdlib-only OpenToDo import helper
└── systemd/higgswatch.service     # systemd --user unit template
```

Scale at time of writing: ~28k lines of Go (32 `_test.go` files), ~34k lines
of frontend TypeScript/TSX (36 components).

## 4. Startup sequence

`backend/cmd/higgswatch/main.go` performs, in order:

1. Parse flags (`--cover-source-priority`, `--force-overwrite-manual`).
2. Load configuration from the environment (`internal/config`), failing
   fast on an invalid port.
3. Configure structured logging (`slog`, level from `HIGGSWATCH_LOG`).
4. Open the database (`internal/db.Open`): create the parent directory
   (`0700`), apply pragmas, run pending migrations, seed defaults (§6).
5. Wire dependencies: `service` (business logic over `*sql.DB`), `lookup`
   client (with optional TMDB/Fanart credentials), `youtube` client,
   `jellyfin` client, `suwayomi` client, `scanner` (scheduler + manual runs),
   `backup` manager, plus the API layer's `upstreamReachability` cache,
   `suwayomiProxyState`, and `mangaCacheManager`.
6. Register every API route on a stdlib `http.ServeMux`, then mount the
   embedded SPA handler at `/` (API paths and `/healthz` are excluded from
   the SPA fallback and return 404 there; a missing embedded frontend
   yields `503` with a "run scripts/build.sh" hint).
7. Bind the listener **before** serving — if the port is taken, the process
   exits with an error instead of hopping ports. Timeouts are set
   (read-header 10s, read/write 30s, idle 60s); long-lived streaming
   handlers (Jellyfin HLS/audio and local music) clear the per-request write
   deadline via `http.ResponseController.SetWriteDeadline(time.Time{})` so
   streams never stall or cut off at 30s.
8. Start the scanner and backup schedulers on a signal-aware context.
9. Serve until `SIGINT`/`SIGTERM`, then gracefully shut down (10s budget).

Recommended check after any start: `GET /healthz` → `{"status":"ok"}`.

## 5. Configuration

Loaded from environment variables only (plus the two CLI flags). See
[`.env.example`](../.env.example) for a starter template.

| Variable / flag | Default | Meaning |
| --- | --- | --- |
| `HIGGSWATCH_HOST` | `127.0.0.1` | Listen address |
| `HIGGSWATCH_PORT` | `6021` | Listen port (validated 1–65535) |
| `HIGGSWATCH_DB` | `$XDG_DATA_HOME/higgswatch/higgswatch.db` | SQLite path; parent dir auto-created `0700` |
| `HIGGSWATCH_LOG` | `info` | `debug` \| `info` \| `warn` \| `error` |
| `HIGGSWATCH_TMDB_TOKEN` | unset | Optional TMDB bearer token (movie metadata/artwork) |
| `HIGGSWATCH_FANART_KEY` | unset | Optional Fanart.tv v3.2 key (movie artwork) |
| `--cover-source-priority` | unset | Override artwork source order, e.g. `manga=anilist,mangadex;anime=anilist,tmdb;movie=tmdb,fanart` |
| `--force-overwrite-manual` | `false` | Let the scanner overwrite `manual`-tagged artwork |

Runtime/application preferences (theme, home layout, scanner/backup
schedules, YouTube, Jellyfin, Suwayomi, manga cache, and music settings) are
**not** env vars — they live in the `preferences` table and are edited in
Settings or via `PATCH /api/v1/preferences` (§19).

## 6. Database and migrations

### Connection profile

- Driver: `modernc.org/sqlite` (pure Go; no CGO).
- **One** open connection (`SetMaxOpenConns(1)`) — minimises RAM and avoids
  SQLite write contention; the API is safe under it because handlers are
  short-lived.
- Pragmas: `journal_mode = DELETE` (single file, copy-safe backups; no
  `-wal`/`-shm` sidecars), `foreign_keys = ON`, `busy_timeout = 5000`,
  `cache_size = -2000` (~2 MB page cache cap).

### Migrations

Migrations are embedded SQL files applied transactionally in filename
order, gated by `PRAGMA user_version`. They are **additive only** — later
versions never rewrite or drop user data.

| Version | File | Contents |
| --- | --- | --- |
| 1 | `001_init.sql` | `sections`, `subcategories`, `media`, `parts`, `media_labels`, `media_relations`, `preferences` |
| 2 | `002_artwork_provenance.sql` | `banner_url`, artwork provenance/flags, scanner preferences |
| 3 | `003_v1_1_upgrades.sql` | Intra-column `position`, pinned external IDs, next-airing fields, `scanner_review_queue`, backup preferences |
| 4 | `004_manga_latest_chapter.sql` | `latest_chapter`, `mangaupdates_id`, `chapter_count_source` |
| 5 | `005_playback_sources.sql` | `jellyfin_item_id`, `youtube_video_id`, `part_episodes` mapping table, Jellyfin preferences |
| 6 | `006_youtube_catalog.sql` | `alt_titles_json`, `youtube_catalog`, `youtube_candidates` |
| 7 | `007_alpha_schema.sql` | `media.{synopsis, release_year, notes}`, `parts.youtube_source_locked`, `youtube_catalog.{ep1_status, verified_at}`, `home_layout_json` |
| 8 | `008_beta_jellyfin_music.sql` | Jellyfin lookup indexes; music preferences (`music_enabled`, sources, local dir, default bitrate) |
| 9 | `009_suwayomi_local.sql` | `part_suwayomi_links`, `part_chapters`; Suwayomi preferences (`suwayomi_enabled`, `suwayomi_url`) |
| 10 | `010_manga_offline_cache.sql` | `manga_cached_chapters`; laptop disk cache preferences (`manga_cache_dir`, `manga_cache_max_gb`) |

### Core tables

- **`media`** — one library entry: category, section/subcategory, title,
  rating (`Unrated` … `Cinema`), cover/banner URLs + provenance + flags,
  pinned external IDs (`anilist_id`, `mangadex_id`, `tmdb_id`,
  `mangaupdates_id`), `next_airing_ep/at`, `latest_chapter`,
  `alt_titles_json`, `synopsis`, `release_year`, `notes`,
  `jellyfin_item_id`, `youtube_video_id`, `position`, timestamps.
- **`parts`** — seasons/cours/volumes of an entry: `label`, `current_ep`
  (float, so decimal chapters work), `total_eps`, `stream_url`,
  `youtube_playlist_id`, `youtube_channel`, `youtube_source_locked`,
  `jellyfin_season_id`, sort order.
- **`part_episodes`** — per-episode source mapping: episode number → title,
  YouTube video ID, Jellyfin episode ID, duration. Replaced atomically per
  part (single transaction) when a source re-syncs.
- **`part_suwayomi_links`** — links a manga `part_id` (PK, FK cascade) to a
  Suwayomi local `manga_id` and `manga_url` (folder key used to re-match if
  IDs change).
- **`part_chapters`** — synced Suwayomi chapters per part (`chapter_id`,
  `chapter_num REAL`, `title`, `page_count`, `chapter_url`). Unique on
  (`part_id`, `chapter_id`).
- **`manga_cached_chapters`** — tracks chapters cached to laptop disk
  (`part_id`, `chapter_id`, `chapter_num`, `page_count`, `size_bytes`,
  `cached_at`) for PC-offline reading.
- **`sections` / `subcategories`** — per-category columns and groupings,
  with icon/swatch, sort order, rewatch flag, and quick-slot semantics.
- **`media_labels`, `media_relations`** — free-form labels and
  franchise links between entries.
- **`preferences`** — key/value store for everything in §19.
- **`youtube_catalog`** — locally indexed official-channel playlists
  (usually 0 ms to query; see §12).
- **`youtube_candidates`** — pending playlist suggestions awaiting approval.
- **`scanner_review_queue`** — ambiguous scanner matches awaiting a pick.

### Seeding

On an empty database it seeds the canonical default sections
(Anime: To Watch, Watching, On Hold, Rewatch, Completed, Dropped,
Bitter & Completed; Manga: To read/read, Reading, Marinate, Hiatus/Axed,
ReRead, Completed, Dropped; Movies: To Watch, Completed, ReWatch,
Dropped) and default preferences. It **never** seeds media entries.

## 7. Backend packages

| Package | Responsibility |
| --- | --- |
| `internal/api` | Route registration and handlers (`api.go`, `playback.go`, `jellyfin.go`, `jellyfin_proxy.go`, `suwayomi.go`, `manga_cache.go`, `manga_cache_handlers.go`, `reachability.go`, `music.go`, `music_dedupe.go`). Thin HTTP layer over `service`; JSON in/out, graceful error mapping, guarded streaming proxies. |
| `internal/service` | All business logic and SQL: media/parts/sections CRUD, reordering, undo-delete ring buffer, preferences, export/import/reset, YouTube/Jellyfin/Suwayomi linking & sync, and laptop manga cache metadata (`manga_cache.go`). |
| `internal/db` | Connection setup, pragmas, migration runner, default seeding. |
| `internal/models` | Domain structs shared with the frontend JSON shape, category/rating/icon validators, ID/URL validators (incl. rejecting YouTube/Jellyfin/Suwayomi thumbnail hosts as stored artwork). |
| `internal/lookup` | Provider clients: AniList GraphQL (incl. batch-by-ID and franchise BFS), MangaDex, MangaUpdates (chapter counts), TMDB, Fanart.tv. Token-bucket rate limiters, `?fuzzy=1` typo fallback, HTML-stripped synopsis parsing. |
| `internal/artwork` | Validates candidate artwork without decoding pixels: HTTPS + 4-domain allow-list, then reads only image-header bytes to check MIME, dimensions, and aspect-ratio rules. |
| `internal/scanner` | Background/manual metadata refresh with per-field toggles, scope/batch filters, circuit-breaker-style rate limiting, and the review queue. Also hosts YouTube discovery orchestration hooks. |
| `internal/youtube` | Official-channel catalog indexer (channel `/playlists` + Innertube browse, **never** search-results scraping), title/season normalization, Ep1/Ep2 verification, coverage floor, episode distributor with spillover guard. Minimal typed JSON structs only; paced (~1.5 s) with `debug.FreeOSMemory()` between heavy pages. |
| `internal/jellyfin` | Jellyfin client: server/user resolution, search, season/episode mapping (incl. Specials, named spin-off folders, split-cour handling without cross-folder duplicates), playback info (media sources, audio/subtitle streams, full-quality HLS), and the music library client. |
| `internal/suwayomi` | Typed GraphQL client for Suwayomi Local Source (`sourceId == "0"` only) with timeouts: fetches local manga list (paged), chapter lists, chapter page URLs, and verifies `sourceId == "0"`. |
| `internal/music` | Read-only local-folder music: scans a configured directory (playlists = sub-folders), extracts audio metadata/tags (`metadata.go`), cleans track titles, resolves files by opaque base64 relative-path IDs with strict escape checks (`ErrOutsideRoot`). Servable via `http.ServeContent` range requests with explicit MIME types. |
| `internal/backup` | `VACUUM INTO` snapshots into `<db dir>/backups/`, keep-last-N rotation, daily/weekly/off scheduler. |
| `internal/config` | Env loading and validation. |
| `internal/web` | Embedded SPA static handler with immutable caching for hashed assets. |

## 8. HTTP API reference

All JSON endpoints live under `/api/v1`; request/response bodies are typed
structs. The SPA is served from `/` by the same binary.

| Group | Endpoints |
| --- | --- |
| Health & status | `GET /healthz`, `GET /api/v1/upstream/status`, `GET /api/v1/bootstrap` (full library payload) |
| Media & ordering | `POST /api/v1/media`, `GET /api/v1/media/{id}`, `PATCH /api/v1/media/{id}`, `DELETE /api/v1/media/{id}`, `PUT /api/v1/media/reorder`, `POST /api/v1/media/undo-delete` |
| Parts & relations | `POST /api/v1/media/{id}/parts`, `PATCH /api/v1/parts/{id}`, `DELETE /api/v1/parts/{id}`, `POST`/`DELETE /api/v1/media/{id}/relations/{targetId}` |
| Taxonomy | `POST`/`PUT reorder`/`PATCH`/`DELETE` on `/api/v1/sections`, same for `/api/v1/subcategories` |
| Preferences & data | `GET`/`PATCH /api/v1/preferences`, `GET /api/v1/export`, `POST /api/v1/import`, `POST /api/v1/reset` |
| Metadata lookup | `GET /api/v1/lookup?category=anime\|manga\|movie&q=…[&fuzzy=1]`, `GET /api/v1/lookup/detail?category=…&provider=…&id=…` |
| Scanner | `GET /api/v1/scanner/status`, `POST /api/v1/scanner/run`, `POST /api/v1/scanner/stop`, `PATCH /api/v1/scanner/config`, `GET /api/v1/scanner/review`, `POST /api/v1/scanner/review/{mediaId}/search`, `POST …/resolve`, `DELETE …/{mediaId}` |
| Backups | `GET /api/v1/backups`, `POST /api/v1/backups/run`, `PATCH /api/v1/backups/config` |
| YouTube playback | `POST`/`DELETE /api/v1/parts/{partId}/youtube`, `POST …/youtube/sync`, `POST /api/v1/media/{id}/youtube`, `…/youtube/preview`, `…/youtube/discover[?debug=1]`, `GET /api/v1/youtube/catalog/status`, `POST …/catalog/sync[?full=1]`, `POST …/catalog/preview`, `PATCH /api/v1/youtube/config`, `GET /api/v1/youtube/candidates`, `POST …/candidates/{id}/approve`, `DELETE …/candidates/{id}` |
| Jellyfin video | `GET`/`PATCH /api/v1/jellyfin/config`, `POST /api/v1/jellyfin/test`, `GET /api/v1/jellyfin/search`, `POST /api/v1/jellyfin/sync`, `POST`/`DELETE /api/v1/media/{id}/jellyfin` (alias `…/jellyfin/link`), `GET /api/v1/jellyfin/video/{itemId}/info`, `…/master.m3u8`, `…/hls/{subpath...}`, `GET /api/v1/jellyfin/music/image/{itemId}` |
| Suwayomi & manga cache | `GET`/`PATCH /api/v1/suwayomi/config`, `POST /api/v1/suwayomi/test`, `GET /api/v1/suwayomi/library`, `POST /api/v1/suwayomi/update-local`, `POST`/`DELETE /api/v1/parts/{id}/suwayomi`, `POST /api/v1/parts/{id}/suwayomi/sync`, `GET /api/v1/parts/{id}/chapters`, `GET /api/v1/suwayomi/chapters/{id}/pages`, `GET /api/v1/suwayomi/chapters/{id}/pages/{index}`, `GET /api/v1/suwayomi/manga/{id}/cover`, `POST`/`DELETE /api/v1/parts/{id}/suwayomi/cache`, `GET …/cache/status`, `POST …/cache/cancel`, `GET /api/v1/suwayomi/cache/summary`, `PATCH /api/v1/suwayomi/cache/config` |
| Music | `GET /api/v1/music/playlists`, `…/playlists/{source}/{id}`, `…/albums[+/{source}/{id}]`, `…/artists[+/{source}/{id}]`, `GET /api/v1/music/tracks?limit=&offset=&q=` (bounded, default 100, max 200), `GET /api/v1/music/local/stream/{id}`, `GET /api/v1/jellyfin/audio/{itemId}/stream` |

## 9. Core library flows

- **Bootstrap**: the frontend loads the entire ledger in one call
  (`GET /api/v1/bootstrap` → entries, sections, subcategories,
  preferences). A snapshot is also persisted to `localStorage`
  (`offlineSnapshot.ts`) so the app can still open in Airplane Mode /
  Tailscale-OFF for offline reading and music. Mutations PATCH individual
  resources.
- **Create/edit media**: validated in `service` (category enum, rating
  enum, section/subcategory existence, artwork URL rules, YouTube/Jellyfin
  ID shapes). `alt_titles_json` is persisted at creation so later matching
  (YouTube/Jellyfin/Suwayomi) works even if the entry was added by name.
- **Ordering**: media carry an intra-section `position`; sections carry a
  sort order respected consistently across list tabs, overflow tabs, and
  Kanban columns. Reorder endpoints are bulk and transactional.
- **Undo delete**: deletions go into a short-lived in-memory ring buffer
  (surfaced in the UI as an undo toast); `POST /api/v1/media/undo-delete`
  restores. Permanent safety net is backups/JSON export (§20).
- **Progress edits** (`current_ep` per part) are plain part PATCHes and are
  never touched by any automated sync.
- **Relations** link franchise entries (prequel/sequel/spin-off) in both
  directions for the detail-page "Related" row.

## 10. Metadata lookup and artwork policy

### Providers by category

- **Anime** — AniList GraphQL search with franchise de-duplication, then a
  step-through `PREQUEL`/`SEQUEL` BFS to resolve multi-season structure
  (split-cour labelling included). `synopsis` (HTML stripped to plain text)
  and `release_year` come from the payloads already fetched — zero extra
  calls.
- **Manga** — AniList + MangaDex (Volume-1 cover preferred) for metadata,
  MangaUpdates API v1 for ongoing `latest_chapter` counts
  (e.g. "Ch. 116 / 145+") and that series' status. MangaUpdates images are
  never used (counts/status only).
- **Movies** — AniList/TMDB (overview → synopsis, `release_date` year,
  official posters/backdrops when a TMDB token is configured) and
  Fanart.tv (when its key is configured).

Pinned external IDs on an entry (`anilist_id`, etc.) bypass title search
entirely. Edit-mode refresh is non-destructive by default: it preserves a
custom display title unless asked not to, never overwrites `manual`
artwork unless explicitly allowed, and never touches progress.

### Fuzzy fallback (`?fuzzy=1`)

When an exact query returns no hits (the bulk-add flow with misspelled
names), the lookup runs at most two bounded fallback queries through the
same rate limiters, then re-ranks candidates by Levenshtein distance +
token overlap so the intended title surfaces first (e.g.
"atack on titan" → *Attack on Titan*).

### Artwork allow-list (strict)

Automated artwork may **only** come from four HTTPS CDNs:

- `s4.anilist.co`
- `uploads.mangadex.org/covers/…` (chapter `/data/…` paths rejected)
- `image.tmdb.org`
- `assets.fanart.tv`

Validation reads only the image header bytes (no full decode into RAM):
portrait covers must be `height > width`, aspect 0.55–0.85, width ≥ 300px;
hero banners must be landscape, aspect ≥ 1.5, width ≥ 1000px. YouTube,
Jellyfin, and Suwayomi thumbnail hosts are rejected as stored artwork
everywhere, including manual pastes. Only validated URLs are stored — never
image blobs. (For linked Suwayomi manga, the Suwayomi cover is overlaid at
display time with fallback to the stored `cover_url` — §15.)

## 11. Routine metadata scanner and review queue

A background job (off by default; daily/weekly when enabled) refreshes
existing entries — artwork, banners, parts, subcategory, labels, related —
with field-level toggles, scope filters, and batch sizes
(`10 | 15 | 20 | 50 | All`). Runs are also triggerable manually from
Settings, and status/stop are exposed over the API.

Safety rules:

- Pinned external IDs are used directly; title search is only a fallback.
- Low-confidence or ambiguous matches are **not** applied — they land in
  the review queue (`scanner_review_queue`) for a human "Review & Pick
  Match" decision in Settings.
- Manual artwork and custom titles are protected unless the operator
  explicitly opts into overwriting (`--force-overwrite-manual` / toggles).

## 12. YouTube discovery and import

### Catalog

A local index of playlists from verified official channels, in priority
order: **Muse Asia** (tier 1), **Ani-One Asia** (tier 2), and optionally
**Muse India** / **Ani-One India** (tiers 3–4, off by default). It is built
from each channel's `/playlists` pages via the Innertube browse API —
search-results scraping is deliberately never used. Weekly syncs are
**incremental** (stop after a page of already-known IDs); a manual
`Full Re-Index` (`?full=1`) re-walks everything. Indexing is paced and
memory-shedding (`debug.FreeOSMemory()` per channel/page).

### Verification guards (before auto-attach)

1. **Muse Asia is English-sub by default**: passes when Episode 1 is
   playable, Japanese ASR captions exist, and the dub/non-English denylist
   is clean — no literal "[English Sub]" string required (this stops the
   old fall-through to Ani-One Asia).
2. **Episode 2 probe**: for multi-episode candidates, Ep 2 must also be
   playable — this catches free-Episode-1 teasers and `ULTRA` members-only
   paywalls hiding behind a free first episode.
3. **Coverage floor**: if a part has ≥ 6 episodes, a playlist mapping fewer
   than `max(3, 25% of total_eps)` episodes is not auto-attached;
   1-episode samplers are dropped outright and partial matches go to the
   candidates queue with reason `sparse_coverage`.
4. **Negative caching**: `ep1_status` (`ok`, `unplayable`, `members_only`,
   `dub_rejected`) + `verified_at` are persisted on catalog rows; dead
   results are skipped for ~21 days instead of being re-probed weekly.
5. **Diagnostics**: `POST …/youtube/discover?debug=1` returns a concise
   per-tier decision trace (e.g. which tier was skipped and why).

### Matching and distribution

Titles are normalised and parsed for season hints beyond "Season 2"/"S2":
Roman numerals (`II`, `III`, `IV`), "2nd/3rd Season", `Part 2`, `Cour 2`,
and trailing sequel markers (`… X` → Season 2) — so sequels don't collide
with Season 1. Episode mapping (`DistributeEpisodes`) blocks minor
cross-season spillover (a few stray specials leaking into the next season)
unless the playlist is a mega-playlist or covers a meaningful share of the
next part. Candidate matches below auto-attach confidence appear in
Settings → Playback → YouTube candidates for approve/dismiss.

### Unified import pipeline

One `Preview → Verify → Map → Upsert` pipeline serves all three entry
points:

- **Add Entry**: `POST /api/v1/youtube/catalog/preview` queries the local
  catalog only (0 ms, no network) and shows an instant pill ("Muse Asia ·
  2 seasons detected · Auto-link on save") with an opt-out toggle; on save,
  discovery runs immediately.
- **Manual paste** (detail page or modal): accepts `PL…` playlist URLs,
  `watch?v=…&list=…`, `youtu.be/…`, single videos, and raw IDs. The dry-run
  preview shows the season map ("Season 1: 12/12 · Season 2: 12/12") with
  advisory warnings (never hard-blocking a human paste), a choice of
  **Auto-distribute** vs **Pin to this season**, and sets
  `youtube_source_locked`, after which automated rescans refresh episodes
  for airing shows without replacing the user's chosen playlist.
- **JSON import**: playback IDs persist immediately; episode hydration runs
  as a single-flight, paced background job, and per-part `part_episodes`
  replacement is atomic (one transaction — no stale rows, no touched
  progress/artwork).

Weekly resyncs are restricted to airing/incomplete parts
(`mapped < total` or unknown total), plus a lightweight "Playlist
unavailable" licence-alive badge for completed parts whose playlist died.

## 13. Jellyfin video playback

Optional and disabled by default (`jellyfin_enabled=false`). When enabled:

- **Connection**: internal/public URLs, API key, and server ID are stored
  in preferences (Settings → Playback). The backend resolves the user and
  talks to Jellyfin with the key server-side; the browser never sees it.
- **Linking/sync**: series are matched by external IDs/title+alt-titles,
  then seasons are mapped **by filesystem folder** from Jellyfin's season
  items — preventing virtual cross-folder duplicates. Split-cour exports
  (24 episodes split across two HiggsWatch parts) are handled, as are
  `Specials` and named spin-off/OVA folders, which become their own parts.
  Unmatched Jellyfin items (e.g. a movie present on disk but not yet in the
  ledger) are listed in Settings with a one-click **Add & Link** that pulls
  official TMDB/AniList artwork/synopsis first.
- **Streaming**: the backend proxies Jellyfin's HLS (`master.m3u8` +
  segment subpaths, with full-quality video bitrates, optional quality cap,
  and audio/subtitle stream selection), clears the HTTP write deadline on
  streaming responses so long episodes never time out at 30s, and exposes
  playback info (media sources, audio/subtitle streams, dimensions). In the
  frontend, `hls.js` is a lazily loaded separate chunk; `JellyfinVideoPlayer`
  includes a **Quality** selector plus audio/subtitle track menus rendered as
  portalised frosted popovers (mobile bottom sheets) anchored **outside**
  the `<video>` frame so iOS Safari's native inline controls are never
  obstructed.

YouTube episode mappings are preserved when Jellyfin is linked; the detail
page shows a `Jellyfin | YouTube` source switcher per part/episode.

## 14. Music playback

Enabled optionally; online and offline sources can be used together:

- **Jellyfin music** — playlists, albums, artists, and a paginated track
  search (`limit` 1–200 default 100, `offset`, server-side `SearchTerm`),
  streamed via `GET /api/v1/jellyfin/audio/{itemId}/stream` with the API
  key applied server-side and the HTTP write deadline cleared. Artwork is
  proxied via `GET /api/v1/jellyfin/music/image/{itemId}` (prefers
  track-level artwork with album fallback, paginated without cap issues,
  square `aspect-square` `object-cover` containers in the UI).
- **Local folder** (`music_local_dir`) — read-only scan: sub-folders are
  playlists; supported extensions `.mp3 .m4a .opus .flac .ogg .wav`;
  extracts embedded audio metadata/tags (`internal/music/metadata.go`),
  cleans track titles, addresses tracks by opaque IDs encoding the relative
  path with strict root-escape checks, and streams via `http.ServeContent`
  with range support, explicit MIME types, and cleared write deadlines.
- **Jellyfin + Local deduplication** (`internal/api/music_dedupe.go`) — when
  both sources are enabled, matching tracks are deduplicated across lists,
  **preferring local playback** so playback works instantaneously and
  survives remote PC sleep.
- **Offline device library (IndexedDB)** — `offlineMusicDb.ts`
  (`higgswatch_offline_music`) + `offlineMusicZip.ts` + `utils/id3.ts` let
  you import MP3 files or large `Music.zip` archives directly into browser
  IndexedDB (zero backend RAM/SQLite footprint). The ZIP importer uses
  streaming zero-copy `File.slice()` (reading only the EOCD + Central
  Directory and extracting one MP3 at a time with lazy `fflate` for DEFLATE)
  so peak RAM stays under ~25 MB even on iOS Safari for 1+ GB archives.

Frontend: `AudioPlayerContext` owns the single `<audio>` element, queue,
play/pause/next/prev, shuffle, volume, mobile Safari audio stall recovery,
and the Media Session API (1:1 Lock Screen artwork & controls); starting
video playback auto-pauses music. `MusicMiniPlayer` is the persistent bottom
bar with an Up Next drawer and `AppleMusicPlayer` provides the full-screen
player; playback continues across views. Default stream bitrate for Jellyfin
music is configurable (`music_default_bitrate`, default 192000).

## 15. Suwayomi local manga library & offline reading

Optional and disabled by default (`suwayomi_enabled=false`, default URL
`http://127.0.0.1:4567`). Designed strictly around Suwayomi's **Local
Source** (`sourceId == "0"`).

### Local-only guard & guarded image proxy

- Every chapter list and page request verifies `sourceId == "0"` in one
  shared guard (`403` for non-local manga). The browser only ever sends
  integer IDs, never URLs or file paths.
- Upstream proxy paths must start with `/api/v1/` (no traversal, host, or
  scheme), strip `updateProgress`, allow only JPEG/PNG/WebP/AVIF/GIF with
  `X-Content-Type-Options: nosniff`, stream without buffering whole pages,
  limit concurrency to 6 in-flight slots (cancelling cleanly on
  `r.Context().Done()`), and enforce a **25 MiB** per-page cap (rejecting
  oversize `Content-Length` upfront or aborting mid-stream via
  `http.ErrAbortHandler`).
- An in-memory LRU caches `chapterId → []pagePath` for at most 8 chapters
  (cleared on sync, unlink, or URL change).

### Linking, discovery & poster fallback

- **Settings → Playback → Suwayomi Local Library** provides enable/URL/Test,
  a **Local Library** browser (*Linked*, *Suggested match*, *Not in
  HiggsWatch* with **Add & Link**), and **Update from local library**
  (`POST /api/v1/suwayomi/update-local`), which auto-links exact title
  matches and places fuzzy/ambiguous candidates into an approval queue.
- Linked manga get a **Local** badge on cards, a **Local only** filter in
  the Manga category view, and a Local chip on the detail page.
- **Poster display order** (runtime only — never writes Suwayomi URLs into
  `cover_url`/`banner_url`): Suwayomi cover proxy (or laptop disk cache
  cover when PC is offline) → stored `cover_url` → placeholder. Unlinking
  immediately restores the stored cover and keeps all progress.

### Chapter list & reading progress rules

- Opening a linked manga syncs its chapter list (and has a manual Refresh
  button). If Suwayomi is unreachable, stored links and chapters remain
  intact.
- Numbered chapters sort numerically (including decimals like `12.5`), with
  Chapter `0` listed first and unnumbered chapters (`-1`, e.g. `Bonus.cbz`,
  `Prologue.cbz`) grouped under **Extras** sorted alphabetically.
- Read state: `chapter_num > 0 && chapter_num <= current_ep`. Chapter `0`
  and unnumbered extras (`-1`) are never auto-marked read and never alter
  `current_ep`.
- On reaching the last page (via real page views, never preloading):
  `current_ep = max(current_ep, chapter_num)` once, with an **Undo** toast.
  Re-reading an earlier chapter never lowers progress. First open moves
  `To Read → Reading`; `Completed` is prompted only when a known
  `total_eps` is reached (exceeding `total_eps` clamps and shows a notice).

### Full-screen `MangaReader`

- Supports **Strip** (webtoon, zero-gap vertical scroll) and **Paged RTL**
  (right-to-left) modes, remembered per series.
- **Strip mode** includes elapsed-time **Auto-scroll** with per-device
  speed control (auto-hides UI on start, omits page tracker/slider in Strip
  mode) and a desktop width slider (450–1200px).
- **Desktop navigation**: unified click and keyboard navigation (`←`/`→`,
  `Space` to advance, `Esc` to close).
- **iPhone 13 / mobile PWA**: full-width strip, safe-area padding, 44px
  touch targets, pinch zoom, and 28px left-edge swipe exclusion in RTL so
  the iOS back gesture is never hijacked.
- **Windowed loading**: only nearby pages are kept mounted (placeholder
  heights preserved when unloading). Resume position is saved in
  `localStorage` keyed by `partId` + chapter title/filename so it survives
  Suwayomi `chapter_id` changes.

### Two-tier offline manga reading

1. **Phase 1 — Laptop disk cache (PC-offline)** (`manga_cache.go`,
   `manga_cached_chapters`): saves selected chapters (`All` or numeric
   chapter range, incl. decimals) and the series cover to `<manga_cache_dir>`
   on the HiggsWatch host (`2` concurrent page downloads, `manifest.json`
   per chapter, optional `manga_cache_max_gb` cap). When your PC running
   Suwayomi is asleep or unreachable, `/api/v1/suwayomi/chapters/{id}/pages`
   and `/pages/{index}` transparently serve from laptop disk cache.
2. **Phase 2 — Device IndexedDB cache (Airplane Mode)** (`offlineManga.ts`,
   `higgswatch-offline-manga`, `SaveOfflinePopover.tsx`): downloads chapters
   directly into the phone/browser's IndexedDB (`series`, `chapters`,
   `pages`, `progressOutbox` stores) with storage-quota reporting and an
   **Offline** filter in Manga view. Paired with `offlineSnapshot.ts`, you
   can open the PWA completely offline, read cached chapters in
   `MangaReader`, and have reading progress queued in `progressOutbox`
   (deduplicated per `partId`, keeping `max(currentEp, chapterNum)`) and
   automatically flushed to the server on reconnect.

## 16. Upstream reachability & offline fallbacks

When Jellyfin or Suwayomi runs on a separate PC that may be asleep or off
the network, `internal/api/reachability.go` caches probe results per service
with a 30s TTL and 2.5s timeout (`GET /api/v1/upstream/status`), and
`UpstreamStatusContext.tsx` exposes that state to the UI:

- **Suwayomi offline**: cards skip broken proxy covers and fall back to
  stored `cover_url` (or laptop disk cache cover); cached chapters remain
  readable from laptop disk or device IndexedDB.
- **Jellyfin offline**: music automatically falls back to local-folder
  tracks and device IndexedDB offline playlists without blocking on
  timeouts.
- **Auto-recovery**: once the PC returns, reachability flips back cleanly on
  the next probe or successful request.

## 17. Frontend architecture

React 19 + TypeScript + Vite 8 + Tailwind CSS 4, `lucide-react` icons,
`hls.js` (lazy), `fflate` (lazy DEFLATE for offline `Music.zip`). State
lives in `App.tsx` (route, library state, preferences, undo toast,
offline/Airplane Mode snapshot & progress sync, modals); there is no router
library — views are value-switched (`home`, `category`, `detail`, `music`,
`settings`).

### Component map (36 components)

| Area | Components |
| --- | --- |
| Shell | `App`, `Sidebar`, `TopBar`, `SpotlightSearchModal` (⌘K), `SegmentedControl`, `MonochromeSelect` (portalised; **no native `<select>` anywhere**) |
| Home | `HomeView` (rails + hero), `HomeCustomizeDrawer`, `HeroBanner` |
| Library | `CategoryView` (list/kanban, single section bar, glass filter popover, Local/Offline filters), `KanbanBoard`, `MediaCard` |
| Detail | `DetailView` (atmospheric hero, info card, notes, sticky mini-bar), `AnimeEpisodeGrid`, `MangaChapterList`, `SaveOfflinePopover`, `RatingPopover` (portalised 1–10 stars), `StatusBadge` |
| Entry | `EntryModal` (add/edit with lookup, YT preview, manual-paste box) |
| Playback & Reader | `MediaTheater` (source-agnostic shell), `JellyfinVideoPlayer`, `YouTubeTheaterModal`, `MangaReader` (Strip + Paged RTL + Auto-scroll), `PlaybackSourcesCard` |
| Music | `MusicView` (Playlists/Albums/Artists/Tracks/Offline, single-row mobile tab bar, shimmer skeletons), `MusicMiniPlayer`, `AppleMusicPlayer` |
| Settings | `SettingsView` (5-tab split glass view) plus cards: `MetadataScannerCard`, `ReviewQueuePanel`, `AutomatedBackupsCard`, `PlaybackSourcesCard`, `SuwayomiSettingsCard`, `BulkAddByNamesCard`, `SectionManagerModal`, `ConfirmDialog` |
| Support | `Artwork` (allow-list-safe rendering + Suwayomi/offline fallbacks), `AppleIcons`, `hooks/useTheme`, `contexts/AudioPlayerContext`, `contexts/UpstreamStatusContext` |

### Design system rules actually enforced

Strict monochrome liquid/frosted glass in Dark and Light: solid-white
primary pills (inverted in Light), translucent `backdrop-blur` secondary
pills with 1px specular borders, circular glass icon buttons, pure-monochrome
status badges (solid `✓` Completed, frosted+dot Watching/Reading, `↻`
Rewatch, dashed Marinate, dimmed `⊘` Dropped, outline To Watch/To Read).
Mobile: `viewport-fit=cover`, standalone PWA safe-area padding & `dvh`
sizing, inputs ≥16px (`text-base` < 640px) to prevent iOS zoom, touch
targets ≥44px, no horizontal overflow at 390×844; all menus portalised to
`document.body` at `z-[120]` (mobile bottom sheets with safe-area padding).

### Playback & manga logic (`utils/playback.ts`, `utils/mangaReading.ts`)

`resolvePlayback(entry, part, episode)` picks the source for an episode
(Jellyfin episode ID vs YouTube video/playlist vs external launch) and the
theater presents a source switcher when both exist. `targetEpisodeFor`
computes the Watch button target: the next unwatched episode, **bounded by
`total_eps`** (never `S1 E25` on a completed 24-episode part — it falls
back to E01 for rewatch). Manga chapter sorting, decimal/Ch. 0/extra (`-1`)
rules, resume keys, section ordering, and offline range/outbox helpers are
all pure functions covered by `npm run test:playback` (69 assertions).

### Home layout (`utils/homeLayout.ts`)

`home_layout_json` (SQLite-backed) describes hero source
(`pinned | continue | youtube | random | compact`), rail order/enabled
flags (11 rails), auto-hide-sparse (`<2` items), and per-rail cap
(6/10/15). Parsing is defensive: corrupt/missing JSON falls back to
defaults. `selectRailEntries`/`selectHeroEntries` are pure functions over
the bootstrap state.

### PWA

`public/manifest.json` + `sw.js` service worker; installable, standalone
display, monochrome icons. `sw.js` never caches `/api/` responses. Hashed
`/assets/*` are served immutable; `sw.js`/`manifest.json` are `no-cache`.

## 18. Key user workflows

1. **Add a title (single)** — Add Entry → type a title and click **Auto-fill**
   to search AniList/MangaDex/TMDB → pick a result (artwork, synopsis, year,
   parts fill in) → optional instant YouTube preview pill/auto-link → save.
   Manual artwork URLs and custom titles are honoured and protected thereafter.
2. **Bulk add by names** — Settings → Library → Bulk Add by Names:
   choose category + destination section, upload a `.txt` (e.g. one produced
   by Export Names Only) or paste lines (numbering/bullets/duplicates
   auto-cleaned, ≤100/batch) → Find Matches (exact search, then `?fuzzy=1`
   typo fallback; duplicates already in the library are detected and
   unchecked) → pick candidates per row or "Add as typed" → Add Selected.
3. **Watch/read** — from a card or detail page: ▶ Watch / +1 steppers
   (anime `+1/+3/+12`, manga `+1/+5/+10/+25/Catch Up` — no `+12` for manga —
   movies Watched toggle). Detail pages offer the episode grid (anime),
   chapter dashboard + Suwayomi chapter list & `MangaReader` (manga), or
   cinematic showcase (movies) plus a sticky mini-bar while scrolling.
4. **Attach playback manually** — paste a playlist/video link on the detail
   page → dry-run season preview → Auto-distribute or Pin-to-season → save
   (source locked). Or use the channel-scoped fallback links
   (`Search Muse Asia ↗`, `Search Ani-One ↗`) and paste the result.
5. **Link Jellyfin** — Settings → Playback: enter server URLs/API key → Test
   → Sync Local Anime & Movies → confirm matches per item, or **Add & Link**
   for Jellyfin items not yet in the ledger → episodes map per part; the
   detail page gains the `Jellyfin | YouTube` switcher.
6. **Link Suwayomi & read offline** — Settings → Playback → Suwayomi Local
   Library: enable + URL → Test → **Update from local library** (exact
   auto-link + approval queue) or browse Local Library to Confirm / **Add &
   Link** → open any linked manga to read in `MangaReader`, or tap **Save
   Offline** to cache chapters to laptop disk (PC-offline) or this device
   (IndexedDB for Airplane Mode).
7. **Refresh metadata** — Settings → Metadata: run manually or wait for the
   schedule; resolve any review-queue items by picking the correct match.
8. **Back up / move installs** — Settings → Data: Export JSON (full fidelity
   incl. YouTube/Jellyfin/Suwayomi links) or name-only `.txt` lists; import
   JSON on another install (episode hydration continues in the background).
   Automated SQLite backups run on their own schedule.

## 19. Settings reference

**Account & Settings** (`SettingsView`) is organised into **5 grouped tabs**
backed by the `preferences` table (`PATCH /api/v1/preferences` unless noted):

- **General**
  - Library Overview (counts of anime/manga/movies with click-through jumps).
  - Appearance: Dark / Light / System theme preview cards (`theme`).
  - Home & Browsing Preferences: default home quick filter
    (`defaultHomeQuickSlot`: to_watch/watching/rewatch), sidebar collapsed
    (`sidebarCollapsed`).
- **Library**
  - Sections & Subcategories: per-category CRUD with icon/swatch/order,
    rewatch-column and quick-slot flags; deletions reassign entries safely
    (last section of a category can't be deleted).
  - Bulk Add by Names card (see §18.2).
- **Metadata**
  - Metadata Scanner: enable + interval (`off|daily|weekly`), batch size,
    field toggles (cover/banner/parts/subcategory/labels/related), scope;
    run/stop status.
  - Review Queue panel for ambiguous matches.
- **Playback**
  - *YouTube*: discovery on/off, include-India-channels toggle, catalog
    status + last sync, incremental sync / Full Re-Index, candidates queue
    (approve/dismiss).
  - *Jellyfin*: enabled, internal/public URL, API key, Test connection,
    Sync Local Anime & Movies, unmatched-item list with Add & Link, last
    sync time.
  - *Music*: music on/off, Jellyfin-music and local-folder toggles, local
    directory, default bitrate (`music_*` preferences).
  - *Suwayomi Local Library*: enabled, URL, Test connection, **Update from
    local library** (exact auto-link + approval queue), Local Library
    browser (Confirm / Add & Link / Unlink), and laptop disk cache settings
    (`manga_cache_dir`, `manga_cache_max_gb`, usage summary).
- **Data**
  - Export JSON backup; Export Names Only (`.txt`, one name per line) for
    Anime, Manga, Movies, Music (music paginates the full library). Sets/
    shows `lastExportedAt`.
  - Import JSON (drag-and-drop) with validation; playback/Suwayomi links
    persist immediately and YouTube episode hydration runs paced in the
    background.
  - Automated Backups: enable, interval (`off|daily|weekly`), keep-last-N
    (default 7, 1–100), last/next backup times, snapshot list, run-now.
  - Danger Zone: clear local library (reset) — export first.
- **Home Customize** (drawer on Home, not Settings) — rail toggles/order,
  hero source picker, auto-hide sparse, per-rail cap, Reset to Default;
  persisted immediately to `home_layout_json`.

## 20. Backups, export/import, and data safety

- **SQLite backups**: `VACUUM INTO` snapshots are live-safe (taken through
  the single connection) into `<db dir>/backups/`, rotated to keep the
  configured count. Manual single-copy backup is also safe because the
  journal mode is `DELETE`.
- **JSON export/import**: versioned payload (entries incl. YouTube, Jellyfin,
  and Suwayomi links, sections, subcategories, preferences). Chapters and
  episodes are rebuilt by sync. Import validates shape
  (`validateImportedState` client-side, service-side checks server-side)
  before applying.
- **Non-mutation contract** for every automated path (lookup refresh,
  scanner, YouTube sync/discover, Jellyfin sync, Suwayomi sync, import
  hydration): never overwrite `media.title` (unless the user explicitly
  refreshes with title replacement), `cover_url`/`banner_url` when tagged
  `manual` (and never write Suwayomi/Jellyfin/YouTube URLs into stored
  artwork), `current_ep` progress, `total_eps`, `latest_chapter`,
  `jellyfin_episode_id`, user `youtube_source_locked` choices, or notes.
  Playback auto-sync only ever rewrites `part_episodes` mappings atomically
  per part; failed/unreachable Suwayomi never deletes stored links or
  chapters.

## 21. Build, deployment, and operations

### Build (`scripts/build.sh`)

1. `npm run build` in `frontend/` → `frontend/dist`.
2. Sync to `backend/internal/web/dist` (build output; `.gitkeep` preserved).
3. `CGO_ENABLED=0 go build -trimpath -ldflags="-s -w"` → `./bin/higgswatch`.

### Run as a user service

`systemd/higgswatch.service` (template): `Type=simple`, restart-on-failure,
env `HIGGSWATCH_HOST/PORT/DB`, `GOMEMLIMIT=28MiB`,
`MemoryHigh=32M`/`MemoryMax=45M`. Install under
`~/.config/systemd/user/`, then
`systemctl --user daemon-reload && systemctl --user enable --now higgswatch`.

### Day-to-day operations

```bash
systemctl --user status higgswatch
journalctl --user -u higgswatch -f
curl -fsS http://127.0.0.1:6021/healthz           # {"status":"ok"}
curl -fsS http://127.0.0.1:6021/api/v1/upstream/status
curl -fsS -X POST http://127.0.0.1:6021/api/v1/backups/run
sqlite3 "file:$HOME/.local/share/higgswatch/higgswatch.db?mode=ro" "PRAGMA integrity_check;"
systemctl --user show higgswatch -p MemoryCurrent -p MemoryPeak
```

### Upgrade procedure (release cutover)

Back up the live DB first (`cp … higgswatch.pre-<tag>-merge.bak.db`), merge/
deploy the new binary, restart the service, then verify: service `active`,
`/healthz` 200, `PRAGMA user_version` at the expected migration,
`integrity_check == ok`, entry count/progress unchanged, memory under
limits. Migrations run automatically on boot and are additive.

### Remote access

Tailscale Serve (`scripts/tailscale-expose.sh`) publishes
`https://<node>.<tailnet>.ts.net:6021` → `http://127.0.0.1:6021` without
touching port 443. That is the intended way to use HiggsWatch from a phone.

## 22. Memory and performance design

- Hard budget: `GOMEMLIMIT=28MiB`, `MemoryHigh=32M`, `MemoryMax=45M`;
  observed production RSS typically ~10–20 MB.
- One SQLite connection, small page cache, `DELETE` journal (no WAL RAM).
- Minimal **typed** JSON structs for all external payloads — never
  `map[string]any` over full YouTube/Jellyfin/Suwayomi responses; 4 MiB
  response caps on artwork header fetches; streaming Suwayomi image proxy
  (never buffers whole pages, 6-slot semaphore, 25 MiB cap, 8-chapter LRU);
  laptop manga cache downloads at 2-page concurrency; `debug.FreeOSMemory()`
  after catalog pages; paced external calls (YouTube ~1.5 s, provider rate
  limiters).
- Frontend: whole-library bootstrap is O(library) once, then incremental
  PATCHes; artwork is validated-and-linked (never decoded in backend);
  `hls.js`, `MangaReader`, and `fflate` are lazy chunks split from the main
  bundle; `MangaReader` windows mounted pages; offline `Music.zip` import
  uses zero-copy `File.slice()` one track at a time (< 25 MB peak RAM);
  music track lists are server-paginated.

## 23. Security and privacy posture

Read this before exposing an instance beyond your own machines:

- **Single-user, no authentication.** The API has no login/session layer;
  anyone who can reach the port can read and modify the library. Default
  bind is localhost; the supported remote-access story is Tailscale (or an
  equivalently trusted proxy/VPN). Do not port-forward it to the internet.
- **Secrets at rest**: the Jellyfin API key and optional TMDB/Fanart tokens
  live in the `preferences` table / environment. Protect the database file
  and backups accordingly; the DB directory is created `0700`.
- **No telemetry**: the only outbound calls are the metadata/playback
  providers you configure (AniList, MangaDex, MangaUpdates, TMDB,
  Fanart.tv, YouTube official channels, your Jellyfin and Suwayomi servers),
  made server-side.
- **Path & proxy safety**:
  - Local music track IDs are opaque encoded relative paths; resolution
    rejects anything escaping the configured root (`ErrOutsideRoot`).
  - Suwayomi proxy enforces `sourceId == "0"`, `/api/v1/` relative paths
    only (no traversal/host/scheme), image MIME allow-list, `nosniff`, and
    25 MiB page cap.
  - Jellyfin HLS proxy validates segment subpaths against path traversal.
- **Input validation**: category/rating/icon enums, ID shapes, artwork
  host allow-list, and thumbnail-host rejection are enforced server-side
  in `models`/`service`, not just in the UI.

## 24. Testing

```bash
cd backend  && go vet ./... && go test -race ./...            # 32 _test.go files
cd frontend && npx tsc --noEmit && npm run build && npm run test:playback
```

Coverage highlights: migrations/seeding (`internal/db`), lookup parsing,
fuzzy ranking, and rate limiting; YouTube catalog/distribute/verify/
waterfall; Jellyfin season mapping, HLS quality/traversal guards, and music
playback; Suwayomi GraphQL client, `sourceId == "0"` guard, proxy traversal/
MIME/oversize/cancellation tests, auto-link/approval queue, and laptop disk
cache (`manga_cache_test.go`); PC upstream reachability caching
(`reachability_test.go`); music deduplication, ID3 metadata, and Safari
stream tests; scanner matching and review queue; frontend playback, manga
reading, section ordering, and offline range/outbox checks
(`check-playback.ts`, 69 assertions), plus unit tests for `storage.test.ts`,
`search.test.ts`, `id3.test.ts`, and `offlineMusicZip.test.ts`. Manual QA
at 390×844 (iPhone 13) and 1440×900 is documented in [`docs/TESTS.md`](TESTS.md).

## 25. Known constraints and extension points

- **One user, whole-state bootstrap.** Fine at personal-library scale; a
  multi-user or huge-library variant would need auth + paginated sync.
- **YouTube is Method-A only** (official `/playlists` + Innertube browse).
  Search-results scraping is intentionally not implemented — it is brittle
  and against the pacing/verification design.
- **Suwayomi is Local Source only (`sourceId == "0"`).** Online search or
  extension downloads would require separate routes and explicit online
  permissions without loosening the local-only guard.
- **MediaTheater seam**: `frontend/src/components/MediaTheater.tsx` is a
  source-agnostic shell (frosted chrome, completion hook at ≥90%/ENDED,
  prev/next, slots for controls/source-switcher) with YouTube and
  Jellyfin-HLS adapters. New sources slot in as additional adapters without
  touching detail/grid progress logic.
- **Extending the schema**: add the next numbered migration (`011_….sql`),
  keep it additive, and extend the typed models/handlers —
  `PRAGMA user_version` gating handles rollout.
- **Providers are replaceable**: lookup clients take base URLs via options,
  so a mirror/self-hosted provider can be substituted without call-site
  changes.
