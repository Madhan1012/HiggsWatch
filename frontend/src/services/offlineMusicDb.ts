/**
 * Client-side IndexedDB store (`higgswatch_offline_music`) for iPhone offline MP3
 * playlists and tracks. Zero backend RAM or SQLite footprint.
 */

const DB_NAME = 'higgswatch_offline_music';
const DB_VERSION = 1;
const STORE_PLAYLISTS = 'playlists';
const STORE_TRACKS = 'tracks';

export interface OfflinePlaylistRecord {
  id: string;
  name: string;
  order: number;
  trackIds: string[];
  createdAt: string;
  updatedAt: string;
}

export interface OfflineTrackRecord {
  id: string;
  playlistId: string;
  fileName: string;
  title: string;
  artist: string;
  album: string;
  duration: number;
  sizeBytes: number;
  audioBlob: Blob;
  coverBlob?: Blob;
  coverMime?: string;
  addedAt: string;
}

export interface OfflinePlaylistSummary {
  id: string;
  name: string;
  order: number;
  trackCount: number;
  durationSec: number;
  sizeBytes: number;
  coverBlob?: Blob;
  updatedAt: string;
}

export interface OfflineLibrarySummary {
  playlists: OfflinePlaylistSummary[];
  totalTracks: number;
  totalBytes: number;
  storageUsedMB: number;
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB is unavailable in this browser'));
      return;
    }
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_PLAYLISTS)) {
        db.createObjectStore(STORE_PLAYLISTS, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(STORE_TRACKS)) {
        const store = db.createObjectStore(STORE_TRACKS, { keyPath: 'id' });
        store.createIndex('by_playlist', 'playlistId', { unique: false });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('Failed to open offline music DB'));
  });
}

function idbReq<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('IndexedDB request failed'));
  });
}

function txDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('IndexedDB transaction failed'));
    tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'));
  });
}

/** Requests persistent storage so iOS / Safari avoids evicting imported MP3s. */
export async function requestPersistentStorage(): Promise<boolean> {
  try {
    if (typeof navigator !== 'undefined' && navigator.storage?.persist) {
      return await navigator.storage.persist();
    }
  } catch {
    // ignore unsupported environments
  }
  return false;
}

export async function listOfflinePlaylists(): Promise<OfflinePlaylistRecord[]> {
  try {
    const db = await openDb();
    const tx = db.transaction([STORE_PLAYLISTS], 'readonly');
    const all = await idbReq<OfflinePlaylistRecord[]>(
      tx.objectStore(STORE_PLAYLISTS).getAll()
    );
    db.close();
    return all.sort((a, b) => a.order - b.order || a.name.localeCompare(b.name));
  } catch {
    return [];
  }
}

export async function listAllOfflineTracks(): Promise<OfflineTrackRecord[]> {
  try {
    const db = await openDb();
    const tx = db.transaction([STORE_TRACKS], 'readonly');
    const all = await idbReq<OfflineTrackRecord[]>(
      tx.objectStore(STORE_TRACKS).getAll()
    );
    db.close();
    return all;
  } catch {
    return [];
  }
}

export async function listOfflinePlaylistTracks(
  playlistId: string
): Promise<OfflineTrackRecord[]> {
  try {
    const db = await openDb();
    const tx = db.transaction([STORE_PLAYLISTS, STORE_TRACKS], 'readonly');
    const [playlist, tracks] = await Promise.all([
      idbReq<OfflinePlaylistRecord | undefined>(
        tx.objectStore(STORE_PLAYLISTS).get(playlistId)
      ),
      idbReq<OfflineTrackRecord[]>(
        tx.objectStore(STORE_TRACKS).index('by_playlist').getAll(playlistId)
      ),
    ]);
    db.close();

    if (!playlist) return [];
    const byId = new Map<string, OfflineTrackRecord>();
    for (const tr of tracks) {
      byId.set(tr.id, tr);
    }
    const ordered: OfflineTrackRecord[] = [];
    for (const tid of playlist.trackIds) {
      const rec = byId.get(tid);
      if (rec) ordered.push(rec);
    }
    return ordered;
  } catch {
    return [];
  }
}

export async function getOfflineTrack(
  trackId: string
): Promise<OfflineTrackRecord | undefined> {
  try {
    const db = await openDb();
    const tx = db.transaction([STORE_TRACKS], 'readonly');
    const rec = await idbReq<OfflineTrackRecord | undefined>(
      tx.objectStore(STORE_TRACKS).get(trackId)
    );
    db.close();
    return rec;
  } catch {
    return undefined;
  }
}

export async function getOfflineLibrarySummary(): Promise<OfflineLibrarySummary> {
  try {
    const db = await openDb();
    const tx = db.transaction([STORE_PLAYLISTS, STORE_TRACKS], 'readonly');
    const [rawPlaylists, rawTracks] = await Promise.all([
      idbReq<OfflinePlaylistRecord[]>(tx.objectStore(STORE_PLAYLISTS).getAll()),
      idbReq<OfflineTrackRecord[]>(tx.objectStore(STORE_TRACKS).getAll()),
    ]);
    db.close();

    const byId = new Map<string, OfflineTrackRecord>();
    for (const tr of rawTracks) {
      byId.set(tr.id, tr);
    }

    const sortedPlaylists = [...rawPlaylists].sort(
      (a, b) => a.order - b.order || a.name.localeCompare(b.name)
    );

    const summaries: OfflinePlaylistSummary[] = [];
    let totalTracks = 0;
    let totalBytes = 0;

    for (const pl of sortedPlaylists) {
      let trackCount = 0;
      let durationSec = 0;
      let sizeBytes = 0;
      let coverBlob: Blob | undefined;

      for (const tid of pl.trackIds) {
        const rec = byId.get(tid);
        if (!rec) continue;
        trackCount++;
        durationSec += rec.duration || 0;
        sizeBytes += rec.sizeBytes || 0;
        if (!coverBlob && rec.coverBlob) {
          coverBlob = rec.coverBlob;
        }
      }

      if (trackCount > 0) {
        totalTracks += trackCount;
        totalBytes += sizeBytes;
        summaries.push({
          id: pl.id,
          name: pl.name,
          order: pl.order,
          trackCount,
          durationSec,
          sizeBytes,
          coverBlob,
          updatedAt: pl.updatedAt,
        });
      }
    }

    return {
      playlists: summaries,
      totalTracks,
      totalBytes,
      storageUsedMB: Math.round((totalBytes / (1024 * 1024)) * 10) / 10,
    };
  } catch {
    return {
      playlists: [],
      totalTracks: 0,
      totalBytes: 0,
      storageUsedMB: 0,
    };
  }
}

export async function putOfflineImportData(
  playlists: OfflinePlaylistRecord[],
  tracks: OfflineTrackRecord[]
): Promise<void> {
  const db = await openDb();
  const tx = db.transaction([STORE_PLAYLISTS, STORE_TRACKS], 'readwrite');
  const plStore = tx.objectStore(STORE_PLAYLISTS);
  const trStore = tx.objectStore(STORE_TRACKS);
  for (const pl of playlists) {
    plStore.put(pl);
  }
  for (const tr of tracks) {
    trStore.put(tr);
  }
  await txDone(tx);
  db.close();
}

/**
 * Durably commits a single extracted MP3 track and appends its ID to the target
 * playlist's `trackIds` (preserving any existing custom drag-and-drop order).
 * Used by the streaming File.slice() importer so every track is saved immediately.
 */
export async function appendOfflineTrackToPlaylist(
  playlistMeta: { id: string; name: string; order: number },
  track: OfflineTrackRecord
): Promise<void> {
  const db = await openDb();
  const tx = db.transaction([STORE_PLAYLISTS, STORE_TRACKS], 'readwrite');
  const plStore = tx.objectStore(STORE_PLAYLISTS);
  const trStore = tx.objectStore(STORE_TRACKS);

  trStore.put(track);
  const req = plStore.get(playlistMeta.id);
  req.onsuccess = () => {
    const existing = req.result as OfflinePlaylistRecord | undefined;
    const now = new Date().toISOString();
    if (existing) {
      const nextTrackIds = existing.trackIds.includes(track.id)
        ? existing.trackIds
        : [...existing.trackIds, track.id];
      plStore.put({
        ...existing,
        trackIds: nextTrackIds,
        updatedAt: now,
      });
    } else {
      plStore.put({
        id: playlistMeta.id,
        name: playlistMeta.name,
        order: playlistMeta.order,
        trackIds: [track.id],
        createdAt: now,
        updatedAt: now,
      });
    }
  };
  await txDone(tx);
  db.close();
}

export async function reorderOfflinePlaylistTracks(
  playlistId: string,
  orderedTrackIds: string[]
): Promise<void> {
  const db = await openDb();
  const tx = db.transaction([STORE_PLAYLISTS], 'readwrite');
  const store = tx.objectStore(STORE_PLAYLISTS);
  const req = store.get(playlistId);
  req.onsuccess = () => {
    const existing = req.result as OfflinePlaylistRecord | undefined;
    if (existing) {
      store.put({
        ...existing,
        trackIds: orderedTrackIds,
        updatedAt: new Date().toISOString(),
      });
    }
  };
  await txDone(tx);
  db.close();
}

export async function updateOfflineTrackDuration(
  trackId: string,
  duration: number
): Promise<void> {
  if (!Number.isFinite(duration) || duration <= 0) return;
  try {
    const db = await openDb();
    const tx = db.transaction([STORE_TRACKS], 'readwrite');
    const store = tx.objectStore(STORE_TRACKS);
    const req = store.get(trackId);
    req.onsuccess = () => {
      const existing = req.result as OfflineTrackRecord | undefined;
      if (existing && Math.abs((existing.duration || 0) - duration) >= 1) {
        store.put({ ...existing, duration: Math.round(duration) });
      }
    };
    await txDone(tx);
    db.close();
  } catch {
    // non-fatal
  }
}

export async function deleteOfflineTrack(
  playlistId: string,
  trackId: string
): Promise<void> {
  const db = await openDb();
  const tx = db.transaction([STORE_PLAYLISTS, STORE_TRACKS], 'readwrite');
  const plStore = tx.objectStore(STORE_PLAYLISTS);
  const trStore = tx.objectStore(STORE_TRACKS);

  trStore.delete(trackId);
  const req = plStore.get(playlistId);
  req.onsuccess = () => {
    const pl = req.result as OfflinePlaylistRecord | undefined;
    if (pl) {
      const nextIds = pl.trackIds.filter((id) => id !== trackId);
      if (nextIds.length === 0) {
        plStore.delete(playlistId);
      } else {
        plStore.put({
          ...pl,
          trackIds: nextIds,
          updatedAt: new Date().toISOString(),
        });
      }
    }
  };
  await txDone(tx);
  db.close();
}

export async function deleteOfflinePlaylist(playlistId: string): Promise<void> {
  const db = await openDb();
  const tx = db.transaction([STORE_PLAYLISTS, STORE_TRACKS], 'readwrite');
  const plStore = tx.objectStore(STORE_PLAYLISTS);
  const trStore = tx.objectStore(STORE_TRACKS);

  const req = trStore.index('by_playlist').getAll(playlistId);
  req.onsuccess = () => {
    const tracks = (req.result as OfflineTrackRecord[] | undefined) ?? [];
    for (const tr of tracks) {
      trStore.delete(tr.id);
    }
    plStore.delete(playlistId);
  };
  await txDone(tx);
  db.close();
}

export async function clearOfflineMusicDb(): Promise<void> {
  try {
    const db = await openDb();
    const tx = db.transaction([STORE_PLAYLISTS, STORE_TRACKS], 'readwrite');
    tx.objectStore(STORE_PLAYLISTS).clear();
    tx.objectStore(STORE_TRACKS).clear();
    await txDone(tx);
    db.close();
  } catch {
    // ignore
  }
}
