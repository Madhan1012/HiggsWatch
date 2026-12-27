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

  // Refs for synchronous iOS background track transitions inside `ended`
  const queueRef = useRef<MusicTrack[]>(queue);
  queueRef.current = queue;
  const currentIndexRef = useRef<number>(currentIndex);
  currentIndexRef.current = currentIndex;
  const repeatRef = useRef<RepeatMode>(repeat);
  repeatRef.current = repeat;
  const shuffleRef = useRef<boolean>(shuffle);
  shuffleRef.current = shuffle;

  // Pre-staged Blob Object URLs for the next offline track (prevents iOS lock-screen suspension)
  const stagedUrlRef = useRef<{ trackId: string; audioUrl: string } | null>(null);
  const activeOwnedUrlRef = useRef<string | null>(null);
  const syncSwappedTrackIdRef = useRef<string | null>(null);

  const currentTrack =
    currentIndex >= 0 && currentIndex < queue.length ? queue[currentIndex] : null;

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

  // Create single persistent HTMLAudioElement once at app root.
  useEffect(() => {
    const el = new Audio();
    el.preload = 'metadata';
    el.volume = volume;
    audioRef.current = el;
    return () => {
      el.pause();
      el.removeAttribute('src');
      el.load();
      audioRef.current = null;
      revokeStaged();
      revokeActiveOwned();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Pre-stage the next offline track's Blob URL from IndexedDB whenever currentTrack changes.
  useEffect(() => {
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
      const audioUrl = URL.createObjectURL(rec.audioBlob);
      stagedUrlRef.current = { trackId: rec.id, audioUrl };
    });

    return () => {
      cancelled = true;
    };
  }, [queue, currentIndex, repeat, revokeStaged]);

  // Load new track when currentTrack changes (skip reload if already synchronously swapped on ended).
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
      return;
    }

    if (syncSwappedTrackIdRef.current === currentTrack.id) {
      syncSwappedTrackIdRef.current = null;
      setCurrentTime(0);
      setDuration(currentTrack.durationSec ?? 0);
      return;
    }

    // If this track was pre-staged, promote its owned URL so it stays valid even if view unmounts
    if (stagedUrlRef.current?.trackId === currentTrack.id) {
      revokeActiveOwned();
      activeOwnedUrlRef.current = stagedUrlRef.current.audioUrl;
      stagedUrlRef.current = null;
      el.src = activeOwnedUrlRef.current;
    } else {
      revokeActiveOwned();
      el.src = currentTrack.streamUrl;
    }

    el.currentTime = 0;
    setCurrentTime(0);
    setDuration(currentTrack.durationSec ?? 0);
    void el.play().then(
      () => setPlaying(true),
      () => setPlaying(false)
    );
  }, [currentTrack?.id, currentTrack?.source, currentTrack?.streamUrl, revokeActiveOwned]);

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
      void el.play().catch(() => {});
      return;
    }

    const nextIdx = computeNextIndex(q.length, curIdx, rep, shuf);
    if (nextIdx < 0) {
      setPlaying(false);
      return;
    }

    const nextTrack = q[nextIdx];
    if (el && nextTrack) {
      // Synchronously swap audio.src & call play() inside the ended tick for iOS Lock Screen continuity
      let nextSrc = nextTrack.streamUrl;
      if (stagedUrlRef.current?.trackId === nextTrack.id) {
        revokeActiveOwned();
        activeOwnedUrlRef.current = stagedUrlRef.current.audioUrl;
        stagedUrlRef.current = null;
        nextSrc = activeOwnedUrlRef.current;
      }
      if (nextSrc) {
        syncSwappedTrackIdRef.current = nextTrack.id;
        el.src = nextSrc;
        el.currentTime = 0;
        void el.play().then(
          () => setPlaying(true),
          () => setPlaying(false)
        );
      }
    }
    setCurrentIndex(nextIdx);
  }, [revokeActiveOwned]);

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
    setCurrentIndex((idx) => {
      if (queueRef.current.length === 0) return -1;
      if (idx > 0) return idx - 1;
      if (repeatRef.current === 'all') return queueRef.current.length - 1;
      return 0;
    });
  }, []);

  // Audio DOM event listeners.
  useEffect(() => {
    const el = audioRef.current;
    if (!el) return;
    const onPlay = () => setPlaying(true);
    const onPause = () => setPlaying(false);
    const onTime = () => setCurrentTime(el.currentTime || 0);
    const onMeta = () => {
      if (Number.isFinite(el.duration) && el.duration > 0) {
        setDuration(el.duration);
        const cur = queueRef.current[currentIndexRef.current];
        if (cur && cur.source === 'offline' && !cur.durationSec) {
          void updateOfflineTrackDuration(cur.id, el.duration);
        }
      }
    };
    const onEnded = () => advanceSyncIfPossible();

    el.addEventListener('play', onPlay);
    el.addEventListener('pause', onPause);
    el.addEventListener('timeupdate', onTime);
    el.addEventListener('loadedmetadata', onMeta);
    el.addEventListener('durationchange', onMeta);
    el.addEventListener('ended', onEnded);
    return () => {
      el.removeEventListener('play', onPlay);
      el.removeEventListener('pause', onPause);
      el.removeEventListener('timeupdate', onTime);
      el.removeEventListener('loadedmetadata', onMeta);
      el.removeEventListener('durationchange', onMeta);
      el.removeEventListener('ended', onEnded);
    };
  }, [advanceSyncIfPossible]);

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
      void el.play().catch(() => {});
    } else {
      el.pause();
    }
  }, [currentTrack]);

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

  const playTracks = useCallback(
    (
      tracks: MusicTrack[],
      startIndex = 0,
      opts?: { shuffle?: boolean; expand?: boolean }
    ) => {
      if (tracks.length === 0) return;
      const safeStart = Math.max(0, Math.min(startIndex, tracks.length - 1));
      if (opts?.shuffle) {
        const order = shuffleIndices(tracks.length, safeStart);
        setQueue(order.map((i) => tracks[i]));
        setCurrentIndex(0);
        setShuffle(true);
      } else {
        setQueue(tracks);
        setCurrentIndex(safeStart);
        setShuffle(false);
      }
      if (opts?.expand) {
        setExpanded(true);
      }
    },
    []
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

  const selectQueueIndex = useCallback((index: number) => {
    if (index >= 0 && index < queueRef.current.length) {
      setCurrentIndex(index);
    }
  }, []);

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

  // Native OS & Lock-Screen Controls (iOS Lock Screen, iPad Control Center, Linux MPRIS).
  useEffect(() => {
    if (typeof navigator === 'undefined' || !('mediaSession' in navigator)) return;
    const ms = navigator.mediaSession;
    if (!currentTrack) {
      ms.metadata = null;
      ms.playbackState = 'none';
      return;
    }
    try {
      const artSrc = currentTrack.artworkUrl
        ? currentTrack.artworkUrl.startsWith('blob:') ||
          currentTrack.artworkUrl.startsWith('data:')
          ? currentTrack.artworkUrl
          : new URL(currentTrack.artworkUrl, window.location.origin).toString()
        : '';

      ms.metadata = new MediaMetadata({
        title: currentTrack.title,
        artist: currentTrack.artist || 'HiggsWatch Music',
        album: currentTrack.album || '',
        artwork: artSrc ? [{ src: artSrc, sizes: '512x512' }] : [],
      });
    } catch {
      // ignore MediaMetadata constructor issues in older engines
    }
    ms.playbackState = playing ? 'playing' : 'paused';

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
  }, [currentTrack, playing, prev, next, seek]);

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
