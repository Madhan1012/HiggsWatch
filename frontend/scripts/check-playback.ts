/**
 * Lightweight logic checks for playback.ts (run: npm run test:playback).
 * No test runner required — plain assertions via tsx.
 */
import {
  clearPendingLaunch,
  completionPromptDue,
  embedErrorMessage,
  getYouTubeMode,
  isReturnPromptDue,
  readPendingLaunch,
  recordExternalLaunch,
  resolvePlayback,
  targetEpisodeFor,
} from '../src/utils/playback';
import type { MediaEntry, MediaPart } from '../src/types/media';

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

if (failures > 0) {
  console.error(`${failures} playback logic check(s) FAILED`);
  process.exit(1);
}
console.log('All playback logic checks passed.');
