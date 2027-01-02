import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ExternalLink, RotateCcw, RotateCw, SkipForward } from 'lucide-react';
import type { PartEpisode } from '../types/media';
import {
  completionPromptDue,
  embedErrorMessage,
  formatEpisodeLabel,
  recordExternalLaunch,
  youtubeWatchUrl,
} from '../utils/playback';
import {
  fetchServerTheaterPrefs,
  loadLocalTheaterPrefs,
  persistTheaterPrefsPatch,
} from '../utils/theaterPrefs';
import { MediaTheater } from './MediaTheater';

const YT_SEEK_STEP_SEC = 5;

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
  sourceSwitcherSlot?: React.ReactNode;
  onClose: () => void;
  onMarkWatched: (episodeNum: number | null) => void;
}

type YTPlayer = {
  destroy?: () => void;
  loadVideoById?: (id: string) => void;
  getCurrentTime?: () => number;
  getDuration?: () => number;
  seekTo?: (seconds: number, allowSeekAhead?: boolean) => void;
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

/**
 * YouTube IFrame playback adapter mounted inside the source-agnostic MediaTheater shell.
 */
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
  sourceSwitcherSlot,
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
  const [autoPlayNext, setAutoPlayNext] = useState<boolean>(
    () => loadLocalTheaterPrefs().autoplayNext
  );
  const promptedRef = useRef(false);
  const episodeNumRef = useRef<number | null>(episodeNum);
  const progressRef = useRef(currentProgress);
  const autoPlayNextRef = useRef(autoPlayNext);
  const onMarkWatchedRef = useRef(onMarkWatched);

  const playableEpisodes = useMemo(
    () =>
      episodes
        .filter((e) => e.youtubeVideoId)
        .sort((a, b) => a.episodeNum - b.episodeNum),
    [episodes]
  );
  const playableEpisodesRef = useRef(playableEpisodes);

  useEffect(() => {
    episodeNumRef.current = currentEpisodeNum;
  }, [currentEpisodeNum]);
  useEffect(() => {
    progressRef.current = currentProgress;
  }, [currentProgress]);
  useEffect(() => {
    autoPlayNextRef.current = autoPlayNext;
  }, [autoPlayNext]);
  useEffect(() => {
    onMarkWatchedRef.current = onMarkWatched;
  }, [onMarkWatched]);
  useEffect(() => {
    playableEpisodesRef.current = playableEpisodes;
  }, [playableEpisodes]);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    void fetchServerTheaterPrefs().then((prefs) => {
      if (!cancelled) setAutoPlayNext(prefs.autoplayNext);
    });
    return () => {
      cancelled = true;
    };
  }, [open]);

  const toggleAutoPlayNext = () => {
    setAutoPlayNext((prev) => {
      const next = !prev;
      persistTheaterPrefsPatch({ autoplayNext: next });
      return next;
    });
  };

  const seekBy = useCallback((deltaSec: number) => {
    const player = playerRef.current;
    if (!player?.getCurrentTime || !player?.seekTo) return;
    const cur = player.getCurrentTime();
    if (!Number.isFinite(cur)) return;
    const dur = player.getDuration?.() ?? 0;
    const maxTime = Number.isFinite(dur) && dur > 0 ? dur : Infinity;
    player.seekTo(Math.max(0, Math.min(maxTime, cur + deltaSec)), true);
  }, []);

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
              window.dispatchEvent(new CustomEvent('higgswatch:video-play'));
              clearTimer();
              intervalRef.current = window.setInterval(checkProgress, 5000);
            } else if (window.YT && e.data === window.YT.PlayerState.ENDED) {
              clearTimer();
              const curEp = episodeNumRef.current;
              const sortedEps = playableEpisodesRef.current;
              const curIdx = sortedEps.findIndex((ep) => ep.episodeNum === curEp);
              const nextEp =
                curIdx >= 0 && curIdx < sortedEps.length - 1
                  ? sortedEps[curIdx + 1]
                  : undefined;
              if (autoPlayNextRef.current && nextEp?.youtubeVideoId) {
                if (curEp !== null && curEp > progressRef.current) {
                  onMarkWatchedRef.current(curEp);
                }
                setCurrentEpisodeNum(nextEp.episodeNum);
                setCurrentVideoId(nextEp.youtubeVideoId);
                setError(null);
                promptedRef.current = false;
                setShowCompletePrompt(nextEp.episodeNum > progressRef.current);
                if (playerRef.current?.loadVideoById) {
                  playerRef.current.loadVideoById(nextEp.youtubeVideoId);
                }
                return;
              }
              if (
                completionPromptDue({
                  ended: true,
                  episodeNum: curEp,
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
            const msg =
              embedErrorMessage(e.data) ||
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
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, videoId]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        destroyPlayer();
        onClose();
        return;
      }
      if (
        (e.key === 'ArrowLeft' || e.key === 'ArrowRight') &&
        !e.metaKey &&
        !e.ctrlKey &&
        !e.altKey &&
        !e.shiftKey
      ) {
        const target = e.target as HTMLElement | null;
        if (
          target &&
          (target.tagName === 'INPUT' ||
            target.tagName === 'TEXTAREA' ||
            target.isContentEditable)
        ) {
          return;
        }
        e.preventDefault();
        e.stopPropagation();
        seekBy(e.key === 'ArrowLeft' ? -YT_SEEK_STEP_SEC : YT_SEEK_STEP_SEC);
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      destroyPlayer();
    };
  }, [open, onClose, destroyPlayer, seekBy]);

  const currentEpisodeObj = playableEpisodes.find(
    (e) => e.episodeNum === currentEpisodeNum
  );
  const needsWatchedPrompt =
    currentEpisodeNum !== null &&
    (showCompletePrompt || currentEpisodeNum > currentProgress);

  const selectEpisodeByNum = (epNum: number) => {
    const ep = playableEpisodes.find((e) => e.episodeNum === epNum);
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

  const epLabel = formatEpisodeLabel(seasonNum, currentEpisodeNum);
  const watchUrl = youtubeWatchUrl(currentVideoId, playlistId);
  const subtitle = [epLabel, currentEpisodeObj?.title || episodeTitle]
    .filter(Boolean)
    .join(' · ');

  const controlsBar = (
    <>
      <div className="flex flex-wrap items-center gap-2">{sourceSwitcherSlot}</div>
      <div className="flex flex-wrap items-center gap-2">
        <div className="inline-flex items-center gap-1">
          <button
            type="button"
            data-testid="youtube-seek-back-btn"
            aria-label="Skip back 5 seconds"
            onClick={() => seekBy(-YT_SEEK_STEP_SEC)}
            className="tv-hero-btn-glass inline-flex min-h-[36px] items-center gap-1 rounded-full px-3 text-[12.5px] font-semibold cursor-pointer"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            <span>-5s</span>
          </button>
          <button
            type="button"
            data-testid="youtube-seek-fwd-btn"
            aria-label="Skip forward 5 seconds"
            onClick={() => seekBy(YT_SEEK_STEP_SEC)}
            className="tv-hero-btn-glass inline-flex min-h-[36px] items-center gap-1 rounded-full px-3 text-[12.5px] font-semibold cursor-pointer"
          >
            <span>+5s</span>
            <RotateCw className="h-3.5 w-3.5" />
          </button>
        </div>
        <button
          type="button"
          data-testid="youtube-autoplay-btn"
          aria-pressed={autoPlayNext}
          onClick={toggleAutoPlayNext}
          className={`inline-flex min-h-[36px] items-center gap-1.5 rounded-full px-3.5 text-[12.5px] font-semibold cursor-pointer transition-colors ${
            autoPlayNext
              ? 'bg-white text-black'
              : 'tv-hero-btn-glass text-white/70'
          }`}
        >
          <SkipForward className="h-3.5 w-3.5" />
          <span>Autoplay: {autoPlayNext ? 'On' : 'Off'}</span>
        </button>
      </div>
    </>
  );

  return (
    <MediaTheater
      open={open}
      sourceType="youtube"
      title={title}
      subtitle={subtitle}
      episodes={playableEpisodes.map((e) => ({
        episodeNum: e.episodeNum,
        title: e.title,
      }))}
      currentEpisodeNum={currentEpisodeNum}
      needsWatchedPrompt={needsWatchedPrompt}
      completionLabel={epLabel || `Episode ${currentEpisodeNum ?? ''}`}
      externalActionLabel="Open in YouTube"
      onExternalAction={handleOpenYouTube}
      controlsBarSlot={controlsBar}
      onSelectEpisode={selectEpisodeByNum}
      onMarkWatched={(epNum) => {
        onMarkWatched(epNum);
        setShowCompletePrompt(false);
      }}
      onMarkAndNext={(epNum, nextNum) => {
        onMarkWatched(epNum);
        selectEpisodeByNum(nextNum);
      }}
      onClose={() => {
        destroyPlayer();
        onClose();
      }}
      testId="youtube-theater-modal"
    >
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
            className="tv-hero-btn-primary inline-flex h-10 items-center gap-2 rounded-full px-5 text-[14px] font-semibold"
          >
            <span>Open Episode in YouTube</span>
            <ExternalLink className="h-4 w-4" />
          </a>
        </div>
      ) : (
        <div
          ref={containerRef}
          className="h-full w-full"
          data-testid="youtube-theater-player"
        />
      )}
    </MediaTheater>
  );
}
