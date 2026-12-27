/**
 * Lazy-loaded `Music.zip` folder-to-playlist importer for iPhone Safari / PWA.
 *
 * `fflate` is loaded strictly via dynamic `import('fflate')` so the main entry
 * chunk stays lean and `fflate` is emitted in its own lazy bundle.
 */

import { cleanMp3Filename, extractMp3Metadata } from '../utils/id3';
import {
  listAllOfflineTracks,
  listOfflinePlaylists,
  putOfflineImportData,
  requestPersistentStorage,
  type OfflinePlaylistRecord,
  type OfflineTrackRecord,
} from './offlineMusicDb';

export interface PlannedZipEntry {
  rawPath: string;
  playlistName: string;
  fileName: string;
  sortKey: string;
}

export interface ZipImportPlan {
  rootFolderName: string | null;
  playlists: Map<string, PlannedZipEntry[]>;
  totalMp3: number;
  skippedNonMp3: number;
}

export interface ZipImportProgress {
  phase: 'reading' | 'unzipping' | 'scanning' | 'saving';
  done: number;
  total: number;
  detail?: string;
}

export interface ZipImportResult {
  importedCount: number;
  skippedDuplicates: number;
  skippedNonMp3: number;
  playlistsTouched: number;
  totalPlaylists: number;
}

const naturalCollator = new Intl.Collator(undefined, {
  numeric: true,
  sensitivity: 'base',
});

function normalizeSegments(rawPath: string): string[] {
  return rawPath
    .replace(/\\/g, '/')
    .split('/')
    .map((s) => s.trim())
    .filter((s) => s.length > 0 && s !== '.');
}

/**
 * Returns true if a ZIP entry is a directory, macOS resource fork, hidden dotfile,
 * or metadata artifact that should be silently ignored.
 */
export function isIgnoredZipEntry(rawPath: string): boolean {
  if (!rawPath || rawPath.endsWith('/')) return true;
  const segs = normalizeSegments(rawPath);
  if (segs.length === 0) return true;
  for (const seg of segs) {
    if (seg === '__MACOSX') return true;
    if (seg === '.DS_Store' || seg === 'Thumbs.db') return true;
    if (seg.startsWith('.') || seg.startsWith('._')) return true;
  }
  return false;
}

/** Returns true strictly for non-ignored `.mp3` files (case-insensitive). */
export function isMp3ZipEntry(rawPath: string): boolean {
  if (isIgnoredZipEntry(rawPath)) return false;
  const segs = normalizeSegments(rawPath);
  const fileName = segs[segs.length - 1] ?? '';
  return fileName.toLowerCase().endsWith('.mp3');
}

/**
 * Maps ZIP file paths to automatic folder-based playlists:
 * - Ignores `__MACOSX/*`, `.DS_Store`, `._*`, hidden dotfiles, and non-`.mp3` files.
 * - Strips a shared top-level root folder (e.g. `Music/`) when present.
 * - Every subfolder directly under the root becomes a playlist (`Music/Tamil/song.mp3` -> `Tamil`).
 * - Nested deeper folders flatten into their top-level playlist folder.
 * - `.mp3` files directly under the root (`Music/song.mp3`) go into a playlist named after the root (`Music`).
 */
export function planZipFolderPlaylists(entryPaths: string[]): ZipImportPlan {
  const mp3Entries: Array<{ rawPath: string; segs: string[] }> = [];
  let skippedNonMp3 = 0;

  for (const rawPath of entryPaths) {
    if (isIgnoredZipEntry(rawPath)) continue;
    const segs = normalizeSegments(rawPath);
    const fileName = segs[segs.length - 1] ?? '';
    if (!fileName.toLowerCase().endsWith('.mp3')) {
      skippedNonMp3++;
      continue;
    }
    mp3Entries.push({ rawPath, segs });
  }

  if (mp3Entries.length === 0) {
    return {
      rootFolderName: null,
      playlists: new Map(),
      totalMp3: 0,
      skippedNonMp3,
    };
  }

  // Detect shared top-level root folder (e.g. `Music/...`) when all MP3s sit inside one root dir.
  const firstSegs = new Set(
    mp3Entries.map((e) => (e.segs.length >= 2 ? e.segs[0] : ''))
  );
  let rootFolderName: string | null = null;
  if (firstSegs.size === 1) {
    const only = Array.from(firstSegs)[0];
    if (only !== '') {
      rootFolderName = only;
    }
  }

  const playlists = new Map<string, PlannedZipEntry[]>();
  const fallbackRootPlaylist = rootFolderName || 'Offline Music';

  for (const entry of mp3Entries) {
    const relSegs =
      rootFolderName && entry.segs[0] === rootFolderName
        ? entry.segs.slice(1)
        : entry.segs;

    const fileName = relSegs[relSegs.length - 1];
    // Immediate subfolder under root -> playlist; loose files at root -> root playlist name
    const playlistName = relSegs.length >= 2 ? relSegs[0] : fallbackRootPlaylist;
    const sortKey = relSegs.join('/');

    let bucket = playlists.get(playlistName);
    if (!bucket) {
      bucket = [];
      playlists.set(playlistName, bucket);
    }
    bucket.push({
      rawPath: entry.rawPath,
      playlistName,
      fileName,
      sortKey,
    });
  }

  for (const bucket of playlists.values()) {
    bucket.sort((a, b) => naturalCollator.compare(a.sortKey, b.sortKey));
  }

  return {
    rootFolderName,
    playlists,
    totalMp3: mp3Entries.length,
    skippedNonMp3,
  };
}

/**
 * Pure order-preserving merge helper for re-importing an updated `Music.zip`.
 * Keeps `existingTrackIds` in their exact user drag-and-drop order, skips duplicates
 * (case-insensitive `fileName` match), and appends newly discovered tracks at the bottom.
 */
export function mergePlaylistTracksPreservingOrder(
  existingTrackIds: string[],
  existingFileNames: Iterable<string>,
  incomingTracks: Array<{ id: string; fileName: string }>
): {
  nextTrackIds: string[];
  addedIds: string[];
  skippedDuplicates: number;
} {
  const knownFiles = new Set<string>();
  for (const fn of existingFileNames) {
    knownFiles.add(fn.trim().toLowerCase());
  }

  const nextTrackIds = [...existingTrackIds];
  const addedIds: string[] = [];
  let skippedDuplicates = 0;

  for (const inc of incomingTracks) {
    const key = inc.fileName.trim().toLowerCase();
    if (knownFiles.has(key)) {
      skippedDuplicates++;
      continue;
    }
    knownFiles.add(key);
    nextTrackIds.push(inc.id);
    addedIds.push(inc.id);
  }

  return { nextTrackIds, addedIds, skippedDuplicates };
}

function makeStableId(prefix: string): string {
  const rand =
    typeof crypto !== 'undefined' && crypto.randomUUID
      ? crypto.randomUUID().slice(0, 8)
      : Math.random().toString(36).slice(2, 10);
  return `${prefix}_${Date.now().toString(36)}_${rand}`;
}

/**
 * Imports a user-selected `Music.zip` file into IndexedDB on-device.
 * Dynamically loads `fflate` only on demand and skips decompressing non-MP3 entries.
 */
export async function importMusicZipFile(
  zipFile: File,
  onProgress?: (p: ZipImportProgress) => void
): Promise<ZipImportResult> {
  void requestPersistentStorage();

  onProgress?.({ phase: 'reading', done: 0, total: 1, detail: 'Reading Music.zip…' });
  const zipBytes = new Uint8Array(await zipFile.arrayBuffer());

  onProgress?.({ phase: 'unzipping', done: 0, total: 1, detail: 'Extracting MP3 files…' });
  const { unzipSync } = await import('fflate');

  const allEntryNames: string[] = [];
  const extracted = unzipSync(zipBytes, {
    filter(file) {
      allEntryNames.push(file.name);
      return isMp3ZipEntry(file.name);
    },
  });

  const plan = planZipFolderPlaylists(allEntryNames);
  if (plan.totalMp3 === 0) {
    const existing = await listOfflinePlaylists();
    return {
      importedCount: 0,
      skippedDuplicates: 0,
      skippedNonMp3: plan.skippedNonMp3,
      playlistsTouched: 0,
      totalPlaylists: existing.length,
    };
  }

  const [existingPlaylists, existingTracks] = await Promise.all([
    listOfflinePlaylists(),
    listAllOfflineTracks(),
  ]);

  const playlistByLowerName = new Map<string, OfflinePlaylistRecord>();
  let maxOrder = -1;
  for (const pl of existingPlaylists) {
    playlistByLowerName.set(pl.name.trim().toLowerCase(), pl);
    if (pl.order > maxOrder) maxOrder = pl.order;
  }

  const existingFilesByPlaylist = new Map<string, Set<string>>();
  for (const tr of existingTracks) {
    let set = existingFilesByPlaylist.get(tr.playlistId);
    if (!set) {
      set = new Set<string>();
      existingFilesByPlaylist.set(tr.playlistId, set);
    }
    set.add(tr.fileName.trim().toLowerCase());
  }

  const sortedPlaylistNames = Array.from(plan.playlists.keys()).sort((a, b) =>
    naturalCollator.compare(a, b)
  );

  const playlistsToSave: OfflinePlaylistRecord[] = [];
  const tracksToSave: OfflineTrackRecord[] = [];
  let scanned = 0;
  let totalSkippedDuplicates = 0;
  let playlistsTouched = 0;
  const now = new Date().toISOString();

  for (const playlistName of sortedPlaylistNames) {
    const plannedEntries = plan.playlists.get(playlistName) ?? [];
    if (plannedEntries.length === 0) continue;

    const existingPl = playlistByLowerName.get(playlistName.trim().toLowerCase());
    const playlistId = existingPl ? existingPl.id : makeStableId('offpl');
    const knownFiles = existingFilesByPlaylist.get(playlistId) ?? new Set<string>();

    const candidateRecords: OfflineTrackRecord[] = [];

    for (const item of plannedEntries) {
      scanned++;
      onProgress?.({
        phase: 'scanning',
        done: scanned,
        total: plan.totalMp3,
        detail: `Scanning ${item.fileName}`,
      });

      const fileKey = item.fileName.trim().toLowerCase();
      if (knownFiles.has(fileKey)) {
        totalSkippedDuplicates++;
        continue;
      }

      const rawData = extracted[item.rawPath];
      if (!rawData || rawData.byteLength === 0) continue;

      const tags = await extractMp3Metadata(rawData);
      const copy = new Uint8Array(new ArrayBuffer(rawData.byteLength));
      copy.set(rawData);
      const audioBlob = new Blob([copy], { type: 'audio/mpeg' });

      candidateRecords.push({
        id: makeStableId('offtr'),
        playlistId,
        fileName: item.fileName,
        title: tags.title || cleanMp3Filename(item.fileName),
        artist: tags.artist || '',
        album: tags.album || playlistName,
        duration: 0,
        sizeBytes: audioBlob.size,
        audioBlob,
        coverBlob: tags.coverBlob,
        coverMime: tags.coverMime,
        addedAt: now,
      });
    }

    if (candidateRecords.length === 0) continue;

    const merged = mergePlaylistTracksPreservingOrder(
      existingPl ? existingPl.trackIds : [],
      knownFiles,
      candidateRecords.map((r) => ({ id: r.id, fileName: r.fileName }))
    );

    const addedSet = new Set(merged.addedIds);
    const finalNewTracks = candidateRecords.filter((r) => addedSet.has(r.id));
    if (finalNewTracks.length === 0) continue;

    tracksToSave.push(...finalNewTracks);
    playlistsTouched++;

    if (existingPl) {
      playlistsToSave.push({
        ...existingPl,
        trackIds: merged.nextTrackIds,
        updatedAt: now,
      });
    } else {
      maxOrder += 1;
      playlistsToSave.push({
        id: playlistId,
        name: playlistName,
        order: maxOrder,
        trackIds: merged.nextTrackIds,
        createdAt: now,
        updatedAt: now,
      });
    }
  }

  if (playlistsToSave.length > 0 || tracksToSave.length > 0) {
    onProgress?.({
      phase: 'saving',
      done: plan.totalMp3,
      total: plan.totalMp3,
      detail: 'Saving to device storage…',
    });
    await putOfflineImportData(playlistsToSave, tracksToSave);
  }

  const finalPlaylists = await listOfflinePlaylists();
  return {
    importedCount: tracksToSave.length,
    skippedDuplicates: totalSkippedDuplicates,
    skippedNonMp3: plan.skippedNonMp3,
    playlistsTouched,
    totalPlaylists: finalPlaylists.length,
  };
}
