import { useCallback, useEffect, useMemo, useState } from 'react';
import { ChevronDown, ChevronUp, Loader2, Play, Square } from 'lucide-react';
import {
  apiClient,
  type ScannerConfig,
  type ScannerFieldConfig,
  type ScannerStatus,
} from '../services/api';
import { formatSectionName } from '../services/storage';
import type { HiggsWatchState, MediaEntry } from '../types/media';
import { ReviewQueuePanel } from './ReviewQueuePanel';
import { MonochromeSelect } from './MonochromeSelect';

interface MetadataScannerCardProps {
  state?: HiggsWatchState;
  onOpenEntry?: (entryId: string) => void;
  onEntryUpdated?: (entry: MediaEntry) => void;
}

const DEFAULT_FIELDS: ScannerFieldConfig = {
  cover: true,
  banner: true,
  parts: true,
  subcategory: true,
  labels: true,
  related: true,
};

const BATCH_OPTIONS = [10, 15, 20, 50, 0] as const;

export function MetadataScannerCard({
  state,
  onOpenEntry,
  onEntryUpdated,
}: MetadataScannerCardProps) {
  const [status, setStatus] = useState<ScannerStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Granular scan form state
  const [fields, setFields] = useState<ScannerFieldConfig>(DEFAULT_FIELDS);
  const [scopeType, setScopeType] = useState<'missing_only' | 'filter' | 'custom'>('missing_only');
  const [filterCat, setFilterCat] = useState('');
  const [filterSec, setFilterSec] = useState('');
  const [filterSub, setFilterSub] = useState('');
  const [customSearch, setCustomSearch] = useState('');
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [batchSize, setBatchSize] = useState<number>(15);
  const [showLog, setShowLog] = useState(false);
  const [showReview, setShowReview] = useState(false);
  const [reviewCount, setReviewCount] = useState(0);

  const loadStatus = useCallback(async () => {
    try {
      const s = await apiClient.scannerStatus();
      setStatus(s);
      setReviewCount(s.reviewCount ?? 0);
      if (s.config.fields) {
        setFields((prev) => (prev === DEFAULT_FIELDS ? s.config.fields! : prev));
      }
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load scanner status');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadStatus();
  }, [loadStatus]);

  // Poll ONLY while running === true.
  useEffect(() => {
    if (!status?.running) return;
    const id = window.setInterval(() => {
      void loadStatus();
    }, 1500);
    return () => window.clearInterval(id);
  }, [status?.running, loadStatus]);

  const updateConfig = async (patch: Partial<ScannerConfig>) => {
    try {
      const cfg = await apiClient.scannerUpdateConfig(patch);
      setStatus((prev) => (prev ? { ...prev, config: cfg } : prev));
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save scanner config');
    }
  };

  const handleRunGranular = async () => {
    try {
      const s = await apiClient.scannerRunRequest({
        fields,
        scope: {
          type: scopeType,
          category: scopeType === 'filter' ? filterCat : undefined,
          sectionId: scopeType === 'filter' ? filterSec : undefined,
          subcategoryId: scopeType === 'filter' ? filterSub : undefined,
          mediaIds: scopeType === 'custom' ? selectedIds : undefined,
        },
        batchSize,
        forceOverwriteManual: Boolean(status?.config.forceOverwriteManual),
      });
      setStatus(s);
      setShowLog(true);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not start scan');
    }
  };

  const handleStop = async () => {
    try {
      const s = await apiClient.scannerStop();
      setStatus(s);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not stop scan');
    }
  };

  const allEntries = state?.entries ?? [];
  const filteredCustomEntries = useMemo(() => {
    const q = customSearch.trim().toLowerCase();
    return allEntries.filter((e) => !q || e.title.toLowerCase().includes(q));
  }, [allEntries, customSearch]);

  const allFieldsChecked =
    fields.cover &&
    fields.banner &&
    fields.parts &&
    fields.subcategory &&
    fields.labels &&
    fields.related;

  const toggleAllFields = (checked: boolean) => {
    setFields({
      cover: checked,
      banner: checked,
      parts: checked,
      subcategory: checked,
      labels: checked,
      related: checked,
    });
  };

  if (loading) {
    return (
      <div className="tv-grouped-list flex items-center gap-2 p-5 text-[13px]" style={{ color: 'var(--label-2)' }}>
        <Loader2 className="h-4 w-4 animate-spin" />
        <span>Loading metadata scanner…</span>
      </div>
    );
  }

  if (!status) {
    return (
      <div
        className="tv-grouped-list flex flex-wrap items-center justify-between gap-3 p-5 text-[13px]"
        style={{ color: 'var(--label-2)' }}
      >
        <div>
          <p className="font-semibold" style={{ color: 'var(--label)' }}>
            Metadata Scanner
          </p>
          <p className="mt-0.5 text-[12px]">
            {error || 'Unable to reach HiggsWatch server.'}
          </p>
        </div>
        <button
          type="button"
          onClick={() => {
            setLoading(true);
            void loadStatus();
          }}
          className="tv-btn-glass h-8 rounded-full px-3.5 text-[12px] font-semibold cursor-pointer"
        >
          Retry
        </button>
      </div>
    );
  }

  const { config, providers, lastSummary, flaggedEntries, changeLog } = status;
  const pct =
    status.total > 0 ? Math.min(100, Math.round((status.processed / status.total) * 100)) : 0;

  return (
    <section
      data-testid="metadata-scanner-card"
      aria-label="Metadata scanner"
      className="space-y-2.5"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 px-1">
        <h3
          className="text-[11.5px] font-semibold uppercase tracking-[0.06em]"
          style={{ color: 'var(--label-2)' }}
        >
          Metadata Scanner
        </h3>
        <div className="flex items-center gap-1.5 text-[11px] font-medium" style={{ color: 'var(--label-3)' }}>
          <button
            type="button"
            data-testid="review-queue-toggle"
            onClick={() => setShowReview((v) => !v)}
            className="rounded-full px-2.5 py-0.5 font-semibold cursor-pointer"
            style={{
              backgroundColor: reviewCount > 0 ? 'var(--cta-primary-bg)' : 'var(--surface-2)',
              color: reviewCount > 0 ? 'var(--cta-primary-fg)' : 'var(--label-2)',
              boxShadow: reviewCount > 0 ? 'none' : 'inset 0 0 0 1px var(--hairline)',
            }}
          >
            Review Queue · {reviewCount}
          </button>
          <span
            className="rounded-full px-2 py-0.5"
            style={{ backgroundColor: 'var(--surface-2)', boxShadow: 'inset 0 0 0 1px var(--hairline)' }}
          >
            TMDb: {providers.tmdbConfigured ? 'Ready' : 'No Key'}
          </span>
          <span
            className="rounded-full px-2 py-0.5"
            style={{ backgroundColor: 'var(--surface-2)', boxShadow: 'inset 0 0 0 1px var(--hairline)' }}
          >
            Fanart: {providers.fanartConfigured ? 'Ready' : 'No Key'}
          </span>
        </div>
      </div>

      <div className="tv-grouped-list divide-y" style={{ borderColor: 'var(--hairline)' }}>
        {error && (
          <div className="px-5 py-3 text-[12.5px]" style={{ color: 'var(--red)' }}>
            {error}
          </div>
        )}

        {/* Inline Review Queue Drawer */}
        {showReview && (
          <div className="px-5 py-4">
            <ReviewQueuePanel
              fields={fields}
              onCountChange={setReviewCount}
              onResolved={(updated) => onEntryUpdated?.(updated)}
            />
          </div>
        )}

        {/* What to Update (Checkboxes) */}
        <div className="space-y-2.5 px-5 py-4">
          <div className="flex items-center justify-between">
            <p className="text-[13px] font-semibold" style={{ color: 'var(--label)' }}>
              What to Update
            </p>
            <label className="flex items-center gap-2 text-[12px] font-medium cursor-pointer" style={{ color: 'var(--label-2)' }}>
              <input
                type="checkbox"
                checked={allFieldsChecked}
                onChange={(e) => toggleAllFields(e.target.checked)}
                className="h-3.5 w-3.5 accent-neutral-400"
              />
              <span>Update All</span>
            </label>
          </div>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
            {(
              [
                { key: 'cover', label: 'Portrait Cover' },
                { key: 'banner', label: 'Hero Banner' },
                { key: 'parts', label: 'Seasons & Totals' },
                { key: 'subcategory', label: 'Subcategory' },
                { key: 'labels', label: 'Labels' },
                { key: 'related', label: 'Related Links' },
              ] as const
            ).map((item) => (
              <label
                key={item.key}
                className="flex items-center gap-2 rounded-[10px] px-3 py-2 text-[12.5px] cursor-pointer"
                style={{
                  backgroundColor: 'var(--surface-2)',
                  color: 'var(--label)',
                  boxShadow: 'inset 0 0 0 1px var(--hairline)',
                }}
              >
                <input
                  type="checkbox"
                  checked={fields[item.key]}
                  onChange={(e) =>
                    setFields((prev) => ({ ...prev, [item.key]: e.target.checked }))
                  }
                  className="h-3.5 w-3.5 accent-neutral-400"
                />
                <span>{item.label}</span>
              </label>
            ))}
          </div>
        </div>

        {/* Target Scope + Batch Size */}
        <div className="space-y-3 px-5 py-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div
              role="radiogroup"
              aria-label="Scan target scope"
              className="inline-flex items-center gap-0.5 rounded-full p-0.5"
              style={{ backgroundColor: 'var(--seg-track)', boxShadow: 'inset 0 0 0 1px var(--hairline)' }}
            >
              {(
                [
                  { id: 'missing_only', label: 'Missing Only' },
                  { id: 'filter', label: 'By Filter' },
                  { id: 'custom', label: 'Custom' },
                ] as const
              ).map((sc) => {
                const active = scopeType === sc.id;
                return (
                  <button
                    key={sc.id}
                    type="button"
                    role="radio"
                    aria-checked={active}
                    onClick={() => setScopeType(sc.id)}
                    className="rounded-full px-3 py-1 text-[12px] font-semibold transition-all cursor-pointer"
                    style={{
                      backgroundColor: active ? 'var(--seg-thumb)' : 'transparent',
                      color: active ? 'var(--seg-thumb-fg)' : 'var(--seg-inactive-fg)',
                    }}
                  >
                    {sc.label}
                  </button>
                );
              })}
            </div>

            <div className="flex items-center gap-1">
              <span className="mr-1 text-[11.5px] font-medium" style={{ color: 'var(--label-3)' }}>
                Batch
              </span>
              {BATCH_OPTIONS.map((sz) => {
                const active = batchSize === sz;
                return (
                  <button
                    key={sz}
                    type="button"
                    onClick={() => setBatchSize(sz)}
                    className="rounded-full px-2.5 py-1 text-[11.5px] font-semibold tabular-nums cursor-pointer"
                    style={{
                      backgroundColor: active ? 'var(--cta-primary-bg)' : 'var(--surface-2)',
                      color: active ? 'var(--cta-primary-fg)' : 'var(--label-2)',
                      boxShadow: active ? 'none' : 'inset 0 0 0 1px var(--hairline)',
                    }}
                  >
                    {sz === 0 ? 'All' : sz}
                  </button>
                );
              })}
            </div>
          </div>

          {scopeType === 'filter' && (
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
              <MonochromeSelect
                variant="compact"
                value={filterCat}
                buttonStyle={{
                  backgroundColor: 'var(--surface-2)',
                  color: 'var(--label)',
                  boxShadow: 'inset 0 0 0 1px var(--hairline)',
                }}
                options={[
                  { value: '', label: 'All Categories' },
                  { value: 'anime', label: 'Anime' },
                  { value: 'manga', label: 'Manga' },
                  { value: 'movie', label: 'Movies' },
                ]}
                onChange={setFilterCat}
              />
              <MonochromeSelect
                variant="compact"
                value={filterSec}
                buttonStyle={{
                  backgroundColor: 'var(--surface-2)',
                  color: 'var(--label)',
                  boxShadow: 'inset 0 0 0 1px var(--hairline)',
                }}
                options={[
                  { value: '', label: 'All Sections' },
                  ...(state?.sections ?? [])
                    .filter((s) => !filterCat || s.category === filterCat)
                    .map((s) => ({
                      value: s.id,
                      label: `${formatSectionName(s.name)} (${s.category})`,
                    })),
                ]}
                onChange={setFilterSec}
              />
              <input
                type="text"
                value={filterSub}
                onChange={(e) => setFilterSub(e.target.value)}
                placeholder="Subcategory (optional)"
                className="h-8 rounded-[9px] px-3 text-[12.5px]"
                style={{ backgroundColor: 'var(--surface-2)', color: 'var(--label)', boxShadow: 'inset 0 0 0 1px var(--hairline)' }}
              />
            </div>
          )}

          {scopeType === 'custom' && (
            <div className="space-y-2">
              <div className="flex flex-wrap items-center gap-2">
                <input
                  type="text"
                  value={customSearch}
                  onChange={(e) => setCustomSearch(e.target.value)}
                  placeholder="Filter entries…"
                  className="h-8 min-w-0 flex-1 rounded-[9px] px-3 text-[12.5px]"
                  style={{ backgroundColor: 'var(--surface-2)', color: 'var(--label)', boxShadow: 'inset 0 0 0 1px var(--hairline)' }}
                />
                <span className="text-[11.5px] tabular-nums" style={{ color: 'var(--label-3)' }}>
                  {selectedIds.length} selected
                </span>
                <button
                  type="button"
                  onClick={() =>
                    setSelectedIds(
                      Array.from(new Set([...selectedIds, ...filteredCustomEntries.map((e) => e.id)]))
                    )
                  }
                  className="tv-btn-glass rounded-full px-2.5 py-1 text-[11px] font-semibold cursor-pointer"
                >
                  Select Filtered
                </button>
                <button
                  type="button"
                  onClick={() => setSelectedIds([])}
                  className="tv-btn-glass rounded-full px-2.5 py-1 text-[11px] font-semibold cursor-pointer"
                >
                  Clear
                </button>
              </div>
              <div
                className="max-h-40 divide-y overflow-y-auto rounded-[10px]"
                style={{ backgroundColor: 'var(--surface-2)', borderColor: 'var(--hairline)', boxShadow: 'inset 0 0 0 1px var(--hairline)' }}
              >
                {filteredCustomEntries.slice(0, 120).map((e) => {
                  const checked = selectedIds.includes(e.id);
                  return (
                    <label
                      key={e.id}
                      className="flex items-center justify-between gap-2 px-3 py-1.5 text-[12px] cursor-pointer"
                    >
                      <span className="flex min-w-0 items-center gap-2">
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() =>
                            setSelectedIds((prev) =>
                              checked ? prev.filter((id) => id !== e.id) : [...prev, e.id]
                            )
                          }
                          className="h-3.5 w-3.5 accent-neutral-400"
                        />
                        <span className="truncate" style={{ color: 'var(--label)' }}>
                          {e.title}
                        </span>
                      </span>
                      <span className="text-[10.5px] uppercase" style={{ color: 'var(--label-3)' }}>
                        {e.category}
                      </span>
                    </label>
                  );
                })}
              </div>
            </div>
          )}

          {/* Action Bar & Progress */}
          <div className="flex flex-wrap items-center gap-2 pt-1">
            {!status.running ? (
              <button
                type="button"
                data-testid="run-scan-btn"
                onClick={() => void handleRunGranular()}
                className="tv-btn-primary inline-flex h-9 items-center gap-1.5 rounded-full px-4 text-[13px] font-semibold cursor-pointer"
              >
                <Play className="h-3.5 w-3.5 fill-current" />
                <span>Run Scan</span>
              </button>
            ) : (
              <button
                type="button"
                data-testid="scan-stop-btn"
                onClick={() => void handleStop()}
                className="tv-btn-glass inline-flex h-9 items-center gap-1.5 rounded-full px-4 text-[13px] font-semibold cursor-pointer"
              >
                <Square className="h-3.5 w-3.5 fill-current" />
                <span>Stop Scan</span>
              </button>
            )}
          </div>

          {status.providerCooldowns && Object.keys(status.providerCooldowns).length > 0 && (
            <div
              data-testid="scanner-cooldown-banner"
              className="flex flex-wrap items-center gap-2 rounded-[14px] px-3.5 py-2.5 text-[12px] backdrop-blur-md"
              style={{
                backgroundColor: 'var(--surface-2)',
                color: 'var(--label-2)',
                boxShadow: 'inset 0 0 0 1px var(--hairline-strong)',
              }}
            >
              <span className="font-semibold" style={{ color: 'var(--label)' }}>
                Rate-limit cooldown active:
              </span>
              {Object.entries(status.providerCooldowns).map(([prov, until]) => (
                <span
                  key={prov}
                  className="rounded-full px-2.5 py-0.5 text-[11px] font-semibold capitalize"
                  style={{
                    backgroundColor: 'var(--surface-3)',
                    color: 'var(--label)',
                  }}
                >
                  {prov} until {new Date(until).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                </span>
              ))}
            </div>
          )}

          {status.running && (
            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-[12px]" style={{ color: 'var(--label-2)' }}>
                <span className="truncate">
                  Scanning {status.processed} / {status.total}
                  {status.currentTitle ? ` · ${status.currentTitle}` : '…'}
                </span>
                <span className="tabular-nums">{pct}%</span>
              </div>
              <div
                className="h-1.5 w-full overflow-hidden rounded-full"
                style={{ backgroundColor: 'var(--surface-2)' }}
              >
                <div
                  className="h-full rounded-full transition-all duration-300"
                  style={{ width: `${pct}%`, backgroundColor: 'var(--label)' }}
                />
              </div>
            </div>
          )}
        </div>

        {/* Smart Routine Schedule */}
        <div className="flex flex-wrap items-center justify-between gap-4 px-5 py-4">
          <div className="space-y-0.5">
            <p className="text-[13.5px] font-semibold" style={{ color: 'var(--label)' }}>
              Smart Routine Schedule
            </p>
            <p className="text-[11.5px]" style={{ color: 'var(--label-3)' }}>
              Routine runs automatically check active sections with pinned IDs (skipping Completed & Dropped).
            </p>
          </div>
          <div
            role="radiogroup"
            aria-label="Routine scan interval"
            className="inline-flex items-center gap-0.5 rounded-full p-0.5"
            style={{ backgroundColor: 'var(--seg-track)', boxShadow: 'inset 0 0 0 1px var(--hairline)' }}
          >
            {(['off', 'daily', 'weekly'] as const).map((iv) => {
              const active = config.interval === iv;
              return (
                <button
                  key={iv}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  onClick={() =>
                    void updateConfig({ interval: iv, enabled: iv !== 'off' })
                  }
                  className="rounded-full px-3 py-1 text-[12px] font-semibold capitalize transition-all cursor-pointer"
                  style={{
                    backgroundColor: active ? 'var(--seg-thumb)' : 'transparent',
                    color: active ? 'var(--seg-thumb-fg)' : 'var(--seg-inactive-fg)',
                  }}
                >
                  {iv}
                </button>
              );
            })}
          </div>
        </div>

        {/* Toggles */}
        <div className="space-y-3 px-5 py-4">
          <label className="flex items-center justify-between gap-3 cursor-pointer">
            <div>
              <p className="text-[13.5px] font-medium" style={{ color: 'var(--label)' }}>
                Prefer Volume 1 cover on MangaDex
              </p>
              <p className="text-[12px]" style={{ color: 'var(--label-2)' }}>
                Selects Volume 1 instead of the latest volume when fetching MangaDex covers.
              </p>
            </div>
            <input
              type="checkbox"
              checked={config.mangadexPreferVol1}
              onChange={(e) =>
                void updateConfig({ mangadexPreferVol1: e.target.checked })
              }
              className="h-4 w-4 accent-neutral-400"
            />
          </label>

          <label className="flex items-center justify-between gap-3 cursor-pointer">
            <div>
              <p className="text-[13.5px] font-medium" style={{ color: 'var(--label)' }}>
                Force overwrite manual artwork
              </p>
              <p className="text-[12px]" style={{ color: 'var(--label-3)' }}>
                Protected by default. Enable only if you want scans to replace custom URLs.
              </p>
            </div>
            <input
              type="checkbox"
              checked={config.forceOverwriteManual}
              onChange={(e) =>
                void updateConfig({ forceOverwriteManual: e.target.checked })
              }
              className="h-4 w-4 accent-neutral-400"
            />
          </label>
        </div>

        {/* Last Run Stats, Change Log & Current Flagged Artwork */}
        <div className="space-y-4 px-5 py-4">
          <div className="space-y-2">
            <p
              className="text-[11px] font-semibold uppercase tracking-[0.06em]"
              style={{ color: 'var(--label-3)' }}
            >
              Last Run
            </p>
            <div className="flex flex-wrap items-center gap-2 text-[11.5px] font-semibold">
              {[
                { label: 'Updated', value: lastSummary.updated },
                { label: 'Queued in Run', value: lastSummary.queuedForReview ?? 0 },
                { label: 'Manual Protected', value: lastSummary.skippedManual },
              ].map((pill) => (
                <span
                  key={pill.label}
                  className="tabular-nums rounded-full px-2.5 py-1"
                  style={{
                    backgroundColor: 'var(--surface-2)',
                    color: 'var(--label-2)',
                    boxShadow: 'inset 0 0 0 1px var(--hairline)',
                  }}
                >
                  {pill.label}: {pill.value}
                </span>
              ))}
            </div>
          </div>

          {changeLog && changeLog.length > 0 && (
            <div>
              <button
                type="button"
                onClick={() => setShowLog((v) => !v)}
                className="inline-flex items-center gap-1 text-[11.5px] font-semibold cursor-pointer"
                style={{ color: 'var(--label-2)' }}
              >
                {showLog ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
                <span>Last Run Changes ({changeLog.length})</span>
              </button>
              {showLog && (
                <div
                  className="mt-1.5 max-h-36 space-y-1 overflow-y-auto rounded-[10px] p-2.5 font-mono text-[11px]"
                  style={{ backgroundColor: 'var(--surface-2)', color: 'var(--label-2)' }}
                >
                  {changeLog.map((line, i) => (
                    <p key={i} className="truncate">
                      {line}
                    </p>
                  ))}
                </div>
              )}
            </div>
          )}

          {(() => {
            const liveMissingCover = flaggedEntries.filter((fe) =>
              fe.flags.includes('missing_official_cover')
            ).length;
            const liveMissingBanner = flaggedEntries.filter((fe) =>
              fe.flags.includes('missing_official_banner')
            ).length;

            return (
              <div className="space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p
                    className="text-[11px] font-semibold uppercase tracking-[0.06em]"
                    style={{ color: 'var(--label-3)' }}
                  >
                    Flagged Entries ({flaggedEntries.length})
                  </p>
                  <div className="flex flex-wrap items-center gap-2 text-[11.5px] font-semibold">
                    {[
                      { label: 'Missing Cover', value: liveMissingCover },
                      { label: 'Missing Banner', value: liveMissingBanner },
                    ].map((pill) => (
                      <span
                        key={pill.label}
                        className="tabular-nums rounded-full px-2.5 py-0.5"
                        style={{
                          backgroundColor: 'var(--surface-2)',
                          color: 'var(--label-2)',
                          boxShadow: 'inset 0 0 0 1px var(--hairline)',
                        }}
                      >
                        {pill.label}: {pill.value}
                      </span>
                    ))}
                  </div>
                </div>
                {flaggedEntries.length > 0 && (
                  <div
                    className="max-h-48 divide-y overflow-y-auto rounded-[12px]"
                    style={{
                      backgroundColor: 'var(--surface-2)',
                      borderColor: 'var(--hairline)',
                      boxShadow: 'inset 0 0 0 1px var(--hairline)',
                    }}
                  >
                    {flaggedEntries.slice(0, 100).map((fe) => (
                      <button
                        key={fe.id}
                        type="button"
                        onClick={() => onOpenEntry?.(fe.id)}
                        className="flex w-full items-center justify-between gap-3 px-3.5 py-2 text-left text-[12.5px] transition-colors hover:bg-black/5 dark:hover:bg-white/5 cursor-pointer"
                      >
                        <span className="truncate font-medium" style={{ color: 'var(--label)' }}>
                          {fe.title}
                        </span>
                        <span className="shrink-0 text-[11px]" style={{ color: 'var(--label-3)' }}>
                          {fe.category.toUpperCase()} ·{' '}
                          {fe.flags.includes('missing_official_cover') ? 'no cover' : ''}
                          {fe.flags.includes('missing_official_cover') &&
                          fe.flags.includes('missing_official_banner')
                            ? ' · '
                            : ''}
                          {fe.flags.includes('missing_official_banner') ? 'no banner' : ''}
                        </span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            );
          })()}
        </div>
      </div>
    </section>
  );
}
