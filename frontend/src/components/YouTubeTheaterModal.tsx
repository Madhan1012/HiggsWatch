import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ExternalLink } from 'lucide-react';
import type { PartEpisode } from '../types/media';
import {
  completionPromptDue,
  embedErrorMessage,
  formatEpisodeLabel,
  recordExternalLaunch,
  youtubeWatchUrl,
} from '../utils/playback';
import { MediaTheater } from './MediaTheater';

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
  const promptedRef = useRef(false);
  const episodeNumRef = useRef<number | null>(episodeNum);
  const progressRef = useRef(currentProgress);

  useEffect(() => {
    episodeNumRef.current = currentEpisodeNum;
  }, [currentEpisodeNum]);
  useEffect(() => {
    progressRef.current = currentProgress;
  }, [currentProgress]);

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
      }
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      destroyPlayer();
    };
  }, [open, onClose, destroyPlayer]);

  const playableEpisodes = episodes.filter((e) => e.youtubeVideoId);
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
      sourceSwitcherSlot={sourceSwitcherSlot}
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
