import type { PartChapter } from '../types/media';

const DB_NAME = 'higgswatch-offline-manga';
const DB_VERSION = 1;

const STORE_SERIES = 'series';
const STORE_CHAPTERS = 'chapters';
const STORE_PAGES = 'pages';
const STORE_OUTBOX = 'progressOutbox';

export interface OfflineMangaSeriesRecord {
  partId: string;
  mediaId: string;
  title: string;
  partLabel: string;
  subcategory: string;
  coverBlob?: Blob;
  totalEps?: number | null;
  currentEp: number;
  updatedAt: string;
}

export interface OfflineMangaChapterRecord {
  key: string; // `${partId}:${chapterId}`
  partId: string;
  chapterId: number;
  chapterNum: number;
  title: string;
  pageCount: number;
  sizeBytes: number;
  complete: boolean;
  savedAt: string;
}

export interface OfflineMangaPageRecord {
  key: string; // `${chapterId}:${pageIndex}`
  partId: string;
  chapterId: number;
  pageIndex: number;
  blob: Blob;
  mimeType: string;
}

export interface OfflineProgressOutboxRecord {
  partId: string;
  chapterNum: number;
  updatedAt: string;
}

export interface DevicePartCacheStatus {
  partId: string;
  cachedChapterIds: number[];
  cachedChapters: OfflineMangaChapterRecord[];
  cachedCount: number;
  totalBytes: number;
}

export interface OfflineMangaSeriesSummary extends OfflineMangaSeriesRecord {
  cachedCount: number;
  totalBytes: number;
  minChapter?: number;
  maxChapter?: number;
}

export interface DeviceDownloadProgress {
  active: boolean;
  completedChapters: number;
  skippedChapters: number;
  totalChapters: number;
  currentChapterNum?: number;
  currentChapterId?: number;
  currentPage: number;
  currentChapterPages: number;
  error?: string;
  cancelled?: boolean;
}

export interface DeviceStorageEstimate {
  usageBytes: number;
  quotaBytes: number;
}

// ---------------------------------------------------------------------------
// Pure helpers (unit-tested in frontend/scripts/check-playback.ts)
// ---------------------------------------------------------------------------

/**
 * Filters chapters by scope ('all' or 'range'). Range mode is inclusive on
 * chapterNum (automatically including decimals like 24.5) and skips unnumbered
 * extras (chapterNum < 0) unless from < 0.
 */
export function filterChaptersByRange<T extends { chapterId: number; chapterNum: number }>(
  chapters: T[],
  scope: 'all' | 'range',
  from?: number,
  to?: number
): T[] {
  const ordered = [...chapters].sort((a, b) => {
    if (a.chapterNum !== b.chapterNum) return a.chapterNum - b.chapterNum;
    return a.chapterId - b.chapterId;
  });
  if (scope === 'all') return ordered;
  if (from === undefined && to === undefined) return [];
  if (from !== undefined && to !== undefined && from > to) return [];

  const eps = 1e-9;
  return ordered.filter((ch) => {
    if (ch.chapterNum < 0 && (from === undefined || from >= 0)) return false;
    if (from !== undefined && ch.chapterNum < from - eps) return false;
    if (to !== undefined && ch.chapterNum > to + eps) return false;
    return true;
  });
}

/** Non-lowering progress update: never lowers currentEp. */
export function computeNonLoweringProgress(currentEp: number, chapterNum: number): number {
  const safeCur = Number.isFinite(currentEp) && currentEp > 0 ? currentEp : 0;
  const safeChap = Number.isFinite(chapterNum) && chapterNum > 0 ? chapterNum : 0;
  return Math.max(safeCur, safeChap);
}

/** Deduplicates a progress outbox record for a part, preserving max(current, incoming). */
export function mergeProgressOutboxRecord(
  existing: OfflineProgressOutboxRecord | null | undefined,
  incoming: OfflineProgressOutboxRecord
): OfflineProgressOutboxRecord {
  if (!existing) {
    return {
      partId: incoming.partId,
      chapterNum: computeNonLoweringProgress(0, incoming.chapterNum),
      updatedAt: incoming.updatedAt,
    };
  }
  return {
    partId: incoming.partId,
    chapterNum: computeNonLoweringProgress(existing.chapterNum, incoming.chapterNum),
    updatedAt: incoming.updatedAt >= existing.updatedAt ? incoming.updatedAt : existing.updatedAt,
  };
}

export function isMobileDevice(): boolean {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent || '';
  if (/iPhone|iPad|iPod|Android|Mobile/i.test(ua)) return true;
  if (typeof window !== 'undefined' && window.matchMedia?.('(pointer: coarse)').matches) {
    return true;
  }
  return false;
}

// ---------------------------------------------------------------------------
// IndexedDB connection
// ---------------------------------------------------------------------------

function chapterKey(partId: string, chapterId: number): string {
  return `${partId}:${chapterId}`;
}

function pageKey(chapterId: number, pageIndex: number): string {
  return `${chapterId}:${pageIndex}`;
}

function isQuotaError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const name = (err as { name?: string }).name || '';
  const msg = (err as { message?: string }).message || '';
  return (
    name === 'QuotaExceededError' ||
    name === 'NS_ERROR_DOM_QUOTA_REACHED' ||
    /quota/i.test(msg)
  );
}

let dbPromise: Promise<IDBDatabase> | null = null;

function openDB(): Promise<IDBDatabase> {
  if (typeof indexedDB === 'undefined') {
    return Promise.reject(new Error('IndexedDB is unavailable in this browser.'));
  }
  if (dbPromise) return dbPromise;
  dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_SERIES)) {
        db.createObjectStore(STORE_SERIES, { keyPath: 'partId' });
      }
      if (!db.objectStoreNames.contains(STORE_CHAPTERS)) {
        const ch = db.createObjectStore(STORE_CHAPTERS, { keyPath: 'key' });
        ch.createIndex('by_part', 'partId', { unique: false });
        ch.createIndex('by_chapter', 'chapterId', { unique: false });
      }
      if (!db.objectStoreNames.contains(STORE_PAGES)) {
        const pg = db.createObjectStore(STORE_PAGES, { keyPath: 'key' });
        pg.createIndex('by_chapter', 'chapterId', { unique: false });
        pg.createIndex('by_part', 'partId', { unique: false });
      }
      if (!db.objectStoreNames.contains(STORE_OUTBOX)) {
        db.createObjectStore(STORE_OUTBOX, { keyPath: 'partId' });
      }
    };
    req.onerror = () => {
      dbPromise = null;
      reject(req.error || new Error('Failed to open offline manga database.'));
    };
    req.onsuccess = () => {
      const db = req.result;
      db.onversionchange = () => {
        db.close();
        dbPromise = null;
      };
      resolve(db);
    };
  });
  return dbPromise;
}

function idbReq<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('IndexedDB request failed'));
  });
}

function txDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error('IndexedDB transaction failed'));
    tx.onabort = () => reject(tx.error || new Error('IndexedDB transaction aborted'));
  });
}

// ---------------------------------------------------------------------------
// Storage queries & cleanup
// ---------------------------------------------------------------------------

export async function getDeviceStorageEstimate(): Promise<DeviceStorageEstimate | null> {
  try {
    if (typeof navigator === 'undefined' || !navigator.storage?.estimate) return null;
    const est = await navigator.storage.estimate();
    return {
      usageBytes: est.usage ?? 0,
      quotaBytes: est.quota ?? 0,
    };
  } catch {
    return null;
  }
}

export async function getPartDeviceCacheStatus(partId: string): Promise<DevicePartCacheStatus> {
  try {
    const db = await openDB();
    const tx = db.transaction([STORE_CHAPTERS], 'readonly');
    const idx = tx.objectStore(STORE_CHAPTERS).index('by_part');
    const all = (await idbReq(idx.getAll(partId))) as OfflineMangaChapterRecord[];
    const complete = all
      .filter((c) => c.complete)
      .sort((a, b) => a.chapterNum - b.chapterNum || a.chapterId - b.chapterId);
    const totalBytes = complete.reduce((acc, c) => acc + (c.sizeBytes || 0), 0);
    return {
      partId,
      cachedChapterIds: complete.map((c) => c.chapterId),
      cachedChapters: complete,
      cachedCount: complete.length,
      totalBytes,
    };
  } catch {
    return {
      partId,
      cachedChapterIds: [],
      cachedChapters: [],
      cachedCount: 0,
      totalBytes: 0,
    };
  }
}

export async function getCompleteOfflineChapter(
  chapterId: number
): Promise<OfflineMangaChapterRecord | null> {
  try {
    const db = await openDB();
    const tx = db.transaction([STORE_CHAPTERS], 'readonly');
    const idx = tx.objectStore(STORE_CHAPTERS).index('by_chapter');
    const recs = (await idbReq(idx.getAll(chapterId))) as OfflineMangaChapterRecord[];
    return recs.find((r) => r.complete && r.pageCount > 0) ?? null;
  } catch {
    return null;
  }
}

export async function getOfflinePageBlob(
  chapterId: number,
  pageIndex: number
): Promise<Blob | null> {
  try {
    const db = await openDB();
    const tx = db.transaction([STORE_PAGES], 'readonly');
    const rec = (await idbReq(
      tx.objectStore(STORE_PAGES).get(pageKey(chapterId, pageIndex))
    )) as OfflineMangaPageRecord | undefined;
    return rec?.blob ?? null;
  } catch {
    return null;
  }
}

export async function listOfflineMangaSeries(): Promise<OfflineMangaSeriesSummary[]> {
  try {
    const db = await openDB();
    const tx = db.transaction([STORE_SERIES, STORE_CHAPTERS], 'readonly');
    const seriesList = (await idbReq(
      tx.objectStore(STORE_SERIES).getAll()
    )) as OfflineMangaSeriesRecord[];
    const chaptersList = (await idbReq(
      tx.objectStore(STORE_CHAPTERS).getAll()
    )) as OfflineMangaChapterRecord[];

    const byPart = new Map<string, OfflineMangaChapterRecord[]>();
    for (const ch of chaptersList) {
      if (!ch.complete) continue;
      const arr = byPart.get(ch.partId) ?? [];
      arr.push(ch);
      byPart.set(ch.partId, arr);
    }

    const out: OfflineMangaSeriesSummary[] = [];
    for (const s of seriesList) {
      const chs = byPart.get(s.partId) ?? [];
      if (chs.length === 0) continue;
      const nums = chs.map((c) => c.chapterNum).filter((n) => n >= 0).sort((a, b) => a - b);
      const totalBytes = chs.reduce((acc, c) => acc + (c.sizeBytes || 0), 0);
      out.push({
        ...s,
        cachedCount: chs.length,
        totalBytes,
        minChapter: nums.length > 0 ? nums[0] : undefined,
        maxChapter: nums.length > 0 ? nums[nums.length - 1] : undefined,
      });
    }
    return out.sort((a, b) => a.title.localeCompare(b.title));
  } catch {
    return [];
  }
}

export async function listOfflinePartChapters(partId: string): Promise<PartChapter[]> {
  const st = await getPartDeviceCacheStatus(partId);
  return st.cachedChapters.map((c) => ({
    chapterId: c.chapterId,
    chapterNum: c.chapterNum,
    title: c.title,
    pageCount: c.pageCount,
    chapterUrl: '',
  }));
}

async function deleteChapterAndPages(partId: string, chapterId: number): Promise<void> {
  const db = await openDB();
  const tx = db.transaction([STORE_CHAPTERS, STORE_PAGES], 'readwrite');
  tx.objectStore(STORE_CHAPTERS).delete(chapterKey(partId, chapterId));
  const pageIdx = tx.objectStore(STORE_PAGES).index('by_chapter');
  const cursorReq = pageIdx.openKeyCursor(chapterId);
  await new Promise<void>((resolve, reject) => {
    cursorReq.onsuccess = () => {
      const cursor = cursorReq.result;
      if (cursor) {
        tx.objectStore(STORE_PAGES).delete(cursor.primaryKey);
        cursor.continue();
      } else {
        resolve();
      }
    };
    cursorReq.onerror = () => reject(cursorReq.error);
  });
  await txDone(tx);
}

export async function deleteDeviceCachedChapters(
  partId: string,
  range?: { from?: number; to?: number }
): Promise<number> {
  const db = await openDB();
  const txRead = db.transaction([STORE_CHAPTERS], 'readonly');
  const all = (await idbReq(
    txRead.objectStore(STORE_CHAPTERS).index('by_part').getAll(partId)
  )) as OfflineMangaChapterRecord[];

  const eps = 1e-9;
  const toDelete = all.filter((c) => {
    if (!range || (range.from === undefined && range.to === undefined)) return true;
    if (range.from !== undefined && c.chapterNum < range.from - eps) return false;
    if (range.to !== undefined && c.chapterNum > range.to + eps) return false;
    return true;
  });

  for (const ch of toDelete) {
    await deleteChapterAndPages(partId, ch.chapterId);
  }

  // If no complete chapters remain, remove the series metadata record.
  const remaining = all.length - toDelete.length;
  if (remaining <= 0) {
    const txDel = db.transaction([STORE_SERIES], 'readwrite');
    txDel.objectStore(STORE_SERIES).delete(partId);
    await txDone(txDel);
  }
  return toDelete.length;
}

// ---------------------------------------------------------------------------
// Resumable per-chapter downloader (iOS-safe)
// ---------------------------------------------------------------------------

export interface DownloadToDeviceParams {
  partId: string;
  mediaId: string;
  title: string;
  partLabel: string;
  subcategory: string;
  coverUrl?: string;
  totalEps?: number | null;
  currentEp: number;
  chapters: PartChapter[];
  scope: 'all' | 'range';
  from?: number;
  to?: number;
  signal?: AbortSignal;
  onProgress?: (progress: DeviceDownloadProgress) => void;
}

export async function downloadChaptersToDevice(
  params: DownloadToDeviceParams
): Promise<DeviceDownloadProgress> {
  const selected = filterChaptersByRange(
    params.chapters,
    params.scope,
    params.from,
    params.to
  );
  if (selected.length === 0) {
    throw new Error('No chapters match the selected range.');
  }

  // Best-effort persistent storage request.
  try {
    await navigator.storage?.persist?.();
  } catch {
    // ignore
  }

  // Best-effort screen wake lock so iOS/mobile doesn't suspend mid-download.
  let wakeLock: { release?: () => Promise<void> } | null = null;
  try {
    const nav = navigator as Navigator & {
      wakeLock?: { request: (type: 'screen') => Promise<{ release?: () => Promise<void> }> };
    };
    if (nav.wakeLock?.request) {
      wakeLock = await nav.wakeLock.request('screen');
    }
  } catch {
    wakeLock = null;
  }

  const concurrency = isMobileDevice() ? 2 : 4;
  const prog: DeviceDownloadProgress = {
    active: true,
    completedChapters: 0,
    skippedChapters: 0,
    totalChapters: selected.length,
    currentPage: 0,
    currentChapterPages: 0,
  };
  const emit = () => params.onProgress?.({ ...prog });
  emit();

  try {
    const db = await openDB();

    // Upsert series metadata (+ best-effort cover blob for Airplane Mode shelf).
    let existingSeries: OfflineMangaSeriesRecord | undefined;
    try {
      const txRead = db.transaction([STORE_SERIES], 'readonly');
      existingSeries = (await idbReq(
        txRead.objectStore(STORE_SERIES).get(params.partId)
      )) as OfflineMangaSeriesRecord | undefined;
    } catch {
      existingSeries = undefined;
    }

    let coverBlob = existingSeries?.coverBlob;
    if (!coverBlob && params.coverUrl) {
      try {
        const res = await fetch(params.coverUrl, { signal: params.signal });
        if (res.ok) {
          const b = await res.blob();
          if (b.size > 0 && b.size < 4 * 1024 * 1024) {
            coverBlob = b;
          }
        }
      } catch {
        // Cover is best-effort
      }
    }

    const txSeries = db.transaction([STORE_SERIES], 'readwrite');
    txSeries.objectStore(STORE_SERIES).put({
      partId: params.partId,
      mediaId: params.mediaId,
      title: params.title,
      partLabel: params.partLabel,
      subcategory: params.subcategory,
      coverBlob,
      totalEps: params.totalEps ?? null,
      currentEp: computeNonLoweringProgress(existingSeries?.currentEp ?? 0, params.currentEp),
      updatedAt: new Date().toISOString(),
    } satisfies OfflineMangaSeriesRecord);
    await txDone(txSeries);

    for (const ch of selected) {
      if (params.signal?.aborted) {
        prog.cancelled = true;
        break;
      }

      // Check existing chapter record: skip if complete, clean up if partial/interrupted.
      const txCheck = db.transaction([STORE_CHAPTERS], 'readonly');
      const existingCh = (await idbReq(
        txCheck.objectStore(STORE_CHAPTERS).get(chapterKey(params.partId, ch.chapterId))
      )) as OfflineMangaChapterRecord | undefined;

      if (existingCh?.complete && existingCh.pageCount > 0) {
        prog.completedChapters++;
        prog.skippedChapters++;
        emit();
        continue;
      }
      if (existingCh && !existingCh.complete) {
        await deleteChapterAndPages(params.partId, ch.chapterId);
      }

      prog.currentChapterId = ch.chapterId;
      prog.currentChapterNum = ch.chapterNum;
      prog.currentPage = 0;
      prog.currentChapterPages = 0;
      emit();

      // Fetch page count from HiggsWatch laptop API (uses laptop disk cache first if present!).
      const pagesRes = await fetch(`/api/v1/suwayomi/chapters/${ch.chapterId}/pages`, {
        signal: params.signal,
      });
      if (!pagesRes.ok) {
        const errBody = await pagesRes.json().catch(() => ({}));
        throw new Error(
          (errBody as { error?: string }).error || `Ch. ${ch.chapterNum}: HTTP ${pagesRes.status}`
        );
      }
      const pagesData = (await pagesRes.json()) as { pageCount?: number };
      const pageCount = Math.max(0, pagesData.pageCount ?? 0);
      if (pageCount === 0) {
        throw new Error(`Ch. ${ch.chapterNum} has 0 pages.`);
      }
      prog.currentChapterPages = pageCount;
      emit();

      // Write incomplete chapter marker before fetching pages so any lock/crash is cleanly detectable.
      const txMark = db.transaction([STORE_CHAPTERS], 'readwrite');
      txMark.objectStore(STORE_CHAPTERS).put({
        key: chapterKey(params.partId, ch.chapterId),
        partId: params.partId,
        chapterId: ch.chapterId,
        chapterNum: ch.chapterNum,
        title: ch.title,
        pageCount,
        sizeBytes: 0,
        complete: false,
        savedAt: new Date().toISOString(),
      } satisfies OfflineMangaChapterRecord);
      await txDone(txMark);

      // Download pages with bounded concurrency (2 on mobile, 4 on desktop), storing 1 Blob per page.
      let nextIdx = 0;
      let donePages = 0;
      let chapterBytes = 0;
      let firstErr: unknown = null;

      const worker = async () => {
        while (true) {
          if (firstErr || params.signal?.aborted) return;
          const idx = nextIdx++;
          if (idx >= pageCount) return;

          try {
            const imgRes = await fetch(
              `/api/v1/suwayomi/chapters/${ch.chapterId}/pages/${idx}`,
              { signal: params.signal }
            );
            if (!imgRes.ok) {
              throw new Error(`Page ${idx + 1} HTTP ${imgRes.status}`);
            }
            const blob = await imgRes.blob();
            if (blob.size === 0) {
              throw new Error(`Page ${idx + 1} empty image`);
            }
            const mimeType = blob.type || imgRes.headers.get('Content-Type') || 'image/webp';

            const txPg = db.transaction([STORE_PAGES], 'readwrite');
            txPg.objectStore(STORE_PAGES).put({
              key: pageKey(ch.chapterId, idx),
              partId: params.partId,
              chapterId: ch.chapterId,
              pageIndex: idx,
              blob,
              mimeType,
            } satisfies OfflineMangaPageRecord);
            await txDone(txPg);

            chapterBytes += blob.size;
            donePages++;
            prog.currentPage = donePages;
            emit();
          } catch (err) {
            if (!firstErr) firstErr = err;
            return;
          }
        }
      };

      const workers = Array.from(
        { length: Math.min(concurrency, pageCount) },
        () => worker()
      );
      await Promise.all(workers);

      if (params.signal?.aborted) {
        await deleteChapterAndPages(params.partId, ch.chapterId);
        prog.cancelled = true;
        break;
      }
      if (firstErr) {
        await deleteChapterAndPages(params.partId, ch.chapterId);
        if (isQuotaError(firstErr)) {
          throw new Error(
            'Device storage is full — remove some saved chapters to free space.'
          );
        }
        throw firstErr instanceof Error ? firstErr : new Error(String(firstErr));
      }

      // Mark chapter complete ONLY after every single page is safely written to IndexedDB.
      const txDoneCh = db.transaction([STORE_CHAPTERS], 'readwrite');
      txDoneCh.objectStore(STORE_CHAPTERS).put({
        key: chapterKey(params.partId, ch.chapterId),
        partId: params.partId,
        chapterId: ch.chapterId,
        chapterNum: ch.chapterNum,
        title: ch.title,
        pageCount,
        sizeBytes: chapterBytes,
        complete: true,
        savedAt: new Date().toISOString(),
      } satisfies OfflineMangaChapterRecord);
      await txDone(txDoneCh);

      prog.completedChapters++;
      emit();
    }
  } catch (err) {
    if (params.signal?.aborted) {
      prog.cancelled = true;
    } else if (isQuotaError(err)) {
      prog.error = 'Device storage is full — remove some saved chapters to free space.';
    } else {
      prog.error = err instanceof Error ? err.message : 'Download failed.';
    }
  } finally {
    prog.active = false;
    emit();
    try {
      await wakeLock?.release?.();
    } catch {
      // ignore
    }
  }

  return prog;
}

// ---------------------------------------------------------------------------
// Deferred offline progress outbox
// ---------------------------------------------------------------------------

export async function queueOfflineMangaProgress(
  partId: string,
  chapterNum: number
): Promise<void> {
  if (!partId || !Number.isFinite(chapterNum) || chapterNum <= 0) return;
  try {
    const db = await openDB();
    const tx = db.transaction([STORE_OUTBOX, STORE_SERIES], 'readwrite');
    const outboxStore = tx.objectStore(STORE_OUTBOX);
    const existing = (await idbReq(
      outboxStore.get(partId)
    )) as OfflineProgressOutboxRecord | undefined;
    const merged = mergeProgressOutboxRecord(existing, {
      partId,
      chapterNum,
      updatedAt: new Date().toISOString(),
    });
    outboxStore.put(merged);

    const seriesStore = tx.objectStore(STORE_SERIES);
    const series = (await idbReq(
      seriesStore.get(partId)
    )) as OfflineMangaSeriesRecord | undefined;
    if (series) {
      seriesStore.put({
        ...series,
        currentEp: computeNonLoweringProgress(series.currentEp, chapterNum),
        updatedAt: merged.updatedAt,
      });
    }
    await txDone(tx);
  } catch {
    // Non-fatal
  }
}

export async function listOfflineProgressOutbox(): Promise<OfflineProgressOutboxRecord[]> {
  try {
    const db = await openDB();
    const tx = db.transaction([STORE_OUTBOX], 'readonly');
    return (await idbReq(
      tx.objectStore(STORE_OUTBOX).getAll()
    )) as OfflineProgressOutboxRecord[];
  } catch {
    return [];
  }
}

export async function removeOfflineProgressOutboxItem(partId: string): Promise<void> {
  try {
    const db = await openDB();
    const tx = db.transaction([STORE_OUTBOX], 'readwrite');
    tx.objectStore(STORE_OUTBOX).delete(partId);
    await txDone(tx);
  } catch {
    // ignore
  }
}

/**
 * Flushes all queued offline reading progress updates to the laptop API.
 * Only removes an item after `syncPartProgress` resolves cleanly.
 */
export async function flushOfflineProgressOutbox(
  syncPartProgress: (partId: string, chapterNum: number) => Promise<void>
): Promise<number> {
  const items = await listOfflineProgressOutbox();
  let synced = 0;
  for (const item of items) {
    try {
      await syncPartProgress(item.partId, item.chapterNum);
      await removeOfflineProgressOutboxItem(item.partId);
      synced++;
    } catch {
      // Keep in outbox to retry on next reconnect.
    }
  }
  return synced;
}
