import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronDown,
  ListMusic,
  Music,
  Pause,
  Play,
  Repeat,
  Repeat1,
  Shuffle,
  SkipBack,
  SkipForward,
  Trash2,
  Volume1,
  Volume2,
  X,
} from 'lucide-react';
import { useAudioPlayer } from '../contexts/AudioPlayerContext';

function formatElapsed(sec: number): string {
  if (!Number.isFinite(sec) || sec <= 0) return '0:00';
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${String(s).padStart(2, '0')}`;
}

function formatRemaining(current: number, total: number): string {
  const rem = Math.max(
    0,
    (Number.isFinite(total) ? total : 0) - (Number.isFinite(current) ? current : 0)
  );
  return `-${formatElapsed(rem)}`;
}

function isIOSDevice(): boolean {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent || '';
  return (
    /iPad|iPhone|iPod/.test(ua) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
  );
}

/**
 * Full-screen Apple Music–style Now Playing sheet (`fixed inset-0 z-[130]`).
 * Shown when the user selects/expands the bottom MusicMiniPlayer (or taps the active track).
 * Collapses smoothly back to the bottom mini-player on swipe-down, top grabber tap, or Escape.
 */
export function AppleMusicPlayer() {
  const {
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
    togglePlay,
    next,
    prev,
    seek,
    setVolume,
    toggleShuffle,
    cycleRepeat,
    selectQueueIndex,
    removeFromQueue,
  } = useAudioPlayer();

  const [showQueue, setShowQueue] = useState(false);
  const [dragOffsetY, setDragOffsetY] = useState(0);
  const [artFailed, setArtFailed] = useState(false);
  const touchStartYRef = useRef<number | null>(null);
  const isIOS = useMemo(() => isIOSDevice(), []);

  useEffect(() => {
    setArtFailed(false);
  }, [currentTrack?.artworkUrl]);

  useEffect(() => {
    if (!expanded) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setExpanded(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [expanded, setExpanded]);

  useEffect(() => {
    if (!expanded) {
      setShowQueue(false);
      setDragOffsetY(0);
    }
  }, [expanded]);

  if (!expanded || !currentTrack) return null;

  const effectiveDuration = duration > 0 ? duration : currentTrack.durationSec ?? 0;
  const progressPct =
    effectiveDuration > 0 ? Math.min(100, (currentTime / effectiveDuration) * 100) : 0;

  const sourceLabel =
    currentTrack.source === 'offline'
      ? 'Offline MP3'
      : currentTrack.source === 'local'
      ? 'Local Folder'
      : 'Jellyfin';

  const handleTouchStart = (e: React.TouchEvent) => {
    if (showQueue) return;
    touchStartYRef.current = e.touches[0]?.clientY ?? null;
  };

  const handleTouchMove = (e: React.TouchEvent) => {
    if (touchStartYRef.current === null || showQueue) return;
    const dy = (e.touches[0]?.clientY ?? 0) - touchStartYRef.current;
    if (dy > 0) {
      setDragOffsetY(dy);
    }
  };

  const handleTouchEnd = () => {
    if (touchStartYRef.current === null) return;
    touchStartYRef.current = null;
    if (dragOffsetY > 100) {
      setExpanded(false);
    }
    setDragOffsetY(0);
  };

  return (
    <div
      data-testid="apple-music-player"
      role="dialog"
      aria-modal="true"
      aria-label="Now Playing"
      onTouchStart={handleTouchStart}
      onTouchMove={handleTouchMove}
      onTouchEnd={handleTouchEnd}
      className="fixed inset-0 z-[130] flex h-[100dvh] w-full flex-col overflow-hidden bg-black text-white select-none"
      style={{
        transform: dragOffsetY > 0 ? `translateY(${dragOffsetY}px)` : undefined,
        transition:
          dragOffsetY > 0 ? 'none' : 'transform 240ms cubic-bezier(0.22, 1, 0.36, 1)',
      }}
    >
      {/* Dynamic Blurred Darkened Cover Art Ambient Backdrop (Monochrome Fallback) */}
      <div className="pointer-events-none absolute inset-0 overflow-hidden">
        {currentTrack.artworkUrl && !artFailed ? (
          <img
            src={currentTrack.artworkUrl}
            alt=""
            aria-hidden="true"
            onError={() => setArtFailed(true)}
            className="h-full w-full scale-125 object-cover opacity-50 blur-[72px] saturate-150 transition-all duration-700"
          />
        ) : (
          <div
            className="h-full w-full"
            style={{
              background:
                'radial-gradient(circle at 25% 20%, rgba(255,255,255,0.12), transparent 55%), radial-gradient(circle at 80% 80%, rgba(255,255,255,0.08), transparent 55%), #0a0a0c',
            }}
          />
        )}
        <div
          className="absolute inset-0"
          style={{
            background:
              'linear-gradient(180deg, rgba(0,0,0,0.42) 0%, rgba(0,0,0,0.56) 55%, rgba(0,0,0,0.82) 100%)',
          }}
        />
      </div>

      {/* Main Content Container with iPhone Safe-Area Padding */}
      <div
        className="relative z-10 mx-auto flex h-full w-full flex-col px-6 sm:px-8"
        style={{
          paddingTop: 'env(safe-area-inset-top, 0px)',
          paddingBottom: 'max(env(safe-area-inset-bottom, 16px), 16px)',
        }}
      >
        {/* Top Grabber / Collapse Handle (pinned near top) */}
        <div className="mx-auto flex w-full max-w-[460px] shrink-0 flex-col items-center pt-4 pb-2">
          <button
            type="button"
            data-testid="apple-music-collapse-btn"
            aria-label="Collapse Now Playing"
            onClick={() => setExpanded(false)}
            className="group flex min-h-[44px] w-full flex-col items-center justify-center cursor-pointer sm:min-h-[28px]"
          >
            <span className="h-1.5 w-11 rounded-full bg-white/35 transition-colors group-hover:bg-white/65" />
          </button>

          {showQueue && (
            <div className="mt-1 flex w-full items-center gap-3">
              <div className="flex aspect-square h-12 w-12 shrink-0 items-center justify-center overflow-hidden rounded-[10px] bg-white/10 shadow-md">
                {currentTrack.artworkUrl && !artFailed ? (
                  <img
                    src={currentTrack.artworkUrl}
                    alt={currentTrack.title}
                    onError={() => setArtFailed(true)}
                    className="aspect-square h-full w-full object-cover"
                  />
                ) : (
                  <Music className="h-5 w-5 text-white/60" />
                )}
              </div>
              <div className="min-w-0 flex-1">
                <p className="truncate text-[15px] font-bold text-white">
                  {currentTrack.title}
                </p>
                <p className="truncate text-[13px] text-white/65">
                  {currentTrack.artist || currentTrack.album || sourceLabel}
                </p>
              </div>
              <button
                type="button"
                aria-label="Back to cover view"
                onClick={() => setShowQueue(false)}
                className="flex min-h-[44px] min-w-[44px] shrink-0 items-center justify-center rounded-full bg-white/15 text-white cursor-pointer"
              >
                <ChevronDown className="h-5 w-5" />
              </button>
            </div>
          )}
        </div>

        {/* Centered Player Column (cover + metadata + scrub + transport + utility) OR Queue */}
        {showQueue ? (
          <div className="mx-auto flex min-h-0 w-full max-w-[460px] flex-1 flex-col gap-5 pb-1">
            <div
              data-testid="apple-music-queue"
              className="mt-2 flex min-h-0 flex-1 flex-col overflow-hidden rounded-2xl bg-black/30 backdrop-blur-md"
              style={{ border: '1px solid rgba(255,255,255,0.12)' }}
            >
              <div className="flex items-center justify-between border-b border-white/10 px-4 py-3">
                <p className="text-[12.5px] font-bold uppercase tracking-wider text-white/80">
                  Playing Next · {queue.length}
                </p>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    aria-label="Toggle shuffle"
                    aria-pressed={shuffle}
                    onClick={toggleShuffle}
                    className="flex h-9 w-9 items-center justify-center rounded-full cursor-pointer transition-colors"
                    style={{
                      backgroundColor: shuffle
                        ? 'rgba(255,255,255,0.92)'
                        : 'rgba(255,255,255,0.12)',
                      color: shuffle ? '#000' : '#fff',
                    }}
                  >
                    <Shuffle className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    aria-label={`Repeat: ${repeat}`}
                    aria-pressed={repeat !== 'off'}
                    onClick={cycleRepeat}
                    className="flex h-9 w-9 items-center justify-center rounded-full cursor-pointer transition-colors"
                    style={{
                      backgroundColor:
                        repeat !== 'off'
                          ? 'rgba(255,255,255,0.92)'
                          : 'rgba(255,255,255,0.12)',
                      color: repeat !== 'off' ? '#000' : '#fff',
                    }}
                  >
                    {repeat === 'one' ? (
                      <Repeat1 className="h-3.5 w-3.5" />
                    ) : (
                      <Repeat className="h-3.5 w-3.5" />
                    )}
                  </button>
                </div>
              </div>

              <div className="min-h-0 flex-1 overflow-y-auto divide-y divide-white/10">
                {queue.map((tr, idx) => {
                  const active = idx === currentIndex;
                  return (
                    <div
                      key={`${tr.source}-${tr.id}-${idx}`}
                      className="flex min-h-[56px] items-center gap-3 px-4 py-2"
                      style={{
                        backgroundColor: active ? 'rgba(255,255,255,0.14)' : undefined,
                      }}
                    >
                      <button
                        type="button"
                        onClick={() => selectQueueIndex(idx)}
                        className="flex min-w-0 flex-1 items-center gap-3 text-left cursor-pointer"
                      >
                        <div className="flex aspect-square h-10 w-10 shrink-0 items-center justify-center overflow-hidden rounded-[8px] bg-white/10">
                          {tr.artworkUrl ? (
                            <img
                              src={tr.artworkUrl}
                              alt=""
                              className="aspect-square h-full w-full object-cover"
                            />
                          ) : (
                            <Music className="h-4 w-4 text-white/55" />
                          )}
                        </div>
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-[14px] font-semibold text-white">
                            {tr.title}
                          </p>
                          <p className="truncate text-[12px] text-white/60">
                            {tr.artist || tr.album || sourceLabel}
                          </p>
                        </div>
                      </button>
                      <button
                        type="button"
                        aria-label={`Remove ${tr.title} from queue`}
                        onClick={() => removeFromQueue(idx)}
                        className="flex min-h-[44px] min-w-[44px] shrink-0 items-center justify-center rounded-full text-white/55 hover:text-white cursor-pointer"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Bottom Controls Stack (Queue View) */}
            <div className="w-full space-y-3.5 pb-1">
              {playbackError && (
                <div
                  data-testid="apple-music-playback-error"
                  role="alert"
                  className="flex items-center justify-between gap-2 rounded-full bg-white/15 px-3.5 py-2 text-[12px] font-medium text-white backdrop-blur-md"
                  style={{ border: '1px solid rgba(255,255,255,0.22)' }}
                >
                  <span className="truncate">{playbackError}</span>
                  <button
                    type="button"
                    aria-label="Dismiss playback error"
                    onClick={clearPlaybackError}
                    className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-white/75 hover:text-white cursor-pointer"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
              )}

              {/* Tactile Scrub Bar with Elapsed & Remaining Time */}
              <div className="space-y-1.5">
                <div className="relative flex h-6 items-center">
                  <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/20">
                    <div
                      className="h-full rounded-full bg-white/90 transition-[width] duration-150"
                      style={{ width: `${progressPct}%` }}
                    />
                  </div>
                  <input
                    type="range"
                    aria-label="Seek track position"
                    min={0}
                    max={effectiveDuration || 1}
                    step={0.5}
                    value={Math.min(currentTime, effectiveDuration || 1)}
                    onChange={(e) => seek(Number(e.target.value))}
                    className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
                  />
                </div>
                <div className="flex items-center justify-between text-[11.5px] font-medium tabular-nums text-white/55">
                  <span>{formatElapsed(currentTime)}</span>
                  <span>{formatRemaining(currentTime, effectiveDuration)}</span>
                </div>
              </div>

              {/* Large Centered Transport Controls (>= 48px) */}
              <div className="flex items-center justify-center gap-10 py-1">
                <button
                  type="button"
                  aria-label="Previous track"
                  onClick={prev}
                  className="flex min-h-[48px] min-w-[48px] items-center justify-center rounded-full text-white transition-transform active:scale-90 cursor-pointer"
                >
                  <SkipBack className="h-8 w-8 fill-current" />
                </button>

                <button
                  type="button"
                  data-testid="apple-music-play-pause"
                  aria-label={playing ? 'Pause' : 'Play'}
                  onClick={togglePlay}
                  className="flex h-16 w-16 items-center justify-center rounded-full bg-white text-black shadow-xl transition-transform active:scale-92 cursor-pointer"
                >
                  {playing ? (
                    <Pause className="h-8 w-8 fill-current" />
                  ) : (
                    <Play className="ml-0.5 h-8 w-8 fill-current" />
                  )}
                </button>

                <button
                  type="button"
                  aria-label="Next track"
                  onClick={next}
                  className="flex min-h-[48px] min-w-[48px] items-center justify-center rounded-full text-white transition-transform active:scale-90 cursor-pointer"
                >
                  <SkipForward className="h-8 w-8 fill-current" />
                </button>
              </div>

              {/* Desktop Volume Slider */}
              {!isIOS && (
                <div className="hidden items-center gap-3 sm:flex">
                  <Volume1 className="h-4 w-4 shrink-0 text-white/55" />
                  <div className="relative flex h-5 flex-1 items-center">
                    <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/20">
                      <div
                        className="h-full rounded-full bg-white/85"
                        style={{ width: `${Math.round(volume * 100)}%` }}
                      />
                    </div>
                    <input
                      type="range"
                      aria-label="Volume"
                      min={0}
                      max={1}
                      step={0.02}
                      value={volume}
                      onChange={(e) => setVolume(Number(e.target.value))}
                      className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
                    />
                  </div>
                  <Volume2 className="h-4 w-4 shrink-0 text-white/55" />
                </div>
              )}

              {/* Bottom Utility Bar: Shuffle, Repeat, Playing Next Queue */}
              <div className="flex items-center justify-around pt-1">
                <button
                  type="button"
                  aria-label="Toggle shuffle"
                  aria-pressed={shuffle}
                  onClick={toggleShuffle}
                  className="flex min-h-[44px] min-w-[44px] items-center justify-center rounded-full transition-colors cursor-pointer sm:min-h-[40px] sm:min-w-[40px]"
                  style={{
                    backgroundColor: shuffle ? 'rgba(255,255,255,0.22)' : 'transparent',
                    color: shuffle ? '#ffffff' : 'rgba(255,255,255,0.55)',
                  }}
                >
                  <Shuffle className="h-5 w-5" />
                </button>

                <button
                  type="button"
                  aria-label={`Repeat: ${repeat}`}
                  aria-pressed={repeat !== 'off'}
                  onClick={cycleRepeat}
                  className="flex min-h-[44px] min-w-[44px] items-center justify-center rounded-full transition-colors cursor-pointer sm:min-h-[40px] sm:min-w-[40px]"
                  style={{
                    backgroundColor: repeat !== 'off' ? 'rgba(255,255,255,0.22)' : 'transparent',
                    color: repeat !== 'off' ? '#ffffff' : 'rgba(255,255,255,0.55)',
                  }}
                >
                  {repeat === 'one' ? (
                    <Repeat1 className="h-5 w-5" />
                  ) : (
                    <Repeat className="h-5 w-5" />
                  )}
                </button>

                <button
                  type="button"
                  data-testid="apple-music-queue-toggle"
                  aria-label="Toggle Playing Next queue"
                  aria-pressed={showQueue}
                  onClick={() => setShowQueue((v) => !v)}
                  className="flex min-h-[44px] min-w-[44px] items-center justify-center rounded-full transition-colors cursor-pointer sm:min-h-[40px] sm:min-w-[40px]"
                  style={{
                    backgroundColor: showQueue ? 'rgba(255,255,255,0.22)' : 'transparent',
                    color: showQueue ? '#ffffff' : 'rgba(255,255,255,0.55)',
                  }}
                >
                  <ListMusic className="h-5 w-5" />
                </button>
              </div>
            </div>
          </div>
        ) : (
          <div className="flex min-h-0 w-full flex-1 flex-col items-center justify-center gap-6 sm:gap-7">
            <div className="flex w-full max-w-[340px] flex-col items-center gap-6 sm:max-w-[min(48dvh,42vw,440px)] sm:gap-7">
              {/* Responsive 1:1 Cover Artwork — no harsh border ring */}
              <div
                data-testid="apple-music-artwork"
                className={`aspect-square w-full overflow-hidden rounded-2xl bg-white/10 shadow-2xl transition-transform duration-500 ease-out ${
                  playing ? 'scale-100' : 'scale-[0.94]'
                }`}
                style={{
                  boxShadow: playing
                    ? '0 28px 60px rgba(0, 0, 0, 0.58)'
                    : '0 14px 32px rgba(0, 0, 0, 0.42)',
                }}
              >
                {currentTrack.artworkUrl && !artFailed ? (
                  <img
                    src={currentTrack.artworkUrl}
                    alt={currentTrack.title}
                    onError={() => setArtFailed(true)}
                    className="h-full w-full object-cover"
                  />
                ) : (
                  <div className="flex h-full w-full items-center justify-center bg-gradient-to-br from-white/15 to-white/5">
                    <Music className="h-20 w-20 text-white/40" />
                  </div>
                )}
              </div>

              {/* Controls Stack — edges aligned crisply with cover art */}
              <div
                data-testid="apple-music-controls"
                className="w-full space-y-4 sm:space-y-3"
              >
                {playbackError && (
                  <div
                    data-testid="apple-music-playback-error"
                    role="alert"
                    className="flex items-center justify-between gap-2 rounded-full bg-white/15 px-3.5 py-2 text-[12px] font-medium text-white backdrop-blur-md"
                    style={{ border: '1px solid rgba(255,255,255,0.22)' }}
                  >
                    <span className="truncate">{playbackError}</span>
                    <button
                      type="button"
                      aria-label="Dismiss playback error"
                      onClick={clearPlaybackError}
                      className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-white/75 hover:text-white cursor-pointer"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </div>
                )}

                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0 flex-1 text-left">
                    <h2
                      data-testid="apple-music-title"
                      className="truncate text-[22px] leading-tight font-bold tracking-tight text-white"
                    >
                      {currentTrack.title}
                    </h2>
                    <p className="mt-0.5 truncate text-[15px] font-medium text-white/65 sm:text-[16px]">
                      {[currentTrack.artist, currentTrack.album].filter(Boolean).join(' · ') ||
                        sourceLabel}
                    </p>
                  </div>
                  <span className="mt-1 shrink-0 rounded-full bg-white/15 px-2.5 py-1 text-[10.5px] font-semibold uppercase tracking-wide text-white/85">
                    {sourceLabel}
                  </span>
                </div>

                {/* Tactile Scrub Bar with Elapsed & Remaining Time */}
                <div className="space-y-1">
                  <div className="relative flex h-5 items-center">
                    <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/20">
                      <div
                        className="h-full rounded-full bg-white/90 transition-[width] duration-150"
                        style={{ width: `${progressPct}%` }}
                      />
                    </div>
                    <input
                      type="range"
                      aria-label="Seek track position"
                      min={0}
                      max={effectiveDuration || 1}
                      step={0.5}
                      value={Math.min(currentTime, effectiveDuration || 1)}
                      onChange={(e) => seek(Number(e.target.value))}
                      className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
                    />
                  </div>
                  <div className="flex items-center justify-between text-[11.5px] font-medium tabular-nums text-white/55">
                    <span>{formatElapsed(currentTime)}</span>
                    <span>{formatRemaining(currentTime, effectiveDuration)}</span>
                  </div>
                </div>

                {/* Large Centered Transport Controls (>= 48px) */}
                <div className="flex items-center justify-center gap-10 py-0.5">
                  <button
                    type="button"
                    aria-label="Previous track"
                    onClick={prev}
                    className="flex min-h-[48px] min-w-[48px] items-center justify-center rounded-full text-white transition-transform active:scale-90 cursor-pointer"
                  >
                    <SkipBack className="h-8 w-8 fill-current" />
                  </button>

                  <button
                    type="button"
                    data-testid="apple-music-play-pause"
                    aria-label={playing ? 'Pause' : 'Play'}
                    onClick={togglePlay}
                    className="flex h-16 w-16 items-center justify-center rounded-full bg-white text-black shadow-xl transition-transform active:scale-92 cursor-pointer"
                  >
                    {playing ? (
                      <Pause className="h-8 w-8 fill-current" />
                    ) : (
                      <Play className="ml-0.5 h-8 w-8 fill-current" />
                    )}
                  </button>

                  <button
                    type="button"
                    aria-label="Next track"
                    onClick={next}
                    className="flex min-h-[48px] min-w-[48px] items-center justify-center rounded-full text-white transition-transform active:scale-90 cursor-pointer"
                  >
                    <SkipForward className="h-8 w-8 fill-current" />
                  </button>
                </div>

                {/* Desktop Volume Slider (hidden on iOS where hardware buttons control volume) */}
                {!isIOS && (
                  <div className="hidden items-center gap-3 sm:flex">
                    <Volume1 className="h-4 w-4 shrink-0 text-white/55" />
                    <div className="relative flex h-5 flex-1 items-center">
                      <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/20">
                        <div
                          className="h-full rounded-full bg-white/85"
                          style={{ width: `${Math.round(volume * 100)}%` }}
                        />
                      </div>
                      <input
                        type="range"
                        aria-label="Volume"
                        min={0}
                        max={1}
                        step={0.02}
                        value={volume}
                        onChange={(e) => setVolume(Number(e.target.value))}
                        className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
                      />
                    </div>
                    <Volume2 className="h-4 w-4 shrink-0 text-white/55" />
                  </div>
                )}

                {/* Bottom Utility Bar: Shuffle, Repeat, Playing Next Queue */}
                <div className="flex items-center justify-around pt-0.5">
                  <button
                    type="button"
                    aria-label="Toggle shuffle"
                    aria-pressed={shuffle}
                    onClick={toggleShuffle}
                    className="flex min-h-[44px] min-w-[44px] items-center justify-center rounded-full transition-colors cursor-pointer sm:min-h-[40px] sm:min-w-[40px]"
                    style={{
                      backgroundColor: shuffle ? 'rgba(255,255,255,0.22)' : 'transparent',
                      color: shuffle ? '#ffffff' : 'rgba(255,255,255,0.55)',
                    }}
                  >
                    <Shuffle className="h-5 w-5" />
                  </button>

                  <button
                    type="button"
                    aria-label={`Repeat: ${repeat}`}
                    aria-pressed={repeat !== 'off'}
                    onClick={cycleRepeat}
                    className="flex min-h-[44px] min-w-[44px] items-center justify-center rounded-full transition-colors cursor-pointer sm:min-h-[40px] sm:min-w-[40px]"
                    style={{
                      backgroundColor: repeat !== 'off' ? 'rgba(255,255,255,0.22)' : 'transparent',
                      color: repeat !== 'off' ? '#ffffff' : 'rgba(255,255,255,0.55)',
                    }}
                  >
                    {repeat === 'one' ? (
                      <Repeat1 className="h-5 w-5" />
                    ) : (
                      <Repeat className="h-5 w-5" />
                    )}
                  </button>

                  <button
                    type="button"
                    data-testid="apple-music-queue-toggle"
                    aria-label="Toggle Playing Next queue"
                    aria-pressed={showQueue}
                    onClick={() => setShowQueue((v) => !v)}
                    className="flex min-h-[44px] min-w-[44px] items-center justify-center rounded-full transition-colors cursor-pointer sm:min-h-[40px] sm:min-w-[40px]"
                    style={{
                      backgroundColor: showQueue ? 'rgba(255,255,255,0.22)' : 'transparent',
                      color: showQueue ? '#ffffff' : 'rgba(255,255,255,0.55)',
                    }}
                  >
                    <ListMusic className="h-5 w-5" />
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
