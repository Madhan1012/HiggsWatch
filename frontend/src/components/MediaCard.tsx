import React from 'react';
import { Play } from 'lucide-react';
import {
  formatCardProgress,
  formatSectionName,
  getActivePart,
  getEffectiveSectionId,
} from '../services/storage';
import {
  CATEGORY_LABELS,
  type CategorySection,
  type MediaEntry,
} from '../types/media';
import { CoverArt } from './Artwork';
import { StatusBadge, isDroppedStatus } from './StatusBadge';
import { hasJellyfinSource, hasSuwayomiSource } from '../utils/playback';
import { useUpstreamStatus } from '../contexts/UpstreamStatusContext';

interface MediaCardProps {
  entry: MediaEntry;
  sections?: CategorySection[];
  showCategoryBadge?: boolean;
  hideSectionBadge?: boolean;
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
  hideSectionBadge = false,
  draggable = false,
  className = 'w-full',
  onOpen,
  onQuickIncrement,
  onDragStart,
  onDragEnd,
}: MediaCardProps) {
  const progressText = formatCardProgress(entry, sections);
  const activePart = getActivePart(entry);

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
  const isLocalManga = isManga && hasSuwayomiSource(entry);
  const { jellyfinOffline, suwayomiOffline } = useUpstreamStatus();
  const isPcOffline =
    (isLocalManga && suwayomiOffline) ||
    (!isManga && hasJellyfinSource(entry) && jellyfinOffline);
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
          <CoverArt
            entry={entry}
            size="md"
            eager={false}
            objectPosition="upper"
          />
        ) : (
          <CoverArt entry={entry} size="md" eager={false} />
        )}

        {/* Subtle resting bottom inner shadow for Apple TV depth */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 bottom-0 h-14"
          style={{
            background:
              'linear-gradient(to top, rgba(0,0,0,0.46) 0%, rgba(0,0,0,0) 100%)',
          }}
        />

        {/* Hover contrast scrim */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 opacity-0 transition-opacity duration-250 group-hover:opacity-100 group-focus-visible:opacity-100"
          style={{
            background:
              'linear-gradient(to top, rgba(0,0,0,0.68) 0%, rgba(0,0,0,0.06) 50%, rgba(0,0,0,0.34) 100%)',
          }}
        />

        {/* Status badge on Manga cards only when outside its own section */}
        {isManga && activeSection && !hideSectionBadge && (
          <div className="pointer-events-none absolute top-2.5 left-2.5">
            <StatusBadge
              label={formatSectionName(activeSection.name)}
              isRewatch={entry.isRewatch}
              size="xs"
              overHero
            />
          </div>
        )}

        {/* Local / PC offline badges */}
        {(isLocalManga || isPcOffline) && (
          <div
            data-testid={isPcOffline ? `pc-offline-badge-${entry.id}` : `local-manga-badge-${entry.id}`}
            className="pointer-events-none absolute bottom-2.5 left-2.5 flex flex-wrap items-center gap-1"
          >
            {isLocalManga && !isPcOffline && (
              <span className="tv-hero-capsule rounded-full px-2 py-0.5 text-[10px] font-semibold uppercase tracking-[0.06em]">
                Local
              </span>
            )}
            {isPcOffline && (
              <span
                className="rounded-full px-2 py-0.5 text-[10px] font-semibold uppercase tracking-[0.06em]"
                style={{
                  backgroundColor: 'rgba(180, 83, 9, 0.88)',
                  color: '#fff',
                  backdropFilter: 'blur(8px)',
                }}
              >
                PC offline
              </span>
            )}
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

        {/* Hover-revealed translucent frosted Open/Watch bar below the card */}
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
        </div>
      </div>
    </article>
  );
}
