import React, { useEffect, useRef, useState } from 'react';
import { sanitizeUrl } from '../services/storage';
import type { MediaEntry } from '../types/media';
import { getSuwayomiCoverProxyUrl } from '../utils/playback';
import { useUpstreamStatus } from '../contexts/UpstreamStatusContext';

/**
 * Neutral dark charcoal Apple TV fallback gradient — ZERO purple or blue flash
 * during navigation or when a cover URL is missing/broken.
 */
const NEUTRAL_CHARCOAL_GRADIENT =
  'linear-gradient(145deg, #1C1C1E 0%, #121214 55%, #0A0A0C 100%)';

export type ArtworkSize = 'xs' | 'md' | 'lg';

// Module-level image status caches prevent re-mount blanking/flicker on route changes
// and avoid retrying permanently broken URLs during a session.
const loadedUrls = new Set<string>();
const failedUrls = new Set<string>();

/** Clears a URL (and any MangaDex sized variants) from the failed cache after edit/refresh. */
export function clearFailedUrl(url?: string | null): void {
  if (!url) return;
  const trimmed = url.trim();
  if (!trimmed) return;
  failedUrls.delete(trimmed);
  failedUrls.delete(`${trimmed}.256.jpg`);
  failedUrls.delete(`${trimmed}.512.jpg`);
}

/**
 * Display-only helper for MangaDex cover thumbnails (never mutates stored SQLite URLs).
 * Returns `.256.jpg` for tiny Kanban thumbnails (`xs`) and `.512.jpg` for shelf/grid cards (`md`).
 */
export function getDisplayImageUrl(url: string, size: ArtworkSize = 'md'): string {
  if (!url || size === 'lg') return url;
  if (
    url.includes('uploads.mangadex.org/covers/') &&
    !url.endsWith('.256.jpg') &&
    !url.endsWith('.512.jpg')
  ) {
    return `${url}.${size === 'xs' ? '256' : '512'}.jpg`;
  }
  return url;
}

// Single shared IntersectionObserver for lazy viewport windowing (300px preload margin).
const observerCallbacks = new Map<Element, () => void>();
let sharedObserver: IntersectionObserver | null = null;

function getSharedObserver(): IntersectionObserver | null {
  if (typeof window === 'undefined' || typeof IntersectionObserver === 'undefined') {
    return null;
  }
  if (!sharedObserver) {
    sharedObserver = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            const cb = observerCallbacks.get(entry.target);
            if (cb) {
              cb();
              observerCallbacks.delete(entry.target);
              sharedObserver?.unobserve(entry.target);
            }
          }
        }
      },
      { rootMargin: '300px' }
    );
  }
  return sharedObserver;
}

function computeMonogram(title: string): string {
  const words = title.trim().split(/\s+/).filter(Boolean);
  if (words.length >= 2) {
    return `${words[0][0]}${words[1][0]}`.toUpperCase();
  }
  return title.trim().slice(0, 2).toUpperCase() || 'HW';
}

export interface ArtworkProps {
  src?: string;
  fallbackSrc?: string;
  title: string;
  className?: string;
  monogramSize?: 'sm' | 'md' | 'lg';
  size?: ArtworkSize;
  eager?: boolean;
  objectPosition?: 'center' | 'top' | 'upper';
  onStatusChange?: (failed: boolean) => void;
}

/**
 * Memoized, theme-independent CoverArt renderer with:
 * - Module-level loadedUrls / failedUrls caches (zero re-mount blanking).
 * - Shared IntersectionObserver (rootMargin: 300px) for non-eager images.
 * - Display-only MangaDex thumbnail sizing with single fallback to raw URL on error.
 */
export const Artwork = React.memo(function Artwork({
  src,
  fallbackSrc,
  title,
  className = '',
  monogramSize = 'md',
  size = 'md',
  eager = false,
  objectPosition = 'center',
  onStatusChange,
}: ArtworkProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const imgRef = useRef<HTMLImageElement>(null);

  const safeSrc = sanitizeUrl(src, true);
  const safeFallbackSrc = sanitizeUrl(fallbackSrc, true);

  const sizedSrc = safeSrc ? getDisplayImageUrl(safeSrc, size) : '';
  const hasSizedVariant = Boolean(safeSrc && sizedSrc !== safeSrc);

  // Determine the best non-failed URL candidate
  const primaryCandidate =
    hasSizedVariant && !failedUrls.has(sizedSrc)
      ? sizedSrc
      : safeSrc && !failedUrls.has(safeSrc)
      ? safeSrc
      : '';
  const fallbackCandidate =
    safeFallbackSrc && !failedUrls.has(safeFallbackSrc) ? safeFallbackSrc : '';

  const [useRawPrimary, setUseRawPrimary] = useState(false);
  const [primaryFailed, setPrimaryFailed] = useState(false);
  const [fallbackFailed, setFallbackFailed] = useState(false);

  useEffect(() => {
    setUseRawPrimary(false);
    setPrimaryFailed(false);
    setFallbackFailed(false);
  }, [safeSrc, safeFallbackSrc, size]);

  const activeSrc = !primaryFailed
    ? useRawPrimary && safeSrc && !failedUrls.has(safeSrc)
      ? safeSrc
      : primaryCandidate
    : !fallbackFailed
    ? fallbackCandidate
    : '';

  const alreadyLoaded = Boolean(activeSrc && loadedUrls.has(activeSrc));
  const [loadedSrc, setLoadedSrc] = useState<string | null>(() =>
    alreadyLoaded ? activeSrc : null
  );
  const isLoaded = Boolean(
    activeSrc && (loadedUrls.has(activeSrc) || loadedSrc === activeSrc)
  );
  const [inView, setInView] = useState<boolean>(() => eager || alreadyLoaded);

  useEffect(() => {
    if (eager || alreadyLoaded || inView || !activeSrc) return;
    const el = containerRef.current;
    const obs = getSharedObserver();
    if (!el || !obs) {
      setInView(true);
      return;
    }
    const trigger = () => setInView(true);
    observerCallbacks.set(el, trigger);
    obs.observe(el);
    return () => {
      observerCallbacks.delete(el);
      obs.unobserve(el);
    };
  }, [eager, alreadyLoaded, inView, activeSrc]);

  const shouldMountImg = Boolean(activeSrc && (eager || alreadyLoaded || inView));

  // Catch browser-cached images that finish synchronously before onLoad attaches.
  useEffect(() => {
    if (!shouldMountImg || !activeSrc || isLoaded) return;
    const img = imgRef.current;
    if (img && img.complete && img.naturalWidth > 0) {
      loadedUrls.add(activeSrc);
      setLoadedSrc(activeSrc);
    }
  }, [shouldMountImg, activeSrc, isLoaded]);

  if (activeSrc) {
    const isUsingFallback = activeSrc === safeFallbackSrc && primaryFailed;
    const posClass =
      objectPosition === 'top'
        ? 'object-top'
        : objectPosition === 'upper'
        ? 'object-[50%_20%]'
        : 'object-center';

    return (
      <div
        ref={containerRef}
        className="relative h-full w-full overflow-hidden"
        style={{ backgroundImage: NEUTRAL_CHARCOAL_GRADIENT }}
      >
        {shouldMountImg && (
          <img
            ref={imgRef}
            key={activeSrc}
            src={activeSrc}
            alt={`${title} artwork`}
            referrerPolicy="no-referrer"
            loading={eager ? 'eager' : 'lazy'}
            fetchPriority={eager ? 'high' : undefined}
            decoding="async"
            onLoad={() => {
              loadedUrls.add(activeSrc);
              setLoadedSrc(activeSrc);
              if (!isUsingFallback) onStatusChange?.(false);
            }}
            onError={() => {
              failedUrls.add(activeSrc);
              // Fall back once from a MangaDex sized thumbnail to the raw original URL
              if (
                hasSizedVariant &&
                activeSrc === sizedSrc &&
                safeSrc &&
                !failedUrls.has(safeSrc)
              ) {
                setUseRawPrimary(true);
                return;
              }
              if (!isUsingFallback) {
                setPrimaryFailed(true);
                onStatusChange?.(true);
              } else {
                setFallbackFailed(true);
              }
            }}
            style={{ opacity: isLoaded ? 1 : 0, color: 'transparent' }}
            className={`block h-full w-full object-cover transition-opacity duration-200 ${posClass} ${className}`}
          />
        )}
      </div>
    );
  }

  const monogram = computeMonogram(title);
  const sizeClass =
    monogramSize === 'sm'
      ? 'text-[12.5px]'
      : monogramSize === 'lg'
      ? 'text-[36px]'
      : 'text-[20px]';

  return (
    <div
      aria-label={`${title} fallback artwork`}
      className={`relative flex h-full w-full flex-col items-center justify-center overflow-hidden px-4 text-center select-none ${className}`}
      style={{ backgroundImage: NEUTRAL_CHARCOAL_GRADIENT }}
    >
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0"
        style={{
          background:
            'radial-gradient(circle at 26% 22%, rgba(255,255,255,0.08), transparent 60%)',
        }}
      />
      <span
        className={`font-display relative z-10 line-clamp-2 font-bold tracking-tight text-white/85 ${sizeClass}`}
      >
        {monogramSize === 'sm' ? monogram : title}
      </span>
    </div>
  );
});

/** Clears any cached Suwayomi cover failures (e.g. after reconnecting Suwayomi). */
export function clearSuwayomiFailedCovers(): void {
  for (const url of Array.from(failedUrls)) {
    if (url.startsWith('/api/v1/suwayomi/manga/')) {
      failedUrls.delete(url);
    }
  }
}

/** Convenience wrapper binding directly to a MediaEntry */
export const CoverArt = React.memo(function CoverArt({
  entry,
  className = '',
  monogramSize = 'md',
  size = 'md',
  eager = false,
  objectPosition = 'center',
  onStatusChange,
}: {
  entry: Pick<MediaEntry, 'id' | 'title' | 'coverUrl' | 'fallbackCoverUrl'> &
    Partial<Pick<MediaEntry, 'category' | 'parts'>>;
  className?: string;
  monogramSize?: 'sm' | 'md' | 'lg';
  size?: ArtworkSize;
  eager?: boolean;
  objectPosition?: 'center' | 'top' | 'upper';
  onStatusChange?: (failed: boolean) => void;
}) {
  // Poster display order for Manga: Suwayomi cover (when PC online) -> stored cover_url -> fallback -> placeholder.
  const { suwayomiOffline } = useUpstreamStatus();
  const suwayomiCover =
    !suwayomiOffline && entry.category === 'manga' && entry.parts
      ? getSuwayomiCoverProxyUrl({ category: entry.category, parts: entry.parts })
      : '';
  const primarySrc = suwayomiCover || entry.coverUrl;
  const fallbackSrc = suwayomiCover
    ? entry.coverUrl || entry.fallbackCoverUrl
    : entry.fallbackCoverUrl;

  return (
    <Artwork
      key={`${entry.id}:${primarySrc ?? ''}`}
      src={primarySrc}
      fallbackSrc={fallbackSrc}
      title={entry.title}
      className={className}
      monogramSize={monogramSize}
      size={size}
      eager={eager}
      objectPosition={objectPosition}
      onStatusChange={onStatusChange}
    />
  );
});
