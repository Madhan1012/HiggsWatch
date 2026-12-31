import type {
  CategorySection,
  MediaEntry,
  PartChapter,
} from '../types/media';
import {
  getEffectiveSectionId,
  getQuickStatusSectionId,
} from '../services/storage';

export interface PartitionedChapters {
  numbered: PartChapter[];
  extras: PartChapter[];
}

/**
 * Splits chapters into:
 * - numbered (chapterNum >= 0): Chapter 0 first, then decimals/integers sorted numerically
 * - extras (chapterNum < 0, e.g. -1): sorted alphabetically by title
 */
export function partitionMangaChapters(
  chapters: PartChapter[]
): PartitionedChapters {
  const numbered: PartChapter[] = [];
  const extras: PartChapter[] = [];

  for (const ch of chapters) {
    if (ch.chapterNum < 0) {
      extras.push(ch);
    } else {
      numbered.push(ch);
    }
  }

  numbered.sort((a, b) => {
    if (a.chapterNum !== b.chapterNum) return a.chapterNum - b.chapterNum;
    const t = a.title.localeCompare(b.title, undefined, { sensitivity: 'base' });
    if (t !== 0) return t;
    return a.chapterId - b.chapterId;
  });

  extras.sort((a, b) => {
    const t = a.title.localeCompare(b.title, undefined, { sensitivity: 'base' });
    if (t !== 0) return t;
    return a.chapterId - b.chapterId;
  });

  return { numbered, extras };
}

/**
 * Read state rule:
 * chapter_num > 0 && chapter_num <= current_ep.
 * Chapter 0 and unnumbered (-1) chapters are NEVER auto-marked read.
 */
export function isChapterRead(
  chapter: Pick<PartChapter, 'chapterNum'>,
  currentEp: number
): boolean {
  return chapter.chapterNum > 0 && chapter.chapterNum <= currentEp;
}

/**
 * Stable chapter identity for localStorage resume, keyed by partId + filename
 * (basename of chapterUrl) or title — never chapter_id or chapter_num.
 */
export function chapterResumeKey(
  partId: string,
  chapter: Pick<PartChapter, 'title' | 'chapterUrl'>
): string {
  const rawUrl = (chapter.chapterUrl ?? '').trim();
  let fileOrTitle = '';
  if (rawUrl) {
    const parts = rawUrl.split('/').filter(Boolean);
    fileOrTitle = parts[parts.length - 1] ?? rawUrl;
  }
  if (!fileOrTitle) {
    fileOrTitle = chapter.title.trim();
  }
  return `${partId}::${fileOrTitle.toLowerCase()}`;
}

export interface SavedMangaPosition {
  chapterKey: string;
  pageIndex: number;
  updatedAt: number;
}

const POS_PREFIX = 'higgswatch_manga_pos_';

export function readSavedMangaPosition(
  partId: string
): SavedMangaPosition | null {
  try {
    const raw = localStorage.getItem(POS_PREFIX + partId);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as SavedMangaPosition;
    if (
      !parsed ||
      typeof parsed.chapterKey !== 'string' ||
      typeof parsed.pageIndex !== 'number' ||
      !Number.isFinite(parsed.pageIndex) ||
      parsed.pageIndex < 0
    ) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function saveMangaPosition(
  partId: string,
  chapter: Pick<PartChapter, 'title' | 'chapterUrl'>,
  pageIndex: number
): void {
  try {
    const payload: SavedMangaPosition = {
      chapterKey: chapterResumeKey(partId, chapter),
      pageIndex: Math.max(0, Math.floor(pageIndex)),
      updatedAt: Date.now(),
    };
    localStorage.setItem(POS_PREFIX + partId, JSON.stringify(payload));
  } catch {
    // ignore storage quota errors
  }
}

export function clearSavedMangaPosition(partId: string): void {
  try {
    localStorage.removeItem(POS_PREFIX + partId);
  } catch {
    // ignore
  }
}

/**
 * Picks the chapter for the "Continue" CTA:
 * 1) If a saved localStorage resume matches an unread (or <=0) chapter, resume it.
 * 2) Otherwise, the first numbered chapter > 0 that is > currentEp.
 * 3) If all numbered chapters are read, fall back to the first chapter (reread).
 */
export function selectContinueChapter(
  partId: string,
  chapters: PartChapter[],
  currentEp: number,
  savedPos?: SavedMangaPosition | null
): PartChapter | null {
  if (chapters.length === 0) return null;
  const { numbered, extras } = partitionMangaChapters(chapters);

  if (savedPos && savedPos.chapterKey) {
    const match = chapters.find(
      (c) => chapterResumeKey(partId, c) === savedPos.chapterKey
    );
    if (match && !isChapterRead(match, currentEp)) {
      return match;
    }
  }

  const nextUnread = numbered.find(
    (c) => c.chapterNum > 0 && c.chapterNum > currentEp
  );
  if (nextUnread) return nextUnread;

  // If user is at 0 and Chapter 0 exists, start at Chapter 0 or first positive chapter.
  if (currentEp === 0 && numbered.length > 0) {
    return numbered[0];
  }
  const firstPositive = numbered.find((c) => c.chapterNum > 0);
  if (firstPositive) return firstPositive;
  return numbered[0] ?? extras[0] ?? null;
}

export interface ChapterReadOutcome {
  shouldUpdate: boolean;
  previousCurrent: number;
  nextCurrent: number;
  exceededTotal: boolean;
  askCompleted: boolean;
}

/**
 * Evaluates progress update when the last page of a chapter becomes visible:
 * - Chapter 0 and unnumbered (-1) never change progress.
 * - Earlier chapters (chapterNum <= currentEp) never lower progress.
 * - Clamps to totalEps if chapterNum > totalEps and flags exceededTotal notice.
 * - Asks about Completed ONLY when totalEps is known (> 0) and reached.
 */
export function computeChapterReadOutcome(input: {
  chapterNum: number;
  currentEp: number;
  totalEps: number | null;
  isRewatch: boolean;
}): ChapterReadOutcome {
  const { chapterNum, currentEp, totalEps, isRewatch } = input;
  if (!Number.isFinite(chapterNum) || chapterNum <= 0) {
    return {
      shouldUpdate: false,
      previousCurrent: currentEp,
      nextCurrent: currentEp,
      exceededTotal: false,
      askCompleted: false,
    };
  }
  if (chapterNum <= currentEp) {
    return {
      shouldUpdate: false,
      previousCurrent: currentEp,
      nextCurrent: currentEp,
      exceededTotal: false,
      askCompleted: false,
    };
  }

  const hasKnownTotal = totalEps !== null && totalEps > 0;
  const exceededTotal = hasKnownTotal && chapterNum > totalEps;
  const nextCurrent = exceededTotal ? totalEps : chapterNum;
  const shouldUpdate = nextCurrent > currentEp;
  const askCompleted =
    hasKnownTotal && nextCurrent >= totalEps && !isRewatch;

  return {
    shouldUpdate,
    previousCurrent: currentEp,
    nextCurrent,
    exceededTotal,
    askCompleted,
  };
}

/**
 * Returns the "Reading" section ID when opening a chapter on an entry currently
 * in "To Read" (quickSlot === 'to_watch') and not in ReRead. Otherwise null.
 */
export function shouldAutoMoveToReading(
  entry: Pick<MediaEntry, 'category' | 'sectionId' | 'isRewatch'>,
  sections: CategorySection[]
): string | null {
  if (entry.category !== 'manga' || entry.isRewatch) return null;
  const effectiveId = getEffectiveSectionId(entry as MediaEntry, sections);
  const currentSec = sections.find((s) => s.id === effectiveId);
  if (currentSec?.quickSlot !== 'to_watch') return null;
  const readingId = getQuickStatusSectionId(sections, 'manga', 'watching');
  if (!readingId || readingId === effectiveId) return null;
  return readingId;
}

export function formatChapterLabel(ch: Pick<PartChapter, 'chapterNum' | 'title'>): string {
  if (ch.chapterNum < 0) return ch.title || 'Extra';
  if (ch.chapterNum === 0) return ch.title || 'Chapter 0';
  return ch.title || `Chapter ${ch.chapterNum}`;
}
