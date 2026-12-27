import React from 'react';
import { ChevronLeft, ChevronRight, ExternalLink, X } from 'lucide-react';

export type TheaterSourceType = 'youtube' | 'jellyfin' | 'external';

export interface TheaterEpisodeItem {
  episodeNum: number;
  title?: string;
}

export interface MediaTheaterProps {
  open: boolean;
  sourceType: TheaterSourceType;
  title: string;
  subtitle?: string;
  episodes: TheaterEpisodeItem[];
  currentEpisodeNum: number | null;
  needsWatchedPrompt: boolean;
  completionLabel: string;
  externalActionLabel?: string;
  onExternalAction?: () => void;
  /** Optional slot for future dual-source switcher (e.g. Jellyfin | YouTube in beta). */
  sourceSwitcherSlot?: React.ReactNode;
  /** Optional frosted utility bar rendered outside/below the video surface (e.g. Audio & Subs, External Player). */
  controlsBarSlot?: React.ReactNode;
  onSelectEpisode: (episodeNum: number) => void;
  onMarkWatched: (episodeNum: number | null) => void;
  onMarkAndNext?: (episodeNum: number, nextEpisodeNum: number) => void;
  onClose: () => void;
  testId?: string;
  children: React.ReactNode;
}

/**
 * Source-agnostic frosted Apple TV / visionOS Media Theater shell.
 * Owns modal chrome, frosted header, optional source switcher slot,
 * >= 90% / ENDED completion banner, and next/prev episode navigation so
 * YouTube (alpha) and Jellyfin HLS (beta) plug in with zero conflicts.
 */
export function MediaTheater({
  open,
  sourceType,
  title,
  subtitle,
  episodes,
  currentEpisodeNum,
  needsWatchedPrompt,
  completionLabel,
  externalActionLabel,
  onExternalAction,
  sourceSwitcherSlot,
  controlsBarSlot,
  onSelectEpisode,
  onMarkWatched,
  onMarkAndNext,
  onClose,
  testId = 'youtube-theater-modal',
  children,
}: MediaTheaterProps) {
  if (!open) return null;

  const sorted = [...episodes].sort((a, b) => a.episodeNum - b.episodeNum);
  const currentIndex = sorted.findIndex((e) => e.episodeNum === currentEpisodeNum);
  const prevEpisode = currentIndex > 0 ? sorted[currentIndex - 1] : undefined;
  const nextEpisode =
    currentIndex >= 0 && currentIndex < sorted.length - 1
      ? sorted[currentIndex + 1]
      : undefined;

  return (
    <div
      className="fixed inset-0 z-[80] flex items-center justify-center bg-black/92 p-4 backdrop-blur-xl"
      role="dialog"
      aria-modal="true"
      aria-label={`Watch ${title}`}
      data-testid={testId}
      data-source-type={sourceType}
    >
      <div className="flex max-h-[92dvh] w-full max-w-5xl flex-col overflow-hidden rounded-[22px] border border-white/15 bg-neutral-950/95 text-white shadow-2xl backdrop-blur-xl">
        {/* Frosted Top Bar */}
        <div className="flex items-center justify-between gap-3 border-b border-white/10 px-4 py-3 sm:px-5 sm:py-3.5">
          <div className="min-w-0 flex-1">
            <p className="truncate text-[15px] font-bold">{title}</p>
            {subtitle && (
              <p className="truncate text-[12px] font-medium text-white/60">
                {subtitle}
              </p>
            )}
          </div>
          <div className="flex shrink-0 items-center gap-2">
            {sourceSwitcherSlot}
            {externalActionLabel && onExternalAction && (
              <button
                type="button"
                onClick={onExternalAction}
                className="tv-hero-btn-primary inline-flex h-8 items-center gap-1.5 rounded-full px-3.5 text-[12.5px] font-semibold cursor-pointer"
              >
                <span>{externalActionLabel}</span>
                <ExternalLink className="h-3.5 w-3.5" />
              </button>
            )}
            <button
              type="button"
              aria-label="Close theater"
              onClick={onClose}
              className="tv-hero-btn-glass flex h-9 w-9 sm:h-8 sm:w-8 items-center justify-center rounded-full cursor-pointer"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Adapter Playback Surface */}
        <div className="relative aspect-video w-full bg-black">{children}</div>

        {/* Optional Frosted Controls Bar (outside the <video> frame) */}
        {controlsBarSlot && (
          <div
            data-testid="theater-controls-bar"
            className="flex flex-wrap items-center justify-between gap-2 border-t border-white/10 bg-neutral-950/90 px-4 py-2.5 sm:px-5 backdrop-blur-md"
          >
            {controlsBarSlot}
          </div>
        )}

        {/* Shared >= 90% / ENDED Completion Prompt */}
        {needsWatchedPrompt && (
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-white/10 bg-neutral-900/90 px-5 py-3 backdrop-blur-md">
            <p className="text-[13.5px] font-semibold">
              Finished {completionLabel}?
            </p>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => onMarkWatched(currentEpisodeNum)}
                className="tv-hero-btn-glass h-8 rounded-full px-4 text-[12.5px] font-semibold cursor-pointer"
              >
                Mark Watched
              </button>
              {nextEpisode && currentEpisodeNum !== null && (
                <button
                  type="button"
                  onClick={() => {
                    if (onMarkAndNext) {
                      onMarkAndNext(currentEpisodeNum, nextEpisode.episodeNum);
                    } else {
                      onMarkWatched(currentEpisodeNum);
                      onSelectEpisode(nextEpisode.episodeNum);
                    }
                  }}
                  className="tv-hero-btn-primary h-8 rounded-full px-4 text-[12.5px] font-semibold cursor-pointer"
                >
                  Mark &amp; Next →
                </button>
              )}
            </div>
          </div>
        )}

        {/* Bottom Episode Navigation Strip */}
        {sorted.length > 1 && (
          <div className="flex items-center gap-2 border-t border-white/10 px-4 py-3">
            <button
              type="button"
              disabled={!prevEpisode}
              onClick={() => prevEpisode && onSelectEpisode(prevEpisode.episodeNum)}
              aria-label="Previous episode"
              className="tv-hero-btn-glass flex h-8 w-8 shrink-0 items-center justify-center rounded-full disabled:opacity-35 cursor-pointer"
            >
              <ChevronLeft className="h-4 w-4" />
            </button>
            <div className="flex flex-1 items-center gap-1.5 overflow-x-auto pb-0.5">
              {sorted.map((ep) => {
                const active = ep.episodeNum === currentEpisodeNum;
                return (
                  <button
                    key={ep.episodeNum}
                    type="button"
                    onClick={() => onSelectEpisode(ep.episodeNum)}
                    aria-current={active ? 'true' : undefined}
                    className={`h-8 min-w-9 shrink-0 rounded-full px-2.5 text-[12.5px] font-semibold transition-colors cursor-pointer ${
                      active
                        ? 'bg-white text-black'
                        : 'bg-white/10 text-white hover:bg-white/20'
                    }`}
                  >
                    {ep.episodeNum}
                  </button>
                );
              })}
            </div>
            <button
              type="button"
              disabled={!nextEpisode}
              onClick={() => nextEpisode && onSelectEpisode(nextEpisode.episodeNum)}
              aria-label="Next episode"
              className="tv-hero-btn-glass flex h-8 w-8 shrink-0 items-center justify-center rounded-full disabled:opacity-35 cursor-pointer"
            >
              <ChevronRight className="h-4 w-4" />
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
