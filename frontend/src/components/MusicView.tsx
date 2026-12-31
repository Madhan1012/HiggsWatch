import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  Disc3,
  FolderArchive,
  FolderOpen,
  GripVertical,
  HardDrive,
  ListMusic,
  Mic2,
  Music,
  Pause,
  Play,
  Search,
  Shuffle,
  Trash2,
} from 'lucide-react';
import {
  apiClient,
  type MusicAlbum,
  type MusicArtist,
  type MusicPlaylist,
  type MusicSourceKind,
  type MusicTrack,
} from '../services/api';
import { useUpstreamStatus } from '../contexts/UpstreamStatusContext';
import {
  clearOfflineMusicDb,
  deleteOfflinePlaylist,
  deleteOfflineTrack,
  getOfflineLibrarySummary,
  listAllOfflineTracks,
  listOfflinePlaylistTracks,
  reorderOfflinePlaylistTracks,
  type OfflineLibrarySummary,
  type OfflineTrackRecord,
} from '../services/offlineMusicDb';
import {
  importMusicZipFile,
  type ZipImportProgress,
} from '../services/offlineMusicZip';
import { useAudioPlayer } from '../contexts/AudioPlayerContext';
import type { UserPreferences } from '../types/media';

type MusicSubTab = 'playlists' | 'albums' | 'artists' | 'tracks';
type SourceFilter = 'all' | 'offline' | 'jellyfin' | 'local';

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

function sourceBadgeLabel(source: MusicSourceKind): string {
  if (source === 'offline') return 'Offline';
  if (source === 'local') return 'Local';
  return 'Jellyfin';
}

interface MusicViewProps {
  preferences: UserPreferences;
  onOpenSettings: () => void;
  offlineOnly?: boolean;
}

/**
 * Isolated monochrome frosted-glass Music module (Playlists-first).
 * Supports iPhone Offline `Music.zip` MP3 playlists (with embedded ID3 cover art
 * and touch drag-and-drop ordering), Jellyfin Music Libraries, and Local Folders.
 */
export function MusicView({
  preferences,
  onOpenSettings,
  offlineOnly = false,
}: MusicViewProps) {
  const {
    currentTrack,
    playing,
    playTracks,
    togglePlay,
    setExpanded,
    syncPlaylistQueueOrder,
  } = useAudioPlayer();
  const { jellyfinOffline } = useUpstreamStatus();
  const prevJellyfinOfflineRef = useRef(jellyfinOffline);

  const [tab, setTab] = useState<MusicSubTab>('playlists');
  const [sourceFilter, setSourceFilter] = useState<SourceFilter>(
    offlineOnly ? 'offline' : 'all'
  );
  const [query, setQuery] = useState('');
  const [loading, setLoading] = useState(false);
  const [warnings, setWarnings] = useState<string[]>([]);

  const [playlists, setPlaylists] = useState<MusicPlaylist[]>([]);
  const [albums, setAlbums] = useState<MusicAlbum[]>([]);
  const [artists, setArtists] = useState<MusicArtist[]>([]);
  const [tracks, setTracks] = useState<MusicTrack[]>([]);

  // Offline MP3 library state (IndexedDB)
  const [offlineSummary, setOfflineSummary] = useState<OfflineLibrarySummary>({
    playlists: [],
    totalTracks: 0,
    totalBytes: 0,
    storageUsedMB: 0,
  });
  const [offlinePlaylists, setOfflinePlaylists] = useState<MusicPlaylist[]>([]);
  const [offlineTracks, setOfflineTracks] = useState<MusicTrack[]>([]);
  const [importProgress, setImportProgress] = useState<ZipImportProgress | null>(null);
  const [importToast, setImportToast] = useState<string | null>(null);
  const [importError, setImportError] = useState<string | null>(null);
  const [showOfflineCardDesktop, setShowOfflineCardDesktop] = useState(false);
  const zipInputRef = useRef<HTMLInputElement | null>(null);

  // Track cover Blob Object URLs created by this view so we can revoke cleanly
  const coverUrlsRef = useRef<Map<string, string>>(new Map());
  const audioUrlsRef = useRef<Map<string, string>>(new Map());

  const [selected, setSelected] = useState<SelectedCollection | null>(null);
  const [collectionTracks, setCollectionTracks] = useState<MusicTrack[]>([]);
  const [collectionLoading, setCollectionLoading] = useState(false);

  // Pointer/touch drag-and-drop state for offline playlists
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const dragIndexRef = useRef<number>(-1);
  const collectionTracksRef = useRef<MusicTrack[]>([]);
  collectionTracksRef.current = collectionTracks;
  const rowRefs = useRef<Array<HTMLDivElement | null>>([]);

  const getCoverUrl = useCallback((key: string, blob?: Blob): string | undefined => {
    if (!blob) return undefined;
    const existing = coverUrlsRef.current.get(key);
    if (existing) return existing;
    const url = URL.createObjectURL(blob);
    coverUrlsRef.current.set(key, url);
    return url;
  }, []);

  const getAudioUrl = useCallback((trackId: string, blob: Blob): string => {
    const existing = audioUrlsRef.current.get(trackId);
    if (existing) return existing;
    const url = URL.createObjectURL(blob);
    audioUrlsRef.current.set(trackId, url);
    return url;
  }, []);

  const revokeOfflineUrls = useCallback(() => {
    for (const url of coverUrlsRef.current.values()) {
      URL.revokeObjectURL(url);
    }
    for (const url of audioUrlsRef.current.values()) {
      URL.revokeObjectURL(url);
    }
    coverUrlsRef.current.clear();
    audioUrlsRef.current.clear();
  }, []);

  useEffect(() => {
    return () => {
      // Keep audio URLs alive if an offline track is still playing across view navigation;
      // only revoke cover URLs when the view unmounts.
      for (const url of coverUrlsRef.current.values()) {
        URL.revokeObjectURL(url);
      }
      coverUrlsRef.current.clear();
    };
  }, []);

  const mapOfflineRecordToTrack = useCallback(
    (rec: OfflineTrackRecord, trackNumber: number): MusicTrack => ({
      id: rec.id,
      source: 'offline',
      playlistId: rec.playlistId,
      title: rec.title,
      artist: rec.artist || undefined,
      album: rec.album || undefined,
      trackNumber,
      durationSec: rec.duration > 0 ? rec.duration : undefined,
      streamUrl: getAudioUrl(rec.id, rec.audioBlob),
      artworkUrl: getCoverUrl(`tr:${rec.id}`, rec.coverBlob),
    }),
    [getAudioUrl, getCoverUrl]
  );

  const hydrateOfflineLibrary = useCallback(async () => {
    const [summary, allRecs] = await Promise.all([
      getOfflineLibrarySummary(),
      listAllOfflineTracks(),
    ]);
    setOfflineSummary(summary);
    setOfflinePlaylists(
      summary.playlists.map((pl) => ({
        id: pl.id,
        source: 'offline',
        name: pl.name,
        trackCount: pl.trackCount,
        durationSec: pl.durationSec > 0 ? pl.durationSec : undefined,
        artworkUrl: getCoverUrl(`pl:${pl.id}`, pl.coverBlob),
      }))
    );
    setOfflineTracks(
      allRecs.map((rec, idx) => mapOfflineRecordToTrack(rec, idx + 1))
    );
  }, [getCoverUrl, mapOfflineRecordToTrack]);

  useEffect(() => {
    void hydrateOfflineLibrary();
  }, [hydrateOfflineLibrary]);

  useEffect(() => {
    if (offlineOnly && sourceFilter !== 'offline') {
      setSourceFilter('offline');
    }
  }, [offlineOnly, sourceFilter]);

  const loadTab = useCallback(async () => {
    if (offlineOnly || sourceFilter === 'offline') {
      setLoading(false);
      setWarnings([]);
      setPlaylists([]);
      setAlbums([]);
      setArtists([]);
      setTracks([]);
      return;
    }

    setLoading(true);
    setWarnings([]);
    const apiSource = sourceFilter === 'all' ? 'all' : sourceFilter;
    try {
      if (tab === 'playlists') {
        const res = await apiClient.musicPlaylists(apiSource);
        setPlaylists(res.playlists ?? []);
        setWarnings(res.warnings ?? []);
      } else if (tab === 'albums') {
        const res = await apiClient.musicAlbums(query.trim() || undefined, apiSource);
        setAlbums(res.albums ?? []);
      } else if (tab === 'artists') {
        const res = await apiClient.musicArtists(query.trim() || undefined, apiSource);
        setArtists(res.artists ?? []);
      } else {
        const res = await apiClient.musicTracks(query.trim() || undefined, apiSource);
        setTracks(res.tracks ?? []);
      }
    } catch (err) {
      if (offlineSummary.totalTracks === 0) {
        setWarnings([err instanceof Error ? err.message : 'Unable to load music library']);
      }
    } finally {
      setLoading(false);
    }
  }, [tab, sourceFilter, query, offlineOnly, offlineSummary.totalTracks]);

  useEffect(() => {
    if (!selected) {
      const timer = window.setTimeout(() => {
        void loadTab();
      }, query ? 220 : 0);
      return () => window.clearTimeout(timer);
    }
  }, [loadTab, query, selected]);

  // Automatically refresh Music view when PC Jellyfin transitions between offline and online.
  useEffect(() => {
    if (prevJellyfinOfflineRef.current !== jellyfinOffline) {
      prevJellyfinOfflineRef.current = jellyfinOffline;
      if (!selected) {
        void loadTab();
      }
    }
  }, [jellyfinOffline, loadTab, selected]);

  const handleZipSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    setImportToast(null);
    setImportError(null);
    setImportProgress({ phase: 'reading', done: 0, total: 1, detail: 'Reading ZIP directory…' });
    try {
      const res = await importMusicZipFile(file, (p) => setImportProgress(p));
      await hydrateOfflineLibrary();

      if (res.warning) {
        setImportError(res.warning);
      }

      if (res.importedCount === 0 && !res.warning) {
        if (res.skippedDuplicates > 0) {
          setImportToast(
            `All ${res.skippedDuplicates} MP3s already in your library (custom order preserved).`
          );
        } else {
          setImportToast(
            res.skippedNonMp3 > 0
              ? `No .mp3 files found (${res.skippedNonMp3} non-MP3 files skipped).`
              : 'No .mp3 files found inside ZIP.'
          );
        }
      } else if (res.importedCount > 0) {
        const parts = [
          `Imported ${res.importedCount} MP3${res.importedCount === 1 ? '' : 's'} across ${res.playlistsTouched} playlist${res.playlistsTouched === 1 ? '' : 's'}`,
        ];
        if (res.skippedNonMp3 > 0) {
          parts.push(`${res.skippedNonMp3} non-MP3 skipped`);
        }
        if (res.skippedDuplicates > 0) {
          parts.push(`${res.skippedDuplicates} existing kept in order`);
        }
        setImportToast(parts.join(' · '));
      }

      if (selected?.source === 'offline') {
        const recs = await listOfflinePlaylistTracks(selected.id);
        setCollectionTracks(recs.map((r, i) => mapOfflineRecordToTrack(r, i + 1)));
      }
    } catch (err) {
      setImportError(
        err instanceof Error ? err.message : 'Unable to import Music.zip'
      );
    } finally {
      setImportProgress(null);
      e.target.value = '';
    }
  };

  const handleClearOffline = async () => {
    await clearOfflineMusicDb();
    revokeOfflineUrls();
    await hydrateOfflineLibrary();
    setImportToast('Cleared offline MP3 library from this device.');
    if (selected?.source === 'offline') {
      setSelected(null);
      setCollectionTracks([]);
    }
  };

  const handleDeleteOfflinePlaylist = async (playlistId: string, name: string) => {
    await deleteOfflinePlaylist(playlistId);
    await hydrateOfflineLibrary();
    setSelected(null);
    setCollectionTracks([]);
    setImportToast(`Deleted offline playlist "${name}".`);
  };

  const handleDeleteOfflineTrack = async (playlistId: string, trackId: string) => {
    await deleteOfflineTrack(playlistId, trackId);
    const nextTracks = collectionTracksRef.current
      .filter((t) => t.id !== trackId)
      .map((t, i) => ({ ...t, trackNumber: i + 1 }));
    setCollectionTracks(nextTracks);
    syncPlaylistQueueOrder(playlistId, nextTracks);
    await hydrateOfflineLibrary();
    if (nextTracks.length === 0) {
      setSelected(null);
    }
  };

  const openCollection = async (col: SelectedCollection) => {
    setSelected(col);
    setCollectionLoading(true);
    setCollectionTracks([]);
    try {
      if (col.source === 'offline') {
        const recs = await listOfflinePlaylistTracks(col.id);
        setCollectionTracks(recs.map((r, i) => mapOfflineRecordToTrack(r, i + 1)));
      } else if (col.kind === 'playlist') {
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

  // Pointer-event touch/mouse drag-and-drop reordering for offline playlists.
  // Uses window-level pointermove/pointerup listeners so DOM node reordering never
  // drops pointer capture on iOS Safari or Chromium.
  const handleDragPointerDown = (
    e: React.PointerEvent<HTMLButtonElement>,
    idx: number,
    trackId: string
  ) => {
    e.preventDefault();
    e.stopPropagation();
    dragIndexRef.current = idx;
    setDraggingId(trackId);

    const onMove = (ev: PointerEvent) => {
      const curIdx = dragIndexRef.current;
      if (curIdx < 0) return;

      const pointerY = ev.clientY;
      const rows = rowRefs.current;
      let targetIdx = curIdx;

      for (let i = 0; i < rows.length; i++) {
        const el = rows[i];
        if (!el) continue;
        const rect = el.getBoundingClientRect();
        const midY = rect.top + rect.height / 2;
        if (i < curIdx && pointerY < midY) {
          targetIdx = i;
          break;
        }
        if (i > curIdx && pointerY > midY) {
          targetIdx = i;
        }
      }

      if (targetIdx !== curIdx) {
        dragIndexRef.current = targetIdx;
        const prev = collectionTracksRef.current;
        if (
          curIdx >= 0 &&
          curIdx < prev.length &&
          targetIdx >= 0 &&
          targetIdx < prev.length
        ) {
          const next = [...prev];
          const [moved] = next.splice(curIdx, 1);
          next.splice(targetIdx, 0, moved);
          const renumbered = next.map((tr, i) => ({ ...tr, trackNumber: i + 1 }));
          collectionTracksRef.current = renumbered;
          setCollectionTracks(renumbered);
        }
      }
    };

    const onEnd = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onEnd);
      window.removeEventListener('pointercancel', onEnd);

      if (dragIndexRef.current < 0) return;
      dragIndexRef.current = -1;
      setDraggingId(null);

      if (selected?.source === 'offline') {
        const ordered = collectionTracksRef.current;
        void reorderOfflinePlaylistTracks(
          selected.id,
          ordered.map((t) => t.id)
        ).then(() => {
          syncPlaylistQueueOrder(selected.id, ordered);
          return hydrateOfflineLibrary();
        });
      }
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onEnd);
    window.addEventListener('pointercancel', onEnd);
  };

  const mergedPlaylists = useMemo(() => {
    const includeOffline = sourceFilter === 'all' || sourceFilter === 'offline';
    const includeServer = !offlineOnly && sourceFilter !== 'offline';
    const combined: MusicPlaylist[] = [
      ...(includeOffline ? offlinePlaylists : []),
      ...(includeServer ? playlists : []),
    ];
    const q = query.trim().toLowerCase();
    if (!q) return combined;
    return combined.filter((p) => p.name.toLowerCase().includes(q));
  }, [offlinePlaylists, playlists, sourceFilter, offlineOnly, query]);

  const mergedTracks = useMemo(() => {
    const includeOffline = sourceFilter === 'all' || sourceFilter === 'offline';
    const includeServer = !offlineOnly && sourceFilter !== 'offline';
    const q = query.trim().toLowerCase();
    const devTracks = includeOffline
      ? q
        ? offlineTracks.filter(
            (t) =>
              t.title.toLowerCase().includes(q) ||
              (t.artist ?? '').toLowerCase().includes(q) ||
              (t.album ?? '').toLowerCase().includes(q)
          )
        : offlineTracks
      : [];
    return [...devTracks, ...(includeServer ? tracks : [])];
  }, [offlineTracks, tracks, sourceFilter, offlineOnly, query]);

  const renderTrackRows = (list: MusicTrack[], allowOfflineEdit = false) => {
    if (list.length === 0) {
      return (
        <div className="tv-glass-panel rounded-[18px] p-8 text-center">
          <p className="text-[14px] font-medium" style={{ color: 'var(--label-2)' }}>
            No tracks found.
          </p>
        </div>
      );
    }
    rowRefs.current = rowRefs.current.slice(0, list.length);

    return (
      <div
        data-testid="music-track-list"
        className="tv-glass-panel divide-y overflow-hidden rounded-[18px]"
        style={{ borderColor: 'var(--hairline)' }}
      >
        {list.map((tr, idx) => {
          const isCurrent =
            currentTrack?.id === tr.id && currentTrack?.source === tr.source;
          const isDragging = allowOfflineEdit && draggingId === tr.id;
          return (
            <div
              key={`${tr.source}-${tr.id}`}
              ref={(el) => {
                rowRefs.current[idx] = el;
              }}
              data-testid={allowOfflineEdit ? `offline-track-row-${idx}` : undefined}
              className="group flex min-h-[60px] w-full items-center gap-2 px-3 py-2 transition-all sm:gap-3 sm:px-4"
              style={{
                borderColor: 'var(--hairline)',
                backgroundColor: isDragging
                  ? 'var(--surface-3)'
                  : isCurrent
                  ? 'var(--surface-2)'
                  : undefined,
                transform: isDragging ? 'scale(1.015)' : undefined,
                boxShadow: isDragging ? '0 10px 28px rgba(0,0,0,0.35)' : undefined,
                position: isDragging ? 'relative' : undefined,
                zIndex: isDragging ? 20 : undefined,
              }}
            >
              {allowOfflineEdit && (
                <button
                  type="button"
                  data-testid={`drag-handle-${idx}`}
                  aria-label={`Drag to reorder ${tr.title}`}
                  onPointerDown={(e) => handleDragPointerDown(e, idx, tr.id)}
                  className="flex min-h-[44px] min-w-[44px] shrink-0 touch-none select-none items-center justify-center rounded-[10px] opacity-65 transition-opacity hover:opacity-100 active:opacity-100 cursor-grab active:cursor-grabbing"
                  style={{ color: 'var(--label-2)' }}
                >
                  <GripVertical className="h-4 w-4" />
                </button>
              )}

              <button
                type="button"
                onClick={() => {
                  if (isCurrent) {
                    setExpanded(true);
                  } else {
                    playTracks(list, idx);
                  }
                }}
                className="flex min-w-0 flex-1 items-center gap-3 text-left cursor-pointer"
              >
                <div
                  className="relative flex aspect-square h-11 w-11 shrink-0 items-center justify-center overflow-hidden rounded-[10px]"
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
                      className="aspect-square h-full w-full object-cover"
                    />
                  ) : (
                    <Music className="h-4 w-4 opacity-60" />
                  )}
                  <span
                    onClick={(e) => {
                      if (isCurrent) {
                        e.stopPropagation();
                        togglePlay();
                      }
                    }}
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
                      sourceBadgeLabel(tr.source)}
                  </p>
                </div>

                <span
                  className="hidden rounded-full px-2 py-0.5 text-[10.5px] font-semibold uppercase tracking-wide sm:inline-block"
                  style={{
                    backgroundColor: 'var(--surface-2)',
                    color: 'var(--label-3)',
                  }}
                >
                  {sourceBadgeLabel(tr.source)}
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

              {allowOfflineEdit && selected && (
                <button
                  type="button"
                  aria-label={`Remove ${tr.title} from playlist`}
                  onClick={() => void handleDeleteOfflineTrack(selected.id, tr.id)}
                  className="flex min-h-[44px] min-w-[44px] shrink-0 items-center justify-center rounded-full opacity-55 transition-opacity hover:opacity-100 cursor-pointer"
                  style={{ color: 'var(--label-2)' }}
                >
                  <Trash2 className="h-4 w-4" />
                </button>
              )}
            </div>
          );
        })}
      </div>
    );
  };

  // Standard ZIP file picker (iPhone Safari & Home Screen PWA compatible)
  const hiddenZipInput = (
    <input
      ref={zipInputRef}
      type="file"
      data-testid="offline-music-zip-input"
      accept=".zip,application/zip,application/x-zip-compressed"
      className="hidden"
      onChange={(e) => void handleZipSelected(e)}
    />
  );

  // Detail view for an opened Playlist / Album / Artist.
  if (selected) {
    const totalSec = collectionTracks.reduce((acc, t) => acc + (t.durationSec ?? 0), 0);
    const isOfflinePlaylist = selected.source === 'offline' && selected.kind === 'playlist';
    const headerArtwork =
      selected.artworkUrl || collectionTracks.find((t) => t.artworkUrl)?.artworkUrl;

    return (
      <div
        data-testid="music-collection-view"
        className="w-full space-y-6 px-4 py-6 sm:px-6 lg:px-8"
      >
        {hiddenZipInput}

        <div className="flex flex-wrap items-center justify-between gap-2">
          <button
            type="button"
            onClick={() => setSelected(null)}
            className="tv-btn-glass inline-flex min-h-[44px] items-center gap-1.5 rounded-full px-4 text-[13px] font-semibold cursor-pointer sm:min-h-[36px]"
          >
            <ArrowLeft className="h-4 w-4" />
            <span>Back to Music</span>
          </button>

          {isOfflinePlaylist && (
            <div className="flex flex-wrap items-center gap-2">
              <span
                className="inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-[11.5px] font-medium"
                style={{
                  backgroundColor: 'var(--surface-2)',
                  color: 'var(--label-2)',
                  boxShadow: 'inset 0 0 0 1px var(--hairline)',
                }}
              >
                <GripVertical className="h-3.5 w-3.5" />
                <span>Drag handle to reorder</span>
              </span>
              <button
                type="button"
                data-testid="delete-offline-playlist-btn"
                aria-label={`Delete playlist ${selected.name}`}
                onClick={() => void handleDeleteOfflinePlaylist(selected.id, selected.name)}
                className="tv-btn-glass inline-flex min-h-[44px] items-center gap-1.5 rounded-full px-3.5 text-[12.5px] font-semibold cursor-pointer sm:min-h-[36px]"
              >
                <Trash2 className="h-3.5 w-3.5" />
                <span>Delete</span>
              </button>
            </div>
          )}
        </div>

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
            {headerArtwork ? (
              <img
                src={headerArtwork}
                alt={selected.name}
                className="aspect-square h-full w-full object-cover"
              />
            ) : selected.source === 'offline' ? (
              <Music className="h-10 w-10 opacity-55" />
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
                {sourceBadgeLabel(selected.source)} · {selected.kind}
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
                  `${collectionTracks.length} track${collectionTracks.length === 1 ? '' : 's'}`,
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
                className="tv-btn-primary inline-flex min-h-[44px] items-center gap-2 rounded-full px-6 text-[13.5px] font-semibold cursor-pointer disabled:opacity-45 sm:min-h-[40px]"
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
                className="tv-btn-glass inline-flex min-h-[44px] items-center gap-2 rounded-full px-5 text-[13.5px] font-semibold cursor-pointer disabled:opacity-45 sm:min-h-[40px]"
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
          renderTrackRows(collectionTracks, isOfflinePlaylist)
        )}
      </div>
    );
  }

  const showOfflineBanner =
    showOfflineCardDesktop ||
    Boolean(importProgress) ||
    Boolean(importToast) ||
    Boolean(importError) ||
    offlineOnly;

  return (
    <div
      data-testid="music-view"
      className="w-full space-y-5 px-4 py-6 sm:px-6 lg:px-8"
    >
      {hiddenZipInput}

      {/* Frosted Offline Music.zip Import Card (always visible on mobile; toggleable on desktop) */}
      <div
        data-testid="offline-music-card"
        className={`tv-glass-panel flex-col gap-3 rounded-[20px] p-4 sm:flex-row sm:items-center sm:justify-between ${
          showOfflineBanner ? 'flex' : 'flex sm:hidden'
        }`}
      >
        <div className="flex min-w-0 items-start gap-3">
          <div
            className="flex h-11 w-11 shrink-0 items-center justify-center rounded-[12px]"
            style={{
              backgroundColor: 'var(--surface-2)',
              border: '1px solid var(--hairline)',
              color: 'var(--label)',
            }}
          >
            <FolderArchive className="h-5 w-5" />
          </div>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <p className="text-[14px] font-bold" style={{ color: 'var(--label)' }}>
                Offline MP3s (Music.zip)
              </p>
              {offlineSummary.totalTracks > 0 && (
                <span
                  data-testid="offline-storage-badge"
                  className="inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-semibold"
                  style={{
                    backgroundColor: 'var(--surface-2)',
                    color: 'var(--label-2)',
                    boxShadow: 'inset 0 0 0 1px var(--hairline)',
                  }}
                >
                  <HardDrive className="h-3 w-3" />
                  <span>
                    {offlineSummary.playlists.length} playlist
                    {offlineSummary.playlists.length === 1 ? '' : 's'} ·{' '}
                    {offlineSummary.totalTracks} MP3s · {offlineSummary.storageUsedMB} MB
                  </span>
                </span>
              )}
            </div>
            <p
              data-testid={importProgress ? 'offline-import-progress' : undefined}
              className="mt-0.5 truncate text-[12.5px]"
              style={{ color: 'var(--label-2)' }}
            >
              {importProgress
                ? importProgress.detail ||
                  `Importing ${importProgress.done} / ${importProgress.total}…`
                : 'In iPhone Files, long-press your Music folder → tap Compress → select Music.zip here.'}
            </p>
            {importProgress && importProgress.total > 0 && (
              <div className="mt-2 h-1.5 w-full max-w-md overflow-hidden rounded-full bg-white/15">
                <div
                  className="h-full rounded-full bg-white/85 transition-[width] duration-150"
                  style={{
                    width: `${Math.min(
                      100,
                      Math.round((importProgress.done / importProgress.total) * 100)
                    )}%`,
                  }}
                />
              </div>
            )}
            {importToast && (
              <p
                data-testid="offline-import-toast"
                className="mt-1 text-[12.5px] font-semibold"
                style={{ color: 'var(--label)' }}
              >
                {importToast}
              </p>
            )}
            {importError && (
              <div
                data-testid="offline-import-error"
                role="alert"
                className="mt-2 rounded-[12px] px-3 py-2 text-[12.5px] font-medium"
                style={{
                  backgroundColor: 'var(--surface-2)',
                  color: 'var(--label)',
                  boxShadow: 'inset 0 0 0 1px var(--hairline-strong)',
                }}
              >
                {importError}
              </div>
            )}
          </div>
        </div>

        <div className="flex shrink-0 flex-wrap items-center gap-2">
          <button
            type="button"
            data-testid="import-music-zip-btn"
            disabled={Boolean(importProgress)}
            onClick={() => zipInputRef.current?.click()}
            className="tv-btn-primary inline-flex min-h-[44px] items-center gap-2 rounded-full px-4 text-[13px] font-semibold cursor-pointer disabled:opacity-50 sm:min-h-[40px]"
          >
            <FolderArchive className="h-4 w-4" />
            <span>{importProgress ? 'Importing…' : 'Import Music.zip'}</span>
          </button>

          {offlineSummary.totalTracks > 0 && (
            <button
              type="button"
              data-testid="clear-offline-music-btn"
              aria-label="Clear all offline MP3s"
              disabled={Boolean(importProgress)}
              onClick={() => void handleClearOffline()}
              className="tv-btn-glass inline-flex min-h-[44px] items-center gap-1.5 rounded-full px-3.5 text-[12.5px] font-semibold cursor-pointer disabled:opacity-50 sm:min-h-[40px]"
            >
              <Trash2 className="h-3.5 w-3.5" />
              <span>Clear</span>
            </button>
          )}
        </div>
      </div>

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
                className="flex min-h-[44px] w-full items-center justify-center gap-1 rounded-full px-1.5 text-xs font-semibold whitespace-nowrap transition-colors cursor-pointer sm:h-9 sm:min-h-0 sm:w-auto sm:gap-1.5 sm:px-4 sm:text-sm"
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
          {!offlineOnly && (
            <div
              data-testid="music-source-pills"
              className="inline-flex flex-wrap items-center gap-1 self-start rounded-full p-1"
              style={{
                backgroundColor: 'var(--surface-2)',
                boxShadow: 'inset 0 0 0 1px var(--hairline)',
              }}
            >
              {(
                [
                  { id: 'all' as SourceFilter, label: 'All', show: true },
                  { id: 'offline' as SourceFilter, label: 'Offline', show: true },
                  {
                    id: 'jellyfin' as SourceFilter,
                    label: 'Jellyfin',
                    show: preferences.musicJellyfinEnabled ?? true,
                  },
                  {
                    id: 'local' as SourceFilter,
                    label: 'Local',
                    show: Boolean(preferences.musicLocalEnabled),
                  },
                ]
              )
                .filter((s) => s.show)
                .map((src) => {
                  const active = sourceFilter === src.id;
                  return (
                    <button
                      key={src.id}
                      type="button"
                      data-testid={`music-source-${src.id}`}
                      onClick={() => setSourceFilter(src.id)}
                      className="min-h-[36px] rounded-full px-3 text-[12px] font-semibold cursor-pointer transition-colors"
                      style={{
                        backgroundColor: active ? 'var(--cta-primary-bg)' : 'transparent',
                        color: active ? 'var(--cta-primary-fg)' : 'var(--label-2)',
                      }}
                    >
                      {src.label}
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

          {!offlineOnly && (
            <button
              type="button"
              onClick={() => setShowOfflineCardDesktop((v) => !v)}
              aria-pressed={showOfflineCardDesktop}
              title="Offline Music.zip import"
              className="tv-btn-glass hidden h-10 shrink-0 items-center gap-1.5 rounded-full px-3.5 text-[12.5px] font-semibold cursor-pointer sm:inline-flex"
            >
              <FolderArchive className="h-3.5 w-3.5" />
              <span>Offline ZIP</span>
            </button>
          )}
        </div>
      </div>

      {warnings.length > 0 && !offlineOnly && (
        <div
          className="tv-glass-panel flex flex-wrap items-center justify-between gap-2 rounded-[14px] px-4 py-3 text-[13px]"
          style={{ color: 'var(--label-2)' }}
        >
          <span>{warnings.join(' · ')}</span>
          <button
            type="button"
            onClick={onOpenSettings}
            className="tv-btn-glass h-9 rounded-full px-3 text-[12px] font-semibold cursor-pointer"
          >
            Playback Settings
          </button>
        </div>
      )}

      {jellyfinOffline && !offlineOnly && sourceFilter !== 'offline' && (
        <div
          data-testid="music-pc-offline-banner"
          className="flex items-center justify-between gap-3 rounded-[14px] px-4 py-2.5 text-[13px] font-medium"
          style={{
            backgroundColor: 'rgba(180, 83, 9, 0.16)',
            color: '#f59e0b',
            border: '1px solid rgba(245, 158, 11, 0.35)',
          }}
        >
          <span>PC offline — playing local music. Jellyfin library and covers will recover automatically when the PC is back online.</span>
        </div>
      )}

      {loading && mergedPlaylists.length === 0 && mergedTracks.length === 0 ? (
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
        mergedPlaylists.length === 0 ? (
          <div className="tv-glass-panel space-y-3 rounded-[20px] p-10 text-center">
            <ListMusic className="mx-auto h-9 w-9 opacity-45" />
            <p className="text-[15px] font-semibold" style={{ color: 'var(--label)' }}>
              No music playlists available yet
            </p>
            <p className="mx-auto max-w-md text-[13px]" style={{ color: 'var(--label-2)' }}>
              Import a <code className="font-mono">Music.zip</code> snapshot for offline iPhone playback, or connect Jellyfin / a Local Music Folder in Settings.
            </p>
            <div className="flex flex-wrap items-center justify-center gap-2.5 pt-1">
              <button
                type="button"
                onClick={() => zipInputRef.current?.click()}
                className="tv-btn-primary inline-flex min-h-[44px] items-center gap-1.5 rounded-full px-5 text-[13px] font-semibold cursor-pointer sm:min-h-[38px]"
              >
                <FolderArchive className="h-4 w-4" />
                <span>Import Music.zip</span>
              </button>
              {!offlineOnly && (
                <button
                  type="button"
                  onClick={onOpenSettings}
                  className="tv-btn-glass inline-flex min-h-[44px] items-center rounded-full px-5 text-[13px] font-semibold cursor-pointer sm:min-h-[38px]"
                >
                  Configure Music Sources
                </button>
              )}
            </div>
          </div>
        ) : (
          <div
            data-testid="music-playlists-grid"
            className="grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5"
          >
            {mergedPlaylists.map((pl) => (
              <button
                key={`${pl.source}-${pl.id}`}
                type="button"
                data-testid={`music-playlist-card-${pl.name}`}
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
                  ) : pl.source === 'offline' ? (
                    <Music className="h-9 w-9 opacity-45" />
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
                  {pl.trackCount} track{pl.trackCount === 1 ? '' : 's'} ·{' '}
                  {sourceBadgeLabel(pl.source)}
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
        renderTrackRows(mergedTracks)
      )}
    </div>
  );
}
