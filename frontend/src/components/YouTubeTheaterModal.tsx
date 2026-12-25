import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, ExternalLink, X } from 'lucide-react';
import type { PartEpisode } from '../types/media';
import {
  completionPromptDue,
  embedErrorMessage,
  formatEpisodeLabel,
  recordExternalLaunch,
  youtubeWatchUrl,
} from '../utils/playback';

interface YouTubeTheaterModalProps {
  open: boolean;
  title: string;
  mediaId: string;
  partId?: string;
  seasonNum: number | null;
  episodeNum: number | null;
  episodeTitle?: string;
  videoId: string;
  playlistId?: string;
  episodes: PartEpisode[];
  currentProgress?: number;
  onClose: () => void;
  onMarkWatched: (episodeNum: number) => void;
}

type YTPlayer = {
  destroy?: () => void;
  loadVideoById?: (id: string) => void;
  getCurrentTime?: () => number;
  getDuration?: () => number;
  playVideo?: () => void;
};

declare global {
  interface Window {
    YT?: {
      Player: new (
        el: HTMLElement,
        opts: Record<string, unknown>
      ) => YTPlayer;
      PlayerState: { ENDED: number; PLAYING: number };
    };
    onYouTubeIframeAPIReady?: () => void;
  }
}

let iframeApiPromise: Promise<void> | null = null;

function loadIframeApi(): Promise<void> {
  if (iframeApiPromise) return iframeApiPromise;
  iframeApiPromise = new Promise((resolve) => {
    if (window.YT?.Player) {
      resolve();
      return;
    }
    const prev = window.onYouTubeIframeAPIReady;
    window.onYouTubeIframeAPIReady = () => {
      if (prev) prev();
      resolve();
    };
    const tag = document.createElement('script');
    tag.src = 'https://www.youtube.com/iframe_api';
    tag.async = true;
    document.head.appendChild(tag);
  });
  return iframeApiPromise;
}

export function YouTubeTheaterModal({
  open,
  title,
  mediaId,
  partId,
  seasonNum,
  episodeNum,
  episodeTitle,
  videoId,
  playlistId,
  episodes,
  currentProgress = 0,
  onClose,
  onMarkWatched,
}: YouTubeTheaterModalProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const playerRef = useRef<YTPlayer | null>(null);
  const intervalRef = useRef<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [showCompletePrompt, setShowCompletePrompt] = useState(false);
  const [currentVideoId, setCurrentVideoId] = useState(videoId);
  const [currentEpisodeNum, setCurrentEpisodeNum] = useState<number | null>(episodeNum);
  const promptedRef = useRef(false);
  const episodeNumRef = useRef<number | null>(episodeNum);
  const progressRef = useRef(currentProgress);

  useEffect(() => {
    episodeNumRef.current = currentEpisodeNum;
  }, [currentEpisodeNum]);
  useEffect(() => {
    progressRef.current = currentProgress;
  }, [currentProgress]);

  // Reset whenever a new episode is opened from outside.
  useEffect(() => {
    if (open) {
      setCurrentVideoId(videoId);
      setCurrentEpisodeNum(episodeNum);
      setError(null);
      setShowCompletePrompt(false);
      promptedRef.current = false;
    }
  }, [open, videoId, episodeNum]);

  const clearTimer = useCallback(() => {
    if (intervalRef.current !== null) {
      window.clearInterval(intervalRef.current);
      intervalRef.current = null;
    }
  }, []);

  const destroyPlayer = useCallback(() => {
    clearTimer();
    try {
      playerRef.current?.destroy?.();
    } catch {
      // player may already be gone
    }
    playerRef.current = null;
  }, [clearTimer]);

  useEffect(() => {
    if (!open || !currentVideoId) return;
    let cancelled = false;
    setError(null);
    void loadIframeApi().then(() => {
      if (cancelled || !containerRef.current || !window.YT?.Player) return;
      destroyPlayer();
      const checkProgress = () => {
        const player = playerRef.current;
        if (!player?.getCurrentTime || !player?.getDuration) return;
        const dur = player.getDuration();
        if (!dur || dur <= 0) return;
        const ratio = player.getCurrentTime() / dur;
        if (
          completionPromptDue({
            ratio,
            episodeNum: episodeNumRef.current,
            currentProgress: progressRef.current,
          }) &&
          !promptedRef.current
        ) {
          promptedRef.current = true;
          setShowCompletePrompt(true);
        }
      };
      playerRef.current = new window.YT.Player(containerRef.current, {
        width: '100%',
        height: '100%',
        videoId: currentVideoId,
        playerVars: {
          autoplay: 1,
          playsinline: 1,
          rel: 0,
          origin: window.location.origin,
        },
        events: {
          onStateChange: (e: { data: number }) => {
            if (window.YT && e.data === window.YT.PlayerState.PLAYING) {
              clearTimer();
              intervalRef.current = window.setInterval(checkProgress, 5000);
            } else if (window.YT && e.data === window.YT.PlayerState.ENDED) {
              clearTimer();
              if (
                completionPromptDue({
                  ended: true,
                  episodeNum: episodeNumRef.current,
                  currentProgress: progressRef.current,
                }) &&
                !promptedRef.current
              ) {
                promptedRef.current = true;
                setShowCompletePrompt(true);
              }
            }
          },
          onError: (e: { data?: number }) => {
            // 100 unavailable, 101/150 embed-disabled by owner.
            const msg = embedErrorMessage(e.data) ||
              (e.data ? 'This channel disabled embedded playback for this episode.' : '');
            if (msg) {
              setError(msg);
            }
          },
        },
      });
    });
    return () => {
      cancelled = true;
    };
    // Re-create only when opened with a different initial video.
    // Subsequent episode switches use loadVideoById below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, videoId]);

  // Destroy player on close/unmount and handle Escape.
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        destroyPlayer();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      destroyPlayer();
    };
  }, [open, onClose, destroyPlayer]);

  const playableEpisodes = episodes.filter((e) => e.youtubeVideoId);
  const sortedEpisodes = [...playableEpisodes].sort((a, b) => a.episodeNum - b.episodeNum);
  const currentIndex = sortedEpisodes.findIndex((e) => e.episodeNum === currentEpisodeNum);
  const prevEpisode = currentIndex > 0 ? sortedEpisodes[currentIndex - 1] : undefined;
  const nextEpisode =
    currentIndex >= 0 && currentIndex < sortedEpisodes.length - 1
      ? sortedEpisodes[currentIndex + 1]
      : undefined;
  const currentEpisodeObj = sortedEpisodes.find((e) => e.episodeNum === currentEpisodeNum);
  const needsWatchedPrompt =
    currentEpisodeNum !== null &&
    (showCompletePrompt || currentEpisodeNum > currentProgress);

  const goToEpisode = (ep: PartEpisode | undefined) => {
    if (!ep?.youtubeVideoId) return;
    setCurrentEpisodeNum(ep.episodeNum);
    setCurrentVideoId(ep.youtubeVideoId);
    setError(null);
    promptedRef.current = false;
    setShowCompletePrompt(ep.episodeNum > currentProgress);
    if (playerRef.current?.loadVideoById) {
      playerRef.current.loadVideoById(ep.youtubeVideoId);
    }
  };

  const handleOpenYouTube = () => {
    const url = youtubeWatchUrl(currentVideoId, playlistId);
    recordExternalLaunch({
      mediaId,
      partId,
      episodeNum: currentEpisodeNum,
      seasonNum,
      label: formatEpisodeLabel(seasonNum, currentEpisodeNum) || title,
    });
    window.open(url, '_blank', 'noopener,noreferrer');
  };

  if (!open) return null;

  const epLabel = formatEpisodeLabel(seasonNum, currentEpisodeNum);
  const watchUrl = youtubeWatchUrl(currentVideoId, playlistId);

  return (
    <div
      className="fixed inset-0 z-[80] flex items-center justify-center bg-black/95 p-4 backdrop-blur-md"
      role="dialog"
      aria-modal="true"
      aria-label={`Watch ${title}`}
      data-testid="youtube-theater-modal"
    >
      <div className="flex max-h-[92vh] w-full max-w-5xl flex-col overflow-hidden rounded-[20px] border border-white/15 bg-neutral-950 text-white shadow-2xl">
        {/* Top bar */}
        <div className="flex items-center justify-between gap-3 border-b border-white/10 px-5 py-3.5">
          <div className="min-w-0">
            <p className="truncate text-[15px] font-bold">{title}</p>
            <p className="truncate text-[12px] font-medium text-white/60">
              {[epLabel, currentEpisodeObj?.title || episodeTitle].filter(Boolean).join(' · ')}
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <button
              type="button"
              onClick={handleOpenYouTube}
              className="inline-flex h-8 items-center gap-1.5 rounded-full bg-white px-3.5 text-[12.5px] font-semibold text-black transition-opacity hover:opacity-85"
            >
              <span>Open in YouTube</span>
              <ExternalLink className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              aria-label="Close theater"
              onClick={() => {
                destroyPlayer();
                onClose();
              }}
              className="flex h-8 w-8 items-center justify-center rounded-full bg-white/10 text-white transition-colors hover:bg-white/20"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Player / error fallback */}
        <div className="relative aspect-video w-full bg-black">
          {error ? (
            <div className="flex h-full flex-col items-center justify-center gap-4 px-6 text-center">
              <p className="max-w-md text-[15px] font-medium text-white/85">{error}</p>
              <a
                href={watchUrl}
                target="_blank"
                rel="noopener noreferrer"
                onClick={() =>
                  recordExternalLaunch({
                    mediaId,
                    partId,
                    episodeNum: currentEpisodeNum,
                    seasonNum,
                    label: epLabel || title,
                  })
                }
                className="inline-flex h-10 items-center gap-2 rounded-full bg-white px-5 text-[14px] font-semibold text-black transition-opacity hover:opacity-85"
              >
                <span>Open Episode in YouTube</span>
                <ExternalLink className="h-4 w-4" />
              </a>
            </div>
          ) : (
            <div ref={containerRef} className="h-full w-full" data-testid="youtube-theater-player" />
          )}
        </div>

        {/* 90% / ENDED completion prompt */}
        {needsWatchedPrompt && currentEpisodeNum !== null && (
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-white/10 bg-neutral-900 px-5 py-3">
            <p className="text-[13.5px] font-semibold">
              Finished {epLabel || `Episode ${currentEpisodeNum}`}?
            </p>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  onMarkWatched(currentEpisodeNum);
                  setShowCompletePrompt(false);
                }}
                className="h-8 rounded-full bg-white/10 px-4 text-[12.5px] font-semibold text-white transition-colors hover:bg-white/20"
              >
                Mark Watched
              </button>
              {nextEpisode && (
                <button
                  type="button"
                  onClick={() => {
                    onMarkWatched(currentEpisodeNum);
                    goToEpisode(nextEpisode);
                  }}
                  className="h-8 rounded-full bg-white px-4 text-[12.5px] font-semibold text-black transition-opacity hover:opacity-85"
                >
                  Mark &amp; Next →
                </button>
              )}
            </div>
          </div>
        )}

        {/* Bottom episode strip */}
        {sortedEpisodes.length > 1 && (
          <div className="flex items-center gap-2 border-t border-white/10 px-4 py-3">
            <button
              type="button"
              disabled={!prevEpisode}
              onClick={() => goToEpisode(prevEpisode)}
              aria-label="Previous episode"
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-white/10 text-white transition-colors hover:bg-white/20 disabled:opacity-35"
            >
              <ChevronLeft className="h-4 w-4" />
            </button>
            <div className="flex flex-1 items-center gap-1.5 overflow-x-auto pb-0.5">
              {sortedEpisodes.map((ep) => {
                const active = ep.episodeNum === currentEpisodeNum;
                return (
                  <button
                    key={ep.episodeNum}
                    type="button"
                    onClick={() => goToEpisode(ep)}
                    aria-current={active ? 'true' : undefined}
                    className={`h-8 min-w-9 shrink-0 rounded-full px-2.5 text-[12.5px] font-semibold transition-colors ${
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
              onClick={() => goToEpisode(nextEpisode)}
              aria-label="Next episode"
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-white/10 text-white transition-colors hover:bg-white/20 disabled:opacity-35"
            >
              <ChevronRight className="h-4 w-4" />
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
