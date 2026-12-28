import { useEffect, useState } from 'react';
import { ChevronLeft, ChevronRight, ExternalLink, Play } from 'lucide-react';
import { formatCardProgress, sanitizeUrl } from '../services/storage';
import {
  CATEGORY_LABELS,
  type CategorySection,
  type MediaEntry,
  type ResolvedTheme,
} from '../types/media';
import { CoverArt } from './Artwork';

interface HeroBannerProps {
  entries: MediaEntry[];
  sections?: CategorySection[];
  resolvedTheme: ResolvedTheme;
  compact?: boolean;
  onOpenEntry: (entryId: string) => void;
}

/**
 * 1:1 macOS / iPadOS Apple TV Hero Banner
 * - Dark Mode: full-bleed edge-to-edge to top: 0 behind the transparent TopBar,
 *   3-stop cinematic scrim + left radial vignette melting seamlessly into #000000.
 * - Light Mode: cinematic rounded edge-to-edge card (mx-8 lg:mx-10 mt-4 rounded-[20px])
 *   floating cleanly on pure #FFFFFF canvas below the frosted light TopBar.
 * - Keyed strictly by current.id and resets index when the entry list changes so
 *   switching categories can never display swapped or stale artwork.
 */
export function HeroBanner({
  entries,
  sections,
  resolvedTheme,
  compact = false,
  onOpenEntry,
}: HeroBannerProps) {
  const entriesKey = entries.map((e) => e.id).join('|');
  const [index, setIndex] = useState(0);

  useEffect(() => {
    setIndex(0);
  }, [entriesKey]);

  if (entries.length === 0) return null;

  const safeIndex = index < entries.length ? index : 0;
  const current = entries[safeIndex] ?? entries[0];
  const progressText = formatCardProgress(current, sections);
  const safeStreamUrl = sanitizeUrl(current.streamUrl, false);
  const isLight = resolvedTheme === 'light';

  const goPrev = () =>
    setIndex((i) => (i - 1 + entries.length) % entries.length);
  const goNext = () => setIndex((i) => (i + 1) % entries.length);

  const metaItems = [
    CATEGORY_LABELS[current.category].name.toUpperCase(),
    current.subcategory.toUpperCase(),
    current.rating.toUpperCase(),
    ...(progressText ? [progressText.toUpperCase()] : []),
  ];

  const scrimStyle = isLight
    ? {
        background:
          'linear-gradient(to top, var(--bg) 0%, rgba(0,0,0,0.72) 14%, rgba(0,0,0,0.44) 40%, rgba(0,0,0,0.08) 72%, rgba(0,0,0,0.18) 100%), radial-gradient(ellipse 62% 82% at 10% 88%, rgba(0,0,0,0.62) 0%, rgba(0,0,0,0) 74%)',
      }
    : {
        background:
          'linear-gradient(to top, var(--bg) 0%, rgba(0,0,0,0.68) 38%, rgba(0,0,0,0.12) 72%, rgba(0,0,0,0.35) 100%), radial-gradient(ellipse 62% 82% at 10% 88%, rgba(0,0,0,0.72) 0%, rgba(0,0,0,0) 74%)',
      };

  const heroInner = (
    <section
      aria-label="Featured banner"
      data-testid="hero-banner"
      data-hero-entry-id={current.id}
      className={`group/hero relative w-full overflow-hidden ${
        isLight
          ? 'rounded-[20px] shadow-[0_20px_50px_rgba(0,0,0,0.16)]'
          : 'bg-black'
      }`}
      style={{
        height: compact
          ? isLight
            ? 'clamp(210px, 26vh, 270px)'
            : 'clamp(230px, 28vh, 290px)'
          : isLight
          ? 'clamp(340px, 44vh, 470px)'
          : 'clamp(360px, 48vh, 520px)',
      }}
    >
      {/* Full-bleed widescreen banner artwork (uses bannerUrl ONLY, never stretches portrait coverUrl) */}
      <div className="absolute inset-0">
        <CoverArt
          key={current.id}
          entry={{
            id: current.id,
            title: current.title,
            coverUrl: current.bannerUrl,
            fallbackCoverUrl: undefined,
          }}
          monogramSize="lg"
          eager
          className="transition-opacity duration-500"
        />
      </div>

      {/* 3-stop cinematic Apple TV scrim + subtle left-to-right dark radial fade */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0"
        style={scrimStyle}
      />

      {/* Far-edge circular glass carousel arrows: hidden at rest, smoothly fade in on hover */}
      {entries.length > 1 && (
        <>
          <button
            type="button"
            onClick={goPrev}
            aria-label="Previous featured entry"
            className="tv-hero-btn-glass absolute top-1/2 left-4 z-20 flex h-10 w-10 -translate-y-1/2 items-center justify-center rounded-full cursor-pointer opacity-0 transition-opacity duration-200 group-hover/hero:opacity-100 focus-visible:opacity-100"
          >
            <ChevronLeft className="h-5 w-5" />
          </button>
          <button
            type="button"
            onClick={goNext}
            aria-label="Next featured entry"
            className="tv-hero-btn-glass absolute top-1/2 right-4 z-20 flex h-10 w-10 -translate-y-1/2 items-center justify-center rounded-full cursor-pointer opacity-0 transition-opacity duration-200 group-hover/hero:opacity-100 focus-visible:opacity-100"
          >
            <ChevronRight className="h-5 w-5" />
          </button>
        </>
      )}

      {/* Lower-left Apple TV Hero Lockup — aligned to px-8 lg:px-10 vertical axis */}
      <div
        className={`relative z-10 flex h-full w-full flex-col justify-end px-8 lg:px-10 ${
          compact ? 'pt-20 pb-5 lg:pt-14' : 'pt-16 pb-8'
        }`}
      >
        <div className={`max-w-2xl pr-16 ${compact ? 'space-y-1.5' : 'space-y-2.5'}`}>
          {/* Crisp uppercase eyebrow */}
          <div className="flex flex-wrap items-center gap-2 text-[11.5px] font-semibold tracking-[0.07em] text-white/82">
            {metaItems.map((item, idx) => (
              <span
                key={`${item}-${idx}`}
                className="inline-flex items-center gap-2 tabular-nums"
              >
                {idx > 0 && (
                  <span aria-hidden="true" className="text-white/45">
                    ·
                  </span>
                )}
                <span>{item}</span>
              </span>
            ))}
          </div>

          <h2
            className={`font-display line-clamp-2 leading-[1.04] font-bold tracking-[-0.03em] text-white drop-shadow-sm text-balance ${
              compact
                ? 'text-[26px] sm:text-[32px] lg:text-[38px]'
                : 'text-[34px] sm:text-[42px] lg:text-[48px]'
            }`}
          >
            {current.title}
          </h2>

          {current.labels.length > 0 && (
            <p className="line-clamp-1 text-[13.5px] font-medium text-white/75">
              {current.labels.slice(0, 4).join(' · ')}
            </p>
          )}

          {/* Solid white Open pill + translucent frosted glass Open Site pill */}
          <div className="flex flex-wrap items-center gap-3 pt-1.5">
            <button
              type="button"
              onClick={() => onOpenEntry(current.id)}
              className="tv-hero-btn-primary inline-flex h-10 items-center gap-2 rounded-full px-6 text-[14px] font-semibold cursor-pointer whitespace-nowrap shrink-0"
            >
              <span>Open</span>
            </button>

            {safeStreamUrl && (
              <a
                href={safeStreamUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="tv-hero-btn-glass inline-flex h-10 items-center gap-2 rounded-full px-5 text-[13.5px] font-semibold whitespace-nowrap shrink-0"
              >
                <Play className="h-3.5 w-3.5 fill-current" />
                <span>Open Site</span>
                <ExternalLink className="h-3.5 w-3.5 opacity-80" />
              </a>
            )}
          </div>
        </div>

        {/* Clean Apple TV pagination dots at bottom-8 right-10 */}
        {entries.length > 1 && (
          <div
            className="absolute right-8 bottom-8 flex items-center gap-1.5 lg:right-10"
            role="tablist"
            aria-label="Featured slides"
          >
            {entries.map((entry, idx) => (
              <button
                key={entry.id}
                type="button"
                role="tab"
                aria-selected={idx === safeIndex}
                aria-label={`Show ${entry.title}`}
                onClick={() => setIndex(idx)}
                className="h-1.5 rounded-full transition-all duration-300 cursor-pointer"
                style={{
                  width: idx === safeIndex ? '22px' : '6px',
                  backgroundColor:
                    idx === safeIndex ? '#FFFFFF' : 'rgba(255, 255, 255, 0.36)',
                }}
              />
            ))}
          </div>
        )}
      </div>
    </section>
  );

  if (isLight) {
    return <div className="w-full px-8 pt-4 lg:px-10">{heroInner}</div>;
  }

  return heroInner;
}
