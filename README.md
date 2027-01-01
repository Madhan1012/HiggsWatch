# HiggsWatch

**A lightweight, self-hosted media ledger for Anime, Manga, and Movies — with
optional YouTube and Jellyfin playback, a Suwayomi local manga reader with
offline reading, and a built-in music player, in a single low-memory static
binary.**

HiggsWatch tracks what you're watching, reading, and planning to watch next.
It fills in artwork, synopses, episode/chapter counts, and playback links
automatically, runs entirely on your own machine, and collects no telemetry.

- **Single binary** — Go backend + embedded React frontend + SQLite database.
  No separate database server, no Docker required.
- **Low footprint** — typically ~10–20 MB RAM in production
  (`MemoryHigh=32M`, `MemoryMax=45M` in the sample systemd unit).
- **Localhost-first** — binds to `127.0.0.1` by default. Expose it to your
  own devices via Tailscale Serve if you want remote access.
- **Installable PWA** — works on desktop and phone (with iOS safe-area support,
  light and dark themes, and offline reading/music support).

> A detailed architecture and feature reference lives in
> [`docs/WORKING.md`](docs/WORKING.md). The manual and automated QA test suite
> lives in [`docs/TESTS.md`](docs/TESTS.md).

## Features

- **Organised library** — Anime, Manga, and Movies with customisable sections
  (To Watch, Watching/Reading, Completed, Rewatch/Reread, Dropped, …),
  subcategories, labels, ratings, and related titles. List and Kanban views,
  drag-and-drop ordering, undo delete.
- **Customisable home screen** — toggle and reorder rails (Continue Watching,
  Ready to Watch, Marinate, Top Rated, …), choose the Hero Spotlight source
  (or hide it), and auto-hide nearly-empty rails.
- **Automatic metadata** — AniList, MangaDex, and MangaUpdates lookups for
  anime/manga, and optional TMDB/Fanart.tv for movies: artwork, synopsis,
  release year, season/part structure, and latest chapter counts. Ambiguous
  matches go to a review queue instead of overwriting your data.
- **Playback & reading that follow your library**
  - *YouTube*: automatic discovery of official-channel playlists
    (Muse Asia / Ani-One Asia) with episode verification, or paste any
    playlist/video link manually with a season-mapping preview.
  - *Jellyfin* (optional): link your local episodes/movies and stream them
    in-app over HLS with full-quality bitrates, quality selection, and
    audio/subtitle track selection.
  - *Suwayomi Local Manga* (optional): link local `.cbz` series from Suwayomi
    Local Source (`sourceId == "0"`), read in-app with a full-screen
    **Strip** (webtoon, with elapsed-time auto-scroll) or **Paged RTL** reader,
    auto-track chapters with Undo, and save chapters offline to laptop disk
    (PC-offline) or device IndexedDB (Airplane Mode reading with automatic
    progress sync on reconnect).
  - *Music* (optional): browse and play music from Jellyfin and/or a local
    folder (deduplicated, preferring local playback), or import MP3s /
    `Music.zip` archives directly into browser IndexedDB for offline phone
    playback, with a persistent mini-player, full-screen player, and Up Next
    queue.
- **Resilient remote-PC handling** — caches Jellyfin and Suwayomi reachability
  with automatic offline fallbacks (local music, cached manga, stored cover
  artwork) and auto-recovery when your PC comes back online.
- **Bulk tools** — add many titles at once from a `.txt` file or pasted list
  (typo-tolerant matching), export name-only lists per category, full
  JSON export/import, and automatic rotating SQLite backups.

## Requirements

| Tool | Version | Needed for |
| --- | --- | --- |
| Go | 1.26+ | Building the binary |
| Node.js + npm | recent LTS | Building the frontend |
| SQLite | — | Not required (embedded); only the `sqlite3` CLI is handy for manual checks |

No API keys are required for the core app. TMDB and Fanart.tv keys are
optional and only improve movie metadata/artwork. See
[Configuration](#configuration).

## Installation

### 1. Build

```bash
git clone https://github.com/Madhan1012/HiggsWatch.git
cd HiggsWatch
./scripts/build.sh
```

This builds the frontend, embeds it into the backend, and produces a single
static binary at `./bin/higgswatch` (~14 MB).

### 2. Run

```bash
./bin/higgswatch
# HiggsWatch is now at http://127.0.0.1:6021
```

On first run it creates the database at
`~/.local/share/higgswatch/higgswatch.db` (override with `HIGGSWATCH_DB`)
and seeds the default sections — it never seeds dummy library entries.

### 3. Run as a service (systemd user unit)

```bash
mkdir -p ~/.config/systemd/user
cp systemd/higgswatch.service ~/.config/systemd/user/
# Edit WorkingDirectory / ExecStart paths in the unit if your clone is elsewhere.
systemctl --user daemon-reload
systemctl --user enable --now higgswatch

systemctl --user status higgswatch
journalctl --user -u higgswatch -f
```

### 4. Optional: access from your phone via Tailscale

HiggsWatch has no built-in user accounts; it is designed for a trusted,
private network. To reach it from your other devices:

```bash
sudo tailscale serve --bg --https=6021 http://127.0.0.1:6021
# or, once operator permissions are set up:
./scripts/tailscale-expose.sh enable
```

## Configuration

Copy [`.env.example`](.env.example) as a starting point, or set variables in
the systemd unit. The server also reads flags `--cover-source-priority` and
`--force-overwrite-manual` (see [`docs/WORKING.md`](docs/WORKING.md)).

| Variable | Default | Purpose |
| --- | --- | --- |
| `HIGGSWATCH_HOST` | `127.0.0.1` | Listen address |
| `HIGGSWATCH_PORT` | `6021` | Listen port (fails loudly if already in use) |
| `HIGGSWATCH_DB` | `~/.local/share/higgswatch/higgswatch.db` | SQLite database path |
| `HIGGSWATCH_LOG` | `info` | `debug` \| `info` \| `warn` \| `error` |
| `HIGGSWATCH_TMDB_TOKEN` | *(unset)* | Optional TMDB API token for movie metadata/artwork |
| `HIGGSWATCH_FANART_KEY` | *(unset)* | Optional Fanart.tv API key for movie artwork |

**Security note:** HiggsWatch is a single-user app with no login of its own.
Keep it on localhost or behind Tailscale/a trusted proxy, and protect the
database file — service credentials you enter in Settings (e.g. a Jellyfin
API key) are stored in it.

## Using the app

- **Home** — Continue Watching/Reading rails and shortcuts into each
  category. Use the frosted **Customize** button to toggle/reorder rails,
  pick the hero source, set how many items each rail shows, and auto-hide
  sparse rails. Layout is saved per-install in the database.
- **Anime / Manga / Movies** — browse in list or Kanban view, filter by
  section/subcategory/label (plus **Local only** / **Offline** filters on
  Manga), reorder cards, and use quick `+1` steppers. Open any title for its
  detail page: synopsis, personal notes, status and star rating, episode grid
  (anime), reading progress + Suwayomi chapter list & Save Offline popover
  (manga), or film specs (movies).
- **Add titles** — **Add Entry** uses the **Auto-fill** button to search
  AniList/MangaDex/TMDB and fill in metadata. A local YouTube preview pill
  tells you instantly if a playlist is already catalogued. For big imports,
  use **Bulk Add by Names** in Settings → Library: upload a `.txt` (one name
  per line, typos OK) or paste a list.
- **Music** (when enabled in Settings) — Playlists, Albums, Artists, Tracks,
  and an Offline tab (browser IndexedDB MP3/ZIP library), with a persistent
  mini-player and full-screen player.
- **Search** — press `⌘K` / `Ctrl+K` for spotlight search across the library.

### Settings at a glance

**Account & Settings** is organised into 5 grouped sections:

| Tab | What it does |
| --- | --- |
| General | Library counts, Dark/Light/System theme, home quick filter, and browsing defaults |
| Library | Create, rename, reorder, and delete sections/subcategories; bulk-add titles by name |
| Metadata | Scheduled background refresh of artwork/metadata, field toggles, and review queue for ambiguous matches |
| Playback | YouTube discovery/catalog sync and candidates; Jellyfin connection, sync, and unmatched-item import; Music sources; Suwayomi Local Library connection, auto-link/approval queue, and laptop disk cache |
| Data | Export a full JSON backup or name-only `.txt` lists (Anime/Manga/Movies/Music); import a JSON backup; automated rotating SQLite snapshots (off/daily/weekly, keep last N); Danger Zone reset |

## Data, backups, and integrity

```bash
# Database and automatic backups
~/.local/share/higgswatch/higgswatch.db
~/.local/share/higgswatch/backups/

# Manual backup (the DB uses a single-file journal mode, so a copy is safe)
cp ~/.local/share/higgswatch/higgswatch.db ~/higgswatch-backup-$(date +%F).db

# Trigger a rotating backup and verify integrity
curl -fsS -X POST http://127.0.0.1:6021/api/v1/backups/run
sqlite3 "file:$HOME/.local/share/higgswatch/higgswatch.db?mode=ro" "PRAGMA integrity_check;"
```

Full JSON export/import (including YouTube, Jellyfin, and Suwayomi playback
links) is also available in Settings → Data and via `GET /api/v1/export` /
`POST /api/v1/import`.

## Development

```bash
# Production-style build (frontend + static binary)
./scripts/build.sh

# Backend only, with live checks
cd backend && go vet ./... && go test -race ./...

# Frontend only
cd frontend && npm install --legacy-peer-deps && npm run dev   # http://127.0.0.1:3000, proxies API to :6021
cd frontend && npx tsc --noEmit && npm run build && npm run test:playback

# Run the backend for development
cd backend && go run ./cmd/higgswatch   # http://127.0.0.1:6021
```

## Project layout

```text
HiggsWatch/
├── backend/                 # Go server (API, SQLite, lookups, playback, scanners)
│   ├── cmd/higgswatch/      # Entry point and CLI flags
│   ├── internal/            # api, db, service, lookup, youtube, jellyfin, suwayomi, music, …
│   └── migrations/          # Numbered SQLite migrations (001–010)
├── frontend/                # React + TypeScript + Vite PWA
│   └── src/components/      # Home, Category, Detail, MangaReader, Music, Settings, MediaTheater, …
├── docs/
│   ├── WORKING.md           # Detailed architecture & behaviour reference
│   └── TESTS.md             # Manual + automated QA test suite
├── scripts/                 # build.sh, tailscale-expose.sh
└── systemd/higgswatch.service
```

## Troubleshooting

- **Port already in use** — HiggsWatch exits immediately rather than hopping
  ports. Stop the other process or set `HIGGSWATCH_PORT`.
- **Service logs** — `journalctl --user -u higgswatch -f`.
- **Health check** — `curl http://127.0.0.1:6021/healthz`.
- **Remote PC services offline** — check `curl http://127.0.0.1:6021/api/v1/upstream/status`
  for cached Jellyfin/Suwayomi reachability; local music and cached manga
  continue to work while your PC is asleep or unreachable.
- **Something looks wrong with the data** — check
  `PRAGMA integrity_check`, restore from `~/.local/share/higgswatch/backups/`
  or a JSON export, and see [`docs/WORKING.md`](docs/WORKING.md) §19–20.

## Contributing

Issues and pull requests are welcome. Please run the backend tests
(`go vet ./... && go test -race ./...`) and frontend checks
(`npx tsc --noEmit && npm run build && npm run test:playback`) before
submitting, and keep changes focused.
