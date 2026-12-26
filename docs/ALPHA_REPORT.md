# HiggsWatch — `alpha` Release Changes & Production Cutover Report

## 1. Executive Summary
* **Merged Branch:** `alpha` → `main` (`e63c69c`, pushed to `origin/main`)
* **Scope:** **23 atomic commits**, `46 files changed`, `+4,966 / -762` lines across Phases 1–7, post-QA UI polish, and pre-merge fixes.
* **Production Cutover:** Built `./bin/higgswatch` via `./scripts/build.sh`, applied Migration `007`, ran verified duplicate/sparse-link cleanup + AniList ID linking + non-destructive Stage 1 backfill on `~/.local/share/higgswatch/higgswatch.db`, verified live health & memory on `port 6021`, and saved a pre-merge safety backup at `~/.local/share/higgswatch/higgswatch.pre-alpha-merge.bak.db`.

### Core Deliverables
1. **Consolidated Schema `007` & Stage 1 Metadata:** Added `media.{synopsis,release_year,notes}`, `parts.youtube_source_locked`, `youtube_catalog.{ep1_status,verified_at}`, and `preferences.home_layout_json`. Persisted plain-text `synopsis` and `release_year` directly from existing AniList, MangaDex, and TMDB payloads with zero extra API calls.
2. **Auto-YT Finder Engine Overhaul:** Treated Muse Asia as burned-in English-sub by default (stopping premature Ani-One fallback), added `?debug=1` per-tier decision trace, added Episode 2 playability/ULTRA paywall spot-check probe, enforced a minimum coverage floor (`max(3, 25% of total_eps)`) + 1-episode sampler drop, parsed Roman numeral / `Cour` / `Part` / trailing `X` sequel hints, blocked minor cross-season spillover, cached negative verification outcomes for 21 days, and added incremental weekly catalog sync alongside a manual `Full Re-Index` mode.
3. **Unified YouTube Link Import Pipeline:** Shared `Preview → Verify → Map → Upsert` flow across Add Entry (`0 ms` local catalog preview pill + auto-link on save), Manual Paste (dry-run season mapping preview, Auto-distribute vs. Pin-to-season toggle, advisory warnings, and `youtube_source_locked` protection), and JSON Backup/Import (paced `1.5s` background hydration + smart airing-only resync and license-alive checks).
4. **Apple TV / visionOS Frosted Glass Design System:** Two-tier pill buttons, circular frosted icon controls, `backdrop-blur-xl` floating panels/drawers, pure-monochrome status badges, portalized 1–10 star rating popover, below-card frosted hover action bar (never overlapping poster artwork), icon-only `LayoutGrid` Home Customize button, category-scoped Manga steppers (`+1/+5/+10/+25` + `Catch Up`, zero `+12`), and channel-scoped `@MuseAsia` / `@AniOneAsia` manual fallback links.
5. **Rich Detail Pages & Source-Agnostic `MediaTheater` Seam:** Seamless 2-column atmospheric hero with 2:3 cover poster on all categories, right-side Frosted Info Card, collapsible inline Personal Notes, sticky frosted mini-bar on scroll, Anime Interactive Episode Grid with cleaned tile titles, Movies Cinematic Showcase (single deduplicated synopsis + expanded vertical layout), Manga Reading Dashboard Split, and a source-agnostic `MediaTheater` shell ready for `beta`'s Jellyfin HLS adapter.
6. **Customizable Homepage:** Frosted `Customize` drawer synced via SQLite `home_layout_json` with 11 toggleable/reorderable rails, Hero Spotlight source picker (including Compact/Hide Hero), auto-hide sparse rails (`< 2` items), and per-rail item cap (`6 / 10 / 15`).

---

## 2. Complete Commit History (`alpha` → `main`)

| Phase | Commit | Summary |
| :--- | :--- | :--- |
| **Phase 1** | `92f2e4e` | `feat(db): add consolidated migration 007 for alpha metadata, YT locks/cache, and home layout` |
| **Phase 1** | `a0a7440` | `feat(lookup,scanner): persist synopsis and release_year in Stage 1 lookups` |
| **Phase 2** | `d1f7311` | `fix(youtube): treat Muse Asia as burned-in EN sub by default and add ?debug=1 trace` |
| **Phase 2** | `d95b1eb` | `feat(youtube): add Episode 2 paywall probe and minimum episode coverage floor` |
| **Phase 2** | `5920309` | `feat(youtube): parse Roman numeral/sequel season hints and block minor spillover` |
| **Phase 2** | `ecff676` | `feat(youtube): cache verification status and add incremental vs full catalog sync` |
| **Phase 3** | `4b1417c` | `feat(youtube,frontend): add local catalog preview and auto-link on entry creation` |
| **Phase 3** | `99e2d51` | `feat(youtube,frontend): add manual paste dry-run preview, season-pin toggle, and source lock` |
| **Phase 3** | `8659de5` | `feat(youtube,backup): enforce atomic episode replace, backup hydration, and smart resync` |
| **Phase 4** | `ae2fcbc` | `feat(frontend): introduce frosted glass design system and two-tier pill buttons` |
| **Phase 4** | `66271a4` | `fix(frontend): add distinct status indicators, category-scoped Manga steppers, and channel-scoped YT links` |
| **Phase 4** | `74fe19c` | `feat(frontend): add frosted interactive rating popover and hover-reveal card actions` |
| **Phase 5** | `5dd84f0` | `feat(frontend): redesign Detail Page 2-column atmospheric hero, info card, notes, and sticky bar` |
| **Phase 5** | `d5453f6` | `feat(frontend): add Anime interactive Episode Grid` |
| **Phase 5** | `c98d7ca` | `feat(frontend): add Movies Cinematic Showcase and Manga Reading Dashboard` |
| **Phase 5** | `ca86f70` | `refactor(frontend): extract source-agnostic MediaTheater shell for future beta playback adapters` |
| **Phase 6** | `adde7ac` | `feat(backend,frontend): wire home_layout_json persistence and rail selector logic` |
| **Phase 6** | `4968959` | `feat(frontend): add modular reorderable Home rails and Hero source picker` |
| **Phase 6** | `5a53aed` | `feat(frontend): add frosted Home Customize drawer` |
| **Polish** | `6af72cd` | `fix(frontend): polish Customize icon, below-card frosted hover, Movie Detail spacing, and Settings retry state` |
| **Pre-Merge** | `077628a` | `fix(frontend): preserve current sectionId when opening EntryModal in edit mode` |
| **Pre-Merge** | `5703180` | `fix(frontend): remove duplicate Movie synopsis and clean AnimeEpisodeGrid tile titles` |
| **Pre-Merge** | `ce210fd` | `fix(frontend): remove completion progress lines from all media cards` |
| **Merge** | `e63c69c` | `Merge alpha: frosted glass UI, rich Detail pages, customizable Home, and YouTube automation overhaul` |

---

## 3. Post-QA Polish & Pre-Merge Fixes
1. **`EntryModal` Edit Mode `sectionId` Fix (`077628a`):** Fixed a stale-closure `useEffect` race in `frontend/src/components/EntryModal.tsx` where opening Edit on a `Watching` entry (e.g., *Koupen-chan*) briefly reset `sectionId` to `To Watch`. Verified that opening Edit displays `Watching` and saving preserves `sectionId`.
2. **Movie Synopsis Deduplication & Clean Episode Tiles (`5703180`):** Removed the duplicate synopsis from the Movie hero so it renders once in `Overview`; added `cleanEpisodeTileTitle` in `AnimeEpisodeGrid.tsx` to strip redundant series prefixes and `[English Sub]` / `【...】` tags.
3. **Removed Card Completion Progress Lines (`ce210fd`):** Removed horizontal completion progress bars from all media cards across Home, Anime, Manga, and Movies (keeping Detail Page progress bars intact) and removed the obsolete `Card progress bars` toggle from `HomeCustomizeDrawer.tsx` while keeping `home_layout_json` backward-compatible.
4. **UI Polish & Settings `"Failed to fetch"` Diagnosis (`6af72cd`):**
   * Changed Home Customize button to an icon-only circular glass `LayoutGrid` button.
   * Moved hover `Open`/`Watch` + `+1` actions below the poster frame in a translucent frosted bar.
   * Removed top-left status badges from Anime and Movie poster cards.
   * Expanded Movie Detail vertical rhythm to fill >50% of the viewport without introducing new content.
   * Confirmed the two `"Failed to fetch"` rows seen in Settings → Data & Backup were an **artifact** of the temporary `port 6022` dev server stopping after QA (both `GET /api/v1/scanner/status` and `GET /api/v1/backups` return `HTTP 200`), and added labeled fallback cards with a frosted **Retry** button.

---

## 4. Verification & Live Production Cutover Results

### Automated Tests & Playwright QA
* **Backend:** `go vet ./...` & `go test -race ./...` — **PASS** (all packages).
* **Frontend:** `npx tsc --noEmit`, `npm run build`, and `npm run test:playback` (24/24 checks) — **PASS**.
* **Playwright Live Audit (`1440×900` Desktop & `390×844` iPhone 13):** `0` console errors, `0` page errors, `0` horizontal overflow, `0` native `<select>` elements, `100%` of mobile inputs `>= 16px`, `0` card progress lines, and all Detail/Home/Customize/Edit-mode regressions verified.

### Production Database & Service Verification (`port 6021`)
* **Pre-Merge Backup:** `~/.local/share/higgswatch/higgswatch.pre-alpha-merge.bak.db` (`688 KB`)
* **Schema & Integrity:** `PRAGMA user_version = 7`, `PRAGMA integrity_check = ok`
* **Entries & Progress:**
  * Before duplicate merge: `231` entries, `progress_sum = 5596.0`
  * After merging 2 duplicate anime (*Ascendance of a Bookworm*, *Farming Life in Another World*): **`229`** entries (`95` Anime, `133` Manga, `1` Movie), **`progress_sum = 5596.0`** (zero progress loss)
* **YouTube & Metadata Cleanup:**
  * *Assassination Classroom* S2 spillover unlinked & blocked by spillover guard.
  * *Kuma Kuma Kuma Bear* S1 1-ep sampler unlinked & dropped (`muse: skipped (1ep_sampler)`).
  * *Classroom of the Elite* skipped both 1-ep samplers and auto-linked 2 full Muse Asia seasons (`16` eps).
  * **Linked YouTube Anime:** `23` | **`anilist_id IS NULL` Anime:** `0` | **Artwork Allow-List Violations:** `0`
  * **Stage 1 Backfill:** Non-destructive `synopsis` & `release_year` backfill verified (`38` populated in initial pass; remaining entries backfill automatically on next routine scan with zero overwrites to titles, covers, banners, or `current_ep`).
* **Systemd Cgroup Memory (under active backfill load):**
  * `MemoryCurrent`: `25.9 MB` (below `MemoryHigh=32M`)
  * `MemoryPeak`: `29.8 MB` (below `MemoryHigh=32M` / `MemoryMax=45M`)
* **Cleanup:** Removed temporary dev DB (`higgswatch.alpha-dev.db`), dev binary (`bin/higgswatch-alpha-dev`), `/tmp/higgswatch-alpha-dev.log`, and temporary QA scratch files. Stopped `higgswatch` systemd service per user instruction (`systemctl --user start higgswatch` to resume).
