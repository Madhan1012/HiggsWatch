/**
 * Lightweight logic checks for playback.ts (run: npm run test:playback).
 * No test runner required — plain assertions via tsx.
 */
import {
  clearPendingLaunch,
  completionPromptDue,
  embedErrorMessage,
  getSuwayomiCoverProxyUrl,
  getYouTubeMode,
  hasJellyfinSource,
  hasSuwayomiSource,
  hasYouTubeSource,
  isReturnPromptDue,
  matchesSourceAvailability,
  readPendingLaunch,
  recordExternalLaunch,
  resolvePlayback,
  targetEpisodeFor,
} from '../src/utils/playback';
import {
  chapterResumeKey,
  computeChapterReadOutcome,
  isChapterRead,
  partitionMangaChapters,
  selectContinueChapter,
  shouldAutoMoveToReading,
} from '../src/utils/mangaReading';
import {
  createEmptyState,
  getCategorySections,
  partitionCategorySectionTabs,
  reorderCategorySections,
} from '../src/services/storage';
import {
  computeNonLoweringProgress,
  filterChaptersByRange,
  mergeProgressOutboxRecord,
} from '../src/services/offlineManga';
import type { CategorySection, MediaEntry, MediaPart, PartChapter } from '../src/types/media';

let failures = 0;
function check(name: string, cond: boolean) {
  if (cond) {
    console.log(`ok - ${name}`);
  } else {
    failures++;
    console.error(`FAIL - ${name}`);
  }
}

function storageStub() {
  const m = new Map<string, string>();
  return {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, v),
    removeItem: (k: string) => void m.delete(k),
    clear: () => m.clear(),
  };
}

const local = storageStub();
const session = storageStub();
Object.defineProperty(globalThis, 'localStorage', { value: local, configurable: true });
Object.defineProperty(globalThis, 'sessionStorage', { value: session, configurable: true });

function setNavigator(ua: string, platform = 'MacIntel', maxTouchPoints = 0) {
  Object.defineProperty(globalThis, 'navigator', {
    value: { userAgent: ua, platform, maxTouchPoints },
    configurable: true,
  });
}

const part = {
  id: 'p1',
  label: 'Season 1',
  current: 2,
  total: 12,
  order: 0,
  youtubePlaylistId: 'PL1234567890abc',
  episodes: [
    { episodeNum: 3, youtubeVideoId: 'abcdefghijk', jellyfinEpisodeId: 'jfep3' },
  ],
} as MediaPart;

const entry = {
  id: 'e1',
  title: 'Test Show',
  category: 'anime',
  subcategory: 'Default',
  sectionId: 'anime-watching',
  isHome: false,
  isBanner: false,
  isRewatch: false,
  labels: [],
  rating: 'Unrated',
  streamUrl: 'https://example.com/watch',
  jellyfinItemId: 'jfseries1',
  parts: [part],
  relatedIds: [],
  createdAt: '',
  updatedAt: '',
} as MediaEntry;

// Target episode: current+1 on unfinished parts, E01 rewatch on 100%-completed parts (never overshoots past total_eps).
check('target current=2 -> 3', targetEpisodeFor(entry, part) === 3);
check('target completed 12/12 falls back to E01', targetEpisodeFor(entry, { ...part, current: 12 }) === 1);
check('target completed 24/24 falls back to E01 (never E25)', targetEpisodeFor(entry, { ...part, current: 24, total: 24 }) === 1);
check('target completed without total falls back to E01 using episodes', targetEpisodeFor(entry, { ...part, current: 3, total: null, episodes: [{ episodeNum: 3, youtubeVideoId: 'abcdefghijk' }] }) === 1);
check('target min 1', targetEpisodeFor(entry, { ...part, current: 0 }) === 1);
check('target movie null', targetEpisodeFor({ ...entry, category: 'movie' }, null) === null);

// Priority: Jellyfin disabled -> YouTube first (then custom); enabled -> Jellyfin first.
const disabled = resolvePlayback(entry, part, { enabled: false, internalUrl: 'http://127.0.0.1:8096' });
check('jellyfin disabled primary=youtube', disabled.primary?.kind === 'youtube');
check('jellyfin disabled sources exclude jellyfin', !disabled.sources.some((s) => s.kind === 'jellyfin'));
const enabled = resolvePlayback(entry, part, { enabled: true, internalUrl: 'http://127.0.0.1:8096' });
check('jellyfin enabled primary=jellyfin', enabled.primary?.kind === 'jellyfin');
check('jellyfin enabled keeps youtube secondary', enabled.sources.some((s) => s.kind === 'youtube'));
check(
  'youtube url carries playlist',
  disabled.primary?.url.includes('list=PL1234567890abc') === true
);

// Dual-source fallback: Jellyfin enabled but episode/series unlinked -> falls back to YouTube.
const ytOnlyEntry = { ...entry, jellyfinItemId: '' };
const ytOnlyPart = {
  ...part,
  episodes: [{ episodeNum: 3, youtubeVideoId: 'abcdefghijk' }],
};
const ytFallback = resolvePlayback(ytOnlyEntry, ytOnlyPart, {
  enabled: true,
  internalUrl: 'http://127.0.0.1:8096',
});
check('unlinked jellyfin falls back to youtube', ytFallback.primary?.kind === 'youtube');

// Movies: Jellyfin priority when enabled, excluded when disabled.
const movieEntry: MediaEntry = {
  ...entry,
  id: 'm1',
  category: 'movie',
  jellyfinItemId: 'jfmovie1',
  youtubeVideoId: 'mv123456789',
  parts: [],
};
const movieJfOn = resolvePlayback(movieEntry, null, {
  enabled: true,
  internalUrl: 'http://127.0.0.1:8096',
});
check('movie jellyfin on primary=jellyfin', movieJfOn.primary?.kind === 'jellyfin' && movieJfOn.primary.jellyfinItemId === 'jfmovie1');
const movieJfOff = resolvePlayback(movieEntry, null, {
  enabled: false,
  internalUrl: 'http://127.0.0.1:8096',
});
check('movie jellyfin off primary=youtube', movieJfOff.primary?.kind === 'youtube');
check('movie jellyfin off excludes jellyfin', !movieJfOff.sources.some((s) => s.kind === 'jellyfin'));

// iOS PWA default external vs desktop default inline; stored preference wins.
local.clear();
setNavigator('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15', 'iPhone', 5);
check('iOS default external', getYouTubeMode() === 'external');
setNavigator('Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/124.0', 'Linux x86_64', 0);
check('desktop default inline', getYouTubeMode() === 'inline');
local.setItem('higgswatch_yt_mode', 'external');
setNavigator('Mozilla/5.0 (X11; Linux x86_64) Chrome/124.0', 'Linux x86_64', 0);
check('stored external wins on desktop', getYouTubeMode() === 'external');
local.removeItem('higgswatch_yt_mode');

// Theater completion logic: >=90% or ENDED, only beyond current progress.
check('90% prompts', completionPromptDue({ ratio: 0.9, episodeNum: 5, currentProgress: 4 }));
check('89% no prompt', !completionPromptDue({ ratio: 0.89, episodeNum: 5, currentProgress: 4 }));
check('ENDED prompts', completionPromptDue({ ended: true, episodeNum: 5, currentProgress: 4 }));
check('already-watched ep no prompt', !completionPromptDue({ ended: true, episodeNum: 4, currentProgress: 4 }));
check('null ep no prompt', !completionPromptDue({ ratio: 1, episodeNum: null, currentProgress: 0 }));

// Embed error fallback messages.
check('error 100 fallback', embedErrorMessage(100).length > 0);
check('error 101 fallback', embedErrorMessage(101).length > 0);
check('error 150 fallback', embedErrorMessage(150).length > 0);
check('error 0 no fallback', embedErrorMessage(0) === '');

// External-launch return gating (>=5s) + pending launch storage round-trip.
const now = 1_700_000_100_000;
check('return due at 5s', isReturnPromptDue(now - 5000, now));
check('return not due at 4.9s', !isReturnPromptDue(now - 4900, now));
recordExternalLaunch({ mediaId: 'e1', partId: 'p1', episodeNum: 3, seasonNum: 1, label: 'S1 E03' });
const pending = readPendingLaunch();
check('pending launch stored', pending?.mediaId === 'e1' && pending?.episodeNum === 3);
clearPendingLaunch();
check('pending launch cleared on dismiss/mark', readPendingLaunch() === null);

// Source availability helpers (Jellyfin / YouTube / Neither quick filter).
const animeBoth = entry;
const animeJfSeasonOnly: MediaEntry = {
  ...entry,
  id: 'e-jf-s',
  jellyfinItemId: '',
  youtubeVideoId: '',
  parts: [{ id: 'p-jf', label: 'S1', current: 0, total: 12, order: 0, jellyfinSeasonId: 'jfseason1' }],
};
const animeJfEpOnly: MediaEntry = {
  ...entry,
  id: 'e-jf-e',
  jellyfinItemId: '',
  youtubeVideoId: '',
  parts: [
    {
      id: 'p-jfe',
      label: 'S1',
      current: 0,
      total: 12,
      order: 0,
      episodes: [{ episodeNum: 1, jellyfinEpisodeId: 'jfep1' }],
    },
  ],
};
const animeYtPlaylistOnly: MediaEntry = {
  ...entry,
  id: 'e-yt-p',
  jellyfinItemId: '',
  youtubeVideoId: '',
  parts: [{ id: 'p-yt', label: 'S1', current: 0, total: 12, order: 0, youtubePlaylistId: 'PLabc123' }],
};
const animeYtEpOnly: MediaEntry = {
  ...entry,
  id: 'e-yt-e',
  jellyfinItemId: '',
  youtubeVideoId: '',
  parts: [
    {
      id: 'p-yte',
      label: 'S1',
      current: 0,
      total: 12,
      order: 0,
      episodes: [{ episodeNum: 1, youtubeVideoId: 'vid12345678' }],
    },
  ],
};
const animeNeither: MediaEntry = {
  ...entry,
  id: 'e-none',
  jellyfinItemId: '',
  youtubeVideoId: '',
  streamUrl: 'https://example.com/custom',
  parts: [{ id: 'p-none', label: 'S1', current: 0, total: 12, order: 0 }],
};
const movieJfOnly: MediaEntry = { ...movieEntry, youtubeVideoId: '' };
const movieYtOnly: MediaEntry = { ...movieEntry, jellyfinItemId: '' };
const movieNeither: MediaEntry = { ...movieEntry, jellyfinItemId: '', youtubeVideoId: '' };

check('anime both has jellyfin & youtube', hasJellyfinSource(animeBoth) && hasYouTubeSource(animeBoth));
check('anime both goes to jellyfin only (not youtube or neither)',
  matchesSourceAvailability(animeBoth, 'all') &&
  matchesSourceAvailability(animeBoth, 'jellyfin') &&
  !matchesSourceAvailability(animeBoth, 'youtube') &&
  !matchesSourceAvailability(animeBoth, 'neither')
);
check('movie both goes to jellyfin only (not youtube or neither)',
  matchesSourceAvailability(movieEntry, 'all') &&
  matchesSourceAvailability(movieEntry, 'jellyfin') &&
  !matchesSourceAvailability(movieEntry, 'youtube') &&
  !matchesSourceAvailability(movieEntry, 'neither')
);
check('anime jellyfin season only matches jellyfin only',
  matchesSourceAvailability(animeJfSeasonOnly, 'jellyfin') &&
  !matchesSourceAvailability(animeJfSeasonOnly, 'youtube') &&
  !matchesSourceAvailability(animeJfSeasonOnly, 'neither')
);
check('anime jellyfin episode only matches jellyfin only',
  matchesSourceAvailability(animeJfEpOnly, 'jellyfin') &&
  !matchesSourceAvailability(animeJfEpOnly, 'youtube') &&
  !matchesSourceAvailability(animeJfEpOnly, 'neither')
);
check('anime youtube playlist only matches youtube only',
  !matchesSourceAvailability(animeYtPlaylistOnly, 'jellyfin') &&
  matchesSourceAvailability(animeYtPlaylistOnly, 'youtube') &&
  !matchesSourceAvailability(animeYtPlaylistOnly, 'neither')
);
check('anime youtube episode only matches youtube only',
  !matchesSourceAvailability(animeYtEpOnly, 'jellyfin') &&
  matchesSourceAvailability(animeYtEpOnly, 'youtube') &&
  !matchesSourceAvailability(animeYtEpOnly, 'neither')
);
check('anime neither (even with custom streamUrl) matches neither',
  !matchesSourceAvailability(animeNeither, 'jellyfin') &&
  !matchesSourceAvailability(animeNeither, 'youtube') &&
  matchesSourceAvailability(animeNeither, 'neither')
);
check('movie jellyfin only',
  matchesSourceAvailability(movieJfOnly, 'jellyfin') &&
  !matchesSourceAvailability(movieJfOnly, 'youtube') &&
  !matchesSourceAvailability(movieJfOnly, 'neither')
);
check('movie youtube only',
  !matchesSourceAvailability(movieYtOnly, 'jellyfin') &&
  matchesSourceAvailability(movieYtOnly, 'youtube') &&
  !matchesSourceAvailability(movieYtOnly, 'neither')
);
check('movie neither',
  !matchesSourceAvailability(movieNeither, 'jellyfin') &&
  !matchesSourceAvailability(movieNeither, 'youtube') &&
  matchesSourceAvailability(movieNeither, 'neither')
);

// Suwayomi Local Manga source & display-cover helpers.
const mangaLinked: MediaEntry = {
  ...entry,
  id: 'm-local-1',
  category: 'manga',
  parts: [
    {
      id: 'mp-1',
      label: 'Part 1',
      current: 5,
      total: null,
      order: 0,
      suwayomiLink: { mangaId: 3500, mangaUrl: 'Absolute Regression' },
    },
  ],
};
const mangaUnlinked: MediaEntry = {
  ...mangaLinked,
  id: 'm-unlinked-1',
  parts: [{ id: 'mp-2', label: 'Part 1', current: 5, total: null, order: 0 }],
};
check('manga linked reports hasSuwayomiSource', hasSuwayomiSource(mangaLinked));
check('manga unlinked does not report hasSuwayomiSource', !hasSuwayomiSource(mangaUnlinked));
check(
  'manga linked resolves Suwayomi cover proxy URL',
  getSuwayomiCoverProxyUrl(mangaLinked) === '/api/v1/suwayomi/manga/3500/cover'
);
check(
  'manga unlinked restores stored cover (empty proxy URL)',
  getSuwayomiCoverProxyUrl(mangaUnlinked) === ''
);

// Phase 4: Manga chapter sorting, read state, decimal/0/extra tracking, clamp, status move.
const sampleChapters: PartChapter[] = [
  { chapterId: 10, chapterNum: 12.5, title: 'Chapter 012.5 - Side', pageCount: 18, chapterUrl: 'Series/Chapter 012.5 - Side.cbz' },
  { chapterId: 11, chapterNum: -1, title: 'Special', pageCount: 10, chapterUrl: 'Series/Special.cbz' },
  { chapterId: 12, chapterNum: 2, title: 'Chapter 002', pageCount: 22, chapterUrl: 'Series/Chapter 002.cbz' },
  { chapterId: 13, chapterNum: 0, title: 'Chapter 000', pageCount: 6, chapterUrl: 'Series/Chapter 000.cbz' },
  { chapterId: 14, chapterNum: -1, title: 'Bonus', pageCount: 8, chapterUrl: 'Series/Bonus.cbz' },
  { chapterId: 15, chapterNum: 12, title: 'Chapter 012', pageCount: 20, chapterUrl: 'Series/Chapter 012.cbz' },
  { chapterId: 16, chapterNum: 1, title: 'Chapter 001', pageCount: 20, chapterUrl: 'Series/Chapter 001.cbz' },
];
const partitioned = partitionMangaChapters(sampleChapters);
check(
  'numbered chapters sort 0 first then decimals numerically',
  partitioned.numbered.map((c) => c.chapterNum).join(',') === '0,1,2,12,12.5'
);
check(
  'extras (-1) separated and sorted alphabetically by title',
  partitioned.extras.map((c) => c.title).join(',') === 'Bonus,Special'
);
check('chapter 0 is never auto-marked read even when currentEp=12', !isChapterRead(sampleChapters[3], 12));
check('unnumbered extra (-1) is never auto-marked read', !isChapterRead(sampleChapters[1], 12));
check('chapter 12 is marked read when currentEp=12', isChapterRead(sampleChapters[5], 12));
check('decimal chapter 12.5 is unread at currentEp=12 and read at 12.5',
  !isChapterRead(sampleChapters[0], 12) && isChapterRead(sampleChapters[0], 12.5)
);

// Continue target picks next unread (12.5 after 12).
const nextCont = selectContinueChapter('mp-1', sampleChapters, 12, null);
check('continue picks decimal 12.5 after current=12', nextCont?.chapterNum === 12.5);

// Resume key uses filename, not chapter_id or chapter_num.
check(
  'resume key stable across chapterId changes',
  chapterResumeKey('mp-1', { title: 'Chapter 012.5 - Side', chapterUrl: 'Series/Chapter 012.5 - Side.cbz' }) ===
    'mp-1::chapter 012.5 - side.cbz'
);

// Tracking outcomes:
const ch0Out = computeChapterReadOutcome({ chapterNum: 0, currentEp: 5, totalEps: 20, isRewatch: false });
check('chapter 0 never changes progress', !ch0Out.shouldUpdate && ch0Out.nextCurrent === 5 && !ch0Out.askCompleted);

const extraOut = computeChapterReadOutcome({ chapterNum: -1, currentEp: 5, totalEps: 20, isRewatch: false });
check('unnumbered extra (-1) never changes progress', !extraOut.shouldUpdate && extraOut.nextCurrent === 5);

const rereadOut = computeChapterReadOutcome({ chapterNum: 2, currentEp: 12, totalEps: 20, isRewatch: false });
check('reread of earlier chapter never lowers progress', !rereadOut.shouldUpdate && rereadOut.nextCurrent === 12);

const decOut = computeChapterReadOutcome({ chapterNum: 12.5, currentEp: 12, totalEps: null, isRewatch: false });
check(
  'decimal chapter advances ongoing series without asking Completed',
  decOut.shouldUpdate && decOut.nextCurrent === 12.5 && !decOut.exceededTotal && !decOut.askCompleted
);

const exactTotalOut = computeChapterReadOutcome({ chapterNum: 20, currentEp: 19, totalEps: 20, isRewatch: false });
check(
  'reaching known total asks about Completed',
  exactTotalOut.shouldUpdate && exactTotalOut.nextCurrent === 20 && exactTotalOut.askCompleted && !exactTotalOut.exceededTotal
);

const exceedTotalOut = computeChapterReadOutcome({ chapterNum: 22, currentEp: 19, totalEps: 20, isRewatch: false });
check(
  'exceeding total clamps to total and flags notice',
  exceedTotalOut.shouldUpdate && exceedTotalOut.nextCurrent === 20 && exceedTotalOut.exceededTotal && exceedTotalOut.askCompleted
);

const mangaSecs: CategorySection[] = [
  { id: 'manga-to-read', category: 'manga', name: 'To Read', icon: 'bookmark', color: 'gray', order: 0, quickSlot: 'to_watch' },
  { id: 'manga-reading', category: 'manga', name: 'Reading', icon: 'book', color: 'blue', order: 1, quickSlot: 'watching' },
  { id: 'manga-completed', category: 'manga', name: 'Completed', icon: 'check', color: 'green', order: 2 },
];
check(
  'first open moves To Read -> Reading',
  shouldAutoMoveToReading({ category: 'manga', sectionId: 'manga-to-read', isRewatch: false }, mangaSecs) === 'manga-reading'
);
check(
  'opening already-Reading or Completed manga does not auto-move',
  shouldAutoMoveToReading({ category: 'manga', sectionId: 'manga-reading', isRewatch: false }, mangaSecs) === null &&
    shouldAutoMoveToReading({ category: 'manga', sectionId: 'manga-completed', isRewatch: false }, mangaSecs) === null
);

// Section ordering across Anime, Manga, Movies (List tabs + Board columns).
{
  const base = createEmptyState();
  const customAnime = ['anime-completed', 'anime-watching', 'anime-on-hold', 'anime-to-watch', 'anime-rewatch', 'anime-dropped', 'anime-bitter'];
  const next = reorderCategorySections(base, 'anime', customAnime);
  const ordered = getCategorySections(next, 'anime');
  const tabs = partitionCategorySectionTabs(ordered, 3);
  check('reordered anime board sections follow saved order', ordered.map((s) => s.id).join(',') === customAnime.join(','));
  check('reordered anime list primary tabs follow saved order', tabs.primary.map((s) => s.id).join(',') === 'anime-completed,anime-watching,anime-on-hold');
  check('reordered anime list overflow tabs follow saved order', tabs.overflow.map((s) => s.id).join(',') === 'anime-to-watch,anime-rewatch,anime-dropped,anime-bitter');
}

// Phase 2 offline manga helpers: range filtering (incl. decimals), outbox dedupe, non-lowering progress.
{
  const sampleChapters = [
    { chapterId: 1, chapterNum: -1 },
    { chapterId: 2, chapterNum: 19 },
    { chapterId: 3, chapterNum: 20 },
    { chapterId: 4, chapterNum: 24.5 },
    { chapterId: 5, chapterNum: 30 },
    { chapterId: 6, chapterNum: 31 },
  ];
  const ranged = filterChaptersByRange(sampleChapters, 'range', 20, 30);
  check(
    'offline manga range filter includes decimal 24.5 and excludes extras & out-of-range',
    ranged.map((c) => c.chapterNum).join(',') === '20,24.5,30'
  );
  const all = filterChaptersByRange(sampleChapters, 'all');
  check('offline manga all scope includes all chapters', all.length === 6);

  check(
    'offline progress never lowers currentEp',
    computeNonLoweringProgress(18, 12) === 18 && computeNonLoweringProgress(18, 22.5) === 22.5
  );

  const m1 = mergeProgressOutboxRecord(null, {
    partId: 'p1',
    chapterNum: 14,
    updatedAt: '2026-12-31T10:00:00Z',
  });
  const m2 = mergeProgressOutboxRecord(m1, {
    partId: 'p1',
    chapterNum: 11,
    updatedAt: '2026-12-31T10:05:00Z',
  });
  const m3 = mergeProgressOutboxRecord(m2, {
    partId: 'p1',
    chapterNum: 19.5,
    updatedAt: '2026-12-31T10:10:00Z',
  });
  check(
    'progress outbox deduplicates by partId keeping max(currentEp, chapterNum)',
    m2.chapterNum === 14 && m3.chapterNum === 19.5 && m3.updatedAt === '2026-12-31T10:10:00Z'
  );
}

if (failures > 0) {
  console.error(`${failures} playback logic check(s) FAILED`);
  process.exit(1);
}
console.log('All playback logic checks passed.');
