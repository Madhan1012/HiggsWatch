import React, { useEffect, useMemo, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  ChevronDown,
  Edit3,
  GripVertical,
  Plus,
  Trash2,
  X,
} from 'lucide-react';
import { getCategorySections, getEffectiveSectionId } from '../services/storage';
import {
  CATEGORY_LABELS,
  SWATCH_HEX_MAP,
  type CategorySection,
  type HiggsWatchState,
  type IconKey,
  type MainCategory,
  type SwatchKey,
} from '../types/media';
import {
  SectionIcon,
  VisualColorSwatchPicker,
  VisualIconPicker,
} from './AppleIcons';
import { ConfirmDialog } from './ConfirmDialog';

interface SectionManagerModalProps {
  open: boolean;
  initialCategory: MainCategory;
  state: HiggsWatchState;
  onClose: () => void;
  onCreateSection: (
    category: MainCategory,
    input: {
      name: string;
      icon: IconKey;
      color: SwatchKey;
      isRewatchColumn: boolean;
    }
  ) => void;
  onUpdateSection: (
    sectionId: string,
    patch: {
      name: string;
      icon: IconKey;
      color: SwatchKey;
      isRewatchColumn: boolean;
    }
  ) => void;
  onReorderSections: (category: MainCategory, orderedIds: string[]) => void;
  onDeleteSection: (sectionId: string, reassignTargetSectionId: string) => void;
}

export function SectionManagerModal({
  open,
  initialCategory,
  state,
  onClose,
  onCreateSection,
  onUpdateSection,
  onReorderSections,
  onDeleteSection,
}: SectionManagerModalProps) {
  const [category, setCategory] = useState<MainCategory>(initialCategory);
  // Right-hand editor panel mode: null editingId = Create new section, string = Edit section
  const [editingId, setEditingId] = useState<string | null>(null);

  // Visual picker state (strictly zero hex or raw icon-name text inputs)
  const [nameDraft, setNameDraft] = useState('');
  const [iconDraft, setIconDraft] = useState<IconKey>('sparkles');
  const [colorDraft, setColorDraft] = useState<SwatchKey>('blue');
  const [isRewatchDraft, setIsRewatchDraft] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  // Drag reorder state
  const [dragId, setDragId] = useState<string | null>(null);
  const [dragOverId, setDragOverId] = useState<string | null>(null);

  // Delete + reassign state
  const [deleteTarget, setDeleteTarget] = useState<CategorySection | null>(null);
  const [reassignId, setReassignId] = useState('');

  const resetToCreate = () => {
    setEditingId(null);
    setNameDraft('');
    setIconDraft('sparkles');
    setColorDraft('blue');
    setIsRewatchDraft(false);
    setFormError(null);
  };

  useEffect(() => {
    if (!open) return;
    setCategory(initialCategory);
    resetToCreate();
    setDeleteTarget(null);
  }, [open, initialCategory]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !deleteTarget) {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, deleteTarget, onClose]);

  const sections = useMemo(
    () => getCategorySections(state, category),
    [state, category]
  );

  const sectionCounts = useMemo(() => {
    const map = new Map<string, number>();
    for (const entry of state.entries) {
      if (entry.category !== category) continue;
      const eff = getEffectiveSectionId(entry, sections);
      map.set(eff, (map.get(eff) ?? 0) + 1);
    }
    return map;
  }, [state.entries, category, sections]);

  if (!open) return null;

  const startEdit = (sec: CategorySection) => {
    setEditingId(sec.id);
    setNameDraft(sec.name);
    setIconDraft(sec.icon);
    setColorDraft(sec.color);
    setIsRewatchDraft(Boolean(sec.isRewatchColumn));
    setFormError(null);
  };

  const handleSaveForm = (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = nameDraft.trim();
    if (!cleaned) {
      setFormError('Section name is required.');
      return;
    }
    const duplicate = sections.some(
      (s) => s.id !== editingId && s.name.toLowerCase() === cleaned.toLowerCase()
    );
    if (duplicate) {
      setFormError('A section with this name already exists.');
      return;
    }

    if (!editingId) {
      onCreateSection(category, {
        name: cleaned,
        icon: iconDraft,
        color: colorDraft,
        isRewatchColumn: isRewatchDraft,
      });
    } else {
      onUpdateSection(editingId, {
        name: cleaned,
        icon: iconDraft,
        color: colorDraft,
        isRewatchColumn: isRewatchDraft,
      });
    }
    resetToCreate();
  };

  const moveSectionBy = (id: string, delta: -1 | 1) => {
    const ids = sections.map((s) => s.id);
    const idx = ids.indexOf(id);
    const nextIdx = idx + delta;
    if (idx === -1 || nextIdx < 0 || nextIdx >= ids.length) return;
    ids.splice(idx, 1);
    ids.splice(nextIdx, 0, id);
    onReorderSections(category, ids);
  };

  const handleDropReorder = (targetId: string) => {
    if (!dragId || dragId === targetId) {
      setDragId(null);
      setDragOverId(null);
      return;
    }
    const ids = sections.map((s) => s.id);
    const fromIdx = ids.indexOf(dragId);
    const toIdx = ids.indexOf(targetId);
    if (fromIdx !== -1 && toIdx !== -1) {
      ids.splice(fromIdx, 1);
      ids.splice(toIdx, 0, dragId);
      onReorderSections(category, ids);
    }
    setDragId(null);
    setDragOverId(null);
  };

  const openDeleteConfirm = (sec: CategorySection) => {
    const candidates = sections.filter((s) => s.id !== sec.id);
    if (candidates.length === 0) return;
    const defaultTarget =
      candidates.find((s) => !s.isRewatchColumn) ?? candidates[0];
    setReassignId(defaultTarget.id);
    setDeleteTarget(sec);
  };

  const remainingForDelete = deleteTarget
    ? sections.filter((s) => s.id !== deleteTarget.id)
    : [];

  return (
    <div
      className="fixed inset-0 z-[65] flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="section-manager-title"
      data-testid="section-manager-modal"
    >
      <button
        type="button"
        aria-label="Close section manager"
        onClick={onClose}
        className="fixed inset-0 backdrop-blur-[10px]"
        style={{ backgroundColor: 'var(--backdrop)' }}
      />

      {/* 2-Column macOS Frosted Sheet (max-w-3xl) */}
      <div
        className="tv-vibrancy-strong animate-tv-modal relative z-10 flex max-h-[86vh] w-full max-w-3xl flex-col overflow-hidden rounded-[20px]"
        style={{
          boxShadow:
            'var(--shadow-modal), inset 0 0 0 1px var(--hairline-strong)',
        }}
      >
        {/* Header */}
        <div
          className="flex items-center justify-between px-6 py-4"
          style={{ borderBottom: '1px solid var(--hairline)' }}
        >
          <div>
            <h2
              id="section-manager-title"
              className="font-display text-[19px] font-bold"
              style={{ color: 'var(--label)' }}
            >
              Manage Sections
            </h2>
            <p className="text-[12.5px]" style={{ color: 'var(--label-2)' }}>
              Drag to reorder shelves or select a section to edit its icon and swatch.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close dialog"
            className="tv-btn-glass flex h-8 w-8 items-center justify-center rounded-full cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* 2-Column Split Body */}
        <div className="grid min-h-0 flex-1 grid-cols-1 overflow-y-auto md:grid-cols-12 md:overflow-hidden">
          {/* Left Column: Category Tabs + Scrollable Reorderable List */}
          <div
            className="flex min-h-0 flex-col p-5 md:col-span-6"
            style={{ borderRight: '1px solid var(--hairline)' }}
          >
            <div className="mb-4 flex items-center justify-between gap-2">
              <div
                className="inline-flex items-center gap-0.5 rounded-full p-1"
                style={{ backgroundColor: 'var(--surface-2)' }}
              >
                {(['anime', 'manga', 'movie'] as MainCategory[]).map((cat) => {
                  const active = category === cat;
                  return (
                    <button
                      key={cat}
                      type="button"
                      onClick={() => {
                        setCategory(cat);
                        resetToCreate();
                      }}
                      className="rounded-full px-3 py-1 text-[12px] font-semibold transition-colors cursor-pointer"
                      style={{
                        backgroundColor: active
                          ? 'var(--cta-primary-bg)'
                          : 'transparent',
                        color: active
                          ? 'var(--cta-primary-fg)'
                          : 'var(--label-2)',
                      }}
                    >
                      {CATEGORY_LABELS[cat].plural}
                    </button>
                  );
                })}
              </div>

              {editingId && (
                <button
                  type="button"
                  onClick={resetToCreate}
                  data-testid="new-section-btn"
                  className="tv-btn-glass inline-flex h-7 items-center gap-1 rounded-full px-2.5 text-[11.5px] font-semibold cursor-pointer"
                >
                  <Plus className="h-3 w-3" />
                  <span>New</span>
                </button>
              )}
            </div>

            <div className="flex-1 space-y-1.5 overflow-y-auto pr-1">
              {sections.map((sec, idx) => {
                const count = sectionCounts.get(sec.id) ?? 0;
                const isSelected = editingId === sec.id;
                const isOver = dragOverId === sec.id && dragId !== sec.id;
                return (
                  <div
                    key={sec.id}
                    draggable
                    onDragStart={(e) => {
                      setDragId(sec.id);
                      e.dataTransfer.effectAllowed = 'move';
                    }}
                    onDragOver={(e) => {
                      e.preventDefault();
                      setDragOverId(sec.id);
                    }}
                    onDragLeave={() =>
                      setDragOverId((prev) => (prev === sec.id ? null : prev))
                    }
                    onDrop={(e) => {
                      e.preventDefault();
                      handleDropReorder(sec.id);
                    }}
                    onDragEnd={() => {
                      setDragId(null);
                      setDragOverId(null);
                    }}
                    className="flex items-center justify-between gap-2 rounded-[12px] px-3 py-2 transition-all"
                    style={{
                      backgroundColor: isSelected
                        ? 'rgba(255, 255, 255, 0.1)'
                        : 'var(--surface)',
                      boxShadow: isOver
                        ? 'inset 0 0 0 2px var(--cta-primary-bg)'
                        : isSelected
                        ? 'inset 0 0 0 1px var(--hairline-strong)'
                        : 'inset 0 0 0 1px var(--hairline)',
                    }}
                  >
                    <button
                      type="button"
                      onClick={() => startEdit(sec)}
                      className="flex min-w-0 flex-1 items-center gap-2.5 text-left cursor-pointer"
                    >
                      <GripVertical
                        aria-hidden="true"
                        className="h-3.5 w-3.5 shrink-0 cursor-grab opacity-40"
                        style={{ color: 'var(--label-2)' }}
                      />
                      <span
                        className="flex h-7 w-7 shrink-0 items-center justify-center rounded-[8px]"
                        style={{
                          backgroundColor: 'var(--surface-2)',
                          color: SWATCH_HEX_MAP[sec.color],
                        }}
                      >
                        <SectionIcon icon={sec.icon} className="h-3.5 w-3.5" />
                      </span>
                      <div className="min-w-0">
                        <p
                          className="truncate text-[13.5px] font-semibold"
                          style={{ color: 'var(--label)' }}
                        >
                          {sec.name}
                        </p>
                        <p
                          className="tabular-nums text-[11px]"
                          style={{ color: 'var(--label-3)' }}
                        >
                          {count} {count === 1 ? 'entry' : 'entries'}
                          {sec.isRewatchColumn ? ' · ReWatch' : ''}
                        </p>
                      </div>
                    </button>

                    <div className="flex shrink-0 items-center gap-0.5">
                      <button
                        type="button"
                        disabled={idx === 0}
                        onClick={() => moveSectionBy(sec.id, -1)}
                        aria-label={`Move ${sec.name} up`}
                        className="flex h-7 w-7 items-center justify-center rounded-full transition-colors hover:bg-white/10 cursor-pointer disabled:opacity-25 disabled:cursor-default"
                        style={{ color: 'var(--label-2)' }}
                      >
                        <ArrowUp className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        disabled={idx === sections.length - 1}
                        onClick={() => moveSectionBy(sec.id, 1)}
                        aria-label={`Move ${sec.name} down`}
                        className="flex h-7 w-7 items-center justify-center rounded-full transition-colors hover:bg-white/10 cursor-pointer disabled:opacity-25 disabled:cursor-default"
                        style={{ color: 'var(--label-2)' }}
                      >
                        <ArrowDown className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => startEdit(sec)}
                        aria-label={`Edit ${sec.name}`}
                        className="flex h-7 w-7 items-center justify-center rounded-full transition-colors hover:bg-white/10 cursor-pointer"
                        style={{ color: 'var(--label-2)' }}
                      >
                        <Edit3 className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        disabled={sections.length <= 1}
                        onClick={() => openDeleteConfirm(sec)}
                        aria-label={`Delete ${sec.name}`}
                        className="flex h-7 w-7 items-center justify-center rounded-full transition-colors hover:bg-white/10 cursor-pointer disabled:opacity-25 disabled:cursor-default"
                        style={{
                          color: sections.length > 1 ? 'var(--red)' : undefined,
                        }}
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Right Column: Persistent Create / Edit Section Panel */}
          <form
            onSubmit={handleSaveForm}
            data-testid="section-editor-form"
            className="flex flex-col justify-between space-y-4 overflow-y-auto p-5 md:col-span-6"
          >
            <div className="space-y-4">
              {/* Panel Header + Live Preview Pill */}
              <div className="flex items-center justify-between gap-2">
                <span
                  className="text-[13.5px] font-semibold"
                  style={{ color: 'var(--label)' }}
                >
                  {editingId
                    ? 'Edit Section'
                    : `New ${CATEGORY_LABELS[category].name} Section`}
                </span>
                <span
                  className="inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-[12px] font-semibold"
                  style={{
                    backgroundColor: 'var(--surface-2)',
                    color: 'var(--label)',
                    boxShadow: 'inset 0 0 0 1px var(--hairline)',
                  }}
                >
                  <span style={{ color: SWATCH_HEX_MAP[colorDraft] }}>
                    <SectionIcon icon={iconDraft} className="h-3.5 w-3.5" />
                  </span>
                  <span className="max-w-[120px] truncate">
                    {nameDraft.trim() || 'Preview'}
                  </span>
                </span>
              </div>

              {formError && (
                <p
                  role="alert"
                  className="text-[12.5px] font-medium"
                  style={{ color: 'var(--red)' }}
                >
                  {formError}
                </p>
              )}

              <div className="space-y-1.5">
                <label
                  htmlFor="section-name-input"
                  className="block text-[12px] font-semibold"
                  style={{ color: 'var(--label-2)' }}
                >
                  Section Name
                </label>
                <input
                  id="section-name-input"
                  type="text"
                  value={nameDraft}
                  onChange={(e) => {
                    setNameDraft(e.target.value);
                    if (formError) setFormError(null);
                  }}
                  placeholder="e.g. Seasonal Watchlist"
                  className="h-10 w-full rounded-[11px] px-3 text-[13.5px]"
                  style={{
                    backgroundColor: 'var(--surface-2)',
                    color: 'var(--label)',
                    boxShadow: 'inset 0 0 0 1px var(--hairline)',
                  }}
                />
              </div>

              <div className="space-y-2">
                <span
                  className="block text-[12px] font-semibold"
                  style={{ color: 'var(--label-2)' }}
                >
                  Icon
                </span>
                <VisualIconPicker value={iconDraft} onChange={setIconDraft} />
              </div>

              <div className="space-y-2">
                <span
                  className="block text-[12px] font-semibold"
                  style={{ color: 'var(--label-2)' }}
                >
                  Color Swatch
                </span>
                <VisualColorSwatchPicker
                  value={colorDraft}
                  onChange={setColorDraft}
                />
              </div>

              <label
                className="flex items-center gap-2.5 pt-1 text-[12.5px] cursor-pointer"
                style={{ color: 'var(--label-2)' }}
              >
                <input
                  type="checkbox"
                  checked={isRewatchDraft}
                  onChange={(e) => setIsRewatchDraft(e.target.checked)}
                  className="h-4 w-4 accent-[#1D1D1F] dark:accent-white"
                />
                <span>
                  Exclusive {CATEGORY_LABELS[category].quickRewatch} shelf
                </span>
              </label>
            </div>

            <div
              className="flex items-center justify-end gap-2 pt-3"
              style={{ borderTop: '1px solid var(--hairline)' }}
            >
              {editingId && (
                <button
                  type="button"
                  onClick={resetToCreate}
                  className="tv-btn-glass rounded-full px-4 py-1.5 text-[13px] font-medium cursor-pointer"
                >
                  Cancel
                </button>
              )}
              <button
                type="submit"
                className="tv-btn-primary rounded-full px-5 py-1.5 text-[13px] font-semibold cursor-pointer"
              >
                {editingId ? 'Save Changes' : 'Create Section'}
              </button>
            </div>
          </form>
        </div>
      </div>

      {/* Delete Section Confirmation + Entry Reassignment */}
      <ConfirmDialog
        open={Boolean(deleteTarget)}
        title={`Delete “${deleteTarget?.name ?? ''}”?`}
        description="Choose which remaining section should receive any entries currently placed here."
        confirmLabel="Delete Section"
        destructive
        onCancel={() => setDeleteTarget(null)}
        onConfirm={() => {
          if (deleteTarget && reassignId) {
            onDeleteSection(deleteTarget.id, reassignId);
            if (editingId === deleteTarget.id) resetToCreate();
          }
          setDeleteTarget(null);
        }}
      >
        <div className="space-y-1.5">
          <label
            htmlFor="reassign-section-select"
            className="block text-[12px] font-semibold"
            style={{ color: 'var(--label-2)' }}
          >
            Reassign entries to
          </label>
          <div className="relative">
            <select
              id="reassign-section-select"
              value={reassignId}
              onChange={(e) => setReassignId(e.target.value)}
              className="h-10 w-full appearance-none rounded-[11px] pl-3 pr-8 text-[13.5px]"
              style={{
                backgroundColor: 'var(--surface-2)',
                color: 'var(--label)',
                boxShadow: 'inset 0 0 0 1px var(--hairline)',
              }}
            >
              {remainingForDelete.map((sec) => (
                <option key={sec.id} value={sec.id}>
                  {sec.name}
                </option>
              ))}
            </select>
            <ChevronDown
              aria-hidden="true"
              className="pointer-events-none absolute top-1/2 right-2.5 h-3.5 w-3.5 -translate-y-1/2"
              style={{ color: 'var(--label-3)' }}
            />
          </div>
        </div>
      </ConfirmDialog>
    </div>
  );
}
