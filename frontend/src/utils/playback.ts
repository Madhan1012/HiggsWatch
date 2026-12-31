import type {
  JellyfinConfigLike,
  MediaEntry,
  MediaPart,
  PartEpisode,
} from '../types/media';

export type PlaybackSourceKind = 'jellyfin' | 'youtube' | 'custom';

export type SourceAvailabilityFilter = 'all' | 'jellyfin' | 'youtube' | 'neither';

export function hasJellyfinSource(entry: MediaEntry): boolean {
  if (entry.jellyfinItemId?.trim()) return true;
  return entry.parts.some(
    (p) =>
      Boolean(p.jellyfinSeasonId?.trim()) ||
      Boolean(p.episodes?.some((ep) => Boolean(ep.jellyfinEpisodeId?.trim())))
  );
}

export function hasYouTubeSource(entry: MediaEntry): boolean {
  if (entry.youtubeVideoId?.trim()) return true;
  return entry.parts.some(
    (p) =>
      Boolean(p.youtubePlaylistId?.trim()) ||
      Boolean(p.episodes?.some((ep) => Boolean(ep.youtubeVideoId?.trim())))
  );
}

export function hasSuwayomiSource(entry: Pick<MediaEntry, 'category' | 'parts'>): boolean {
  if (entry.category !== 'manga') return false;
  return entry.parts.some((p) => Boolean(p.suwayomiLink && p.suwayomiLink.mangaId > 0));
}

export function getSuwayomiCoverProxyUrl(
  entry: Pick<MediaEntry, 'category' | 'parts'>
): string {
  if (entry.category !== 'manga' || !entry.parts?.length) return '';
  const ordered = [...entry.parts].sort((a, b) => a.order - b.order);
  const linked = ordered.find((p) => p.suwayomiLink && p.suwayomiLink.mangaId > 0);
  if (!linked?.suwayomiLink) return '';
  return `/api/v1/suwayomi/manga/${linked.suwayomiLink.mangaId}/cover`;
}

export function matchesSourceAvailability(
  entry: MediaEntry,
  filter: SourceAvailabilityFilter
): boolean {
  if (filter === 'all') return true;
  const jf = hasJellyfinSource(entry);
  const yt = hasYouTubeSource(entry);
  if (filter === 'jellyfin') return jf;
  if (filter === 'youtube') return yt && !jf;
  return !jf && !yt;
}

export interface PlaybackSource {
  kind: PlaybackSourceKind;
  label: string;
  url: string;
  videoId?: string;
  playlistId?: string;
  jellyfinItemId?: string;
}

export interface ResolvedPlayback {
  targetEpisode: number | null;
  seasonNum: number | null;
  part: MediaPart | null;
  episode: PartEpisode | undefined;
  sources: PlaybackSource[];
  primary: PlaybackSource | null;
}

export type YouTubeMode = 'inline' | 'external';

const YT_MODE_KEY = 'higgswatch_yt_mode';
const PENDING_LAUNCH_KEY = 'higgswatch_pending_launch';

export interface PendingLaunch {
  mediaId: string;
  partId?: string;
  episodeNum?: number | null;
  seasonNum?: number | null;
  label: string;
  launchedAt: number;
}

export function isIOSLike(): boolean {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent || '';
  const standalone = (navigator as unknown as { standalone?: boolean }).standalone === true;
  return (
    standalone ||
    /iPad|iPhone|iPod/.test(ua) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
  );
}

export function getYouTubeMode(): YouTubeMode {
  try {
    const v = localStorage.getItem(YT_MODE_KEY);
    if (v === 'inline' || v === 'external') return v;
  } catch {
    // ignore storage errors
  }
  return isIOSLike() ? 'external' : 'inline';
}

export function setYouTubeMode(mode: YouTubeMode): void {
  try {
    localStorage.setItem(YT_MODE_KEY, mode);
  } catch {
    // ignore
  }
}

export function recordExternalLaunch(payload: Omit<PendingLaunch, 'launchedAt'>): void {
  try {
    const entry: PendingLaunch = { ...payload, launchedAt: Date.now() };
    sessionStorage.setItem(PENDING_LAUNCH_KEY, JSON.stringify(entry));
  } catch {
    // ignore
  }
}

export function readPendingLaunch(): PendingLaunch | null {
  try {
    const raw = sessionStorage.getItem(PENDING_LAUNCH_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as PendingLaunch;
    if (!parsed || typeof parsed.mediaId !== 'string') return null;
    return parsed;
  } catch {
    return null;
  }
}

export function clearPendingLaunch(): void {
  try {
    sessionStorage.removeItem(PENDING_LAUNCH_KEY);
  } catch {
    // ignore
  }
}

function jellyfinBase(config: JellyfinConfigLike | null | undefined): string {
  const raw = (config?.publicUrl || config?.internalUrl || 'http://127.0.0.1:8096').replace(/\/$/, '');
  return raw;
}

export function jellyfinDeepLink(
  config: JellyfinConfigLike | null | undefined,
  itemId: string
): string {
  const base = jellyfinBase(config);
  const serverId = config?.serverId ? `&serverId=${encodeURIComponent(config.serverId)}` : '';
  return `${base}/web/#/details?id=${encodeURIComponent(itemId)}${serverId}`;
}

export function youtubeWatchUrl(videoId: string, playlistId?: string): string {
  return `https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}${
    playlistId ? `&list=${encodeURIComponent(playlistId)}` : ''
  }`;
}

export function targetEpisodeFor(entry: MediaEntry, part: MediaPart | null): number | null {
  if (entry.category === 'movie') return null;
  if (!part) return 1;
  const current = Math.floor(part.current || 0);
  const maxEp =
    part.total && part.total > 0
      ? part.total
      : part.episodes && part.episodes.length > 0
      ? Math.max(...part.episodes.map((e) => e.episodeNum))
      : 0;
  // On 100%-completed parts, never overshoot past total_eps (e.g. S1 E25 on 24/24);
  // fall back to E01 for rewatch.
  if (maxEp > 0 && current >= maxEp) {
    return 1;
  }
  return Math.max(1, current + 1);
}

export function resolvePlaybackForEpisode(
  entry: MediaEntry,
  part: MediaPart | null,
  episodeNum: number | null,
  config: JellyfinConfigLike | null | undefined
): ResolvedPlayback {
  const seasonNum = part ? (part.order ?? 0) + 1 : null;
  const episode =
    part && episodeNum !== null
      ? part.episodes?.find((e) => e.episodeNum === episodeNum)
      : undefined;
  const sources: PlaybackSource[] = [];

  // 1) Local Jellyfin (playable episode ID wins, then season, then series/movie).
  const jellyfinTargetId =
    episode?.jellyfinEpisodeId || part?.jellyfinSeasonId || entry.jellyfinItemId || '';
  if (config?.enabled && jellyfinTargetId) {
    sources.push({
      kind: 'jellyfin',
      label: 'Jellyfin',
      url: jellyfinDeepLink(config, jellyfinTargetId),
      jellyfinItemId: jellyfinTargetId,
    });
  }

  // 2) Linked official YouTube episode (or playlist / standalone movie video).
  const videoId = episode?.youtubeVideoId || entry.youtubeVideoId || '';
  const playlistId = part?.youtubePlaylistId || '';
  if (videoId) {
    sources.push({
      kind: 'youtube',
      label: 'YouTube',
      url: youtubeWatchUrl(videoId, playlistId || undefined),
      videoId,
      playlistId: playlistId || undefined,
    });
  } else if (playlistId) {
    sources.push({
      kind: 'youtube',
      label: 'YouTube',
      url: `https://www.youtube.com/playlist?list=${encodeURIComponent(playlistId)}`,
      playlistId,
    });
  }

  // 3) Custom stream URL fallback (part URL takes precedence over entry URL).
  const customUrl = part?.streamUrl || entry.streamUrl || '';
  if (customUrl) {
    sources.push({ kind: 'custom', label: 'Stream', url: customUrl });
  }

  return {
    targetEpisode: episodeNum,
    seasonNum,
    part,
    episode,
    sources,
    primary: sources[0] ?? null,
  };
}

export function resolvePlayback(
  entry: MediaEntry,
  part: MediaPart | null,
  config: JellyfinConfigLike | null | undefined
): ResolvedPlayback {
  return resolvePlaybackForEpisode(entry, part, targetEpisodeFor(entry, part), config);
}

export function formatEpisodeLabel(seasonNum: number | null, episodeNum: number | null): string {
  if (seasonNum !== null && episodeNum !== null) {
    return `S${seasonNum} E${String(episodeNum).padStart(2, '0')}`;
  }
  return '';
}


export interface CompletionInput {
  ratio?: number;
  ended?: boolean;
  episodeNum: number | null;
  currentProgress: number;
}

/** True when an episode should prompt "mark watched" (>=90% watched or ENDED, beyond current progress). */
export function completionPromptDue(input: CompletionInput): boolean {
  if (input.episodeNum === null) return false;
  if (input.episodeNum <= input.currentProgress) return false;
  return input.ended === true || (input.ratio ?? 0) >= 0.9;
}

/** Monochrome fallback copy for YouTube embed errors 100/101/150 ("" for non-fallback codes). */
export function embedErrorMessage(code: number | undefined): string {
  if (code === 100 || code === 101 || code === 150) {
    return 'This channel disabled embedded playback for this episode.';
  }
  return '';
}

/** True when returning from an external launch is old enough to prompt (>=5s by default). */
export function isReturnPromptDue(launchedAt: number, now: number, minMs = 5000): boolean {
  return launchedAt > 0 && now - launchedAt >= minMs;
}
