import React, { useMemo, useState } from 'react';
import { Check, Play } from 'lucide-react';
import type { MediaPart, PartEpisode } from '../types/media';

interface AnimeEpisodeGridProps {
  part: MediaPart;
  seriesTitle?: string;
  jellyfinEnabled?: boolean;
  onPlayEpisode: (episodeNum: number, ep?: PartEpisode) => void;
  onJumpToEpisode: (episodeNum: number) => void;
}

function cleanEpisodeTileTitle(
  rawTitle: string | undefined,
  epNum: number,
  seriesTitle?: string
): string {
  const fallback = `Episode ${String(epNum).padStart(2, '0')}`;
  if (!rawTitle || !rawTitle.trim()) return fallback;
  let s = rawTitle.trim();
  // Strip trailing channel / sub tags like [English Sub], [EN Sub], 【Muse Asia】, | Muse Asia
  s = s
    .replace(/【[^】]*】/g, ' ')
    .replace(/\[\s*(?:english\s+sub|en\s+sub|eng\s+sub|multi-?sub|jp\s+dub|muse\s+(?:asia|in)|ani-?one(?:\s+asia)?)\s*\]/gi, ' ')
    .replace(/\|\s*(?:muse\s*(?:asia|in)|ani-?one(?:\s*(?:asia|india))?)\b.*$/i, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  // Strip redundant leading series title prefix (case-insensitive)
  if (seriesTitle && seriesTitle.trim().length >= 3) {
    const escaped = seriesTitle.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    s = s.replace(new RegExp(`^${escaped}\\b`, 'i'), '').trim();
    // Also handle truncated/colon prefixes like "BOFURI: ..."
    const colonIdx = seriesTitle.indexOf(':');
    if (colonIdx >= 3) {
      const shortPrefix = seriesTitle.slice(0, colonIdx).trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      s = s.replace(new RegExp(`^${shortPrefix}\\b`, 'i'), '').trim();
    }
  }

  // Strip leading separators & redundant "Season N - Episode NN" / "EP NN" wrappers
  s = s
    .replace(/^[\s\-–—:|/]+/, '')
    .replace(/^(?:season\s*\d+|s\d+)\s*[\-–—:|/]?\s*/i, '')
    .replace(/^(?:episode|ep\.?|#)\s*0*\d+(?:\s*\(s\d+e\d+\))?\s*[\-–—:|/]?\s*/i, '')
    .replace(/[\s\-–—:|/]+$/, '')
    .trim();

  if (!s || /^[\d.\s]+$/.test(s)) {
    return fallback;
  }
  return s;
}

function formatDuration(sec?: number): string {
  if (!sec || sec <= 0) return '';
  const mins = Math.round(sec / 60);
  if (mins < 60) return `${mins}m`;
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return m > 0 ? `${h}h ${m}m` : `${h}h`;
}

/**
 * Interactive Apple TV / visionOS Frosted Episode Grid for Anime Detail Pages.
 * Shows watched (dimmed + check), next-up (highlighted white border + play),
 * and unwatched frosted tiles with episode titles & durations from part_episodes.
 */
export function AnimeEpisodeGrid({
  part,
  seriesTitle,
  jellyfinEnabled = false,
  onPlayEpisode,
  onJumpToEpisode,
}: AnimeEpisodeGridProps) {
  const [expanded, setExpanded] = useState(false);

  const epMap = useMemo(() => {
    const m = new Map<number, PartEpisode>();
    for (const ep of part.episodes ?? []) {
      m.set(ep.episodeNum, ep);
    }
    return m;
  }, [part.episodes]);

  const maxEpFromMap = useMemo(() => {
    let mx = 0;
    for (const ep of part.episodes ?? []) {
      if (ep.episodeNum > mx) mx = ep.episodeNum;
    }
    return mx;
  }, [part.episodes]);

  const count = Math.max(
    part.total ?? 0,
    maxEpFromMap,
    Math.ceil(part.current),
    12
  );

  // Cap initial render at 36 tiles for very long-running anime (e.g. One Piece)
  const cap = expanded ? Math.min(count, 200) : Math.min(count, 36);
  const nextEp = Math.floor(part.current) + 1;
  const hasAnyRichMeta = (part.episodes?.length ?? 0) > 0;
  const hasJellyfinSource = Boolean(
    jellyfinEnabled && part.episodes?.some((e) => e.jellyfinEpisodeId)
  );
  const hasYouTubeSource = Boolean(
    part.youtubeChannel || part.episodes?.some((e) => e.youtubeVideoId)
  );
  const hasPlaybackSource = hasJellyfinSource || hasYouTubeSource;

  const tiles = useMemo(() => {
    const arr: number[] = [];
    for (let i = 1; i <= cap; i++) arr.push(i);
    return arr;
  }, [cap]);

  return (
    <section
      aria-label={`Episodes for ${part.label}`}
      data-testid="anime-episode-grid"
      className="space-y-3"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <h3
            className="font-display text-[16px] font-bold"
            style={{ color: 'var(--label)' }}
          >
            Episodes
          </h3>
          <span
            className="tabular-nums rounded-full px-2.5 py-0.5 text-[11px] font-semibold"
            style={{
              backgroundColor: 'var(--surface-2)',
              color: 'var(--label-2)',
            }}
          >
            {Math.min(Math.floor(part.current), count)}/{count}
          </span>
        </div>
        {hasPlaybackSource ? (
          <span
            data-testid="episode-grid-hint"
            className="text-[12px] font-medium"
            style={{ color: 'var(--label-2)' }}
          >
            Click an episode to play on{' '}
            {[
              hasJellyfinSource ? 'Jellyfin' : null,
              part.youtubeChannel || (hasYouTubeSource ? 'YouTube' : null),
            ]
              .filter(Boolean)
              .join(' / ')}
          </span>
        ) : (
          <span
            data-testid="episode-grid-hint"
            className="inline-flex items-center gap-1.5 text-[12px] font-medium"
            style={{ color: 'var(--label-2)' }}
          >
            <span
              className="rounded-full px-2 py-0.5 text-[10.5px] font-semibold"
              style={{
                backgroundColor: 'var(--surface-2)',
                color: 'var(--label)',
                boxShadow: 'inset 0 0 0 1px var(--hairline)',
              }}
            >
              Mark watched
            </span>
            <span>No playback source · click an episode to mark watched</span>
          </span>
        )}
      </div>

      <div
        className={
          hasAnyRichMeta
            ? 'grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-4'
            : 'grid grid-cols-4 gap-2 sm:grid-cols-6 md:grid-cols-8 lg:grid-cols-12'
        }
      >
        {tiles.map((epNum) => {
          const ep = epMap.get(epNum);
          const watched = epNum <= part.current;
          const isNext = epNum === nextEp && epNum <= count;
          const playable = Boolean(
            ep?.youtubeVideoId || (jellyfinEnabled && ep?.jellyfinEpisodeId)
          );
          const dur = formatDuration(ep?.durationSec);
          const numStr = String(epNum).padStart(2, '0');
          const tileActionLabel = playable
            ? `Play episode ${epNum}`
            : watched
            ? `Set progress to episode ${epNum}`
            : `Mark episode ${epNum} watched`;

          return (
            <button
              key={epNum}
              type="button"
              data-testid={`episode-tile-${epNum}`}
              data-state={watched ? 'watched' : isNext ? 'next' : 'unwatched'}
              aria-label={tileActionLabel}
              title={tileActionLabel}
              onClick={() => {
                if (playable) {
                  onPlayEpisode(epNum, ep);
                } else {
                  onJumpToEpisode(epNum);
                }
              }}
              className={`tv-glass-panel group relative flex flex-col justify-between rounded-[14px] text-left transition-all duration-150 hover:scale-[1.02] cursor-pointer ${
                hasAnyRichMeta ? 'min-h-[72px] p-3' : 'min-h-[48px] items-center justify-center p-2.5'
              } ${watched ? 'opacity-60 hover:opacity-100' : ''}`}
              style={{
                borderColor: isNext ? 'var(--label)' : undefined,
                borderWidth: isNext ? '1.5px' : undefined,
              }}
            >
              <div className="flex w-full items-center justify-between gap-1.5">
                <span
                  className="tabular-nums text-[13px] font-bold"
                  style={{ color: 'var(--label)' }}
                >
                  {hasAnyRichMeta ? `EP ${numStr}` : numStr}
                </span>
                <span
                  className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full"
                  style={{
                    backgroundColor: isNext
                      ? 'var(--cta-primary-bg)'
                      : watched
                      ? 'var(--surface-3)'
                      : 'transparent',
                    color: isNext
                      ? 'var(--cta-primary-fg)'
                      : 'var(--label)',
                  }}
                >
                  {watched ? (
                    <Check className="h-3 w-3" strokeWidth={2.6} />
                  ) : playable ? (
                    <Play className="h-2.5 w-2.5 fill-current" />
                  ) : isNext ? (
                    <Check className="h-3 w-3" strokeWidth={2.4} />
                  ) : null}
                </span>
              </div>

              {hasAnyRichMeta && (
                <div className="mt-1.5 space-y-0.5">
                  <p
                    className="line-clamp-1 text-[12px] font-medium"
                    style={{ color: 'var(--label-2)' }}
                  >
                    {cleanEpisodeTileTitle(ep?.title, epNum, seriesTitle)}
                  </p>
                  {(dur || isNext) && (
                    <p
                      className="tabular-nums text-[10.5px] font-semibold"
                      style={{ color: 'var(--label-3)' }}
                    >
                      {[
                        isNext ? (playable ? 'Next Up' : 'Mark watched') : null,
                        dur || null,
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                    </p>
                  )}
                </div>
              )}
            </button>
          );
        })}
      </div>

      {count > 36 && (
        <div className="flex justify-center pt-1">
          <button
            type="button"
            onClick={() => setExpanded((v) => !v)}
            className="tv-btn-glass h-8 rounded-full px-4 text-[12px] font-semibold cursor-pointer"
          >
            {expanded ? 'Show fewer episodes' : `Show more (${count} total)`}
          </button>
        </div>
      )}
    </section>
  );
}
