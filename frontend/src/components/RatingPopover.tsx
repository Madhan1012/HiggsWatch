import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Star, X } from 'lucide-react';
import type { RatingTier } from '../types/media';

const STAR_TO_TIER: Record<number, RatingTier> = {
  1: 'Slop',
  2: 'Slop',
  3: 'Good Slop',
  4: 'Good Slop',
  5: 'Decent',
  6: 'Good',
  7: 'Nice',
  8: 'Best',
  9: 'Goated',
  10: 'Cinema',
};

const TIER_TO_STAR: Record<RatingTier, number> = {
  Unrated: 0,
  Slop: 2,
  'Good Slop': 4,
  Decent: 5,
  Good: 6,
  Nice: 7,
  Best: 8,
  Goated: 9,
  Cinema: 10,
};

interface RatingPopoverProps {
  value: RatingTier;
  onChange: (next: RatingTier) => void;
  variant?: 'hero' | 'surface';
  compact?: boolean;
  align?: 'left' | 'right';
  testId?: string;
}

/**
 * Portalized Apple TV / visionOS Frosted Glass 1-10 Star Rating Popover.
 * Pure monochrome filled stars, live score + tier readout, keyboard & touch safe.
 */
export function RatingPopover({
  value,
  onChange,
  variant = 'hero',
  compact = false,
  align = 'right',
  testId = 'detail-rating-popover-trigger',
}: RatingPopoverProps) {
  const [open, setOpen] = useState(false);
  const [hoverStar, setHoverStar] = useState<number | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);

  const currentStar = TIER_TO_STAR[value] ?? 0;
  const displayStar = hoverStar ?? currentStar;
  const displayTier: RatingTier = displayStar > 0 ? STAR_TO_TIER[displayStar] : 'Unrated';

  useLayoutEffect(() => {
    if (!open || !triggerRef.current) return;
    const update = () => {
      const rect = triggerRef.current?.getBoundingClientRect();
      if (!rect) return;
      const panelW = 286;
      const margin = 12;
      let left = align === 'right' ? rect.right - panelW : rect.left;
      if (left + panelW > window.innerWidth - margin) {
        left = window.innerWidth - panelW - margin;
      }
      if (left < margin) left = margin;
      const top = Math.min(rect.bottom + 8, window.innerHeight - 150);
      setPos({ top, left });
    };
    update();
    window.addEventListener('resize', update);
    window.addEventListener('scroll', update, true);
    return () => {
      window.removeEventListener('resize', update);
      window.removeEventListener('scroll', update, true);
    };
  }, [open, align]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: MouseEvent) => {
      const t = e.target as Node;
      if (
        triggerRef.current?.contains(t) ||
        panelRef.current?.contains(t)
      ) {
        return;
      }
      setOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpen(false);
        triggerRef.current?.focus();
      }
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  const btnClass = variant === 'hero' ? 'tv-hero-btn-glass' : 'tv-btn-glass';
  const heightCls = compact ? 'h-8 px-3 text-[12px]' : 'h-10 px-3.5 text-[13px]';

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        data-testid={testId}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className={`${btnClass} inline-flex items-center gap-1.5 rounded-full font-semibold cursor-pointer whitespace-nowrap shrink-0 ${heightCls}`}
      >
        <Star
          className={`h-3.5 w-3.5 shrink-0 ${currentStar > 0 ? 'fill-current' : ''}`}
        />
        <span>{value === 'Unrated' ? 'Rate' : `${currentStar}/10 · ${value}`}</span>
      </button>

      {open &&
        pos &&
        createPortal(
          <div
            ref={panelRef}
            role="dialog"
            aria-label="Rate entry"
            data-testid="rating-popover-panel"
            className="tv-vibrancy-strong animate-tv-modal fixed z-[90] w-[286px] rounded-[18px] p-3.5"
            style={{
              top: pos.top,
              left: pos.left,
              border: '1px solid var(--hairline-strong)',
              boxShadow: 'var(--shadow-modal)',
            }}
          >
            <div className="flex items-center justify-between gap-2 pb-2.5">
              <div className="min-w-0">
                <p
                  className="tabular-nums text-[14px] font-bold"
                  style={{ color: 'var(--label)' }}
                >
                  {displayStar > 0 ? `${displayStar}/10 · ${displayTier}` : 'Unrated'}
                </p>
                <p className="text-[11px]" style={{ color: 'var(--label-2)' }}>
                  Tap a star to save rating
                </p>
              </div>
              {value !== 'Unrated' && (
                <button
                  type="button"
                  data-testid="rating-popover-clear"
                  onClick={() => {
                    onChange('Unrated');
                    setHoverStar(null);
                    setOpen(false);
                  }}
                  className="tv-btn-glass inline-flex h-7 items-center gap-1 rounded-full px-2.5 text-[11px] font-semibold cursor-pointer"
                >
                  <X className="h-3 w-3" />
                  <span>Clear</span>
                </button>
              )}
            </div>

            <div
              className="flex items-center justify-between gap-0.5 rounded-full px-2 py-1.5"
              style={{
                backgroundColor: 'var(--surface-2)',
                boxShadow: 'inset 0 0 0 1px var(--hairline)',
              }}
              onMouseLeave={() => setHoverStar(null)}
            >
              {[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((star) => {
                const filled = star <= displayStar;
                return (
                  <button
                    key={star}
                    type="button"
                    data-testid={`rating-star-${star}`}
                    aria-label={`Rate ${star} out of 10 (${STAR_TO_TIER[star]})`}
                    onMouseEnter={() => setHoverStar(star)}
                    onFocus={() => setHoverStar(star)}
                    onClick={() => {
                      onChange(STAR_TO_TIER[star]);
                      setOpen(false);
                    }}
                    className="flex h-8 w-6 items-center justify-center rounded-full transition-transform hover:scale-115 cursor-pointer"
                    style={{
                      color: filled ? 'var(--label)' : 'var(--label-3)',
                    }}
                  >
                    <Star
                      className={`h-4 w-4 ${filled ? 'fill-current' : ''}`}
                      strokeWidth={1.8}
                    />
                  </button>
                );
              })}
            </div>
          </div>,
          document.body
        )}
    </>
  );
}
