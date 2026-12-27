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
  playTracks: (tracks: MusicTrack[], startIndex?: number, opts?: { shuffle?: boolean }) => void;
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

  const currentTrack =
    currentIndex >= 0 && currentIndex < queue.length ? queue[currentIndex] : null;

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
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Load new track when currentTrack changes.
  useEffect(() => {
    const el = audioRef.current;
    if (!el) return;
    if (!currentTrack) {
      el.pause();
      el.removeAttribute('src');
      el.load();
      setPlaying(false);
      setCurrentTime(0);
      setDuration(0);
      return;
    }
    el.src = currentTrack.streamUrl;
    el.currentTime = 0;
    setCurrentTime(0);
    setDuration(currentTrack.durationSec ?? 0);
    void el.play().then(
      () => setPlaying(true),
      () => setPlaying(false)
    );
  }, [currentTrack?.id, currentTrack?.source, currentTrack?.streamUrl]);

  // Sync volume.
  useEffect(() => {
    if (audioRef.current) {
      audioRef.current.volume = volume;
    }
  }, [volume]);

  const next = useCallback(() => {
    setQueue((q) => {
      if (q.length === 0) return q;
      setCurrentIndex((idx) => {
        if (repeat === 'one') {
          if (audioRef.current) {
            audioRef.current.currentTime = 0;
            void audioRef.current.play().catch(() => {});
          }
          return idx;
        }
        if (shuffle && q.length > 1) {
          let pick = idx;
          while (pick === idx) {
            pick = Math.floor(Math.random() * q.length);
          }
          return pick;
        }
        if (idx + 1 < q.length) return idx + 1;
        if (repeat === 'all') return 0;
        setPlaying(false);
        return idx;
      });
      return q;
    });
  }, [repeat, shuffle]);

  const prev = useCallback(() => {
    const el = audioRef.current;
    if (el && el.currentTime > 3) {
      el.currentTime = 0;
      setCurrentTime(0);
      return;
    }
    setCurrentIndex((idx) => {
      if (queue.length === 0) return -1;
      if (idx > 0) return idx - 1;
      if (repeat === 'all') return queue.length - 1;
      return 0;
    });
  }, [queue.length, repeat]);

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
      }
    };
    const onEnded = () => next();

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
  }, [next]);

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

  const seek = useCallback((seconds: number) => {
    const el = audioRef.current;
    if (!el) return;
    const clamped = Math.max(0, Math.min(seconds, el.duration || duration || 0));
    el.currentTime = clamped;
    setCurrentTime(clamped);
  }, [duration]);

  const playTracks = useCallback(
    (tracks: MusicTrack[], startIndex = 0, opts?: { shuffle?: boolean }) => {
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

  const selectQueueIndex = useCallback((index: number) => {
    if (index >= 0 && index < queue.length) {
      setCurrentIndex(index);
    }
  }, [queue.length]);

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
    setQueue([]);
    setCurrentIndex(-1);
  }, []);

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
      ms.metadata = new MediaMetadata({
        title: currentTrack.title,
        artist: currentTrack.artist || 'HiggsWatch Music',
        album: currentTrack.album || '',
        artwork: currentTrack.artworkUrl
          ? [
              {
                src: new URL(currentTrack.artworkUrl, window.location.origin).toString(),
                sizes: '512x512',
              },
            ]
          : [],
      });
    } catch {
      // ignore MediaMetadata constructor issues in older engines
    }
    ms.playbackState = playing ? 'playing' : 'paused';

    const setHandler = (action: MediaSessionAction, fn: MediaSessionActionHandler | null) => {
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
