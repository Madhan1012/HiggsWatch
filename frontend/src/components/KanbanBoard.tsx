import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeftRight, Check, ImageOff, X } from 'lucide-react';
import {
  formatCardProgress,
  formatSectionName,
  getEffectiveSectionId,
} from '../services/storage';
import {
  type CategorySection,
  type MainCategory,
  type MediaEntry,
  type SortMode,
} from '../types/media';
import { SectionIcon } from './AppleIcons';
import { CoverArt } from './Artwork';
import { MonochromeSelect } from './MonochromeSelect';

interface KanbanBoardProps {
  category: MainCategory;
  sections: CategorySection[];
  entries: MediaEntry[];
  sortMode: SortMode;
  renderToolbar?: boolean;
  missingCoverOnly?: boolean;
  onToggleMissingCover?: () => void;
  onChangeSort: (mode: SortMode) => void;
  onOpenEntry: (entryId: string) => void;
  onMoveEntryToSection: (entryId: string, targetSectionId: string) => void;
  onReorderColumn: (
    category: MainCategory,
    sectionId: string,
    isRewatch: boolean,
    orderedIds: string[]
  ) => void;
}

/**
 * Monochrome Apple TV Kanban Board for Category sub-sections.
 * - Tight horizontal card anatomy (~76-84px tall) with 46x66px (2:3) portrait cover thumbnails.
 * - Custom intra-column manual ordering (desktop drag-and-drop insertion line + mobile Top/Up/Down).
 * - ZERO +1 buttons and ZERO inline Move <select> rows.
 * - Compact top-right Move menu button -> anchored popover (desktop) / bottom sheet (phone < 768px).
 */
export function KanbanBoard({
  category,
  sections,
  entries,
  sortMode,
  renderToolbar = true,
  missingCoverOnly: controlledMissingCoverOnly,
  onToggleMissingCover,
  onChangeSort,
  onOpenEntry,
  onMoveEntryToSection,
  onReorderColumn,
}: KanbanBoardProps) {
  const [internalMissingCoverOnly, setInternalMissingCoverOnly] = useState(false);
  const missingCoverOnly = controlledMissingCoverOnly ?? internalMissingCoverOnly;
  const toggleMissingCover = () => {
    if (onToggleMissingCover) onToggleMissingCover();
    else setInternalMissingCoverOnly((v) => !v);
  };
  const [draggingEntryId, setDraggingEntryId] = useState<string | null>(null);
  const [draggingFromSectionId, setDraggingFromSectionId] = useState<string | null>(null);
  const [dragOverSectionId, setDragOverSectionId] = useState<string | null>(null);
  const [dragOverCardId, setDragOverCardId] = useState<string | null>(null);
  const [dragOverPos, setDragOverPos] = useState<'before' | 'after'>('before');
  const [moveMenuEntry, setMoveMenuEntry] = useState<{
    entry: MediaEntry;
    currentSectionId: string;
  } | null>(null);
  const [isMobile, setIsMobile] = useState<boolean>(() =>
    typeof window !== 'undefined' ? window.innerWidth < 768 : false
  );

  const colRefs = useRef<Map<string, HTMLElement>>(new Map());

  useEffect(() => {
    const onResize = () => setIsMobile(window.innerWidth < 768);
    window.addEventListener('resize', onResize, { passive: true });
    return () => window.removeEventListener('resize', onResize);
  }, []);

  useEffect(() => {
    if (!moveMenuEntry) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMoveMenuEntry(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [moveMenuEntry]);

  const visibleEntries = useMemo(() => {
    if (!missingCoverOnly) return entries;
    return entries.filter((e) => !e.coverUrl || !e.coverUrl.trim());
  }, [entries, missingCoverOnly]);

  const missingCount = useMemo(
    () => entries.filter((e) => !e.coverUrl || !e.coverUrl.trim()).length,
    [entries]
  );

  const grouped = useMemo(() => {
    const map = new Map<string, MediaEntry[]>();
    for (const s of sections) {
      map.set(s.id, []);
    }
    for (const e of visibleEntries) {
      const eff = getEffectiveSectionId(e, sections);
      const list = map.get(eff);
      if (list) list.push(e);
    }
    return map;
  }, [sections, visibleEntries]);

  const scrollToSection = (sectionId: string) => {
    const el = colRefs.current.get(sectionId);
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', inline: 'center', block: 'nearest' });
    }
  };

  const handleDragStart = (e: React.DragEvent, entryId: string, sectionId: string) => {
    if (isMobile) return;
    setDraggingEntryId(entryId);
    setDraggingFromSectionId(sectionId);
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('application/x-higgswatch-entry', entryId);
  };

  const handleDragEnd = () => {
    setDraggingEntryId(null);
    setDraggingFromSectionId(null);
    setDragOverSectionId(null);
    setDragOverCardId(null);
  };

  const reorderWithinColumn = (
    section: CategorySection,
    dragId: string,
    targetId: string | null,
    pos: 'before' | 'after'
  ) => {
    const colCards = grouped.get(section.id) ?? [];
    const ids = colCards.map((c) => c.id).filter((id) => id !== dragId);
    if (targetId) {
      const tIdx = ids.indexOf(targetId);
      if (tIdx !== -1) {
        ids.splice(pos === 'after' ? tIdx + 1 : tIdx, 0, dragId);
      } else {
        ids.push(dragId);
      }
    } else {
      ids.push(dragId);
    }
    if (sortMode !== 'manual') {
      onChangeSort('manual');
    }
    onReorderColumn(category, section.id, Boolean(section.isRewatchColumn), ids);
  };

  const handleMoveWithinSheet = (direction: 'top' | 'up' | 'down') => {
    if (!moveMenuEntry) return;
    const sec = sections.find((s) => s.id === moveMenuEntry.currentSectionId);
    if (!sec) return;
    const ids = (grouped.get(sec.id) ?? []).map((c) => c.id);
    const idx = ids.indexOf(moveMenuEntry.entry.id);
    if (idx === -1) return;
    ids.splice(idx, 1);
    if (direction === 'top') {
      ids.unshift(moveMenuEntry.entry.id);
    } else if (direction === 'up') {
      ids.splice(Math.max(0, idx - 1), 0, moveMenuEntry.entry.id);
    } else {
      ids.splice(Math.min(ids.length, idx + 1), 0, moveMenuEntry.entry.id);
    }
    if (sortMode !== 'manual') onChangeSort('manual');
    onReorderColumn(category, sec.id, Boolean(sec.isRewatchColumn), ids);
    setMoveMenuEntry(null);
  };

  const handleDrop = (e: React.DragEvent, targetSection: CategorySection) => {
    e.preventDefault();
    const entryId =
      draggingEntryId ||
      e.dataTransfer.getData('application/x-higgswatch-entry');
    const fromSecId = draggingFromSectionId;
    const overCard = dragOverCardId;
    const overPos = dragOverPos;
    setDraggingEntryId(null);
    setDraggingFromSectionId(null);
    setDragOverSectionId(null);
    setDragOverCardId(null);
    if (!entryId) return;

    if (fromSecId === targetSection.id && overCard && overCard !== entryId) {
      reorderWithinColumn(targetSection, entryId, overCard, overPos);
      return;
    }
    if (fromSecId !== targetSection.id) {
      onMoveEntryToSection(entryId, targetSection.id);
    }
  };

  return (
    <div data-testid={`kanban-board-${category}`} className="flex flex-col gap-3">
      {/* Compact Monochrome Kanban Toolbar (optional when hoisted into CategoryView toolbar) */}
      {renderToolbar && (
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <button
          type="button"
          data-testid="kanban-missing-cover-toggle"
          aria-pressed={missingCoverOnly}
          onClick={toggleMissingCover}
          className="inline-flex h-8 items-center gap-1.5 rounded-full px-3 text-[12px] font-semibold transition-all cursor-pointer whitespace-nowrap"
          style={{
            backgroundColor: missingCoverOnly
              ? 'var(--cta-primary-bg)'
              : 'var(--surface-2)',
            color: missingCoverOnly ? 'var(--cta-primary-fg)' : 'var(--label-2)',
            boxShadow: missingCoverOnly
              ? 'none'
              : 'inset 0 0 0 1px var(--hairline)',
          }}
        >
          <ImageOff className="h-3.5 w-3.5" />
          <span>Missing cover</span>
          <span className="tabular-nums opacity-75">{missingCount}</span>
        </button>

        <div className="flex items-center gap-2">
          <label
            htmlFor="kanban-sort-select"
            className="text-[12px] font-medium"
            style={{ color: 'var(--label-2)' }}
          >
            Sort
          </label>
          <MonochromeSelect
            id="kanban-sort-select"
            testId="kanban-sort-select"
            value={sortMode}
            align="right"
            buttonClassName="flex h-8 items-center justify-between gap-2 rounded-full pl-3 pr-7 text-[12px] font-semibold cursor-pointer whitespace-nowrap"
            options={[
              { value: 'manual', label: 'Manual Order' },
              { value: 'updated_desc', label: 'Recently Updated' },
              { value: 'title_asc', label: 'Title' },
              { value: 'rating_desc', label: 'Rating' },
            ]}
            onChange={(val) => onChangeSort(val as SortMode)}
          />
        </div>
      </div>
      )}

      {/* Phone (<768px) Compact Sticky Section Jumper Bar */}
      <div
        aria-label="Jump to section"
        data-testid="kanban-mobile-jumper"
        className="flex gap-1.5 overflow-x-auto pb-1 md:hidden"
      >
        {sections.map((section) => {
          const count = (grouped.get(section.id) ?? []).length;
          return (
            <button
              key={section.id}
              type="button"
              onClick={() => scrollToSection(section.id)}
              className="inline-flex shrink-0 items-center gap-1.5 rounded-full px-3 py-1.5 text-[12px] font-semibold whitespace-nowrap cursor-pointer"
              style={{
                backgroundColor: 'var(--surface-2)',
                color: 'var(--label-2)',
                boxShadow: 'inset 0 0 0 1px var(--hairline)',
              }}
            >
              <span>{formatSectionName(section.name)}</span>
              <span className="tabular-nums opacity-70">{count}</span>
            </button>
          );
        })}
      </div>

      {/* Horizontal-scroll Columns (Desktop: 280px/296px; Phone: 86vw snap-center) */}
      <div
        className="tv-main-scroll flex snap-x snap-mandatory gap-3.5 overflow-x-auto pb-4 md:snap-none"
        style={{
          WebkitMaskImage:
            'linear-gradient(to right, #000 calc(100% - 36px), transparent)',
          maskImage:
            'linear-gradient(to right, #000 calc(100% - 36px), transparent)',
        }}
      >
        {sections.map((section) => {
          const cards = grouped.get(section.id) ?? [];
          const isOver = dragOverSectionId === section.id;

          return (
            <section
              key={section.id}
              ref={(el) => {
                if (el) colRefs.current.set(section.id, el);
                else colRefs.current.delete(section.id);
              }}
              data-testid={`kanban-column-${section.id}`}
              aria-label={`${formatSectionName(section.name)} column`}
              onDragOver={(e) => {
                if (isMobile) return;
                e.preventDefault();
                if (dragOverSectionId !== section.id) {
                  setDragOverSectionId(section.id);
                }
              }}
              onDragLeave={() => {
                if (dragOverSectionId === section.id) {
                  setDragOverSectionId(null);
                }
              }}
              onDrop={(e) => handleDrop(e, section)}
              className="flex h-[calc(100dvh-236px)] w-[86vw] max-w-[340px] shrink-0 snap-center flex-col rounded-[16px] transition-shadow md:h-[calc(100dvh-192px)] md:w-[280px] md:max-w-none xl:w-[296px]"
              style={{
                backgroundColor: 'var(--surface)',
                boxShadow: isOver
                  ? 'inset 0 0 0 1.5px var(--label)'
                  : 'inset 0 0 0 1px var(--hairline)',
              }}
            >
              {/* Sticky Opaque Column Header */}
              <div
                className="sticky top-0 z-20 flex items-center justify-between gap-2 rounded-t-[16px] bg-[#F5F5F7] px-3.5 py-2.5 dark:bg-[#141416]"
                style={{
                  borderBottom: '1px solid var(--hairline)',
                }}
              >
                <div className="flex min-w-0 items-center gap-2">
                  <span style={{ color: 'var(--label-2)' }}>
                    <SectionIcon icon={section.icon} className="h-3.5 w-3.5" />
                  </span>
                  <h2
                    className="truncate text-[13px] font-semibold"
                    style={{ color: 'var(--label)' }}
                  >
                    {formatSectionName(section.name)}
                  </h2>
                </div>
                <span
                  className="tabular-nums rounded-full px-2 py-0.5 text-[11px] font-semibold"
                  style={{
                    backgroundColor: 'var(--surface-2)',
                    color: 'var(--label-2)',
                  }}
                >
                  {cards.length}
                </span>
              </div>

              {/* Independent Vertically Scrollable Cards List */}
              <div className="tv-main-scroll flex flex-1 flex-col gap-2 overflow-y-auto p-2.5">
                {cards.length === 0 ? (
                  <p
                    className="px-2 py-8 text-center text-[12px]"
                    style={{ color: 'var(--label-3)' }}
                  >
                    {missingCoverOnly ? 'No missing covers' : 'Drop items here'}
                  </p>
                ) : (
                  cards.map((entry) => {
                    const progressText = formatCardProgress(entry, sections);
                    const isDragging = draggingEntryId === entry.id;
                    const missingCover = !entry.coverUrl || !entry.coverUrl.trim();
                    const showRating = entry.rating && entry.rating !== 'Unrated';

                    const showInsertBefore =
                      !isMobile &&
                      draggingEntryId &&
                      draggingEntryId !== entry.id &&
                      dragOverSectionId === section.id &&
                      dragOverCardId === entry.id &&
                      dragOverPos === 'before';
                    const showInsertAfter =
                      !isMobile &&
                      draggingEntryId &&
                      draggingEntryId !== entry.id &&
                      dragOverSectionId === section.id &&
                      dragOverCardId === entry.id &&
                      dragOverPos === 'after';

                    return (
                      <div key={entry.id} className="relative">
                        {showInsertBefore && (
                          <div
                            aria-hidden="true"
                            className="absolute -top-1.5 right-1 left-1 z-20 h-[2px] rounded-full"
                            style={{ backgroundColor: 'var(--label)' }}
                          />
                        )}
                      <article
                        draggable={!isMobile}
                        data-testid={`kanban-card-${entry.id}`}
                        onDragStart={(e) => handleDragStart(e, entry.id, section.id)}
                        onDragEnd={handleDragEnd}
                        onDragOver={(e) => {
                          if (isMobile || !draggingEntryId || draggingEntryId === entry.id) return;
                          e.preventDefault();
                          const rect = e.currentTarget.getBoundingClientRect();
                          const pos = e.clientY < rect.top + rect.height / 2 ? 'before' : 'after';
                          setDragOverSectionId(section.id);
                          setDragOverCardId(entry.id);
                          setDragOverPos(pos);
                        }}
                        onClick={() => onOpenEntry(entry.id)}
                        className="tv-glass-panel group relative flex min-h-[82px] items-center gap-3 rounded-[12px] p-2 transition-all hover:scale-[1.01] cursor-pointer"
                        style={{
                          opacity: isDragging ? 0.45 : 1,
                          contentVisibility: 'auto',
                          containIntrinsicSize: 'auto 82px',
                          contain: 'layout paint',
                        }}
                      >
                        {/* Left: 46x66px (aspect 2:3) Portrait Poster Thumbnail */}
                        <div
                          className="h-[66px] w-[46px] shrink-0 overflow-hidden rounded-[8px]"
                          style={{
                            backgroundColor: '#242426',
                            boxShadow: '0 0 0 1px var(--hairline)',
                          }}
                        >
                          <CoverArt
                            entry={entry}
                            monogramSize="sm"
                            size="xs"
                            eager={false}
                            objectPosition="top"
                          />
                        </div>

                        {/* Middle: Balanced 2-Line Stack */}
                        <div className="flex min-w-0 flex-1 flex-col justify-center gap-1.5 pr-1">
                          <h3
                            className="line-clamp-2 text-[13.5px] leading-snug font-semibold"
                            style={{ color: 'var(--label)' }}
                          >
                            {entry.title}
                          </h3>

                          {(progressText || showRating || missingCover) && (
                            <div className="flex flex-wrap items-center gap-1.5 overflow-hidden">
                              {progressText && (
                                <span
                                  className="tabular-nums truncate rounded px-1.5 py-0.5 text-[10.5px] font-medium"
                                  style={{
                                    backgroundColor: 'var(--surface)',
                                    color: 'var(--label-2)',
                                  }}
                                >
                                  {progressText}
                                </span>
                              )}
                              {showRating && (
                                <span
                                  className="truncate rounded px-1.5 py-0.5 text-[10.5px] font-medium"
                                  style={{
                                    backgroundColor: 'var(--surface)',
                                    color: 'var(--label-2)',
                                  }}
                                >
                                  {entry.rating}
                                </span>
                              )}
                              {missingCover && (
                                <span
                                  className="truncate text-[10.5px] font-medium"
                                  style={{ color: 'var(--label-3)' }}
                                >
                                  No cover
                                </span>
                              )}
                            </div>
                          )}
                        </div>

                        {/* Right: Top-aligned Compact Move Menu Button */}
                        <button
                          type="button"
                          data-testid={`kanban-move-btn-${entry.id}`}
                          aria-label={`Move ${entry.title} to section`}
                          title="Move to section"
                          onClick={(e) => {
                            e.stopPropagation();
                            setMoveMenuEntry({
                              entry,
                              currentSectionId: section.id,
                            });
                          }}
                          className="flex h-9 w-9 shrink-0 self-start items-center justify-center rounded-[8px] opacity-75 transition-opacity hover:bg-black/10 dark:hover:bg-white/10 md:h-7 md:w-7 md:opacity-45 md:group-hover:opacity-100 cursor-pointer"
                          style={{ color: 'var(--label-2)' }}
                        >
                          <ArrowLeftRight className="h-3.5 w-3.5" />
                        </button>
                      </article>
                        {showInsertAfter && (
                          <div
                            aria-hidden="true"
                            className="absolute right-1 -bottom-1.5 left-1 z-20 h-[2px] rounded-full"
                            style={{ backgroundColor: 'var(--label)' }}
                          />
                        )}
                      </div>
                    );
                  })
                )}
              </div>
            </section>
          );
        })}
      </div>

      {/* Frosted Monochrome Move-to-Section Menu (Bottom Sheet on Phone, Modal/Popover on Desktop) */}
      {moveMenuEntry && (
        <div
          className="fixed inset-0 z-[70] flex items-end justify-center p-0 md:items-center md:p-4"
          role="dialog"
          aria-modal="true"
          aria-label={`Move ${moveMenuEntry.entry.title}`}
          data-testid="kanban-move-sheet"
        >
          <button
            type="button"
            aria-label="Close move menu"
            onClick={() => setMoveMenuEntry(null)}
            className="fixed inset-0 backdrop-blur-[8px]"
            style={{ backgroundColor: 'var(--backdrop)' }}
          />
          <div
            className="tv-vibrancy-strong animate-tv-modal relative z-10 w-full rounded-t-[20px] p-4 pb-6 md:max-w-[320px] md:rounded-[18px] md:pb-4"
            style={{
              boxShadow:
                'var(--shadow-modal), inset 0 0 0 1px var(--hairline-strong)',
            }}
          >
            <div className="mb-3 flex items-start justify-between gap-2">
              <div className="min-w-0">
                <p
                  className="text-[11px] font-semibold uppercase tracking-[0.06em]"
                  style={{ color: 'var(--label-3)' }}
                >
                  Move to section
                </p>
                <p
                  className="truncate text-[14px] font-semibold"
                  style={{ color: 'var(--label)' }}
                >
                  {moveMenuEntry.entry.title}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setMoveMenuEntry(null)}
                aria-label="Close"
                className="tv-btn-glass flex h-7 w-7 shrink-0 items-center justify-center rounded-full cursor-pointer"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>

            {/* Mobile / Quick Intra-Column Reorder Pills */}
            <div className="mb-3 grid grid-cols-3 gap-1.5">
              {(
                [
                  { id: 'top', label: 'Top' },
                  { id: 'up', label: 'Up' },
                  { id: 'down', label: 'Down' },
                ] as const
              ).map((act) => (
                <button
                  key={act.id}
                  type="button"
                  data-testid={`kanban-reorder-${act.id}`}
                  onClick={() => handleMoveWithinSheet(act.id)}
                  className="rounded-full py-1.5 text-[12px] font-semibold transition-colors hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer"
                  style={{
                    backgroundColor: 'var(--surface-2)',
                    color: 'var(--label)',
                    boxShadow: 'inset 0 0 0 1px var(--hairline)',
                  }}
                >
                  {act.label}
                </button>
              ))}
            </div>

            <div className="space-y-1">
              {sections.map((s) => {
                const isCurrent = s.id === moveMenuEntry.currentSectionId;
                return (
                  <button
                    key={s.id}
                    type="button"
                    onClick={() => {
                      if (!isCurrent) {
                        onMoveEntryToSection(moveMenuEntry.entry.id, s.id);
                      }
                      setMoveMenuEntry(null);
                    }}
                    className="flex w-full items-center justify-between gap-3 rounded-[10px] px-3 py-2.5 text-left text-[13.5px] font-medium transition-colors hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer"
                    style={{
                      backgroundColor: isCurrent
                        ? 'var(--surface-2)'
                        : 'transparent',
                      color: 'var(--label)',
                    }}
                  >
                    <span className="flex items-center gap-2.5">
                      <span style={{ color: 'var(--label-2)' }}>
                        <SectionIcon icon={s.icon} className="h-4 w-4" />
                      </span>
                      <span>{formatSectionName(s.name)}</span>
                    </span>
                    {isCurrent && (
                      <Check
                        className="h-4 w-4"
                        style={{ color: 'var(--label)' }}
                      />
                    )}
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
