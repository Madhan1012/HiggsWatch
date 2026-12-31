import React, { useEffect, useState } from 'react';
import {
  ChevronUp,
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
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { useAudioPlayer } from '../contexts/AudioPlayerContext';
import { AppleMusicPlayer } from './AppleMusicPlayer';

function formatSec(sec: number): string {
  if (!Number.isFinite(sec) || sec <= 0) return '0:00';
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${String(s).padStart(2, '0')}`;
}

interface MonochromeSliderProps {
  ariaLabel: string;
  min: number;
  max: number;
  step: number;
  value: number;
  onChange: (value: number) => void;
  testId?: string;
  thumbTestId?: string;
  className?: string;
}

/**
 * Cross-browser monochrome slider (identical in Zen/Firefox, Chromium, Safari).
 * Visual track + centered white dot thumb sit beneath an invisible native range
 * input so keyboard scrubbing and accessibility remain fully intact.
 */
function MonochromeSlider({
  ariaLabel,
  min,
  max,
  step,
  value,
  onChange,
  testId,
  thumbTestId,
  className = '',
}: MonochromeSliderProps) {
  const safeMax = max > min ? max : min + 1;
  const clamped = Math.max(min, Math.min(value, safeMax));
  const pct = ((clamped - min) / (safeMax - min)) * 100;

  return (
    <div
      data-testid={testId}
      className={`group relative flex h-5 items-center select-none ${className}`}
    >
      <div
        className="relative h-1 w-full rounded-full"
        style={{ backgroundColor: 'var(--hairline-strong)' }}
      >
        <div
          className="h-full rounded-full"
          style={{
            width: `${pct}%`,
            backgroundColor: 'var(--label)',
          }}
        />
        <span
          aria-hidden="true"
          data-testid={thumbTestId}
          className="pointer-events-none absolute top-1/2 h-2.5 w-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full shadow transition-transform duration-150 group-hover:scale-125 group-active:scale-125"
          style={{
            left: `${pct}%`,
            backgroundColor: 'var(--label)',
          }}
        />
      </div>
      <input
        type="range"
        aria-label={ariaLabel}
        min={min}
        max={safeMax}
        step={step}
        value={clamped}
        onChange={(e) => onChange(Number(e.target.value))}
        className="hw-range-reset absolute inset-0 h-full w-full cursor-pointer appearance-none opacity-0"
      />
    </div>
  );
}

interface MusicMiniPlayerProps {
  sidebarCollapsed?: boolean;
}

/**
 * Persistent Apple TV / visionOS frosted bottom Mini-Player and collapsible
 * Up Next queue drawer. Stays docked within the main content pane (never
 * encroaching on the left sidebar on desktop, and layered beneath the mobile
 * navigation drawer so Add Entry & Settings stay accessible at all times).
 */
export function MusicMiniPlayer({ sidebarCollapsed = false }: MusicMiniPlayerProps) {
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
    dismiss,
  } = useAudioPlayer();

  const [queueOpen, setQueueOpen] = useState(false);
  const [artFailed, setArtFailed] = useState(false);

  useEffect(() => {
    setArtFailed(false);
  }, [currentTrack?.artworkUrl]);

  if (!currentTrack) return null;

  const effectiveDuration = duration > 0 ? duration : currentTrack.durationSec ?? 0;

  return (
    <>
      {/* Full-screen Apple Music Now Playing sheet when selected/expanded */}
      <AppleMusicPlayer />

      {/* Collapsible Frosted Up Next Queue Drawer */}
      {queueOpen && !expanded && (
        <div
          data-testid="music-queue-drawer"
          role="dialog"
          aria-label="Up Next Queue"
          className="fixed right-4 bottom-[calc(126px+env(safe-area-inset-bottom,0px))] z-[45] flex max-h-[60dvh] w-[min(92vw,380px)] flex-col overflow-hidden rounded-[20px] shadow-2xl backdrop-blur-xl lg:bottom-[86px]"
          style={{
            backgroundColor: 'var(--vibrancy-strong)',
            border: '1px solid var(--hairline-strong)',
            color: 'var(--label)',
          }}
        >
          <div
            className="flex items-center justify-between border-b px-4 py-3"
            style={{ borderColor: 'var(--hairline)' }}
          >
            <div className="flex items-center gap-2">
              <ListMusic className="h-4 w-4" />
              <p className="text-[13.5px] font-bold">Up Next ({queue.length})</p>
            </div>
            <button
              type="button"
              aria-label="Close queue"
              onClick={() => setQueueOpen(false)}
              className="tv-btn-glass flex h-8 w-8 items-center justify-center rounded-full cursor-pointer"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto divide-y" style={{ borderColor: 'var(--hairline)' }}>
            {queue.map((tr, idx) => {
              const active = idx === currentIndex;
              return (
                <div
                  key={`${tr.source}-${tr.id}-${idx}`}
                  className="flex items-center gap-2.5 px-3.5 py-2.5"
                  style={{
                    borderColor: 'var(--hairline)',
                    backgroundColor: active ? 'var(--surface-2)' : undefined,
                  }}
                >
                  <button
                    type="button"
                    onClick={() => selectQueueIndex(idx)}
                    className="flex min-w-0 flex-1 items-center gap-2.5 text-left cursor-pointer"
                  >
                    <div
                      className="flex h-9 w-9 shrink-0 items-center justify-center overflow-hidden rounded-[8px]"
                      style={{
                        backgroundColor: 'var(--surface-3)',
                        border: '1px solid var(--hairline)',
                      }}
                    >
                      {tr.artworkUrl ? (
                        <img src={tr.artworkUrl} alt="" className="h-full w-full object-cover" />
                      ) : (
                        <Music className="h-3.5 w-3.5 opacity-55" />
                      )}
                    </div>
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-[13px] font-semibold" style={{ color: 'var(--label)' }}>
                        {tr.title}
                      </p>
                      <p className="truncate text-[11.5px]" style={{ color: 'var(--label-2)' }}>
                        {tr.artist ||
                          tr.album ||
                          (tr.source === 'offline'
                            ? 'Offline MP3'
                            : tr.source === 'local'
                            ? 'Local'
                            : 'Jellyfin')}
                      </p>
                    </div>
                  </button>
                  <button
                    type="button"
                    aria-label={`Remove ${tr.title} from queue`}
                    onClick={() => removeFromQueue(idx)}
                    className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full opacity-60 hover:opacity-100 cursor-pointer"
                    style={{ color: 'var(--label-2)' }}
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Docked Frosted Bottom Mini-Player (flush above mobile bottom tab bar on <lg; bottom-0 on desktop) */}
      {!expanded && (
        <div
          data-testid="music-mini-player"
          role="region"
          aria-label="Music Mini Player"
          className={`fixed right-0 bottom-[calc(54px+env(safe-area-inset-bottom,0px))] left-0 z-[40] min-h-[64px] border-t px-3 py-2 backdrop-blur-xl transition-[left] duration-200 ease-out sm:min-h-[82px] sm:px-5 sm:py-2.5 lg:bottom-0 lg:pb-[max(env(safe-area-inset-bottom,10px),10px)] ${
            sidebarCollapsed ? 'lg:left-[68px]' : 'lg:left-[236px]'
          }`}
          style={{
            backgroundColor: 'var(--vibrancy-strong)',
            borderColor: 'var(--hairline)',
            color: 'var(--label)',
          }}
        >
          {playbackError && (
            <div
              data-testid="music-playback-error"
              role="alert"
              className="mx-auto mb-2 flex max-w-[1400px] items-center justify-between gap-2 rounded-full px-3.5 py-1.5 text-[12px] font-medium"
              style={{
                backgroundColor: 'var(--surface-2)',
                color: 'var(--label)',
                boxShadow: 'inset 0 0 0 1px var(--hairline-strong)',
              }}
            >
              <span className="truncate">{playbackError}</span>
              <button
                type="button"
                aria-label="Dismiss playback error"
                onClick={clearPlaybackError}
                className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full opacity-75 hover:opacity-100 cursor-pointer"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          )}

          <div className="mx-auto flex max-w-[1400px] items-center justify-between gap-2 sm:grid sm:grid-cols-[minmax(0,1fr)_minmax(300px,460px)_minmax(0,1fr)] sm:items-center sm:gap-6">
            {/* Left Column: Track Artwork + Title/Artist — uses full left column without dead gap */}
            <button
              type="button"
              data-testid="mini-player-expand-btn"
              aria-label="Expand Apple Music player"
              onClick={() => {
                setQueueOpen(false);
                setExpanded(true);
              }}
              className="group flex min-h-[44px] min-w-0 flex-1 items-center gap-3 rounded-[12px] p-1 text-left transition-colors hover:bg-white/[0.06] sm:w-full sm:flex-initial cursor-pointer"
            >
              <div
                className="relative flex aspect-square h-11 w-11 shrink-0 items-center justify-center overflow-hidden rounded-[10px]"
                style={{
                  backgroundColor: 'var(--surface-2)',
                  border: '1px solid var(--hairline)',
                }}
              >
                {currentTrack.artworkUrl && !artFailed ? (
                  <img
                    src={currentTrack.artworkUrl}
                    alt={currentTrack.title}
                    onError={() => setArtFailed(true)}
                    className="aspect-square h-full w-full object-cover"
                  />
                ) : (
                  <Music className="h-4 w-4 opacity-55" />
                )}
                <span className="absolute inset-0 flex items-center justify-center bg-black/45 text-white opacity-0 transition-opacity group-hover:opacity-100">
                  <ChevronUp className="h-4 w-4" />
                </span>
              </div>
              <div className="min-w-0 flex-1">
                <p className="truncate text-[13.5px] font-semibold" style={{ color: 'var(--label)' }}>
                  {currentTrack.title}
                </p>
                <p className="truncate text-[11.5px]" style={{ color: 'var(--label-2)' }}>
                  {currentTrack.artist || currentTrack.album || 'HiggsWatch Music'}
                </p>
              </div>
            </button>

            {/* Center Column: Transport Controls + Thin Custom Scrubber */}
            <div className="flex shrink-0 flex-col items-center justify-center gap-2 sm:w-full">
              <div className="flex items-center justify-center gap-1.5 sm:gap-2.5">
                <button
                  type="button"
                  aria-label="Toggle shuffle"
                  aria-pressed={shuffle}
                  onClick={toggleShuffle}
                  className="hidden h-8 w-8 items-center justify-center rounded-full transition-colors sm:flex cursor-pointer"
                  style={{
                    backgroundColor: shuffle ? 'var(--surface-2)' : 'transparent',
                    color: shuffle ? 'var(--label)' : 'var(--label-2)',
                    opacity: shuffle ? 1 : 0.72,
                  }}
                >
                  <Shuffle className="h-3.5 w-3.5" />
                </button>

                <button
                  type="button"
                  aria-label="Previous track"
                  onClick={prev}
                  className="tv-btn-glass hidden h-8 w-8 items-center justify-center rounded-full sm:flex cursor-pointer"
                >
                  <SkipBack className="h-4 w-4" />
                </button>

                <button
                  type="button"
                  data-testid="mini-player-play-pause"
                  aria-label={playing ? 'Pause' : 'Play'}
                  onClick={togglePlay}
                  className="tv-btn-primary flex h-10 w-10 items-center justify-center rounded-full sm:h-9 sm:w-9 cursor-pointer"
                >
                  {playing ? (
                    <Pause className="h-4 w-4 fill-current" />
                  ) : (
                    <Play className="h-4 w-4 fill-current" />
                  )}
                </button>

                <button
                  type="button"
                  aria-label="Next track"
                  onClick={next}
                  className="tv-btn-glass flex h-10 w-10 items-center justify-center rounded-full sm:h-8 sm:w-8 cursor-pointer"
                >
                  <SkipForward className="h-4 w-4" />
                </button>

                <button
                  type="button"
                  aria-label={`Repeat: ${repeat}`}
                  aria-pressed={repeat !== 'off'}
                  onClick={cycleRepeat}
                  className="hidden h-8 w-8 items-center justify-center rounded-full transition-colors sm:flex cursor-pointer"
                  style={{
                    backgroundColor: repeat !== 'off' ? 'var(--surface-2)' : 'transparent',
                    color: repeat !== 'off' ? 'var(--label)' : 'var(--label-2)',
                    opacity: repeat !== 'off' ? 1 : 0.72,
                  }}
                >
                  {repeat === 'one' ? (
                    <Repeat1 className="h-3.5 w-3.5" />
                  ) : (
                    <Repeat className="h-3.5 w-3.5" />
                  )}
                </button>
              </div>

              {/* Scrubber Row (Desktop/Tablet) */}
              <div className="hidden w-full items-center gap-2.5 sm:flex">
                <span
                  className="min-w-[30px] text-right tabular-nums text-[11px] font-medium"
                  style={{ color: 'var(--label-2)' }}
                >
                  {formatSec(currentTime)}
                </span>
                <MonochromeSlider
                  ariaLabel="Seek audio position"
                  min={0}
                  max={effectiveDuration || 1}
                  step={1}
                  value={Math.min(currentTime, effectiveDuration || 1)}
                  onChange={seek}
                  testId="mini-player-scrubber"
                  thumbTestId="mini-player-scrubber-thumb"
                  className="flex-1"
                />
                <span
                  className="min-w-[30px] tabular-nums text-[11px] font-medium"
                  style={{ color: 'var(--label-2)' }}
                >
                  {formatSec(effectiveDuration)}
                </span>
              </div>
            </div>

            {/* Right Column: Volume + Queue + Dismiss */}
            <div className="flex shrink-0 items-center justify-end gap-1.5 sm:gap-3">
              <div className="hidden items-center gap-2 md:flex">
                <button
                  type="button"
                  aria-label={volume === 0 ? 'Unmute' : 'Mute'}
                  onClick={() => setVolume(volume === 0 ? 0.85 : 0)}
                  className="flex h-8 w-8 items-center justify-center rounded-full cursor-pointer"
                  style={{ color: 'var(--label-2)' }}
                >
                  {volume === 0 ? (
                    <VolumeX className="h-4 w-4" />
                  ) : (
                    <Volume2 className="h-4 w-4" />
                  )}
                </button>
                <MonochromeSlider
                  ariaLabel="Volume"
                  min={0}
                  max={1}
                  step={0.02}
                  value={volume}
                  onChange={setVolume}
                  testId="mini-player-volume"
                  thumbTestId="mini-player-volume-thumb"
                  className="w-24"
                />
              </div>

              <button
                type="button"
                data-testid="mini-player-queue-btn"
                aria-label="Toggle Up Next queue"
                aria-pressed={queueOpen}
                onClick={() => setQueueOpen((v) => !v)}
                className="tv-btn-glass hidden h-9 items-center justify-center gap-1.5 rounded-full px-3 text-[12px] font-semibold sm:inline-flex cursor-pointer"
              >
                <ListMusic className="h-3.5 w-3.5" />
                <span>Queue</span>
              </button>

              <button
                type="button"
                aria-label="Dismiss music player"
                onClick={() => {
                  setQueueOpen(false);
                  dismiss();
                }}
                className="tv-btn-glass flex h-9 w-9 items-center justify-center rounded-full cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
