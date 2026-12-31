import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertCircle,
  BookOpen,
  ChevronLeft,
  ChevronRight,
  Columns2,
  Loader2,
  Pause,
  Play,
  RefreshCw,
  Rows3,
  X,
} from 'lucide-react';
import { apiClient } from '../services/api';
import {
  getCompleteOfflineChapter,
  getOfflinePageBlob,
} from '../services/offlineManga';
import type { PartChapter } from '../types/media';
import {
  chapterResumeKey,
  formatChapterLabel,
  readSavedMangaPosition,
  saveMangaPosition,
} from '../utils/mangaReading';

export type MangaReaderMode = 'strip' | 'rtl';

const MODE_PREFIX = 'higgswatch_manga_mode_';
const WIDTH_KEY = 'higgswatch_manga_strip_width';
const AUTOSCROLL_SPEED_KEY = 'higgswatch_manga_autoscroll_speed';
const MIN_STRIP_WIDTH = 450;
const MAX_STRIP_WIDTH = 1200;
const DEFAULT_STRIP_WIDTH = 800;
const MIN_AUTOSCROLL_SPEED = 10;
const MAX_AUTOSCROLL_SPEED = 500;
const DEFAULT_AUTOSCROLL_SPEED = 60;
const STRIP_WINDOW_BEHIND = 3;
const STRIP_WINDOW_AHEAD = 4;

function readSeriesMode(mediaId: string, defaultMode: MangaReaderMode): MangaReaderMode {
  try {
    const raw = localStorage.getItem(MODE_PREFIX + mediaId);
    if (raw === 'strip' || raw === 'rtl') return raw;
  } catch {
    // ignore storage errors
  }
  return defaultMode;
}

function saveSeriesMode(mediaId: string, mode: MangaReaderMode): void {
  try {
    localStorage.setItem(MODE_PREFIX + mediaId, mode);
  } catch {
    // ignore
  }
}

function readStripWidth(): number {
  try {
    const raw = Number(localStorage.getItem(WIDTH_KEY));
    if (Number.isFinite(raw) && raw >= MIN_STRIP_WIDTH && raw <= MAX_STRIP_WIDTH) {
      return Math.round(raw);
    }
  } catch {
    // ignore
  }
  return DEFAULT_STRIP_WIDTH;
}

function saveStripWidth(width: number): void {
  try {
    localStorage.setItem(WIDTH_KEY, String(Math.round(width)));
  } catch {
    // ignore
  }
}

function readAutoScrollSpeed(): number {
  try {
    const raw = Number(localStorage.getItem(AUTOSCROLL_SPEED_KEY));
    if (
      Number.isFinite(raw) &&
      raw >= MIN_AUTOSCROLL_SPEED &&
      raw <= MAX_AUTOSCROLL_SPEED
    ) {
      return Math.round(raw);
    }
  } catch {
    // ignore
  }
  return DEFAULT_AUTOSCROLL_SPEED;
}

function saveAutoScrollSpeed(speed: number): void {
  try {
    const clamped = Math.min(
      MAX_AUTOSCROLL_SPEED,
      Math.max(MIN_AUTOSCROLL_SPEED, Math.round(speed))
    );
    localStorage.setItem(AUTOSCROLL_SPEED_KEY, String(clamped));
  } catch {
    // ignore
  }
}

function pageImageUrl(chapterId: number, index: number, retryNonce: number): string {
  const base = `/api/v1/suwayomi/chapters/${chapterId}/pages/${index}`;
  return retryNonce > 0 ? `${base}?r=${retryNonce}` : base;
}

export interface MangaReaderProps {
  open: boolean;
  mediaId: string;
  mediaTitle: string;
  subcategory: string;
  partId: string;
  chapter: PartChapter;
  orderedChapters: PartChapter[];
  onSelectChapter: (chapter: PartChapter) => void;
  onLastPageReached: (chapter: PartChapter) => void;
  onClose: () => void;
}

export default function MangaReader({
  open,
  mediaId,
  mediaTitle,
  subcategory,
  partId,
  chapter,
  orderedChapters,
  onSelectChapter,
  onLastPageReached,
  onClose,
}: MangaReaderProps) {
  const defaultMode: MangaReaderMode = useMemo(() => {
    const sub = subcategory.toLowerCase();
    if (sub === 'manhwa' || sub === 'manhua' || sub === 'webtoon') return 'strip';
    return 'rtl';
  }, [subcategory]);

  const [mode, setMode] = useState<MangaReaderMode>(() =>
    readSeriesMode(mediaId, defaultMode)
  );
  const [stripWidth, setStripWidth] = useState<number>(() => readStripWidth());
  const [autoScrollPlaying, setAutoScrollPlaying] = useState(false);
  const [autoScrollSpeed, setAutoScrollSpeed] = useState<number>(() =>
    readAutoScrollSpeed()
  );
  const [controlsVisible, setControlsVisible] = useState(true);
  const [loadingPages, setLoadingPages] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [pageCount, setPageCount] = useState(0);
  const [currentPage, setCurrentPage] = useState(0);
  const [retryMap, setRetryMap] = useState<Record<number, number>>({});
  const [failedPages, setFailedPages] = useState<Record<number, boolean>>({});
  const [loadedPages, setLoadedPages] = useState<Record<number, boolean>>({});
  const [offlineChapterMode, setOfflineChapterMode] = useState(false);
  const [offlineBlobUrls, setOfflineBlobUrls] = useState<Record<number, string>>({});
  const offlineBlobUrlsRef = useRef<Map<number, string>>(new Map());

  // Cache natural aspect ratios (height/width) per page index so unmounted
  // strip pages keep their exact height and never cause scroll jumps.
  const pageRatiosRef = useRef<Map<number, number>>(new Map());
  const pageHeightsRef = useRef<Map<number, number>>(new Map());
  const pageElsRef = useRef<Map<number, HTMLDivElement>>(new Map());
  const stripScrollRef = useRef<HTMLDivElement | null>(null);
  const lastPageTriggeredRef = useRef(false);
  const initialScrollDoneRef = useRef(false);
  const currentPageRef = useRef(0);
  const loadedPagesRef = useRef<Record<number, boolean>>({});
  const lastTouchAtRef = useRef(0);
  const autoScrollSpeedRef = useRef(autoScrollSpeed);
  const pauseAutoScroll = useCallback(() => setAutoScrollPlaying(false), []);

  // Touch gesture state for Paged RTL (edge-swipe safe for iOS back gesture).
  const touchRef = useRef<{
    startX: number;
    startY: number;
    ignoreSwipe: boolean;
    handledSwipe: boolean;
  }>({ startX: 0, startY: 0, ignoreSwipe: false, handledSwipe: false });

  useEffect(() => {
    currentPageRef.current = currentPage;
  }, [currentPage]);

  useEffect(() => {
    loadedPagesRef.current = loadedPages;
  }, [loadedPages]);

  useEffect(() => {
    autoScrollSpeedRef.current = autoScrollSpeed;
  }, [autoScrollSpeed]);

  // Pause auto-scroll on close, mode switch away from strip, chapter change, or tab hide.
  useEffect(() => {
    if (!open || mode !== 'strip') {
      setAutoScrollPlaying(false);
    }
  }, [open, mode, chapter.chapterId]);

  useEffect(() => {
    if (!autoScrollPlaying) return;
    const onVis = () => {
      if (document.visibilityState === 'hidden') {
        setAutoScrollPlaying(false);
      }
    };
    document.addEventListener('visibilitychange', onVis);
    return () => document.removeEventListener('visibilitychange', onVis);
  }, [autoScrollPlaying]);

  // Elapsed-time requestAnimationFrame auto-scroll loop (refresh-rate independent).
  useEffect(() => {
    if (!open || mode !== 'strip' || !autoScrollPlaying || loadingPages || pageCount <= 0) {
      return;
    }
    let rafId = 0;
    let lastTs = 0;
    let carry = 0;

    const tick = (ts: number) => {
      const scroller = stripScrollRef.current;
      if (!scroller) {
        setAutoScrollPlaying(false);
        return;
      }
      if (lastTs === 0) {
        lastTs = ts;
        rafId = window.requestAnimationFrame(tick);
        return;
      }
      const dtSec = Math.min(Math.max(0, (ts - lastTs) / 1000), 0.1);
      lastTs = ts;

      const maxScrollTop = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
      if (scroller.scrollTop >= maxScrollTop - 1) {
        setAutoScrollPlaying(false);
        return;
      }

      const exact = carry + autoScrollSpeedRef.current * dtSec;
      const whole = Math.floor(exact);
      carry = exact - whole;
      if (whole > 0) {
        scroller.scrollTop = Math.min(maxScrollTop, scroller.scrollTop + whole);
      }

      if (scroller.scrollTop >= maxScrollTop - 1) {
        setAutoScrollPlaying(false);
        return;
      }
      rafId = window.requestAnimationFrame(tick);
    };

    rafId = window.requestAnimationFrame(tick);
    return () => {
      if (rafId) window.cancelAnimationFrame(rafId);
    };
  }, [open, mode, autoScrollPlaying, loadingPages, pageCount]);

  useEffect(() => {
    setMode(readSeriesMode(mediaId, defaultMode));
  }, [mediaId, defaultMode]);

  // Prev/next chapter in reading order.
  const chapterIndex = useMemo(
    () => orderedChapters.findIndex((c) => c.chapterId === chapter.chapterId),
    [orderedChapters, chapter.chapterId]
  );
  const prevChapter =
    chapterIndex > 0 ? orderedChapters[chapterIndex - 1] : null;
  const nextChapter =
    chapterIndex >= 0 && chapterIndex < orderedChapters.length - 1
      ? orderedChapters[chapterIndex + 1]
      : null;

  const triggerLastPageOnce = useCallback(() => {
    if (lastPageTriggeredRef.current) return;
    lastPageTriggeredRef.current = true;
    onLastPageReached(chapter);
  }, [chapter, onLastPageReached]);

  // Lock body scroll while reader is open.
  useEffect(() => {
    if (!open) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prevOverflow;
    };
  }, [open]);

  // Helper to revoke all active IndexedDB object URLs immediately.
  const revokeAllOfflineBlobUrls = useCallback(() => {
    for (const url of offlineBlobUrlsRef.current.values()) {
      URL.revokeObjectURL(url);
    }
    offlineBlobUrlsRef.current.clear();
    setOfflineBlobUrls({});
  }, []);

  // Always revoke all blob URLs on unmount or when reader closes.
  useEffect(() => {
    if (!open) {
      revokeAllOfflineBlobUrls();
    }
    return () => {
      revokeAllOfflineBlobUrls();
    };
  }, [open, revokeAllOfflineBlobUrls]);

  // Fetch chapter page count (IndexedDB first for Airplane Mode, then laptop/Suwayomi API).
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    revokeAllOfflineBlobUrls();
    setOfflineChapterMode(false);
    setLoadingPages(true);
    setLoadError(null);
    setPageCount(0);
    setRetryMap({});
    setFailedPages({});
    setLoadedPages({});
    pageRatiosRef.current = new Map();
    pageHeightsRef.current = new Map();
    pageElsRef.current = new Map();
    lastPageTriggeredRef.current = false;
    initialScrollDoneRef.current = false;

    const saved = readSavedMangaPosition(partId);
    const key = chapterResumeKey(partId, chapter);
    const resumeIdx = saved && saved.chapterKey === key ? saved.pageIndex : 0;

    void (async () => {
      // 1. Check on-device IndexedDB first (works in Airplane Mode).
      const localCh = await getCompleteOfflineChapter(chapter.chapterId);
      if (cancelled) return;
      if (localCh && localCh.pageCount > 0) {
        const count = localCh.pageCount;
        const clampedResume = Math.min(Math.max(0, resumeIdx), count - 1);
        setOfflineChapterMode(true);
        setPageCount(count);
        setCurrentPage(clampedResume);
        currentPageRef.current = clampedResume;
        setLoadingPages(false);
        return;
      }

      // 2. Fall back to laptop API (which serves laptop disk cache first, then PC Suwayomi).
      try {
        const res = await apiClient.suwayomiChapterPages(chapter.chapterId);
        if (cancelled) return;
        const count = Math.max(0, res.pageCount || 0);
        const clampedResume =
          count > 0 ? Math.min(Math.max(0, resumeIdx), count - 1) : 0;
        setOfflineChapterMode(false);
        setPageCount(count);
        setCurrentPage(clampedResume);
        currentPageRef.current = clampedResume;
        setLoadingPages(false);
      } catch (err) {
        if (cancelled) return;
        setLoadError(
          err instanceof Error
            ? err.message
            : 'Unable to load chapter pages from Suwayomi.'
        );
        setLoadingPages(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [open, partId, chapter.chapterId, chapter.title, chapter.chapterUrl, revokeAllOfflineBlobUrls]);

  // Sliding-window IndexedDB objectURL lifecycle: create URL.createObjectURL ONLY for
  // pages inside the active window and revoke immediately when a page leaves the window.
  useEffect(() => {
    if (!open || !offlineChapterMode || loadingPages || pageCount <= 0) return;
    const winStart =
      mode === 'strip'
        ? Math.max(0, currentPage - STRIP_WINDOW_BEHIND)
        : Math.max(0, currentPage);
    const winEnd =
      mode === 'strip'
        ? Math.min(pageCount - 1, currentPage + STRIP_WINDOW_AHEAD)
        : Math.min(pageCount - 1, currentPage + 2);

    // 1. Revoke any page URL that has left the sliding window.
    let changed = false;
    for (const [idx, url] of Array.from(offlineBlobUrlsRef.current.entries())) {
      if (idx < winStart || idx > winEnd) {
        URL.revokeObjectURL(url);
        offlineBlobUrlsRef.current.delete(idx);
        changed = true;
      }
    }
    if (changed) {
      setOfflineBlobUrls(Object.fromEntries(offlineBlobUrlsRef.current));
    }

    // 2. Load Blobs from IndexedDB for missing pages in [winStart, winEnd].
    let cancelled = false;
    const missing: number[] = [];
    for (let i = winStart; i <= winEnd; i++) {
      if (!offlineBlobUrlsRef.current.has(i)) {
        missing.push(i);
      }
    }
    if (missing.length === 0) return;

    void Promise.all(
      missing.map(async (idx) => {
        const blob = await getOfflinePageBlob(chapter.chapterId, idx);
        if (cancelled || !blob) return;
        // Guard against duplicate loads or window drift while reading IDB.
        if (offlineBlobUrlsRef.current.has(idx)) return;
        const url = URL.createObjectURL(blob);
        offlineBlobUrlsRef.current.set(idx, url);
      })
    ).then(() => {
      if (!cancelled) {
        setOfflineBlobUrls(Object.fromEntries(offlineBlobUrlsRef.current));
      }
    });

    return () => {
      cancelled = true;
    };
  }, [open, offlineChapterMode, loadingPages, pageCount, currentPage, mode, chapter.chapterId]);

  // Persist reading position as the user reads.
  useEffect(() => {
    if (!open || loadingPages || pageCount <= 0) return;
    saveMangaPosition(partId, chapter, currentPage);
  }, [open, loadingPages, pageCount, partId, chapter, currentPage]);

  // Scroll to resumed page once in Strip mode, and preserve page across rotation/backgrounding.
  const scrollToPage = useCallback((idx: number, smooth = false) => {
    const el = pageElsRef.current.get(idx);
    if (el) {
      el.scrollIntoView({
        behavior: smooth ? 'smooth' : 'instant' as ScrollBehavior,
        block: 'start',
      });
    }
  }, []);

  useEffect(() => {
    if (!open || mode !== 'strip' || loadingPages || pageCount <= 0) return;
    if (initialScrollDoneRef.current) return;
    initialScrollDoneRef.current = true;
    if (currentPage > 0) {
      requestAnimationFrame(() => scrollToPage(currentPage, false));
    }
  }, [open, mode, loadingPages, pageCount, currentPage, scrollToPage]);

  useEffect(() => {
    if (!open || mode !== 'strip' || pageCount <= 0) return;
    const restoreCurrentPage = () => {
      if (document.visibilityState === 'hidden') return;
      requestAnimationFrame(() => scrollToPage(currentPageRef.current, false));
    };
    window.addEventListener('orientationchange', restoreCurrentPage);
    document.addEventListener('visibilitychange', restoreCurrentPage);
    return () => {
      window.removeEventListener('orientationchange', restoreCurrentPage);
      document.removeEventListener('visibilitychange', restoreCurrentPage);
    };
  }, [open, mode, pageCount, scrollToPage]);

  // Strip mode IntersectionObserver tracks actually viewed pages (not preloads).
  useEffect(() => {
    if (!open || mode !== 'strip' || loadingPages || pageCount <= 0) return;
    const root = stripScrollRef.current;
    if (!root || typeof IntersectionObserver === 'undefined') return;

    const visibleSet = new Set<number>();
    const obs = new IntersectionObserver(
      (entries) => {
        for (const ent of entries) {
          const idxStr = (ent.target as HTMLElement).dataset.pageIndex;
          if (idxStr === undefined) continue;
          const idx = Number(idxStr);
          if (ent.isIntersecting) {
            visibleSet.add(idx);
          } else {
            visibleSet.delete(idx);
          }
        }
        if (visibleSet.size > 0) {
          const sorted = Array.from(visibleSet).sort((a, b) => a - b);
          const active = sorted[sorted.length - 1];
          setCurrentPage(active);
          if (
            active === pageCount - 1 &&
            (loadedPagesRef.current[active] || pageCount === 1)
          ) {
            triggerLastPageOnce();
          }
        }
      },
      { root, threshold: 0.25 }
    );

    for (let i = 0; i < pageCount; i++) {
      const el = pageElsRef.current.get(i);
      if (el) obs.observe(el);
    }

    return () => obs.disconnect();
  }, [open, mode, loadingPages, pageCount, triggerLastPageOnce]);

  // Also check if the user is ALREADY viewing the last page when its image finishes loading.
  useEffect(() => {
    if (!open || loadingPages || pageCount <= 0) return;
    const lastIdx = pageCount - 1;
    if (currentPage === lastIdx && loadedPages[lastIdx]) {
      triggerLastPageOnce();
    }
  }, [open, loadingPages, pageCount, currentPage, loadedPages, triggerLastPageOnce]);

  // Paged RTL: preload only next 2 pages (never triggers read state; skipped in offline mode since sliding window prepares them).
  useEffect(() => {
    if (!open || mode !== 'rtl' || offlineChapterMode || loadingPages || pageCount <= 0) return;
    const preloads: HTMLImageElement[] = [];
    for (let offset = 1; offset <= 2; offset++) {
      const idx = currentPage + offset;
      if (idx < pageCount) {
        const img = new Image();
        img.src = pageImageUrl(chapter.chapterId, idx, retryMap[idx] ?? 0);
        preloads.push(img);
      }
    }
    return () => {
      for (const img of preloads) {
        img.src = '';
      }
    };
  }, [open, mode, loadingPages, pageCount, currentPage, chapter.chapterId, retryMap]);

  const goNextPage = useCallback(() => {
    if (pageCount <= 0) return;
    if (currentPage < pageCount - 1) {
      const next = currentPage + 1;
      setCurrentPage(next);
      if (mode === 'strip') scrollToPage(next, true);
    } else if (nextChapter) {
      onSelectChapter(nextChapter);
    }
  }, [pageCount, currentPage, mode, scrollToPage, nextChapter, onSelectChapter]);

  const goPrevPage = useCallback(() => {
    if (pageCount <= 0) return;
    if (currentPage > 0) {
      const prev = currentPage - 1;
      setCurrentPage(prev);
      if (mode === 'strip') scrollToPage(prev, true);
    } else if (prevChapter) {
      onSelectChapter(prevChapter);
    }
  }, [pageCount, currentPage, mode, scrollToPage, prevChapter, onSelectChapter]);

  // Desktop keyboard shortcuts (both Strip and Paged modes):
  // Space / ArrowRight / ArrowUp = next page, ArrowLeft / ArrowDown = previous page, Esc = close.
  // Ignored while an input, slider, textarea, select, or contentEditable is focused.
  useEffect(() => {
    if (!open) return;
    const isInteractiveFocus = (el: EventTarget | null): boolean => {
      const node = el as HTMLElement | null;
      if (!node || !node.tagName) return false;
      const tag = node.tagName.toUpperCase();
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
      if (node.isContentEditable) return true;
      return false;
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
        return;
      }
      if (isInteractiveFocus(e.target) || isInteractiveFocus(document.activeElement)) {
        return;
      }

      if (e.key === ' ' || e.key === 'ArrowRight' || e.key === 'ArrowUp') {
        e.preventDefault();
        pauseAutoScroll();
        goNextPage();
      } else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') {
        e.preventDefault();
        pauseAutoScroll();
        goPrevPage();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose, goNextPage, goPrevPage, pauseAutoScroll]);

  const handleModeChange = (nextMode: MangaReaderMode) => {
    setMode(nextMode);
    saveSeriesMode(mediaId, nextMode);
    if (nextMode === 'strip') {
      initialScrollDoneRef.current = false;
      requestAnimationFrame(() => scrollToPage(currentPageRef.current, false));
    }
  };

  const handleRetryPage = (idx: number) => {
    setFailedPages((prev) => {
      const copy = { ...prev };
      delete copy[idx];
      return copy;
    });
    setRetryMap((prev) => ({ ...prev, [idx]: (prev[idx] ?? 0) + 1 }));
  };

  const handleRetryLoadChapter = () => {
    setLoadingPages(true);
    setLoadError(null);
    void apiClient
      .suwayomiChapterPages(chapter.chapterId)
      .then((res) => {
        const count = Math.max(0, res.pageCount || 0);
        setPageCount(count);
        setCurrentPage((prev) => (count > 0 ? Math.min(prev, count - 1) : 0));
        setLoadingPages(false);
      })
      .catch((err) => {
        setLoadError(
          err instanceof Error ? err.message : 'Unable to load chapter pages from Suwayomi.'
        );
        setLoadingPages(false);
      });
  };

  const isTouchInteraction = () => {
    if (Date.now() - lastTouchAtRef.current < 700) return true;
    if (typeof window !== 'undefined' && window.matchMedia) {
      return window.matchMedia('(hover: none) and (pointer: coarse)').matches;
    }
    return false;
  };

  // Paged RTL touch handlers: ignore swipes starting < 28px from left edge (iOS back gesture),
  // while keeping tap zones active everywhere including the left edge.
  const handleRtlTouchStart = (e: React.TouchEvent<HTMLDivElement>) => {
    lastTouchAtRef.current = Date.now();
    if (e.touches.length !== 1) return;
    const t = e.touches[0];
    touchRef.current = {
      startX: t.clientX,
      startY: t.clientY,
      ignoreSwipe: t.clientX < 28,
      handledSwipe: false,
    };
  };

  const handleRtlTouchEnd = (e: React.TouchEvent<HTMLDivElement>) => {
    lastTouchAtRef.current = Date.now();
    if (e.changedTouches.length !== 1) return;
    const t = e.changedTouches[0];
    const dx = t.clientX - touchRef.current.startX;
    const dy = t.clientY - touchRef.current.startY;
    const absX = Math.abs(dx);
    const absY = Math.abs(dy);

    if (!touchRef.current.ignoreSwipe && absX >= 40 && absX > absY * 1.2) {
      touchRef.current.handledSwipe = true;
      // Mobile RTL: swipe left-to-right (dx > 0) = next page; right-to-left (dx < 0) = previous page.
      if (dx > 0) {
        goNextPage();
      } else {
        goPrevPage();
      }
    }
  };

  const handleRtlClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (touchRef.current.handledSwipe) {
      touchRef.current.handledSwipe = false;
      return;
    }
    const target = e.target as HTMLElement | null;
    if (target?.closest('button, input, a')) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const relX = (e.clientX - rect.left) / Math.max(1, rect.width);

    if (isTouchInteraction()) {
      // Mobile Paged RTL tap zones (unchanged): left 35% = next, right 35% = previous, center = controls.
      if (relX < 0.35) {
        goNextPage();
      } else if (relX > 0.65) {
        goPrevPage();
      } else {
        setControlsVisible((v) => !v);
      }
      return;
    }

    // Desktop click zones: left = previous page, right = next page, center = controls.
    if (relX < 0.35) {
      goPrevPage();
    } else if (relX > 0.65) {
      goNextPage();
    } else {
      setControlsVisible((v) => !v);
    }
  };

  const handleStripClick = (e: React.MouseEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement | null;
    if (target?.closest('button, input, a')) return;
    pauseAutoScroll();
    if (isTouchInteraction()) {
      setControlsVisible((v) => !v);
      return;
    }
    const rect = e.currentTarget.getBoundingClientRect();
    const relX = (e.clientX - rect.left) / Math.max(1, rect.width);
    if (relX < 0.35) {
      goPrevPage();
    } else if (relX > 0.65) {
      goNextPage();
    } else {
      setControlsVisible((v) => !v);
    }
  };

  if (!open || typeof document === 'undefined') return null;

  const chapterTitle = formatChapterLabel(chapter);
  const windowStart = Math.max(0, currentPage - STRIP_WINDOW_BEHIND);
  const windowEnd = Math.min(pageCount - 1, currentPage + STRIP_WINDOW_AHEAD);

  return createPortal(
    <div
      data-testid="manga-reader-modal"
      data-reader-mode={mode}
      role="dialog"
      aria-modal="true"
      aria-label={`Reading ${mediaTitle} ${chapterTitle}`}
      className="fixed inset-0 z-[100] flex flex-col bg-black text-white select-none"
    >
      {/* Top Frosted Chrome Bar */}
      <header
        data-testid="manga-reader-topbar"
        className={`absolute inset-x-0 top-0 z-20 flex items-center justify-between gap-2 border-b border-white/12 bg-black/82 px-3 pb-2.5 pt-[calc(env(safe-area-inset-top,0px)+8px)] backdrop-blur-xl transition-opacity duration-200 sm:px-5 ${
          controlsVisible ? 'opacity-100 pointer-events-auto' : 'opacity-0 pointer-events-none'
        }`}
      >
        <div className="flex min-w-0 flex-1 items-center gap-2.5">
          <button
            type="button"
            data-testid="manga-reader-close-btn"
            aria-label="Close reader"
            onClick={onClose}
            className="tv-hero-btn-glass flex h-11 w-11 shrink-0 items-center justify-center rounded-full cursor-pointer sm:h-9 sm:w-9"
          >
            <X className="h-4 w-4" />
          </button>
          <div className="min-w-0">
            <p className="truncate text-[14px] font-bold leading-tight">{mediaTitle}</p>
            <p className="truncate text-[11.5px] font-medium text-white/65">
              {chapterTitle}
            </p>
          </div>
        </div>

        {/* Mode switch: Strip | Paged RTL */}
        <div
          role="group"
          aria-label="Reading mode"
          data-testid="manga-reader-mode-switch"
          className="inline-flex shrink-0 items-center rounded-full border border-white/15 bg-white/10 p-0.5 backdrop-blur-md"
        >
          <button
            type="button"
            data-testid="manga-mode-strip"
            aria-pressed={mode === 'strip'}
            onClick={() => handleModeChange('strip')}
            className={`inline-flex min-h-[38px] sm:min-h-0 h-8 items-center gap-1.5 rounded-full px-3 text-[12px] font-semibold cursor-pointer transition-colors ${
              mode === 'strip' ? 'bg-white text-black' : 'text-white/80 hover:text-white'
            }`}
          >
            <Rows3 className="h-3.5 w-3.5" />
            <span>Strip</span>
          </button>
          <button
            type="button"
            data-testid="manga-mode-rtl"
            aria-pressed={mode === 'rtl'}
            onClick={() => handleModeChange('rtl')}
            className={`inline-flex min-h-[38px] sm:min-h-0 h-8 items-center gap-1.5 rounded-full px-3 text-[12px] font-semibold cursor-pointer transition-colors ${
              mode === 'rtl' ? 'bg-white text-black' : 'text-white/80 hover:text-white'
            }`}
          >
            <Columns2 className="h-3.5 w-3.5" />
            <span>Paged RTL</span>
          </button>
        </div>
      </header>

      {/* Main Reader Surface */}
      {loadingPages ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-3 px-6 text-center">
          <Loader2 className="h-7 w-7 animate-spin text-white/80" />
          <p className="text-[13.5px] font-medium text-white/75">
            Loading {chapterTitle}…
          </p>
        </div>
      ) : loadError ? (
        <div
          data-testid="manga-reader-error"
          className="flex flex-1 flex-col items-center justify-center gap-4 px-6 text-center"
        >
          <AlertCircle className="h-8 w-8 text-white/75" />
          <p className="max-w-md text-[14px] font-medium text-white/85">
            {loadError}
          </p>
          <div className="flex items-center gap-2.5">
            <button
              type="button"
              onClick={handleRetryLoadChapter}
              className="tv-hero-btn-primary inline-flex min-h-[44px] items-center gap-2 rounded-full px-5 text-[13px] font-semibold cursor-pointer"
            >
              <RefreshCw className="h-4 w-4" />
              <span>Retry</span>
            </button>
            <button
              type="button"
              onClick={onClose}
              className="tv-hero-btn-glass inline-flex min-h-[44px] items-center rounded-full px-5 text-[13px] font-semibold cursor-pointer"
            >
              Close
            </button>
          </div>
        </div>
      ) : pageCount === 0 ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-3 px-6 text-center">
          <BookOpen className="h-7 w-7 text-white/60" />
          <p className="text-[14px] text-white/75">No pages found in this chapter.</p>
        </div>
      ) : mode === 'strip' ? (
        /* Strip Mode: zero gaps between images, full-width on iPhone, centered width slider on desktop */
        <div
          ref={stripScrollRef}
          data-testid="manga-strip-scroller"
          onWheel={pauseAutoScroll}
          onTouchStart={() => {
            lastTouchAtRef.current = Date.now();
            pauseAutoScroll();
          }}
          onClick={handleStripClick}
          className="flex-1 overflow-y-auto overscroll-y-contain bg-black"
          style={{
            touchAction: 'pan-x pan-y pinch-zoom',
            WebkitOverflowScrolling: 'touch',
          }}
        >
          <div
            className="mx-auto flex w-full flex-col gap-0 leading-none sm:max-w-[var(--reader-strip-width)]"
            style={
              {
                '--reader-strip-width': `${stripWidth}px`,
              } as React.CSSProperties
            }
          >
            {Array.from({ length: pageCount }, (_, idx) => {
              const inWindow = idx >= windowStart && idx <= windowEnd;
              const failed = Boolean(failedPages[idx]);
              const loaded = Boolean(loadedPages[idx]);
              const retryNonce = retryMap[idx] ?? 0;
              const cachedHeight = pageHeightsRef.current.get(idx);
              const cachedRatio = pageRatiosRef.current.get(idx);
              const estimatedHeight =
                cachedHeight ??
                (cachedRatio
                  ? Math.round(
                      (typeof window !== 'undefined'
                        ? Math.min(window.innerWidth, stripWidth)
                        : stripWidth) * cachedRatio
                    )
                  : 960);

              return (
                <div
                  key={`${chapter.chapterId}-${idx}`}
                  data-page-index={idx}
                  ref={(el) => {
                    if (el) pageElsRef.current.set(idx, el);
                    else pageElsRef.current.delete(idx);
                  }}
                  className="relative m-0 w-full p-0 leading-none"
                  style={{
                    minHeight: loaded && inWindow ? undefined : `${estimatedHeight}px`,
                  }}
                >
                  {inWindow ? (
                    failed ? (
                      <div className="flex min-h-[260px] flex-col items-center justify-center gap-3 border-y border-white/10 bg-neutral-950 px-4 py-8 text-center">
                        <p className="text-[13px] font-medium text-white/75">
                          Page {idx + 1} failed to load
                        </p>
                        <button
                          type="button"
                          data-testid={`manga-retry-page-${idx}`}
                          onClick={(e) => {
                            e.stopPropagation();
                            handleRetryPage(idx);
                          }}
                          className="tv-hero-btn-primary inline-flex min-h-[44px] items-center gap-1.5 rounded-full px-4 text-[12.5px] font-semibold cursor-pointer"
                        >
                          <RefreshCw className="h-3.5 w-3.5" />
                          <span>Retry page {idx + 1}</span>
                        </button>
                      </div>
                    ) : offlineChapterMode && !offlineBlobUrls[idx] ? (
                      <div className="flex min-h-[260px] items-center justify-center bg-black">
                        <Loader2 className="h-5 w-5 animate-spin text-white/40" />
                      </div>
                    ) : (
                      <img
                        src={
                          offlineChapterMode
                            ? offlineBlobUrls[idx]
                            : pageImageUrl(chapter.chapterId, idx, retryNonce)
                        }
                        alt={`Page ${idx + 1}`}
                        decoding="async"
                        draggable={false}
                        onLoad={(e) => {
                          const img = e.currentTarget;
                          if (img.naturalWidth > 0 && img.naturalHeight > 0) {
                            pageRatiosRef.current.set(
                              idx,
                              img.naturalHeight / img.naturalWidth
                            );
                          }
                          if (img.offsetHeight > 0) {
                            pageHeightsRef.current.set(idx, img.offsetHeight);
                          }
                          setLoadedPages((prev) =>
                            prev[idx] ? prev : { ...prev, [idx]: true }
                          );
                        }}
                        onError={() => {
                          setFailedPages((prev) => ({ ...prev, [idx]: true }));
                        }}
                        className="block w-full h-auto m-0 p-0"
                      />
                    )
                  ) : null}
                </div>
              );
            })}

            {/* End-of-chapter bar inside strip */}
            <div className="flex flex-wrap items-center justify-center gap-3 px-4 py-10 pb-[calc(96px+env(safe-area-inset-bottom))]">
              {prevChapter && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onSelectChapter(prevChapter);
                  }}
                  className="tv-hero-btn-glass inline-flex min-h-[44px] items-center gap-1.5 rounded-full px-5 text-[13px] font-semibold cursor-pointer"
                >
                  <ChevronLeft className="h-4 w-4" />
                  <span>Previous Chapter</span>
                </button>
              )}
              {nextChapter && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onSelectChapter(nextChapter);
                  }}
                  className="tv-hero-btn-primary inline-flex min-h-[44px] items-center gap-1.5 rounded-full px-5 text-[13px] font-semibold cursor-pointer"
                >
                  <span>Next Chapter</span>
                  <ChevronRight className="h-4 w-4" />
                </button>
              )}
            </div>
          </div>
        </div>
      ) : (
        /* Paged RTL Mode: fit page to screen, left tap / L->R swipe = next, right tap / R->L swipe = prev */
        <div
          data-testid="manga-rtl-viewport"
          onTouchStart={handleRtlTouchStart}
          onTouchEnd={handleRtlTouchEnd}
          onClick={handleRtlClick}
          className="relative flex min-h-0 flex-1 items-center justify-center overflow-hidden bg-black px-0 pt-[env(safe-area-inset-top,0px)] pb-[env(safe-area-inset-bottom,0px)]"
          style={{ touchAction: 'pinch-zoom pan-y' }}
        >
          {failedPages[currentPage] ? (
            <div className="flex flex-col items-center justify-center gap-3 px-6 text-center">
              <p className="text-[14px] font-medium text-white/80">
                Page {currentPage + 1} failed to load
              </p>
              <button
                type="button"
                data-testid={`manga-retry-page-${currentPage}`}
                onClick={(e) => {
                  e.stopPropagation();
                  handleRetryPage(currentPage);
                }}
                className="tv-hero-btn-primary inline-flex min-h-[44px] items-center gap-1.5 rounded-full px-5 text-[13px] font-semibold cursor-pointer"
              >
                <RefreshCw className="h-4 w-4" />
                <span>Retry page {currentPage + 1}</span>
              </button>
            </div>
          ) : offlineChapterMode && !offlineBlobUrls[currentPage] ? (
            <div className="flex items-center justify-center">
              <Loader2 className="h-6 w-6 animate-spin text-white/50" />
            </div>
          ) : (
            <img
              key={`${chapter.chapterId}-${currentPage}-${retryMap[currentPage] ?? 0}-${offlineChapterMode ? 'idb' : 'net'}`}
              src={
                offlineChapterMode
                  ? offlineBlobUrls[currentPage]
                  : pageImageUrl(
                      chapter.chapterId,
                      currentPage,
                      retryMap[currentPage] ?? 0
                    )
              }
              alt={`Page ${currentPage + 1}`}
              decoding="async"
              draggable={false}
              onLoad={() => {
                setLoadedPages((prev) =>
                  prev[currentPage] ? prev : { ...prev, [currentPage]: true }
                );
              }}
              onError={() => {
                setFailedPages((prev) => ({ ...prev, [currentPage]: true }));
              }}
              className="max-h-full max-w-full object-contain"
            />
          )}
        </div>
      )}

      {/* Bottom Frosted Controls Bar */}
      <footer
        data-testid="manga-reader-bottombar"
        className={`absolute inset-x-0 bottom-0 z-20 space-y-2.5 border-t border-white/12 bg-black/84 px-3 pt-2.5 pb-[max(10px,env(safe-area-inset-bottom,0px))] backdrop-blur-xl transition-opacity duration-200 sm:px-5 ${
          controlsVisible ? 'opacity-100 pointer-events-auto' : 'opacity-0 pointer-events-none'
        }`}
      >
        {/* Page indicator + scrubber (Paged RTL mode only; omitted in Strip mode) */}
        {mode !== 'strip' && pageCount > 0 && (
          <div className="mx-auto flex max-w-3xl items-center gap-3">
            <span
              data-testid="manga-page-indicator"
              className="tabular-nums min-w-[64px] text-[12px] font-semibold text-white/85"
            >
              {currentPage + 1} / {pageCount}
            </span>
            <input
              type="range"
              aria-label="Jump to page"
              min={0}
              max={Math.max(0, pageCount - 1)}
              value={currentPage}
              onChange={(e) => {
                setCurrentPage(Number(e.target.value));
              }}
              className="h-6 flex-1 accent-white cursor-pointer"
            />
          </div>
        )}

        {/* Chapter navigation + Desktop width slider */}
        <div className="mx-auto flex max-w-3xl flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <button
              type="button"
              data-testid="manga-prev-chapter-btn"
              disabled={!prevChapter}
              onClick={() => prevChapter && onSelectChapter(prevChapter)}
              className="tv-hero-btn-glass inline-flex min-h-[44px] sm:min-h-0 h-9 items-center gap-1 rounded-full px-3.5 text-[12px] font-semibold cursor-pointer disabled:opacity-35"
            >
              <ChevronLeft className="h-4 w-4" />
              <span>Prev Ch.</span>
            </button>
            <button
              type="button"
              data-testid="manga-next-chapter-btn"
              disabled={!nextChapter}
              onClick={() => nextChapter && onSelectChapter(nextChapter)}
              className="tv-hero-btn-glass inline-flex min-h-[44px] sm:min-h-0 h-9 items-center gap-1 rounded-full px-3.5 text-[12px] font-semibold cursor-pointer disabled:opacity-35"
            >
              <span>Next Ch.</span>
              <ChevronRight className="h-4 w-4" />
            </button>
          </div>

          {/* Strip mode: Auto-scroll Play/Pause + Speed (px/s) + Desktop Width Slider */}
          {mode === 'strip' && (
            <div className="flex flex-wrap items-center gap-3">
              <div
                data-testid="manga-autoscroll-controls"
                className="flex items-center gap-2"
              >
                <button
                  type="button"
                  data-testid="manga-autoscroll-toggle"
                  aria-pressed={autoScrollPlaying}
                  aria-label={autoScrollPlaying ? 'Pause auto scroll' : 'Start auto scroll'}
                  onClick={() => {
                    const nextPlaying = !autoScrollPlaying;
                    setAutoScrollPlaying(nextPlaying);
                    if (nextPlaying) {
                      setControlsVisible(false);
                    }
                  }}
                  className={`inline-flex min-h-[44px] sm:min-h-0 h-9 items-center gap-1.5 rounded-full px-3.5 text-[12px] font-semibold cursor-pointer transition-colors ${
                    autoScrollPlaying ? 'tv-hero-btn-primary' : 'tv-hero-btn-glass'
                  }`}
                >
                  {autoScrollPlaying ? (
                    <Pause className="h-3.5 w-3.5" />
                  ) : (
                    <Play className="h-3.5 w-3.5 fill-current" />
                  )}
                  <span>{autoScrollPlaying ? 'Pause' : 'Auto'}</span>
                </button>
                <label
                  htmlFor="manga-autoscroll-speed"
                  className="tabular-nums text-[11.5px] font-medium text-white/70 whitespace-nowrap"
                >
                  {autoScrollSpeed} px/s
                </label>
                <input
                  id="manga-autoscroll-speed"
                  data-testid="manga-autoscroll-speed"
                  type="range"
                  min={MIN_AUTOSCROLL_SPEED}
                  max={MAX_AUTOSCROLL_SPEED}
                  step={5}
                  value={autoScrollSpeed}
                  onChange={(e) => {
                    const next = Number(e.target.value);
                    setAutoScrollSpeed(next);
                    saveAutoScrollSpeed(next);
                  }}
                  className="w-24 sm:w-28 accent-white cursor-pointer"
                />
              </div>

              <div
                data-testid="manga-width-slider-wrap"
                className="hidden sm:flex items-center gap-2.5"
              >
                <label
                  htmlFor="manga-strip-width-slider"
                  className="tabular-nums text-[11.5px] font-medium text-white/70"
                >
                  Width {stripWidth}px
                </label>
                <input
                  id="manga-strip-width-slider"
                  type="range"
                  min={MIN_STRIP_WIDTH}
                  max={MAX_STRIP_WIDTH}
                  step={25}
                  value={stripWidth}
                  onChange={(e) => {
                    const w = Number(e.target.value);
                    setStripWidth(w);
                    saveStripWidth(w);
                  }}
                  className="w-28 accent-white cursor-pointer"
                />
              </div>
            </div>
          )}

          {mode === 'rtl' && (
            <span className="hidden sm:inline text-[11.5px] text-white/55">
              ←/↓ Prev · →/↑/Space Next · Esc Close
            </span>
          )}
        </div>
      </footer>
    </div>,
    document.body
  );
}
