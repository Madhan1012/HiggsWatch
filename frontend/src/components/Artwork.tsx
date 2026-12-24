import React, { useEffect, useState } from 'react';
import { sanitizeUrl } from '../services/storage';
import type { MediaEntry } from '../types/media';

/**
 * Neutral dark charcoal Apple TV fallback gradient — ZERO purple or blue flash
 * during navigation or when a cover URL is missing/broken.
 */
const NEUTRAL_CHARCOAL_GRADIENT =
  'linear-gradient(145deg, #1C1C1E 0%, #121214 55%, #0A0A0C 100%)';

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
  eager?: boolean;
  objectPosition?: 'center' | 'top';
  onStatusChange?: (failed: boolean) => void;
}

/**
 * Memoized, theme-independent CoverArt renderer.
 * - Uses neutral dark charcoal backing (#141416) so re-mounting on navigation
 *   never flashes purple/blue rectangles.
 * - Keys the underlying <img> by activeSrc so switching slides or categories
 *   never displays stale artwork.
 */
export const Artwork = React.memo(function Artwork({
  src,
  fallbackSrc,
  title,
  className = '',
  monogramSize = 'md',
  eager = true,
  objectPosition = 'center',
  onStatusChange,
}: ArtworkProps) {
  const safeSrc = sanitizeUrl(src, true);
  const safeFallbackSrc = sanitizeUrl(fallbackSrc, true);

  const [primaryFailed, setPrimaryFailed] = useState(false);
  const [fallbackFailed, setFallbackFailed] = useState(false);

  useEffect(() => {
    setPrimaryFailed(false);
    setFallbackFailed(false);
  }, [safeSrc, safeFallbackSrc]);

  const activeSrc =
    safeSrc && !primaryFailed
      ? safeSrc
      : safeFallbackSrc && !fallbackFailed
      ? safeFallbackSrc
      : '';

  if (activeSrc) {
    const isUsingFallback = activeSrc === safeFallbackSrc && primaryFailed;
    return (
      <div
        className="relative h-full w-full overflow-hidden"
        style={{ backgroundColor: '#141416' }}
      >
        <img
          key={activeSrc}
          src={activeSrc}
          alt={`${title} artwork`}
          referrerPolicy="no-referrer"
          loading="lazy"
          decoding="async"
          onLoad={() => {
            if (!isUsingFallback) onStatusChange?.(false);
          }}
          onError={() => {
            if (!isUsingFallback) {
              setPrimaryFailed(true);
              onStatusChange?.(true);
            } else {
              setFallbackFailed(true);
            }
          }}
          className={`block h-full w-full object-cover ${
            objectPosition === 'top' ? 'object-top' : 'object-center'
          } ${className}`}
        />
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

/** Convenience wrapper binding directly to a MediaEntry */
export const CoverArt = React.memo(function CoverArt({
  entry,
  className = '',
  monogramSize = 'md',
  eager = true,
  objectPosition = 'center',
  onStatusChange,
}: {
  entry: Pick<MediaEntry, 'id' | 'title' | 'coverUrl' | 'fallbackCoverUrl'>;
  className?: string;
  monogramSize?: 'sm' | 'md' | 'lg';
  eager?: boolean;
  objectPosition?: 'center' | 'top';
  onStatusChange?: (failed: boolean) => void;
}) {
  return (
    <Artwork
      key={entry.id}
      src={entry.coverUrl}
      fallbackSrc={entry.fallbackCoverUrl}
      title={entry.title}
      className={className}
      monogramSize={monogramSize}
      eager={eager}
      objectPosition={objectPosition}
      onStatusChange={onStatusChange}
    />
  );
});
