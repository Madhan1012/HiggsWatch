import React from 'react';
import { Play, Plus } from 'lucide-react';
import {
  formatCardProgress,
  getActivePart,
  getEffectiveSectionId,
  isEntryInCompletedSection,
} from '../services/storage';
import {
  CATEGORY_LABELS,
  type CategorySection,
  type MediaEntry,
} from '../types/media';
import { CoverArt } from './Artwork';
import { StatusBadge, isDroppedStatus } from './StatusBadge';

interface MediaCardProps {
  entry: MediaEntry;
  sections?: CategorySection[];
  showCategoryBadge?: boolean;
  showProgress?: boolean;
  draggable?: boolean;
  className?: string;
  onOpen: (entryId: string) => void;
  onQuickIncrement?: (entryId: string) => void;
  onDragStart?: (e: React.DragEvent, entryId: string) => void;
  onDragEnd?: () => void;
}

export function MediaCard({
  entry,
  sections,
  showCategoryBadge = false,
  showProgress = true,
  draggable = false,
  className = 'w-full',
  onOpen,
  onQuickIncrement,
  onDragStart,
  onDragEnd,
}: MediaCardProps) {
  const progressText = formatCardProgress(entry, sections);
  const activePart = getActivePart(entry);
  const allowCardProgressBar =
    entry.category === 'anime' ||
    (entry.category === 'manga' && isEntryInCompletedSection(entry, sections));
  const progressPct =
    allowCardProgressBar &&
    activePart &&
    activePart.total !== null &&
    activePart.total > 0
      ? Math.min(100, Math.max(0, (activePart.current / activePart.total) * 100))
      : null;

  const metaParts: string[] = [];
  if (showCategoryBadge) {
    metaParts.push(
      entry.category === 'manga' && entry.subcategory !== 'Manga'
        ? entry.subcategory.toUpperCase()
        : CATEGORY_LABELS[entry.category].name.toUpperCase()
    );
  } else {
    metaParts.push(entry.subcategory.toUpperCase());
  }
  if (progressText) {
    metaParts.push(progressText);
  } else if (showCategoryBadge && entry.category === 'movie') {
    metaParts.push(entry.subcategory.toUpperCase());
  }

  const isManga = entry.category === 'manga';
  const effSecId = sections ? getEffectiveSectionId(entry, sections) : entry.sectionId;
  const activeSection = sections?.find((s) => s.id === effSecId);
  const dropped = isDroppedStatus(activeSection?.name, entry.isRewatch);

  return (
    <article
      draggable={draggable}
      tabIndex={0}
      data-testid={`media-card-${entry.id}`}
      aria-label={`${entry.title}, ${CATEGORY_LABELS[entry.category].name}, ${entry.subcategory}${
        progressText ? `, ${progressText}` : ''
      }`}
      onClick={() => onOpen(entry.id)}
      onDragStart={
        draggable && onDragStart ? (e) => onDragStart(e, entry.id) : undefined
      }
      onDragEnd={draggable ? onDragEnd : undefined}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onOpen(entry.id);
        }
      }}
      className={`tv-poster-card group relative flex flex-col text-left cursor-pointer focus-visible:rounded-[14px] ${
        dropped ? 'opacity-60 hover:opacity-90' : ''
      } ${className}`}
      style={{
        contentVisibility: 'auto',
        containIntrinsicSize: isManga ? 'auto 260px' : 'auto 180px',
        contain: 'layout paint',
      }}
    >
      {/* Poster frame: vertical 2:3 for Manga, widescreen 16:9 for Anime/Movies */}
      <div
        className={`tv-poster-frame relative ${
          isManga ? 'aspect-[2/3]' : 'aspect-[16/9]'
        } w-full overflow-hidden rounded-[14px]`}
        style={{
          backgroundColor: '#141416',
          boxShadow: 'var(--shadow-card), 0 0 0 1px var(--hairline)',
        }}
      >
        {isManga ? (
          <CoverArt
            entry={entry}
            size="md"
            eager={false}
            objectPosition="top"
          />
        ) : entry.bannerUrl ? (
          <CoverArt
            entry={{
              id: entry.id,
              title: entry.title,
              coverUrl: entry.bannerUrl,
              fallbackCoverUrl: undefined,
            }}
            size="md"
            eager={false}
          />
        ) : entry.coverUrl ? (
          <img
            src={entry.coverUrl}
            alt={`${entry.title} artwork`}
            loading="lazy"
            decoding="async"
            referrerPolicy="no-referrer"
            className="block h-full w-full object-cover object-[50%_20%]"
          />
        ) : (
          <CoverArt entry={entry} size="md" eager={false} />
        )}

        {/* Subtle resting bottom inner shadow for Apple TV depth + progress bar contrast */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 bottom-0 h-14"
          style={{
            background:
              'linear-gradient(to top, rgba(0,0,0,0.46) 0%, rgba(0,0,0,0) 100%)',
          }}
        />

        {/* Thin 3px Apple TV Up Next progress bar (Anime/Manga with finite total only) */}
        {showProgress && progressPct !== null && (
          <div
            aria-hidden="true"
            data-testid={`card-progress-${entry.id}`}
            className="pointer-events-none absolute inset-x-3 bottom-2.5 h-[3px] overflow-hidden rounded-full"
            style={{ backgroundColor: 'rgba(255, 255, 255, 0.28)' }}
          >
            <div
              className="h-full rounded-full bg-white"
              style={{ width: `${progressPct}%` }}
            />
          </div>
        )}

        {/* Hover contrast scrim */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 opacity-0 transition-opacity duration-250 group-hover:opacity-100 group-focus-visible:opacity-100"
          style={{
            background:
              'linear-gradient(to top, rgba(0,0,0,0.68) 0%, rgba(0,0,0,0.06) 50%, rgba(0,0,0,0.34) 100%)',
          }}
        />

        {/* Status badge on Manga cards only (removed from Anime/Movie poster frames) */}
        {isManga && activeSection && (
          <div className="pointer-events-none absolute top-2.5 left-2.5">
            <StatusBadge
              label={activeSection.name}
              isRewatch={entry.isRewatch}
              size="xs"
              overHero
            />
          </div>
        )}

        {/* Hover-revealed Rating capsule (top-right) */}
        <div className="pointer-events-none absolute top-2.5 right-2.5 opacity-0 transition-opacity duration-200 group-hover:opacity-100 group-focus-visible:opacity-100">
          <span className="tv-hero-capsule rounded-md px-2 py-1">
            {entry.rating}
          </span>
        </div>
      </div>

      {/* Below-poster typography + translucent frosted hover action bar (never overlaps poster artwork) */}
      <div className="relative mt-2.5 space-y-0.5 px-0.5">
        <div className="transition-opacity duration-200 group-hover:opacity-20 group-focus-visible:opacity-20">
          <h3
            className="line-clamp-1 text-[15px] leading-snug font-semibold"
            style={{ color: 'var(--label)' }}
          >
            {entry.title}
          </h3>
          <p
            className="line-clamp-1 tabular-nums text-[12px] font-medium tracking-[0.03em]"
            style={{ color: 'var(--label-2)' }}
          >
            {metaParts.join(' · ')}
          </p>
        </div>

        {/* Hover-revealed translucent frosted Open/Watch + circular +1 bar below the card */}
        <div
          data-testid={`card-hover-actions-${entry.id}`}
          className="pointer-events-none absolute inset-0 flex items-center justify-between gap-2 rounded-[12px] px-2.5 opacity-0 transition-opacity duration-200 group-hover:opacity-100 group-focus-visible:opacity-100 tv-glass-panel"
        >
          <span
            className="inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-[11.5px] font-semibold tv-btn-glass"
          >
            {(activePart?.youtubePlaylistId || entry.youtubeVideoId) && (
              <Play className="h-2.5 w-2.5 fill-current" />
            )}
            <span>
              {activePart?.youtubePlaylistId || entry.youtubeVideoId
                ? 'Watch'
                : 'Open'}
            </span>
          </span>
          {onQuickIncrement && entry.category !== 'movie' && activePart && (
            <button
              type="button"
              data-testid={`card-quick-inc-${entry.id}`}
              aria-label={`Increment ${entry.title} by 1`}
              title="+1"
              onClick={(e) => {
                e.stopPropagation();
                onQuickIncrement(entry.id);
              }}
              className="pointer-events-auto hidden h-7 w-7 items-center justify-center tv-btn-icon-glass sm:inline-flex cursor-pointer"
            >
              <Plus className="h-3.5 w-3.5" strokeWidth={2.5} />
            </button>
          )}
        </div>
      </div>
    </article>
  );
}
