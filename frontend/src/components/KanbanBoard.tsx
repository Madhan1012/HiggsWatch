import React, { useMemo, useState } from 'react';
import { ChevronDown, ImageOff, Plus } from 'lucide-react';
import {
  formatCardProgress,
  getActivePart,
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

interface KanbanBoardProps {
  category: MainCategory;
  sections: CategorySection[];
  entries: MediaEntry[];
  sortMode: SortMode;
  onChangeSort: (mode: SortMode) => void;
  onOpenEntry: (entryId: string) => void;
  onMoveEntryToSection: (entryId: string, targetSectionId: string) => void;
  onIncrementPart: (entryId: string, partId: string) => void;
}

/**
 * Strict monochrome Apple TV Kanban Board for Category sub-sections.
 * - One horizontal-scroll column per sub-section in configured order (including ReWatch/ReRead).
 * - Independent vertical scrolling per column so large lists (e.g. 106 Manga To Read) stay snappy.
 * - Vertical 2:3 portrait thumbnails for Manga; landscape 16:9 thumbnails for Anime & Movies.
 * - Desktop drag-and-drop between columns + compact "Move to..." select for touch/mobile users.
 */
export function KanbanBoard({
  category,
  sections,
  entries,
  sortMode,
  onChangeSort,
  onOpenEntry,
  onMoveEntryToSection,
  onIncrementPart,
}: KanbanBoardProps) {
  const [missingCoverOnly, setMissingCoverOnly] = useState(false);
  const [draggingEntryId, setDraggingEntryId] = useState<string | null>(null);
  const [dragOverSectionId, setDragOverSectionId] = useState<string | null>(null);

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

  const isManga = category === 'manga';

  const handleDragStart = (e: React.DragEvent, entryId: string) => {
    setDraggingEntryId(entryId);
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('application/x-higgswatch-entry', entryId);
  };

  const handleDragEnd = () => {
    setDraggingEntryId(null);
    setDragOverSectionId(null);
  };

  const handleDrop = (e: React.DragEvent, targetSectionId: string) => {
    e.preventDefault();
    const entryId =
      draggingEntryId ||
      e.dataTransfer.getData('application/x-higgswatch-entry');
    setDraggingEntryId(null);
    setDragOverSectionId(null);
    if (entryId) {
      onMoveEntryToSection(entryId, targetSectionId);
    }
  };

  return (
    <div data-testid={`kanban-board-${category}`} className="flex flex-col gap-4">
      {/* Compact Monochrome Kanban Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            data-testid="kanban-missing-cover-toggle"
            aria-pressed={missingCoverOnly}
            onClick={() => setMissingCoverOnly((v) => !v)}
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
        </div>

        <div className="flex items-center gap-2">
          <label
            htmlFor="kanban-sort-select"
            className="text-[12px] font-medium"
            style={{ color: 'var(--label-2)' }}
          >
            Sort
          </label>
          <div className="relative">
            <select
              id="kanban-sort-select"
              data-testid="kanban-sort-select"
              value={sortMode}
              onChange={(e) => onChangeSort(e.target.value as SortMode)}
              className="h-8 appearance-none rounded-full pl-3 pr-7 text-[12px] font-semibold cursor-pointer"
              style={{
                backgroundColor: 'var(--surface-2)',
                color: 'var(--label)',
                boxShadow: 'inset 0 0 0 1px var(--hairline)',
              }}
            >
              <option value="updated_desc">Recently Updated</option>
              <option value="title_asc">Title</option>
              <option value="rating_desc">Rating</option>
            </select>
            <ChevronDown
              aria-hidden="true"
              className="pointer-events-none absolute top-1/2 right-2 h-3.5 w-3.5 -translate-y-1/2"
              style={{ color: 'var(--label-3)' }}
            />
          </div>
        </div>
      </div>

      {/* Horizontal-scroll Kanban Columns with Independent Vertical Scroll */}
      <div className="flex gap-3.5 overflow-x-auto pb-4">
        {sections.map((section) => {
          const cards = grouped.get(section.id) ?? [];
          const isOver = dragOverSectionId === section.id;

          return (
            <section
              key={section.id}
              data-testid={`kanban-column-${section.id}`}
              aria-label={`${section.name} column`}
              onDragOver={(e) => {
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
              onDrop={(e) => handleDrop(e, section.id)}
              className="flex w-[280px] shrink-0 flex-col rounded-[16px] transition-shadow sm:w-[300px]"
              style={{
                backgroundColor: 'var(--surface)',
                boxShadow: isOver
                  ? 'inset 0 0 0 1.5px var(--label)'
                  : 'inset 0 0 0 1px var(--hairline)',
                maxHeight: 'calc(100vh - 210px)',
              }}
            >
              {/* Sticky Column Header */}
              <div
                className="sticky top-0 z-10 flex items-center justify-between gap-2 rounded-t-[16px] px-3.5 py-2.5"
                style={{
                  backgroundColor: 'var(--surface)',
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
                    {section.name}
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

              {/* Vertically Scrollable Cards List */}
              <div className="flex-1 space-y-2 overflow-y-auto p-2.5">
                {cards.length === 0 ? (
                  <p
                    className="px-2 py-6 text-center text-[12px]"
                    style={{ color: 'var(--label-3)' }}
                  >
                    {missingCoverOnly ? 'No missing covers' : 'Drop items here'}
                  </p>
                ) : (
                  cards.map((entry) => {
                    const progressText = formatCardProgress(entry, sections);
                    const activePart = getActivePart(entry);
                    const isDragging = draggingEntryId === entry.id;
                    const canIncrement =
                      entry.category !== 'movie' &&
                      activePart &&
                      (activePart.total === null ||
                        activePart.current < activePart.total);

                    return (
                      <article
                        key={entry.id}
                        draggable
                        data-testid={`kanban-card-${entry.id}`}
                        onDragStart={(e) => handleDragStart(e, entry.id)}
                        onDragEnd={handleDragEnd}
                        onClick={() => onOpenEntry(entry.id)}
                        className="group flex flex-col gap-2 rounded-[12px] p-2.5 transition-colors cursor-pointer"
                        style={{
                          backgroundColor: 'var(--surface-2)',
                          boxShadow: 'inset 0 0 0 1px var(--hairline)',
                          opacity: isDragging ? 0.5 : 1,
                        }}
                      >
                        <div className="flex items-start gap-2.5">
                          {/* Category-appropriate Cover Thumbnail */}
                          <div
                            className={`${
                              isManga
                                ? 'aspect-[2/3] w-10'
                                : 'aspect-[16/9] w-16'
                            } shrink-0 overflow-hidden rounded-[7px]`}
                            style={{
                              backgroundColor: '#141416',
                              boxShadow: '0 0 0 1px var(--hairline)',
                            }}
                          >
                            <CoverArt
                              entry={entry}
                              monogramSize="sm"
                              eager={false}
                              objectPosition={isManga ? 'top' : 'center'}
                            />
                          </div>

                          {/* Title + Meta */}
                          <div className="min-w-0 flex-1 space-y-1">
                            <h3
                              className="line-clamp-2 text-[12.5px] leading-snug font-semibold"
                              style={{ color: 'var(--label)' }}
                            >
                              {entry.title}
                            </h3>
                            <div className="flex flex-wrap items-center gap-1.5">
                              {progressText && (
                                <span
                                  className="tabular-nums rounded px-1.5 py-0.5 text-[10.5px] font-medium"
                                  style={{
                                    backgroundColor: 'var(--surface)',
                                    color: 'var(--label-2)',
                                  }}
                                >
                                  {progressText}
                                </span>
                              )}
                              {entry.rating !== 'Unrated' && (
                                <span
                                  className="rounded px-1.5 py-0.5 text-[10.5px] font-medium"
                                  style={{
                                    backgroundColor: 'var(--surface)',
                                    color: 'var(--label-2)',
                                  }}
                                >
                                  {entry.rating}
                                </span>
                              )}
                              {(!entry.coverUrl || !entry.coverUrl.trim()) && (
                                <span
                                  className="rounded px-1.5 py-0.5 text-[10px] font-medium"
                                  style={{
                                    backgroundColor: 'var(--surface)',
                                    color: 'var(--label-3)',
                                  }}
                                >
                                  No cover
                                </span>
                              )}
                            </div>
                          </div>
                        </div>

                        {/* Compact Card Action Row: Quick +1 & Touch-friendly Move to... */}
                        <div
                          className="flex items-center justify-between gap-2 pt-0.5"
                          onClick={(e) => e.stopPropagation()}
                        >
                          <div className="relative min-w-0 flex-1">
                            <select
                              aria-label={`Move ${entry.title} to section`}
                              value={section.id}
                              onChange={(e) => {
                                const nextId = e.target.value;
                                if (nextId && nextId !== section.id) {
                                  onMoveEntryToSection(entry.id, nextId);
                                }
                              }}
                              className="h-7 w-full appearance-none truncate rounded-[8px] pl-2 pr-6 text-[11px] font-medium cursor-pointer"
                              style={{
                                backgroundColor: 'var(--surface)',
                                color: 'var(--label-2)',
                                boxShadow: 'inset 0 0 0 1px var(--hairline)',
                              }}
                            >
                              {sections.map((s) => (
                                <option key={s.id} value={s.id}>
                                  Move: {s.name}
                                </option>
                              ))}
                            </select>
                            <ChevronDown
                              aria-hidden="true"
                              className="pointer-events-none absolute top-1/2 right-1.5 h-3 w-3 -translate-y-1/2"
                              style={{ color: 'var(--label-3)' }}
                            />
                          </div>

                          {canIncrement && activePart && (
                            <button
                              type="button"
                              aria-label={`Increment progress for ${entry.title}`}
                              onClick={() =>
                                onIncrementPart(entry.id, activePart.id)
                              }
                              className="inline-flex h-7 shrink-0 items-center gap-0.5 rounded-[8px] px-2 text-[11px] font-semibold cursor-pointer transition-opacity hover:opacity-85"
                              style={{
                                backgroundColor: 'var(--surface)',
                                color: 'var(--label)',
                                boxShadow: 'inset 0 0 0 1px var(--hairline)',
                              }}
                            >
                              <Plus className="h-3 w-3" />
                              <span>1</span>
                            </button>
                          )}
                        </div>
                      </article>
                    );
                  })
                )}
              </div>
            </section>
          );
        })}
      </div>
    </div>
  );
}
