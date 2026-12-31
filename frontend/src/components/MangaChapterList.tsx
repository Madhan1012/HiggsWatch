import React, { useMemo, useState } from 'react';
import {
  AlertCircle,
  ArrowDownUp,
  BookOpen,
  Check,
  HardDrive,
  Loader2,
  RefreshCw,
  Smartphone,
  Unlink,
} from 'lucide-react';
import type { PartMangaCacheStatus } from '../services/api';
import type { DevicePartCacheStatus } from '../services/offlineManga';
import type { PartChapter } from '../types/media';
import {
  isChapterRead,
  partitionMangaChapters,
} from '../utils/mangaReading';
import { SaveOfflinePopover } from './SaveOfflinePopover';

interface MangaChapterListProps {
  partId?: string;
  mediaId?: string;
  mediaTitle?: string;
  partLabel: string;
  subcategory?: string;
  coverUrl?: string;
  totalEps?: number | null;
  currentEp: number;
  chapters: PartChapter[];
  continueChapter: PartChapter | null;
  syncing: boolean;
  syncError: string | null;
  unlinking?: boolean;
  clampNotice?: string | null;
  onDismissClampNotice?: () => void;
  onOpenChapter: (chapter: PartChapter) => void;
  onRefresh: () => void;
  onUnlink: () => void;
  cacheStatus?: PartMangaCacheStatus | null;
  deviceCacheStatus?: DevicePartCacheStatus | null;
  suwayomiOffline?: boolean;
  serverOffline?: boolean;
  onRefreshCacheStatus?: () => void;
  onRefreshDeviceCacheStatus?: () => void;
}

export function MangaChapterList({
  partId,
  mediaId = '',
  mediaTitle = '',
  partLabel,
  subcategory = 'Manga',
  coverUrl,
  totalEps = null,
  currentEp,
  chapters,
  continueChapter,
  syncing,
  syncError,
  unlinking = false,
  clampNotice,
  onDismissClampNotice,
  onOpenChapter,
  onRefresh,
  onUnlink,
  cacheStatus = null,
  deviceCacheStatus = null,
  suwayomiOffline = false,
  serverOffline = false,
  onRefreshCacheStatus,
  onRefreshDeviceCacheStatus,
}: MangaChapterListProps) {
  const [newestFirst, setNewestFirst] = useState(false);

  const cachedChapterSet = useMemo(
    () => new Set<number>(cacheStatus?.cachedChapterIds ?? []),
    [cacheStatus?.cachedChapterIds]
  );

  const deviceCachedChapterSet = useMemo(
    () => new Set<number>(deviceCacheStatus?.cachedChapterIds ?? []),
    [deviceCacheStatus?.cachedChapterIds]
  );

  const { numbered, extras } = useMemo(
    () => partitionMangaChapters(chapters),
    [chapters]
  );

  const displayNumbered = useMemo(
    () => (newestFirst ? [...numbered].reverse() : numbered),
    [numbered, newestFirst]
  );

  const readCount = useMemo(
    () => numbered.filter((ch) => isChapterRead(ch, currentEp)).length,
    [numbered, currentEp]
  );

  return (
    <section
      data-testid="manga-chapter-list"
      aria-label={`Local chapters for ${partLabel}`}
      className="space-y-3 rounded-[18px] p-4 sm:p-5"
      style={{
        backgroundColor: 'var(--surface)',
        border: '1px solid var(--hairline)',
      }}
    >
      {/* Header Row */}
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <div className="space-y-0.5">
          <div className="flex items-center gap-2">
            <h3
              className="font-display text-[16px] font-bold"
              style={{ color: 'var(--label)' }}
            >
              Local Chapters
            </h3>
            <span
              className="tabular-nums rounded-full px-2 py-0.5 text-[11px] font-semibold"
              style={{
                backgroundColor: 'var(--surface-2)',
                color: 'var(--label-2)',
              }}
            >
              {chapters.length}
              {readCount > 0 ? ` · ${readCount} read` : ''}
            </span>
          </div>
          <p className="text-[11.5px]" style={{ color: 'var(--label-3)' }}>
            Suwayomi Local Source · {partLabel}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {continueChapter && (
            <button
              type="button"
              data-testid="manga-continue-btn"
              onClick={() => onOpenChapter(continueChapter)}
              className="tv-btn-primary inline-flex min-h-[40px] sm:min-h-0 h-9 items-center gap-1.5 rounded-full px-4 text-[12.5px] font-semibold cursor-pointer whitespace-nowrap"
            >
              <BookOpen className="h-3.5 w-3.5" />
              <span>
                {currentEp > 0 ? 'Continue' : 'Start Reading'}
                {continueChapter.chapterNum > 0
                  ? ` · Ch. ${continueChapter.chapterNum}`
                  : continueChapter.chapterNum === 0
                  ? ' · Ch. 0'
                  : ''}
              </span>
            </button>
          )}

          {partId && onRefreshCacheStatus && onRefreshDeviceCacheStatus && (
            <SaveOfflinePopover
              partId={partId}
              mediaId={mediaId}
              mediaTitle={mediaTitle}
              partLabel={partLabel}
              subcategory={subcategory}
              coverUrl={coverUrl}
              totalEps={totalEps}
              currentEp={currentEp}
              chapters={chapters}
              cacheStatus={cacheStatus}
              deviceCacheStatus={deviceCacheStatus}
              suwayomiOffline={suwayomiOffline}
              serverOffline={serverOffline}
              onRefreshStatus={onRefreshCacheStatus}
              onRefreshDeviceStatus={onRefreshDeviceCacheStatus}
            />
          )}

          {numbered.length > 1 && (
            <button
              type="button"
              data-testid="manga-chapters-sort-btn"
              onClick={() => setNewestFirst((v) => !v)}
              className="tv-btn-glass inline-flex min-h-[40px] sm:min-h-0 h-9 items-center gap-1.5 rounded-full px-3 text-[12px] font-semibold cursor-pointer whitespace-nowrap"
              title={newestFirst ? 'Showing newest first' : 'Showing oldest first'}
            >
              <ArrowDownUp className="h-3.5 w-3.5" />
              <span>{newestFirst ? 'Newest' : 'Oldest'}</span>
            </button>
          )}

          <button
            type="button"
            data-testid="manga-chapters-refresh-btn"
            disabled={syncing}
            onClick={onRefresh}
            className="tv-btn-glass inline-flex min-h-[40px] sm:min-h-0 h-9 items-center gap-1.5 rounded-full px-3.5 text-[12px] font-semibold cursor-pointer whitespace-nowrap disabled:opacity-60"
          >
            {syncing ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <RefreshCw className="h-3.5 w-3.5" />
            )}
            <span>{syncing ? 'Refreshing…' : 'Refresh'}</span>
          </button>

          <button
            type="button"
            data-testid="manga-chapters-unlink-btn"
            disabled={unlinking}
            onClick={onUnlink}
            className="tv-btn-glass inline-flex min-h-[40px] sm:min-h-0 h-9 items-center gap-1.5 rounded-full px-3 text-[12px] font-semibold cursor-pointer whitespace-nowrap disabled:opacity-60"
            style={{ color: 'var(--label-2)' }}
          >
            {unlinking ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Unlink className="h-3.5 w-3.5" />
            )}
            <span>Unlink</span>
          </button>
        </div>
      </div>

      {/* Sync error banner (non-destructive — cached chapters stay visible) */}
      {syncError && (
        <div
          data-testid="manga-sync-error"
          role="alert"
          className="flex items-start gap-2 rounded-[12px] px-3.5 py-2.5 text-[12.5px]"
          style={{
            backgroundColor: 'var(--surface-2)',
            color: 'var(--label-2)',
            boxShadow: 'inset 0 0 0 1px var(--hairline-strong)',
          }}
        >
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
          <p>
            Suwayomi unreachable ({syncError}). Stored links, chapters, and progress are preserved.
          </p>
        </div>
      )}

      {/* Clamp notice when chapter number exceeds part total_eps */}
      {clampNotice && (
        <div
          data-testid="manga-clamp-notice"
          role="status"
          className="flex items-center justify-between gap-3 rounded-[12px] px-3.5 py-2.5 text-[12.5px]"
          style={{
            backgroundColor: 'var(--surface-2)',
            color: 'var(--label)',
            boxShadow: 'inset 0 0 0 1px var(--hairline-strong)',
          }}
        >
          <p>{clampNotice}</p>
          {onDismissClampNotice && (
            <button
              type="button"
              onClick={onDismissClampNotice}
              className="tv-btn-glass shrink-0 rounded-full px-2.5 py-1 text-[11.5px] font-semibold cursor-pointer"
            >
              Dismiss
            </button>
          )}
        </div>
      )}

      {/* Empty state */}
      {chapters.length === 0 && !syncing && (
        <p className="py-3 text-[13px]" style={{ color: 'var(--label-3)' }}>
          No local chapters found for this part. Add `.cbz` files to the series folder and tap Refresh.
        </p>
      )}

      {/* Numbered Chapters (0 first, decimals numerically sorted) */}
      {displayNumbered.length > 0 && (
        <div className="max-h-[420px] space-y-1.5 overflow-y-auto pr-0.5">
          {displayNumbered.map((ch) => {
            const read = isChapterRead(ch, currentEp);
            const isNext = continueChapter?.chapterId === ch.chapterId;
            const isDeviceCached = deviceCachedChapterSet.has(ch.chapterId);
            const isLaptopCached = cachedChapterSet.has(ch.chapterId);
            const unavailableOffline =
              (serverOffline && !isDeviceCached) ||
              (suwayomiOffline && !isLaptopCached && !isDeviceCached);
            return (
              <button
                key={ch.chapterId}
                type="button"
                data-testid={`manga-chapter-row-${ch.chapterId}`}
                onClick={() => onOpenChapter(ch)}
                className="flex min-h-[44px] w-full items-center justify-between gap-3 rounded-[12px] px-3.5 py-2 text-left transition-colors cursor-pointer"
                style={{
                  backgroundColor: isNext
                    ? 'var(--active-pill-bg)'
                    : 'var(--surface-2)',
                  border: isNext
                    ? '1px solid var(--hairline-strong)'
                    : '1px solid var(--hairline)',
                  opacity: unavailableOffline ? 0.55 : read ? 0.62 : 1,
                }}
              >
                <div className="flex min-w-0 items-center gap-2.5">
                  <span
                    className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full"
                    style={{
                      backgroundColor: read
                        ? 'var(--cta-primary-bg)'
                        : 'var(--surface)',
                      color: read ? 'var(--cta-primary-fg)' : 'var(--label-3)',
                      boxShadow: read ? undefined : 'inset 0 0 0 1px var(--hairline)',
                    }}
                    aria-label={read ? 'Read' : 'Unread'}
                  >
                    {read ? (
                      <Check className="h-3 w-3" />
                    ) : (
                      <span className="tabular-nums text-[9.5px] font-semibold">
                        {ch.chapterNum === 0 ? '0' : '·'}
                      </span>
                    )}
                  </span>
                  <div className="min-w-0">
                    <p
                      className="truncate text-[13.5px] font-semibold"
                      style={{ color: 'var(--label)' }}
                    >
                      {ch.title || `Chapter ${ch.chapterNum}`}
                    </p>
                    {ch.chapterNum === 0 && (
                      <p className="text-[11px]" style={{ color: 'var(--label-3)' }}>
                        Chapter 0 · does not change progress
                      </p>
                    )}
                  </div>
                </div>

                <div className="flex shrink-0 items-center gap-2">
                  {isDeviceCached && (
                    <span
                      data-testid={`chapter-device-cached-badge-${ch.chapterId}`}
                      title="Saved on this device (readable in Airplane Mode)"
                      className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10.5px] font-semibold"
                      style={{
                        backgroundColor: 'var(--surface)',
                        color: 'var(--label)',
                        boxShadow: 'inset 0 0 0 1px var(--hairline-strong)',
                      }}
                    >
                      <Smartphone className="h-2.5 w-2.5" />
                      <span>Device</span>
                    </span>
                  )}
                  {isLaptopCached && !isDeviceCached && (
                    <span
                      data-testid={`chapter-cached-badge-${ch.chapterId}`}
                      title="Cached on laptop disk (readable when PC is offline)"
                      className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10.5px] font-semibold"
                      style={{
                        backgroundColor: 'var(--surface)',
                        color: 'var(--label)',
                        boxShadow: 'inset 0 0 0 1px var(--hairline-strong)',
                      }}
                    >
                      <HardDrive className="h-2.5 w-2.5" />
                      <span>Cached</span>
                    </span>
                  )}
                  {unavailableOffline && (
                    <span
                      className="rounded-full px-2 py-0.5 text-[10.5px] font-semibold"
                      style={{
                        backgroundColor: 'rgba(180, 83, 9, 0.18)',
                        color: '#f59e0b',
                      }}
                    >
                      {serverOffline ? 'Offline' : 'PC offline'}
                    </span>
                  )}
                  {ch.pageCount > 0 && (
                    <span
                      className="tabular-nums text-[11.5px]"
                      style={{ color: 'var(--label-3)' }}
                    >
                      {ch.pageCount}p
                    </span>
                  )}
                  <span
                    className="tabular-nums rounded-full px-2 py-0.5 text-[11px] font-semibold"
                    style={{
                      backgroundColor: 'var(--surface)',
                      color: 'var(--label-2)',
                    }}
                  >
                    {ch.chapterNum === 0 ? 'Ch. 0' : `Ch. ${ch.chapterNum}`}
                  </span>
                </div>
              </button>
            );
          })}
        </div>
      )}

      {/* Unnumbered Extras (-1), sorted alphabetically by name */}
      {extras.length > 0 && (
        <div
          data-testid="manga-extras-section"
          className="space-y-2 border-t pt-3"
          style={{ borderColor: 'var(--hairline)' }}
        >
          <div className="flex items-center justify-between">
            <h4
              className="text-[11.5px] font-semibold uppercase tracking-[0.06em]"
              style={{ color: 'var(--label-2)' }}
            >
              Extras ({extras.length})
            </h4>
            <span className="text-[11px]" style={{ color: 'var(--label-3)' }}>
              Never auto-marked read
            </span>
          </div>
          <div className="space-y-1.5">
            {extras.map((ch) => (
              <button
                key={ch.chapterId}
                type="button"
                data-testid={`manga-extra-row-${ch.chapterId}`}
                onClick={() => onOpenChapter(ch)}
                className="flex min-h-[44px] w-full items-center justify-between gap-3 rounded-[12px] px-3.5 py-2 text-left transition-colors cursor-pointer"
                style={{
                  backgroundColor: 'var(--surface-2)',
                  border: '1px solid var(--hairline)',
                }}
              >
                <span
                  className="truncate text-[13.5px] font-semibold"
                  style={{ color: 'var(--label)' }}
                >
                  {ch.title}
                </span>
                <span
                  className="shrink-0 rounded-full px-2 py-0.5 text-[11px] font-semibold"
                  style={{
                    backgroundColor: 'var(--surface)',
                    color: 'var(--label-2)',
                  }}
                >
                  Extra
                </span>
              </button>
            ))}
          </div>
        </div>
      )}
    </section>
  );
}
