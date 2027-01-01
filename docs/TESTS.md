# HiggsWatch — Detailed Test Suite (Desktop · iPhone 13 · iPad Gen 2)

> **Purpose:** Executable manual + automated test suite for HiggsWatch covering
> every user-visible feature on three target platforms: **desktop**, **iPhone 13**,
> and **iPad Gen 2** (see §2.2 for the exact device/VP definitions and the
> Gen-2 ambiguity note). Companion docs: [`README.md`](../README.md) (install/use),
> [`WORKING.md`](WORKING.md) (architecture, API, §24 existing testing).
> **App under test:** single static Go binary + embedded React PWA, SQLite DB,
> `http://127.0.0.1:6021` locally / Tailscale HTTPS on mobile devices.
> **This document is the test plan + cases. It adds no code.**

---

## Table of contents

1. [Scope](#1-scope) · 2. [Devices, viewports & environments](#2-devices-viewports--environments) · 3. [How to use this suite](#3-how-to-use-this-suite) · 4. [Entry / exit criteria](#4-entry--exit-criteria) · 5. [Environment setup](#5-environment-setup) · 6. [Seed / test data](#6-seed--test-data) · 7. [Coverage & traceability](#7-coverage--traceability) · 8. [Core functional suite](#8-core-functional-suite) · 9. [Playback: YouTube](#9-playback-youtube) · 10. [Playback: Jellyfin video](#10-playback-jellyfin-video) · 11. [Music](#11-music) · 12. [Settings, scanner, playback sources](#12-settings-scanner-playback-sources) · 13. [Data, backup, bulk add](#13-data-backup-bulk-add) · 14. [Errors, offline & data-safety invariants](#14-errors-offline--data-safety-invariants) · 15. [Desktop-specific suite](#15-desktop-specific-suite) · 16. [iPhone 13-specific suite](#16-iphone-13-specific-suite) · 17. [iPad Gen 2-specific suite](#17-ipad-gen-2-specific-suite) · 18. [Cross-device consistency](#18-cross-device-consistency) · 19. [Responsive visual matrix](#19-responsive-visual-matrix) · 20. [Accessibility](#20-accessibility) · 21. [Performance & resources](#21-performance--resources) · 22. [Security & privacy](#22-security--privacy) · 23. [Browser compatibility & PWA](#23-browser-compatibility--pwa) · 24. [Existing automated tests & API checks](#24-existing-automated-tests--api-checks) · 25. [Exploratory charters](#25-exploratory-charters) · 26. [Smoke & release packs](#26-smoke--release-packs) · Appendices A–F

---

## 1. Scope

### 1.1 In scope (test all unless a case says otherwise)
- Bootstrap/load, error screen, health endpoint, PWA shell.
- Shell: sidebar (expanded/rail/mobile drawer), top bar, navigation, counts.
- Home: hero spotlight, rails, quick filter, Customize drawer, quick +1.
- Library: Anime/Manga/Movies in **list** and **Kanban**, filters (section, subcategory, label, rating), sort, search-spotlight, drag/move/reorder.
- Detail: anime episode grid + binge steppers, manga chapter dashboard + Catch Up, movie watched toggle/showcase, notes, rating popover, status/section move, labels, related titles, parts CRUD, sticky mini-bar, genre/format/year/source info.
- Add/Edit entry modal: live lookup (AniList/MangaDex/TMDB/Fanart), fuzzy fallback, manual entry, artwork URLs + allow-list rejection, pinned IDs, auto-parts, YouTube catalog preview pill, manual YouTube paste preview.
- Playback & Reading: YouTube theater, Jellyfin HLS theater (quality selector, audio/subtitle menus, external player), source switcher, prev/next, completion prompt (≥90%/ENDED), music auto-pause on video; Suwayomi Local Library manga linking, chapter list, full-screen `MangaReader` (Strip + Paged RTL + auto-scroll), laptop disk cache (PC-offline), and device IndexedDB offline cache + Airplane Mode progress sync.
- Music (when enabled): Playlists/Albums/Artists/Tracks/Offline, Jellyfin + local-folder sources (deduplicated preferring local) + IndexedDB MP3/`Music.zip` library, persistent mini-player + full-screen player, Up Next queue, shuffle/volume/seek, Safari stall recovery, Media Session (lock screen).
- Settings (5 grouped tabs: General, Library, Metadata, Playback, Data): appearance (Dark/Light/System), home/browsing prefs, sections & subcategories CRUD/reorder, scanner + review queue, automated backups, playback sources (YouTube catalog/candidates, Jellyfin config/test/sync/Add&Link, Suwayomi Local Library + disk cache, music sources), Data & Backup (export/import/reset), Danger Zone.
- Data safety: export/import round-trip, undo-delete, optimistic-update rollback on server failure, non-mutation invariants (§14.2).
- Responsive/accessibility/performance/security/PWA behaviour per device (§15–23).

### 1.2 Out of scope
- Third-party provider correctness (AniList/TMDB/YouTube/Jellyfin server internals) beyond HiggsWatch's handling of their responses incl. empty/error/rate-limited responses.
- Native iOS/iPadOS apps (HiggsWatch is a web PWA; there is no App Store binary).
- Multi-user/auth (app is single-user, no login by design — tested as a *known constraint*, §22).
- Actual media-file legality/quality of external streams; verify playback mechanics only.
- Literal 2011 iPad 2 hardware performance of modern Safari features (classified legacy-only, §2.2).

---

## 2. Devices, viewports & environments

Record the **actual** device/OS/browser/build for every run in Appendix B. “Desktop” is a *family* — run the full suite on DSK-A, smoke + responsive cases on DSK-B/C (§26).

### 2.1 Desktop profiles

| ID | Profile | Viewport (CSS px) | Browser / input | Notes |
|---|---|---|---|---|
| DSK-A **(primary)** | Windows or macOS, 1920×1080 display, 100% OS scaling | ~1920×950 (browser chrome deducted) | Chrome current + Edge current; mouse + keyboard | Release-gate profile |
| DSK-B | macOS laptop 1440×900 (repo’s existing manual-QA baseline) | 1440×900 | Safari current + Chrome; trackpad + keyboard | ⌘K path, Safari-specific checks |
| DSK-C | Small laptop 1366×768, 125% scaling | ~1366×768 @125% (effective ~1093×614) | Firefox current; mouse/keyboard | Stress: sidebar `lg` (1024px) boundary, zoom usability |
| DSK-D (P2/optional) | Ultrawide/high-DPI 2560×1440, 150% zoom cases | 2560×1440; also 200% browser zoom on DSK-A | Chrome | Layout must not stretch absurdly; menus portalised |

Desktop always: localhost `http://127.0.0.1:6021` (or dev `:3000` proxy for FE-only runs, §5.4). Test window **resized live** across breakpoints (cases DESK-02/03) — do not only test at load size.

### 2.2 iPhone 13 & iPad Gen 2 profiles

| ID | Device | Physical px | CSS viewport | DPR | OS / browser | Defining traits to test |
|---|---|---|---|---|---|---|
| **IP13** | iPhone 13 (A15, 4 GB) | 1170×2532 | **390×844 portrait; 844×390 landscape** | 3.0 | iOS 17/18 Safari (record exact); also Add-to-Home-Screen PWA | Notch + safe areas, no Home button (gesture nav), Safari bottom chrome show/hide, ≥16px inputs (no auto-zoom), 44px targets, Face ID device lock, cellular↔Wi-Fi, Low Power Mode, incoming-call audio interruption |
| **IPAD-G2M (primary iPad execution profile)** | iPad Gen-2-class current iPad — 10.2″ iPad (9th gen, A13, Touch ID/Home button) | 1620×2160 | **810×1080 portrait; 1080×810 landscape** | 2.0 | iPadOS 17/18 Safari; PWA installed | Portrait 810px < `lg` 1024px ⇒ hamburger drawer; landscape 1080px ≥1024px ⇒ fixed sidebar. Split View/Slide Over, rotation mid-task, external keyboard/trackpad if available |
| IPAD-G2L (literal legacy) | iPad (2nd generation, 2011, A5, 512 MB, max iOS 9.3.5) | 1024×768 | 768×1024 portrait; 1024×768 landscape | 1.0 | Legacy Safari only | **Legacy smoke only (see note below).** Same CSS widths as IPAD-AIR2, so layout cases transfer; modern JS/CSS/PWA/video cannot be a release gate on this hardware |
| IPAD-AIR2 (alt reading) | iPad Air 2 (“Air gen 2”, 2014) | 1536×2048 | 768×1024 portrait; 1024×768 landscape | 2.0 | iPadOS up to 15.x Safari | If your “iPad gen 2” is this model, use its exact rows in §17 — portrait drawer, landscape sidebar-at-boundary, retina sharpness |

> **Gen-2 ambiguity — read before executing §17:** “iPad Gen 2” is used for both the 2011 iPad (2nd generation) and colloquially for later 10.2″ models. This suite therefore (a) defines the *executable* primary profile IPAD-G2M above, (b) keeps IPAD-G2L as a legacy/accessibility smoke target whose failures on unsupported modern-web features are recorded as *known limitations*, not release blockers, and (c) notes IPAD-AIR2 where its 768×1024 CSS viewport changes an expectation. **In your results sheet, write the exact model you ran.** If you only have the literal 2011 device, run §17 cases marked `G2L-applicable` and mark video/PWA/modern-Safari cases N/A-legacy with a screenshot.

Breakpoint facts the suite relies on (verify, don’t assume — Sidebar/TopBar source): fixed sidebar visible `≥1024px` (`lg:`), hamburger + drawer `<1024px`; sidebar expanded 236px / rail 68px; mobile drawer 252px max 82vw; TopBar search label text hidden `<768px` (icon+⌘K only). iPhone 13 is `<1024px` in **both** orientations; iPad portrait is `<1024px`, landscape `≥1024px`. Split View on iPad can put even landscape under 1024px — test it (§17).

### 2.3 Software / network matrix (per run, record all)
- Server: release binary (`./scripts/build.sh` → `./bin/higgswatch`), port 6021, fresh seeded DB for functional runs (§5–6); separate *populated* DB for playback/music/backup runs.
- Access paths: desktop localhost; iPhone/iPad via Tailscale Serve HTTPS (`https://<node>.<tailnet>.ts.net:6021`, §5.3) on household Wi-Fi **and** once over cellular (iPhone) / with Wi-Fi off where applicable.
- Browsers: desktop Chrome + Firefox (+ Safari macOS on DSK-B, Edge spot-check); iOS/iPadOS Safari only (+ installed PWA). No in-app webviews exist to test.
- Optional services: Jellyfin server (video+music), YouTube official channels (Muse Asia/Ani-One Asia catalog), local music folder, TMDB/Fanart keys — each enable/disable combination in §9–12. Core library cases must also pass with **all optional services off and no internet** (§14.1 NET cases).
- OS settings passes: Dark, Light, System-auto (flip OS while app open); iOS Larger Text / Bold Text max; Reduce Transparency + Reduce Motion on iPhone/iPad; desktop browser zoom 100/125/150/200%.

---

## 3. How to use this suite

### 3.1 Case ID & column conventions
- IDs: `BOOT NAV HOME CAT KAN DET ANI MAN MOV SRC ADD SPC/RAT SEC DEL` (core, §8) · `YT JF MUS` (§9–11) · `SET SCAN PSC DAT BULK` (§12–13) · `ERR INV` (§14) · `DESK IP13 IPAD XDEV A11Y PERF PRV PWA` (§15–23).
- **Pri:** P0 = release-blocking (data loss, crash, core flow broken) · P1 = major (feature unusable on a target device) · P2 = minor/cosmetic · P3 = trivial/optional polish.
- **Dev:** `ALL` = desktop + iPhone 13 + iPad · `DSK` / `IP13` / `IPAD` = only that platform (§15–17 own most platform-only cases; core cases say ALL but §15–17 add the per-device deltas — **a core case is not “done” until its device deltas in §15–17 pass too**).
- Tables: **Steps** are numbered actions; **Expected** is the pass condition. “→” means “then verify”. Screenshot every P0/P1 failure + every §19 visual checkpoint.

### 3.2 Result recording
Per case per device: `Pass / Fail / Blocked / N/A (+ reason)` in Appendix A sheet (copy it per run). Never mark Pass from emulation alone for IP13/IPAD release gates — emulation (§24.3/Appendix D) is for pre-checks; plug in the real iPhone 13 / iPad for sign-off (notch, Safari chrome, keyboard, video, PWA install differ from emulation).

### 3.3 Defect template (file one per failure)
`[Device profile + exact model/OS/browser + viewport/orientation] [Case ID] Short title` · Build/commit + DB fixture used · Steps · Expected vs Actual · Screenshot/screen-recording · Server log excerpt (`journalctl --user -u higgswatch -f` or console) · Counts before/after (entries per category) · Severity (P0–P3) · Repro rate (always/1st-time/intermittent).

---

## 4. Entry / exit criteria

**Entry (start a run):** binary built clean (§24.1 commands green); `/healthz` = `{"status":"ok"}`; fresh-DB or seeded-DB fixture loaded (§6) and counts recorded; desktop + iPhone 13 (+ iPad) on same server reachable; Jellyfin/YouTube/music fixtures ready if those sections are in the run; screenshots baseline (§19) available.

**Exit / release gate:** all P0 Pass on DSK-A + IP13 + IPAD-G2M; ≥95% P1 Pass with no P1 *data-loss or playback-blocking* failures open; §14 invariants all Pass; §26 Smoke pack Pass on every device; §24.1 automated suites green. Legacy IPAD-G2L failures only acceptable if limited to documented unsupported-modern-web limitations (§2.2) with screenshots attached.

---

## 5. Environment setup

### 5.1 Build & run (production-style, all devices)
```bash
./scripts/build.sh                 # frontend build -> embed -> ./bin/higgswatch
./bin/higgswatch                   # http://127.0.0.1:6021 ; DB ~/.local/share/higgswatch/higgswatch.db
curl -fsS http://127.0.0.1:6021/healthz        # expect {"status":"ok"}
sqlite3 "file:$HOME/.local/share/higgswatch/higgswatch.db?mode=ro" "PRAGMA integrity_check; PRAGMA user_version;"
```
Record binary size behaviour, startup time, and that a **port conflict fails loudly** (start a second instance → exits with error, does not hop ports) — case BOOT-09.

### 5.2 Fresh DB (functional runs)
Stop server → move existing DB aside (`higgswatch.db.pre-test-<date>.bak`) → start binary (creates DB, seeds default sections §6.1, **zero media entries**) → verify empty states (HOME-13, CAT-16). Restore the real DB after the run. **Never run Danger-Zone/reset cases (DAT-14) against the real DB.**

### 5.3 Mobile access (iPhone/iPad)
```bash
sudo tailscale serve --bg --https=6021 http://127.0.0.1:6021   # or ./scripts/tailscale-expose.sh enable
```
Join iPhone/iPad to the same tailnet; open the `https://…ts.net:6021` URL in Safari. Record: LAN vs Tailscale path, Wi-Fi vs cellular, certificate/trust prompt behaviour (must be clean — HTTPS is required for PWA install + Media Session/Video on iOS). Confirm the app has **no login screen** on any device (by design — PRV-01).

### 5.4 Frontend-only dev loop (desktop, optional)
`cd frontend && npm run dev` (:3000, proxies API to :6021) is for *development iteration only*; release sign-off always uses the built binary, because embedding/caching/PWA behaviour differs (BOOT-07, PWA-06).

### 5.5 Optional-service fixtures
- **Jellyfin:** server reachable from the HiggsWatch host; ≥1 series with 2 seasons + Specials, ≥1 movie, music library with ≥1 playlist/album/artist set; note internal URL + Tailscale/browser URL + API key location (Settings → Playback Sources). Test wrong-key and server-down states (§10).
- **YouTube:** catalog indexed/​syncable (Settings → Playback Sources → Refresh Catalog); ≥1 anime known to be on Muse Asia (§9 fixtures FX-11/12). Network-off state must degrade gracefully.
- **Local music:** folder with sub-folders (= playlists), files `.mp3 .m4a .opus .flac .ogg .wav`, one unsupported file (e.g. `.txt`/`.aiff` if present) to confirm it is ignored; one >10 min track for seek/range tests.
- **Metadata providers:** internet on for ADD/lookup cases; internet off for ERR cases. TMDB/Fanart keys unset for core movie cases, set for MOV-09 spot-check if keys available.

---

## 6. Seed / test data

### 6.1 What a fresh DB seeds (verify in BOOT-03)
Default sections — Anime: To Watch, Watching, On Hold, Rewatch, Completed, Dropped, Bitter & Completed · Manga: To Read/Read, Reading, Marinate, Hiatus/Axed, ReRead, Completed, Dropped · Movies: To Watch, Completed, ReWatch, Dropped — plus default preferences. **No media entries ever seeded.**

### 6.2 Fixture library (create via Add Entry / Bulk Add / JSON import; reuse across devices)

| FX | Entry (create exactly this shape) | Used by |
|---|---|---|
| FX-01 | Anime “Test Anime Alpha”, Watching, S1 7/12, cover+banner from AniList lookup, rating Good, labels [Test, Long Title To Test Truncation On Small Screens] | HOME, CAT, DET, IP13/IPAD layout |
| FX-02 | Anime “Test Anime Alpha Season 2”, Watching, S2 0/12, related ⇄ FX-01 | DET related, ANI-08 |
| FX-03 | Anime completed S1 24/24 (exact total), rating Goated | ANI-02 target-bound (never E25), HOME Top Rated |
| FX-04 | Anime airing, total unknown/null, 3/unknown, with next-airing if provider gives it | ANI-06, DET-11 |
| FX-05 | Anime on-hold 0/12 + anime dropped 2/12, chips/badges visible | CAT filters, StatusBadge |
| FX-06 | Anime in Rewatch column (completed once) 5/24 | SEC-07, HOME rewatch rail |
| FX-07 | Manga ongoing Ch. 116/145+ (latest_chapter 145), current 116.5 (decimal) | MAN-01…04 |
| FX-08 | Manga completed 54/54, rating Cinema; manga marinate 0/40 | MAN-05, HOME marinate |
| FX-09 | Movie unwatched, To Watch, no parts; FX-10 movie watched  ✓ Completed, film specs (year) | MOV-01…05 |
| FX-11 | Anime with YouTube playlist linked (Muse Asia), ≥2 seasons mapped fully | YT-01…08, JF switcher |
| FX-12 | Anime with **no** playback link; FX-13 anime with single-video link only | YT-09…, JF-08 |
| FX-14 | Entry with manual custom title + manual artwork (typed/pasted, source=manual), custom notes, labels | INV-01, ADD-12 |
| FX-15 | Entry with **no artwork at all**; FX-16 entry with broken/404 cover URL | ART fallbacks ART-01/02 in §8.4 |
| FX-17 | Empty section (create “Empty Test Section”, 0 entries) + section with exactly 1 entry (sparse rail) | CAT-14, HOME-09 auto-hide |
| FX-18 | Long-tail stress entry: 30-character-plus title, emoji + CJK title (自動・テスト), title with `<script>` text (XSS probe, PRV-06) | TRUNC, PRV |
| FX-19 | Jellyfin-linked anime (2 seasons incl. Specials folder) + Jellyfin-linked movie; FX-20 Jellyfin movie present on server but **not** in ledger | JF-01… |
| FX-21 | Music: Jellyfin playlist/album + local-folder playlist, ≥5 tracks incl. long track | MUS-01… |

Bulk-add/text fixtures: Appendix C sample `.txt` (numbered/bulleted/duplicate/typo lines). JSON fixture: export from the seeded DB, then re-import into the fresh DB (DAT-03).

---

## 7. Coverage & traceability

| Feature area (WORKING.md ref) | Core cases | Device deltas | Automated (§24) |
|---|---|---|---|
| Startup/bootstrap/PWA shell (§4, §15) | BOOT | DESK/IP13/IPAD, PWA | `go test ./internal/db, ./internal/web` |
| Home rails/hero/customize (§15) | HOME | DESK-10, IP13-14, IPAD-10 | `homeLayout` pure fns (manual verify) |
| Category list/kanban/filters (§9, §16) | CAT, KAN | DESK-07/08, IP13-10/11, IPAD-08/09 | API/service tests |
| Detail anime/manga/movie (§16.3) | DET, ANI, MAN, MOV | IP13-12/13, IPAD-11 | `test:playback` (31 asserts) |
| Spotlight search (§15) | SRC | DESK-05, IP13-09, IPAD-07 | `search.test.ts` |
| Add/edit + lookup + artwork (§10) | ADD | IP13-15 (keyboard), DESK-12 | lookup/artwork Go tests |
| Sections/subcategories (§17) | SEC | IPAD-12 | service tests |
| YouTube discovery/catalog (§12) | YT | IP13-16, IPAD-13 | youtube Go tests |
| Jellyfin video/HLS (§13) | JF | IP13-17, IPAD-14 | jellyfin/proxy Go tests |
| Music (§14) | MUS | IP13-18/19, IPAD-15 | music Go tests |
| Settings/scanner/review (§11, §17) | SET, SCAN | DESK-13, IP13-20 | scanner Go tests |
| Backup/export/import/bulk (§18) | DAT, BULK | IP13-21 (file handling), DESK-14 | backup/service Go tests |
| Data-safety invariants (§18) | INV | — (run on desktop, verify on mobile) | service/scanner tests |
| A11y/perf/security (§20–21) | A11Y, PERF, PRV | IP13-20…22, IPAD-16/17 | — (manual) |

---

## 8. Core functional suite

Conventions: “open” = tap/click card. After **every** mutation, verify persistence by reloading the page (and, for ALL-device cases, once from a second device — XDEV-01). Counts in sidebar must match entry counts per category at all times (NAV-03).

### 8.1 Bootstrap, startup & load errors — BOOT

| ID | Pri/Dev | Case | Steps | Expected (pass) |
|---|---|---|---|---|
| BOOT-01 | P0 ALL | Cold load, fresh DB | 1) Clear site data / incognito 2) Open `:6021` (desktop) / Tailscale URL (mobile) | Loading spinner “Loading HiggsWatch…” then Home; no horizontal scroll; no console fatal errors |
| BOOT-02 | P0 ALL | Populated load | 1) Load seeded DB (§6.2) 2) Reload | All FX entries present; sidebar counts = FX totals per category |
| BOOT-03 | P0 DSK | Fresh-DB seeding | 1) Fresh DB (§5.2) 2) Open Anime/Manga/Movies 3) Check Settings counts | Default sections (§6.1) only; 0 entries everywhere; empty-state copy shown |
| BOOT-04 | P1 ALL | Server-down error screen | 1) Open app 2) Kill server 3) Hard-reload | “Unable to connect to HiggsWatch” + server message + **Retry** button; Retry after restarting server recovers without data loss |
| BOOT-05 | P1 ALL | Slow/failed bootstrap API | 1) Block/throttle `/api/v1/bootstrap` (devtools offline/slow-3G) 2) Load | Stay on loading or error screen; **no half-rendered empty library**, no crash loop |
| BOOT-06 | P1 DSK | `GET /healthz` + SPA fallback | 1) `curl /healthz` 2) `curl /api/v1/bogus` + `/bogus-page` 3) `curl /` | `{"status":"ok"}`; unknown API = 404 (not SPA HTML); unknown page serves SPA; assets `/assets/*` cached immutable, `sw.js`/`manifest.json` no-cache |
| BOOT-07 | P1 ALL | Theme flash / FOUC | 1) Set Light 2) Hard-reload ×3 (desktop+mobile) 3) Repeat Dark, then Auto with OS light/dark | First paint in correct theme (inline `higgswatch-theme` script); no white-flash in dark mode beyond one frame |
| BOOT-08 | P2 ALL | References in tab title/meta | 1) Load app 2) Check tab title + theme-color meta in Dark & Light | Title “HiggsWatch — Media Ledger”; theme-color switches #000 ↔ #F5F5F7 |
| BOOT-09 | P1 DSK | Port-in-use fails loudly | 1) Start instance 2) Start second on same port | Second exits immediately with clear error; first keeps serving; no port-hopping |
| BOOT-10 | P1 ALL | DB integrity after restarts | 1) Mutate library 2) Restart server ×3 3) `PRAGMA integrity_check; user_version` | `ok`; user_version = latest migration (8); counts/progress unchanged across restarts |
| BOOT-11 | P2 ALL | Browser back/forward & reload mid-flow | 1) Home→Anime→Detail 2) Browser Back ×2 / Forward 3) Reload on Detail | App is state-routed (no URL router): Back goes to previous *app view* per SPA behaviour or reloads to Home **without crashing or losing data**; deleted-entry detail route falls back to Home (no blank screen) |
| BOOT-12 | P2 IP13/IPAD | Safari private-tab / storage-blocked | 1) Open in Private tab 2) Navigate all views, change theme | App works or shows graceful error; theme/view-mode fall back to defaults without crash (localStorage throws are caught) |

### 8.2 Global shell, sidebar & top bar — NAV

| ID | Pri/Dev | Case | Steps | Expected (pass) |
|---|---|---|---|---|
| NAV-01 | P0 DSK | Desktop sidebar expanded | 1) Open at 1920px 2) Inspect sidebar | 236px fixed sidebar **never scrolls** with main; logo, Home/Anime/Manga/Movies (+Music iff enabled), counts, `+ Add Entry`, `Account & Settings`, collapse toggle all visible |
| NAV-02 | P0 DSK | Collapse/expand rail + persistence | 1) Collapse → 68px rail (icons only, tooltips) 2) Reload 3) Expand | Rail persists after reload (`sidebarCollapsed` pref); active state, counts, Add/Settings still reachable; expand restores labels |
| NAV-03 | P0 ALL | Counts always correct | 1) Add/delete entry on desktop 2) Check sidebar on all devices after reload | Counts update (±1 immediately on origin device, after reload on others); Home count = `isHome` entries |
| NAV-04 | P0 ALL | Navigation & active state | 1) Tap/click each nav item 2) Open Detail from each | Correct view + TopBar title (Home/Anime/Manga/Movies/Music/Account & Settings); `aria-current=page` on active item; main pane scroll resets to top on navigate |
| NAV-05 | P0 ALL | Music nav conditional | 1) Music disabled → check nav 2) Enable in Settings → reload | No Music item when disabled; appears when enabled; Music view unreachable/guarded when disabled |
| NAV-06 | P1 IP13/IPAD-portrait | Mobile drawer open/close | 1) Tap hamburger (TopBar) 2) Tap backdrop 3) Reopen, pick Anime | Drawer slides over blurred backdrop (252px/82vw); X + backdrop both close; choosing a destination closes drawer **and** navigates; main content not scrollable behind drawer |
| NAV-07 | P1 IP13/IPAD | Drawer vs fixed sidebar at 1024px | 1) iPad landscape (≥1024) 2) Rotate to portrait 3) iPad Split View 50/50 landscape | ≥1024: fixed sidebar, no hamburger; <1024: hamburger+drawer, no fixed sidebar; rotation mid-task keeps current view/scroll sensibly, no duplicated sidebars |
| NAV-08 | P1 ALL | TopBar behaviour | 1) Scroll any long page down >18px then to top 2) On Home with hero vs without | Sticky TopBar gains glass/border when scrolled (`data-scrolled=true`); over dark hero at top it is transparent w/ white title, becomes solid after scroll; title truncates, never overlaps buttons |
| NAV-09 | P1 ALL | TopBar contextual buttons | 1) Home 2) Anime category 3) Detail | Home: Customize (grid) btn; Category: filter toggle (`aria-pressed`) + section-manager btn; Detail: TopBar hidden (detail has own hero/back); buttons never duplicate elsewhere (Search only in TopBar) |
| NAV-10 | P1 ALL | Sidebar footer actions | 1) Click `+ Add Entry` from rail, expanded, and mobile drawer 2) Click logo | Add opens EntryModal with sensible default category (current category if on one, else Anime); drawer closes on mobile; logo → Home |
| NAV-11 | P2 DSK | Sidebar keyboard focus | 1) Tab from address bar through sidebar 2) Enter on each item | Visible focus ring (≥1.5px `--focus-ring`); logical order logo→nav→Add→Settings; collapsed rail items have aria-labels |
| NAV-12 | P2 ALL | Long page scroll isolation | 1) Scroll main pane to bottom on Home/Category/Detail | Only main pane scrolls; sidebar + TopBar stay fixed; horizontal page scrollbar never appears (see §19) |
| NAV-13 | P1 ALL | Detail return-to | 1) Open detail from Home, Back 2) Repeat from Category, from Related | Back returns to origin view (Home/Category) at/near prior scroll; Related→Back preserves chain (returnTo) |
| NAV-14 | P2 ALL | No dead navigation | 1) Click every sidebar/TopBar/card CTA systematically | Every control does something visible or is clearly disabled; no silent no-ops (except documented disabled states) |

### 8.3 Home — HOME

| ID | Pri/Dev | Case | Steps | Expected (pass) |
|---|---|---|---|---|
| HOME-01 | P0 ALL | Home renders rails+hero | 1) Open Home with §6.2 data | Hero (if any banner entries) + enabled rails in saved order; cards show cover, title, section/rating/progress as designed |
| HOME-02 | P0 ALL | Continue Watching/Reading correctness | 1) FX-01 (7/12), FX-07 (116.5/ch) 2) Open Home | In-progress entries appear in Continue rails with correct progress; completed/unstarted excluded |
| HOME-03 | P1 ALL | Ready to Watch (YouTube) rail | 1) FX-11 linked vs FX-12 unlinked 2) Open Home | Only YouTube-linked ready entries in that rail; unlinked absent |
| HOME-04 | P1 ALL | Marinate / Top Rated / Rewatch rails | 1) FX-08 marinate, FX-03 Goated, FX-06 rewatch 2) Enable those rails in Customize | Each appears only in its rail; Top Rated = 9–10★ tiers (Goated/Cinema per current tier mapping) |
| HOME-05 | P1 ALL | Hero sources | 1) Customize→Hero: Pinned, Continue, YouTube, Random, Compact/Hidden (cycle each) 2) Reload | Hero content follows source; Compact/Hidden shows no hero (TopBar non-overlay); Random changes on reload; no-hero entry library shows graceful empty hero, not broken banner |
| HOME-06 | P1 ALL | Hero carousel (if >1 slide) | 1) Pin ≥2 banner entries 2) Prev/Next arrows + dots/slides 3) Wait for auto-advance if any | Controls reachable on touch+mouse; slide change animates without layout jump; “Open” goes to correct detail |
| HOME-07 | P0 ALL | Quick +1 from Home | 1) Tap +1 on FX-01 card 2) Open detail + reload | Progress 7→8 everywhere (card, detail, counts unchanged); toast/notice confirms; rapid double-tap = +2, no overshoot past total |
| HOME-08 | P1 ALL | Customize: toggle/reorder/cap | 1) Open Customize (TopBar grid btn) 2) Disable a rail, reorder rails, set cap 6/10/15 3) Reload + check on second device | Changes apply immediately + persist server-side (`home_layout_json`); disabled rail gone; order respected; cap limits cards per rail |
| HOME-09 | P1 ALL | Auto-hide sparse rails | 1) FX-17 (1-entry rail) 2) Toggle “Auto-hide sparse rails (<2)” on/off | ON: <2-entry rails hidden; OFF: shown; stored preference wins after reload |
| HOME-10 | P1 ALL | Customize Reset to Default | 1) Mangle layout 2) Reset 3) Reload | Defaults restored (11-rail config per `homeLayout`: continue/ready/marinate/browse… enabled, others off) and persisted |
| HOME-11 | P2 ALL | Home quick filter / default slot | 1) Settings→Default Home Quick Filter = To Watch/Watching/Rewatch (cycle) 2) Reload Home | Home lands on that quick slot as designed; no crash for empty slot |
| HOME-12 | P1 ALL | Rail horizontal scroll | 1) Home with >cap entries in a rail 2) Scroll rail L/R (mouse wheel-shift, trackpad, finger swipe) 3) Desktop: shelf ←/→ buttons | Rail scrolls horizontally **only** (page doesn't); buttons (desktop) scroll by page; cards don't trigger navigation on swipe (tap still opens) |
| HOME-13 | P1 ALL | Empty library Home | 1) Fresh DB 2) Open Home | “Your Home shelves are quiet” (or equiv.) + Add Entry CTA; Customize still opens; no hero crash |
| HOME-14 | P2 ALL | Corrupt home layout resilience | 1) Via DB/API corrupt `home_layout_json` (dev only) 2) Reload | Falls back to DEFAULT_HOME_LAYOUT; app usable; Customize can overwrite with valid layout |

### 8.4 Category list & filters — CAT (run for Anime, then Manga, then Movies; note deltas)

| ID | Pri/Dev | Case | Steps | Expected (pass) |
|---|---|---|---|---|
| CAT-01 | P0 ALL | List view sections/shelves | 1) Open Anime (list mode default) | Entries grouped by section in section order; section headers + counts (`section-count-*`) correct; empty sections handled per design |
| CAT-02 | P0 ALL | Card content | 1) Inspect FX-01/03/16 cards | Cover (or fallback), title (truncation ellipsis, full title on detail), rating/status badge, progress where applicable; movie cards show watched state, no episode stepper |
| CAT-03 | P0 ALL | Quick +1 stepper (card/detail consistency) | 1) +1 on card (anime +1; manga is chapter +1) 2) Open detail | Same value in both; anime detail binge steppers are +1/+3/+12, manga +1/+5/+10/+25/Catch Up (MAN-02) — card +1 never exceeds total |
| CAT-04 | P1 ALL | Open detail from card | 1) Tap cover, tap title area, tap +1, tap stepper area separately | Cover/title open Detail; +1 increments **without** navigating; stepper widget doesn't navigate |
| CAT-05 | P1 ALL | Filter rail open/close + default | 1) Toggle filter button 2) Set pref default-open on/off, reload | Rail toggles with `aria-pressed`; default from `defaultCategoryFilterRailOpen`; on mobile rail is overlay/sheet not squeezing content to unusable width |
| CAT-06 | P1 ALL | Filter: subcategory | 1) Create subcategory (SEC-05), assign FX-01 2) Filter All → that subcat → other | Only matching entries; “All” restores; counts/headings reflect filter; empty filter result has clear empty state |
| CAT-07 | P1 ALL | Filter: rating (and labels) | 1) Filter rating=Goated, then a label (FX-01 [Test]) | Intersection logic correct when combined with subcategory; Clear/Reset filters restores all |
| CAT-08 | P1 ALL | Sort modes | 1) Sort: Manual / Updated / Title A–Z / Rating desc | Order matches mode; Manual restores saved `position` order after reload |
| CAT-09 | P1 ALL | Section shelf anchors | 1) Jump-to-section control (if shown) / scroll shelves | anchor scrolls to shelf; on touch, chip row scrolls horizontally without page h-scroll |
| CAT-10 | P0 ALL | Reorder cards (list) | 1) Desktop drag card within section 2) Reload | New order persists; section counts unchanged; failed API reorder shows error + rolls back (ERR-03) |
| CAT-11 | P1 ALL | Move entry to section (list) | 1) Drag to another section shelf / use move affordance 2) FX-06→Rewatch column case | Entry lands in target; moving to a **rewatch column** sets `isRewatch` + keeps completed sectionId semantics; undo toast offers revert (DEL-03) |
| CAT-12 | P1 ALL | Hero/banner on category | 1) Category with banner entries in list mode 2) Switch to Kanban | List: hero may overlay TopBar (transparent→solid on scroll, NAV-08); Kanban: no hero (`hasHeroBanner=false`) |
| CAT-13 | P2 ALL | Sparse/empty category | 1) Movies with only FX-09/10 2) Filter to empty combo | Sensible shelves/empty states; Add-for-category CTA opens modal preset to that category |
| CAT-14 | P1 ALL | Empty section (FX-17) | 1) Open category containing empty section | Shelf visible-or-hidden per design consistently in list **and** kanban; section manager can still target it |
| CAT-15 | P2 ALL | Very long titles/labels (FX-18) | 1) View list at each device width | Title truncates (≤2 lines), card grid doesn't break; CJK/emoji render; no overflow (§19) |
| CAT-16 | P1 ALL | Category with 100+ entries (perf smoke) | 1) Bulk-import 120 entries 2) Scroll, filter, +1 | No jank-freeze >1s on scroll; filters still instant-ish; images lazy-load (PERF-02) |
| CAT-17 | P1 ALL | View-mode persistence per category | 1) Anime→Kanban, Manga→List 2) Reload, revisit each | Each category remembers its own mode (`higgswatch_view_mode_<cat>` localStorage); switching on one device doesn't claim to sync mode to another (XDEV-03) |
| CAT-18 | P2 DSK | List keyboard browsing | 1) Tab through cards 2) Enter/Space on focused card | Focus ring visible on card; activation opens detail; +1 control independently focusable/operable |

### 8.5 Kanban board — KAN

| ID | Pri/Dev | Case | Steps | Expected (pass) |
|---|---|---|---|---|
| KAN-01 | P0 ALL | Kanban renders columns | 1) Toggle Kanban (`view-mode-kanban`) | One column per section in order; cards compact; counts match list view |
| KAN-02 | P0 DSK | Drag card between columns (mouse) | 1) Drag FX-01 Watching→Completed 2) Reload | Card moves, persists (`PUT /media/reorder`); progress/rating untouched; drop highlight visible during drag |
| KAN-03 | P0 IP13/IPAD | Touch move on mobile/tablet | 1) Try long-press drag **and** “Move to section” menu on same card | At least the explicit Move-to-section path works one-handed; drag (if supported) doesn't fight page scroll; cancel returns card |
| KAN-04 | P1 ALL | Drag within column reorders | 1) Reorder 3 cards in a column 2) Reload | Order persists; other columns untouched |
| KAN-05 | P1 ALL | Horizontal board scroll | 1) Kanban with 7 sections on iPhone/iPad portrait 2) Swipe board horizontally | Board scrolls horizontally, page doesn't; first/last column reachable; scroll snap doesn't trap the user |
| KAN-06 | P1 ALL | Rewatch column semantics | 1) Drag completed entry to Rewatch column | `isRewatch=true`; entry not lost (shown per rewatch logic); removing from rewatch restores normal section |
| KAN-07 | P1 ALL | Section reorder in kanban | 1) Reorder sections control/drag header 2) Reload, check list view | Section order syncs between list & kanban & Settings |
| KAN-08 | P2 ALL | Missing-cover kanban cards | 1) FX-15 in kanban | “Missing cover”/fallback tile, title readable, card still draggable/openable |
| KAN-09 | P1 DSK/IPAD | Drop outside / invalid drop | 1) Drag card out of board & release; drag during API failure sim | Card snaps back; error notice if server rejects; **no** entry duplicated/lost (verify counts) |
| KAN-10 | P2 ALL | Kanban + filters combined | 1) Apply subcategory filter in kanban 2) Clear | Filtered columns show matches only; clearing restores; drag disabled-or-filtered behaviour is consistent (no invisible drops) |

### 8.6 Detail page (common) — DET

| ID | Pri/Dev | Case | Steps | Expected (pass) |
|---|---|---|---|---|
| DET-01 | P0 ALL | Detail layout (anime/manga/movie variants) | 1) Open FX-01, FX-07, FX-09 | Atmospheric hero (banner/cover blur), cover poster, title, synopsis (if any), format/year/source/updated info card, correct category dashboard |
| DET-02 | P0 ALL | Back navigation | 1) Back button (hero) | Returns per NAV-13; scroll position sane |
| DET-03 | P0 ALL | Edit opens modal with values | 1) Edit FX-14 2) Cancel | Modal prefilled (title/category/section/rating/labels/urls/ids); Cancel discards — reload proves no change |
| DET-04 | P0 ALL | Delete entry (+confirm) | 1) Delete FX-05 clone 2) ConfirmDialog 3) Undo toast → Undo within 6s 4) Repeat without undo, reload | Detail exits to return view; undo restores entry intact; without undo entry gone after reload; hover pauses undo timer on desktop |
| DET-05 | P1 ALL | Ctrl/⌘+Z undo (desktop) | 1) Delete/move entry 2) Press ⌘Z/Ctrl+Z outside inputs 3) Repeat while focused in notes input | Outside inputs: undo fires; inside input: browser text-undo only, toast untouched (App guard) |
| DET-06 | P1 ALL | Visibility toggles | 1) Toggle Home/Banner/Rewatch flags (`detail-toggle-*`) | Flags flip, persist after reload; Banner affects Home hero/category hero; Rewatch shows rewatch status |
| DET-07 | P1 ALL | Section/Status move from detail | 1) Change Section/Status select | Entry moves; category lists + Home rails reflect; undo toast reverts section+rewatch correctly |
| DET-08 | P1 ALL | Personal notes | 1) Type multi-line notes incl. emoji/CJK, save (blur/save affordance per UI) 2) Reload, reopen | Notes persist verbatim; placeholder “Write thoughts, review notes, or a marinate target…” on empty; autosave failure shows notice (ERR-03) |
| DET-09 | P0 ALL | Rating popover | 1) Open Rate control 2) Tap each star/tier 3) Clear | 9 tiers Unrated…Cinema (1–10★ presentation per UI); selection saves + persists; Clear → Unrated; popover portalised (not clipped by hero overflow) on all devices |
| DET-10 | P1 ALL | Labels add/remove | 1) Add “NewLabel” via label input 2) Remove FX-01 label 3) Reload, filter by new label in CAT-07 | Labels persist; chips removable (X/✕ ≥44px touch? A11Y-03); duplicate label add is idempotent |
| DET-11 | P1 ALL | Next-airing / latest-chapter pills | 1) FX-04 airing, FX-07 ongoing | Pill shows next ep/date or “Ch. X / Y+”/Ongoing correctly; absent data → no pill (no “null/undefined” text) |
| DET-12 | P1 ALL | Related media | 1) FX-01↔FX-02 related, open Related row 2) Toggle link off/on | Related entries listed, tap navigates; toggle persists both directions per bidirectional setting |
| DET-13 | P1 ALL | Sticky mini-bar on scroll | 1) Scroll long detail (FX-01 with parts+notes) | Sticky bar appears with title/progress/Watch CTA; doesn't cover content; Watch from bar targets correct next ep (ANI-03) |
| DET-14 | P2 ALL | Synopsis/year/source rendering | 1) FX-14 imported synopsis with HTML stripped | Plain text, no raw HTML tags/entities; long synopsis collapses/expands without breaking layout |
| DET-15 | P1 ALL | Detail for FX-15/16 (no/broken art) | 1) Open both | Fallback art/gradient; no broken-image icon storm; hero degrades gracefully; page usable |

### 8.7 Anime detail, episode grid & progress — ANI

| ID | Pri/Dev | Case | Steps | Expected (pass) |
|---|---|---|---|---|
| ANI-01 | P0 ALL | Episode grid states | 1) FX-01 S1 7/12, watched tiles ≤7, next=8 highlighted per design, future greyed | Tile numbers/titles correct; watched vs unwatched visually distinct (not colour-only — A11Y-04) |
| ANI-02 | P0 ALL | Watch target bounded by total | 1) FX-03 completed 24/24 → Watch CTA 2) FX-01 7/12 → Watch 3) FX-01 12/12 (set) → Watch | Never targets E25 on a 24-ep part; completed part falls back to E01 (rewatch); in-progress targets next unwatched |
| ANI-03 | P0 ALL | Tap episode tile → progress | 1) Tap E05 (rewind), E09 (jump), E12 (complete S1) across three trials | Current updates to tapped ep (server-confirmed); completion of part shows “All parts finished / Mark Completed” affordance where designed |
| ANI-04 | P1 ALL | Binge steppers +1/+3/+12 | 1) From 7: +1, +3, +12 (clamp) 2) Custom increment + Jump-to-exact | Values clamp at total; progress bar matches; **no +12 on manga** (MAN-02 contrast) |
| ANI-05 | P1 ALL | Season/part switcher | 1) FX-01+FX-02 seasons: switch S1↔S2 2) Edit-part modal | Active part panel changes (counter/grid/totals per part); part order stable |
| ANI-06 | P1 ALL | Unknown total (airing) | 1) FX-04: +1 repeatedly, tap far tile if grid allows | Progress increments without total; grid doesn't invent capped totals; Watch targets current+1 |
| ANI-07 | P0 ALL | Part CRUD | 1) Add part “Cour 2” total 12 2) Edit label/total (total < current clamps current) 3) Delete a part (+confirm) 4) Reload | CRUD persists; total-shrink clamps current (no 15/12); movie entries have **no** parts UI |
| ANI-08 | P1 ALL | Multi-season via related | 1) Open FX-01, follow Related to FX-02, Back | Each season entry keeps own progress; related link bidirectional |

### 8.8 Manga detail — MAN

| ID | Pri/Dev | Case | Steps | Expected (pass) |
|---|---|---|---|---|
| MAN-01 | P0 ALL | Chapter dashboard | 1) FX-07 (116.5 / 145+) | Shows current decimal chapter, latest_chapter “145+”/Ongoing, progress sensible; no integer-truncation of 116.5 |
| MAN-02 | P0 ALL | Steppers +1/+5/+10/+25 + Catch Up | 1) Each stepper from 116.5 2) Catch Up | Increments correct; Catch Up sets current=latest (145); **+3/+12 absent** (anime-only) |
| MAN-03 | P1 ALL | Custom/Jump-to decimal | 1) Jump to 116.5 via custom input; to 0; beyond latest | Decimals accepted; beyond-latest clamps or warns per UI (never NaN/negative); 0 allowed |
| MAN-04 | P1 ALL | Volume/part structure | 1) Manga with 2 parts (Main Story + side) | Per-part counters independent like ANI-05 |
| MAN-05 | P1 ALL | Completed manga | 1) FX-08 54/54 | Completion state; Watch/Read CTA targets Ch.1 for reread; Top Rated rail includes if Cinema |

### 8.9 Movies — MOV

| ID | Pri/Dev | Case | Steps | Expected (pass) |
|---|---|---|---|---|
| MOV-01 | P0 ALL | Movie detail showcase | 1) FX-09/FX-10 | Cinematic showcase + film-specs card (year etc.); **no episode grid/steppers/parts** |
| MOV-02 | P0 ALL | Watched toggle | 1) Toggle FX-09 watched → unwatched → watched 2) Reload | State persists; section/badge may auto-suggest Completed per design but never silently moves without toast/undo |
| MOV-03 | P1 ALL | Movie rating/review | 1) Rate FX-10 Cinema, add notes | Same DET-09/08 persistence |
| MOV-04 | P1 ALL | Movie playback CTA | 1) FX-10 linked (YT/JF per fixture) → Watch; FX-09 unlinked → Watch | Linked: theater/source switcher; unlinked: external link/paste affordance, no crash (JF/YT suites) |
| MOV-05 | P2 ALL | Movie in Home/Kanban | 1) Browse rail + kanban column | No episode counts on card; watched ✓ badge correct |

### 8.10 Spotlight search — SRC

| ID | Pri/Dev | Case | Steps | Expected (pass) |
|---|---|---|---|---|
| SRC-01 | P0 DSK | Open via ⌘K/Ctrl+K + `/` | 1) Press ⌘K (mac) / Ctrl+K (win) 2) Esc 3) Press `/` outside inputs 4) Press `/` inside notes input | Overlay toggles on ⌘/Ctrl+K; `/` opens only outside inputs/modals; inside input types `/` normally; Esc closes |
| SRC-02 | P0 IP13/IPAD | Open via TopBar Search | 1) Tap Search pill (icon-only <768px) | Overlay opens in-place (page behind preserved); keyboard opens without zoom-jump (IP13-09) |
| SRC-03 | P0 ALL | Search by title/label/subcat/rating | 1) Query `alpha`, label `Test`, subcat name, rating term | Matches across fields; title matches ranked first; snippet/result rows show cover+title+section |
| SRC-04 | P1 ALL | Filters in spotlight | 1) Status filter, Subcategory, Rating, Label filter input 2) Clear Filters | Filters compose; active-filter state obvious; Clear restores; “No matching labels/entries” empty states correct |
| SRC-05 | P1 ALL | Keyboard navigation | 1) Type query 2) ↑/↓ + Enter 3) Esc | Highlight moves, Enter opens detail (overlay closes, returnTo = origin view); Esc dismisses without navigating |
| SRC-06 | P1 ALL | No-results query | 1) Query `zzzz-no-match` | “No matching entries” + suggestions/clear; no spinner-forever; app still responsive |
| SRC-07 | P2 ALL | Search doesn't navigate away | 1) Open from Detail, cancel with Esc/X | Back on same detail, scroll preserved |
| SRC-08 | P2 ALL | CJK/emoji/typo query | 1) Query FX-18 CJK title, then typo `alpah` | CJK found; typo behaviour matches `search.ts` semantics (document actual; fuzzy is for lookup/bulk, spotlight may be literal — record, don't assume) |

### 8.11 Add / Edit entry, lookup & artwork — ADD

| ID | Pri/Dev | Case | Steps | Expected (pass) |
|---|---|---|---|---|
| ADD-01 | P0 ALL | Manual add (anime) | 1) Add Entry → Anime → type title only, Section=Watching, S1 total 12 2) Save 3) Reload | Entry created in correct section with 1 part (Season 1); toast “Added …”; counts+1 |
| ADD-02 | P0 ALL | Lookup search-as-you-type | 1) Add modal, category Anime, type `Attack on Titan` slowly 2) Pick result | Debounced results (no request-per-keystroke storm); pick fills title/cover/banner/synopsis/year/parts (`detected-seasons-strip`); “Use title” keeps custom typed title |
| ADD-03 | P1 ALL | Lookup per category | 1) Repeat ADD-02 for Manga (MangaDex cover) and Movie (TMDB if key set, else AniList) | Correct provider results; manga latest_chapter hint where available (e.g. `248 → Ch. 0/248+`) |
| ADD-04 | P1 ALL | Fuzzy/typo lookup | 1) Search misspelling `atack on titan` in Add + Bulk (BULK-04) | Intended title surfaces first via `?fuzzy=1` fallback (≤2 bounded queries); exact queries don't trigger fuzzy |
| ADD-05 | P1 ALL | No lookup results / offline | 1) Search nonsense `qqzzx` 2) Kill network, search known title | Empty-result state + manual path still works; offline shows error but manual save (ADD-01) still succeeds |
| ADD-06 | P0 ALL | Save validation | 1) Blank title Save 2) Total < current 3) Invalid section | Inline errors, modal stays open, **nothing persisted** (reload proves); valid retry succeeds |
| ADD-07 | P1 ALL | Edit existing (non-destructive) | 1) Edit FX-14 (manual title/art) 2) Refresh Metadata 3) Save | Custom title + manual artwork preserved by default; totals refresh only; progress untouched (INV-01) |
| ADD-08 | P1 ALL | Edit cover change clears fallback | 1) Edit FX-01 change cover URL 2) Save, reload | New cover shows; stale fallback not resurrected |
| ADD-09 | P0 ALL | Artwork allow-list (manual paste) | 1) Try cover URLs: `s4.anilist.co` ok; `youtube.com` thumb host; `evil.example/x.jpg`; `http://` (non-HTTPS) 2) Same for banner | Only HTTPS allow-listed hosts (anilist/mangadex-covers/tmdb/fanart) accepted; YT/JF thumbnails + http + off-list **rejected with message**, entry not saved with bad URL |
| ADD-10 | P1 ALL | Artwork geometry validation | 1) Landscape image as portrait cover; tiny 100px cover; chapter-path MangaDex `/data/…` URL | Rejected per rules (cover portrait aspect 0.55–0.85, width ≥300; banner landscape ≥1.5, ≥1000; MD chapter paths rejected) — or accepted-with-warning exactly as UI states; record actual |
| ADD-11 | P1 ALL | Pinned IDs | 1) Edit: pin AniList/MangaDex/TMDB ID, then Clear pinned 2) Refresh | Pinned ID bypasses title search on refresh; clearing re-enables search; wrong-type ID rejected |
| ADD-12 | P1 ALL | Manual artwork provenance | 1) Add FX-14 with pasted cover 2) Run scanner (SCAN-03) | Cover tagged manual; scanner does **not** overwrite (unless force-overwrite on — SCAN-05) |
| ADD-13 | P1 ALL | Visibility/tags in modal | 1) Toggle Home/Banner/Rewatch + labels + rating in Add | All persist; Banner entry appears in hero pool |
| ADD-14 | P1 ALL | Initial part / auto-parts | 1) Add multi-season lookup result (auto-parts) vs manual single part | Auto-parts creates S1/S2… with totals; movie add creates **zero** parts |
| ADD-15 | P1 IP13/IPAD | Modal on small screens | 1) Open Add on iPhone portrait + iPad portrait, scroll modal fully, rotate iPhone to landscape | Modal is bottom-sheet/full-height usable; all fields reachable above keyboard; Cancel/Save sticky or reachable; no field hidden behind keyboard (IP13-08) |
| ADD-16 | P2 ALL | Modal close paths | 1) ✕, backdrop tap, Esc (desktop), Cancel with unsaved typing | Closes without saving (confirm-discard if UI promises it); reopening shows clean/default form, not stale typed title unless by design |
| ADD-17 | P1 ALL | YouTube preview pill (add) | 1) Add anime known in YT catalog 2) See pill “Muse Asia · N seasons · Auto-link on save” 3) Opt-out toggle off, save 4) Repeat with toggle on | Pill appears instantly from local catalog (0ms/no network spinner); opt-out prevents auto-link; on = linked after save (YT-02) |
| ADD-18 | P2 ALL | Duplicate-title add | 1) Add FX-01 title again | Either allowed as distinct entry or warned — record actual; **never** silently overwrites existing entry |

### 8.12 Sections & subcategories — SEC

| ID | Pri/Dev | Case | Steps | Expected (pass) |
|---|---|---|---|---|
| SEC-01 | P0 ALL | Create section | 1) Section Manager (or Settings) New: name/icon/swatch 2) Save | Section appears in manager + category views in order; icon/swatch render |
| SEC-02 | P1 ALL | Rename/update section | 1) Rename FX-17 section, change icon/color | All views update; entries keep sectionId (no orphaning) |
| SEC-03 | P0 ALL | Delete section reassigns entries | 1) Delete section containing FX-05, choose reassign=Completed 2) Reload | Entries land in Completed; section gone; counts correct; **last section of a category cannot be deleted** (attempt → blocked with message) |
| SEC-04 | P1 ALL | Section reorder | 1) Reorder sections in manager 2) Reload category+Settings | Order persists everywhere (list shelves, kanban columns) |
| SEC-05 | P1 ALL | Rewatch-column flag (one per category) | 1) Set section A rewatch-col, then set B | Only one rewatch column per category; A clears; KAN-06 semantics follow B |
| SEC-06 | P1 ALL | Quick-slot flag | 1) Assign quickSlot to_watch/watching/rewatch 2) Home quick filter | Slot drives Home chips/quick filtering as designed |
| SEC-07 | P1 ALL | Subcategory CRUD | 1) Add subcat, rename (entries follow), delete with reassign 2) Reload | Rename migrates entries' subcategory; delete reassigns to chosen/default; duplicate name rejected/idempotent per UI |
| SEC-08 | P2 ALL | Section limits/validation | 1) Blank name, >long name, duplicate name | Validation messages; no blank/duplicate sections created |

### 8.13 Delete, move, reorder & undo — DEL

| ID | Pri/Dev | Case | Steps | Expected (pass) |
|---|---|---|---|---|
| DEL-01 | P0 ALL | Undo delete (toast button) | 1) Delete entry → toast 2) Tap Undo quickly | Entry restored intact (progress/rating/labels/parts); toast shows title |
| DEL-02 | P1 ALL | Undo window expiry | 1) Delete, wait >6s (desktop hover pauses timer) 2) Reload | Toast gone; entry stays deleted; recovery only via backup/import (documented) |
| DEL-03 | P1 ALL | Undo move-to-section | 1) Move entry (CAT-11) 2) Undo | Returns to prior section **and** prior isRewatch value |
| DEL-04 | P1 ALL | Delete from detail vs list | 1) Delete same-shape entry both ways | Both paths confirm; detail-delete navigates away; no zombie detail view |
| DEL-05 | P0 DSK | Optimistic rollback on failure | 1) Devtools: block `PATCH/DELETE` 2) +1, move, delete | Each shows “* failed: …” notice and **rolls back** to snapshot state; unblocking + retry succeeds |
| DEL-06 | P2 ALL | Rapid successive ops | 1) +1 ×5 fast, move+undo fast | Final state consistent after reload; no negative/NaN progress |

---

## 9. Playback: YouTube — YT

> Requires §5.5 YouTube fixture. “Theater” = `MediaTheater` shell + YouTube adapter. Completion: theater marks watched at ≥90% or ENDED (verify per YT-06).

| ID | Pri/Dev | Case | Steps | Expected (pass) |
|---|---|---|---|---|
| YT-01 | P0 ALL | Auto-link on add | 1) Add FX-11-type anime with catalog hit, pill ON 2) Open detail after save toast | Seasons linked (`Linked N seasons (M eps)`), episode mapping in grid; progress 0 untouched |
| YT-02 | P1 ALL | Auto-link opt-out | 1) Repeat ADD-17 pill OFF | No link created; manual path still available |
| YT-03 | P0 ALL | Watch in theater (linked playlist) | 1) FX-11 detail → Watch E01 2) Play/pause, seek, volume (desktop YT player chrome) | Correct video starts; theater chrome (close, prev/next, source switcher if JF also linked) doesn't obscure video; closing returns to detail at same scroll |
| YT-04 | P1 ALL | Episode grid play pills | 1) From grid tap E03, E12 pills | Theater opens at tapped episode (bounded by ANI-02 logic); mapping titles match playlist order |
| YT-05 | P1 ALL | Prev/Next episode | 1) In theater Next×2, Prev×1, Next at last ep of S1 | Moves within part; at boundary behaviour = stop/next-part prompt per UI (never jumps to wrong season silently); S2 entry point from FX-02 works |
| YT-06 | P0 ALL | Completion advances progress | 1) Play short/clip ep to ≥90% (or seek to end + play tail) 2) Close, reload detail 3) Repeat letting ENDED fire | Current = watched ep (not +1 beyond); “Mark Watched”/completion prompt if shown is accurate; progress **not** advanced by merely opening theater |
| YT-07 | P1 ALL | Manual paste: all accepted forms | 1) On unlinked part paste each: `PL…` playlist URL, `watch?v=&list=`, `youtu.be/…`, single video, raw ID | Each previews (YT-08) without blocking; invalid string → inline error, no link saved |
| YT-08 | P0 ALL | Paste preview: season map + choices | 1) Paste multi-season playlist on FX-12 2) Inspect preview “S1 12/12 · S2 12/12” + warnings 3) Choose Auto-distribute, save 4) Repeat Pin-to-season on clone | Dry-run map accurate; warnings advisory (human paste never hard-blocked by coverage); Auto-distribute maps across parts; Pin sets `youtube_source_locked` (rescan won't replace it, YT-12) |
| YT-09 | P1 ALL | Channel fallback links | 1) Unlinked detail → “Search Muse Asia ↗” / “Search Ani-One ↗” | Opens YouTube search for that channel+title in new tab; returning, paste path (YT-07) works |
| YT-10 | P1 DSK | Catalog sync + status + Full Re-Index | 1) Settings→Playback Sources→YouTube: Refresh Catalog 2) Full Re-Index 3) Check status/last-sync | Incremental sync stops at known page (fast); Full re-walks; UI shows running/done/last-sync; cancel/stop if offered works; server RAM stays bounded (PERF-04) |
| YT-11 | P1 ALL | Candidates queue | 1) Trigger discovery producing candidate (or seed low-confidence match) 2) Approve one, Dismiss another (Settings→Candidates) | Approve links playlist+episodes; Dismiss removes without linking; list/counts update |
| YT-12 | P1 ALL | Locked source survives resync | 1) Pin a playlist (YT-08) 2) Sync/discover again | Locked playlist + its episode mapping remain; other unlocked parts may refresh |
| YT-13 | P1 ALL | Playlist unavailable (completed part) | 1) Link, then use dead/renamed playlist fixture (or block youtube) 2) Open detail | Lightweight “Playlist unavailable” badge; library/progress/artwork untouched; no error storm |
| YT-14 | P2 ALL | Single-video link on movie/OVA | 1) Link single video to FX-13/movie 2) Watch | Plays as one-off; prev/next hidden/disabled sensibly |
| YT-15 | P1 ALL | Discovery diagnostics | 1) `POST …/youtube/discover?debug=1` (API) for linked/unlinked/dub cases | Per-tier decision trace returned; UI never shows raw trace to user |
| YT-16 | P1 ALL | Airing resync doesn't clobber | 1) FX-04 linked incomplete 2) Run sync | Only airing/incomplete parts refresh episodes; completed+locked parts unchanged; progress untouched (INV-03) |

## 10. Playback: Jellyfin video — JF

> Requires §5.5 Jellyfin fixture (FX-19/20). Browser must never see the Jellyfin API key (PRV-03).

| ID | Pri/Dev | Case | Steps | Expected (pass) |
|---|---|---|---|---|
| JF-01 | P0 ALL | Configure + Test connection | 1) Settings→Playback Sources→Jellyfin: enable, internal URL, Tailscale/browser URL, API key 2) Save 3) Test (good) 4) Test (wrong key / wrong URL / server stopped) | Good: success + server/user resolved; bad states: clear failure per case, key not echoed back in UI/logs; disabling hides JF UI |
| JF-02 | P0 ALL | Sync Local Anime & Movies | 1) Run sync 2) Open FX-19 detail | Seasons mapped **by folder** (no cross-folder dupes); Specials/named spin-off folder becomes own part; split-cour (24 eps across 2 parts) maps correctly |
| JF-03 | P0 ALL | Watch Jellyfin HLS in theater | 1) FX-19 → Watch E01 | HLS (`master.m3u8`) plays in-app; seek/volume/fullscreen work on target device (iPhone inline-controls caveat IP13-17) |
| JF-04 | P1 ALL | Audio/subtitle track menus | 1) E01 with ≥2 audio + ≥1 subtitle 2) Open Audio&Subtitles menu, switch each | Menus are portalised popovers/bottom-sheets **outside** `<video>` frame (usable on iOS Safari); switch applies audibly/visibly; “Off” subs works |
| JF-05 | P1 ALL | External player links | 1) External Player → VLC / Infuse / Jellyfin Web (desktop); each offered item on mobile | Correct deep/server link opens; missing-app case degrades to web player hint, no crash |
| JF-06 | P0 ALL | Source switcher JF⇄YT | 1) Part linked to both (FX-19+YT) 2) Switch in detail + in theater | Both sources play correct episode; progress shared (single current_ep); switching doesn't reset progress |
| JF-07 | P1 ALL | Unmatched → Add & Link | 1) Settings unmatched list (FX-20) 2) Add & Link 3) Open new entry | Entry created with TMDB/AniList art+synopsis pulled first, JF linked, appears in Movies list |
| JF-08 | P1 ALL | Unlink Jellyfin | 1) Detail Sources → Unlink JF 2) Reload | JF link gone; YouTube link (if any) preserved; entry/progress intact |
| JF-09 | P1 ALL | Manual Jellyfin search/link | 1) Detail → Search local Jellyfin → pick item → Link | Correct item/seasons map; wrong pick can be unlinked+relinked (JF-08) |
| JF-10 | P1 ALL | Server down mid-use | 1) Stop Jellyfin 2) Open JF detail, try Watch, run Sync | Graceful error per action; YT source (if linked) still works; HiggsWatch library unaffected; restart JF → playback recovers without re-linking |
| JF-11 | P1 IP13/IPAD | iOS HLS specifics | 1) Play, rotate portrait↔landscape, fullscreen, AirPlay/PiP if offered | No black-screen; rotation keeps playing/position; native inline controls not obscured by custom menus (JF-04) |
| JF-12 | P2 ALL | HLS path safety (API) | 1) Request traversal segment (`…/hls/..%2F..%2FUsers`) via curl | Rejected (existing Go tests cover); never serves server files (PRV-04) |
| JF-13 | P1 ALL | Re-sync idempotence | 1) Sync twice, add new ep server-side, sync third time | No duplicate parts/episodes; new ep appears mapped; hand-edited progress/title never overwritten (INV-04) |

## 11. Music — MUS

> Requires music enabled (§5.5, FX-21). Mini-player must persist across views; starting video playback auto-pauses music (WORKING §14).

| ID | Pri/Dev | Case | Steps | Expected (pass) |
|---|---|---|---|---|
| MUS-01 | P0 ALL | Enable sources independently | 1) Settings→Music: Jellyfin on/local off → reload 2) Flip combos 3) All off | Nav item follows master enable; each source's content appears/disappears independently; all-off = clean empty state + Configure CTA, no broken tabs |
| MUS-02 | P0 ALL | Browse tabs | 1) Playlists 2) Albums 3) Artists 4) Tracks | Each lists fixture content; artwork square `object-cover` (no stretched thumbs); empty source shows “No music playlists available yet”/Configure |
| MUS-03 | P0 ALL | Play track + mini-player | 1) Play from Tracks 2) Navigate Home→Anime→Settings→back to Music | Single `<audio>` keeps playing across navigation; mini-player (cover/title/controls) persists; pause/play state consistent |
| MUS-04 | P1 ALL | Controls: play/pause/next/prev/seek/volume/shuffle | 1) Exercise every mini-player control (desktop slider drag; mobile tap/drag) | Seek bar scrubs (long track), volume (desktop; iOS hardware volume obeyed), shuffle changes order, prev restarts-or-goes-back per design at track start |
| MUS-05 | P1 ALL | Up Next queue | 1) Queue several tracks (play-next/add per UI) 2) Open Up Next drawer 3) Remove/reorder if UI allows | Queue order plays as shown; drawer opens/closes (mobile = sheet above mini-player, not clipped); dismiss-player stops+clears |
| MUS-06 | P1 ALL | Playlist/album/artist playback | 1) Play a playlist, an album, an artist top-tracks | Queue = that collection in order; “Play” vs “Shuffle” buttons both work |
| MUS-07 | P1 ALL | Track search + pagination | 1) Search known/unknown term in Tracks (`q=`) 2) Page through >100 tracks if fixture allows | Server search works; `limit`≤200 respected, paging no dupes/skips; unknown term = empty state |
| MUS-08 | P0 ALL | Local folder source | 1) Set `music_local_dir`, save 2) Browse sub-folder playlists 3) Play .flac/.opus/.wav each | Read-only scan (files unmodified — check mtimes); supported exts play; unsupported ext ignored; empty dir = graceful empty |
| MUS-09 | P1 ALL | Local path safety | 1) API-probe encoded ID escaping root (`../`) | Rejected (`ErrOutsideRoot` behaviour); never serves files outside configured dir (PRV-04) |
| MUS-10 | P0 IP13/IPAD | Lock-screen / Media Session | 1) Start playback 2) Lock device 3) Use lock-screen play/pause/next/prev 4) Unlock | Tracks/artwork show; controls work from lock screen; notification-centre controls match mini-player state |
| MUS-11 | P1 ALL | Interruption: video auto-pause | 1) Play music 2) Start YT/JF theater 3) Close theater | Music pauses on video start; does **not** blast-resume over video end unless designed (record actual); mini-player state truthful |
| MUS-12 | P1 ALL | Interruption: call/Siri/headphones | 1) (iPhone) Play via speaker, receive call or invoke Siri, unplug headphones (desktop/headphone jack or BT disconnect) | Playback pauses/resumes per iOS norms without doubling audio or crashing |
| MUS-13 | P1 ALL | Jellyfin music failure | 1) Wrong key/server down 2) Open Music (Jellyfin source) | Error/empty state for that source only; local source (if on) still plays; HiggsWatch library unaffected |
| MUS-14 | P2 ALL | Default bitrate pref | 1) Set bitrate pref (e.g. 320000) 2) Play Jellyfin track, check stream request (devtools) | Stream honours configured bitrate where server supports it |
| MUS-15 | P1 IP13 | Cellular/background audio | 1) Play, switch to another app, lock, background for 5 min 2) Return | Audio continues in background (Media Session); returning shows correct position; no restart from 0:00 unless stream expired (then clean error) |
| MUS-16 | P2 ALL | Music on small heights | 1) iPhone landscape / desktop short window with mini-player open | Mini-player + Up Next usable; main content bottom padding (`pb-24` when playing) prevents last-row occlusion |

---

## 12. Settings, scanner, playback sources — SET · SCAN · PSC

### SET — Account & Settings shell
| ID | Pri/Dev | Case | Steps | Expected (pass) |
|---|---|---|---|---|
| SET-01 | P0 ALL | Settings sections load | 1) Open Account & Settings 2) Visit every section/tab: Overview&Appearance, Sections&Columns, Data&Backup, Scanner, Backups, Playback Sources | All render; library overview counts correct; click-through count cards jump to category |
| SET-02 | P0 ALL | Theme Dark/Light/System | 1) Pick Light → check all views 2) Dark 3) Auto + flip OS theme live | Cards preview matches result; System follows OS without reload; persists server-side (check second device + after restart) |
| SET-03 | P1 ALL | Appearance in Light mode | 1) Light theme 2) Home hero, cards, modals, player | Primary pill inverts (#1D1D1F); hero TopBar opaque (white title only in dark-overlay); contrast passes A11Y-01 |
| SET-04 | P1 ALL | Home/browsing prefs | 1) Default quick filter, default filter-rail open, sidebar-collapsed pref — set each 2) Reload/new session | Each takes effect as described (HOME-11, CAT-05, NAV-02) and persists |
| SET-05 | P1 ALL | Pref sync failure notice | 1) Block PATCH preferences 2) Change theme/pref | “* sync failed” notice; UI optimistic state noted; unblock + re-change persists (DEL-05 pattern) |
| SET-06 | P2 ALL | Settings on mobile | 1) iPhone portrait: scroll every Settings section, open each card/select | Sections reachable (accordion/tabs per UI); selects are `MonochromeSelect` (never native `<select>`); no clipped portal menus |

### SCAN — Metadata scanner & review queue
| ID | Pri/Dev | Case | Steps | Expected (pass) |
|---|---|---|---|---|
| SCAN-01 | P1 ALL | Manual run + status/stop | 1) Settings→Metadata Scanner → Run Scan 2) Watch status 3) Stop mid-run (large batch) | Progress/status live; Stop halts cleanly; partial results applied only where confident; no crash, UI responsive |
| SCAN-02 | P1 ALL | Field toggles & scope/batch | 1) Toggle cover/banner/parts/subcat/labels/related subsets 2) Scope=category/subcat/filter text, Batch 10/15/20/50/All (cycle) | Only in-scope entries/fields refresh; batch caps processed count; filter text narrows set |
| SCAN-03 | P0 ALL | Non-mutation protections | 1) Run full scan on FX-14 + progressed FX-01 | Custom title, manual art, progress, notes, locked YT unchanged (INV-01/02); only allowed fields refresh |
| SCAN-04 | P1 ALL | Review queue: ambiguous match | 1) Create ambiguity (rename entry title to near-miss of another work) 2) Run scan 3) Open Review Queue | Ambiguous item lands in queue, **not applied**; queue shows candidate(s) with art/title |
| SCAN-05 | P1 ALL | Review resolve paths | 1) Pin & Apply correct candidate 2) Skip another 3) Fix-typo→Search→Pin 4) Discard (✕/Delete) | Pin applies chosen match (+counts); Skip/Discard leaves entry untouched; typo-search finds new candidates; queue count updates; prev/next item buttons work |
| SCAN-06 | P2 ALL | Schedule pref | 1) Interval off→daily→weekly 2) Reload/restart server | Persists; off = no runs (status shows next-run correctly when on) |
| SCAN-07 | P1 ALL | Rate-limit cooldown | 1) Long scan / simulate provider 429 if feasible 2) Observe card | “Rate-limit cooldown active” state; scan backs off/pauses instead of hammering or crashing |
| SCAN-08 | P2 DSK | Force-overwrite-manual toggle danger | 1) Enable only on clone entry 2) Run scan | With ON, manual art may be replaced (documented opt-in); turn OFF + rescan → protections back (SCAN-03) |

### PSC — Playback Sources settings (YouTube/Jellyfin/Music cards)
Covered functionally in YT-10/11, JF-01/07, MUS-01/08. Additional checks:

| ID | Pri/Dev | Case | Steps | Expected (pass) |
|---|---|---|---|---|
| PSC-01 | P1 ALL | YouTube discovery toggles | 1) Discovery on/off 2) Include India channels on/off 3) Save/reload | Prefs persist; India toggle affects catalog tiers (status copy reflects); off stops auto-discovery on future adds |
| PSC-02 | P1 ALL | Jellyfin URLs semantics | 1) Internal-only config, sync from desktop 2) Public/Tailscale URL set, open from iPhone → Watch | Each device uses reachable URL: LF video plays from phone via public URL without exposing key; bad public URL fails JF only (JF-10) |
| PSC-03 | P1 ALL | Music prefs | 1) Master on/off, JF-music toggle, local toggle, local dir, bitrate — cycle all | Persist + MUS-01/14 behaviour; invalid local dir path → inline error, previous valid dir retained |

---

## 13. Data, backup, bulk add — DAT · BULK

| ID | Pri/Dev | Case | Steps | Expected (pass) |
|---|---|---|---|---|
| DAT-01 | P0 ALL | Export JSON | 1) Settings→Data&Backup→Export JSON 2) Open downloaded file | `higgswatch-backup-<date>.json` downloads; valid JSON with entries/sections/subcats/prefs incl. playback IDs; `lastExportedAt` updates in UI; counts match UI |
| DAT-02 | P0 ALL | Export Names Only (.txt) | 1) Export each: Anime/Manga/Movies/Music 2) Open each .txt | One name per line, correct category; music export paginates full library (not just first 100); empty category = empty file + no crash |
| DAT-03 | P0 ALL | Import round-trip | 1) Export seeded DB 2) Fresh DB (§5.2) 3) Import file (chooser + drag-drop) 4) Reload, compare | All entries/sections/prefs/playback IDs restored; counts + spot progress/art match pre-export; notice “Imported N entries” |
| DAT-04 | P0 ALL | Import validation rejects bad files | 1) Import: truncated JSON, wrong-shape JSON, valid JSON with bad rating/category enum, huge file | Rejected with message **before** overwriting; existing library intact (verify counts after each attempt) |
| DAT-05 | P1 ALL | Import via drag-and-drop | 1) Drag DAT-01 file onto drop zone (desktop) 2) Repeat tap-target on iPad if file app allows | Same result as chooser; drop highlight visible; cancel/no-drop leaves library untouched |
| DAT-06 | P1 IP13/IPAD | File download/upload on iOS | 1) Export on iPhone Safari → Files 2) Import that file back (fresh profile/private tab) | Download lands in Files/Downloads visibly; import uses iOS file picker successfully; no “download silently failed” |
| DAT-07 | P0 ALL | Automated backups: run now | 1) AutomatedBackupsCard → Backup Now 2) Check `<db dir>/backups/` + list UI | Snapshot file created (`VACUUM INTO`), listed with time/size; `PRAGMA integrity_check` on snapshot = ok |
| DAT-08 | P1 ALL | Backup schedule + rotation | 1) Set daily/weekly, keep N=2 (test dir) 2) Run-now ×3 3) Reload | Only N snapshots retained (oldest pruned); interval + last/next times shown correctly; off = no auto runs |
| DAT-09 | P1 ALL | Restore from snapshot (manual) | 1) Copy snapshot over a *clone* DB path, start on alt port (`HIGGSWATCH_DB`) 2) Browse | Clone serves snapshot state; live DB untouched |
| DAT-10 | P2 ALL | Backup on tiny/full disk sim | 1) Point DB dir at near-full/read-only location (test machine only) 2) Backup Now | Clear error; live DB uncorrupted; UI doesn't claim success |
| DAT-11 | P0 ALL | Danger Zone clear (clone DB only!) | 1) On clone: Settings→Clear Library→confirm dialog 2) Reload | Library empty, default sections remain; dialog requires explicit confirm (not one tap); cancel path leaves everything intact |
| DAT-12 | P1 ALL | Export-before-clear reminder | 1) Open Danger Zone | Warning copy recommends export first; no accidental trigger from stray taps on mobile (confirm step) |
| DAT-13 | P2 DSK | API export/import parity | 1) `curl GET /api/v1/export` 2) `POST /api/v1/import` with DAT-03 file | API payload matches UI export; import behaves as DAT-03 (§24.2) |
| BULK-01 | P0 ALL | Bulk add: paste list | 1) Settings→Bulk Add by Names: category=Anime, dest section, paste 5 known titles 2) Find Matches 3) Add Selected | Matches found per row; selected added to chosen section; notice/counts correct; reload persists |
| BULK-02 | P1 ALL | Bulk add: .txt upload | 1) Upload Appendix C `.txt` (numbered/bulleted/duplicated lines) | Numbering/bullets stripped; duplicates cleaned; ≤100/batch enforced with message over limit |
| BULK-03 | P1 ALL | Bulk add: already-in-library detection | 1) Include FX-01 title in list 2) Find Matches | Existing title detected + unchecked by default; checking it doesn't create duplicate (or warns per UI — record) |
| BULK-04 | P1 ALL | Bulk add: typos + per-row pick + Add-as-typed | 1) List with `atack on titan`, nonsense `qqzzx` 2) Pick candidate row A, “Add as typed” row B | Typo resolves via fuzzy to intended; nonsense offers Add-as-typed (manual entry created, no art); Clear/Stop buttons work mid-flow |
| BULK-05 | P2 ALL | Bulk add empty/edge input | 1) Empty textarea Find 2) 101 lines 3) Unicode/CJK lines | Inline validation, no crash, no partial silent adds |
| BULK-06 | P1 IP13/IPAD | Bulk on touch | 1) Upload file via iOS picker on iPhone 2) Paste long list, scroll match list, tap candidates | File picker works; long match list scrolls; candidate tap targets ≥44px; keyboard doesn't hide Add Selected (scrollable) |

---

## 14. Errors, offline & data-safety invariants — ERR · INV

### 14.1 ERR — failure handling (simulate with devtools offline/blocking, server stop, wrong URLs)

| ID | Pri/Dev | Case | Steps | Expected (pass) |
|---|---|---|---|---|
| ERR-01 | P0 ALL | Go offline mid-session | 1) Load app 2) Airplane-mode / disable Wi-Fi 3) +1, open detail, search, play | Mutations fail with notice + rollback (DEL-05); reads show last state or error, never blank-crash; reconnect + reload = truth |
| ERR-02 | P1 ALL | Server restart mid-edit | 1) Open Edit modal 2) Restart server 3) Save | Save fails with message + modal data retained for retry; retry after restart succeeds; no partial entry |
| ERR-03 | P1 ALL | Per-action failure notices | 1) Block one endpoint type at a time (part PATCH, section POST, prefs PATCH) | Specific “… failed: <err>” notice each time (`showNotice`); no silent loss (DEL-05 covers rollback) |
| ERR-04 | P1 ALL | Provider outage (lookup) | 1) Block anilist/mangadex (hosts/devtools) 2) Add modal search, scanner run | Lookup error state + manual path (ADD-05); scanner backs off (SCAN-07), library untouched |
| ERR-05 | P2 ALL | Malformed cover URL at runtime | 1) FX-16 broken cover 2) Browse Home/Category/Detail/Spotlight | Fallback art everywhere; no repeated broken-icon layout shift breaking cards |
| ERR-06 | P1 IP13/IPAD | Network switch Wi-Fi↔cellular | 1) iPhone on Wi-Fi (Tailscale) 2) Wi-Fi off → cellular 3) Reload + play YT/JF | Reload/play via Tailscale hostname works on cellular (`ts.net` resolves); if tailnet down → ERR-01 behaviour, not hang |
| ERR-07 | P2 ALL | Timeout/racing double-submit | 1) Double-click Save (Add) / Backup Now / Import Confirm | Single-flight: one entry/backup/import; second click ignored or deduped; no duplicates after reload |
| ERR-08 | P1 ALL | Corrupt DB-adjacent states | 1) (Dev/clone DB) break `home_layout_json` (HOME-14) + delete referenced section row via SQL | App falls back gracefully / entries still listed; `integrity_check` still ok; no FK crash screen |

### 14.2 INV — non-mutation invariants (record FX-14/FX-01 field-by-field before/after each automated path: lookup-refresh, scanner, YT sync/discover, JF sync, JSON-import hydration)

| ID | Pri/Dev | Case | Steps | Expected (pass) |
|---|---|---|---|---|
| INV-01 | P0 DSK→ALL | User fields never auto-overwritten | 1) Snapshot title/manual-cover/manual-banner/current_ep/total_eps/notes/locked-YT 2) Run scanner + YT discover + JF sync + edit-refresh | **All listed fields byte-identical** afterwards (except fields the user explicitly toggled, SCAN-08) |
| INV-02 | P0 ALL | Progress immunity | 1) Set distinctive progress (7.5 manga / 7 anime) 2) Run every automated path in §12–13 | Progress unchanged; Catch-Up/manual edits only change it |
| INV-03 | P0 ALL | Playback mapping atomicity | 1) Re-sync a part with changed playlist 2) Inspect episode mapping | `part_episodes` fully replaced in one transaction — no stale episodes from old playlist, no half-mapped part |
| INV-04 | P1 ALL | Import hydration safety | 1) Import JSON with playback IDs (DAT-03) 2) Wait for background hydration 3) Diff fields | IDs present immediately; hydration fills episodes only; title/progress/art/notes unchanged |

---

## 15. Desktop-specific suite — DESK

> Run on DSK-A (gate) + DSK-B/C (responsive). Mouse + keyboard only; no touch assumptions.

| ID | Pri | Case | Steps | Expected (pass) |
|---|---|---|---|---|
| DESK-01 | P0 | Window sizes load correctly | 1) Load at 1920×1080, 1440×900, 1366×768 2) Visit each view | Correct layout per size (sidebar≥1024, drawer<1024); no h-overflow at any (§19) |
| DESK-02 | P0 | Live resize across breakpoints | 1) Start 1920 → drag window to 1000 → 800 → 1400 2) Repeat on Home/Category/Detail/Settings/Player | Layout reflows live (sidebar↔hamburger at 1024) **without reload**, scroll position & open modal/player state preserved |
| DESK-03 | P1 | Browser zoom 100→150→200% | 1) Zoom steps on Category + Detail + Modal | Content usable at 200% (scrolls vertically, menus not off-screen); 150% no clipped TopBar buttons |
| DESK-04 | P1 | OS display scaling 125% (DSK-C) | 1) Windows/macOS scaling 125% 2) Full smoke (§26) | Effective-CSS breakpoints behave (drawer/sidebar correct for *effective* width); text sharp |
| DESK-05 | P0 | Keyboard shortcuts full set | 1) ⌘K/Ctrl+K toggle 2) `/` open 3) Esc close layers in order (spotlight→modal→drawer) 4) ⌘/Ctrl+Z undo 5) Tab/Shift+Tab tour | Matches SRC-01/05, DET-05; Esc closes only top layer at a time; shortcuts dead while typing in inputs |
| DESK-06 | P1 | Focus visibility & order | 1) Keyboard-only tour: sidebar→topbar→cards→detail controls→modal→settings | Focus ring always visible, order logical, no focus traps except open modal (trapped correctly, Esc exits) |
| DESK-07 | P1 | Hover states | 1) Hover cards/nav/buttons/steppers/player controls | Hover bg/ring/scale per design (`--card-frame-hover-ring` etc.); hover-only info also reachable by keyboard/touch (no hover-only critical actions) |
| DESK-08 | P1 | Mouse drag & drop precision | 1) KAN-02/04 + CAT-10 with small cards 2) Drag with modifier? (none expected) | Drop targets highlight; Esc cancels drag if supported; pointer capture doesn't scroll page |
| DESK-09 | P2 | Scrollbars & wheel | 1) Mouse-wheel over rails, kanban, modal, drawer, main | Each scrolls its own container only; thin themed scrollbars; shift+wheel horizontal on rails works |
| DESK-10 | P1 | Multi-window / dual-monitor | 1) Open app in 2 windows 2) Mutate in A, reload B | B sees change after reload; no localStorage theme/view-mode cross-talk breaking either window (theme is server pref + local flash key) |
| DESK-11 | P1 | Bookmarks / deep refresh on each OS-browser | 1) Bookmark `:6021` in Chrome/Firefox/Safari/Edge 2) Launch from bookmark | Loads Home cleanly everywhere; Safari (DSK-B) specifically: backdrop-blur glass renders, HLS plays (JF-03), no missing-icon fonts |
| DESK-12 | P1 | Firefox-specific | 1) Full smoke in Firefox | Rail scroll buttons, portal menus (rating/select), file upload/download (DAT), video fullscreen all work; check `scrollbar-color` rendering acceptable |
| DESK-13 | P2 | Ultrawide (DSK-D) | 1) 2560×1440 2) Home/Category/Detail | Content max-width sane (no edge-to-edge stretched cards); hero art crops centre, not distorted |
| DESK-14 | P1 | Print? (record actual) | 1) Print-preview Home/Category (Ctrl+P) | No crash/hang; record if print layout is unsupported (P3 if ugly-but-harmless) |
| DESK-15 | P2 | Middle-click / new-tab on cards | 1) Ctrl/Cmd+click a card (if card is a link/button) | Record actual: either opens detail in new tab correctly or is a plain button (no broken half-tab) |
| DESK-16 | P1 | Window minimise/secure-desktop return | 1) Minimise during music/video playback 2) Restore after 1 min | Playback continues/pauses sanely; position correct; no duplicated audio |

## 16. iPhone 13-specific suite — IP13

> Real iPhone 13, Safari + installed PWA (§23). Portrait is primary; landscape is a first-class layout (844×390), not an afterthought. Hold with one hand for touch-target checks.

| ID | Pri | Case | Steps | Expected (pass) |
|---|---|---|---|---|
| IP13-01 | P0 | Portrait layout, no h-overflow | 1) 390×844 portrait 2) Visit Home/Category(list+kanban)/Detail/Music/Settings + open every modal/drawer | Zero horizontal page scroll at 390px (§19 row); TopBar title+buttons fit; cards 1-col/shelf per design |
| IP13-02 | P0 | Notch / safe areas | 1) Portrait+landscape 2) Inspect TopBar, sticky detail bar, mini-player, bottom sheets, toasts | Content respects `safe-area-inset` (not under notch/Dynamic… iPhone 13 has notch; home-indicator area clear); sheet grab/handle & bottom CTAs tappable above home indicator |
| IP13-03 | P0 | Safari chrome show/hide | 1) Scroll long page up/down (address bar collapses) 2) Check TopBar/modal/player during collapse | Layout doesn't jump/clip (100dvh handling); sticky bars stay put; no content hidden behind Safari bottom bar |
| IP13-04 | P1 | Landscape layout (844×390) | 1) Rotate on Home, Category, Detail, theater (YT+JF), music | Reflows without reload; theater usable widescreen; modals compact-scrollable; rotating back restores portrait scroll approx. |
| IP13-05 | P0 | Touch targets ≥44px | 1) Audit: hamburger, search, stepper ±, card +1, rating stars, label ✕, player ⏮⏭✕, drawer items, TopBar icon btns | All primary targets ≥44×44pt (WCAG/iOS); inline text links exempt only if spacing prevents mis-taps — flag every miss as defect with screenshot+size |
| IP13-06 | P1 | Tap vs swipe disambiguation | 1) Swipe cards/rails horizontally 2) Tap card, +1, episode tile | Swipes scroll rails/kanban, taps activate; no accidental navigation during scroll; +1 tap never opens detail |
| IP13-07 | P1 | Long-press behaviour | 1) Long-press card/cover/link | No unwanted context menu/callout breaking flow (or copy-link only where sensible); app still tappable immediately after |
| IP13-08 | P0 | Keyboard & input zoom | 1) Focus every input (search, notes, Add/Edit fields, bulk textarea, YT paste) 2) Type, use return/dismiss | **No auto-zoom on focus** (inputs ≥16px <640px); keyboard doesn't permanently hide Save/Next; safe keyboard-dismiss path; autocorrect doesn't corrupt titles/IDs (manual fields behave) |
| IP13-09 | P1 | Spotlight on iPhone | 1) Open search, type, scroll results, tap result, Esc/X | Full-screen usable overlay; results list scrolls above keyboard; tap opens detail; close returns to prior page/scroll |
| IP13-10 | P1 | Kanban on iPhone | 1) Switch to Kanban 2) Scroll columns horizontally, move FX-01 via Move-to-section + try drag | KAN-03/KAN-05 pass one-handed; column picker/menu is bottom-sheet sized, ≥44px rows |
| IP13-11 | P1 | Detail on iPhone | 1) FX-01 detail: hero, sticky bar, episode grid, binge steppers, rating popover, notes | Grid tiles ≥44px; sticky bar Watch reachable thumb-zone; rating popover = bottom sheet, stars tappable, not clipped (DET-09 portal) |
| IP13-12 | P1 | Episode grid at 390px | 1) 24-ep grid, scroll, tap tiles | Tiles wrap neatly, numbers legible, watched state non-colour-only; no tile under sticky bar/home indicator |
| IP13-13 | P1 | Music mini-player on iPhone | 1) Play music, navigate, open Up Next (MUS-05/16), lock (MUS-10) | Mini-player sits above home indicator; Up Next sheet scrolls; dismiss (✕) not confused with swipe-down |
| IP13-14 | P1 | Home Customize drawer on iPhone | 1) Open Customize, toggle/reorder rails by touch, set cap segmented control, Reset, Done | Drawer = full-height/bottom sheet scrollable; reorder handles ≥44px; changes persist (HOME-08) |
| IP13-15 | P0 | Add/Edit modal on iPhone | 1) ADD-15 full flow by touch incl. lookup pick + manual YT paste | Lookup results tappable; section/rating selects expand as sheets; Save reachable with keyboard up (scroll into view) |
| IP13-16 | P1 | YouTube theater on iPhone | 1) YT-03/05/06 in portrait + landscape + fullscreen | Player controls unobscured; prev/next ≥44px; close ✕ reachable; fullscreen rotates correctly; return prompt (if any) dismissible |
| IP13-17 | P0 | Jellyfin theater on iPhone | 1) JF-03/04/11 portrait+landscape | Track menus open **outside** video frame (iOS native controls unobscured); HLS adaptive quality, no stalled spinner >10s on Wi-Fi |
| IP13-18 | P1 | Face ID / device lock during playback | 1) Play music+video, lock with Face ID device, unlock after 30s | Audio pauses per Media Session; unlock resumes UI at same place (position may have advanced only if playing) |
| IP13-19 | P1 | Low Power / cellular / thermal | 1) Low Power Mode ON: smoke + playback 2) 10-min video/music play on cellular | No feature gating surprises; playback continues (may buffer more); device warm but no crash/throttle-to-unusable; record battery %/10min |
| IP13-20 | P1 | iOS Larger Text / Bold / Reduce Transparency+Motion | 1) Set each OS a11y option (separate passes) 2) Smoke Home→Detail→Player | Layout holds at max text size (wraps/scrolls, key CTAs visible); glass fallback legible without blur; animations reduced without losing state feedback |
| IP13-21 | P1 | Ongoing-call / alarm interruption | 1) Music playing → incoming call → end 2) During video | Audio ducks/pauses; resume manual or per iOS norm; no doubled tracks |
| IP13-22 | P2 | Reachability / one-hand | 1) One-handed: open drawer, search, +1, close player | Core loop completable one-handed (may use Reachability); flag any top-corner-only critical action with no alternative |

## 17. iPad Gen 2-specific suite — IPAD

> Run IPAD-G2M rows as gate. `G2L` rows only for literal 2011 hardware / Air-2 viewport notes. Most cases also apply at IPAD-AIR2 768×1024 [marked AIR2 where expectation differs].

| ID | Pri | Case | Steps | Expected (pass) |
|---|---|---|---|---|
| IPAD-01 | P0 | Portrait layout (810×1080 G2M / 768×1024 AIR2) | 1) All views + all modals/drawers at portrait | No h-overflow at 810/768px; hamburger drawer (see IPAD-03); **not** a stretched iPhone layout — 2-col grids/shelves use width |
| IPAD-02 | P0 | Landscape layout (1080×810 / 1024×768) | 1) Rotate every view | Fixed sidebar at ≥1024 (G2M 1080 ✓; AIR2/G2L exactly 1024 ✓ boundary); content area widens; no stretched hero distortion |
| IPAD-03 | P0 | Breakpoint correctness 1024px | 1) Portrait→landscape→portrait on Home & Category 2) AIR2/G2L: confirm sidebar at exactly 1024 landscape | Sidebar↔drawer switch matches width every rotation; state (view, scroll, open player) preserved; no duplicate sidebar+drawer |
| IPAD-04 | P0 | Rotation mid-task | 1) Mid-Add-form typing, mid-playback, modal open, kanban drag-menu open → rotate each | Typed text/playback/modal survive rotation; keyboard repositions; no reload-to-Home |
| IPAD-05 | P1 | Split View (G2M modern iPadOS) | 1) Split 50/50 with another app 2) Use HiggsWatch half (~<1024) 3) Resize divider slowly across 1024 equiv. | Drawer mode in narrow half, sidebar when wide enough; h-overflow never; player/music keep working while other app focused |
| IPAD-06 | P1 | Slide Over + Stage Manager (if OS offers) | 1) Slide Over HiggsWatch narrow (≈320–400px) 2) Full smoke in that width | Degrades to phone-like single column usable; TopBar collapses to icons; modals full-width sheets; no clipped CTAs |
| IPAD-07 | P1 | Spotlight/search on iPad | 1) Open search portrait+landscape, external keyboard ⌘K if attached | Overlay centred/sheet per design; results 2-col if designed; keyboard shortcut parity on BT keyboard |
| IPAD-08 | P1 | Kanban touch (primary iPad kanban test) | 1) KAN-02/03/05 by finger at 810 & 1080 widths | Long-press drag **or** Move-menu works with large columns (~300px+); board h-scroll smooth; drop targets obvious |
| IPAD-09 | P1 | Pointer/trackpad/mouse (modern iPadOS) | 1) Hover cards/buttons; drag kanban with trackpad; right-click (two-finger) | Hover states mirror desktop; drag precise; context menu (if any) doesn't leak browser chrome menu over app controls |
| IPAD-10 | P1 | Home/Customize on iPad | 1) HOME-08 portrait (drawer) + landscape (sidebar closed via Customize btn) | Customize sheet/drawer usable both orientations; rail cards larger, ≥2 visible per rail in landscape |
| IPAD-11 | P1 | Detail + episode grid on iPad | 1) FX-01/FX-03 grids portrait+landscape | Grid uses width (more tiles/row landscape); sticky bar spans content width; rating popover anchored, not phone-sheet-clipped |
| IPAD-12 | P1 | Settings/Section manager on iPad | 1) SEC-01…08 by touch 2) Open icon/swatch pickers | Pickers ≥44px; section list scrolls; save/cancel thumb-reachable; portrait single-col, landscape may be 2-col but never clipped |
| IPAD-13 | P1 | External keyboard shortcuts | 1) Attach BT keyboard: ⌘K, Esc, Tab tour, `/` | Parity with DESK-05/06; hardware-keyboard focus rings visible |
| IPAD-14 | P0 | Video on iPad (YT+JF) | 1) JF-11/IP13-17 equivalents, fullscreen + Split-View-while-playing | Plays in Split View half; fullscreen rotates; track menus outside video; PiP/AirPlay if offered works or is gracefully absent |
| IPAD-15 | P1 | Music on iPad | 1) MUS-03/05/10 landscape+portrait, BT headphones connect/disconnect | Mini-player docked bottom full-width; Up Next panel roomy; lock-screen controls (G2M) correct |
| IPAD-16 | P2 | Apple Pencil (G2M/AIR2+) | 1) Tap/scroll/draw-in-notes with Pencil if available | Pencil acts as precise touch (no palm-reject bug, no hover-squiggle breaking scroll); **not** a gate if no Pencil available — mark N/A |
| IPAD-17 | P1 | G2L legacy smoke (literal iPad 2 only) | 1) Load app, Home, one Category, one Detail on iOS 9 Safari | Record exactly what renders/works; expected: degraded (old JS engine) — file as known-limitation with screenshots, **never** mark modern cases Pass by analogy. Repeat load test on AIR2 Safari for contrast |
| IPAD-18 | P1 | iPadOS text-size / display zoom | 1) Larger Text max; Display Zoom (More/Larger) if present 2) Smoke | Layout holds per IP13-20 at iPad sizes; sidebar/drawer breakpoint follows *effective* width |
| IPAD-19 | P2 | Device rotation lock / guided access | 1) Rotation-lock ON, use app 2) Guided Access session | App respects lock (no forced rotation); Guided Access single-app session usable, Home-gesture exit unaffected |
| IPAD-20 | P1 | Two-handed tasks | 1) Kanban drag with one finger while scrolling board with other (if drag supported) 2) Split keyboard undocked | No gesture conflicts; undocked keyboard dismissible; fat-finger mis-taps recoverable (Cancel/Undo everywhere destructive) |

## 18. Cross-device consistency — XDEV

> Use **one server** (desktop localhost = server host; mobile via Tailscale). Record propagation as “immediate (same tab) / after reload / after re-login-to-tailnet”.

| ID | Pri/Dev | Case | Steps | Expected (pass) |
|---|---|---|---|---|
| XDEV-01 | P0 | Edit on desktop → read on iPhone/iPad | 1) Desktop: +1 FX-01, rate, note, move section 2) Reload on IP13 + IPAD | Identical values; counts match; no stale-cache ghost after reload |
| XDEV-02 | P0 | Edit on iPhone → read on desktop/iPad | 1) iPhone: +1, watched-toggle movie, rating 2) Reload others | Same as XDEV-01 reverse direction |
| XDEV-03 | P1 | Per-device local prefs differ knowingly | 1) Set Kanban on iPhone, List on desktop for Anime; Light on iPad, Dark desktop 2) Reload each | View-mode stays per-device (localStorage); **theme**: server pref wins after bootstrap — record any flicker/mismatch and file if devices fight (expected documented behaviour, P2 if flicker only) |
| XDEV-04 | P1 | Simultaneous edit conflict | 1) Desktop + iPhone open same detail 2) Edit progress on both within seconds | Last-write-wins deterministically; loser sees updated value on reload/return; **no merged corruption** (progress is one of the two values, notes not interleaved-garbled) — record actual |
| XDEV-05 | P1 | Home layout/theme sync | 1) Change Customize + theme on iPad 2) Reload desktop+iPhone | Layout + theme follow server prefs on all (HOME-08/SET-02) |
| XDEV-06 | P1 | Playback link on one → watch on another | 1) Link YT on desktop detail 2) Watch from iPhone detail | Link + episode mapping identical; theater starts at same target ep |
| XDEV-07 | P2 | Music state across devices | 1) Play on iPhone 2) Open desktop (music enabled) | Desktop mini-player does **not** falsely claim iPhone track is playing locally; queue is per-device playback, library is shared — record actual |
| XDEV-08 | P1 | Stale PWA cache across deploy | 1) Deploy new binary (rebuild) 2) Reload phone PWA without clearing data | New UI assets load (no-cache `sw.js`/index), old SW updates; if stuck-old-UI occurs → PWA-06 procedure recovers, file as P1 |

## 19. Responsive visual matrix

For **each** cell: load page, screenshot, check: no h-overflow (`document.scrollingElement.scrollWidth ≤ innerWidth`), no clipped portal menu, images sharp/not stretched, text truncation intended. Mark ☐→☑ with date/initials in your run copy.

Viewports: `1920×1080 DSK-A` · `1440×900 DSK-B` · `1366×768 DSK-C` · `390×844 IP13-P` · `844×390 IP13-L` · `810×1080 IPAD-P` · `1080×810 IPAD-L` · `768×1024 AIR2/G2L-P` · `1024×768 AIR2/G2L-L` · `400×844 IPAD Split` · `320×568 SlideOver`

| Page / state | DSK-A | DSK-B | DSK-C | IP13-P | IP13-L | IPAD-P | IPAD-L | AIR2-P | AIR2-L | Split | SlideOver |
|---|---|---|---|---|---|---|---|---|---|---|---|
| Home (hero+rails) | ☐ | ☐ | ☐ | ☐ | ☐ | ☐ | ☐ | ☐ | ☐ | ☐ | ☐ |
| Category list | ☐ | ☐ | ☐ | ☐ | ☐ | ☐ | ☐ | ☐ | ☐ | ☐ | ☐ |
| Category kanban | ☐ | ☐ | ☐ | ☐ | ☐ | ☐ | ☐ | ☐ | ☐ | ☐ | ☐ |
| Filter rail open | ☐ | ☐ | ☐ | ☐ | ☐ | ☐ | ☐ | ☐ | ☐ | ☐ | ☐ |
| Detail (long/anime) | ☐ | ☐ | ☐ | ☐ | ☐ | ☐ | ☐ | ☐ | ☐ | ☐ | ☐ |
| Detail (manga / movie) | ☐ | ☐ | ☐ | ☐ | ☐ | ☐ | ☐ | ☐ | ☐ | ☐ | ☐ |
| EntryModal (Add) | ☐ | ☐ | ☐ | ☐ | ☐ | ☐ | ☐ | ☐ | ☐ | ☐ | ☐ |
| EntryModal (Edit+lookup results) | ☐ | ☐ | ☐ | ☐ | ☐ | ☐ | ☐ | ☐ | ☐ | ☐ | ☐ |
| Spotlight (with results) | ☐ | ☐ | ☐ | ☐ | ☐ | ☐ | ☐ | ☐ | ☐ | ☐ | ☐ |
| SectionManager | ☐ | ☐ | ☐ | ☐ | ☐ | ☐ | ☐ | ☐ | ☐ | ☐ | ☐ |
| Settings (each section) | ☐ | ☐ | ☐ | ☐ | ☐ | ☐ | ☐ | ☐ | ☐ | ☐ | ☐ |
| Rating popover | ☐ | ☐ | ☐ | ☐ | ☐ | ☐ | ☐ | ☐ | ☐ | ☐ | ☐ |
| Theater YT / JF (+track menu) | ☐ | ☐ | ☐ | ☐ | ☐ | ☐ | ☐ | ☐ | ☐ | ☐ | ☐ |
| Music + mini-player + Up Next | ☐ | ☐ | ☐ | ☐ | ☐ | ☐ | ☐ | ☐ | ☐ | ☐ | ☐ |
| Customize drawer | ☐ | ☐ | ☐ | ☐ | ☐ | ☐ | ☐ | ☐ | ☐ | ☐ | ☐ |
| Undo toast / HUD notice | ☐ | ☐ | ☐ | ☐ | ☐ | ☐ | ☐ | ☐ | ☐ | ☐ | ☐ |
| ConfirmDialog (delete/reset) | ☐ | ☐ | ☐ | ☐ | ☐ | ☐ | ☐ | ☐ | ☐ | ☐ | ☐ |

**Dark + Light:** run the matrix in Dark (gate), repeat IP13-P + IPAD-P + DSK-B in Light (check hero overlay, glass borders, primary-pill inversion SET-03).

---

## 20. Accessibility — A11Y

| ID | Pri/Dev | Case | Steps | Expected (pass) |
|---|---|---|---|---|
| A11Y-01 | P0 ALL | Contrast Dark & Light | 1) Sample body/secondary/label-3 text, badges, disabled states on photos (hero) 2) Light+Dark | Body text ≥4.5:1, large text ≥3:1, UI components ≥3:1 vs adjacent; hero text has shadow/backdrop ensuring legibility over any banner |
| A11Y-02 | P1 ALL | Screen reader names | 1) VoiceOver (iOS/iPadOS) + NVDA/VoiceOver desktop pass: sidebar, TopBar, cards, steppers, player, modals | Every icon button named (`aria-label`: e.g. “+1”, “Rate entry”, “Close theater”, “Toggle shuffle”); `aria-current/pressed` announced; cards announce title+progress |
| A11Y-03 | P0 IP13/IPAD | Target size (touch) | 1) Measure smallest targets (label ✕, stepper −/+, star, queue remove, chip ×) with on-screen ruler/screenshot | ≥44pt for all (see IP13-05); spacing ≥8pt between adjacent destructive targets |
| A11Y-04 | P1 ALL | Non-colour status | 1) Status badges, watched tiles, filter-active, playing track | Meaning carried by icon/text/shape too (✓/↻/⊘/dashed patterns per StatusBadge), never colour alone |
| A11Y-05 | P1 ALL | Keyboard-only core loop | 1) Desktop keyboard-only: Home→Category→Detail→+1→rate→Edit→Save→Delete-undo | Completable without mouse; focus never lost to body after modal close (returns to trigger) |
| A11Y-06 | P1 IP13/IPAD | VoiceOver modal behaviour | 1) Open rating/section/theater menus with VoiceOver on | Focus moves into menu, trapped while open, returns on close; bottom-sheet actions in reading order |
| A11Y-07 | P2 ALL | Reduce Motion | 1) OS Reduce Motion ON 2) Navigate, open modals/theater | Slide/spring animations reduced/disabled; content still appears; no essential info animation-only |
| A11Y-08 | P2 ALL | Reduce Transparency | 1) iOS Reduce Transparency 2) Glass sidebar/topbar/modals | Falls back to opaque surfaces, text contrast holds (see IP13-20) |
| A11Y-09 | P1 ALL | 200% zoom / Larger Text | 1) Desktop 200% + iOS max text 2) Core loop | No clipped controls, no 2D-scroll traps; scroll is single-axis per region |
| A11Y-10 | P2 DSK | Forced-colors (Windows HC) spot-check | 1) Windows High Contrast ON 2) Smoke | Content/borders remain discernible; focus visible (P2 — record, don't gate release alone) |
| A11Y-11 | P2 ALL | No native `<select>` | 1) Audit every dropdown (section, rating, sort, scanner, music) | All are `MonochromeSelect` portalised (consistent styling/keyboard); **zero** native select popups anywhere on any device |

## 21. Performance & resources — PERF

Budgets (WORKING §20): server RSS typically 10–20 MB (`MemoryHigh=32M/Max=45M` in sample unit); single SQLite conn. Measure, don’t eyeball, for PERF-04/05.

| ID | Pri/Dev | Case | Steps | Expected (pass) |
|---|---|---|---|---|
| PERF-01 | P1 ALL | Cold load time | 1) Cold cache load seeded DB on each device ×3, median | Splash→interactive snappy (internal target: <2.5s desktop LAN, <4s iPhone/iPad LAN); record numbers, flag >2× regression vs prior build |
| PERF-02 | P1 ALL | Scroll smoothness | 1) CAT-16 library, Home rails, music tracks (500 rows if fixture) 2) Fast fling scroll each | No visible jank/freezes; images fade in without layout pop; `backdrop-blur` glass doesn't tank scroll on iPhone 13 |
| PERF-03 | P1 ALL | Image behaviour | 1) Slow-3G throttled load of grid pages | Covers lazy-load; placeholders reserve space (no card-height jump); broken images → fallback (ERR-05) |
| PERF-04 | P0 DSK(server) | Server memory under load | 1) `systemctl --user show -p MemoryCurrent -p MemoryPeak` (or `/proc` RSS) during: bootstrap, scanner run, catalog Full Re-Index, JF sync, music scan | Peak stays within budget (~≤45M max in sample unit; typical 10–20M idle); no OOM kill; returns toward baseline after jobs (FreeOSMemory pacing) |
| PERF-05 | P1 DSK(server) | Concurrent device load | 1) 3 devices load+mutate simultaneously ×20 rounds | No timeouts/SQLITE_BUSY storms visible to users; single-conn design holds; errors (if any) are ERR-03 notices, not corruption |
| PERF-06 | P2 IP13/IPAD | Battery/thermal (playback) | 1) 15-min JF video + 15-min music sessions, record % | No abnormal drain (>~15%/15min video on Wi-Fi = flag); no thermal crash; picture/audio uninterrupted |
| PERF-07 | P2 ALL | Large-library bootstrap | 1) 1000-entry import (clone) 2) Bootstrap time + Home/Category render | Completes without timeout; UI responsive after load; file a perf note with numbers (not a hard gate at personal scale) |
| PERF-08 | P2 DSK | Build size sanity | 1) `./scripts/build.sh` 2) Binary + main/hls chunks sizes (`ls -lh`, dist listing) | Binary ~14MB class (flag >2× growth); hls.js remains lazy chunk (not in initial bundle — check network on first load: no hls fetch until JF play) |

## 22. Security & privacy — PRV

> Posture (WORKING §21): single-user, **no auth** — the tests below verify the *documented* posture holds (localhost/Tailscale-only expectation, secrets never leaked to browser, input validation), not that login exists.

| ID | Pri/Dev | Case | Steps | Expected (pass) |
|---|---|---|---|---|
| PRV-01 | P1 ALL | No-auth expectation documented in UX | 1) Fresh visit all devices 2) Check Settings/README links | No login wall; if exposed beyond trusted net the risk is the operator's — verify app copy/docs warn localhost/Tailscale (README security note); **never** expose test instance to public internet |
| PRV-02 | P1 DSK | Bind address | 1) Default start 2) `ss -tlnp` / connect via LAN IP | Binds `127.0.0.1:6021` only by default; phone access requires explicit Tailscale Serve (§5.3) |
| PRV-03 | P0 ALL | Jellyfin key never reaches browser | 1) Configure JF key 2) JF-03 play + devtools Network/Storage inspect + view-source | API key absent from page HTML/JS/network visible to browser (server-side proxy only); Settings shows only masked/hint (`apiKeyHint`) |
| PRV-04 | P0 ALL | Path traversal (music + HLS) | 1) MUS-09 + JF-12 probes via curl with encoded `../`, absolute paths | All rejected; server files/DB unreachable via API paths |
| PRV-05 | P1 DSK | DB/dir permissions | 1) Fresh start 2) `ls -ld ~/.local/share/higgswatch`, backup file perms | DB parent dir `0700`; backups inherit protected perms; warn in report if world-readable |
| PRV-06 | P0 ALL | XSS via titles/notes/labels/import | 1) Create FX-18 `<script>`/`<img onerror>` title+notes via UI and via crafted JSON import 2) View Home/Detail/Spotlight/exports | Rendered as inert text everywhere (React escaping + import validation); no script execution, no broken layout |
| PRV-07 | P1 ALL | Artwork host allow-list (runtime) | 1) Scanner/JF-Add&Link-produced art audit: list distinct cover/banner hosts in export | Only the 4 allow-listed CDNs (anilist/mangadex-covers/tmdb/fanart) or user-manual per ADD-09 rules; zero YT/JF thumbnail hosts |
| PRV-08 | P2 ALL | No telemetry | 1) Devtools/proxy watch during smoke (all optional services off) | No outbound calls except user-triggered providers/assets (fonts, covers); no analytics beacons |
| PRV-09 | P1 ALL | Malicious import (resource) | 1) Import JSON with 10k entries / deeply-nested / huge strings (clone DB) | Either imported within reason or rejected with message; server stays responsive/≤memory budget afterwards (PERF-04) |
| PRV-10 | P2 IP13/IPAD | Shared-device hygiene | 1) Leave PWA open, lock device, hand over 2) Check for credential prompts | No stored passwords exist to leak; note in report: anyone holding unlocked device + tailnet access has full library access (by-design, single-user) |

## 23. Browser compatibility & PWA — PWA

| ID | Pri/Dev | Case | Steps | Expected (pass) |
|---|---|---|---|---|
| PWA-01 | P0 IP13/IPAD | Add to Home Screen (iOS) | 1) Safari Share → Add to Home Screen 2) Launch from icon | HiggsWatch icon/name; launches standalone (no Safari chrome), correct start view (Home), theme correct |
| PWA-02 | P1 DSK | Install prompt (desktop Chrome/Edge) | 1) Look for install affordance (address-bar icon / menu Install) 2) Install in normal window | Installable (manifest 192+512+svg, standalone, theme/background #000); installed app launches standalone; Firefox desktop: record graceful non-install (P2) |
| PWA-03 | P1 ALL | Manifest/icons | 1) Devtools Application→Manifest (desktop) 2) iOS icon/launch visual | Name/short_name/start_url/display correct; icons crisp at all sizes, monochrome icon per design; no missing-icon placeholders |
| PWA-04 | P1 ALL | Service worker update | 1) Load v-old, deploy v-new binary, reload ×2 | New assets picked up (XDEV-08); hashed `/assets/*` immutable-safe; `sw.js` no-cache forces update check |
| PWA-05 | P2 ALL | Offline shell (record actual) | 1) Load, go offline, reload PWA | Record: shell-from-SW vs error screen — either is acceptable **only if** data is never mistaken as saved (mutations while offline follow ERR-01) |
| PWA-06 | P1 ALL | Stuck-old-version recovery | 1) Force stale SW (serve old build, then new) 2) User recovery path: hard-refresh / clear site data | Recovery procedure documented in defect if needed; no data loss from cache-clear (server DB is source of truth) |
| BRC-01 | P0 DSK | Chrome (DSK-A) full smoke | 1) §26 Smoke pack | All pass |
| BRC-02 | P0 DSK | Firefox (DSK-C) smoke | 1) §26 Smoke pack incl. DESK-12 | All pass (backdrop-filter/file APIs checked) |
| BRC-03 | P0 DSK-B | Safari macOS smoke | 1) §26 Smoke incl. JF HLS (hls.js path), backdrop-blur | All pass; note any Safari-only visual delta in §19 |
| BRC-04 | P2 DSK | Edge spot-check | 1) Load, navigate, play JF clip | Functions (Chromium parity expected) |
| BRC-05 | P1 IP13/IPAD | Safari iOS/iPadOS is the browser | 1) Full smoke in Safari tab **and** PWA (PWA-01) | Both pass; differences (chrome, install) only per IP13/IPAD cases |

---

## 24. Existing automated tests & API checks

### 24.1 Run first, every release (entry gate §4)
```bash
cd backend  && go vet ./... && go test -race ./...                 # 32 _test.go files (db, lookup, youtube, jellyfin, suwayomi, scanner, backup, music, api…)
cd frontend && npx tsc --noEmit && npm run build && npm run test:playback   # 69 assertions + unit tests: search.test.ts, storage.test.ts, id3.test.ts, offlineMusicZip.test.ts
curl -fsS http://127.0.0.1:6021/healthz
curl -fsS http://127.0.0.1:6021/api/v1/upstream/status
sqlite3 "file:$HOME/.local/share/higgswatch/higgswatch.db?mode=ro" "PRAGMA integrity_check;"
```
Existing coverage highlights to *rely on* (don’t re-manual-test what Go tests prove — spot-check via UI instead): migrations/seeding, fuzzy ranking + rate limiters, artwork validator, YouTube verify/distribute/waterfall, Jellyfin season mapping + HLS quality/traversal guards, Suwayomi GraphQL client + `sourceId == "0"` guard + image proxy + auto-link + laptop disk cache, PC upstream reachability caching, scanner review queue, music deduplication/ID3/path safety/Safari stream recovery, frontend playback targeting, manga reading rules, section ordering, and offline range/outbox helpers (69 assertions in `check-playback.ts`).

### 24.2 API spot-checks (curl, desktop; repeat key mutating ones via UI on mobile)
| # | Check | Expected |
|---|---|---|
| API-01 | `GET /healthz`, `GET /api/v1/bootstrap` | 200 `{"status":"ok"}`; bootstrap = entries+sections+subcats+prefs matching UI counts |
| API-02 | `POST /api/v1/media` (valid) → `GET /{id}` → `PATCH /{id}` → `DELETE /{id}` → `POST /media/undo-delete` | 201/200 chain; undo restores (DEL-01 via API) |
| API-03 | Invalid creates: bad category, bad rating, YT-thumbnail cover host, nonexistent sectionId | 4xx with message; nothing persisted (ADD-06/09 via API) |
| API-04 | `PUT /media/reorder`, sections/subcats reorder+CRUD | Transactional; reload UI order matches (CAT-08/KAN-04/SEC-04) |
| API-05 | `GET/POST /export|import`, `POST /reset` (clone DB only), `PATCH /preferences` | DAT-01…04/11 parity; reset only on clone |
| API-06 | Scanner: `GET status`, `POST run/stop`, review resolve | SCAN-01…05 parity; ambiguous→queue via API matches UI |
| API-07 | Backups: `GET`, `POST /run`, `PATCH config` keep-N=1…100 bounds | DAT-07/08 parity; out-of-range keep-N rejected/clamped per API |
| API-08 | Lookup: `GET /lookup?category=&q=` exact + `&fuzzy=1`; `/lookup/detail` | ADD-02…05 parity (§10 providers) |
| API-09 | Playback & Suwayomi: YT link/unlink/sync/preview/discover/catalog/candidates; JF config/test/search/sync/link/info/master.m3u8 segments; Suwayomi config/test/library/update-local/link/sync/chapters/pages/cover/cache; upstream status; music playlists/tracks paging/stream range | §9–11 parity; HLS/Suwayomi/music traversal & non-local `sourceId` probes rejected (PRV-04) |

### 24.3 Optional automation mapping (not in repo today — add only if adopting Playwright/Detox-style runs)
Suggested device descriptors for pre-checks (real-device sign-off still required, §3.2): Desktop Chrome 1920×1080 · **iPhone 13: viewport 390×844, `isMobile:true, hasTouch:true, deviceScaleFactor:3`, UA = Safari iOS** · **iPad: viewport 810×1080 (G2M portrait) + 1080×810 landscape, `hasTouch:true, deviceScaleFactor:2`** (and 768×1024 @2 for AIR2 profile). Map Smoke pack (§26) to specs; keep playback/PWA/file-picker cases manual (emulators can't prove them).

---

## 25. Exploratory charters (30–45 min each, charters — log findings as cases/defects)

| # | Charter | Focus / likely bugs |
|---|---|---|
| EXP-01 | “New user, empty app” (all devices) | First-run comprehension: empty Home, first Add by lookup vs manual, section creation order; dead-ends |
| EXP-02 | “Series marathon” | Multi-season anime: progress across seasons, rewatch after completion, related navigation, binge steppers at boundaries (total−1, total, unknown) |
| EXP-03 | “Wrong-artwork rescue” | Lookup picks wrong match → edit/pin/manual-art recovery; scanner review-queue rescue (SCAN-04/05) |
| EXP-04 | “Playlist archaeology” | Manual YT paste variants, dub/members-only/sparse playlists, pin vs auto-distribute surprises (YT-07…13) |
| EXP-05 | “Living-room Jellyfin” | Folder/split-cour/Specials mapping edge cases, unmatched Add&Link, subs/audio switching mid-episode |
| EXP-06 | “DJ session” | Music queueing/shuffle/seek/local+JF mixing, interruptions, lock-screen-only control for a full album |
| EXP-07 | “Fat-finger chaos” (iPhone) | Rapid taps, rotation mid-gesture, keyboard up + tap Save/Done, swipe-vs-tap wars on kanban/rails |
| EXP-08 | “Settings vandal” (clone DB) | Every toggle flipped in odd orders, invalid URLs/paths/keys, reset/import/delete cancellations at last second |
| EXP-09 | “Bad network tourist” | Throttle to slow-3G, kill server mid-save, airplane-mode toggles during playback/import/scanner |
| EXP-10 | “Accessibility-only pass” | VoiceOver-only and keyboard-only completion of Add→Watch→Complete→Rate loop (A11Y-02/05/06) |

---

## 26. Smoke & release packs

### 26.1 Smoke pack (~15 min/device — run on DSK-A, IP13, IPAD-G2M every build)
BOOT-01/02 · NAV-01…04 (+06 mobile) · HOME-01/02/07 · CAT-01…04 · DET-01/02/09 · ANI-02/03 · ADD-01/02/06 · DEL-01 · YT-03 · JF-03 (if enabled) · MUS-03 (if enabled) · SET-02 · DAT-01 · §19 IP13-P/IPAD-P row spot-check · ERR-01 quick (offline reload error screen). **Any P0 smoke failure = stop, fix, re-run smoke.**

### 26.2 Release pack (full)
All P0+P1 in §8–14 on DSK-A; §15 DESK on A+B+C; §16 IP13 complete; §17 IPAD-G2M complete (+AIR2 viewport rows if that hardware); §19 matrix Dark (+Light spot row); §20–23 complete; §24.1 green; §18 complete; P2/P3 on best-effort with filed defects. Exploratory EXP-01/02/07/09 minimum.

### 26.3 Per-device sign-off line (copy into release notes)
`Desktop DSK-A Chrome/Win <ver>: Smoke ☐ Full ☐ · iPhone 13 iOS <ver> Safari/PWA: Smoke ☐ Full ☐ · iPad <exact model> iPadOS <ver>: Smoke ☐ Full ☐ · Server build/commit: ______ · DB fixture: ______ · Date/tester: ______`

---

## Appendix A — Results sheet (copy per run; one row per case × device)

| Case ID | Pri | Desktop (browser/ver) | iPhone 13 (iOS/ver, Safari/PWA) | iPad (exact model/iPadOS) | Evidence (screenshot/log link) | Defect # |
|---|---|---|---|---|---|---|
| BOOT-01 | P0 |  |  |  |  |  |
| … *(paste all case IDs from §8–23)* | | | | | | |

## Appendix B — Device/environment capture (fill before testing)

| Field | Desktop | iPhone 13 | iPad Gen 2 |
|---|---|---|---|
| Exact model / OS build | | iPhone 13 / iOS ___ | (write exact: ________________) / iPadOS ___ |
| Browser + version (+PWA installed? Y/N) | | | |
| Display/CSS viewport actually reported (`innerWidth×innerHeight`, DPR) | | 390×844 expected | 810×1080 G2M / 768×1024 AIR2 expected |
| Server URL used (localhost/tailnet hostname) | 127.0.0.1:6021 | | |
| Network (Wi-Fi SSID type / cellular) | | | |
| Server build/commit + DB fixture (fresh/seeded/export file) | | ← same server for XDEV | |
| Optional services (JF ver, YT catalog date, music sources) | | | |

## Appendix C — Sample bulk-add / names fixture

`bulk-names-sample.txt` (for BULK-02; also usable round-trip via Export Names Only):
```
Attack on Titan
1. Fullmetal Alchemist: Brotherhood
- Vinland Saga
atack on titan
One Piece
One Piece
qqzzx-not-a-real-title-123
自動テスト
Cowboy Bebop
```
Expected handling: numbering/bullet stripped, duplicate One Piece deduped, typo line fuzzy-matched, nonsense offered as Add-as-typed, CJK row searched literally (BULK-04/05).

## Appendix D — Screenshot evidence naming

`<CaseID>_<Device>_<Orientation>_<Theme>_<yyyy-mm-dd>.png` e.g. `IP13-05_iPhone13_portrait_dark_2026-12-26.png`. Attach server-log excerpt + before/after counts for every P0/P1 defect (§3.3).

## Appendix E — Traceability to source docs

Feature truths in cases above derive from `docs/WORKING.md` §8–20 (API/flows/Suwayomi/offline/settings/invariants), §17 (frontend/design rules: portalised menus z-120, ≥16px inputs, ≥44px targets, no native select), §18 (steppers: anime +1/+3/+12, manga +1/+5/+10/+25/Catch Up; ratings Unrated…Cinema), §24 (existing automated suites + 390×844/1440×900 manual baselines), and component labels/`data-testid`s in `frontend/src/components/*` (e.g. `detail-watch-cta`, `episode-tile-*`, `bulk-find-matches-btn`). If WORKING.md and this suite disagree, WORKING.md + live behaviour win — file a doc defect.

## Appendix F — Known constraints (expected, not defects unless behaviour worsens)

- Single-user, no auth; protect DB/backups; Tailscale/trusted-net only (PRV-01/02).
- Whole-library bootstrap (fine at personal scale; PERF-07 is informational).
- YouTube = official-channel Method-A only (no search scraping) — YT-09 fallback links are the supported manual path.
- iOS: no `beforeinstallprompt` (use Share→Add to Home Screen, PWA-01); background-audio/video subject to iOS Media Session limits (MUS-10/15).
- Literal 2011 iPad (2nd gen) cannot run modern Safari web platform features reliably — IPAD-17 legacy classification (§2.2).
- Undo-delete is a short-lived in-memory toast (~6s, hover-paused desktop); durable recovery = JSON export / SQLite backups (DAT-01…09).
