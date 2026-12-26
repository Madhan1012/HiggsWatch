import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowLeft,
  Disc3,
  FolderOpen,
  ListMusic,
  Mic2,
  Music,
  Pause,
  Play,
  Search,
  Shuffle,
} from 'lucide-react';
import {
  apiClient,
  type MusicAlbum,
  type MusicArtist,
  type MusicPlaylist,
  type MusicSourceKind,
  type MusicTrack,
} from '../services/api';
import { useAudioPlayer } from '../contexts/AudioPlayerContext';
import type { UserPreferences } from '../types/media';

type MusicSubTab = 'playlists' | 'albums' | 'artists' | 'tracks';
type SourceFilter = 'all' | 'jellyfin' | 'local';

interface SelectedCollection {
  kind: 'playlist' | 'album' | 'artist';
  id: string;
  source: MusicSourceKind;
  name: string;
  subtitle?: string;
  artworkUrl?: string;
  overview?: string;
}

function formatDuration(sec?: number): string {
  if (!sec || sec <= 0) return '';
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

function formatTotalDuration(sec?: number): string {
  if (!sec || sec <= 0) return '';
  const mins = Math.round(sec / 60);
  if (mins < 60) return `${mins} min`;
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return m > 0 ? `${h}h ${m}m` : `${h}h`;
}

interface MusicViewProps {
  preferences: UserPreferences;
  onOpenSettings: () => void;
}

/**
 * Isolated monochrome frosted-glass Music module (Playlists-first).
 * Supports Jellyfin Music Libraries (Playlists, Albums, Artists, Tracks)
 * and optional read-only local folder streaming.
 */
export function MusicView({ preferences, onOpenSettings }: MusicViewProps) {
  const { currentTrack, playing, playTracks, togglePlay } = useAudioPlayer();

  const [tab, setTab] = useState<MusicSubTab>('playlists');
  const [sourceFilter, setSourceFilter] = useState<SourceFilter>('all');
  const [query, setQuery] = useState('');
  const [loading, setLoading] = useState(false);
  const [warnings, setWarnings] = useState<string[]>([]);

  const [playlists, setPlaylists] = useState<MusicPlaylist[]>([]);
  const [albums, setAlbums] = useState<MusicAlbum[]>([]);
  const [artists, setArtists] = useState<MusicArtist[]>([]);
  const [tracks, setTracks] = useState<MusicTrack[]>([]);

  const [selected, setSelected] = useState<SelectedCollection | null>(null);
  const [collectionTracks, setCollectionTracks] = useState<MusicTrack[]>([]);
  const [collectionLoading, setCollectionLoading] = useState(false);

  const bothSourcesEnabled =
    (preferences.musicJellyfinEnabled ?? true) && Boolean(preferences.musicLocalEnabled);

  const loadTab = useCallback(async () => {
    setLoading(true);
    setWarnings([]);
    try {
      if (tab === 'playlists') {
        const res = await apiClient.musicPlaylists(sourceFilter);
        setPlaylists(res.playlists ?? []);
        setWarnings(res.warnings ?? []);
      } else if (tab === 'albums') {
        const res = await apiClient.musicAlbums(query.trim() || undefined, sourceFilter);
        setAlbums(res.albums ?? []);
      } else if (tab === 'artists') {
        const res = await apiClient.musicArtists(query.trim() || undefined, sourceFilter);
        setArtists(res.artists ?? []);
      } else {
        const res = await apiClient.musicTracks(query.trim() || undefined, sourceFilter);
        setTracks(res.tracks ?? []);
      }
    } catch (err) {
      setWarnings([err instanceof Error ? err.message : 'Unable to load music library']);
    } finally {
      setLoading(false);
    }
  }, [tab, sourceFilter, query]);

  useEffect(() => {
    if (!selected) {
      const timer = window.setTimeout(() => {
        void loadTab();
      }, query ? 220 : 0);
      return () => window.clearTimeout(timer);
    }
  }, [loadTab, query, selected]);

  const openCollection = async (col: SelectedCollection) => {
    setSelected(col);
    setCollectionLoading(true);
    setCollectionTracks([]);
    try {
      if (col.kind === 'playlist') {
        const res = await apiClient.musicPlaylistTracks(col.source, col.id);
        setCollectionTracks(res.tracks ?? []);
      } else if (col.kind === 'album') {
        const res = await apiClient.musicAlbumTracks(col.source, col.id);
        setCollectionTracks(res.tracks ?? []);
      } else {
        const res = await apiClient.musicArtistTracks(col.source, col.id);
        setCollectionTracks(res.tracks ?? []);
      }
    } catch {
      setCollectionTracks([]);
    } finally {
      setCollectionLoading(false);
    }
  };

  const filteredPlaylists = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return playlists;
    return playlists.filter((p) => p.name.toLowerCase().includes(q));
  }, [playlists, query]);

  const renderTrackRows = (list: MusicTrack[]) => {
    if (list.length === 0) {
      return (
        <div className="tv-glass-panel rounded-[18px] p-8 text-center">
          <p className="text-[14px] font-medium" style={{ color: 'var(--label-2)' }}>
            No tracks found.
          </p>
        </div>
      );
    }
    return (
      <div
        data-testid="music-track-list"
        className="tv-glass-panel divide-y overflow-hidden rounded-[18px]"
        style={{ borderColor: 'var(--hairline)' }}
      >
        {list.map((tr, idx) => {
          const isCurrent =
            currentTrack?.id === tr.id && currentTrack?.source === tr.source;
          return (
            <button
              key={`${tr.source}-${tr.id}-${idx}`}
              type="button"
              onClick={() => {
                if (isCurrent) {
                  togglePlay();
                } else {
                  playTracks(list, idx);
                }
              }}
              className="group flex min-h-[56px] w-full items-center gap-3 px-4 py-2.5 text-left transition-colors hover:bg-white/[0.06] cursor-pointer"
              style={{
                borderColor: 'var(--hairline)',
                backgroundColor: isCurrent ? 'var(--surface-2)' : undefined,
              }}
            >
              <div
                className="relative flex h-10 w-10 shrink-0 items-center justify-center overflow-hidden rounded-[10px]"
                style={{
                  backgroundColor: 'var(--surface-3)',
                  border: '1px solid var(--hairline)',
                }}
              >
                {tr.artworkUrl ? (
                  <img
                    src={tr.artworkUrl}
                    alt=""
                    loading="lazy"
                    className="h-full w-full object-cover"
                  />
                ) : (
                  <Music className="h-4 w-4 opacity-60" />
                )}
                <span
                  className={`absolute inset-0 flex items-center justify-center bg-black/55 text-white transition-opacity ${
                    isCurrent ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'
                  }`}
                >
                  {isCurrent && playing ? (
                    <Pause className="h-4 w-4 fill-current" />
                  ) : (
                    <Play className="h-4 w-4 fill-current" />
                  )}
                </span>
              </div>

              <div className="min-w-0 flex-1">
                <p
                  className="truncate text-[14px] font-semibold"
                  style={{ color: 'var(--label)' }}
                >
                  {tr.title}
                </p>
                <p
                  className="truncate text-[12px]"
                  style={{ color: 'var(--label-2)' }}
                >
                  {[tr.artist, tr.album].filter(Boolean).join(' · ') ||
                    (tr.source === 'local' ? 'Local Folder' : 'Jellyfin')}
                </p>
              </div>

              <span
                className="hidden rounded-full px-2 py-0.5 text-[10.5px] font-semibold uppercase tracking-wide sm:inline-block"
                style={{
                  backgroundColor: 'var(--surface-2)',
                  color: 'var(--label-3)',
                }}
              >
                {tr.source === 'local' ? 'Local' : 'Jellyfin'}
              </span>

              {tr.durationSec ? (
                <span
                  className="tabular-nums text-[12px] font-medium"
                  style={{ color: 'var(--label-3)' }}
                >
                  {formatDuration(tr.durationSec)}
                </span>
              ) : null}
            </button>
          );
        })}
      </div>
    );
  };

  // Detail view for an opened Playlist / Album / Artist.
  if (selected) {
    const totalSec = collectionTracks.reduce((acc, t) => acc + (t.durationSec ?? 0), 0);
    return (
      <div
        data-testid="music-collection-view"
        className="mx-auto w-full max-w-[1280px] space-y-6 px-4 py-6 sm:px-6 lg:px-8"
      >
        <button
          type="button"
          onClick={() => setSelected(null)}
          className="tv-btn-glass inline-flex h-9 items-center gap-1.5 rounded-full px-3.5 text-[13px] font-semibold cursor-pointer"
        >
          <ArrowLeft className="h-4 w-4" />
          <span>Back to Music</span>
        </button>

        {/* Frosted Collection Header */}
        <div className="tv-glass-panel flex flex-col gap-5 rounded-[22px] p-5 sm:flex-row sm:items-end">
          <div
            data-testid="music-collection-artwork"
            className="flex aspect-square h-36 w-36 shrink-0 items-center justify-center overflow-hidden rounded-[16px]"
            style={{
              backgroundColor: 'var(--surface-2)',
              border: '1px solid var(--hairline)',
            }}
          >
            {selected.artworkUrl ? (
              <img
                src={selected.artworkUrl}
                alt={selected.name}
                className="aspect-square h-full w-full object-cover"
              />
            ) : selected.source === 'local' ? (
              <FolderOpen className="h-10 w-10 opacity-55" />
            ) : (
              <ListMusic className="h-10 w-10 opacity-55" />
            )}
          </div>

          <div className="min-w-0 flex-1 space-y-3">
            <div>
              <p
                className="text-[11px] font-semibold uppercase tracking-[0.08em]"
                style={{ color: 'var(--label-3)' }}
              >
                {selected.source === 'local' ? 'Local Folder' : 'Jellyfin'} · {selected.kind}
              </p>
              <h1
                className="font-display mt-1 truncate text-[26px] font-bold tracking-tight sm:text-[32px]"
                style={{ color: 'var(--label)' }}
              >
                {selected.name}
              </h1>
              <p className="mt-1 text-[13px]" style={{ color: 'var(--label-2)' }}>
                {[
                  selected.subtitle,
                  `${collectionTracks.length} tracks`,
                  formatTotalDuration(totalSec),
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </p>
              {selected.overview && (
                <p className="mt-2 line-clamp-2 text-[13px]" style={{ color: 'var(--label-2)' }}>
                  {selected.overview}
                </p>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2.5">
              <button
                type="button"
                data-testid="music-play-all-btn"
                disabled={collectionTracks.length === 0}
                onClick={() => playTracks(collectionTracks, 0)}
                className="tv-btn-primary inline-flex h-10 items-center gap-2 rounded-full px-6 text-[13.5px] font-semibold cursor-pointer disabled:opacity-45"
              >
                <Play className="h-4 w-4 fill-current" />
                <span>Play</span>
              </button>
              <button
                type="button"
                data-testid="music-shuffle-btn"
                disabled={collectionTracks.length === 0}
                onClick={() =>
                  playTracks(
                    collectionTracks,
                    Math.floor(Math.random() * collectionTracks.length),
                    { shuffle: true }
                  )
                }
                className="tv-btn-glass inline-flex h-10 items-center gap-2 rounded-full px-5 text-[13.5px] font-semibold cursor-pointer disabled:opacity-45"
              >
                <Shuffle className="h-4 w-4" />
                <span>Shuffle</span>
              </button>
            </div>
          </div>
        </div>

        {collectionLoading ? (
          <div
            data-testid="music-skeleton-rows"
            className="tv-glass-panel divide-y overflow-hidden rounded-[18px]"
            style={{ borderColor: 'var(--hairline)' }}
          >
            {Array.from({ length: 6 }).map((_, idx) => (
              <div
                key={idx}
                className="flex min-h-[56px] items-center gap-3 px-4 py-2.5"
                style={{ borderColor: 'var(--hairline)' }}
              >
                <div className="tv-shimmer h-10 w-10 shrink-0 rounded-[10px]" />
                <div className="min-w-0 flex-1 space-y-2">
                  <div className="tv-shimmer h-3.5 w-2/5 rounded-full" />
                  <div className="tv-shimmer h-2.5 w-1/4 rounded-full" />
                </div>
                <div className="tv-shimmer h-3 w-10 rounded-full" />
              </div>
            ))}
          </div>
        ) : (
          renderTrackRows(collectionTracks)
        )}
      </div>
    );
  }

  return (
    <div
      data-testid="music-view"
      className="mx-auto w-full max-w-[1280px] space-y-5 px-4 py-6 sm:px-6 lg:px-8"
    >
      {/* Top Frosted Sub-Tabs + Search + Source Pills */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div
          data-testid="music-tablist"
          className="grid w-full grid-cols-4 items-center gap-1 rounded-full p-1 sm:inline-flex sm:w-auto"
          role="tablist"
          aria-label="Music library sections"
          style={{
            backgroundColor: 'var(--surface-2)',
            boxShadow: 'inset 0 0 0 1px var(--hairline)',
          }}
        >
          {(
            [
              { id: 'playlists' as MusicSubTab, label: 'Playlists', icon: ListMusic },
              { id: 'albums' as MusicSubTab, label: 'Albums', icon: Disc3 },
              { id: 'artists' as MusicSubTab, label: 'Artists', icon: Mic2 },
              { id: 'tracks' as MusicSubTab, label: 'Tracks', icon: Music },
            ]
          ).map((item) => {
            const Icon = item.icon;
            const active = tab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                role="tab"
                aria-selected={active}
                data-testid={`music-tab-${item.id}`}
                onClick={() => setTab(item.id)}
                className="flex min-h-[40px] w-full items-center justify-center gap-1 rounded-full px-1.5 text-xs font-semibold whitespace-nowrap transition-colors cursor-pointer sm:h-9 sm:w-auto sm:gap-1.5 sm:px-4 sm:text-sm"
                style={{
                  backgroundColor: active ? 'var(--cta-primary-bg)' : 'transparent',
                  color: active ? 'var(--cta-primary-fg)' : 'var(--label-2)',
                }}
              >
                <Icon className="h-3.5 w-3.5 shrink-0" />
                <span className="truncate">{item.label}</span>
              </button>
            );
          })}
        </div>

        <div className="flex w-full flex-col gap-2 sm:w-auto sm:flex-row sm:items-center">
          {bothSourcesEnabled && (
            <div
              className="inline-flex items-center gap-1 self-start rounded-full p-1"
              style={{
                backgroundColor: 'var(--surface-2)',
                boxShadow: 'inset 0 0 0 1px var(--hairline)',
              }}
            >
              {(['all', 'jellyfin', 'local'] as SourceFilter[]).map((src) => {
                const active = sourceFilter === src;
                return (
                  <button
                    key={src}
                    type="button"
                    onClick={() => setSourceFilter(src)}
                    className="h-8 rounded-full px-3 text-[12px] font-semibold capitalize cursor-pointer transition-colors"
                    style={{
                      backgroundColor: active ? 'var(--cta-primary-bg)' : 'transparent',
                      color: active ? 'var(--cta-primary-fg)' : 'var(--label-2)',
                    }}
                  >
                    {src}
                  </button>
                );
              })}
            </div>
          )}

          <div
            data-testid="music-filter-wrap"
            className="relative w-full sm:w-64 sm:max-w-xs"
          >
            <Search
              className="pointer-events-none absolute top-1/2 left-3.5 h-4 w-4 -translate-y-1/2"
              style={{ color: 'var(--label-3)' }}
            />
            <input
              type="search"
              data-testid="music-filter-input"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={`Filter ${tab}…`}
              aria-label="Filter music"
              className="min-h-[44px] w-full rounded-full pr-4 pl-10 text-base sm:h-10 sm:min-h-0 sm:text-sm focus:outline-none"
              style={{
                backgroundColor: 'var(--surface-2)',
                color: 'var(--label)',
                boxShadow: 'inset 0 0 0 1px var(--hairline)',
              }}
            />
          </div>
        </div>
      </div>

      {warnings.length > 0 && (
        <div
          className="tv-glass-panel flex flex-wrap items-center justify-between gap-2 rounded-[14px] px-4 py-3 text-[13px]"
          style={{ color: 'var(--label-2)' }}
        >
          <span>{warnings.join(' · ')}</span>
          <button
            type="button"
            onClick={onOpenSettings}
            className="tv-btn-glass h-8 rounded-full px-3 text-[12px] font-semibold cursor-pointer"
          >
            Playback Settings
          </button>
        </div>
      )}

      {loading ? (
        tab === 'tracks' ? (
          <div
            data-testid="music-skeleton-rows"
            className="tv-glass-panel divide-y overflow-hidden rounded-[18px]"
            style={{ borderColor: 'var(--hairline)' }}
          >
            {Array.from({ length: 6 }).map((_, idx) => (
              <div
                key={idx}
                className="flex min-h-[56px] items-center gap-3 px-4 py-2.5"
                style={{ borderColor: 'var(--hairline)' }}
              >
                <div className="tv-shimmer h-10 w-10 shrink-0 rounded-[10px]" />
                <div className="min-w-0 flex-1 space-y-2">
                  <div className="tv-shimmer h-3.5 w-2/5 rounded-full" />
                  <div className="tv-shimmer h-2.5 w-1/4 rounded-full" />
                </div>
                <div className="tv-shimmer h-3 w-10 rounded-full" />
              </div>
            ))}
          </div>
        ) : (
          <div
            data-testid="music-skeleton-grid"
            className="grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5"
          >
            {Array.from({ length: 6 }).map((_, idx) => (
              <div
                key={idx}
                className="tv-glass-panel flex flex-col overflow-hidden rounded-[18px] p-3"
              >
                <div className="tv-shimmer mb-3 aspect-square w-full shrink-0 rounded-[12px]" />
                <div className="tv-shimmer h-3.5 w-3/4 rounded-full" />
                <div className="tv-shimmer mt-2 h-2.5 w-1/2 rounded-full" />
              </div>
            ))}
          </div>
        )
      ) : tab === 'playlists' ? (
        filteredPlaylists.length === 0 ? (
          <div className="tv-glass-panel space-y-3 rounded-[20px] p-10 text-center">
            <ListMusic className="mx-auto h-9 w-9 opacity-45" />
            <p className="text-[15px] font-semibold" style={{ color: 'var(--label)' }}>
              No music playlists available yet
            </p>
            <p className="mx-auto max-w-md text-[13px]" style={{ color: 'var(--label-2)' }}>
              Connect your local Jellyfin server with Music Playlists or enable a Local Music Folder in Settings.
            </p>
            <button
              type="button"
              onClick={onOpenSettings}
              className="tv-btn-primary inline-flex h-9 items-center rounded-full px-5 text-[13px] font-semibold cursor-pointer"
            >
              Configure Music Sources
            </button>
          </div>
        ) : (
          <div
            data-testid="music-playlists-grid"
            className="grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5"
          >
            {filteredPlaylists.map((pl) => (
              <button
                key={`${pl.source}-${pl.id}`}
                type="button"
                onClick={() =>
                  void openCollection({
                    kind: 'playlist',
                    id: pl.id,
                    source: pl.source,
                    name: pl.name,
                    artworkUrl: pl.artworkUrl,
                    overview: pl.overview,
                  })
                }
                className="tv-glass-panel group flex flex-col overflow-hidden rounded-[18px] p-3 text-left transition-transform duration-150 hover:-translate-y-0.5 cursor-pointer"
              >
                <div
                  data-testid="music-playlist-artwork"
                  className="relative mb-3 flex aspect-square w-full shrink-0 items-center justify-center overflow-hidden rounded-[12px]"
                  style={{
                    backgroundColor: 'var(--surface-2)',
                    border: '1px solid var(--hairline)',
                  }}
                >
                  {pl.artworkUrl ? (
                    <img
                      src={pl.artworkUrl}
                      alt={pl.name}
                      loading="lazy"
                      className="aspect-square h-full w-full object-cover transition-transform duration-300 group-hover:scale-105"
                    />
                  ) : pl.source === 'local' ? (
                    <FolderOpen className="h-9 w-9 opacity-45" />
                  ) : (
                    <ListMusic className="h-9 w-9 opacity-45" />
                  )}
                  <span className="absolute right-2.5 bottom-2.5 flex h-9 w-9 items-center justify-center rounded-full bg-white text-black opacity-0 shadow-lg transition-opacity group-hover:opacity-100">
                    <Play className="h-4 w-4 fill-current" />
                  </span>
                </div>
                <p
                  className="truncate text-[14px] font-semibold"
                  style={{ color: 'var(--label)' }}
                >
                  {pl.name}
                </p>
                <p className="mt-0.5 text-[12px]" style={{ color: 'var(--label-2)' }}>
                  {pl.trackCount} tracks · {pl.source === 'local' ? 'Local' : 'Jellyfin'}
                </p>
              </button>
            ))}
          </div>
        )
      ) : tab === 'albums' ? (
        albums.length === 0 ? (
          <div className="tv-glass-panel rounded-[18px] p-10 text-center text-[14px]" style={{ color: 'var(--label-2)' }}>
            No albums found.
          </div>
        ) : (
          <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5">
            {albums.map((alb) => (
              <button
                key={`${alb.source}-${alb.id}`}
                type="button"
                onClick={() =>
                  void openCollection({
                    kind: 'album',
                    id: alb.id,
                    source: alb.source,
                    name: alb.name,
                    subtitle: [alb.artist, alb.year].filter(Boolean).join(' · '),
                    artworkUrl: alb.artworkUrl,
                  })
                }
                className="tv-glass-panel group flex flex-col overflow-hidden rounded-[18px] p-3 text-left transition-transform duration-150 hover:-translate-y-0.5 cursor-pointer"
              >
                <div
                  data-testid="music-album-artwork"
                  className="mb-3 flex aspect-square w-full shrink-0 items-center justify-center overflow-hidden rounded-[12px]"
                  style={{
                    backgroundColor: 'var(--surface-2)',
                    border: '1px solid var(--hairline)',
                  }}
                >
                  {alb.artworkUrl ? (
                    <img
                      src={alb.artworkUrl}
                      alt={alb.name}
                      loading="lazy"
                      className="aspect-square h-full w-full object-cover transition-transform duration-300 group-hover:scale-105"
                    />
                  ) : (
                    <Disc3 className="h-9 w-9 opacity-45" />
                  )}
                </div>
                <p className="truncate text-[14px] font-semibold" style={{ color: 'var(--label)' }}>
                  {alb.name}
                </p>
                <p className="mt-0.5 truncate text-[12px]" style={{ color: 'var(--label-2)' }}>
                  {alb.artist || 'Unknown Artist'}
                </p>
              </button>
            ))}
          </div>
        )
      ) : tab === 'artists' ? (
        artists.length === 0 ? (
          <div className="tv-glass-panel rounded-[18px] p-10 text-center text-[14px]" style={{ color: 'var(--label-2)' }}>
            No artists found.
          </div>
        ) : (
          <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5">
            {artists.map((ar) => (
              <button
                key={`${ar.source}-${ar.id}`}
                type="button"
                onClick={() =>
                  void openCollection({
                    kind: 'artist',
                    id: ar.id,
                    source: ar.source,
                    name: ar.name,
                    artworkUrl: ar.artworkUrl,
                  })
                }
                className="tv-glass-panel group flex flex-col items-center overflow-hidden rounded-[18px] p-4 text-center transition-transform duration-150 hover:-translate-y-0.5 cursor-pointer"
              >
                <div
                  className="mb-3 flex h-24 w-24 items-center justify-center overflow-hidden rounded-full"
                  style={{
                    backgroundColor: 'var(--surface-2)',
                    border: '1px solid var(--hairline)',
                  }}
                >
                  {ar.artworkUrl ? (
                    <img
                      src={ar.artworkUrl}
                      alt={ar.name}
                      loading="lazy"
                      className="h-full w-full object-cover"
                    />
                  ) : (
                    <Mic2 className="h-8 w-8 opacity-45" />
                  )}
                </div>
                <p className="w-full truncate text-[14px] font-semibold" style={{ color: 'var(--label)' }}>
                  {ar.name}
                </p>
                {ar.trackCount ? (
                  <p className="mt-0.5 text-[12px]" style={{ color: 'var(--label-2)' }}>
                    {ar.trackCount} tracks
                  </p>
                ) : null}
              </button>
            ))}
          </div>
        )
      ) : (
        renderTrackRows(tracks)
      )}
    </div>
  );
}
