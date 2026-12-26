import React, { useMemo, useState } from 'react';
import { Check, Play } from 'lucide-react';
import type { MediaPart, PartEpisode } from '../types/media';

interface AnimeEpisodeGridProps {
  part: MediaPart;
  onPlayEpisode: (episodeNum: number, ep?: PartEpisode) => void;
  onJumpToEpisode: (episodeNum: number) => void;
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
      <div className="flex items-center justify-between gap-2">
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
        {part.youtubeChannel && (
          <span className="text-[12px] font-medium" style={{ color: 'var(--label-2)' }}>
            Click an episode to play on {part.youtubeChannel}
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
          const playable = Boolean(ep?.youtubeVideoId || ep?.jellyfinEpisodeId);
          const dur = formatDuration(ep?.durationSec);
          const numStr = String(epNum).padStart(2, '0');

          return (
            <button
              key={epNum}
              type="button"
              data-testid={`episode-tile-${epNum}`}
              data-state={watched ? 'watched' : isNext ? 'next' : 'unwatched'}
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
                  ) : isNext || playable ? (
                    <Play className="h-2.5 w-2.5 fill-current" />
                  ) : null}
                </span>
              </div>

              {hasAnyRichMeta && (
                <div className="mt-1.5 space-y-0.5">
                  <p
                    className="line-clamp-1 text-[12px] font-medium"
                    style={{ color: 'var(--label-2)' }}
                  >
                    {ep?.title || `Episode ${epNum}`}
                  </p>
                  {(dur || isNext) && (
                    <p
                      className="tabular-nums text-[10.5px] font-semibold"
                      style={{ color: 'var(--label-3)' }}
                    >
                      {[isNext ? 'Next Up' : null, dur || null].filter(Boolean).join(' · ')}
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
