import React, { useEffect, useMemo, useRef, useState } from 'react';
import { MonochromeSelect } from './MonochromeSelect';
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  BookOpen,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Columns3,
  Database,
  Download,
  Edit3,
  Film,
  GripVertical,
  Loader2,
  Palette,
  Play,
  Plus,
  RotateCcw,
  Search,
  Sparkles,
  Trash2,
  Tv,
  Upload,
  X,
} from 'lucide-react';
import { apiClient } from '../services/api';
import { formatDateTime } from '../utils/formatDate';
import {
  formatSectionName,
  getCategorySections,
  getEffectiveSectionId,
  storageService,
  validateImportedState,
} from '../services/storage';
import {
  CATEGORY_LABELS,
  type CategorySection,
  type HiggsWatchState,
  type IconKey,
  type MainCategory,
  type QuickStatusSlot,
  type SwatchKey,
  type ThemePreference,
  type UserPreferences,
} from '../types/media';
import {
  SectionIcon,
  VisualIconPicker,
} from './AppleIcons';
import { AutomatedBackupsCard } from './AutomatedBackupsCard';
import { BulkAddByNamesCard } from './BulkAddByNamesCard';
import { PlaybackSourcesCard } from './PlaybackSourcesCard';
import { SuwayomiSettingsCard } from './SuwayomiSettingsCard';
import { ConfirmDialog } from './ConfirmDialog';
import { MetadataScannerCard } from './MetadataScannerCard';
import { SegmentedControl } from './SegmentedControl';

const LAST_EXPORTED_KEY = 'higgswatch_last_exported_at';

export type SettingsTab = 'general' | 'library' | 'metadata' | 'playback' | 'data';

interface SettingsViewProps {
  state: HiggsWatchState;
  themePreference: ThemePreference;
  userPrefs: UserPreferences;
  lastExportedAt?: string | null;
  initialTab?: SettingsTab;
  initialCategory?: MainCategory;
  onChangeTheme: (pref: ThemePreference) => void;
  onChangeUserPrefs: (patch: Partial<UserPreferences>) => void;
  onExportJson?: () => Promise<void> | void;
  onNavigateCategory: (category: MainCategory) => void;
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
  onAddSubcategory: (category: MainCategory, name: string) => void;
  onRenameSubcategory: (
    category: MainCategory,
    oldName: string,
    newName: string
  ) => void;
  onDeleteSubcategory: (
    category: MainCategory,
    name: string,
    reassignTo: string
  ) => void;
  onImportState: (nextState: HiggsWatchState) => void;
  onResetSeed: () => void;
  onOpenEntry?: (entryId: string) => void;
  onEntryUpdated?: (entry: HiggsWatchState['entries'][number]) => void;
  onRefreshLibrary?: () => void;
}

const SETTINGS_TABS: ReadonlyArray<{
  key: SettingsTab;
  label: string;
  keywords: string;
  icon: React.ReactNode;
}> = [
  {
    key: 'general',
    label: 'General',
    keywords: 'appearance theme dark light system home default browsing overview',
    icon: <Palette className="h-3.5 w-3.5" />,
  },
  {
    key: 'library',
    label: 'Library',
    keywords: 'sections columns subcategories labels bulk add names anime manga movies',
    icon: <Columns3 className="h-3.5 w-3.5" />,
  },
  {
    key: 'metadata',
    label: 'Metadata',
    keywords: 'scanner review queue cover banner schedule anilist mangadex tmdb',
    icon: <Sparkles className="h-3.5 w-3.5" />,
  },
  {
    key: 'playback',
    label: 'Playback & Music',
    keywords: 'youtube jellyfin suwayomi manga local library music audio bitrate local folder theater',
    icon: <Play className="h-3.5 w-3.5" />,
  },
  {
    key: 'data',
    label: 'Backup & Data',
    keywords: 'export import json backup snapshot vacuum danger zone reset clear',
    icon: <Database className="h-3.5 w-3.5" />,
  },
];

/**
 * Interactive miniature desktop preview card for Authentic macOS Appearance Picker
 */
function AppearancePreviewCard({
  mode,
  label,
  selected,
  onSelect,
}: {
  mode: ThemePreference;
  label: string;
  selected: boolean;
  onSelect: () => void;
}) {
  const renderMiniDesktop = (isDark: boolean) => (
    <div
      className="flex h-full w-full overflow-hidden"
      style={{ backgroundColor: isDark ? '#000000' : '#FFFFFF' }}
    >
      {/* Mini Sidebar */}
      <div
        className="flex w-[26%] flex-col gap-1.5 p-2"
        style={{
          backgroundColor: isDark ? '#161618' : '#F2F2F7',
          borderRight: isDark
            ? '1px solid rgba(255,255,255,0.08)'
            : '1px solid rgba(0,0,0,0.08)',
        }}
      >
        <div
          className="h-2 w-8 rounded-full"
          style={{ backgroundColor: isDark ? 'rgba(255,255,255,0.45)' : 'rgba(0,0,0,0.28)' }}
        />
        <div
          className="mt-1 h-2.5 w-full rounded-[4px]"
          style={{
            backgroundColor: isDark
              ? 'rgba(255,255,255,0.16)'
              : 'rgba(0,0,0,0.10)',
          }}
        />
        <div
          className="h-2 w-4/5 rounded-[3px]"
          style={{ backgroundColor: isDark ? 'rgba(255,255,255,0.08)' : 'rgba(0,0,0,0.08)' }}
        />
        <div
          className="h-2 w-3/4 rounded-[3px]"
          style={{ backgroundColor: isDark ? 'rgba(255,255,255,0.08)' : 'rgba(0,0,0,0.08)' }}
        />
      </div>

      {/* Mini Main Canvas */}
      <div className="flex flex-1 flex-col gap-2 p-2">
        {/* Mini Hero */}
        <div
          className="relative h-[46%] w-full overflow-hidden rounded-[6px]"
          style={{
            background: isDark
              ? 'linear-gradient(135deg, #2C2C2E 0%, #1C1C1E 60%, #09090B 100%)'
              : 'linear-gradient(135deg, #48484A 0%, #2C2C2E 65%, #1C1C1E 100%)',
          }}
        >
          <div className="absolute bottom-1.5 left-2 space-y-1">
            <div className="h-1.5 w-10 rounded-full bg-white/85" />
            <div className="h-1 w-6 rounded-full bg-white/45" />
          </div>
        </div>
        {/* Mini Shelf Row */}
        <div className="grid flex-1 grid-cols-3 gap-1.5">
          {[0, 1, 2].map((i) => (
            <div
              key={i}
              className="rounded-[4px]"
              style={{
                backgroundColor: isDark ? '#1C1C1E' : '#E8E8ED',
                border: isDark
                  ? '1px solid rgba(255,255,255,0.08)'
                  : '1px solid rgba(0,0,0,0.06)',
              }}
            />
          ))}
        </div>
      </div>
    </div>
  );

  return (
    <button
      type="button"
      role="radio"
      aria-checked={selected}
      data-testid={`theme-card-${mode}`}
      onClick={onSelect}
      className="group flex flex-col items-center gap-2 text-center cursor-pointer focus-visible:rounded-[14px]"
    >
      <div
        className="relative aspect-[16/10] w-full overflow-hidden rounded-[12px] transition-all duration-200"
        style={{
          boxShadow: selected
            ? '0 0 0 2.5px var(--cta-primary-bg), 0 8px 24px rgba(0, 0, 0, 0.22)'
            : '0 0 0 1px var(--hairline-strong)',
        }}
      >
        {mode === 'dark' && renderMiniDesktop(true)}
        {mode === 'light' && renderMiniDesktop(false)}
        {mode === 'auto' && (
          <div className="relative h-full w-full">
            <div className="absolute inset-0">{renderMiniDesktop(false)}</div>
            <div
              className="absolute inset-0"
              style={{ clipPath: 'polygon(50% 0, 100% 0, 100% 100%, 50% 100%)' }}
            >
              {renderMiniDesktop(true)}
            </div>
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-y-0 left-1/2 w-[1px] -translate-x-1/2 bg-white/40"
            />
          </div>
        )}
      </div>
      <span
        className={`text-[13px] transition-colors ${
          selected ? 'font-semibold' : 'font-medium'
        }`}
        style={{ color: selected ? 'var(--label)' : 'var(--label-2)' }}
      >
        {label}
      </span>
    </button>
  );
}

/**
 * Full macOS / iPadOS System Settings Split-Pane Workspace
 */
export function SettingsView({
  state,
  themePreference,
  userPrefs,
  lastExportedAt: lastExportedProp,
  initialTab = 'general',
  initialCategory = 'anime',
  onChangeTheme,
  onChangeUserPrefs,
  onExportJson,
  onNavigateCategory,
  onCreateSection,
  onUpdateSection,
  onReorderSections,
  onDeleteSection,
  onAddSubcategory,
  onRenameSubcategory,
  onDeleteSubcategory,
  onImportState,
  onResetSeed,
  onOpenEntry,
  onEntryUpdated,
  onRefreshLibrary,
}: SettingsViewProps) {
  const fileInputRef = useRef<HTMLInputElement>(null);

  const [activeTab, setActiveTab] = useState<SettingsTab>(initialTab);
  const [settingsQuery, setSettingsQuery] = useState('');
  const [sectionEditorOpen, setSectionEditorOpen] = useState(false);

  const filteredTabs = useMemo(() => {
    const q = settingsQuery.trim().toLowerCase();
    if (!q) return SETTINGS_TABS;
    return SETTINGS_TABS.filter(
      (t) => t.label.toLowerCase().includes(q) || t.keywords.includes(q)
    );
  }, [settingsQuery]);
  const [secCategory, setSecCategory] = useState<MainCategory>(initialCategory);
  const [subCategory, setSubCategory] = useState<MainCategory>(initialCategory);

  useEffect(() => {
    setActiveTab(initialTab);
  }, [initialTab]);

  // Embedded Section Manager State
  const [editingSecId, setEditingSecId] = useState<string | null>(null);
  const [secNameDraft, setSecNameDraft] = useState('');
  const [secIconDraft, setSecIconDraft] = useState<IconKey>('sparkles');
  const [secColorDraft, setSecColorDraft] = useState<SwatchKey>('blue');
  const [secRewatchDraft, setSecRewatchDraft] = useState(false);
  const [secError, setSecError] = useState<string | null>(null);
  const [draggingSecId, setDraggingSecId] = useState<string | null>(null);
  const [dragOverSecId, setDragOverSecId] = useState<string | null>(null);
  const [deletingSec, setDeletingSec] = useState<CategorySection | null>(null);
  const [reassignSecId, setReassignSecId] = useState('');

  // Subcategories State
  const [newSubDraft, setNewSubDraft] = useState('');
  const [subError, setSubError] = useState<string | null>(null);
  const [renamingSub, setRenamingSub] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const [deletingSub, setDeletingSub] = useState<string | null>(null);
  const [reassignSub, setReassignSub] = useState('');

  // Data & Backup State
  const [localLastExportedAt, setLocalLastExportedAt] = useState<string | null>(() => {
    try {
      return localStorage.getItem(LAST_EXPORTED_KEY);
    } catch {
      return null;
    }
  });
  const lastExportedAt =
    lastExportedProp !== undefined && lastExportedProp !== ''
      ? lastExportedProp
      : localLastExportedAt;
  const [isDragOverFile, setIsDragOverFile] = useState(false);
  const [pendingImport, setPendingImport] = useState<HiggsWatchState | null>(
    null
  );
  const [pendingFileName, setPendingFileName] = useState<string>('');
  const [importError, setImportError] = useState<string | null>(null);
  const [confirmReset, setConfirmReset] = useState(false);

  // Derived stats
  const libraryStats = useMemo(() => {
    const anime = state.entries.filter((e) => e.category === 'anime').length;
    const manga = state.entries.filter((e) => e.category === 'manga').length;
    const movie = state.entries.filter((e) => e.category === 'movie').length;
    const partsCount = state.entries.reduce((acc, e) => acc + e.parts.length, 0);
    const labelSet = new Set<string>();
    for (const e of state.entries) {
      for (const l of e.labels) labelSet.add(l);
    }
    const totalSubcategories =
      (state.subcategories.anime?.length ?? 0) +
      (state.subcategories.manga?.length ?? 0) +
      (state.subcategories.movie?.length ?? 0);
    return {
      anime,
      manga,
      movie,
      partsCount,
      uniqueLabels: labelSet.size,
      totalSubcategories,
    };
  }, [state]);

  const catSections = useMemo(
    () => getCategorySections(state, secCategory),
    [state, secCategory]
  );

  const sectionCounts = useMemo(() => {
    const map = new Map<string, number>();
    for (const entry of state.entries) {
      if (entry.category !== secCategory) continue;
      const eff = getEffectiveSectionId(entry, catSections);
      map.set(eff, (map.get(eff) ?? 0) + 1);
    }
    return map;
  }, [state.entries, secCategory, catSections]);

  const subcategories = state.subcategories[subCategory] ?? [];

  // Section Editor Helpers
  const startCreateSection = () => {
    setEditingSecId(null);
    setSecNameDraft('');
    setSecIconDraft('sparkles');
    setSecColorDraft('white');
    setSecRewatchDraft(false);
    setSecError(null);
    setSectionEditorOpen(true);
  };

  const startEditSection = (sec: CategorySection) => {
    setEditingSecId(sec.id);
    setSecNameDraft(sec.name);
    setSecIconDraft(sec.icon);
    setSecColorDraft(sec.color);
    setSecRewatchDraft(Boolean(sec.isRewatchColumn));
    setSecError(null);
    setSectionEditorOpen(true);
  };

  const handleSaveSection = (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = secNameDraft.trim();
    if (!cleaned) {
      setSecError('Section name is required.');
      return;
    }
    const duplicate = catSections.some(
      (s) =>
        s.id !== editingSecId && s.name.toLowerCase() === cleaned.toLowerCase()
    );
    if (duplicate) {
      setSecError('A section with this name already exists in this category.');
      return;
    }

    if (editingSecId) {
      onUpdateSection(editingSecId, {
        name: cleaned,
        icon: secIconDraft,
        color: secColorDraft,
        isRewatchColumn: secRewatchDraft,
      });
    } else {
      onCreateSection(secCategory, {
        name: cleaned,
        icon: secIconDraft,
        color: secColorDraft,
        isRewatchColumn: secRewatchDraft,
      });
    }
    setSectionEditorOpen(false);
    setEditingSecId(null);
    setSecNameDraft('');
    setSecError(null);
  };

  const handleDropReorderSection = (targetId: string) => {
    if (!draggingSecId || draggingSecId === targetId) {
      setDraggingSecId(null);
      setDragOverSecId(null);
      return;
    }
    const ids = catSections.map((s) => s.id);
    const fromIdx = ids.indexOf(draggingSecId);
    const toIdx = ids.indexOf(targetId);
    if (fromIdx !== -1 && toIdx !== -1) {
      ids.splice(fromIdx, 1);
      ids.splice(toIdx, 0, draggingSecId);
      onReorderSections(secCategory, ids);
    }
    setDraggingSecId(null);
    setDragOverSecId(null);
  };

  const moveSectionOrder = (sectionId: string, delta: -1 | 1) => {
    const ids = catSections.map((s) => s.id);
    const idx = ids.indexOf(sectionId);
    const nextIdx = idx + delta;
    if (idx === -1 || nextIdx < 0 || nextIdx >= ids.length) return;
    ids.splice(idx, 1);
    ids.splice(nextIdx, 0, sectionId);
    onReorderSections(secCategory, ids);
  };

  const openDeleteSectionDialog = (sec: CategorySection) => {
    const others = catSections.filter((s) => s.id !== sec.id);
    if (others.length === 0) return;
    setReassignSecId(others[0].id);
    setDeletingSec(sec);
  };

  // Subcategory Helpers
  const handleAddSubSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = newSubDraft.trim();
    if (!cleaned) return;
    if (subcategories.some((s) => s.toLowerCase() === cleaned.toLowerCase())) {
      setSubError('Subcategory already exists.');
      return;
    }
    onAddSubcategory(subCategory, cleaned);
    setNewSubDraft('');
    setSubError(null);
  };

  const handleRenameSubSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!renamingSub) return;
    const cleaned = renameDraft.trim();
    if (!cleaned) return;
    if (
      cleaned.toLowerCase() !== renamingSub.toLowerCase() &&
      subcategories.some((s) => s.toLowerCase() === cleaned.toLowerCase())
    ) {
      setSubError('Another subcategory already uses that name.');
      return;
    }
    onRenameSubcategory(subCategory, renamingSub, cleaned);
    setRenamingSub(null);
    setRenameDraft('');
    setSubError(null);
  };

  const openDeleteSub = (sub: string) => {
    const others = subcategories.filter((s) => s !== sub);
    if (others.length === 0) return;
    setReassignSub(others[0]);
    setDeletingSub(sub);
  };

  // Backup Export / Import Helpers
  const [nameExportBusy, setNameExportBusy] = useState<'anime' | 'manga' | 'movie' | 'music' | null>(null);
  const [nameExportMsg, setNameExportMsg] = useState<string | null>(null);

  const downloadPlainTextList = (names: string[], filenameSlug: string) => {
    const cleaned = names
      .map((n) => n.replace(/\r?\n/g, ' ').trim())
      .filter(Boolean);
    const content = cleaned.join('\n') + (cleaned.length > 0 ? '\n' : '');
    const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `higgswatch-${filenameSlug}-${new Date().toISOString().slice(0, 10)}.txt`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    return cleaned.length;
  };

  const handleExportNamesOnly = async (target: 'anime' | 'manga' | 'movie' | 'music') => {
    setNameExportBusy(target);
    setNameExportMsg(null);
    try {
      if (target === 'music') {
        const allNames: string[] = [];
        const pageSize = 200;
        let offset = 0;
        for (let page = 0; page < 50; page++) {
          const res = await apiClient.musicTracks(undefined, 'all', {
            limit: pageSize,
            offset,
          });
          const batch = res.tracks ?? [];
          for (const t of batch) {
            if (t.title) allNames.push(t.title);
          }
          offset += batch.length;
          if (batch.length < pageSize || (res.total !== undefined && offset >= res.total)) {
            break;
          }
        }
        const count = downloadPlainTextList(allNames, 'music-names');
        setNameExportMsg(
          count > 0
            ? `Exported ${count} Music track names.`
            : 'No Music tracks found to export.'
        );
      } else {
        const names = state.entries
          .filter((e) => e.category === target)
          .map((e) => e.title)
          .sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }));
        const slug = target === 'movie' ? 'movies-names' : `${target}-names`;
        const label = target === 'movie' ? 'Movie' : target === 'anime' ? 'Anime' : 'Manga';
        const count = downloadPlainTextList(names, slug);
        setNameExportMsg(`Exported ${count} ${label} names.`);
      }
    } catch (err) {
      setNameExportMsg(err instanceof Error ? err.message : 'Name export failed.');
    } finally {
      setNameExportBusy(null);
    }
  };

  const handleExportJson = () => {
    if (onExportJson) {
      void onExportJson();
      return;
    }
    const json = storageService.exportJson(state);
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `higgswatch-backup-${new Date().toISOString().slice(0, 10)}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);

    const stamp = new Date().toISOString();
    setLocalLastExportedAt(stamp);
    try {
      localStorage.setItem(LAST_EXPORTED_KEY, stamp);
    } catch {
      // ignore
    }
  };

  const processBackupFile = (file: File) => {
    setImportError(null);
    setPendingImport(null);
    setPendingFileName(file.name);

    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = JSON.parse(String(reader.result ?? ''));
        const validated = validateImportedState(parsed);
        setPendingImport(validated);
      } catch (err) {
        setImportError(
          err instanceof Error ? err.message : 'Invalid JSON backup file.'
        );
      }
    };
    reader.readAsText(file);
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (file) processBackupFile(file);
  };

  const handleFileDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragOverFile(false);
    const file = e.dataTransfer.files?.[0];
    if (file) processBackupFile(file);
  };

  const pendingSubCount = pendingImport
    ? (pendingImport.subcategories.anime?.length ?? 0) +
      (pendingImport.subcategories.manga?.length ?? 0) +
      (pendingImport.subcategories.movie?.length ?? 0)
    : 0;

  return (
    <div
      className="w-full px-0 md:px-6 md:py-6 lg:px-8"
      style={{
        background:
          'radial-gradient(60% 40% at 70% 0%, rgba(255, 255, 255, 0.06), transparent)',
      }}
    >
      <div
        data-testid="settings-view"
        className="settings-sheet mx-auto flex min-h-[calc(100vh-56px)] w-full max-w-[1040px] flex-1 flex-col md:min-h-[680px] md:flex-row md:overflow-hidden md:rounded-[22px]"
      >
      {/* Left macOS System Settings Sidebar (w-[228px] shrink-0) */}
      <aside
        aria-label="Settings sections"
        data-testid="settings-sidebar"
        className="w-full shrink-0 space-y-3 border-b px-4 py-4 md:w-[228px] md:border-r md:border-b-0 md:px-3.5 md:py-5"
        style={{ borderColor: 'var(--hairline)' }}
      >
        {/* Settings Search */}
        <div className="relative">
          <Search
            className="pointer-events-none absolute top-1/2 left-3 h-3.5 w-3.5 -translate-y-1/2"
            style={{ color: 'var(--label-3)' }}
          />
          <input
            type="search"
            value={settingsQuery}
            onChange={(e) => {
              const q = e.target.value;
              setSettingsQuery(q);
              const trimmed = q.trim().toLowerCase();
              if (trimmed) {
                const match = SETTINGS_TABS.find(
                  (t) => t.label.toLowerCase().includes(trimmed) || t.keywords.includes(trimmed)
                );
                if (match && match.key !== activeTab) {
                  setActiveTab(match.key);
                }
              }
            }}
            placeholder="Search settings…"
            aria-label="Search settings"
            className="h-9 w-full rounded-[10px] pr-3 pl-8 text-[13px] focus:outline-none"
            style={{
              backgroundColor: 'var(--surface-2)',
              color: 'var(--label)',
              boxShadow: 'inset 0 0 0 1px var(--hairline)',
            }}
          />
        </div>

        <div className="relative">
          <nav className="flex gap-1 overflow-x-auto pr-8 md:flex-col md:space-y-1 md:pr-0">
            {filteredTabs.map((tab) => {
              const active = activeTab === tab.key;
              return (
                <button
                  key={tab.key}
                  type="button"
                  data-testid={`settings-tab-${tab.key}`}
                  aria-current={active ? 'page' : undefined}
                  onClick={() => setActiveTab(tab.key)}
                  className={`flex shrink-0 items-center gap-2.5 rounded-[10px] px-2.5 py-2 text-left text-[13.5px] transition-colors cursor-pointer md:w-full ${
                    active ? '' : 'tv-nav-item'
                  }`}
                  style={{
                    backgroundColor: active
                      ? 'var(--sidebar-active-bg)'
                      : 'transparent',
                    color: active ? 'var(--label)' : 'var(--label-2)',
                    fontWeight: active ? 600 : 500,
                  }}
                >
                  <span
                    className="flex h-6 w-6 shrink-0 items-center justify-center rounded-[7px]"
                    style={{
                      backgroundColor: active
                        ? 'var(--cta-primary-bg)'
                        : 'var(--surface-2)',
                      color: active ? 'var(--cta-primary-fg)' : 'var(--label-2)',
                    }}
                  >
                    {tab.icon}
                  </span>
                  <span className="truncate whitespace-nowrap">{tab.label}</span>
                </button>
              );
            })}
          </nav>
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-y-0 right-0 w-10 md:hidden"
            style={{
              background: 'linear-gradient(to left, var(--bg) 0%, transparent 100%)',
            }}
          />
        </div>
      </aside>

      {/* Right Settings Detail Pane */}
      <div
        data-testid="settings-detail-pane"
        className="min-w-0 flex-1 p-5 sm:p-7 lg:p-8"
      >
        <div className="w-full space-y-8">
          {/* ========================================================== */}
          {/* TAB 1: GENERAL (APPEARANCE & BROWSING DEFAULTS)            */}
          {/* ========================================================== */}
          {activeTab === 'general' && (
            <div data-testid="settings-panel-general" className="space-y-8">
              <div>
                <h2
                  className="font-display text-[22px] font-bold tracking-tight"
                  style={{ color: 'var(--label)' }}
                >
                  General
                </h2>
                <p
                  className="mt-1 text-[13px]"
                  style={{ color: 'var(--label-2)' }}
                >
                  Appearance, browsing defaults, and library overview.
                </p>
              </div>

              {/* 1. Library Overview Strip: 3 Clickable Category Tiles */}
              <section aria-label="Library overview" className="space-y-2.5">
                <h3
                  className="px-1 text-[11.5px] font-semibold uppercase tracking-[0.06em]"
                  style={{ color: 'var(--label-2)' }}
                >
                  Library Overview
                </h3>
                <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-3">
                  {(
                    [
                      {
                        label: 'Anime',
                        value: libraryStats.anime,
                        sub: 'Jump to Anime',
                        icon: <Tv className="h-4 w-4" />,
                        onClick: () => onNavigateCategory('anime'),
                      },
                      {
                        label: 'Manga',
                        value: libraryStats.manga,
                        sub: 'Jump to Manga',
                        icon: <BookOpen className="h-4 w-4" />,
                        onClick: () => onNavigateCategory('manga'),
                      },
                      {
                        label: 'Movies',
                        value: libraryStats.movie,
                        sub: 'Jump to Movies',
                        icon: <Film className="h-4 w-4" />,
                        onClick: () => onNavigateCategory('movie'),
                      },
                    ] as const
                  ).map((tile) => (
                    <button
                      key={tile.label}
                      type="button"
                      onClick={tile.onClick}
                      className="tv-grouped-list group flex flex-col justify-between p-4 text-left transition-transform duration-150 hover:-translate-y-0.5 cursor-pointer"
                    >
                      <div className="flex items-center justify-between">
                        <span
                          className="flex h-8 w-8 items-center justify-center rounded-[9px]"
                          style={{
                            backgroundColor: 'var(--surface-2)',
                            color: 'var(--label)',
                          }}
                        >
                          {tile.icon}
                        </span>
                        <ChevronRight
                          className="h-4 w-4 opacity-50 transition-transform group-hover:translate-x-0.5"
                          style={{ color: 'var(--label-3)' }}
                        />
                      </div>
                      <div className="mt-3">
                        <p
                          className="font-display tabular-nums text-[26px] leading-none font-bold"
                          style={{ color: 'var(--label)' }}
                        >
                          {tile.value}
                        </p>
                        <p
                          className="mt-1 text-[12.5px] font-medium"
                          style={{ color: 'var(--label-2)' }}
                        >
                          {tile.label}
                        </p>
                      </div>
                    </button>
                  ))}
                </div>
              </section>

              {/* 2. Authentic macOS Visual Appearance Picker (3 Interactive Desktop Previews) */}
              <section aria-label="Appearance" className="space-y-2.5">
                <h3
                  className="px-1 text-[11.5px] font-semibold uppercase tracking-[0.06em]"
                  style={{ color: 'var(--label-2)' }}
                >
                  Appearance
                </h3>
                <div className="tv-grouped-list p-5">
                  <div
                    role="radiogroup"
                    aria-label="Theme appearance"
                    className="grid grid-cols-1 gap-5 sm:grid-cols-3"
                  >
                    <AppearancePreviewCard
                      mode="dark"
                      label="Dark"
                      selected={themePreference === 'dark'}
                      onSelect={() => onChangeTheme('dark')}
                    />
                    <AppearancePreviewCard
                      mode="light"
                      label="Light"
                      selected={themePreference === 'light'}
                      onSelect={() => onChangeTheme('light')}
                    />
                    <AppearancePreviewCard
                      mode="auto"
                      label="System"
                      selected={themePreference === 'auto'}
                      onSelect={() => onChangeTheme('auto')}
                    />
                  </div>
                </div>
              </section>

              {/* 3. Home & Browsing Preferences */}
              <section
                aria-label="Home and browsing preferences"
                className="space-y-2.5"
              >
                <h3
                  className="px-1 text-[11.5px] font-semibold uppercase tracking-[0.06em]"
                  style={{ color: 'var(--label-2)' }}
                >
                  Home & Browsing Preferences
                </h3>
                <div className="tv-grouped-list">
                  <div className="tv-grouped-row flex flex-wrap items-center justify-between gap-4 px-5 py-4">
                    <div>
                      <p
                        className="text-[14px] font-semibold"
                        style={{ color: 'var(--label)' }}
                      >
                        Default Home Quick Filter
                      </p>
                      <p
                        className="text-[12.5px]"
                        style={{ color: 'var(--label-2)' }}
                      >
                        Choose which status rail appears first when opening Home.
                      </p>
                    </div>
                    <SegmentedControl<QuickStatusSlot>
                      ariaLabel="Default Home Quick Filter"
                      size="sm"
                      value={userPrefs.defaultHomeQuickSlot}
                      onChange={(val) =>
                        onChangeUserPrefs({ defaultHomeQuickSlot: val })
                      }
                      options={[
                        { value: 'watching', label: 'Watching' },
                        { value: 'to_watch', label: 'To Watch' },
                        { value: 'rewatch', label: 'Rewatch' },
                      ]}
                    />
                  </div>
                </div>
              </section>
            </div>
          )}

          {/* ========================================================== */}
          {/* TAB 2: LIBRARY (SECTIONS, SUBCATEGORIES, BULK ADD)         */}
          {/* ========================================================== */}
          {activeTab === 'library' && (
            <div data-testid="settings-panel-library" className="space-y-8">
              <div className="flex flex-wrap items-end justify-between gap-4">
                <div>
                  <h2
                    className="font-display text-[22px] font-bold tracking-tight"
                    style={{ color: 'var(--label)' }}
                  >
                    Library
                  </h2>
                  <p
                    className="mt-1 text-[13px]"
                    style={{ color: 'var(--label-2)' }}
                  >
                    Manage sections, columns, subcategories, and bulk imports.
                  </p>
                </div>

                <SegmentedControl<MainCategory>
                  ariaLabel="Select category sections"
                  size="sm"
                  value={secCategory}
                  onChange={(cat) => {
                    setSecCategory(cat);
                    setSubCategory(cat);
                    setSectionEditorOpen(false);
                  }}
                  options={[
                    { value: 'anime', label: 'Anime' },
                    { value: 'manga', label: 'Manga' },
                    { value: 'movie', label: 'Movies' },
                  ]}
                />
              </div>

              {/* Sections & Columns List (Create/Edit opens in a glass sheet) */}
              <div className="space-y-3">
                <div className="space-y-3">
                  <div className="flex items-center justify-between px-1">
                    <span
                      className="text-[11.5px] font-semibold uppercase tracking-[0.06em]"
                      style={{ color: 'var(--label-2)' }}
                    >
                      {CATEGORY_LABELS[secCategory].plural} Sections (
                      {catSections.length})
                    </span>
                    <button
                      type="button"
                      onClick={startCreateSection}
                      className="tv-btn-primary inline-flex h-8 items-center gap-1 rounded-full px-3 text-[12px] font-semibold cursor-pointer"
                    >
                      <Plus className="h-3.5 w-3.5" />
                      <span>New Section</span>
                    </button>
                  </div>

                  <div className="tv-grouped-list">
                    {catSections.map((sec, secIdx) => {
                      const count = sectionCounts.get(sec.id) ?? 0;
                      const isEditing = editingSecId === sec.id;
                      const isDragOver = dragOverSecId === sec.id;

                      return (
                        <div
                          key={sec.id}
                          draggable
                          onDragStart={() => setDraggingSecId(sec.id)}
                          onDragEnd={() => {
                            setDraggingSecId(null);
                            setDragOverSecId(null);
                          }}
                          onDragOver={(e) => {
                            e.preventDefault();
                            setDragOverSecId(sec.id);
                          }}
                          onDrop={() => handleDropReorderSection(sec.id)}
                          className="tv-grouped-row flex items-center justify-between gap-3 px-4 py-3 transition-colors"
                          style={{
                            backgroundColor: isDragOver
                              ? 'var(--active-pill-bg)'
                              : isEditing
                              ? 'var(--sidebar-active-bg)'
                              : undefined,
                          }}
                        >
                          <div className="flex min-w-0 items-center gap-3">
                            <GripVertical
                              aria-hidden="true"
                              className="h-4 w-4 shrink-0 cursor-grab opacity-45"
                              style={{ color: 'var(--label-2)' }}
                            />
                            <span
                              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-[9px]"
                              style={{
                                backgroundColor: 'var(--surface-2)',
                                color: 'var(--label)',
                              }}
                            >
                              <SectionIcon
                                icon={sec.icon}
                                className="h-4 w-4"
                              />
                            </span>
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center gap-2">
                                <p
                                  className="truncate text-[14px] font-semibold"
                                  style={{ color: 'var(--label)' }}
                                >
                                  {formatSectionName(sec.name)}
                                </p>
                              </div>
                              <div className="mt-0.5 flex flex-wrap items-center gap-1.5">
                                <p
                                  className="tabular-nums text-[12px]"
                                  style={{ color: 'var(--label-3)' }}
                                >
                                  {count} {count === 1 ? 'entry' : 'entries'}
                                </p>
                                {sec.isRewatchColumn && (
                                  <span className="tv-capsule shrink-0 rounded-full px-2 py-0.5 text-[10px] font-semibold uppercase tracking-[0.04em]">
                                    {CATEGORY_LABELS[secCategory].quickRewatch}
                                  </span>
                                )}
                              </div>
                            </div>
                          </div>

                          <div className="flex shrink-0 items-center gap-1">
                            <button
                              type="button"
                              disabled={secIdx === 0}
                              onClick={() => moveSectionOrder(sec.id, -1)}
                              aria-label={`Move ${sec.name} up`}
                              title="Move up"
                              className="tv-nav-item flex h-8 w-8 items-center justify-center rounded-full cursor-pointer disabled:opacity-25 disabled:cursor-default"
                              style={{ color: 'var(--label-2)' }}
                            >
                              <ArrowUp className="h-3.5 w-3.5" />
                            </button>
                            <button
                              type="button"
                              disabled={secIdx === catSections.length - 1}
                              onClick={() => moveSectionOrder(sec.id, 1)}
                              aria-label={`Move ${sec.name} down`}
                              title="Move down"
                              className="tv-nav-item flex h-8 w-8 items-center justify-center rounded-full cursor-pointer disabled:opacity-25 disabled:cursor-default"
                              style={{ color: 'var(--label-2)' }}
                            >
                              <ArrowDown className="h-3.5 w-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => startEditSection(sec)}
                              aria-label={`Edit ${sec.name}`}
                              className="tv-nav-item flex h-8 w-8 items-center justify-center rounded-full cursor-pointer"
                              style={{ color: 'var(--label-2)' }}
                            >
                              <Edit3 className="h-3.5 w-3.5" />
                            </button>
                            <button
                              type="button"
                              disabled={catSections.length <= 1}
                              onClick={() => openDeleteSectionDialog(sec)}
                              aria-label={`Delete ${sec.name}`}
                              className="tv-nav-item flex h-8 w-8 items-center justify-center rounded-full cursor-pointer disabled:opacity-25 disabled:cursor-default"
                              style={{
                                color:
                                  catSections.length > 1
                                    ? 'var(--red)'
                                    : undefined,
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

                {/* Create / Edit Section Glass Sheet */}
                {sectionEditorOpen && (
                  <div
                    role="dialog"
                    aria-modal="true"
                    aria-label={editingSecId ? 'Edit Section' : 'Create Section'}
                    className="fixed inset-0 z-[80] flex items-center justify-center p-4"
                  >
                    <button
                      type="button"
                      aria-label="Close section editor"
                      onClick={() => setSectionEditorOpen(false)}
                      className="animate-tv-fade fixed inset-0 backdrop-blur-[8px]"
                      style={{ backgroundColor: 'var(--backdrop)' }}
                    />
                    <form
                      onSubmit={handleSaveSection}
                      data-testid="settings-section-editor"
                      className="tv-vibrancy-strong animate-tv-modal relative z-10 w-full max-w-[460px] space-y-5 rounded-[22px] p-6"
                      style={{ border: '1px solid var(--hairline-strong)' }}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <h3
                          className="font-display text-[17px] font-bold"
                          style={{ color: 'var(--label)' }}
                        >
                          {editingSecId ? 'Edit Section' : 'New Section'}
                        </h3>
                        <div className="flex items-center gap-2">
                          <span
                            className="inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-[12px] font-semibold"
                            style={{
                              backgroundColor: 'var(--surface-2)',
                              color: 'var(--label)',
                              border: '1px solid var(--hairline)',
                            }}
                          >
                            <span style={{ color: 'var(--label-2)' }}>
                              <SectionIcon
                                icon={secIconDraft}
                                className="h-3.5 w-3.5"
                              />
                            </span>
                            <span className="max-w-[110px] truncate">
                              {secNameDraft.trim() || 'Preview'}
                            </span>
                          </span>
                          <button
                            type="button"
                            aria-label="Close"
                            onClick={() => setSectionEditorOpen(false)}
                            className="tv-btn-icon-glass flex h-8 w-8 items-center justify-center cursor-pointer"
                          >
                            <X className="h-4 w-4" />
                          </button>
                        </div>
                      </div>

                  {secError && (
                    <p
                      role="alert"
                      className="rounded-[10px] px-3 py-2 text-[12.5px] font-medium"
                      style={{
                        backgroundColor: 'rgba(255, 69, 58, 0.14)',
                        color: 'var(--red)',
                      }}
                    >
                      {secError}
                    </p>
                  )}

                  {/* Section Name */}
                  <div className="space-y-1.5">
                    <label
                      htmlFor="settings-sec-name"
                      className="block text-[12px] font-semibold"
                      style={{ color: 'var(--label-2)' }}
                    >
                      Section Name
                    </label>
                    <input
                      id="settings-sec-name"
                      type="text"
                      value={secNameDraft}
                      onChange={(e) => {
                        setSecNameDraft(e.target.value);
                        if (secError) setSecError(null);
                      }}
                      placeholder="e.g. Seasonal Favorites"
                      className="h-10 w-full rounded-[10px] px-3 text-[13.5px] focus:outline-none"
                      style={{
                        backgroundColor: 'var(--surface-2)',
                        color: 'var(--label)',
                        border: '1px solid var(--hairline)',
                      }}
                    />
                  </div>

                  {/* Visual Icon Grid */}
                  <div className="space-y-2">
                    <span
                      className="block text-[12px] font-semibold"
                      style={{ color: 'var(--label-2)' }}
                    >
                      Icon
                    </span>
                    <VisualIconPicker
                      value={secIconDraft}
                      onChange={setSecIconDraft}
                    />
                  </div>

                  {/* Exclusive ReWatch/ReRead Column Toggle */}
                  <label className="flex items-center justify-between gap-3 pt-1 cursor-pointer">
                    <span
                      className="text-[12.5px] font-medium"
                      style={{ color: 'var(--label-2)' }}
                    >
                      Designate as {CATEGORY_LABELS[secCategory].quickRewatch}{' '}
                      column
                    </span>
                    <input
                      type="checkbox"
                      checked={secRewatchDraft}
                      onChange={(e) => setSecRewatchDraft(e.target.checked)}
                      className="h-4 w-4 accent-[#1D1D1F] dark:accent-white cursor-pointer"
                    />
                  </label>

                  {/* Save / Cancel */}
                  <div className="flex items-center justify-end gap-2 pt-1">
                    <button
                      type="button"
                      onClick={() => setSectionEditorOpen(false)}
                      className="tv-btn-glass h-9 rounded-full px-4 text-[13px] font-semibold cursor-pointer"
                    >
                      Cancel
                    </button>
                    <button
                      type="submit"
                      className="tv-btn-primary h-9 rounded-full px-5 text-[13px] font-semibold cursor-pointer"
                    >
                      {editingSecId ? 'Save Section' : 'Create Section'}
                    </button>
                  </div>
                </form>
                  </div>
                )}
              </div>

              {/* Subcategories inside Library tab */}
              <div className="space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-3 px-1">
                  <h3
                    className="text-[11.5px] font-semibold uppercase tracking-[0.06em]"
                    style={{ color: 'var(--label-2)' }}
                  >
                    {CATEGORY_LABELS[subCategory].plural} Subcategories
                  </h3>
                </div>

              {subError && (
                <p
                  role="alert"
                  className="rounded-[12px] px-4 py-2.5 text-[13px] font-medium"
                  style={{
                    backgroundColor: 'rgba(255, 69, 58, 0.14)',
                    color: 'var(--red)',
                  }}
                >
                  {subError}
                </p>
              )}

              <div className="tv-grouped-list">
                {subcategories.map((sub) => {
                  const count = state.entries.filter(
                    (e) => e.category === subCategory && e.subcategory === sub
                  ).length;

                  if (renamingSub === sub) {
                    return (
                      <form
                        key={sub}
                        onSubmit={handleRenameSubSubmit}
                        className="tv-grouped-row flex items-center gap-2 px-5 py-3"
                      >
                        <input
                          type="text"
                          autoFocus
                          value={renameDraft}
                          onChange={(e) => setRenameDraft(e.target.value)}
                          className="h-8 flex-1 bg-transparent text-[14px] focus:outline-none"
                          style={{ color: 'var(--label)' }}
                        />
                        <button
                          type="submit"
                          className="tv-btn-primary h-8 rounded-full px-3.5 text-[12px] font-semibold cursor-pointer"
                        >
                          Save
                        </button>
                        <button
                          type="button"
                          onClick={() => setRenamingSub(null)}
                          className="tv-btn-glass h-8 rounded-full px-3.5 text-[12px] cursor-pointer"
                        >
                          Cancel
                        </button>
                      </form>
                    );
                  }

                  return (
                    <div
                      key={sub}
                      className="tv-grouped-row flex items-center justify-between gap-3 px-5 py-3.5"
                    >
                      <div className="flex items-center gap-3">
                        <span
                          className="text-[14.5px] font-medium"
                          style={{ color: 'var(--label)' }}
                        >
                          {sub}
                        </span>
                        <span
                          className="tabular-nums text-[12.5px]"
                          style={{ color: 'var(--label-3)' }}
                        >
                          {count} {count === 1 ? 'entry' : 'entries'}
                        </span>
                      </div>
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => {
                            setRenamingSub(sub);
                            setRenameDraft(sub);
                            setSubError(null);
                          }}
                          aria-label={`Rename ${sub}`}
                          className="tv-nav-item flex h-8 w-8 items-center justify-center rounded-full cursor-pointer"
                          style={{ color: 'var(--label-2)' }}
                        >
                          <Edit3 className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          disabled={subcategories.length <= 1}
                          onClick={() => openDeleteSub(sub)}
                          aria-label={`Delete ${sub}`}
                          className="tv-nav-item flex h-8 w-8 items-center justify-center rounded-full cursor-pointer disabled:opacity-25 disabled:cursor-default"
                          style={{
                            color:
                              subcategories.length > 1
                                ? 'var(--red)'
                                : undefined,
                          }}
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>
                  );
                })}

                {/* Embedded + Add Subcategory Row */}
                <form
                  onSubmit={handleAddSubSubmit}
                  className="tv-grouped-row flex items-center gap-3 px-5 py-3"
                >
                  <Plus
                    className="h-4 w-4 shrink-0"
                    style={{ color: 'var(--label-2)' }}
                  />
                  <input
                    type="text"
                    value={newSubDraft}
                    onChange={(e) => {
                      setNewSubDraft(e.target.value);
                      if (subError) setSubError(null);
                    }}
                    placeholder={`Add ${CATEGORY_LABELS[subCategory].name} subcategory…`}
                    className="h-8 flex-1 bg-transparent text-[14px] focus:outline-none"
                    style={{ color: 'var(--label)' }}
                  />
                  <button
                    type="submit"
                    className="tv-btn-primary inline-flex h-8 items-center gap-1 rounded-full px-4 text-[12.5px] font-semibold cursor-pointer"
                  >
                    <span>Add</span>
                  </button>
                </form>
              </div>
              </div>

              {/* Bulk Add / Upload by Names inside Library tab */}
              <BulkAddByNamesCard
                state={state}
                onLibraryChanged={onRefreshLibrary}
              />
            </div>
          )}

          {/* ========================================================== */}
          {/* TAB 3: METADATA (SCANNER & REVIEW QUEUE)                   */}
          {/* ========================================================== */}
          {activeTab === 'metadata' && (
            <div data-testid="settings-panel-metadata" className="space-y-6">
              <div>
                <h2
                  className="font-display text-[22px] font-bold tracking-tight"
                  style={{ color: 'var(--label)' }}
                >
                  Metadata
                </h2>
                <p
                  className="mt-1 text-[13px]"
                  style={{ color: 'var(--label-2)' }}
                >
                  Automated metadata scanner, artwork refreshes, and review queue.
                </p>
              </div>
              <MetadataScannerCard
                state={state}
                onOpenEntry={onOpenEntry}
                onEntryUpdated={onEntryUpdated}
              />
            </div>
          )}

          {/* ========================================================== */}
          {/* TAB 4: PLAYBACK & MUSIC                                    */}
          {/* ========================================================== */}
          {activeTab === 'playback' && (
            <div data-testid="settings-panel-playback" className="space-y-6">
              <div>
                <h2
                  className="font-display text-[22px] font-bold tracking-tight"
                  style={{ color: 'var(--label)' }}
                >
                  Playback & Music
                </h2>
                <p
                  className="mt-1 text-[13px]"
                  style={{ color: 'var(--label-2)' }}
                >
                  Configure YouTube theater, Jellyfin streaming, and Music sources.
                </p>
              </div>
              <PlaybackSourcesCard
                preferences={userPrefs}
                onUpdatePreferences={onChangeUserPrefs}
                onLibraryChanged={onRefreshLibrary}
              />
              <SuwayomiSettingsCard
                entries={state.entries}
                onLibraryChanged={onRefreshLibrary}
                onEntryUpdated={onEntryUpdated}
                onOpenEntry={onOpenEntry}
              />
            </div>
          )}

          {/* ========================================================== */}
          {/* TAB 5: BACKUP & DATA                                       */}
          {/* ========================================================== */}
          {activeTab === 'data' && (
            <div data-testid="settings-panel-data" className="space-y-6">
              <div>
                <h2
                  className="font-display text-[22px] font-bold tracking-tight"
                  style={{ color: 'var(--label)' }}
                >
                  Backup & Data
                </h2>
                <p
                  className="mt-1 text-[13px]"
                  style={{ color: 'var(--label-2)' }}
                >
                  Export, restore, schedule snapshots, or reset your local HiggsWatch ledger.
                </p>
              </div>

              {/* 1. Export Library Card */}
              <div className="tv-grouped-list p-5">
                <div className="flex flex-wrap items-center justify-between gap-4">
                  <div className="space-y-1">
                    <h3
                      className="text-[15px] font-semibold"
                      style={{ color: 'var(--label)' }}
                    >
                      Export Library
                    </h3>
                    <p
                      className="tabular-nums text-[13px]"
                      style={{ color: 'var(--label-2)' }}
                    >
                      {state.entries.length} entries · {state.sections.length}{' '}
                      sections · {libraryStats.totalSubcategories} subcategories
                    </p>
                    <p
                      className="text-[12px]"
                      style={{ color: 'var(--label-3)' }}
                    >
                      {lastExportedAt
                        ? `Last exported ${formatDateTime(lastExportedAt)}`
                        : 'Never exported on this device'}
                    </p>
                  </div>

                  <button
                    type="button"
                    onClick={handleExportJson}
                    data-testid="export-json-btn"
                    className="tv-btn-primary inline-flex h-10 shrink-0 items-center gap-2 rounded-full px-5 text-[13.5px] font-semibold cursor-pointer whitespace-nowrap"
                  >
                    <Download className="h-4 w-4" />
                    <span>Export JSON</span>
                  </button>
                </div>

                {/* Names-only plain text list export */}
                <div
                  data-testid="export-names-only-section"
                  className="mt-4 space-y-3 border-t pt-4"
                  style={{ borderColor: 'var(--hairline)' }}
                >
                  <div>
                    <h4
                      className="text-[13.5px] font-semibold"
                      style={{ color: 'var(--label)' }}
                    >
                      Export Names Only (.txt)
                    </h4>
                    <p
                      className="mt-0.5 text-[12.5px]"
                      style={{ color: 'var(--label-2)' }}
                    >
                      Download a plain text file with one title per line and nothing else.
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    {(
                      [
                        { id: 'anime' as const, label: 'Anime' },
                        { id: 'manga' as const, label: 'Manga' },
                        { id: 'movie' as const, label: 'Movies' },
                        { id: 'music' as const, label: 'Music' },
                      ]
                    ).map((item) => (
                      <button
                        key={item.id}
                        type="button"
                        data-testid={`export-names-${item.id}`}
                        disabled={nameExportBusy !== null}
                        onClick={() => void handleExportNamesOnly(item.id)}
                        className="tv-btn-glass inline-flex min-h-[40px] sm:h-9 items-center gap-1.5 rounded-full px-4 text-[13px] font-semibold cursor-pointer disabled:opacity-60"
                      >
                        {nameExportBusy === item.id ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <Download className="h-3.5 w-3.5" />
                        )}
                        <span>{item.label}</span>
                      </button>
                    ))}
                  </div>
                  {nameExportMsg && (
                    <p
                      data-testid="export-names-status"
                      className="text-[12.5px] font-medium"
                      style={{ color: 'var(--label-2)' }}
                    >
                      {nameExportMsg}
                    </p>
                  )}
                </div>
              </div>

              {/* 2. Import Library Card with Drag-and-Drop .json Dropzone */}
              <div className="tv-grouped-list space-y-4 p-5">
                <div>
                  <h3
                    className="text-[15px] font-semibold"
                    style={{ color: 'var(--label)' }}
                  >
                    Import Library
                  </h3>
                  <p
                    className="mt-0.5 text-[13px]"
                    style={{ color: 'var(--label-2)' }}
                  >
                    Drop a HiggsWatch `.json` backup file below or choose a file to preview and restore.
                  </p>
                </div>

                <div
                  data-testid="import-dropzone"
                  onDragOver={(e) => {
                    e.preventDefault();
                    setIsDragOverFile(true);
                  }}
                  onDragLeave={() => setIsDragOverFile(false)}
                  onDrop={handleFileDrop}
                  className="flex flex-col items-center justify-center rounded-[14px] px-6 py-8 text-center transition-colors"
                  style={{
                    backgroundColor: isDragOverFile
                      ? 'var(--active-pill-bg)'
                      : 'var(--surface-2)',
                    border: isDragOverFile
                      ? '1.5px dashed var(--active-pill-border)'
                      : '1.5px dashed var(--hairline-strong)',
                  }}
                >
                  <Upload
                    className="h-6 w-6"
                    style={{ color: 'var(--label-2)' }}
                  />
                  <p
                    className="mt-2.5 text-[13.5px] font-medium"
                    style={{ color: 'var(--label)' }}
                  >
                    Drop your JSON backup here
                  </p>
                  <p
                    className="mt-0.5 text-[12px]"
                    style={{ color: 'var(--label-3)' }}
                  >
                    Validated before overwriting local storage
                  </p>
                  <button
                    type="button"
                    data-testid="import-json-btn"
                    onClick={() => fileInputRef.current?.click()}
                    className="tv-btn-glass mt-4 inline-flex h-9 items-center gap-1.5 rounded-full px-4 text-[13px] font-semibold cursor-pointer"
                  >
                    <span>Choose File</span>
                  </button>
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept="application/json,.json"
                    onChange={handleFileChange}
                    className="hidden"
                    aria-label="Choose JSON backup file"
                  />
                </div>

                {importError && (
                  <div
                    role="alert"
                    className="rounded-[12px] px-4 py-3 text-[13px] font-medium"
                    style={{
                      backgroundColor: 'rgba(255, 69, 58, 0.14)',
                      color: 'var(--red)',
                    }}
                  >
                    {importError}
                  </div>
                )}

                {pendingImport && (
                  <div
                    data-testid="import-preview-card"
                    className="flex flex-wrap items-center justify-between gap-4 rounded-[12px] p-4"
                    style={{
                      backgroundColor: 'rgba(48, 209, 88, 0.12)',
                      border: '1px solid rgba(48, 209, 88, 0.32)',
                    }}
                  >
                    <div className="flex items-start gap-2.5">
                      <CheckCircle2
                        className="mt-0.5 h-4 w-4 shrink-0"
                        style={{ color: 'var(--green)' }}
                      />
                      <div>
                        <p
                          className="text-[13.5px] font-semibold"
                          style={{ color: 'var(--label)' }}
                        >
                          Ready to import {pendingImport.entries.length} entries
                        </p>
                        <p
                          className="tabular-nums text-[12px]"
                          style={{ color: 'var(--label-2)' }}
                        >
                          {pendingFileName} · {pendingImport.sections.length}{' '}
                          sections · {pendingSubCount} subcategories
                        </p>
                      </div>
                    </div>

                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => setPendingImport(null)}
                        className="tv-btn-glass h-8 rounded-full px-3.5 text-[12.5px] font-semibold cursor-pointer"
                      >
                        Cancel
                      </button>
                      <button
                        type="button"
                        data-testid="confirm-import-btn"
                        onClick={() => {
                          onImportState(pendingImport);
                          setPendingImport(null);
                        }}
                        className="tv-btn-primary h-8 rounded-full px-4 text-[12.5px] font-semibold cursor-pointer"
                      >
                        Confirm Restore
                      </button>
                    </div>
                  </div>
                )}
              </div>

              {/* Automated Rotating Backups */}
              <AutomatedBackupsCard />

              {/* Danger Zone Card */}
              <div
                className="rounded-[16px] p-5"
                style={{
                  backgroundColor: 'rgba(255, 69, 58, 0.06)',
                  border: '1px solid rgba(255, 69, 58, 0.24)',
                }}
              >
                <div className="flex flex-wrap items-center justify-between gap-4">
                  <div className="flex items-start gap-3">
                    <AlertTriangle
                      className="mt-0.5 h-5 w-5 shrink-0"
                      style={{ color: 'var(--red)' }}
                    />
                    <div>
                      <h3
                        className="text-[15px] font-semibold"
                        style={{ color: 'var(--red)' }}
                      >
                        Danger Zone
                      </h3>
                      <p
                        className="mt-0.5 text-[13px]"
                        style={{ color: 'var(--label-2)' }}
                      >
                        Clear your local library entries and restore the default sections and subcategories.
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => setConfirmReset(true)}
                    className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-full px-4 text-[13px] font-semibold text-white cursor-pointer whitespace-nowrap"
                    style={{ backgroundColor: 'var(--red)' }}
                  >
                    <RotateCcw className="h-3.5 w-3.5" />
                    <span>Clear Library</span>
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Confirm Delete Section with Reassignment */}
      <ConfirmDialog
        open={Boolean(deletingSec)}
        title={`Delete section “${deletingSec ? formatSectionName(deletingSec.name) : ''}”?`}
        description="Entries in this section will be reassigned to the target section you choose."
        confirmLabel="Delete Section"
        destructive
        onCancel={() => setDeletingSec(null)}
        onConfirm={() => {
          if (deletingSec && reassignSecId) {
            onDeleteSection(deletingSec.id, reassignSecId);
            if (editingSecId === deletingSec.id) startCreateSection();
          }
          setDeletingSec(null);
        }}
      >
        <div className="space-y-1.5">
          <label
            htmlFor="settings-reassign-sec"
            className="block text-[12px] font-semibold"
            style={{ color: 'var(--label-2)' }}
          >
            Reassign entries to
          </label>
          <MonochromeSelect
            id="settings-reassign-sec"
            value={reassignSecId}
            options={catSections
              .filter((s) => s.id !== deletingSec?.id)
              .map((s) => ({ value: s.id, label: s.name }))}
            onChange={setReassignSecId}
          />
        </div>
      </ConfirmDialog>

      {/* Confirm Delete Subcategory with Reassignment */}
      <ConfirmDialog
        open={Boolean(deletingSub)}
        title={`Delete subcategory “${deletingSub ?? ''}”?`}
        description="Any entries assigned to this subcategory will be moved to the replacement you select."
        confirmLabel="Delete Subcategory"
        destructive
        onCancel={() => setDeletingSub(null)}
        onConfirm={() => {
          if (deletingSub && reassignSub) {
            onDeleteSubcategory(subCategory, deletingSub, reassignSub);
          }
          setDeletingSub(null);
        }}
      >
        <div className="space-y-1.5">
          <label
            htmlFor="reassign-sub-select"
            className="block text-[12px] font-semibold"
            style={{ color: 'var(--label-2)' }}
          >
            Reassign entries to
          </label>
          <MonochromeSelect
            id="reassign-sub-select"
            value={reassignSub}
            options={subcategories
              .filter((s) => s !== deletingSub)
              .map((sub) => ({ value: sub, label: sub }))}
            onChange={setReassignSub}
          />
        </div>
      </ConfirmDialog>

      {/* Confirm Clear Library */}
      <ConfirmDialog
        open={confirmReset}
        title="Clear local library?"
        description="This removes all local entries and restores the default sections and subcategories."
        confirmLabel="Clear Library"
        destructive
        onCancel={() => setConfirmReset(false)}
        onConfirm={() => {
          setConfirmReset(false);
          onResetSeed();
        }}
      />
      </div>
    </div>
  );
}
