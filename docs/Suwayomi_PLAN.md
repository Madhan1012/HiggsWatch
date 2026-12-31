# HiggsWatch × Suwayomi Local Library: Implementation Plan (v1)

## Instructions for the coding agent
- Read `docs/WORKING.md` first. Follow its conventions and data-safety invariants.
- Do one phase per commit. Run the checks before moving on.
- Suwayomi details here are **assumptions until Phase 0 confirms them**. If one is wrong, stop and report it.
- Back up the live DB before any migration. Develop against a copy.

## Decisions
| Topic | Decision |
|---|---|
| Source | Suwayomi **Local Source only** (`sourceId == "0"`) |
| Host | Same computer, `http://127.0.0.1:4567`, no login |
| Files | `<local root>/<Series>/Chapter 001.cbz` or `Chapter 001 - Title.cbz` |
| Reader | Webtoon strip **and** right-to-left paged, equally important |
| Matching | Suggest, user confirms. Unmatched series get **Add & Link** |
| Local indication | Card badge, filter, detail page |
| Read | Automatic on last page, with Undo |
| Status | To Read → Reading automatically. Completed asks first |
| Progress | HiggsWatch only. No push or history import |
| Updates | On opening a series, plus a Refresh button |
| Poster | Suwayomi cover if available, else the HiggsWatch/AniList cover |
| Devices | Desktop, and iPhone 13 (390×844) as Home Screen app over Tailscale |

**Not in v1:** online search, extension downloads, auth modes, scheduled scans, offline reading on the phone.

## Rules that must not break
1. Every chapter list and page request checks that the manga's `sourceId` is `"0"`, in one shared function.
2. The browser sends only integer IDs, never URLs or file paths.
3. Never write Suwayomi URLs into `cover_url` or `banner_url`.
4. Sync never changes title, artwork, notes, `current_ep`, `total_eps` or `latest_chapter`. Only reading actions change progress.
5. A failed or unreachable Suwayomi never deletes stored links or chapters.

## Phase 0: Confirm Suwayomi behaviour
Set Suwayomi's `server.localSourcePath` to the manga root (the folder that contains the series folders). Then, with 2–3 series, record real responses for:
- `fetchSourceManga(source: "0")`, including paging
- `fetchChapters(input: {mangaId})` after adding and after removing a file
- `fetchChapterPages(input: {chapterId})`
- the thumbnail endpoint, with and without `cover.jpg` in the series folder

Also test `Chapter 000.cbz`, `Bonus.cbz`, `Prologue.cbz` and `Special.cbz` (unnumbered names are expected to return `-1`). Without `cover.jpg`, check whether Suwayomi writes one into the series folder from the lowest-sorted chapter.

**Check:** `chapterNumber` is correct for both naming styles, including a decimal such as `012.5`. Page URLs are relative `/api/v1/...` paths. Files use `.cbz` (the brief said `.cbx` once, assumed a typo).

## Phase 1: Database and client
- `backend/migrations/009_suwayomi_local.sql` (additive):
  - `part_suwayomi_links`: `part_id` (PK, FK, cascade), `manga_id`, `manga_url` (folder key, used to re-match if IDs change).
  - `part_chapters`: `part_id` (FK, cascade), `chapter_id`, `chapter_num REAL`, `title`, `page_count`. Unique on (`part_id`, `chapter_id`).
- Preferences: `suwayomi_enabled` (default off), `suwayomi_url`.
- `backend/internal/suwayomi/`: typed GraphQL client with timeouts.
- `backend/internal/service/suwayomi.go`: link, unlink, sync.
- Include links in JSON export/import. Chapters are rebuilt by sync.

**Check:** migration works on a copy of the real DB; decimals sort numerically.

## Phase 2: API and image proxy
| Route | Purpose |
|---|---|
| `GET`/`PATCH /api/v1/suwayomi/config`, `POST …/test` | Settings |
| `GET …/suwayomi/library` | Local series, link state, suggested matches |
| `POST`/`DELETE /api/v1/parts/{id}/suwayomi` | Link or unlink |
| `POST /api/v1/parts/{id}/suwayomi/sync` | Refresh chapters |
| `GET /api/v1/parts/{id}/chapters` | Chapter list |
| `GET …/suwayomi/chapters/{id}/pages[/{index}]` | Page count, page image |
| `GET …/suwayomi/manga/{id}/cover` | Cover image |

Proxy requirements:
- Accept only upstream paths under `/api/v1/`, with no traversal, host or scheme.
- Strip the `updateProgress` query flag.
- Allow only JPEG, PNG, WebP, AVIF and GIF. Send `nosniff`.
- Stream the body; never buffer a whole page. Limit to 6 concurrent requests, and `select` on `r.Context().Done()` while waiting for a slot.
- 25 MiB per page. If `resp.ContentLength > 25<<20`, return an error before writing headers. If it is `-1`, copy through `io.LimitReader(resp.Body, 25<<20+1)` and `panic(http.ErrAbortHandler)` if the extra byte is read. Panic recovery must pass this panic through.
- Cache `chapterId -> []pagePath` for at most 8 chapters. Run the shared `sourceId == "0"` guard when filling the cache, not on every cache hit. Clear the cache on sync, unlink and URL change.

**Check:** tests for traversal, wrong MIME type, oversize with and without `Content-Length`, cancelled waiting requests and a non-local `sourceId` (403). In Safari, an aborted page must show as failed, not half drawn.

## Phase 3: Linking and local indication
- Settings: a Suwayomi card with enable, URL, Test and **Local Library**.
- Local Library lists each series as *Linked*, *Suggested match* (Confirm / Choose other) or *Not in HiggsWatch* (**Add & Link**).
- Suggest matches from title and alternate titles. Never link without a tap.
- Add & Link uses the existing AniList/MangaDex lookup. Manual add still works if there is no result.
- Show a **Local** badge on manga cards, a **Local only** filter, and a Local chip on the detail page.
- Poster order, applied at display time: Suwayomi cover → existing `cover_url` → placeholder. If the proxy image fails, fall back. Nothing stored is overwritten. An auto-generated Suwayomi cover counts as available and cannot be told apart through the thumbnail, so add your own `cover.jpg` to a series folder to control it.

**Check:** unlinking restores the previous poster and keeps progress.

## Phase 4: Detail page and tracking
- Chapter list with read state (`chapter_num > 0 && chapter_num <= current_ep`), **Continue** and **Refresh**.
- Chapter `0` and unnumbered (`-1`) chapters are never auto-marked read and never change progress. List `0` first and unnumbered ones under **Extras**, sorted by name.
- Opening a linked series syncs it. New files appear; removed files disappear only after a successful sync.
- On the last page becoming visible: for chapters above 0, set `current_ep = max(current_ep, chapter_num)` once, and show Undo. Undo restores the previous value.
- Opening an earlier chapter never lowers progress.
- First open moves To Read → Reading.
- Ask about Completed only when `total_eps` is known and reached. Running out of local files is not completion.
- If a chapter number exceeds `total_eps`, keep the existing clamp and show a notice.
- Assume continuous numbering. If it restarts per season, each season needs its own folder linked to its own part.

**Check:** reread, decimal chapter, chapter 0, unnumbered extra, Undo, ongoing series with unknown total.

## Phase 5: Reader (`frontend/src/components/MangaReader.tsx`)
Shared:
- Full screen, above app menus and bars. Tap toggles controls.
- Mode switch: **Strip** or **Paged RTL**, remembered per series.
- Previous/next chapter, page indicator, retry for failed pages.
- Save chapter and page in `localStorage` as you read, keyed by `partId` plus the chapter's filename or title (not `chapter_id` or `chapter_num`), and resume there.
- Load only nearby pages. Keep placeholder height when unloading.
- A chapter counts as read only after real page views, not from preloading.

Strip: no gaps between images.

Paged RTL: swipe left-to-right or tap the left zone for next; tap the right zone or swipe right-to-left for previous. Fit page to screen. Ignore swipes that start within 28px of the left edge (`touchstart.clientX < 28`), but keep the tap zone active there. This does not disable the iOS back gesture.

iPhone 13: full-width strip, safe-area padding, pinch zoom, survives rotation and backgrounding, 44px touch targets, no swipe conflict with the iOS back gesture.

Desktop: centred strip with a width slider (450–1200px), `←` next and `→` previous in RTL, `Space` to advance, `Esc` to close.

Confirm `sw.js` does not cache `/api/` responses.

**Check:** a 60+ page chapter in both modes on a real iPhone 13 and on desktop.

## Phase 6: Release checks
```bash
cd backend && go vet ./... && go test -race ./...
cd frontend && npx tsc --noEmit && npm run build && npm run test:playback
```
- Memory stays under `MemoryMax=45M` while scrolling a long chapter.
- Stop Suwayomi: a clear error appears, and links, chapters and progress remain.
- Progress, notes and stored artwork are unchanged after repeated syncs.

## Later (do not build now)
**Search online with Suwayomi** on the Manga page. It will need its own routes and an explicit online permission. Do not loosen the v1 local-only check to add it.
