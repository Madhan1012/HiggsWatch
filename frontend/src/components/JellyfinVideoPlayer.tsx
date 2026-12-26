import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Check, Copy, ExternalLink, Loader2, SlidersHorizontal, Subtitles, Volume2 } from 'lucide-react';
import { apiClient, type JellyfinPlaybackInfo } from '../services/api';
import type { JellyfinConfigLike, PartEpisode } from '../types/media';
import {
  completionPromptDue,
  formatEpisodeLabel,
  jellyfinDeepLink,
  recordExternalLaunch,
} from '../utils/playback';
import { MediaTheater } from './MediaTheater';

interface JellyfinVideoSurfaceProps {
  itemId: string;
  onProgressRatio: (ratio: number) => void;
  onEnded: () => void;
  onPlaybackStart?: () => void;
}

/**
 * Lazy-loaded HLS video playback adapter for local Jellyfin items.
 * Uses native HLS on iOS/iPadOS Safari and dynamically imports hls.js
 * on desktop browsers only when a Jellyfin video is actually opened.
 */
export function JellyfinVideoSurface({
  itemId,
  onProgressRatio,
  onEnded,
  onPlaybackStart,
}: JellyfinVideoSurfaceProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const resumeTimeRef = useRef<number>(0);
  const [info, setInfo] = useState<JellyfinPlaybackInfo | null>(null);
  const [audioIdx, setAudioIdx] = useState<number | null>(null);
  const [subIdx, setSubIdx] = useState<number | null>(null); // null = off / default
  const [tracksOpen, setTracksOpen] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Fetch available audio & subtitle tracks from server-side PlaybackInfo proxy.
  useEffect(() => {
    let cancelled = false;
    setInfo(null);
    setAudioIdx(null);
    setSubIdx(null);
    setTracksOpen(false);
    void apiClient
      .jellyfinVideoInfo(itemId)
      .then((res) => {
        if (cancelled) return;
        setInfo(res);
        const defAudio = res.audioTracks.find((t) => t.isDefault) ?? res.audioTracks[0];
        if (defAudio) setAudioIdx(defAudio.index);
        const defSub = res.subtitleTracks.find((t) => t.isDefault);
        if (defSub) setSubIdx(defSub.index);
      })
      .catch(() => {
        // Playback can still proceed with default Jellyfin track selection.
      });
    return () => {
      cancelled = true;
    };
  }, [itemId]);

  const masterUrl = useMemo(() => {
    const params = new URLSearchParams();
    if (info?.mediaSourceId) params.set('mediaSourceId', info.mediaSourceId);
    if (audioIdx !== null) params.set('audioStreamIndex', String(audioIdx));
    if (subIdx !== null && subIdx >= 0) params.set('subtitleStreamIndex', String(subIdx));
    const qs = params.toString();
    return `/api/v1/jellyfin/video/${encodeURIComponent(itemId)}/master.m3u8${qs ? `?${qs}` : ''}`;
  }, [itemId, info?.mediaSourceId, audioIdx, subIdx]);

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    let cancelled = false;
    let hlsInstance: { destroy: () => void } | null = null;
    setLoading(true);
    setError(null);

    const seekOnReady = () => {
      if (resumeTimeRef.current > 1 && video) {
        try {
          video.currentTime = resumeTimeRef.current;
        } catch {
          // ignore seek errors before duration ready
        }
        resumeTimeRef.current = 0;
      }
      setLoading(false);
    };

    const canNativeHLS =
      video.canPlayType('application/vnd.apple.mpegurl') !== '' ||
      video.canPlayType('application/x-mpegURL') !== '';

    if (canNativeHLS) {
      video.src = masterUrl;
      video.addEventListener('loadedmetadata', seekOnReady, { once: true });
      void video.play().catch(() => {});
    } else {
      void import('hls.js')
        .then(({ default: Hls }) => {
          if (cancelled || !videoRef.current) return;
          if (!Hls.isSupported()) {
            setError('HLS playback is not supported in this browser. Use External Player.');
            setLoading(false);
            return;
          }
          const hls = new Hls({
            enableWorker: true,
            lowLatencyMode: false,
            maxBufferLength: 30,
          });
          hlsInstance = hls;
          hls.loadSource(masterUrl);
          hls.attachMedia(videoRef.current);
          hls.on(Hls.Events.MANIFEST_PARSED, () => {
            seekOnReady();
            void videoRef.current?.play().catch(() => {});
          });
          hls.on(Hls.Events.ERROR, (_evt, data) => {
            if (data.fatal) {
              setError('Unable to stream Jellyfin HLS. Try External Player or check Jellyfin.');
              setLoading(false);
            }
          });
        })
        .catch(() => {
          if (!cancelled) {
            setError('Failed to load HLS player module.');
            setLoading(false);
          }
        });
    }

    return () => {
      cancelled = true;
      video.removeEventListener('loadedmetadata', seekOnReady);
      if (hlsInstance) {
        hlsInstance.destroy();
      } else {
        video.removeAttribute('src');
        video.load();
      }
    };
  }, [masterUrl]);

  const handleTrackSwitch = (kind: 'audio' | 'sub', nextIdx: number | null) => {
    if (videoRef.current && videoRef.current.currentTime > 0) {
      resumeTimeRef.current = videoRef.current.currentTime;
    }
    if (kind === 'audio') setAudioIdx(nextIdx);
    else setSubIdx(nextIdx);
    setTracksOpen(false);
  };

  const hasTracks =
    (info?.audioTracks.length ?? 0) > 0 || (info?.subtitleTracks.length ?? 0) > 0;

  return (
    <div className="relative h-full w-full bg-black" data-testid="jellyfin-video-surface">
      <video
        ref={videoRef}
        controls
        playsInline
        className="h-full w-full bg-black"
        onPlay={() => {
          window.dispatchEvent(new CustomEvent('higgswatch:video-play'));
          onPlaybackStart?.();
        }}
        onTimeUpdate={(e) => {
          const v = e.currentTarget;
          if (v.duration && Number.isFinite(v.duration) && v.duration > 0) {
            onProgressRatio(v.currentTime / v.duration);
          }
        }}
        onEnded={onEnded}
        onCanPlay={() => setLoading(false)}
      />

      {loading && !error && (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center bg-black/40">
          <Loader2 className="h-7 w-7 animate-spin text-white/80" />
        </div>
      )}

      {error && (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-black/85 px-6 text-center">
          <p className="max-w-md text-[14.5px] font-medium text-white/85">{error}</p>
        </div>
      )}

      {/* Frosted Audio & Subtitles Track Selector */}
      {hasTracks && (
        <div className="absolute top-3 right-3 z-20">
          <button
            type="button"
            data-testid="jellyfin-tracks-btn"
            onClick={() => setTracksOpen((v) => !v)}
            className="tv-hero-btn-glass inline-flex h-8 items-center gap-1.5 rounded-full px-3 text-[12px] font-semibold cursor-pointer"
          >
            <SlidersHorizontal className="h-3.5 w-3.5" />
            <span>Audio &amp; Subs</span>
          </button>

          {tracksOpen && (
            <div
              data-testid="jellyfin-tracks-popover"
              className="mt-2 w-64 max-h-72 overflow-y-auto rounded-[16px] border border-white/15 bg-neutral-950/92 p-3 text-white shadow-2xl backdrop-blur-xl"
            >
              {(info?.audioTracks.length ?? 0) > 0 && (
                <div className="mb-2.5">
                  <p className="mb-1.5 flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-[0.06em] text-white/55">
                    <Volume2 className="h-3.5 w-3.5" />
                    <span>Audio</span>
                  </p>
                  <div className="space-y-1">
                    {info!.audioTracks.map((t) => {
                      const active = audioIdx === t.index;
                      return (
                        <button
                          key={`a-${t.index}`}
                          type="button"
                          onClick={() => handleTrackSwitch('audio', t.index)}
                          className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12.5px] font-medium cursor-pointer transition-colors ${
                            active
                              ? 'bg-white text-black'
                              : 'text-white/85 hover:bg-white/10'
                          }`}
                        >
                          <span className="truncate">{t.displayTitle}</span>
                          {active && <Check className="h-3.5 w-3.5 shrink-0" />}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {(info?.subtitleTracks.length ?? 0) > 0 && (
                <div>
                  <p className="mb-1.5 flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-[0.06em] text-white/55">
                    <Subtitles className="h-3.5 w-3.5" />
                    <span>Subtitles</span>
                  </p>
                  <div className="space-y-1">
                    <button
                      type="button"
                      onClick={() => handleTrackSwitch('sub', -1)}
                      className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12.5px] font-medium cursor-pointer transition-colors ${
                        subIdx === null || subIdx < 0
                          ? 'bg-white text-black'
                          : 'text-white/85 hover:bg-white/10'
                      }`}
                    >
                      <span>Off</span>
                      {(subIdx === null || subIdx < 0) && <Check className="h-3.5 w-3.5 shrink-0" />}
                    </button>
                    {info!.subtitleTracks.map((t) => {
                      const active = subIdx === t.index;
                      return (
                        <button
                          key={`s-${t.index}`}
                          type="button"
                          onClick={() => handleTrackSwitch('sub', t.index)}
                          className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12.5px] font-medium cursor-pointer transition-colors ${
                            active
                              ? 'bg-white text-black'
                              : 'text-white/85 hover:bg-white/10'
                          }`}
                        >
                          <span className="truncate">{t.displayTitle}</span>
                          {active && <Check className="h-3.5 w-3.5 shrink-0" />}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

interface JellyfinTheaterModalProps {
  open: boolean;
  title: string;
  mediaId: string;
  partId?: string;
  isMovie?: boolean;
  seasonNum: number | null;
  episodeNum: number | null;
  episodeTitle?: string;
  jellyfinItemId: string;
  jellyfinConfig: JellyfinConfigLike | null;
  episodes: PartEpisode[];
  currentProgress?: number;
  sourceSwitcherSlot?: React.ReactNode;
  onClose: () => void;
  onMarkWatched: (episodeNum: number | null) => void;
}

/**
 * Jellyfin HLS theater modal mounted inside the shared MediaTheater shell.
 * Supports Anime episodes and Movies, Audio/Subtitle switching, External Player
 * handoff (VLC / Infuse / copy stream URL / Jellyfin Web), and >= 90% completion.
 */
export function JellyfinTheaterModal({
  open,
  title,
  mediaId,
  partId,
  isMovie = false,
  seasonNum,
  episodeNum,
  episodeTitle,
  jellyfinItemId,
  jellyfinConfig,
  episodes,
  currentProgress = 0,
  sourceSwitcherSlot,
  onClose,
  onMarkWatched,
}: JellyfinTheaterModalProps) {
  const [currentItemId, setCurrentItemId] = useState(jellyfinItemId);
  const [currentEpisodeNum, setCurrentEpisodeNum] = useState<number | null>(episodeNum);
  const [showCompletePrompt, setShowCompletePrompt] = useState(false);
  const [externalMenuOpen, setExternalMenuOpen] = useState(false);
  const [copiedUrl, setCopiedUrl] = useState(false);
  const promptedRef = useRef(false);

  useEffect(() => {
    if (open) {
      setCurrentItemId(jellyfinItemId);
      setCurrentEpisodeNum(episodeNum);
      setShowCompletePrompt(false);
      setExternalMenuOpen(false);
      promptedRef.current = false;
    }
  }, [open, jellyfinItemId, episodeNum]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  const playableEpisodes = episodes.filter((e) => e.jellyfinEpisodeId);
  const currentEpisodeObj = playableEpisodes.find((e) => e.episodeNum === currentEpisodeNum);

  const handleProgressRatio = useCallback(
    (ratio: number) => {
      if (promptedRef.current) return;
      if (isMovie) {
        if (ratio >= 0.9) {
          promptedRef.current = true;
          setShowCompletePrompt(true);
        }
        return;
      }
      if (
        completionPromptDue({
          ratio,
          episodeNum: currentEpisodeNum,
          currentProgress,
        })
      ) {
        promptedRef.current = true;
        setShowCompletePrompt(true);
      }
    },
    [isMovie, currentEpisodeNum, currentProgress]
  );

  const handleEnded = useCallback(() => {
    if (promptedRef.current) return;
    if (isMovie) {
      promptedRef.current = true;
      setShowCompletePrompt(true);
      return;
    }
    if (
      completionPromptDue({
        ended: true,
        episodeNum: currentEpisodeNum,
        currentProgress,
      })
    ) {
      promptedRef.current = true;
      setShowCompletePrompt(true);
    }
  }, [isMovie, currentEpisodeNum, currentProgress]);

  const selectEpisodeByNum = (epNum: number) => {
    const ep = playableEpisodes.find((e) => e.episodeNum === epNum);
    if (!ep?.jellyfinEpisodeId) return;
    setCurrentEpisodeNum(ep.episodeNum);
    setCurrentItemId(ep.jellyfinEpisodeId);
    promptedRef.current = false;
    setShowCompletePrompt(ep.episodeNum > currentProgress);
  };

  const epLabel = formatEpisodeLabel(seasonNum, currentEpisodeNum);
  const subtitle = isMovie
    ? 'Jellyfin · Local HLS'
    : [epLabel, currentEpisodeObj?.title || episodeTitle, 'Jellyfin']
        .filter(Boolean)
        .join(' · ');

  const proxyMasterFullUrl =
    typeof window !== 'undefined'
      ? `${window.location.origin}/api/v1/jellyfin/video/${encodeURIComponent(currentItemId)}/master.m3u8`
      : `/api/v1/jellyfin/video/${encodeURIComponent(currentItemId)}/master.m3u8`;

  const triggerExternalHandoff = (href: string) => {
    recordExternalLaunch({
      mediaId,
      partId,
      episodeNum: currentEpisodeNum,
      seasonNum,
      label: epLabel || title,
    });
    setExternalMenuOpen(false);
    window.open(href, '_blank', 'noopener,noreferrer');
  };

  const handleCopyStream = () => {
    if (navigator.clipboard) {
      void navigator.clipboard.writeText(proxyMasterFullUrl);
      setCopiedUrl(true);
      window.setTimeout(() => setCopiedUrl(false), 1800);
    }
    recordExternalLaunch({
      mediaId,
      partId,
      episodeNum: currentEpisodeNum,
      seasonNum,
      label: epLabel || title,
    });
  };

  const needsWatchedPrompt = isMovie
    ? showCompletePrompt
    : currentEpisodeNum !== null &&
      (showCompletePrompt || currentEpisodeNum > currentProgress);

  const externalButtonSlot = (
    <div className="relative flex items-center gap-2">
      {sourceSwitcherSlot}
      <button
        type="button"
        data-testid="jellyfin-external-player-btn"
        onClick={() => setExternalMenuOpen((v) => !v)}
        className="tv-hero-btn-glass inline-flex h-8 items-center gap-1.5 rounded-full px-3 text-[12px] font-semibold cursor-pointer"
      >
        <span>External Player</span>
        <ExternalLink className="h-3.5 w-3.5" />
      </button>
      {externalMenuOpen && (
        <div
          data-testid="jellyfin-external-menu"
          className="absolute top-10 right-0 z-30 w-52 rounded-[14px] border border-white/15 bg-neutral-950/95 p-1.5 text-white shadow-2xl backdrop-blur-xl"
        >
          <button
            type="button"
            onClick={() => triggerExternalHandoff(`vlc://${proxyMasterFullUrl}`)}
            className="flex w-full items-center justify-between rounded-lg px-3 py-2 text-left text-[12.5px] font-medium hover:bg-white/10 cursor-pointer"
          >
            <span>Open in VLC</span>
            <ExternalLink className="h-3.5 w-3.5 opacity-70" />
          </button>
          <button
            type="button"
            onClick={() =>
              triggerExternalHandoff(
                `infuse://x-callback-url/play?url=${encodeURIComponent(proxyMasterFullUrl)}`
              )
            }
            className="flex w-full items-center justify-between rounded-lg px-3 py-2 text-left text-[12.5px] font-medium hover:bg-white/10 cursor-pointer"
          >
            <span>Open in Infuse</span>
            <ExternalLink className="h-3.5 w-3.5 opacity-70" />
          </button>
          <button
            type="button"
            onClick={() =>
              triggerExternalHandoff(jellyfinDeepLink(jellyfinConfig, currentItemId))
            }
            className="flex w-full items-center justify-between rounded-lg px-3 py-2 text-left text-[12.5px] font-medium hover:bg-white/10 cursor-pointer"
          >
            <span>Open in Jellyfin Web</span>
            <ExternalLink className="h-3.5 w-3.5 opacity-70" />
          </button>
          <button
            type="button"
            onClick={handleCopyStream}
            className="flex w-full items-center justify-between rounded-lg px-3 py-2 text-left text-[12.5px] font-medium hover:bg-white/10 cursor-pointer"
          >
            <span>{copiedUrl ? 'Stream URL Copied' : 'Copy HLS Stream URL'}</span>
            {copiedUrl ? (
              <Check className="h-3.5 w-3.5" />
            ) : (
              <Copy className="h-3.5 w-3.5 opacity-70" />
            )}
          </button>
        </div>
      )}
    </div>
  );

  return (
    <MediaTheater
      open={open}
      sourceType="jellyfin"
      title={title}
      subtitle={subtitle}
      episodes={
        isMovie
          ? []
          : playableEpisodes.map((e) => ({
              episodeNum: e.episodeNum,
              title: e.title,
            }))
      }
      currentEpisodeNum={currentEpisodeNum}
      needsWatchedPrompt={needsWatchedPrompt}
      completionLabel={isMovie ? title : epLabel || `Episode ${currentEpisodeNum ?? ''}`}
      sourceSwitcherSlot={externalButtonSlot}
      onSelectEpisode={selectEpisodeByNum}
      onMarkWatched={(epNum) => {
        onMarkWatched(epNum);
        setShowCompletePrompt(false);
      }}
      onMarkAndNext={(epNum, nextNum) => {
        onMarkWatched(epNum);
        selectEpisodeByNum(nextNum);
      }}
      onClose={onClose}
      testId="jellyfin-theater-modal"
    >
      <JellyfinVideoSurface
        itemId={currentItemId}
        onProgressRatio={handleProgressRatio}
        onEnded={handleEnded}
      />
    </MediaTheater>
  );
}
