# HiggsWatch — Working Reference

A detailed report on how HiggsWatch works: architecture, data model, API,
background jobs, playback systems, settings, deployment, and the invariants
that keep user data safe. For installation and a quick tour, see the
top-level [`README.md`](../README.md).

> Snapshot described: `main` after `v2.0.0`
> (`341cf65` plus mobile-theater, music-layout, names-export, fuzzy-lookup,
> and bulk-add commits through `4ff4ee3`).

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
15. [Frontend architecture](#15-frontend-architecture)
16. [Key user workflows](#16-key-user-workflows)
17. [Settings reference](#17-settings-reference)
18. [Backups, export/import, and data safety](#18-backups-exportimport-and-data-safety)
19. [Build, deployment, and operations](#19-build-deployment-and-operations)
20. [Memory and performance design](#20-memory-and-performance-design)
21. [Security and privacy posture](#21-security-and-privacy-posture)
22. [Testing](#22-testing)
23. [Known constraints and extension points](#23-known-constraints-and-extension-points)

---

## 1. What HiggsWatch is

HiggsWatch is a **single-user, self-hosted media ledger** for three kinds of
entries:

- **Anime** — multi-part (seasons/cours), episode progress, next-airing info.
- **Manga** — including manhwa, manhua, and novels; chapter progress with
  "latest chapter" tracking for ongoing series.
- **Movies** — single-part entries with a watched toggle.

Around that ledger it adds three enrichment/playback layers:

1. **Metadata auto-fill** from AniList, MangaDex, MangaUpdates, and
   (optionally) TMDB/Fanart.tv — artwork, synopsis, release year, parts,
   episode/chapter totals, alt titles, franchise relations.
2. **Playback linkage** — official-channel YouTube playlists discovered
   automatically or attached manually, and optional local Jellyfin episode/
   movie linkage streamed in-app over HLS.
3. **Music** (optional) — playlists/albums/artists/tracks from Jellyfin
   and/or a read-only local folder, played through a persistent mini-player.

Everything ships as **one static Go binary** (~14 MB) with the React
frontend embedded (`embed.FS`) and a single-file SQLite database. There is
no account system, no telemetry, and no external service required to run it.

## 2. System overview

```mermaid
flowchart LR
    Browser["Browser / installed PWA"]
    Server["higgswatch binary (Go net/http)"]
    Static["Embedded React SPA"]
    DB[("SQLite — single file")]
    Meta["AniList · MangaDex · MangaUpdates<br/>TMDB · Fanart.tv (optional)"]
    YT["YouTube official channels<br/>(Muse Asia tiers)"]
    JF["Jellyfin server (optional)<br/>video HLS + music"]
    Local["Local music folder (optional, read-only)"]

    Browser --> Server
    Server --> Static
    Server --> DB
    Server --> Meta
    Server --> YT
    Server -.-> JF
    Server -.-> Local
```

Design centre of gravity: **your library data is never collateral damage.**
Automated systems (lookups, scanner, YouTube/Jellyfin sync, imports) may
refresh metadata and playback mappings, but they are contractually barred
from overwriting user-owned fields — see the invariant list in §18.

## 3. Repository map

```text
HiggsWatch/
├── backend/
│   ├── cmd/higgswatch/main.go     # entry point, flags, wiring, graceful shutdown
│   ├── internal/
│   │   ├── api/                   # HTTP handlers and route registration
│   │   ├── artwork/               # 4-domain CDN allow-list + header-geometry validator
│   │   ├── backup/                # rotating VACUUM INTO snapshots + scheduler
│   │   ├── config/                # environment-variable configuration
│   │   ├── db/                    # SQLite open, pragmas, migrations, seeding
│   │   ├── jellyfin/              # Jellyfin client: video linking, HLS info, music
│   │   ├── lookup/                # AniList/MangaDex/MangaUpdates/TMDB/Fanart clients,
│   │   │                          #   franchise BFS, fuzzy fallback, rate limiting
│   │   ├── models/                # domain structs + validation helpers
│   │   ├── music/                 # read-only local-folder scanner and path-safe resolver
│   │   ├── scanner/               # background metadata scanner + review queue + YT discovery hooks
│   │   ├── service/               # business logic: CRUD, ordering, undo, playback linking, Jellyfin sync
│   │   ├── web/                   # embedded SPA handler (backend/internal/web/dist is build output)
│   │   └── youtube/             # channel catalog indexer, verifier, matcher, episode distributor
│   └── migrations/                # 001–008 SQL migrations (embedded)
├── frontend/
│   ├── public/                    # PWA manifest, icons, service worker (sw.js)
│   ├── scripts/check-playback.ts  # playback-logic unit checks (npm run test:playback)
│   └── src/
│       ├── App.tsx                # top-level state, routing, undo toasts, layout shell
│       ├── components/            # 30 UI components (see §15)
│       ├── contexts/              # AudioPlayerContext (music playback + Media Session)
│       ├── hooks/useTheme.ts      # dark/light/system theme hook
│       ├── services/              # api.ts client, storage.ts state helpers, search.ts
│       ├── types/media.ts         # shared TypeScript domain types
│       └── utils/                 # playback.ts (source resolution), homeLayout.ts (rails/hero)
├── docs/
│   ├── WORKING.md                 # this document
│   ├── ALPHA_REPORT.md            # alpha release/cutover report
│   └── ALPHA.txt                  # original alpha roadmap/spec
├── scripts/
│   ├── build.sh                   # frontend build → embed sync → static Go binary
│   ├── tailscale-expose.sh        # Tailscale Serve enable/disable/status helper
│   └── migrate_opentodo.py        # one-time stdlib-only OpenToDo import helper
└── systemd/higgswatch.service     # systemd --user unit template
```

Scale at time of writing: ~21k lines of Go (26 test files), ~24k lines of
frontend TypeScript/TSX.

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
   `scanner` (scheduler + manual runs), `backup` manager.
6. Register every API route on a stdlib `http.ServeMux`, then mount the
   embedded SPA handler at `/` (API paths and `/healthz` are excluded from
   the SPA fallback and return 404 there; a missing embedded frontend
   yields `503` with a "run scripts/build.sh" hint).
7. Bind the listener **before** serving — if the port is taken, the process
   exits with an error instead of hopping ports. Timeouts are set
   (read-header 10s, read/write 30s, idle 60s).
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
schedules, YouTube and Jellyfin/music settings) are **not** env vars —
they live in the `preferences` table and are edited in Settings or via
`PATCH /api/v1/preferences` (§17).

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
- **`sections` / `subcategories`** — per-category columns and groupings,
  with icon/swatch, sort order, rewatch flag, and quick-slot semantics.
- **`media_labels`, `media_relations`** — free-form labels and
  franchise links between entries.
- **`preferences`** — key/value store for everything in §17.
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
| `internal/api` | Route registration and handlers (`api.go`, `playback.go`, `jellyfin.go`, `jellyfin_proxy.go`, `music.go`). Thin HTTP layer over `service`; JSON in/out, graceful error mapping. |
| `internal/service` | All business logic and SQL: media/parts/sections CRUD, reordering, undo-delete ring buffer, preferences, export/import/reset, YouTube linking, Jellyfin linking/sync. |
| `internal/db` | Connection setup, pragmas, migration runner, default seeding. |
| `internal/models` | Domain structs shared with the frontend JSON shape, category/rating/icon validators, ID/URL validators (incl. rejecting YouTube/Jellyfin thumbnail hosts as artwork). |
| `internal/lookup` | Provider clients: AniList GraphQL (incl. batch-by-ID and franchise BFS), MangaDex, MangaUpdates (chapter counts), TMDB, Fanart.tv. Token-bucket rate limiters, `?fuzzy=1` typo fallback, HTML-stripped synopsis parsing. |
| `internal/artwork` | Validates candidate artwork without decoding pixels: HTTPS + 4-domain allow-list, then reads only image-header bytes to check MIME, dimensions, and aspect-ratio rules. |
| `internal/scanner` | Background/manual metadata refresh with per-field toggles, scope/batch filters, circuit-breaker-style rate limiting, and the review queue. Also hosts YouTube discovery orchestration hooks. |
| `internal/youtube` | Official-channel catalog indexer (channel `/playlists` + Innertube browse, **never** search-results scraping), title/season normalization, Ep1/Ep2 verification, coverage floor, episode distributor with spillover guard. Minimal typed JSON structs only; paced (~1.5 s) with `debug.FreeOSMemory()` between heavy pages. |
| `internal/jellyfin` | Jellyfin client: server/user resolution, search, season/episode mapping (incl. Specials, named spin-off folders, split-cour handling without cross-folder duplicates), playback info (media sources, audio/subtitle streams), and the music library client. |
| `internal/music` | Read-only local-folder music: scans a configured directory (playlists = sub-folders), cleans track titles, resolves files by opaque base64 relative-path IDs with strict escape checks (`ErrOutsideRoot`). Servable via `http.ServeContent` range requests. |
| `internal/backup` | `VACUUM INTO` snapshots into `<db dir>/backups/`, keep-last-N rotation, daily/weekly/off scheduler. |
| `internal/config` | Env loading and validation. |
| `internal/web` | Embedded SPA static handler with immutable caching for hashed assets. |

## 8. HTTP API reference

All JSON endpoints live under `/api/v1`; request/response bodies are typed
structs. The SPA is served from `/` by the same binary.

| Group | Endpoints |
| --- | --- |
| Health & bootstrap | `GET /healthz`, `GET /api/v1/bootstrap` (full library payload) |
| Media & ordering | `POST /api/v1/media`, `GET /api/v1/media/{id}`, `PATCH /api/v1/media/{id}`, `DELETE /api/v1/media/{id}`, `PUT /api/v1/media/reorder`, `POST /api/v1/media/undo-delete` |
| Parts & relations | `POST /api/v1/media/{id}/parts`, `PATCH /api/v1/parts/{id}`, `DELETE /api/v1/parts/{id}`, `POST`/`DELETE /api/v1/media/{id}/relations/{targetId}` |
| Taxonomy | `POST`/`PUT reorder`/`PATCH`/`DELETE` on `/api/v1/sections`, same for `/api/v1/subcategories` |
| Preferences & data | `GET`/`PATCH /api/v1/preferences`, `GET /api/v1/export`, `POST /api/v1/import`, `POST /api/v1/reset` |
| Metadata lookup | `GET /api/v1/lookup?category=anime\|manga\|movie&q=…[&fuzzy=1]`, `GET /api/v1/lookup/detail?category=…&provider=…&id=…` |
| Scanner | `GET /api/v1/scanner/status`, `POST /api/v1/scanner/run`, `POST /api/v1/scanner/stop`, `PATCH /api/v1/scanner/config`, `GET /api/v1/scanner/review`, `POST /api/v1/scanner/review/{mediaId}/search`, `POST …/resolve`, `DELETE …/{mediaId}` |
| Backups | `GET /api/v1/backups`, `POST /api/v1/backups/run`, `PATCH /api/v1/backups/config` |
| YouTube playback | `POST`/`DELETE /api/v1/parts/{partId}/youtube`, `POST …/youtube/sync`, `POST /api/v1/media/{id}/youtube`, `…/youtube/preview`, `…/youtube/discover[?debug=1]`, `GET /api/v1/youtube/catalog/status`, `POST …/catalog/sync[?full=1]`, `POST …/catalog/preview`, `PATCH /api/v1/youtube/config`, `GET /api/v1/youtube/candidates`, `POST …/candidates/{id}/approve`, `DELETE …/candidates/{id}` |
| Jellyfin video | `GET`/`PATCH /api/v1/jellyfin/config`, `POST /api/v1/jellyfin/test`, `GET /api/v1/jellyfin/search`, `POST /api/v1/jellyfin/sync`, `POST`/`DELETE /api/v1/media/{id}/jellyfin` (alias `…/jellyfin/link`), `GET /api/v1/jellyfin/video/{itemId}/info`, `…/master.m3u8`, `…/hls/{subpath...}`, `GET /api/v1/jellyfin/music/image/{itemId}` |
| Music | `GET /api/v1/music/playlists`, `…/playlists/{source}/{id}`, `…/albums[+/{source}/{id}]`, `…/artists[+/{source}/{id}]`, `GET /api/v1/music/tracks?limit=&offset=&q=` (bounded, default 100, max 200), `GET /api/v1/music/local/stream/{id}`, `GET /api/v1/jellyfin/audio/{itemId}/stream` |

## 9. Core library flows

- **Bootstrap**: the frontend loads the entire ledger in one call
  (`GET /api/v1/bootstrap` → entries, sections, subcategories,
  preferences). The library is small and single-user, so whole-state sync
  is simpler and fast; mutations then PATCH individual resources.
- **Create/edit media**: validated in `service` (category enum, rating
  enum, section/subcategory existence, artwork URL rules, YouTube/Jellyfin
  ID shapes). `alt_titles_json` is persisted at creation so later matching
  (YouTube/Jellyfin) works even if the entry was added by name.
- **Ordering**: media carry an intra-section `position`; sections carry a
  sort order. Reorder endpoints are bulk and transactional.
- **Undo delete**: deletions go into a short-lived in-memory ring buffer
  (surfaced in the UI as an undo toast); `POST /api/v1/media/undo-delete`
  restores. Permanent safety net is backups/JSON export (§18).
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
hero banners must be landscape, aspect ≥ 1.5, width ≥ 1000px. YouTube and
Jellyfin thumbnail hosts are rejected as artwork everywhere, including
manual pastes. Only validated URLs are stored — never image blobs.

## 11. Routine metadata scanner and review queue

A background job (off by default; daily/weekly when enabled) refreshes
existing entries — artwork, banne­rs, parts, subcategory, labels, related —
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
Settings → Playback Sources → YouTube candidates for approve/dismiss.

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
  in preferences (Settings → Playback Sources). The backend resolves the
  user and talks to Jellyfin with the key server-side; the browser never
  sees it.
- **Linking/sync**: series are matched by external IDs/title+alt-titles,
  then seasons are mapped **by filesystem folder** from Jellyfin's season
  items — preventing virtual cross-folder duplicates. Split-cour exports
  (24 episodes split across two HiggsWatch parts) are handled, as are
  `Specials` and named spin-off/OVA folders, which become their own parts.
  Unmatched Jellyfin items (e.g. a movie present on disk but not yet in the
  ledger) are listed in Settings with a one-click **Add & Link** that pulls
  official TMDB/AniList artwork/synopsis first.
- **Streaming**: the backend proxies Jellyfin's HLS (`master.m3u8` +
  segment subpaths, with subtitle stream selection) and exposes playback
  info (media sources, audio/subtitle streams, dimensions). In the
  frontend, `hls.js` is a lazily loaded separate chunk; `JellyfinVideoPlayer`
  renders track menus as portalised frosted popovers (mobile bottom
  sheets) anchored **outside** the `<video>` frame so iOS Safari's native
  inline controls are never obstructed.

YouTube episode mappings are preserved when Jellyfin is linked; the detail
page shows a `Jellyfin | YouTube` source switcher per part/episode.

## 14. Music playback

Enabled optionally; sources are independent toggles:

- **Jellyfin music** — playlists, albums, artists, and a paginated track
  search (`limit` 1–200 default 100, `offset`, server-side `SearchTerm`),
  streamed via `GET /api/v1/jellyfin/audio/{itemId}/stream` with the API
  key applied server-side. Artwork is proxied via
  `GET /api/v1/jellyfin/music/image/{itemId}` (square `aspect-square`
  `object-cover` containers in the UI).
- **Local folder** (`music_local_dir`) — read-only scan: sub-folders are
  playlists; supported extensions `.mp3 .m4a .opus .flac .ogg .wav`;
  tracks are addressed by opaque IDs encoding the relative path, resolved
  with strict root-escape checks, and streamed with HTTP range support.

Frontend: `AudioPlayerContext` owns the single `<audio>` element, the
queue, play/pause/next/prev, volume, and the Media Session API
(lock-screen/notification controls); starting video playback auto-pauses
music. `MusicMiniPlayer` is the persistent bottom bar with an Up Next
drawer; playback continues across views. Default stream bitrate for
Jellyfin music is configurable (`music_default_bitrate`, default 192000).

## 15. Frontend architecture

React 19 + TypeScript + Vite 8 + Tailwind CSS 4, `lucide-react` icons,
`hls.js` (lazy). State lives in `App.tsx` (route, library state,
preferences, undo toast, modals); there is no router library — views are
value-switched (`home`, `category`, `detail`, `music`, `settings`).

### Component map (highlights)

| Area | Components |
| --- | --- |
| Shell | `App`, `Sidebar`, `TopBar`, `SpotlightSearchModal` (⌘K), `SegmentedControl`, `MonochromeSelect` (portalised; **no native `<select>` anywhere**) |
| Home | `HomeView` (rails + hero), `HomeCustomizeDrawer`, `HeroBanner` |
| Library | `CategoryView` (list/kanban), `KanbanBoard`, `MediaCard` |
| Detail | `DetailView` (atmospheric hero, info card, notes, sticky mini-bar), `AnimeEpisodeGrid`, `RatingPopover` (portalised 1–10 stars), `StatusBadge` |
| Entry | `EntryModal` (add/edit with lookup, YT preview, manual-paste box) |
| Playback | `MediaTheater` (source-agnostic shell), `JellyfinVideoPlayer`, `YouTubeTheaterModal`, `PlaybackSourcesCard` |
| Music | `MusicView` (Playlists/Albums/Artists/Tracks, single-row mobile tab bar, shimmer skeletons), `MusicMiniPlayer` |
| Settings | `SettingsView` plus cards: `MetadataScannerCard`, `ReviewQueuePanel`, `AutomatedBackupsCard`, `PlaybackSourcesCard`, `BulkAddByNamesCard`, `SectionManagerModal`, `ConfirmDialog` |
| Support | `Artwork` (allow-list-safe rendering/fallbacks), `AppleIcons`, `hooks/useTheme`, `contexts/AudioPlayerContext` |

### Design system rules actually enforced

Strict monochrome frosted glass in Dark and Light: solid-white primary
pills (inverted in Light), translucent `backdrop-blur` secondary pills with
1px specular borders, circular glass icon buttons, pure-monochrome status
badges (solid `✓` Completed, frosted+dot Watching/Reading, `↻` Rewatch,
dashed Marinate, dimmed `⊘` Dropped, outline To Watch/To Read). Mobile:
inputs ≥16px (`text-base` < 640px) to prevent iOS zoom, touch targets
≥44px, no horizontal overflow at 390×844; all menus portalised to
`document.body` at `z-[120]` (mobile bottom sheets with safe-area padding).

### Playback resolution (`utils/playback.ts`)

`resolvePlayback(entry, part, episode)` picks the source for an episode
(Jellyfin episode ID vs YouTube video/playlist vs external launch) and the
theater presents a source switcher when both exist. `targetEpisodeFor`
computes the Watch button target: the next unwatched episode, **bounded by
`total_eps`** (never `S1 E25` on a completed 24-episode part — it falls
back to E01 for rewatch). Completion prompts and external-launch return
prompts are centralised here too, and covered by `npm run test:playback`
(31 assertions).

### Home layout (`utils/homeLayout.ts`)

`home_layout_json` (SQLite-backed) describes hero source
(`pinned | continue | youtube | random | compact`), rail order/enabled
flags (11 rails), auto-hide-sparse (`<2` items), and per-rail cap
(6/10/15). Parsing is defensive: corrupt/missing JSON falls back to
defaults. `selectRailEntries`/`selectHeroEntries` are pure functions over
the bootstrap state.

### PWA

`public/manifest.json` + `sw.js` service worker; installable, standalone
display, monochrome icons. Hashed `/assets/*` are served immutable;
`sw.js`/`manifest.json` are `no-cache`.

## 16. Key user workflows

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
   chapter dashboard (manga), or cinematic showcase (movies) plus a sticky
   mini-bar while scrolling.
4. **Attach playback manually** — paste a playlist/video link on the detail
   page → dry-run season preview → Auto-distribute or Pin-to-season → save
   (source locked). Or use the channel-scoped fallback links
   (`Search Muse Asia ↗`, `Search Ani-One ↗`) and paste the result.
5. **Link Jellyfin** — Settings → Playback Sources: enter server URLs/API
   key → Test → Sync Local Anime & Movies → confirm matches per item, or
   **Add & Link** for Jellyfin items not yet in the ledger → episodes map
   per part; the detail page gains the `Jellyfin | YouTube` switcher.
6. **Refresh metadata** — Settings → Metadata Scanner: run manually or wait
   for the schedule; resolve any review-queue items by picking the correct
   match.
7. **Back up / move installs** — Export JSON (full fidelity incl. playback
   IDs) or name-only `.txt` lists; import JSON on another install (episode
   hydration continues in the background). Automated SQLite backups run on
   their own schedule.

## 17. Settings reference

**Account & Settings** (`SettingsView`) sections and the preferences behind
them (`preferences` table; edited via `PATCH /api/v1/preferences` unless
noted):

- **Library Overview** — counts of anime/manga/movies; click-through jumps.
- **Appearance** — Dark / Light / System theme preview cards (`theme`).
- **Home & Browsing Preferences** — default home quick filter
  (`defaultHomeQuickSlot`: to_watch/watching/rewatch), sidebar collapsed
  (`sidebarCollapsed`).
- **Library**
  - **Sections & Subcategories** — per-category CRUD with icon/swatch/order,
    rewatch-column and quick-slot flags; deletions reassign entries safely
    (last section of a category can't be deleted).
  - **Bulk Add by Names** card (see §16.2).
- **Data & Backup**
  - Export JSON backup; Export Names Only (`.txt`, one name per line) for
    Anime, Manga, Movies, Music (music paginates the full library). Sets/
    shows `lastExportedAt`.
  - Import JSON (drag-and-drop) with validation; playback IDs persist
    immediately and episode hydration runs paced in the background.
  - **Danger Zone**: clear local library (reset) — export first.
- **Metadata Scanner** — enable + interval (`off|daily|weekly`), batch
  size, field toggles (cover/banner/parts/subcategory/labels/related),
  scope; run/stop status; **Review Queue** panel for ambiguous matches.
- **Automated Backups** — enable, interval (`off|daily|weekly`), keep-last-N
  (default 7, 1–100), last/next backup times, snapshot list, run-now.
- **Playback Sources**
  - *YouTube*: discovery on/off, include-India-channels toggle, catalog
    status + last sync, incremental sync / Full Re-Index, candidates
    queue (approve/dismiss).
  - *Jellyfin*: enabled, internal/public URL, API key, Test connection,
    Sync Local Anime & Movies, unmatched-item list with Add & Link,
    last sync time.
  - *Music*: music on/off, Jellyfin-music and local-folder toggles,
    local directory, default bitrate (`music_*` preferences).
- **Home Customize** (drawer on Home, not Settings) — rail toggles/order,
  hero source picker, auto-hide sparse, per-rail cap, Reset to Default;
  persisted immediately to `home_layout_json`.

## 18. Backups, export/import, and data safety

- **SQLite backups**: `VACUUM INTO` snapshots are live-safe (taken through
  the single connection) into `<db dir>/backups/`, rotated to keep the
  configured count. Manual single-copy backup is also safe because the
  journal mode is `DELETE`.
- **JSON export/import**: versioned payload (entries incl. playback IDs,
  sections, subcategories, preferences). Import validates shape
  (`validateImportedState` client-side, service-side checks server-side)
  before applying.
- **Non-mutation contract** for every automated path (lookup refresh,
  scanner, YouTube sync/discover, Jellyfin sync, import hydration):
  never overwrite `media.title` (unless the user explicitly refreshes with
  title replacement), `cover_url`/`banner_url` when tagged `manual`,
  `current_ep` progress, `total_eps`, `jellyfin_episode_id`, user
  `youtube_source_locked` choices, or notes. Playback auto-sync only ever
  rewrites `part_episodes` mappings, atomically per part.

## 19. Build, deployment, and operations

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

## 20. Memory and performance design

- Hard budget: `GOMEMLIMIT=28MiB`, `MemoryHigh=32M`, `MemoryMax=45M`;
  observed production RSS typically ~10–20 MB.
- One SQLite connection, small page cache, `DELETE` journal (no WAL RAM).
- Minimal **typed** JSON structs for all external payloads — never
  `map[string]any` over full YouTube/Jellyfin responses; 4 MiB response
  caps on artwork header fetches; `debug.FreeOSMemory()` after catalog
  pages; paced external calls (YouTube ~1.5 s, provider rate limiters).
- Frontend: whole-library bootstrap is O(library) once, then incremental
  PATCHes; artwork is validated-and-linked (never proxied or decoded);
  `hls.js` (~180 KB gzip) is a lazy chunk split from the main bundle;
  music track lists are server-paginated.

## 21. Security and privacy posture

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
  Fanart.tv, YouTube official channels, your Jellyfin server), made
  server-side.
- **Path safety** (local music): track IDs are opaque encoded relative
  paths; resolution rejects anything escaping the configured root.
- **Input validation**: category/rating/icon enums, ID shapes, artwork
  host allow-list, and thumbnail-host rejection are enforced server-side
  in `models`/`service`, not just in the UI.

## 22. Testing

```bash
cd backend  && go vet ./... && go test -race ./...            # 26 _test.go files
cd frontend && npx tsc --noEmit && npm run build && npm run test:playback
```

Coverage highlights: migrations/seeding (`internal/db`), lookup parsing,
fuzzy ranking, and rate limiting; YouTube catalog/distribute/verify/
waterfall; Jellyfin season mapping and music playback; scanner matching
and review queue; API handlers incl. Jellyfin HLS path-traversal guards
and music endpoints; frontend playback-target rules (`check-playback.ts`,
31 assertions: completion bounds, E01 rewatch fallback, source
resolution). Manual QA at 390×844 (iPhone) and 1440×900 is part of the
release routine for UI changes (overflow, tap targets, portal menus).

## 23. Known constraints and extension points

- **One user, whole-state bootstrap.** Fine at personal-library scale; a
  multi-user or huge-library variant would need auth + paginated sync.
- **YouTube is Method-A only** (official `/playlists` + Innertube browse).
  Search-results scraping is intentionally not implemented — it is brittle
  and against the pacing/verification design.
- **MediaTheater seam**: `frontend/src/components/MediaTheater.tsx` is a
  source-agnostic shell (frosted chrome, completion hook at ≥90%/ENDED,
  prev/next, a slots for controls/source-switcher) with YouTube and
  Jellyfin-HLS adapters. New sources slot in as additional adapters
  without touching detail/grid progress logic.
- **Extending the schema**: add the next numbered migration
  (`009_….sql`), keep it additive, and extend the typed models/handlers —
  `PRAGMA user_version` gating handles rollout.
- **Providers are replaceable**: lookup clients take base URLs via options,
  so a mirror/self-hosted provider can be substituted without call-site
  changes.
