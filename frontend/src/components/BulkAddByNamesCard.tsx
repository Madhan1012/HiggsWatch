import React, { useMemo, useRef, useState } from 'react';
import { Check, Loader2, Plus, Search, Square, Upload, X } from 'lucide-react';
import { apiClient, type LookupCandidate } from '../services/api';
import { formatSectionName, getCategorySections } from '../services/storage';
import type { HiggsWatchState, MainCategory, MediaPart } from '../types/media';
import { MonochromeSelect } from './MonochromeSelect';

interface BulkAddByNamesCardProps {
  state: HiggsWatchState;
  onLibraryChanged?: () => void;
}

interface BulkMatchRow {
  id: string;
  rawName: string;
  candidates: LookupCandidate[];
  selectedValue: string; // "provider:id" | "__manual__"
  checked: boolean;
  alreadyInLibrary: boolean;
  status: 'pending' | 'matched' | 'unmatched' | 'added' | 'error';
  errorMsg?: string;
}

const MAX_BATCH = 100;

function normalizeTitle(s: string): string {
  return s
    .toLowerCase()
    .replace(/['’]/g, '')
    .replace(/[^a-z0-9\u00c0-\u024f\u3040-\u30ff\u4e00-\u9fff]+/gi, ' ')
    .trim();
}

function parseNameLines(raw: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const line of raw.split(/\r?\n/)) {
    const cleaned = line
      .replace(/^\s*(?:\d+[.)\]\-:]|[-•*])\s*/, '')
      .trim();
    if (!cleaned) continue;
    const key = normalizeTitle(cleaned);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(cleaned);
    if (out.length >= MAX_BATCH) break;
  }
  return out;
}

/**
 * Bulk Add / Upload by Names (Anime, Manga, Movies) with typo-tolerant fuzzy matching,
 * duplicate detection, interactive candidate review, and rate-limit-safe paced import.
 */
export function BulkAddByNamesCard({
  state,
  onLibraryChanged,
}: BulkAddByNamesCardProps) {
  const fileRef = useRef<HTMLInputElement>(null);
  const abortRef = useRef(false);

  const [category, setCategory] = useState<MainCategory>('anime');
  const [text, setText] = useState('');
  const [rows, setRows] = useState<BulkMatchRow[]>([]);
  const [phase, setPhase] = useState<'idle' | 'matching' | 'importing'>('idle');
  const [progress, setProgress] = useState<{ done: number; total: number }>({
    done: 0,
    total: 0,
  });
  const [message, setMessage] = useState<string | null>(null);

  const sections = useMemo(
    () => getCategorySections(state, category),
    [state, category]
  );
  const defaultSectionId = useMemo(() => {
    const toWatch = sections.find((s) => s.quickSlot === 'to_watch');
    return toWatch?.id ?? sections[0]?.id ?? `${category}-to-watch`;
  }, [sections, category]);
  const [sectionId, setSectionId] = useState<string>('');
  const effectiveSectionId =
    sections.some((s) => s.id === sectionId) ? sectionId : defaultSectionId;

  const existingLookup = useMemo(() => {
    const titles = new Set<string>();
    const anilistIds = new Set<string>();
    const mangadexIds = new Set<string>();
    const tmdbIds = new Set<string>();
    for (const e of state.entries) {
      if (e.category !== category) continue;
      titles.add(normalizeTitle(e.title));
      for (const alt of e.altTitles ?? []) {
        titles.add(normalizeTitle(alt));
      }
      if (e.anilistId) anilistIds.add(String(e.anilistId));
      if (e.mangadexId) mangadexIds.add(e.mangadexId);
      if (e.tmdbId) tmdbIds.add(String(e.tmdbId));
    }
    return { titles, anilistIds, mangadexIds, tmdbIds };
  }, [state.entries, category]);

  const isCandidateInLibrary = (cand: LookupCandidate | undefined, rawName: string): boolean => {
    if (existingLookup.titles.has(normalizeTitle(rawName))) return true;
    if (!cand) return false;
    if (existingLookup.titles.has(normalizeTitle(cand.title))) return true;
    if (cand.provider === 'anilist' && existingLookup.anilistIds.has(cand.id)) return true;
    if (cand.provider === 'mangadex' && existingLookup.mangadexIds.has(cand.id)) return true;
    if (cand.provider === 'tmdb' && existingLookup.tmdbIds.has(cand.id)) return true;
    return false;
  };

  const handleUploadTxt = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const content = await file.text();
      setText(content);
      setRows([]);
      setMessage(`Loaded ${parseNameLines(content).length} names from ${file.name}.`);
    } catch {
      setMessage('Could not read text file.');
    } finally {
      e.target.value = '';
    }
  };

  const handleStop = () => {
    abortRef.current = true;
  };

  const handleFindMatches = async () => {
    const names = parseNameLines(text);
    if (names.length === 0) {
      setMessage('Paste or upload at least one title (one per line).');
      return;
    }
    abortRef.current = false;
    setPhase('matching');
    setMessage(null);
    setProgress({ done: 0, total: names.length });

    const initial: BulkMatchRow[] = names.map((rawName, idx) => ({
      id: `${idx}-${rawName}`,
      rawName,
      candidates: [],
      selectedValue: '__manual__',
      checked: false,
      alreadyInLibrary: existingLookup.titles.has(normalizeTitle(rawName)),
      status: 'pending',
    }));
    setRows(initial);

    let stoppedEarly = false;
    let rateLimited = false;

    for (let i = 0; i < names.length; i++) {
      if (abortRef.current) {
        stoppedEarly = true;
        break;
      }
      const rawName = names[i];
      try {
        const res = await apiClient.lookup(category, rawName, { fuzzy: true });
        const cands = res.results ?? [];
        const top = cands[0];
        const dup = isCandidateInLibrary(top, rawName);
        setRows((prev) =>
          prev.map((row, idx) =>
            idx !== i
              ? row
              : {
                  ...row,
                  candidates: cands,
                  selectedValue: top ? `${top.provider}:${top.id}` : '__manual__',
                  alreadyInLibrary: dup,
                  checked: !dup && Boolean(top),
                  status: top ? 'matched' : 'unmatched',
                }
          )
        );
      } catch (err) {
        const errText = err instanceof Error ? err.message : 'Lookup failed';
        const is429 = errText.includes('429') || errText.toLowerCase().includes('rate');
        setRows((prev) =>
          prev.map((row, idx) =>
            idx !== i
              ? row
              : {
                  ...row,
                  status: 'error',
                  errorMsg: errText,
                  checked: false,
                }
          )
        );
        if (is429) {
          rateLimited = true;
          break;
        }
      }
      setProgress({ done: i + 1, total: names.length });
    }

    setPhase('idle');
    if (rateLimited) {
      setMessage('Paused: provider rate limit reached. You can still import matches found so far.');
    } else if (stoppedEarly) {
      setMessage('Matching stopped. Review matches found so far below.');
    } else {
      setMessage('Matching complete. Review selections and click Add Selected.');
    }
  };

  const selectedRows = useMemo(
    () => rows.filter((r) => r.checked && r.status !== 'added'),
    [rows]
  );

  const handleImportSelected = async () => {
    if (selectedRows.length === 0) return;
    abortRef.current = false;
    setPhase('importing');
    setMessage(null);
    setProgress({ done: 0, total: selectedRows.length });

    let addedCount = 0;
    let failedCount = 0;

    for (let i = 0; i < selectedRows.length; i++) {
      if (abortRef.current) break;
      const row = selectedRows[i];
      try {
        const defaultSub =
          state.subcategories[category]?.[0] ??
          (category === 'manga' ? 'Manga' : category === 'movie' ? 'Anime' : 'Default');

        if (row.selectedValue === '__manual__') {
          await apiClient.createMedia({
            title: row.rawName,
            category,
            subcategory: defaultSub,
            sectionId: effectiveSectionId,
            isHome: false,
            isBanner: false,
            isRewatch: false,
            labels: [],
            rating: 'Unrated',
            parts:
              category === 'movie'
                ? []
                : [
                    {
                      id: `part_${Date.now()}_${i}`,
                      label: category === 'manga' ? 'Chapters' : 'Season 1',
                      current: 0,
                      total: null,
                      order: 0,
                    },
                  ],
          });
        } else {
          const [provider, extId] = row.selectedValue.split(':');
          const detail = await apiClient.lookupDetail(category, provider, extId);
          const parts: MediaPart[] =
            category === 'movie'
              ? []
              : detail.parts && detail.parts.length > 0
              ? detail.parts.map((p, pIdx) => ({
                  id: `part_${Date.now()}_${i}_${pIdx}`,
                  label: p.label,
                  current: 0,
                  total: p.total ?? null,
                  order: p.order ?? pIdx,
                }))
              : [
                  {
                    id: `part_${Date.now()}_${i}`,
                    label: category === 'manga' ? 'Chapters' : 'Season 1',
                    current: 0,
                    total: null,
                    order: 0,
                  },
                ];

          await apiClient.createMedia({
            title: detail.title || row.rawName,
            category,
            subcategory: detail.subcategory || defaultSub,
            sectionId: effectiveSectionId,
            isHome: false,
            isBanner: false,
            isRewatch: false,
            labels: detail.labels ?? [],
            rating: 'Unrated',
            coverUrl: detail.coverUrl || undefined,
            bannerUrl: detail.bannerUrl || undefined,
            coverSource: detail.coverSource || undefined,
            bannerSource: detail.bannerSource || undefined,
            synopsis: detail.synopsis || undefined,
            releaseYear: detail.year ?? null,
            altTitles: detail.altTitles && detail.altTitles.length > 0 ? detail.altTitles : undefined,
            parts,
          });
        }

        addedCount++;
        setRows((prev) =>
          prev.map((r) =>
            r.id === row.id ? { ...r, status: 'added', checked: false } : r
          )
        );
      } catch (err) {
        failedCount++;
        setRows((prev) =>
          prev.map((r) =>
            r.id === row.id
              ? {
                  ...r,
                  status: 'error',
                  errorMsg: err instanceof Error ? err.message : 'Add failed',
                }
              : r
          )
        );
      }
      setProgress({ done: i + 1, total: selectedRows.length });
    }

    setPhase('idle');
    if (addedCount > 0) {
      onLibraryChanged?.();
    }
    setMessage(
      `Added ${addedCount} ${category === 'movie' ? 'movie' : category} ${
        addedCount === 1 ? 'entry' : 'entries'
      }${failedCount > 0 ? ` · ${failedCount} failed` : ''}.`
    );
  };

  const lineCount = useMemo(() => parseNameLines(text).length, [text]);

  return (
    <div
      data-testid="bulk-add-names-card"
      className="tv-grouped-list space-y-4 p-5"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3
            className="text-[15px] font-semibold"
            style={{ color: 'var(--label)' }}
          >
            Bulk Add by Names
          </h3>
          <p
            className="mt-0.5 text-[13px]"
            style={{ color: 'var(--label-2)' }}
          >
            Paste or upload a list of titles (one per line). Fuzzy matching resolves typos and pulls official artwork &amp; metadata.
          </p>
        </div>

        <input
          ref={fileRef}
          type="file"
          accept=".txt,.csv,text/plain"
          className="hidden"
          onChange={(e) => void handleUploadTxt(e)}
        />
        <button
          type="button"
          data-testid="bulk-add-upload-btn"
          disabled={phase !== 'idle'}
          onClick={() => fileRef.current?.click()}
          className="tv-btn-glass inline-flex min-h-[40px] sm:h-9 shrink-0 items-center gap-1.5 rounded-full px-4 text-[13px] font-semibold cursor-pointer disabled:opacity-50"
        >
          <Upload className="h-3.5 w-3.5" />
          <span>Upload .txt</span>
        </button>
      </div>

      {/* Category Pills + Destination Section */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div
          className="grid w-full grid-cols-3 items-center gap-1 rounded-full p-1 sm:inline-flex sm:w-auto"
          role="group"
          aria-label="Bulk add category"
          style={{
            backgroundColor: 'var(--surface-2)',
            boxShadow: 'inset 0 0 0 1px var(--hairline)',
          }}
        >
          {(
            [
              { id: 'anime' as MainCategory, label: 'Anime' },
              { id: 'manga' as MainCategory, label: 'Manga' },
              { id: 'movie' as MainCategory, label: 'Movies' },
            ]
          ).map((opt) => {
            const active = category === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                disabled={phase !== 'idle'}
                aria-pressed={active}
                data-testid={`bulk-cat-${opt.id}`}
                onClick={() => {
                  setCategory(opt.id);
                  setRows([]);
                  setMessage(null);
                }}
                className="flex min-h-[38px] sm:h-8 items-center justify-center rounded-full px-3.5 text-[12.5px] font-semibold transition-colors cursor-pointer disabled:opacity-50"
                style={{
                  backgroundColor: active ? 'var(--cta-primary-bg)' : 'transparent',
                  color: active ? 'var(--cta-primary-fg)' : 'var(--label-2)',
                }}
              >
                {opt.label}
              </button>
            );
          })}
        </div>

        <div className="w-full sm:w-52">
          <MonochromeSelect
            value={effectiveSectionId}
            options={sections.map((s) => ({
              value: s.id,
              label: `Add to: ${formatSectionName(s.name)}`,
            }))}
            onChange={(val) => setSectionId(val)}
            ariaLabel="Destination section"
          />
        </div>
      </div>

      {/* Paste Textarea */}
      <textarea
        data-testid="bulk-names-textarea"
        rows={5}
        disabled={phase !== 'idle'}
        value={text}
        onChange={(e) => setText(e.target.value)}
        placeholder={
          category === 'anime'
            ? 'One title per line (typos ok):\nAtack on Titan\nJujutu Kaisen\nFreren'
            : category === 'manga'
            ? 'One title per line (typos ok):\nVagabond\nBerserk\nOne Peice'
            : 'One title per line (typos ok):\nYour Name\nSpirited Away\nSuzume'
        }
        className="w-full rounded-[14px] p-3.5 text-base sm:text-sm leading-relaxed focus:outline-none disabled:opacity-60"
        style={{
          backgroundColor: 'var(--surface-2)',
          color: 'var(--label)',
          boxShadow: 'inset 0 0 0 1px var(--hairline)',
        }}
      />

      {/* Action Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <span className="text-[12px] font-medium" style={{ color: 'var(--label-3)' }}>
          {phase === 'matching'
            ? `Matching ${progress.done} / ${progress.total} (rate-limit safe)…`
            : phase === 'importing'
            ? `Adding ${progress.done} / ${progress.total}…`
            : `${lineCount} ${lineCount === 1 ? 'title' : 'titles'} ready (max ${MAX_BATCH})`}
        </span>

        <div className="flex flex-wrap items-center gap-2">
          {phase !== 'idle' ? (
            <button
              type="button"
              data-testid="bulk-stop-btn"
              onClick={handleStop}
              className="tv-btn-glass inline-flex min-h-[40px] sm:h-9 items-center gap-1.5 rounded-full px-4 text-[13px] font-semibold cursor-pointer"
            >
              <Square className="h-3.5 w-3.5 fill-current" />
              <span>Stop</span>
            </button>
          ) : (
            <>
              {rows.length > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    setRows([]);
                    setMessage(null);
                  }}
                  className="tv-btn-glass inline-flex min-h-[40px] sm:h-9 items-center gap-1.5 rounded-full px-3.5 text-[12.5px] font-semibold cursor-pointer"
                >
                  <X className="h-3.5 w-3.5" />
                  <span>Clear</span>
                </button>
              )}
              <button
                type="button"
                data-testid="bulk-find-matches-btn"
                disabled={lineCount === 0}
                onClick={() => void handleFindMatches()}
                className="tv-btn-glass inline-flex min-h-[40px] sm:h-9 items-center gap-1.5 rounded-full px-4 text-[13px] font-semibold cursor-pointer disabled:opacity-45"
              >
                <Search className="h-3.5 w-3.5" />
                <span>Find Matches</span>
              </button>
              {selectedRows.length > 0 && (
                <button
                  type="button"
                  data-testid="bulk-import-selected-btn"
                  onClick={() => void handleImportSelected()}
                  className="tv-btn-primary inline-flex min-h-[40px] sm:h-9 items-center gap-1.5 rounded-full px-4 text-[13px] font-semibold cursor-pointer"
                >
                  <Plus className="h-3.5 w-3.5" />
                  <span>Add {selectedRows.length} Selected</span>
                </button>
              )}
            </>
          )}
        </div>
      </div>

      {message && (
        <p
          data-testid="bulk-add-message"
          className="text-[12.5px] font-medium"
          style={{ color: 'var(--label-2)' }}
        >
          {message}
        </p>
      )}

      {/* Match Review List */}
      {rows.length > 0 && (
        <div
          data-testid="bulk-match-list"
          className="max-h-96 space-y-2 overflow-y-auto rounded-[14px] p-3"
          style={{
            backgroundColor: 'var(--surface-2)',
            boxShadow: 'inset 0 0 0 1px var(--hairline)',
          }}
        >
          {rows.map((row) => {
            const picked = row.candidates.find(
              (c) => `${c.provider}:${c.id}` === row.selectedValue
            );
            const options = [
              ...row.candidates.map((c) => ({
                value: `${c.provider}:${c.id}`,
                label: `${c.title}${c.year ? ` (${c.year})` : ''}`,
              })),
              { value: '__manual__', label: `Add "${row.rawName}" as typed` },
            ];

            return (
              <div
                key={row.id}
                className="flex flex-col gap-2 border-t pt-2.5 first:border-t-0 first:pt-0 sm:flex-row sm:items-center sm:justify-between"
                style={{ borderColor: 'var(--hairline)' }}
              >
                <div className="flex min-w-0 flex-1 items-center gap-2.5">
                  <button
                    type="button"
                    disabled={phase !== 'idle' || row.status === 'added'}
                    aria-label={`Select ${row.rawName}`}
                    aria-pressed={row.checked}
                    onClick={() =>
                      setRows((prev) =>
                        prev.map((r) =>
                          r.id === row.id ? { ...r, checked: !r.checked } : r
                        )
                      )
                    }
                    className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md transition-colors cursor-pointer disabled:opacity-50"
                    style={{
                      backgroundColor:
                        row.checked || row.status === 'added'
                          ? 'var(--cta-primary-bg)'
                          : 'transparent',
                      color:
                        row.checked || row.status === 'added'
                          ? 'var(--cta-primary-fg)'
                          : 'var(--label-2)',
                      boxShadow: 'inset 0 0 0 1px var(--hairline)',
                    }}
                  >
                    {(row.checked || row.status === 'added') && (
                      <Check className="h-3.5 w-3.5" strokeWidth={2.5} />
                    )}
                  </button>

                  {picked?.coverUrl && (
                    <img
                      src={picked.coverUrl}
                      alt=""
                      referrerPolicy="no-referrer"
                      className="h-10 w-7 shrink-0 rounded object-cover"
                    />
                  )}

                  <div className="min-w-0 flex-1">
                    <p
                      className="truncate text-[13px] font-semibold"
                      style={{ color: 'var(--label)' }}
                    >
                      {row.rawName}
                    </p>
                    <p className="text-[11.5px]" style={{ color: 'var(--label-3)' }}>
                      {row.status === 'pending' && (
                        <span className="inline-flex items-center gap-1">
                          <Loader2 className="h-3 w-3 animate-spin" />
                          Searching…
                        </span>
                      )}
                      {row.status === 'added' && 'Added to library'}
                      {row.status === 'error' && (row.errorMsg || 'Error')}
                      {row.status === 'unmatched' && 'No exact match · can still add as typed'}
                      {row.status === 'matched' &&
                        (row.alreadyInLibrary
                          ? 'Already in library (unchecked)'
                          : `Matched via ${picked?.provider ?? 'provider'}`)}
                    </p>
                  </div>
                </div>

                {row.status !== 'pending' && row.status !== 'added' && (
                  <div className="w-full sm:w-64">
                    <MonochromeSelect
                      value={row.selectedValue}
                      options={options}
                      onChange={(val) => {
                        const nextCand = row.candidates.find(
                          (c) => `${c.provider}:${c.id}` === val
                        );
                        const dup = isCandidateInLibrary(nextCand, row.rawName);
                        setRows((prev) =>
                          prev.map((r) =>
                            r.id === row.id
                              ? {
                                  ...r,
                                  selectedValue: val,
                                  alreadyInLibrary: dup,
                                  checked: !dup,
                                }
                              : r
                          )
                        );
                      }}
                      ariaLabel={`Match for ${row.rawName}`}
                    />
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
