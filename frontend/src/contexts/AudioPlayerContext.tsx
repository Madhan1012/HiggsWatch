import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import type { MusicTrack } from '../services/api';
import {
  getOfflineTrack,
  updateOfflineTrackDuration,
} from '../services/offlineMusicDb';

export type RepeatMode = 'off' | 'all' | 'one';

interface AudioPlayerContextValue {
  queue: MusicTrack[];
  currentIndex: number;
  currentTrack: MusicTrack | null;
  playing: boolean;
  currentTime: number;
  duration: number;
  volume: number;
  shuffle: boolean;
  repeat: RepeatMode;
  expanded: boolean;
  playbackError: string | null;
  clearPlaybackError: () => void;
  setExpanded: (open: boolean) => void;
  toggleExpanded: () => void;
  playTracks: (
    tracks: MusicTrack[],
    startIndex?: number,
    opts?: { shuffle?: boolean; expand?: boolean }
  ) => void;
  syncPlaylistQueueOrder: (playlistId: string, orderedTracks: MusicTrack[]) => void;
  togglePlay: () => void;
  pause: () => void;
  next: () => void;
  prev: () => void;
  seek: (seconds: number) => void;
  setVolume: (vol: number) => void;
  toggleShuffle: () => void;
  cycleRepeat: () => void;
  selectQueueIndex: (index: number) => void;
  removeFromQueue: (index: number) => void;
  dismiss: () => void;
}

const AudioPlayerContext = createContext<AudioPlayerContextValue | null>(null);

function shuffleIndices(len: number, keepFirst: number): number[] {
  const arr: number[] = [];
  for (let i = 0; i < len; i++) {
    if (i !== keepFirst) arr.push(i);
  }
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return [keepFirst, ...arr];
}

function computeNextIndex(
  qLen: number,
  curIdx: number,
  repeat: RepeatMode,
  shuffle: boolean
): number {
  if (qLen === 0) return -1;
  if (repeat === 'one') return curIdx;
  if (shuffle && qLen > 1) {
    let pick = curIdx;
    while (pick === curIdx) {
      pick = Math.floor(Math.random() * qLen);
    }
    return pick;
  }
  if (curIdx + 1 < qLen) return curIdx + 1;
  if (repeat === 'all') return 0;
  return -1;
}

function hasActiveServiceWorker(): boolean {
  return typeof navigator !== 'undefined' && Boolean(navigator.serviceWorker?.controller);
}

function offlineSwAudioUrl(trackId: string): string {
  return `/__offline_audio__/${encodeURIComponent(trackId)}.mp3`;
}

function ensureMp3Blob(blob: Blob): Blob {
  return blob.type === 'audio/mpeg' ? blob : new Blob([blob], { type: 'audio/mpeg' });
}

function isAbortError(err: unknown): boolean {
  if (!err) return false;
  if (err instanceof DOMException && err.name === 'AbortError') return true;
  if (typeof err === 'object' && 'name' in err && (err as { name?: string }).name === 'AbortError') {
    return true;
  }
  return false;
}

function formatPlayError(err: unknown): string {
  if (err instanceof DOMException) {
    return `Playback error (${err.name})`;
  }
  if (err instanceof Error) {
    return `Playback error: ${err.message}`;
  }
  return 'Playback failed — tap Play to retry';
}

const MEDIA_SESSION_SQUARE_SIZE = 600;

interface NormalizedMediaArt {
  src: string;
  sizes: string;
  type?: string;
}

function loadHtmlImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Image decode failed'));
    img.src = src;
  });
}

/**
 * Renders a crisp 1:1 square (600x600) JPEG Data URL for iOS Lock Screen
 * MediaSession artwork (center-cropped via object-cover math) so iOS displays
 * full square album art with zero left/right pillarbox bars and zero network
 * requests when offline.
 */
async function buildSquareMediaSessionArt(
  artUrl: string
): Promise<NormalizedMediaArt> {
  const img = await loadHtmlImage(artUrl);
  const nw = img.naturalWidth;
  const nh = img.naturalHeight;
  if (nw <= 0 || nh <= 0) {
    throw new Error('Invalid image dimensions');
  }

  const cropSide = Math.min(nw, nh);
  const sx = Math.floor((nw - cropSide) / 2);
  const sy = Math.floor((nh - cropSide) / 2);

  const canvas = document.createElement('canvas');
  canvas.width = MEDIA_SESSION_SQUARE_SIZE;
  canvas.height = MEDIA_SESSION_SQUARE_SIZE;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Canvas 2D context unavailable');
  }

  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(
    img,
    sx,
    sy,
    cropSide,
    cropSide,
    0,
    0,
    MEDIA_SESSION_SQUARE_SIZE,
    MEDIA_SESSION_SQUARE_SIZE
  );

  const squareDataUrl = canvas.toDataURL('image/jpeg', 0.9);
  return {
    src: squareDataUrl,
    sizes: `${MEDIA_SESSION_SQUARE_SIZE}x${MEDIA_SESSION_SQUARE_SIZE}`,
    type: 'image/jpeg',
  };
}

export function AudioPlayerProvider({ children }: { children: React.ReactNode }) {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [queue, setQueue] = useState<MusicTrack[]>([]);
  const [currentIndex, setCurrentIndex] = useState<number>(-1);
  const [playing, setPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [volume, setVolumeState] = useState(0.85);
  const [shuffle, setShuffle] = useState(false);
  const [repeat, setRepeat] = useState<RepeatMode>('off');
  const [expanded, setExpanded] = useState(false);
  const [playbackError, setPlaybackError] = useState<string | null>(null);

  // Refs for synchronous iOS user-gesture & lock-screen `ended` transitions
  const queueRef = useRef<MusicTrack[]>(queue);
  queueRef.current = queue;
  const currentIndexRef = useRef<number>(currentIndex);
  currentIndexRef.current = currentIndex;
  const repeatRef = useRef<RepeatMode>(repeat);
  repeatRef.current = repeat;
  const shuffleRef = useRef<boolean>(shuffle);
  shuffleRef.current = shuffle;

  // Pre-staged / owned Blob Object URLs (fallback when SW controller is inactive)
  const stagedUrlRef = useRef<{ trackId: string; audioUrl: string } | null>(null);
  const activeOwnedUrlRef = useRef<string | null>(null);
  const mediaSessionArtRef = useRef<{
    sourceUrl: string;
    art: NormalizedMediaArt;
  } | null>(null);
  const syncSwappedTrackIdRef = useRef<string | null>(null);
  const fallbackAttemptedRef = useRef<Set<string>>(new Set());
  const stallTimerRef = useRef<number | null>(null);
  const stallRetryCountRef = useRef<number>(0);
  const lastProgressTimeRef = useRef<number>(0);

  const clearStallTimer = useCallback(() => {
    if (stallTimerRef.current !== null) {
      window.clearTimeout(stallTimerRef.current);
      stallTimerRef.current = null;
    }
  }, []);

  const currentTrack =
    currentIndex >= 0 && currentIndex < queue.length ? queue[currentIndex] : null;

  const clearPlaybackError = useCallback(() => setPlaybackError(null), []);

  const revokeStaged = useCallback(() => {
    if (stagedUrlRef.current) {
      URL.revokeObjectURL(stagedUrlRef.current.audioUrl);
      stagedUrlRef.current = null;
    }
  }, []);

  const revokeActiveOwned = useCallback(() => {
    if (activeOwnedUrlRef.current) {
      URL.revokeObjectURL(activeOwnedUrlRef.current);
      activeOwnedUrlRef.current = null;
    }
  }, []);

  const clearMediaSessionArtCache = useCallback(() => {
    mediaSessionArtRef.current = null;
  }, []);

  // Clean up any owned blob URLs and timers on unmount
  useEffect(() => {
    return () => {
      clearStallTimer();
      revokeStaged();
      revokeActiveOwned();
      clearMediaSessionArtCache();
    };
  }, [clearStallTimer, revokeStaged, revokeActiveOwned, clearMediaSessionArtCache]);

  // Resolves the best zero-network URL for an offline track (preferring SW 206 route on iOS/PWA).
  const resolveTrackSrc = useCallback(
    (track: MusicTrack): string => {
      if (track.source === 'offline') {
        if (hasActiveServiceWorker()) {
          revokeActiveOwned();
          return offlineSwAudioUrl(track.id);
        }
        if (stagedUrlRef.current?.trackId === track.id) {
          revokeActiveOwned();
          activeOwnedUrlRef.current = stagedUrlRef.current.audioUrl;
          stagedUrlRef.current = null;
          return activeOwnedUrlRef.current;
        }
        revokeActiveOwned();
        return track.streamUrl;
      }
      revokeActiveOwned();
      return track.streamUrl;
    },
    [revokeActiveOwned]
  );

  // Automatic fallback between SW 206 route and fresh IndexedDB audio/mpeg Blob URL
  const tryOfflineFallback = useCallback(
    async (track: MusicTrack, failedSrc: string): Promise<boolean> => {
      if (track.source !== 'offline') return false;
      if (fallbackAttemptedRef.current.has(track.id)) return false;
      fallbackAttemptedRef.current.add(track.id);

      const el = audioRef.current;
      if (!el) return false;

      try {
        let altSrc: string | null = null;
        if (failedSrc.includes('/__offline_audio__/')) {
          const rec = await getOfflineTrack(track.id);
          if (!rec) return false;
          revokeActiveOwned();
          const url = URL.createObjectURL(ensureMp3Blob(rec.audioBlob));
          activeOwnedUrlRef.current = url;
          altSrc = url;
        } else if (hasActiveServiceWorker()) {
          revokeActiveOwned();
          altSrc = offlineSwAudioUrl(track.id);
        }

        if (!altSrc) return false;
        el.removeAttribute('crossOrigin');
        el.src = altSrc;
        el.load();
        await el.play();
        setPlaying(true);
        setPlaybackError(null);
        return true;
      } catch {
        return false;
      }
    },
    [revokeActiveOwned]
  );

  // Start a specific track synchronously inside a user tap or `ended` callback.
  const startTrackImmediately = useCallback(
    (track: MusicTrack) => {
      const el = audioRef.current;
      if (!el) return;
      clearStallTimer();
      stallRetryCountRef.current = 0;
      lastProgressTimeRef.current = 0;
      setPlaybackError(null);
      fallbackAttemptedRef.current.delete(track.id);

      // Never set crossOrigin on offline tracks (breaks iOS Safari blob / SW audio).
      // Call el.load() after updating src instead of mutating el.currentTime=0 while
      // readyState===0, which can throw InvalidStateError or stall WebKit on iOS Safari.
      el.removeAttribute('crossOrigin');
      const src = resolveTrackSrc(track);
      el.src = src;
      el.load();
      setCurrentTime(0);
      setDuration(track.durationSec ?? 0);

      void el.play().then(
        () => {
          setPlaying(true);
          setPlaybackError(null);
        },
        (err) => {
          if (isAbortError(err)) return;
          void tryOfflineFallback(track, src).then((recovered) => {
            if (!recovered) {
              setPlaying(false);
              setPlaybackError(formatPlayError(err));
            }
          });
        }
      );
    },
    [clearStallTimer, resolveTrackSrc, tryOfflineFallback]
  );

  // Pre-stage next offline track Blob URL only when SW is NOT controlling the page.
  useEffect(() => {
    if (hasActiveServiceWorker()) {
      revokeStaged();
      return;
    }
    let cancelled = false;
    const q = queue;
    const nextIdx =
      repeat === 'one'
        ? -1
        : currentIndex + 1 < q.length
        ? currentIndex + 1
        : repeat === 'all' && q.length > 1
        ? 0
        : -1;

    const nextTrack = nextIdx >= 0 ? q[nextIdx] : null;
    if (!nextTrack || nextTrack.source !== 'offline') {
      revokeStaged();
      return;
    }
    if (stagedUrlRef.current?.trackId === nextTrack.id) {
      return;
    }

    revokeStaged();
    void getOfflineTrack(nextTrack.id).then((rec) => {
      if (cancelled || !rec) return;
      const audioUrl = URL.createObjectURL(ensureMp3Blob(rec.audioBlob));
      stagedUrlRef.current = { trackId: rec.id, audioUrl };
    });

    return () => {
      cancelled = true;
    };
  }, [queue, currentIndex, repeat, revokeStaged]);

  // Load new track when currentTrack changes (skip reload if already started synchronously).
  useEffect(() => {
    const el = audioRef.current;
    if (!el) return;
    if (!currentTrack) {
      el.pause();
      el.removeAttribute('src');
      el.load();
      revokeActiveOwned();
      setPlaying(false);
      setCurrentTime(0);
      setDuration(0);
      setPlaybackError(null);
      return;
    }

    if (syncSwappedTrackIdRef.current === currentTrack.id) {
      syncSwappedTrackIdRef.current = null;
      return;
    }

    startTrackImmediately(currentTrack);
  }, [currentTrack?.id, currentTrack?.source, currentTrack?.streamUrl, revokeActiveOwned, startTrackImmediately]);

  // Sync volume.
  useEffect(() => {
    if (audioRef.current) {
      audioRef.current.volume = volume;
    }
  }, [volume]);

  const advanceSyncIfPossible = useCallback(() => {
    const q = queueRef.current;
    const curIdx = currentIndexRef.current;
    const rep = repeatRef.current;
    const shuf = shuffleRef.current;
    const el = audioRef.current;

    if (q.length === 0) return;

    if (rep === 'one' && el) {
      el.currentTime = 0;
      void el.play().catch((err) => {
        if (!isAbortError(err)) setPlaybackError(formatPlayError(err));
      });
      return;
    }

    const nextIdx = computeNextIndex(q.length, curIdx, rep, shuf);
    if (nextIdx < 0) {
      setPlaying(false);
      return;
    }

    const nextTrack = q[nextIdx];
    if (nextTrack) {
      syncSwappedTrackIdRef.current = nextTrack.id;
      startTrackImmediately(nextTrack);
    }
    setCurrentIndex(nextIdx);
  }, [startTrackImmediately]);

  const next = useCallback(() => {
    advanceSyncIfPossible();
  }, [advanceSyncIfPossible]);

  const prev = useCallback(() => {
    const el = audioRef.current;
    if (el && el.currentTime > 3) {
      el.currentTime = 0;
      setCurrentTime(0);
      return;
    }
    const q = queueRef.current;
    const curIdx = currentIndexRef.current;
    if (q.length === 0) return;
    const prevIdx =
      curIdx > 0 ? curIdx - 1 : repeatRef.current === 'all' ? q.length - 1 : 0;
    const prevTrack = q[prevIdx];
    if (prevTrack) {
      syncSwappedTrackIdRef.current = prevTrack.id;
      startTrackImmediately(prevTrack);
    }
    setCurrentIndex(prevIdx);
  }, [startTrackImmediately]);

  // Audio DOM event listeners (including iOS Safari stall/waiting recovery).
  useEffect(() => {
    const el = audioRef.current;
    if (!el) return;

    const scheduleStallRecovery = () => {
      if (el.paused || el.ended) return;
      if (stallTimerRef.current !== null) return;
      const stalledAt = el.currentTime || 0;
      stallTimerRef.current = window.setTimeout(() => {
        stallTimerRef.current = null;
        if (el.paused || el.ended) return;
        // If playback actually advanced while waiting, no recovery needed.
        if ((el.currentTime || 0) > stalledAt + 0.25) {
          return;
        }
        const cur = queueRef.current[currentIndexRef.current];
        if (!cur) return;

        if (cur.source === 'offline') {
          const failedSrc = el.currentSrc || el.src || '';
          void tryOfflineFallback(cur, failedSrc).then((recovered) => {
            if (!recovered) {
              setPlaying(false);
              setPlaybackError('Playback stalled — tap Play to retry');
            }
          });
          return;
        }

        if (stallRetryCountRef.current >= 2) {
          setPlaying(false);
          setPlaybackError('Playback stalled — tap Play to retry');
          return;
        }
        stallRetryCountRef.current += 1;
        const resumeAt = el.currentTime || 0;
        const onReady = () => {
          if (resumeAt > 1) {
            try {
              el.currentTime = resumeAt;
            } catch {
              // ignore seek errors before seekable range ready
            }
          }
          void el.play().catch((err) => {
            if (!isAbortError(err)) {
              setPlaying(false);
              setPlaybackError(formatPlayError(err));
            }
          });
        };
        el.addEventListener('loadedmetadata', onReady, { once: true });
        el.load();
      }, 6000);
    };

    const onPlay = () => {
      setPlaying(true);
      setPlaybackError(null);
    };
    const onPlaying = () => {
      clearStallTimer();
      setPlaying(true);
      setPlaybackError(null);
    };
    const onPause = () => {
      clearStallTimer();
      setPlaying(false);
    };
    const onTime = () => {
      const t = el.currentTime || 0;
      if (t > lastProgressTimeRef.current + 0.25) {
        lastProgressTimeRef.current = t;
        stallRetryCountRef.current = 0;
        clearStallTimer();
      }
      setCurrentTime(t);
    };
    const onMeta = () => {
      if (Number.isFinite(el.duration) && el.duration > 0) {
        setDuration(el.duration);
        const cur = queueRef.current[currentIndexRef.current];
        if (cur && cur.source === 'offline' && !cur.durationSec) {
          void updateOfflineTrackDuration(cur.id, el.duration);
        }
      }
    };
    const onEnded = () => {
      clearStallTimer();
      advanceSyncIfPossible();
    };
    const onStalled = () => scheduleStallRecovery();
    const onWaiting = () => scheduleStallRecovery();
    const onError = () => {
      clearStallTimer();
      const mediaErr = el.error;
      if (!mediaErr) return;
      const cur = queueRef.current[currentIndexRef.current];
      const failedSrc = el.currentSrc || el.src || '';
      if (cur && cur.source === 'offline') {
        void tryOfflineFallback(cur, failedSrc).then((recovered) => {
          if (!recovered) {
            setPlaying(false);
            setPlaybackError(`Audio error code ${mediaErr.code} — tap Play to retry`);
          }
        });
      } else {
        setPlaying(false);
        setPlaybackError(`Audio error code ${mediaErr.code} — tap Play to retry`);
      }
    };

    el.addEventListener('play', onPlay);
    el.addEventListener('playing', onPlaying);
    el.addEventListener('pause', onPause);
    el.addEventListener('timeupdate', onTime);
    el.addEventListener('loadedmetadata', onMeta);
    el.addEventListener('durationchange', onMeta);
    el.addEventListener('ended', onEnded);
    el.addEventListener('stalled', onStalled);
    el.addEventListener('waiting', onWaiting);
    el.addEventListener('error', onError);
    return () => {
      clearStallTimer();
      el.removeEventListener('play', onPlay);
      el.removeEventListener('playing', onPlaying);
      el.removeEventListener('pause', onPause);
      el.removeEventListener('timeupdate', onTime);
      el.removeEventListener('loadedmetadata', onMeta);
      el.removeEventListener('durationchange', onMeta);
      el.removeEventListener('ended', onEnded);
      el.removeEventListener('stalled', onStalled);
      el.removeEventListener('waiting', onWaiting);
      el.removeEventListener('error', onError);
    };
  }, [advanceSyncIfPossible, clearStallTimer, tryOfflineFallback]);

  // Auto-pause music whenever MediaTheater begins playing a video.
  useEffect(() => {
    const onVideoPlay = () => {
      if (audioRef.current && !audioRef.current.paused) {
        audioRef.current.pause();
      }
    };
    window.addEventListener('higgswatch:video-play', onVideoPlay);
    return () => window.removeEventListener('higgswatch:video-play', onVideoPlay);
  }, []);

  const pause = useCallback(() => {
    audioRef.current?.pause();
  }, []);

  const togglePlay = useCallback(() => {
    const el = audioRef.current;
    if (!el || !currentTrack) return;
    if (el.paused) {
      setPlaybackError(null);
      if (el.error || !el.src) {
        startTrackImmediately(currentTrack);
        return;
      }
      void el.play().then(
        () => setPlaying(true),
        (err) => {
          if (!isAbortError(err)) {
            setPlaying(false);
            setPlaybackError(formatPlayError(err));
          }
        }
      );
    } else {
      el.pause();
    }
  }, [currentTrack, startTrackImmediately]);

  const seek = useCallback(
    (seconds: number) => {
      const el = audioRef.current;
      if (!el) return;
      const clamped = Math.max(0, Math.min(seconds, el.duration || duration || 0));
      el.currentTime = clamped;
      setCurrentTime(clamped);
    },
    [duration]
  );

  // Starts playback synchronously inside the user tap callstack to satisfy iOS Safari gesture rules.
  const playTracks = useCallback(
    (
      tracks: MusicTrack[],
      startIndex = 0,
      opts?: { shuffle?: boolean; expand?: boolean }
    ) => {
      if (tracks.length === 0) return;
      const safeStart = Math.max(0, Math.min(startIndex, tracks.length - 1));
      let nextQueue: MusicTrack[];
      let nextIdx: number;

      if (opts?.shuffle) {
        const order = shuffleIndices(tracks.length, safeStart);
        nextQueue = order.map((i) => tracks[i]);
        nextIdx = 0;
        setShuffle(true);
      } else {
        nextQueue = tracks;
        nextIdx = safeStart;
        setShuffle(false);
      }

      const firstTrack = nextQueue[nextIdx];
      if (firstTrack) {
        const active = queueRef.current[currentIndexRef.current];
        if (!active || active.id !== firstTrack.id || active.source !== firstTrack.source) {
          syncSwappedTrackIdRef.current = firstTrack.id;
        } else {
          syncSwappedTrackIdRef.current = null;
        }
        startTrackImmediately(firstTrack);
      }

      setQueue(nextQueue);
      setCurrentIndex(nextIdx);
      if (opts?.expand) {
        setExpanded(true);
      }
    },
    [startTrackImmediately]
  );

  const syncPlaylistQueueOrder = useCallback(
    (playlistId: string, orderedTracks: MusicTrack[]) => {
      setQueue((prevQ) => {
        if (prevQ.length === 0) return prevQ;
        const allFromPlaylist = prevQ.every(
          (t) => t.source === 'offline' && t.playlistId === playlistId
        );
        if (!allFromPlaylist) return prevQ;
        setCurrentIndex((curIdx) => {
          const active = curIdx >= 0 && curIdx < prevQ.length ? prevQ[curIdx] : null;
          if (!active) return curIdx;
          const nextIdx = orderedTracks.findIndex((t) => t.id === active.id);
          return nextIdx >= 0 ? nextIdx : curIdx;
        });
        return orderedTracks;
      });
    },
    []
  );

  const toggleExpanded = useCallback(() => setExpanded((v) => !v), []);

  const selectQueueIndex = useCallback(
    (index: number) => {
      const q = queueRef.current;
      if (index >= 0 && index < q.length) {
        const target = q[index];
        if (target) {
          syncSwappedTrackIdRef.current = target.id;
          startTrackImmediately(target);
        }
        setCurrentIndex(index);
      }
    },
    [startTrackImmediately]
  );

  const removeFromQueue = useCallback((index: number) => {
    setQueue((prevQ) => {
      if (index < 0 || index >= prevQ.length) return prevQ;
      const nextQ = [...prevQ.slice(0, index), ...prevQ.slice(index + 1)];
      setCurrentIndex((cur) => {
        if (nextQ.length === 0) return -1;
        if (index < cur) return cur - 1;
        if (index === cur) return Math.min(cur, nextQ.length - 1);
        return cur;
      });
      return nextQ;
    });
  }, []);

  const dismiss = useCallback(() => {
    audioRef.current?.pause();
    revokeStaged();
    revokeActiveOwned();
    setPlaybackError(null);
    setExpanded(false);
    setQueue([]);
    setCurrentIndex(-1);
  }, [revokeActiveOwned, revokeStaged]);

  const setVolume = useCallback((vol: number) => {
    setVolumeState(Math.max(0, Math.min(1, vol)));
  }, []);

  const toggleShuffle = useCallback(() => setShuffle((s) => !s), []);

  const cycleRepeat = useCallback(() => {
    setRepeat((r) => (r === 'off' ? 'all' : r === 'all' ? 'one' : 'off'));
  }, []);

  // Native OS & Lock-Screen Controls — crisp 1:1 square offline-safe artwork (no side bars).
  useEffect(() => {
    if (typeof navigator === 'undefined' || !('mediaSession' in navigator)) return;
    const ms = navigator.mediaSession;
    let cancelled = false;

    if (!currentTrack) {
      clearMediaSessionArtCache();
      try {
        ms.metadata = null;
        ms.playbackState = 'none';
      } catch {
        // ignore
      }
      return;
    }

    const applyMetadata = (artwork: MediaImage[]) => {
      try {
        ms.metadata = new MediaMetadata({
          title: currentTrack.title,
          artist: currentTrack.artist || 'HiggsWatch Music',
          album: currentTrack.album || '',
          artwork,
        });
        ms.playbackState = playing ? 'playing' : 'paused';
      } catch {
        // Never allow MediaSession failures to affect offline playback
      }
    };

    try {
      const isOffline = currentTrack.source === 'offline';
      const rawArt = currentTrack.artworkUrl;
      const resolvedArt = !rawArt
        ? ''
        : isOffline
        ? rawArt.startsWith('blob:') || rawArt.startsWith('data:')
          ? rawArt
          : ''
        : rawArt.startsWith('blob:') || rawArt.startsWith('data:')
        ? rawArt
        : new URL(rawArt, window.location.origin).toString();

      if (!resolvedArt) {
        clearMediaSessionArtCache();
        if (isOffline) {
          // Precached local icon — zero network fetch
          applyMetadata([
            { src: '/icon-192.png', sizes: '192x192', type: 'image/png' },
          ]);
        } else {
          applyMetadata([]);
        }
      } else if (mediaSessionArtRef.current?.sourceUrl === resolvedArt) {
        const cached = mediaSessionArtRef.current.art;
        applyMetadata([
          {
            src: cached.src,
            sizes: cached.sizes,
            ...(cached.type ? { type: cached.type } : {}),
          },
        ]);
      } else {
        clearMediaSessionArtCache();
        // Immediate fallback while 1:1 square canvas renders
        applyMetadata(
          isOffline
            ? [{ src: '/icon-192.png', sizes: '192x192', type: 'image/png' }]
            : [{ src: resolvedArt, sizes: '512x512' }]
        );
        void buildSquareMediaSessionArt(resolvedArt)
          .then((squareArt) => {
            if (cancelled) return;
            mediaSessionArtRef.current = {
              sourceUrl: resolvedArt,
              art: squareArt,
            };
            applyMetadata([
              {
                src: squareArt.src,
                sizes: squareArt.sizes,
                ...(squareArt.type ? { type: squareArt.type } : {}),
              },
            ]);
          })
          .catch(() => {
            // Keep initial fallback metadata intact if canvas rendering fails
          });
      }
    } catch {
      // Never allow MediaSession failures to affect offline playback
    }

    const setHandler = (
      action: MediaSessionAction,
      fn: MediaSessionActionHandler | null
    ) => {
      try {
        ms.setActionHandler(action, fn);
      } catch {
        // unsupported action on this platform
      }
    };
    setHandler('play', () => void audioRef.current?.play().catch(() => {}));
    setHandler('pause', () => audioRef.current?.pause());
    setHandler('previoustrack', prev);
    setHandler('nexttrack', next);
    setHandler('seekto', (details) => {
      if (typeof details.seekTime === 'number') seek(details.seekTime);
    });
    setHandler('seekbackward', (details) => {
      const offset = details.seekOffset ?? 10;
      seek((audioRef.current?.currentTime ?? 0) - offset);
    });
    setHandler('seekforward', (details) => {
      const offset = details.seekOffset ?? 10;
      seek((audioRef.current?.currentTime ?? 0) + offset);
    });

    return () => {
      cancelled = true;
    };
  }, [currentTrack, playing, prev, next, seek, clearMediaSessionArtCache]);

  const value = useMemo<AudioPlayerContextValue>(
    () => ({
      queue,
      currentIndex,
      currentTrack,
      playing,
      currentTime,
      duration,
      volume,
      shuffle,
      repeat,
      expanded,
      playbackError,
      clearPlaybackError,
      setExpanded,
      toggleExpanded,
      playTracks,
      syncPlaylistQueueOrder,
      togglePlay,
      pause,
      next,
      prev,
      seek,
      setVolume,
      toggleShuffle,
      cycleRepeat,
      selectQueueIndex,
      removeFromQueue,
      dismiss,
    }),
    [
      queue,
      currentIndex,
      currentTrack,
      playing,
      currentTime,
      duration,
      volume,
      shuffle,
      repeat,
      expanded,
      playbackError,
      clearPlaybackError,
      setExpanded,
      toggleExpanded,
      playTracks,
      syncPlaylistQueueOrder,
      togglePlay,
      pause,
      next,
      prev,
      seek,
      setVolume,
      toggleShuffle,
      cycleRepeat,
      selectQueueIndex,
      removeFromQueue,
      dismiss,
    ]
  );

  return (
    <AudioPlayerContext.Provider value={value}>
      {/* DOM-attached playsInline audio element for reliable iOS Safari / standalone PWA playback */}
      <audio
        ref={audioRef}
        data-testid="global-audio-element"
        preload="auto"
        playsInline
        className="sr-only"
      />
      {children}
    </AudioPlayerContext.Provider>
  );
}

export function useAudioPlayer(): AudioPlayerContextValue {
  const ctx = useContext(AudioPlayerContext);
  if (!ctx) {
    throw new Error('useAudioPlayer must be used inside AudioPlayerProvider');
  }
  return ctx;
}
