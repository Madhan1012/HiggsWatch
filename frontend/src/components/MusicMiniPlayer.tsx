import React, { useState } from 'react';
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
          className="fixed right-4 bottom-[86px] z-[45] flex max-h-[60vh] w-[min(92vw,380px)] flex-col overflow-hidden rounded-[20px] shadow-2xl backdrop-blur-xl"
          style={{
            backgroundColor: 'var(--surface-1)',
            border: '1px solid var(--hairline)',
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

      {/* Docked Frosted Bottom Mini-Player (contained within main tab pane; never overlaps sidebar) */}
      {!expanded && (
        <div
          data-testid="music-mini-player"
          role="region"
          aria-label="Music Mini Player"
          className={`fixed right-0 bottom-0 left-0 z-[40] border-t px-3 py-2 backdrop-blur-xl transition-[left] duration-200 ease-out sm:px-5 ${
            sidebarCollapsed ? 'lg:left-[68px]' : 'lg:left-[236px]'
          }`}
          style={{
            backgroundColor: 'color-mix(in srgb, var(--surface-1) 86%, transparent)',
            borderColor: 'var(--hairline)',
            color: 'var(--label)',
            paddingBottom: 'max(env(safe-area-inset-bottom, 8px), 8px)',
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
          <div className="mx-auto flex max-w-[1400px] items-center gap-3">
            {/* Track Artwork + Title/Artist — tap to expand full-screen Apple Music player */}
            <button
              type="button"
              data-testid="mini-player-expand-btn"
              aria-label="Expand Apple Music player"
              onClick={() => {
                setQueueOpen(false);
                setExpanded(true);
              }}
              className="group flex min-w-0 flex-1 items-center gap-3 rounded-[12px] p-1 text-left transition-colors hover:bg-white/[0.06] sm:max-w-[300px] cursor-pointer"
            >
              <div
                className="relative flex aspect-square h-11 w-11 shrink-0 items-center justify-center overflow-hidden rounded-[10px]"
                style={{
                  backgroundColor: 'var(--surface-2)',
                  border: '1px solid var(--hairline)',
                }}
              >
                {currentTrack.artworkUrl ? (
                  <img
                    src={currentTrack.artworkUrl}
                    alt={currentTrack.title}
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

          {/* Center Transport + Scrubber */}
          <div className="flex flex-col items-center gap-1 sm:flex-1">
            <div className="flex items-center gap-1.5 sm:gap-2">
              <button
                type="button"
                aria-label="Toggle shuffle"
                aria-pressed={shuffle}
                onClick={toggleShuffle}
                className="hidden h-8 w-8 items-center justify-center rounded-full sm:flex cursor-pointer transition-opacity"
                style={{
                  backgroundColor: shuffle ? 'var(--cta-primary-bg)' : 'transparent',
                  color: shuffle ? 'var(--cta-primary-fg)' : 'var(--label-2)',
                }}
              >
                <Shuffle className="h-3.5 w-3.5" />
              </button>

              <button
                type="button"
                aria-label="Previous track"
                onClick={prev}
                className="tv-btn-glass flex h-9 w-9 items-center justify-center rounded-full cursor-pointer"
              >
                <SkipBack className="h-4 w-4" />
              </button>

              <button
                type="button"
                data-testid="mini-player-play-pause"
                aria-label={playing ? 'Pause' : 'Play'}
                onClick={togglePlay}
                className="tv-btn-primary flex h-10 w-10 items-center justify-center rounded-full cursor-pointer"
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
                className="tv-btn-glass flex h-9 w-9 items-center justify-center rounded-full cursor-pointer"
              >
                <SkipForward className="h-4 w-4" />
              </button>

              <button
                type="button"
                aria-label={`Repeat: ${repeat}`}
                aria-pressed={repeat !== 'off'}
                onClick={cycleRepeat}
                className="hidden h-8 w-8 items-center justify-center rounded-full sm:flex cursor-pointer transition-opacity"
                style={{
                  backgroundColor: repeat !== 'off' ? 'var(--cta-primary-bg)' : 'transparent',
                  color: repeat !== 'off' ? 'var(--cta-primary-fg)' : 'var(--label-2)',
                }}
              >
                {repeat === 'one' ? (
                  <Repeat1 className="h-3.5 w-3.5" />
                ) : (
                  <Repeat className="h-3.5 w-3.5" />
                )}
              </button>
            </div>

            {/* Scrubber */}
            <div className="hidden w-full max-w-md items-center gap-2 sm:flex">
              <span className="tabular-nums text-[10.5px]" style={{ color: 'var(--label-3)' }}>
                {formatSec(currentTime)}
              </span>
              <input
                type="range"
                aria-label="Seek audio position"
                min={0}
                max={effectiveDuration || 1}
                step={1}
                value={Math.min(currentTime, effectiveDuration || 1)}
                onChange={(e) => seek(Number(e.target.value))}
                className="h-1 flex-1 cursor-pointer accent-current"
                style={{ color: 'var(--label)' }}
              />
              <span className="tabular-nums text-[10.5px]" style={{ color: 'var(--label-3)' }}>
                {formatSec(effectiveDuration)}
              </span>
            </div>
          </div>

          {/* Right Controls: Volume (desktop) + Queue + Dismiss */}
          <div className="flex shrink-0 items-center gap-1.5 sm:gap-2">
            <div className="hidden items-center gap-1.5 md:flex">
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
              <input
                type="range"
                aria-label="Volume"
                min={0}
                max={1}
                step={0.05}
                value={volume}
                onChange={(e) => setVolume(Number(e.target.value))}
                className="h-1 w-20 cursor-pointer accent-current"
                style={{ color: 'var(--label)' }}
              />
            </div>

            <button
              type="button"
              data-testid="mini-player-queue-btn"
              aria-label="Toggle Up Next queue"
              aria-pressed={queueOpen}
              onClick={() => setQueueOpen((v) => !v)}
              className="tv-btn-glass inline-flex h-9 items-center gap-1.5 rounded-full px-3 text-[12px] font-semibold cursor-pointer"
            >
              <ListMusic className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">Queue</span>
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
