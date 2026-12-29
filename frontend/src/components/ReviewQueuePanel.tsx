import { useEffect, useState } from 'react';
import { Check, ChevronLeft, ChevronRight, Loader2, Search, X } from 'lucide-react';
import {
  apiClient,
  type LookupCandidate,
  type ScannerFieldConfig,
  type ScannerReviewItem,
} from '../services/api';
import { formatLookupFormat } from '../services/storage';
import type { MediaEntry } from '../types/media';

interface ReviewQueuePanelProps {
  fields: ScannerFieldConfig;
  onResolved: (updated: MediaEntry) => void;
  onCountChange?: (count: number) => void;
}

export function ReviewQueuePanel({
  fields,
  onResolved,
  onCountChange,
}: ReviewQueuePanelProps) {
  const [items, setItems] = useState<ScannerReviewItem[]>([]);
  const [index, setIndex] = useState(0);
  const [loading, setLoading] = useState(true);
  const [searchText, setSearchText] = useState('');
  const [candidates, setCandidates] = useState<LookupCandidate[]>([]);
  const [searching, setSearching] = useState(false);
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [fixTitle, setFixTitle] = useState(false);
  const [applying, setApplying] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadQueue = async () => {
    setLoading(true);
    try {
      const res = await apiClient.scannerReviewList();
      const list = res.items ?? [];
      setItems(list);
      onCountChange?.(list.length);
      setIndex(0);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load review queue');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadQueue();
  }, []);

  const current = items[index] ?? null;

  useEffect(() => {
    if (!current) {
      setSearchText('');
      setCandidates([]);
      setSelectedKey(null);
      return;
    }
    setSearchText(current.queryUsed || current.title);
    const initial = current.candidates ?? [];
    setCandidates(initial);
    setSelectedKey(initial[0] ? `${initial[0].provider}:${initial[0].id}` : null);
    setFixTitle(false);
    setError(null);
  }, [current?.mediaId]);

  const handleSearch = async () => {
    if (!current) return;
    setSearching(true);
    setError(null);
    try {
      const res = await apiClient.scannerReviewSearch(current.mediaId, searchText);
      const list = res.results ?? [];
      setCandidates(list);
      setSelectedKey(list[0] ? `${list[0].provider}:${list[0].id}` : null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Search failed');
    } finally {
      setSearching(false);
    }
  };

  const handleResolve = async () => {
    if (!current || !selectedKey) return;
    const cand = candidates.find((c) => `${c.provider}:${c.id}` === selectedKey);
    if (!cand) return;
    setApplying(true);
    setError(null);
    try {
      const updated = await apiClient.scannerReviewResolve(current.mediaId, {
        provider: cand.provider,
        externalId: cand.id,
        fixDisplayTitle: fixTitle,
        fields,
      });
      onResolved(updated);
      const next = items.filter((it) => it.mediaId !== current.mediaId);
      setItems(next);
      onCountChange?.(next.length);
      setIndex((i) => Math.min(i, Math.max(0, next.length - 1)));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not apply match');
    } finally {
      setApplying(false);
    }
  };

  const handleDismiss = async () => {
    if (!current) return;
    try {
      await apiClient.scannerReviewDismiss(current.mediaId);
      const next = items.filter((it) => it.mediaId !== current.mediaId);
      setItems(next);
      onCountChange?.(next.length);
      setIndex((i) => Math.min(i, Math.max(0, next.length - 1)));
    } catch {
      // ignore
    }
  };

  if (loading) {
    return (
      <div className="flex items-center gap-2 py-4 text-[12.5px]" style={{ color: 'var(--label-2)' }}>
        <Loader2 className="h-3.5 w-3.5 animate-spin" />
        <span>Loading review queue…</span>
      </div>
    );
  }

  if (!current) {
    return (
      <p className="py-3 text-[12.5px]" style={{ color: 'var(--label-3)' }}>
        Review queue is empty. Low-confidence matches from scans appear here.
      </p>
    );
  }

  return (
    <div
      data-testid="review-queue-panel"
      className="space-y-3 rounded-[14px] p-4"
      style={{
        backgroundColor: 'var(--surface-2)',
        boxShadow: 'inset 0 0 0 1px var(--hairline)',
      }}
    >
      {/* Header & Stepper */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <p className="text-[11px] font-semibold uppercase tracking-[0.06em]" style={{ color: 'var(--label-3)' }}>
            Item {index + 1} of {items.length} · {current.category.toUpperCase()}
          </p>
          <p className="truncate text-[14.5px] font-semibold" style={{ color: 'var(--label)' }}>
            {current.title}
          </p>
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            disabled={index <= 0}
            onClick={() => setIndex((i) => Math.max(0, i - 1))}
            className="tv-btn-glass flex h-7 w-7 items-center justify-center rounded-full cursor-pointer disabled:opacity-40"
            aria-label="Previous item"
          >
            <ChevronLeft className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            disabled={index >= items.length - 1}
            onClick={() => setIndex((i) => Math.min(items.length - 1, i + 1))}
            className="tv-btn-glass flex h-7 w-7 items-center justify-center rounded-full cursor-pointer disabled:opacity-40"
            aria-label="Next item"
          >
            <ChevronRight className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={() => void handleDismiss()}
            className="tv-btn-glass inline-flex h-7 items-center gap-1 rounded-full px-2.5 text-[11.5px] font-medium cursor-pointer"
          >
            <X className="h-3 w-3" />
            <span>Skip</span>
          </button>
        </div>
      </div>

      {/* Editable Query Bar */}
      <div className="flex items-center gap-2">
        <input
          type="text"
          value={searchText}
          onChange={(e) => setSearchText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              void handleSearch();
            }
          }}
          placeholder="Fix typo and search again…"
          className="h-9 min-w-0 flex-1 rounded-[10px] px-3 text-[13px]"
          style={{
            backgroundColor: 'var(--surface)',
            color: 'var(--label)',
            boxShadow: 'inset 0 0 0 1px var(--hairline)',
          }}
        />
        <button
          type="button"
          disabled={searching}
          onClick={() => void handleSearch()}
          className="tv-btn-glass inline-flex h-9 shrink-0 items-center gap-1.5 rounded-[10px] px-3 text-[12.5px] font-semibold cursor-pointer"
        >
          {searching ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Search className="h-3.5 w-3.5" />}
          <span>Search</span>
        </button>
      </div>

      {error && (
        <p className="text-[12px]" style={{ color: 'var(--red)' }}>
          {error}
        </p>
      )}

      {/* Top 3 Visual Candidate Cards */}
      {candidates.length === 0 ? (
        <p className="py-3 text-center text-[12.5px]" style={{ color: 'var(--label-3)' }}>
          No candidates yet — edit the title above and click Search.
        </p>
      ) : (
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
          {candidates.slice(0, 3).map((c) => {
            const key = `${c.provider}:${c.id}`;
            const selected = selectedKey === key;
            const countText =
              c.category === 'anime' && c.episodes
                ? `${c.episodes} ep`
                : c.category === 'manga' && c.chapters
                ? `${c.chapters} ch`
                : '';

            return (
              <button
                key={key}
                type="button"
                onClick={() => setSelectedKey(key)}
                className="flex items-start gap-2.5 rounded-[12px] p-2 text-left transition-all cursor-pointer"
                style={{
                  backgroundColor: 'var(--surface)',
                  boxShadow: selected
                    ? 'inset 0 0 0 1.5px var(--label)'
                    : 'inset 0 0 0 1px var(--hairline)',
                }}
              >
                <div
                  className="aspect-[2/3] w-11 shrink-0 overflow-hidden rounded-[6px]"
                  style={{ backgroundColor: '#141416' }}
                >
                  {c.coverUrl && (
                    <img
                      src={c.coverUrl}
                      alt=""
                      loading="lazy"
                      decoding="async"
                      referrerPolicy="no-referrer"
                      className="h-full w-full object-cover object-top"
                    />
                  )}
                </div>
                <div className="min-w-0 flex-1 space-y-1">
                  <p className="line-clamp-2 text-[12.5px] leading-snug font-semibold" style={{ color: 'var(--label)' }}>
                    {c.title}
                  </p>
                  <p className="text-[11px]" style={{ color: 'var(--label-3)' }}>
                    {[
                      c.provider,
                      c.year ? String(c.year) : '',
                      formatLookupFormat(c.format),
                      countText,
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </p>
                </div>
              </button>
            );
          })}
        </div>
      )}

      {/* Confirm Row */}
      <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
        <label className="flex items-center gap-2 text-[12px] cursor-pointer" style={{ color: 'var(--label-2)' }}>
          <input
            type="checkbox"
            checked={fixTitle}
            onChange={(e) => setFixTitle(e.target.checked)}
            className="h-3.5 w-3.5 accent-neutral-400"
          />
          <span>Also fix display title to match selected result</span>
        </label>

        <button
          type="button"
          data-testid="review-pin-apply-btn"
          disabled={!selectedKey || applying}
          onClick={() => void handleResolve()}
          className="tv-btn-primary inline-flex h-8 items-center gap-1.5 rounded-full px-4 text-[12.5px] font-semibold cursor-pointer disabled:opacity-50"
        >
          {applying ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Check className="h-3.5 w-3.5" />}
          <span>Pin & Apply</span>
        </button>
      </div>
    </div>
  );
}
