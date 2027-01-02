import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Check,
  Copy,
  ExternalLink,
  Gauge,
  Loader2,
  RotateCcw,
  RotateCw,
  SkipForward,
  SlidersHorizontal,
  Subtitles,
  Volume2,
  X,
} from 'lucide-react';
import {
  apiClient,
  type JellyfinMediaStream,
  type JellyfinPlaybackInfo,
} from '../services/api';
import type { JellyfinConfigLike, PartEpisode } from '../types/media';
import {
  completionPromptDue,
  formatEpisodeLabel,
  jellyfinDeepLink,
  recordExternalLaunch,
} from '../utils/playback';
import {
  fetchServerTheaterPrefs,
  loadLocalTheaterPrefs,
  normalizeLangCode,
  persistTheaterPrefsPatch,
  trackLangCode,
} from '../utils/theaterPrefs';
import { MediaTheater } from './MediaTheater';

interface TheaterSubmenuPortalProps {
  open: boolean;
  title: string;
  anchorEl: HTMLElement | null;
  testId: string;
  onClose: () => void;
  children: React.ReactNode;
}

/**
 * Portalized theater submenu rendered into document.body at z-[120] so
 * modal/video overflow-hidden can NEVER clip it.
 * - Mobile (< 640px): monochrome frosted-glass bottom sheet with safe-area padding.
 * - Desktop (>= 640px): viewport-clamped popover flipping upward when space below is tight.
 */
function TheaterSubmenuPortal({
  open,
  title,
  anchorEl,
  testId,
  onClose,
  children,
}: TheaterSubmenuPortalProps) {
  const menuRef = useRef<HTMLDivElement | null>(null);
  const [isMobile, setIsMobile] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth < 640 : false
  );
  const [desktopPos, setDesktopPos] = useState<{
    top?: number;
    bottom?: number;
    left: number;
  }>({ top: 64, left: 16 });

  useEffect(() => {
    if (!open) return;
    const updateLayout = () => {
      const mobile = window.innerWidth < 640;
      setIsMobile(mobile);
      if (!mobile && anchorEl) {
        const rect = anchorEl.getBoundingClientRect();
        const menuWidth = 272;
        const margin = 12;
        const clampedLeft = Math.max(
          margin,
          Math.min(rect.right - menuWidth, window.innerWidth - menuWidth - margin)
        );
        const spaceBelow = window.innerHeight - rect.bottom - margin;
        const spaceAbove = rect.top - margin;
        if (spaceBelow < 260 && spaceAbove > spaceBelow) {
          setDesktopPos({
            bottom: Math.max(margin, window.innerHeight - rect.top + 8),
            left: clampedLeft,
          });
        } else {
          setDesktopPos({
            top: Math.min(window.innerHeight - 120, rect.bottom + 8),
            left: clampedLeft,
          });
        }
      }
    };
    updateLayout();
    window.addEventListener('resize', updateLayout);
    window.addEventListener('scroll', updateLayout, true);
    return () => {
      window.removeEventListener('resize', updateLayout);
      window.removeEventListener('scroll', updateLayout, true);
    };
  }, [open, anchorEl]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
    };
    const onPointerDown = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (!target) return;
      if (menuRef.current?.contains(target)) return;
      if (anchorEl?.contains(target)) return;
      onClose();
    };
    window.addEventListener('keydown', onKey, true);
    document.addEventListener('mousedown', onPointerDown);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      document.removeEventListener('mousedown', onPointerDown);
    };
  }, [open, onClose, anchorEl]);

  if (!open || typeof document === 'undefined') return null;

  if (isMobile) {
    return createPortal(
      <div
        className="fixed inset-0 z-[120] flex items-end justify-center bg-black/65 backdrop-blur-sm"
        role="dialog"
        aria-modal="true"
        aria-label={title}
        onClick={(e) => {
          if (e.target === e.currentTarget) onClose();
        }}
      >
        <div
          ref={menuRef}
          data-testid={testId}
          className="fixed inset-x-3 bottom-3 z-[121] flex max-h-[70dvh] flex-col overflow-hidden rounded-[22px] border border-white/15 bg-neutral-950/95 text-white shadow-2xl backdrop-blur-xl pb-[env(safe-area-inset-bottom)]"
        >
          <div className="flex shrink-0 items-center justify-between border-b border-white/10 px-4 py-3">
            <p className="text-[14.5px] font-bold">{title}</p>
            <button
              type="button"
              aria-label={`Close ${title}`}
              onClick={onClose}
              className="tv-hero-btn-glass flex h-9 w-9 items-center justify-center rounded-full cursor-pointer"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-3">
            {children}
          </div>
        </div>
      </div>,
      document.body
    );
  }

  return createPortal(
    <div
      ref={menuRef}
      data-testid={testId}
      role="menu"
      aria-label={title}
      className="fixed z-[120] w-[272px] max-h-72 overflow-y-auto overscroll-contain rounded-[16px] border border-white/15 bg-neutral-950/95 p-3 text-white shadow-2xl backdrop-blur-xl"
      style={{
        top: desktopPos.top,
        bottom: desktopPos.bottom,
        left: desktopPos.left,
      }}
    >
      {children}
    </div>,
    document.body
  );
}

export type JellyfinVideoQuality = 'original' | '1080p' | '720p' | '480p';

const JELLYFIN_QUALITY_OPTIONS: Array<{
  value: JellyfinVideoQuality;
  label: string;
  detail: string;
}> = [
  { value: 'original', label: 'Original', detail: 'Full quality · Direct / max bitrate' },
  { value: '1080p', label: '1080p', detail: 'Up to 12 Mbps' },
  { value: '720p', label: '720p', detail: 'Up to 4 Mbps' },
  { value: '480p', label: '480p', detail: 'Up to 1.5 Mbps · Data saver' },
];

const JELLYFIN_SEEK_STEP_SEC = 5;

function isSignsOrForcedSub(t: JellyfinMediaStream): boolean {
  const title = (t.displayTitle ?? '').trim();
  return /\b(signs|songs|forced|s&s)\b/i.test(title);
}

function isTextSubtitle(t: JellyfinMediaStream): boolean {
  const codec = (t.codec ?? '').trim().toLowerCase();
  return codec === 'ass' || codec === 'ssa' || codec === 'srt' || codec === 'subrip' || codec === 'vtt' || codec === 'webvtt';
}

/**
 * Pick audio track matching the persisted preferred language (default 'jpn' = Japanese dub),
 * falling back to Japanese -> Jellyfin default -> first track.
 */
export function pickDefaultAudioTrack(
  tracks: JellyfinMediaStream[],
  preferredLang = 'jpn'
): JellyfinMediaStream | undefined {
  const want = normalizeLangCode(preferredLang) || 'jpn';
  const matched = tracks.filter((t) => trackLangCode(t) === want);
  if (matched.length > 0) {
    return matched.find((t) => t.isDefault) ?? matched[0];
  }
  if (want !== 'jpn') {
    const jpTracks = tracks.filter((t) => trackLangCode(t) === 'jpn');
    if (jpTracks.length > 0) {
      return jpTracks.find((t) => t.isDefault) ?? jpTracks[0];
    }
  }
  return tracks.find((t) => t.isDefault) ?? tracks[0];
}

/**
 * Pick subtitle track matching the persisted preferred language (default 'eng' = English subs;
 * 'off' disables subtitles). Prefers full dialogue text subtitles over Signs/Songs/Forced.
 */
export function pickDefaultSubtitleTrack(
  tracks: JellyfinMediaStream[],
  preferredLang = 'eng'
): JellyfinMediaStream | undefined {
  const want = normalizeLangCode(preferredLang) || 'eng';
  if (want === 'off') return undefined;
  const matched = tracks.filter((t) => trackLangCode(t) === want);
  if (matched.length > 0) {
    const full = matched.filter((t) => !isSignsOrForcedSub(t));
    if (full.length > 0) {
      const fullText = full.filter(isTextSubtitle);
      if (fullText.length > 0) {
        return fullText.find((t) => t.isDefault) ?? fullText[0];
      }
      return full.find((t) => t.isDefault) ?? full[0];
    }
    return matched.find((t) => t.isDefault) ?? matched[0];
  }
  return tracks.find((t) => t.isDefault);
}

interface JellyfinVideoSurfaceProps {
  itemId: string;
  mediaSourceId?: string;
  quality: JellyfinVideoQuality;
  audioIdx: number | null;
  subIdx: number | null;
  ready?: boolean;
  videoRef: React.RefObject<HTMLVideoElement | null>;
  resumeTimeRef: React.MutableRefObject<number>;
  onProgressRatio: (ratio: number) => void;
  onEnded: () => void;
  onPlaybackStart?: () => void;
}

/**
 * Pure lazy-loaded HLS video playback surface for local Jellyfin items.
 * Zero floating buttons over <video> so iOS Safari native inline controls
 * are never obstructed.
 */
export function JellyfinVideoSurface({
  itemId,
  mediaSourceId,
  quality,
  audioIdx,
  subIdx,
  ready = true,
  videoRef,
  resumeTimeRef,
  onProgressRatio,
  onEnded,
  onPlaybackStart,
}: JellyfinVideoSurfaceProps) {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const masterUrl = useMemo(() => {
    const params = new URLSearchParams();
    if (mediaSourceId) params.set('mediaSourceId', mediaSourceId);
    params.set('quality', quality);
    if (audioIdx !== null) params.set('audioStreamIndex', String(audioIdx));
    if (subIdx !== null && subIdx >= 0) params.set('subtitleStreamIndex', String(subIdx));
    const qs = params.toString();
    return `/api/v1/jellyfin/video/${encodeURIComponent(itemId)}/master.m3u8${qs ? `?${qs}` : ''}`;
  }, [itemId, mediaSourceId, quality, audioIdx, subIdx]);

  useEffect(() => {
    const video = videoRef.current;
    if (!video || !ready) return;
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
            startLevel: -1,
            capLevelToPlayerSize: false,
            abrEwmaDefaultEstimate: 20_000_000,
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
  }, [masterUrl, ready, videoRef, resumeTimeRef]);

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
 * Places Audio & Subs, External Player, and source switcher in the frosted
 * control bar outside the <video> frame, with all submenus portaled into
 * document.body (mobile frosted bottom sheet / desktop viewport-clamped popover).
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
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const resumeTimeRef = useRef<number>(0);
  const qualityBtnRef = useRef<HTMLButtonElement | null>(null);
  const tracksBtnRef = useRef<HTMLButtonElement | null>(null);
  const externalBtnRef = useRef<HTMLButtonElement | null>(null);

  const [currentItemId, setCurrentItemId] = useState(jellyfinItemId);
  const [currentEpisodeNum, setCurrentEpisodeNum] = useState<number | null>(episodeNum);
  const [showCompletePrompt, setShowCompletePrompt] = useState(false);
  const [info, setInfo] = useState<JellyfinPlaybackInfo | null>(null);
  const [tracksReady, setTracksReady] = useState(false);
  const [quality, setQuality] = useState<JellyfinVideoQuality>(
    () => loadLocalTheaterPrefs().quality
  );
  const [audioIdx, setAudioIdx] = useState<number | null>(null);
  const [subIdx, setSubIdx] = useState<number | null>(null);
  const [autoPlayNext, setAutoPlayNext] = useState<boolean>(
    () => loadLocalTheaterPrefs().autoplayNext
  );
  const [qualityOpen, setQualityOpen] = useState(false);
  const [tracksOpen, setTracksOpen] = useState(false);
  const [externalMenuOpen, setExternalMenuOpen] = useState(false);
  const [copiedUrl, setCopiedUrl] = useState(false);
  const promptedRef = useRef(false);

  const toggleAutoPlayNext = () => {
    setAutoPlayNext((prev) => {
      const next = !prev;
      persistTheaterPrefsPatch({ autoplayNext: next });
      return next;
    });
  };

  useEffect(() => {
    if (open) {
      setCurrentItemId(jellyfinItemId);
      setCurrentEpisodeNum(episodeNum);
      setShowCompletePrompt(false);
      setQualityOpen(false);
      setTracksOpen(false);
      setExternalMenuOpen(false);
      promptedRef.current = false;
    }
  }, [open, jellyfinItemId, episodeNum]);

  // Fetch server-persisted playback prefs + track info together so track selection
  // and autoplay/quality stay persistent across mid-playback exits and all devices.
  useEffect(() => {
    if (!open || !currentItemId) return;
    let cancelled = false;
    setInfo(null);
    setTracksReady(false);
    setAudioIdx(null);
    setSubIdx(null);
    setTracksOpen(false);
    void Promise.all([
      fetchServerTheaterPrefs(),
      apiClient.jellyfinVideoInfo(currentItemId).catch(() => null),
    ]).then(([prefs, res]) => {
      if (cancelled) return;
      setAutoPlayNext(prefs.autoplayNext);
      setQuality(prefs.quality);
      if (res) {
        setInfo(res);
        const defAudio = pickDefaultAudioTrack(res.audioTracks, prefs.audioLang);
        if (defAudio) setAudioIdx(defAudio.index);
        const defSub = pickDefaultSubtitleTrack(res.subtitleTracks, prefs.subtitleLang);
        setSubIdx(defSub ? defSub.index : -1);
      }
      setTracksReady(true);
    });
    return () => {
      cancelled = true;
    };
  }, [open, currentItemId]);

  const seekBy = useCallback((deltaSec: number) => {
    const video = videoRef.current;
    if (!video || !Number.isFinite(video.currentTime)) return;
    const maxTime =
      Number.isFinite(video.duration) && video.duration > 0
        ? video.duration
        : Infinity;
    try {
      video.currentTime = Math.max(0, Math.min(maxTime, video.currentTime + deltaSec));
    } catch {
      // ignore seek errors before metadata ready
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (qualityOpen) {
          setQualityOpen(false);
          return;
        }
        if (tracksOpen) {
          setTracksOpen(false);
          return;
        }
        if (externalMenuOpen) {
          setExternalMenuOpen(false);
          return;
        }
        onClose();
        return;
      }

      if (
        (e.key === 'ArrowLeft' || e.key === 'ArrowRight') &&
        !e.metaKey &&
        !e.ctrlKey &&
        !e.altKey &&
        !e.shiftKey &&
        !qualityOpen &&
        !tracksOpen &&
        !externalMenuOpen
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
        seekBy(e.key === 'ArrowLeft' ? -JELLYFIN_SEEK_STEP_SEC : JELLYFIN_SEEK_STEP_SEC);
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [open, onClose, qualityOpen, tracksOpen, externalMenuOpen, seekBy]);

  useEffect(() => {
    if (!open || typeof navigator === 'undefined' || !('mediaSession' in navigator)) {
      return;
    }
    const ms = navigator.mediaSession;
    try {
      ms.setActionHandler('seekbackward', () => {
        seekBy(-JELLYFIN_SEEK_STEP_SEC);
      });
      ms.setActionHandler('seekforward', () => {
        seekBy(JELLYFIN_SEEK_STEP_SEC);
      });
    } catch {
      // ignore browsers that do not support these mediaSession actions
    }
    return () => {
      try {
        ms.setActionHandler('seekbackward', null);
        ms.setActionHandler('seekforward', null);
      } catch {
        // ignore
      }
    };
  }, [open, seekBy]);

  const playableEpisodes = useMemo(
    () =>
      episodes
        .filter((e) => e.jellyfinEpisodeId)
        .sort((a, b) => a.episodeNum - b.episodeNum),
    [episodes]
  );
  const currentEpisodeIndex = playableEpisodes.findIndex(
    (e) => e.episodeNum === currentEpisodeNum
  );
  const currentEpisodeObj =
    currentEpisodeIndex >= 0 ? playableEpisodes[currentEpisodeIndex] : undefined;
  const nextEpisodeObj =
    currentEpisodeIndex >= 0 && currentEpisodeIndex < playableEpisodes.length - 1
      ? playableEpisodes[currentEpisodeIndex + 1]
      : undefined;

  const handleQualitySwitch = (nextQuality: JellyfinVideoQuality) => {
    persistTheaterPrefsPatch({ quality: nextQuality });
    if (nextQuality === quality) {
      setQualityOpen(false);
      return;
    }
    if (videoRef.current && videoRef.current.currentTime > 0) {
      resumeTimeRef.current = videoRef.current.currentTime;
    }
    setQuality(nextQuality);
    setQualityOpen(false);
  };

  const handleTrackSwitch = (kind: 'audio' | 'sub', nextIdx: number | null) => {
    if (videoRef.current && videoRef.current.currentTime > 0) {
      resumeTimeRef.current = videoRef.current.currentTime;
    }
    if (kind === 'audio') {
      setAudioIdx(nextIdx);
      const chosen = info?.audioTracks.find((t) => t.index === nextIdx);
      const lang = chosen ? trackLangCode(chosen) : '';
      if (lang) persistTheaterPrefsPatch({ audioLang: lang });
    } else {
      setSubIdx(nextIdx);
      if (nextIdx === null || nextIdx < 0) {
        persistTheaterPrefsPatch({ subtitleLang: 'off' });
      } else {
        const chosen = info?.subtitleTracks.find((t) => t.index === nextIdx);
        const lang = chosen ? trackLangCode(chosen) : '';
        if (lang) persistTheaterPrefsPatch({ subtitleLang: lang });
      }
    }
    setTracksOpen(false);
  };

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

  const selectEpisodeByNum = useCallback(
    (epNum: number) => {
      const ep = playableEpisodes.find((e) => e.episodeNum === epNum);
      if (!ep?.jellyfinEpisodeId) return;
      resumeTimeRef.current = 0;
      setCurrentEpisodeNum(ep.episodeNum);
      setCurrentItemId(ep.jellyfinEpisodeId);
      promptedRef.current = false;
      setShowCompletePrompt(ep.episodeNum > currentProgress);
    },
    [playableEpisodes, currentProgress]
  );

  const handleEnded = useCallback(() => {
    if (!isMovie && autoPlayNext && nextEpisodeObj?.jellyfinEpisodeId) {
      if (currentEpisodeNum !== null && currentEpisodeNum > currentProgress) {
        onMarkWatched(currentEpisodeNum);
      }
      selectEpisodeByNum(nextEpisodeObj.episodeNum);
      return;
    }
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
  }, [
    isMovie,
    autoPlayNext,
    nextEpisodeObj,
    currentEpisodeNum,
    currentProgress,
    onMarkWatched,
    selectEpisodeByNum,
  ]);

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

  const hasTracks =
    (info?.audioTracks.length ?? 0) > 0 || (info?.subtitleTracks.length ?? 0) > 0;

  const needsWatchedPrompt = isMovie
    ? showCompletePrompt
    : currentEpisodeNum !== null &&
      (showCompletePrompt || currentEpisodeNum > currentProgress);

  const activeQualityLabel =
    quality === 'original' && info?.videoHeight
      ? `Original (${info.videoHeight}p)`
      : JELLYFIN_QUALITY_OPTIONS.find((q) => q.value === quality)?.label ?? 'Original';

  const controlsBar = (
    <>
      <div className="flex flex-wrap items-center gap-2">{sourceSwitcherSlot}</div>
      <div className="flex flex-wrap items-center gap-2">
        <div className="inline-flex items-center gap-1">
          <button
            type="button"
            data-testid="jellyfin-seek-back-btn"
            aria-label="Skip back 5 seconds"
            onClick={() => seekBy(-JELLYFIN_SEEK_STEP_SEC)}
            className="tv-hero-btn-glass inline-flex min-h-[36px] items-center gap-1 rounded-full px-3 text-[12.5px] font-semibold cursor-pointer"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            <span>-5s</span>
          </button>
          <button
            type="button"
            data-testid="jellyfin-seek-fwd-btn"
            aria-label="Skip forward 5 seconds"
            onClick={() => seekBy(JELLYFIN_SEEK_STEP_SEC)}
            className="tv-hero-btn-glass inline-flex min-h-[36px] items-center gap-1 rounded-full px-3 text-[12.5px] font-semibold cursor-pointer"
          >
            <span>+5s</span>
            <RotateCw className="h-3.5 w-3.5" />
          </button>
        </div>
        {!isMovie && (
          <button
            type="button"
            data-testid="jellyfin-autoplay-btn"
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
        )}
        <button
          ref={qualityBtnRef}
          type="button"
          data-testid="jellyfin-quality-btn"
          aria-expanded={qualityOpen}
          onClick={() => {
            setTracksOpen(false);
            setExternalMenuOpen(false);
            setQualityOpen((v) => !v);
          }}
          className="tv-hero-btn-glass inline-flex min-h-[36px] items-center gap-1.5 rounded-full px-3.5 text-[12.5px] font-semibold cursor-pointer"
        >
          <Gauge className="h-3.5 w-3.5" />
          <span>{activeQualityLabel}</span>
        </button>
        {hasTracks && (
          <button
            ref={tracksBtnRef}
            type="button"
            data-testid="jellyfin-tracks-btn"
            aria-expanded={tracksOpen}
            onClick={() => {
              setQualityOpen(false);
              setExternalMenuOpen(false);
              setTracksOpen((v) => !v);
            }}
            className="tv-hero-btn-glass inline-flex min-h-[36px] items-center gap-1.5 rounded-full px-3.5 text-[12.5px] font-semibold cursor-pointer"
          >
            <SlidersHorizontal className="h-3.5 w-3.5" />
            <span>Audio &amp; Subs</span>
          </button>
        )}
        <button
          ref={externalBtnRef}
          type="button"
          data-testid="jellyfin-external-player-btn"
          aria-expanded={externalMenuOpen}
          onClick={() => {
            setQualityOpen(false);
            setTracksOpen(false);
            setExternalMenuOpen((v) => !v);
          }}
          className="tv-hero-btn-glass inline-flex min-h-[36px] items-center gap-1.5 rounded-full px-3.5 text-[12.5px] font-semibold cursor-pointer"
        >
          <span>External Player</span>
          <ExternalLink className="h-3.5 w-3.5" />
        </button>
      </div>
    </>
  );

  return (
    <>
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
        onClose={onClose}
        testId="jellyfin-theater-modal"
      >
        <JellyfinVideoSurface
          itemId={currentItemId}
          mediaSourceId={info?.mediaSourceId}
          quality={quality}
          audioIdx={audioIdx}
          subIdx={subIdx}
          ready={tracksReady}
          videoRef={videoRef}
          resumeTimeRef={resumeTimeRef}
          onProgressRatio={handleProgressRatio}
          onEnded={handleEnded}
        />
      </MediaTheater>

      {/* Portalized Quality Menu (Mobile Bottom Sheet / Desktop Popover) */}
      <TheaterSubmenuPortal
        open={open && qualityOpen}
        title="Video Quality"
        anchorEl={qualityBtnRef.current}
        testId="jellyfin-quality-popover"
        onClose={() => setQualityOpen(false)}
      >
        <div className="space-y-1">
          {JELLYFIN_QUALITY_OPTIONS.map((opt) => {
            const active = quality === opt.value;
            const label =
              opt.value === 'original' && info?.videoHeight
                ? `Original (${info.videoHeight}p)`
                : opt.label;
            return (
              <button
                key={opt.value}
                type="button"
                onClick={() => handleQualitySwitch(opt.value)}
                className={`flex min-h-[44px] sm:min-h-[38px] w-full items-center justify-between gap-2 rounded-xl px-3 py-2 text-left cursor-pointer transition-colors ${
                  active
                    ? 'bg-white text-black'
                    : 'text-white/85 hover:bg-white/10'
                }`}
              >
                <div className="min-w-0">
                  <p className="truncate text-[13.5px] sm:text-[12.5px] font-semibold">
                    {label}
                  </p>
                  <p
                    className={`truncate text-[11px] ${
                      active ? 'text-black/65' : 'text-white/50'
                    }`}
                  >
                    {opt.detail}
                  </p>
                </div>
                {active && <Check className="h-4 w-4 shrink-0" />}
              </button>
            );
          })}
        </div>
      </TheaterSubmenuPortal>

      {/* Portalized Audio & Subtitles Menu (Mobile Bottom Sheet / Desktop Popover) */}
      <TheaterSubmenuPortal
        open={open && tracksOpen && hasTracks}
        title="Audio & Subtitles"
        anchorEl={tracksBtnRef.current}
        testId="jellyfin-tracks-popover"
        onClose={() => setTracksOpen(false)}
      >
        {(info?.audioTracks.length ?? 0) > 0 && (
          <div className="mb-3" data-testid="jellyfin-audio-section">
            <p className="mb-1.5 flex items-center gap-1.5 px-1 text-[11px] font-semibold uppercase tracking-[0.06em] text-white/55">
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
                    className={`flex min-h-[44px] sm:min-h-[36px] w-full items-center justify-between gap-2 rounded-xl px-3 py-2 text-left text-[13.5px] sm:text-[12.5px] font-medium cursor-pointer transition-colors ${
                      active
                        ? 'bg-white text-black'
                        : 'text-white/85 hover:bg-white/10'
                    }`}
                  >
                    <span className="truncate">{t.displayTitle}</span>
                    {active && <Check className="h-4 w-4 shrink-0" />}
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {(info?.subtitleTracks.length ?? 0) > 0 && (
          <div data-testid="jellyfin-subtitles-section">
            <p className="mb-1.5 flex items-center gap-1.5 px-1 text-[11px] font-semibold uppercase tracking-[0.06em] text-white/55">
              <Subtitles className="h-3.5 w-3.5" />
              <span>Subtitles</span>
            </p>
            <div className="space-y-1">
              <button
                type="button"
                onClick={() => handleTrackSwitch('sub', -1)}
                className={`flex min-h-[44px] sm:min-h-[36px] w-full items-center justify-between gap-2 rounded-xl px-3 py-2 text-left text-[13.5px] sm:text-[12.5px] font-medium cursor-pointer transition-colors ${
                  subIdx === null || subIdx < 0
                    ? 'bg-white text-black'
                    : 'text-white/85 hover:bg-white/10'
                }`}
              >
                <span>Off</span>
                {(subIdx === null || subIdx < 0) && (
                  <Check className="h-4 w-4 shrink-0" />
                )}
              </button>
              {info!.subtitleTracks.map((t) => {
                const active = subIdx === t.index;
                return (
                  <button
                    key={`s-${t.index}`}
                    type="button"
                    onClick={() => handleTrackSwitch('sub', t.index)}
                    className={`flex min-h-[44px] sm:min-h-[36px] w-full items-center justify-between gap-2 rounded-xl px-3 py-2 text-left text-[13.5px] sm:text-[12.5px] font-medium cursor-pointer transition-colors ${
                      active
                        ? 'bg-white text-black'
                        : 'text-white/85 hover:bg-white/10'
                    }`}
                  >
                    <span className="truncate">{t.displayTitle}</span>
                    {active && <Check className="h-4 w-4 shrink-0" />}
                  </button>
                );
              })}
            </div>
          </div>
        )}
      </TheaterSubmenuPortal>

      {/* Portalized External Player Menu (Mobile Bottom Sheet / Desktop Popover) */}
      <TheaterSubmenuPortal
        open={open && externalMenuOpen}
        title="External Player"
        anchorEl={externalBtnRef.current}
        testId="jellyfin-external-menu"
        onClose={() => setExternalMenuOpen(false)}
      >
        <div className="space-y-1">
          <button
            type="button"
            onClick={() => triggerExternalHandoff(`vlc://${proxyMasterFullUrl}`)}
            className="flex min-h-[44px] sm:min-h-[36px] w-full items-center justify-between rounded-xl px-3 py-2 text-left text-[13.5px] sm:text-[12.5px] font-medium text-white/90 hover:bg-white/10 cursor-pointer"
          >
            <span>Open in VLC</span>
            <ExternalLink className="h-4 w-4 opacity-70" />
          </button>
          <button
            type="button"
            onClick={() =>
              triggerExternalHandoff(
                `infuse://x-callback-url/play?url=${encodeURIComponent(proxyMasterFullUrl)}`
              )
            }
            className="flex min-h-[44px] sm:min-h-[36px] w-full items-center justify-between rounded-xl px-3 py-2 text-left text-[13.5px] sm:text-[12.5px] font-medium text-white/90 hover:bg-white/10 cursor-pointer"
          >
            <span>Open in Infuse</span>
            <ExternalLink className="h-4 w-4 opacity-70" />
          </button>
          <button
            type="button"
            onClick={() =>
              triggerExternalHandoff(jellyfinDeepLink(jellyfinConfig, currentItemId))
            }
            className="flex min-h-[44px] sm:min-h-[36px] w-full items-center justify-between rounded-xl px-3 py-2 text-left text-[13.5px] sm:text-[12.5px] font-medium text-white/90 hover:bg-white/10 cursor-pointer"
          >
            <span>Open in Jellyfin Web</span>
            <ExternalLink className="h-4 w-4 opacity-70" />
          </button>
          <button
            type="button"
            onClick={handleCopyStream}
            className="flex min-h-[44px] sm:min-h-[36px] w-full items-center justify-between rounded-xl px-3 py-2 text-left text-[13.5px] sm:text-[12.5px] font-medium text-white/90 hover:bg-white/10 cursor-pointer"
          >
            <span>{copiedUrl ? 'Stream URL Copied' : 'Copy HLS Stream URL'}</span>
            {copiedUrl ? (
              <Check className="h-4 w-4" />
            ) : (
              <Copy className="h-4 w-4 opacity-70" />
            )}
          </button>
        </div>
      </TheaterSubmenuPortal>
    </>
  );
}
