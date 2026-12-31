import React, { useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertCircle,
  Download,
  HardDrive,
  Loader2,
  Trash2,
  X,
} from 'lucide-react';
import {
  apiClient,
  type PartMangaCacheStatus,
} from '../services/api';
import type { PartChapter } from '../types/media';

interface SaveOfflinePopoverProps {
  partId: string;
  partLabel: string;
  currentEp: number;
  chapters: PartChapter[];
  cacheStatus: PartMangaCacheStatus | null;
  suwayomiOffline: boolean;
  onRefreshStatus: () => void;
}

export function formatCacheBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(0)} KB`;
  const mb = kb / 1024;
  if (mb < 1024) return `${mb.toFixed(mb < 10 ? 1 : 0)} MB`;
  return `${(mb / 1024).toFixed(2)} GB`;
}

function formatRangeBadge(status: PartMangaCacheStatus | null): string | null {
  if (!status || status.cachedCount <= 0) return null;
  if (status.totalChapters > 0 && status.cachedCount >= status.totalChapters) {
    return 'Laptop: All';
  }
  const nums = status.cachedChapters
    .map((c) => c.chapterNum)
    .filter((n) => n >= 0)
    .sort((a, b) => a - b);
  if (nums.length === 0) {
    return `Laptop: ${status.cachedCount} ch`;
  }
  const min = nums[0];
  const max = nums[nums.length - 1];
  if (min === max) {
    return `Laptop: Ch. ${min}`;
  }
  return `Laptop: ${min}–${max}`;
}

export function SaveOfflinePopover({
  partId,
  partLabel,
  currentEp,
  chapters,
  cacheStatus,
  suwayomiOffline,
  onRefreshStatus,
}: SaveOfflinePopoverProps) {
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<'all' | 'range'>('range');
  const [fromDraft, setFromDraft] = useState('');
  const [toDraft, setToDraft] = useState('');
  const [busy, setBusy] = useState<'start' | 'cancel' | 'delete' | null>(null);
  const [localError, setLocalError] = useState<string | null>(null);

  const numberedChapters = useMemo(
    () =>
      chapters
        .filter((c) => c.chapterNum >= 0)
        .sort((a, b) => a.chapterNum - b.chapterNum),
    [chapters]
  );

  const job = cacheStatus?.job ?? null;
  const isDownloading = Boolean(job?.active);
  const cachedCount = cacheStatus?.cachedCount ?? 0;
  const badgeText = formatRangeBadge(cacheStatus);

  const applyQuickChip = (kind: 'next10' | 'next25' | 'unread') => {
    setMode('range');
    setLocalError(null);
    const unread = numberedChapters.filter((c) => c.chapterNum > currentEp);
    const pool = unread.length > 0 ? unread : numberedChapters;
    if (pool.length === 0) return;

    const first = pool[0].chapterNum;
    let last = pool[pool.length - 1].chapterNum;
    if (kind === 'next10') {
      last = pool[Math.min(9, pool.length - 1)].chapterNum;
    } else if (kind === 'next25') {
      last = pool[Math.min(24, pool.length - 1)].chapterNum;
    }
    setFromDraft(String(first));
    setToDraft(String(last));
  };

  const handleOpen = () => {
    setLocalError(null);
    if (!fromDraft && !toDraft && numberedChapters.length > 0) {
      applyQuickChip('next10');
    }
    setOpen(true);
  };

  const parsedRange = useMemo(() => {
    const f = fromDraft.trim() === '' ? undefined : Number(fromDraft);
    const t = toDraft.trim() === '' ? undefined : Number(toDraft);
    const valid =
      (f === undefined || !Number.isNaN(f)) &&
      (t === undefined || !Number.isNaN(t)) &&
      (f !== undefined || t !== undefined) &&
      (f === undefined || t === undefined || f <= t);
    return { from: f, to: t, valid };
  }, [fromDraft, toDraft]);

  const handleStartDownload = async () => {
    setLocalError(null);
    if (mode === 'range' && !parsedRange.valid) {
      setLocalError('Enter a valid chapter range (From ≤ To).');
      return;
    }
    setBusy('start');
    try {
      await apiClient.partSuwayomiCacheStart(
        partId,
        mode === 'all'
          ? { scope: 'all' }
          : { scope: 'range', from: parsedRange.from, to: parsedRange.to }
      );
      onRefreshStatus();
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : 'Failed to start download.');
    } finally {
      setBusy(null);
    }
  };

  const handleCancel = async () => {
    setBusy('cancel');
    setLocalError(null);
    try {
      await apiClient.partSuwayomiCacheCancel(partId);
      onRefreshStatus();
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : 'Cancel failed.');
    } finally {
      setBusy(null);
    }
  };

  const handleDelete = async (onlyRange: boolean) => {
    setBusy('delete');
    setLocalError(null);
    try {
      await apiClient.partSuwayomiCacheDelete(
        partId,
        onlyRange && parsedRange.valid
          ? { from: parsedRange.from, to: parsedRange.to }
          : undefined
      );
      onRefreshStatus();
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : 'Remove failed.');
    } finally {
      setBusy(null);
    }
  };

  const buttonLabel = isDownloading
    ? `Saving ${job?.completedChapters ?? 0}/${job?.totalChapters ?? 0}`
    : badgeText ?? 'Save Offline';

  return (
    <>
      <button
        type="button"
        data-testid="manga-save-offline-btn"
        onClick={handleOpen}
        className="tv-btn-glass inline-flex min-h-[40px] sm:min-h-0 h-9 items-center gap-1.5 rounded-full px-3.5 text-[12px] font-semibold cursor-pointer whitespace-nowrap"
        style={{
          color: badgeText || isDownloading ? 'var(--label)' : 'var(--label-2)',
        }}
      >
        {isDownloading ? (
          <Loader2 className="h-3.5 w-3.5 animate-spin" />
        ) : badgeText ? (
          <HardDrive className="h-3.5 w-3.5" />
        ) : (
          <Download className="h-3.5 w-3.5" />
        )}
        <span>{buttonLabel}</span>
      </button>

      {open &&
        createPortal(
          <div
            className="fixed inset-0 z-[120] flex items-end justify-center sm:items-center sm:p-4"
            style={{ backgroundColor: 'rgba(0, 0, 0, 0.56)', backdropFilter: 'blur(6px)' }}
            onClick={() => setOpen(false)}
          >
            <div
              role="dialog"
              aria-modal="true"
              aria-label="Save Offline to Laptop Disk"
              data-testid="save-offline-popover"
              onClick={(e) => e.stopPropagation()}
              className="tv-vibrancy-strong w-full max-w-md space-y-4 rounded-t-[24px] p-5 pb-[calc(1.25rem+env(safe-area-inset-bottom))] sm:rounded-[22px] sm:pb-5"
              style={{
                color: 'var(--label)',
                boxShadow: 'var(--shadow-modal), inset 0 0 0 1px var(--hairline-strong)',
              }}
            >
              {/* Header */}
              <div className="flex items-start justify-between gap-3">
                <div>
                  <h3 className="font-display text-[17px] font-bold">
                    Save Offline · Laptop Disk
                  </h3>
                  <p className="mt-0.5 text-[12px]" style={{ color: 'var(--label-2)' }}>
                    {partLabel} ·{' '}
                    {cachedCount > 0
                      ? `${cachedCount}/${cacheStatus?.totalChapters ?? chapters.length} cached (${formatCacheBytes(cacheStatus?.totalBytes ?? 0)})`
                      : 'No chapters cached yet'}
                  </p>
                </div>
                <button
                  type="button"
                  aria-label="Close"
                  onClick={() => setOpen(false)}
                  className="tv-btn-glass flex h-8 w-8 shrink-0 items-center justify-center rounded-full cursor-pointer"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              {/* Mode toggle */}
              <div
                className="grid grid-cols-2 gap-1 rounded-full p-1"
                style={{
                  backgroundColor: 'var(--surface-2)',
                  border: '1px solid var(--hairline)',
                }}
              >
                <button
                  type="button"
                  data-testid="save-offline-mode-range"
                  onClick={() => setMode('range')}
                  className="h-8 rounded-full text-[12.5px] font-semibold transition-colors cursor-pointer"
                  style={{
                    backgroundColor:
                      mode === 'range' ? 'var(--cta-primary-bg)' : 'transparent',
                    color: mode === 'range' ? 'var(--cta-primary-fg)' : 'var(--label-2)',
                  }}
                >
                  Chapter Range
                </button>
                <button
                  type="button"
                  data-testid="save-offline-mode-all"
                  onClick={() => setMode('all')}
                  className="h-8 rounded-full text-[12.5px] font-semibold transition-colors cursor-pointer"
                  style={{
                    backgroundColor:
                      mode === 'all' ? 'var(--cta-primary-bg)' : 'transparent',
                    color: mode === 'all' ? 'var(--cta-primary-fg)' : 'var(--label-2)',
                  }}
                >
                  Entire Series ({chapters.length})
                </button>
              </div>

              {/* Range inputs + Quick chips */}
              {mode === 'range' && (
                <div className="space-y-2.5">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => applyQuickChip('next10')}
                      className="tv-btn-glass h-7 rounded-full px-3 text-[11.5px] font-semibold cursor-pointer"
                    >
                      Next 10
                    </button>
                    <button
                      type="button"
                      onClick={() => applyQuickChip('next25')}
                      className="tv-btn-glass h-7 rounded-full px-3 text-[11.5px] font-semibold cursor-pointer"
                    >
                      Next 25
                    </button>
                    <button
                      type="button"
                      onClick={() => applyQuickChip('unread')}
                      className="tv-btn-glass h-7 rounded-full px-3 text-[11.5px] font-semibold cursor-pointer"
                    >
                      All Unread
                    </button>
                  </div>

                  <div className="grid grid-cols-2 gap-2.5">
                    <label className="space-y-1">
                      <span className="text-[11.5px] font-medium" style={{ color: 'var(--label-2)' }}>
                        From chapter
                      </span>
                      <input
                        type="number"
                        step="any"
                        data-testid="save-offline-from-input"
                        value={fromDraft}
                        onChange={(e) => setFromDraft(e.target.value)}
                        placeholder="e.g. 1"
                        className="h-10 w-full rounded-[12px] px-3 text-base sm:text-[13.5px] focus:outline-none"
                        style={{
                          backgroundColor: 'var(--surface-2)',
                          color: 'var(--label)',
                          border: '1px solid var(--hairline-strong)',
                        }}
                      />
                    </label>
                    <label className="space-y-1">
                      <span className="text-[11.5px] font-medium" style={{ color: 'var(--label-2)' }}>
                        To chapter
                      </span>
                      <input
                        type="number"
                        step="any"
                        data-testid="save-offline-to-input"
                        value={toDraft}
                        onChange={(e) => setToDraft(e.target.value)}
                        placeholder="e.g. 25"
                        className="h-10 w-full rounded-[12px] px-3 text-base sm:text-[13.5px] focus:outline-none"
                        style={{
                          backgroundColor: 'var(--surface-2)',
                          color: 'var(--label)',
                          border: '1px solid var(--hairline-strong)',
                        }}
                      />
                    </label>
                  </div>
                  <p className="text-[11.5px]" style={{ color: 'var(--label-3)' }}>
                    Includes decimal chapters (e.g. 24.5) automatically and skips chapters already cached.
                  </p>
                </div>
              )}

              {/* Live progress */}
              {isDownloading && job && (
                <div
                  data-testid="save-offline-progress"
                  className="space-y-2 rounded-[14px] p-3"
                  style={{
                    backgroundColor: 'var(--surface-2)',
                    border: '1px solid var(--hairline-strong)',
                  }}
                >
                  <div className="flex items-center justify-between gap-2 text-[12.5px] font-semibold">
                    <span className="flex items-center gap-1.5">
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      Ch {job.completedChapters}/{job.totalChapters}
                      {job.currentChapterPages > 0
                        ? ` · Page ${job.currentPage}/${job.currentChapterPages}`
                        : ''}
                    </span>
                    <button
                      type="button"
                      disabled={busy === 'cancel'}
                      onClick={() => void handleCancel()}
                      className="tv-btn-glass h-7 rounded-full px-3 text-[11.5px] font-semibold cursor-pointer"
                    >
                      Cancel
                    </button>
                  </div>
                  <div
                    className="h-1.5 w-full overflow-hidden rounded-full"
                    style={{ backgroundColor: 'var(--surface)' }}
                  >
                    <div
                      className="h-full rounded-full transition-all duration-200"
                      style={{
                        width: `${Math.min(
                          100,
                          Math.round(
                            ((job.completedChapters +
                              (job.currentChapterPages > 0
                                ? job.currentPage / job.currentChapterPages
                                : 0)) /
                              Math.max(1, job.totalChapters)) *
                              100
                          )
                        )}%`,
                        backgroundColor: 'var(--cta-primary-bg)',
                      }}
                    />
                  </div>
                </div>
              )}

              {/* Errors */}
              {(localError || (!isDownloading && job?.error)) && (
                <div
                  role="alert"
                  className="flex items-start gap-2 rounded-[12px] px-3 py-2 text-[12px]"
                  style={{
                    backgroundColor: 'var(--surface-2)',
                    color: '#f59e0b',
                    border: '1px solid rgba(245, 158, 11, 0.35)',
                  }}
                >
                  <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                  <span>{localError || job?.error}</span>
                </div>
              )}

              {suwayomiOffline && !isDownloading && (
                <p className="text-[12px]" style={{ color: '#f59e0b' }}>
                  PC is currently offline. Cached chapters remain readable; new downloads require Suwayomi on the PC.
                </p>
              )}

              {/* Actions */}
              <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                <button
                  type="button"
                  data-testid="save-offline-start-btn"
                  disabled={
                    isDownloading ||
                    busy !== null ||
                    suwayomiOffline ||
                    chapters.length === 0 ||
                    (mode === 'range' && !parsedRange.valid)
                  }
                  onClick={() => void handleStartDownload()}
                  className="tv-btn-primary inline-flex h-10 flex-1 items-center justify-center gap-1.5 rounded-full px-4 text-[13px] font-semibold cursor-pointer disabled:opacity-50"
                >
                  {busy === 'start' ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <Download className="h-4 w-4" />
                  )}
                  <span>
                    {mode === 'all' ? 'Download Entire Series' : 'Download Range'}
                  </span>
                </button>
              </div>

              {cachedCount > 0 && (
                <div
                  className="flex flex-wrap items-center justify-between gap-2 border-t pt-3"
                  style={{ borderColor: 'var(--hairline)' }}
                >
                  {mode === 'range' && parsedRange.valid && (
                    <button
                      type="button"
                      disabled={busy !== null}
                      onClick={() => void handleDelete(true)}
                      className="tv-btn-glass inline-flex h-8 items-center gap-1.5 rounded-full px-3 text-[11.5px] font-semibold cursor-pointer disabled:opacity-50"
                      style={{ color: 'var(--label-2)' }}
                    >
                      <Trash2 className="h-3 w-3" />
                      <span>Remove Range</span>
                    </button>
                  )}
                  <button
                    type="button"
                    data-testid="save-offline-remove-all-btn"
                    disabled={busy !== null}
                    onClick={() => void handleDelete(false)}
                    className="tv-btn-glass inline-flex h-8 items-center gap-1.5 rounded-full px-3 text-[11.5px] font-semibold cursor-pointer disabled:opacity-50"
                    style={{ color: 'var(--label-2)' }}
                  >
                    <Trash2 className="h-3 w-3" />
                    <span>Remove Cached Copy ({formatCacheBytes(cacheStatus?.totalBytes ?? 0)})</span>
                  </button>
                </div>
              )}
            </div>
          </div>,
          document.body
        )}
    </>
  );
}
