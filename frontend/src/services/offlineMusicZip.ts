/**
 * Streaming, zero-copy `File.slice()` `Music.zip` importer for iPhone Safari / PWA.
 *
 * Never calls `file.arrayBuffer()` on the outer ZIP and never unzips the whole
 * archive into RAM. Instead:
 *   1. Reads only the EOCD tail (<= 65 KB, with ZIP64 support).
 *   2. Reads only the Central Directory slice (a few dozen KB).
 *   3. Filters to `.mp3` files and checks duplicates up front.
 *   4. Extracts and commits ONE MP3 at a time to IndexedDB (zero-copy for STORE,
 *      lazy-loaded `fflate.inflateSync` for DEFLATE) and yields to WebKit GC
 *      between tracks so peak RAM stays under ~25 MB even for 1+ GB ZIPs.
 */

import { cleanMp3Filename, extractMp3Metadata } from '../utils/id3';
import {
  appendOfflineTrackToPlaylist,
  listAllOfflineTracks,
  listOfflinePlaylists,
  requestPersistentStorage,
  type OfflinePlaylistRecord,
  type OfflineTrackRecord,
} from './offlineMusicDb';

export interface ZipCentralEntry {
  filename: string;
  compressionMethod: number;
  compressedSize: number;
  uncompressedSize: number;
  localHeaderOffset: number;
}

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
  warning?: string;
}

const SIG_LOCAL_HEADER = 0x04034b50;
const SIG_CENTRAL_DIR = 0x02014b50;
const SIG_EOCD = 0x06054b50;
const SIG_ZIP64_EOCD = 0x06064b50;
const SIG_ZIP64_LOCATOR = 0x07064b50;

const naturalCollator = new Intl.Collator(undefined, {
  numeric: true,
  sensitivity: 'base',
});

const utf8Decoder = new TextDecoder('utf-8');

function readUint64LE(view: DataView, offset: number): number {
  const lo = view.getUint32(offset, true);
  const hi = view.getUint32(offset + 4, true);
  return hi * 0x100000000 + lo;
}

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

/**
 * Parses ONLY the EOCD tail (<= 65 KB) and Central Directory of a ZIP `File`/`Blob`
 * using `Blob.slice()`. Never calls `file.arrayBuffer()` on the whole archive.
 * Supports both standard ZIP and ZIP64.
 */
export async function parseZipCentralDirectory(file: Blob): Promise<ZipCentralEntry[]> {
  if (file.size < 22) {
    throw new Error('Selected file is too small to be a valid ZIP archive.');
  }

  const tailStart = Math.max(0, file.size - 65557);
  const tailBuf = await file.slice(tailStart, file.size).arrayBuffer();
  const tailView = new DataView(tailBuf);

  let eocdPos = -1;
  for (let i = tailBuf.byteLength - 22; i >= 0; i--) {
    if (tailView.getUint32(i, true) === SIG_EOCD) {
      const commentLen = tailView.getUint16(i + 20, true);
      if (i + 22 + commentLen === tailBuf.byteLength) {
        eocdPos = i;
        break;
      }
    }
  }
  if (eocdPos < 0) {
    throw new Error('Invalid ZIP file: End of Central Directory record not found.');
  }

  let entryCount = tailView.getUint16(eocdPos + 10, true);
  let cdSize = tailView.getUint32(eocdPos + 12, true);
  let cdOffset = tailView.getUint32(eocdPos + 16, true);

  // ZIP64 fallback when any EOCD field overflows
  if (cdSize === 0xffffffff || cdOffset === 0xffffffff || entryCount === 0xffff) {
    const locatorPos = eocdPos - 20;
    let locatorBuf: ArrayBuffer;
    let locatorOffset = 0;
    if (locatorPos >= 0) {
      locatorBuf = tailBuf;
      locatorOffset = locatorPos;
    } else {
      const absLocStart = tailStart + eocdPos - 20;
      if (absLocStart < 0) {
        throw new Error('Invalid ZIP64 archive: missing ZIP64 EOCD locator.');
      }
      locatorBuf = await file.slice(absLocStart, absLocStart + 20).arrayBuffer();
    }
    const locView = new DataView(locatorBuf, locatorOffset, 20);
    if (locView.getUint32(0, true) !== SIG_ZIP64_LOCATOR) {
      throw new Error('Invalid ZIP64 archive: bad ZIP64 locator signature.');
    }
    const zip64EocdOffset = readUint64LE(locView, 8);
    const z64Buf = await file.slice(zip64EocdOffset, zip64EocdOffset + 56).arrayBuffer();
    const z64View = new DataView(z64Buf);
    if (z64View.byteLength < 56 || z64View.getUint32(0, true) !== SIG_ZIP64_EOCD) {
      throw new Error('Invalid ZIP64 archive: bad ZIP64 EOCD record.');
    }
    entryCount = readUint64LE(z64View, 32);
    cdSize = readUint64LE(z64View, 40);
    cdOffset = readUint64LE(z64View, 48);
  }

  if (cdOffset + cdSize > file.size) {
    throw new Error('Corrupt ZIP archive: Central Directory extends past end of file.');
  }

  const cdBuf = await file.slice(cdOffset, cdOffset + cdSize).arrayBuffer();
  const cdBytes = new Uint8Array(cdBuf);
  const cdView = new DataView(cdBuf);

  const entries: ZipCentralEntry[] = [];
  let pos = 0;

  while (pos + 46 <= cdBytes.byteLength) {
    if (cdView.getUint32(pos, true) !== SIG_CENTRAL_DIR) {
      break;
    }
    const compressionMethod = cdView.getUint16(pos + 10, true);
    let compressedSize = cdView.getUint32(pos + 20, true);
    let uncompressedSize = cdView.getUint32(pos + 24, true);
    const nameLen = cdView.getUint16(pos + 28, true);
    const extraLen = cdView.getUint16(pos + 30, true);
    const commentLen = cdView.getUint16(pos + 32, true);
    let localHeaderOffset = cdView.getUint32(pos + 42, true);

    const nameStart = pos + 46;
    const extraStart = nameStart + nameLen;
    const nextPos = extraStart + extraLen + commentLen;
    if (nextPos > cdBytes.byteLength) break;

    const filename = utf8Decoder.decode(cdBytes.subarray(nameStart, extraStart));

    // Parse ZIP64 extra field (header ID 0x0001) if any 32-bit field is saturated
    if (
      uncompressedSize === 0xffffffff ||
      compressedSize === 0xffffffff ||
      localHeaderOffset === 0xffffffff
    ) {
      let ex = extraStart;
      const exEnd = extraStart + extraLen;
      while (ex + 4 <= exEnd) {
        const headerId = cdView.getUint16(ex, true);
        const dataSize = cdView.getUint16(ex + 2, true);
        ex += 4;
        if (headerId === 0x0001 && ex + dataSize <= exEnd) {
          let cursor = ex;
          if (uncompressedSize === 0xffffffff && cursor + 8 <= ex + dataSize) {
            uncompressedSize = readUint64LE(cdView, cursor);
            cursor += 8;
          }
          if (compressedSize === 0xffffffff && cursor + 8 <= ex + dataSize) {
            compressedSize = readUint64LE(cdView, cursor);
            cursor += 8;
          }
          if (localHeaderOffset === 0xffffffff && cursor + 8 <= ex + dataSize) {
            localHeaderOffset = readUint64LE(cdView, cursor);
          }
          break;
        }
        ex += dataSize;
      }
    }

    entries.push({
      filename,
      compressionMethod,
      compressedSize,
      uncompressedSize,
      localHeaderOffset,
    });

    pos = nextPos;
  }

  return entries;
}

/**
 * Extracts a single MP3 entry from a ZIP `File`/`Blob` using `Blob.slice()`:
 * - Method 0 (STORE): wraps the slice directly in a `Blob` (zero copy, zero decompression).
 * - Method 8 (DEFLATE): lazily loads `fflate` and inflates ONLY this single entry.
 */
export async function extractSingleZipEntryBlob(
  file: Blob,
  entry: ZipCentralEntry,
  inflateFn?: (data: Uint8Array) => Uint8Array
): Promise<Blob> {
  const lhBuf = await file
    .slice(entry.localHeaderOffset, entry.localHeaderOffset + 30)
    .arrayBuffer();
  if (lhBuf.byteLength < 30) {
    throw new Error(`Truncated local ZIP header for ${entry.filename}`);
  }
  const lhView = new DataView(lhBuf);
  if (lhView.getUint32(0, true) !== SIG_LOCAL_HEADER) {
    throw new Error(`Invalid local ZIP header signature for ${entry.filename}`);
  }

  const localNameLen = lhView.getUint16(26, true);
  const localExtraLen = lhView.getUint16(28, true);
  const dataStart = entry.localHeaderOffset + 30 + localNameLen + localExtraLen;
  const compressedBlob = file.slice(dataStart, dataStart + entry.compressedSize);

  if (entry.compressionMethod === 0) {
    // STORE: zero-copy Blob slice wrap
    return new Blob([compressedBlob], { type: 'audio/mpeg' });
  }

  if (entry.compressionMethod === 8) {
    // DEFLATE: decompress ONLY this single entry and immediately drop typed arrays
    const inflate = inflateFn ?? (await import('fflate')).inflateSync;
    const compBytes = new Uint8Array(await compressedBlob.arrayBuffer());
    const out = inflate(compBytes);
    const copy = new Uint8Array(new ArrayBuffer(out.byteLength));
    copy.set(out);
    return new Blob([copy], { type: 'audio/mpeg' });
  }

  throw new Error(
    `Unsupported ZIP compression method (${entry.compressionMethod}) for ${entry.filename}. Re-compress using standard ZIP.`
  );
}

function makeStableId(prefix: string): string {
  const rand =
    typeof crypto !== 'undefined' && crypto.randomUUID
      ? crypto.randomUUID().slice(0, 8)
      : Math.random().toString(36).slice(2, 10);
  return `${prefix}_${Date.now().toString(36)}_${rand}`;
}

function isQuotaExceeded(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as { name?: string; message?: string };
  return (
    e.name === 'QuotaExceededError' ||
    e.name === 'NS_ERROR_DOM_QUOTA_REACHED' ||
    /quota/i.test(e.message ?? '')
  );
}

/**
 * Streams a `Music.zip` file into IndexedDB one MP3 at a time via `File.slice()`.
 * Peak memory stays bounded (< 25 MB) even for 1+ GB ZIP archives on iPhone Safari.
 */
export async function importMusicZipFile(
  zipFile: Blob,
  onProgress?: (p: ZipImportProgress) => void
): Promise<ZipImportResult> {
  void requestPersistentStorage();

  onProgress?.({
    phase: 'reading',
    done: 0,
    total: 1,
    detail: 'Reading ZIP directory…',
  });

  const centralEntries = await parseZipCentralDirectory(zipFile);
  const entryByPath = new Map<string, ZipCentralEntry>();
  for (const ce of centralEntries) {
    entryByPath.set(ce.filename, ce);
  }

  const plan = planZipFolderPlaylists(centralEntries.map((e) => e.filename));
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

  // Check existing IndexedDB tracks up front so duplicates are skipped with zero disk reads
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

  // Build flat sequential work queue of ONLY new MP3s
  interface ImportJob {
    playlistMeta: { id: string; name: string; order: number };
    item: PlannedZipEntry;
    centralEntry: ZipCentralEntry;
  }

  const jobs: ImportJob[] = [];
  let totalSkippedDuplicates = 0;

  for (const playlistName of sortedPlaylistNames) {
    const plannedEntries = plan.playlists.get(playlistName) ?? [];
    if (plannedEntries.length === 0) continue;

    const lowerName = playlistName.trim().toLowerCase();
    const existingPl = playlistByLowerName.get(lowerName);
    let playlistMeta: { id: string; name: string; order: number };
    if (existingPl) {
      playlistMeta = {
        id: existingPl.id,
        name: existingPl.name,
        order: existingPl.order,
      };
    } else {
      maxOrder += 1;
      playlistMeta = {
        id: makeStableId('offpl'),
        name: playlistName,
        order: maxOrder,
      };
    }

    let knownFiles = existingFilesByPlaylist.get(playlistMeta.id);
    if (!knownFiles) {
      knownFiles = new Set<string>();
      existingFilesByPlaylist.set(playlistMeta.id, knownFiles);
    }

    for (const item of plannedEntries) {
      const fileKey = item.fileName.trim().toLowerCase();
      if (knownFiles.has(fileKey)) {
        totalSkippedDuplicates++;
        continue;
      }
      const ce = entryByPath.get(item.rawPath);
      if (!ce || ce.compressedSize === 0) continue;
      knownFiles.add(fileKey);
      jobs.push({ playlistMeta, item, centralEntry: ce });
    }
  }

  if (jobs.length === 0) {
    const finalPlaylists = await listOfflinePlaylists();
    return {
      importedCount: 0,
      skippedDuplicates: totalSkippedDuplicates,
      skippedNonMp3: plan.skippedNonMp3,
      playlistsTouched: 0,
      totalPlaylists: finalPlaylists.length,
    };
  }

  // Lazy-load fflate ONLY if at least one MP3 uses DEFLATE (method 8)
  let inflateFn: ((data: Uint8Array) => Uint8Array) | undefined;
  const needsDeflate = jobs.some((j) => j.centralEntry.compressionMethod === 8);
  if (needsDeflate) {
    const fflate = await import('fflate');
    inflateFn = fflate.inflateSync;
  }

  let importedCount = 0;
  const touchedPlaylistIds = new Set<string>();
  let warning: string | undefined;

  for (let i = 0; i < jobs.length; i++) {
    const { playlistMeta, item, centralEntry } = jobs[i];

    onProgress?.({
      phase: 'saving',
      done: i + 1,
      total: jobs.length,
      detail: `Importing ${i + 1} / ${jobs.length} · ${playlistMeta.name} — ${item.fileName}`,
    });

    try {
      const audioBlob = await extractSingleZipEntryBlob(zipFile, centralEntry, inflateFn);
      const tags = await extractMp3Metadata(audioBlob);

      const record: OfflineTrackRecord = {
        id: makeStableId('offtr'),
        playlistId: playlistMeta.id,
        fileName: item.fileName,
        title: tags.title || cleanMp3Filename(item.fileName),
        artist: tags.artist || '',
        album: tags.album || playlistMeta.name,
        duration: 0,
        sizeBytes: audioBlob.size,
        audioBlob,
        coverBlob: tags.coverBlob,
        coverMime: tags.coverMime,
        addedAt: new Date().toISOString(),
      };

      await appendOfflineTrackToPlaylist(playlistMeta, record);
      importedCount++;
      touchedPlaylistIds.add(playlistMeta.id);
    } catch (err) {
      if (isQuotaExceeded(err)) {
        warning = `Device storage limit reached after saving ${importedCount} of ${jobs.length} MP3s. The ${importedCount} saved track${importedCount === 1 ? '' : 's'} remain safely stored.`;
        break;
      }
      const msg = err instanceof Error ? err.message : 'Unexpected ZIP extraction error';
      warning = `Stopped after saving ${importedCount} of ${jobs.length} MP3s: ${msg}`;
      break;
    }

    // Yield briefly between tracks so WebKit garbage collection reclaims buffers
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
  }

  const finalPlaylists = await listOfflinePlaylists();
  return {
    importedCount,
    skippedDuplicates: totalSkippedDuplicates,
    skippedNonMp3: plan.skippedNonMp3,
    playlistsTouched: touchedPlaylistIds.size,
    totalPlaylists: finalPlaylists.length,
    warning,
  };
}
