import React, { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronDown } from 'lucide-react';

export interface MonochromeSelectOption<T extends string = string> {
  value: T;
  label: string;
  disabled?: boolean;
}

export interface MonochromeSelectProps<T extends string = string> {
  id?: string;
  testId?: string;
  value: T;
  options: ReadonlyArray<MonochromeSelectOption<T>>;
  onChange: (value: T) => void;
  placeholder?: string;
  ariaLabel?: string;
  className?: string;
  buttonClassName?: string;
  buttonStyle?: React.CSSProperties;
  variant?: 'default' | 'hero' | 'compact';
  align?: 'left' | 'right';
  disabled?: boolean;
}

interface MenuPosition {
  top: number;
  left: number;
  width?: number;
  minWidth: number;
  maxHeight: number;
  openUp: boolean;
}

const VIEWPORT_MARGIN = 8;
const MENU_OFFSET = 6;
const MAX_MENU_HEIGHT = 240; // max-h-60

/**
 * Reusable strict-monochrome Apple TV popover select.
 * Renders its menu in a document.body portal with viewport-aware collision flipping
 * so hero containers, overflow scrollers, and modals never clip options.
 */
export function MonochromeSelect<T extends string = string>({
  id,
  testId,
  value,
  options,
  onChange,
  placeholder = 'Select…',
  ariaLabel,
  className = '',
  buttonClassName = '',
  buttonStyle,
  variant = 'default',
  align = 'left',
  disabled = false,
}: MonochromeSelectProps<T>) {
  const autoId = useId();
  const listboxId = `${id ?? autoId}-listbox`;
  const wrapRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [highlightedIdx, setHighlightedIdx] = useState<number>(-1);
  const [menuPos, setMenuPos] = useState<MenuPosition | null>(null);

  const selectedOption = options.find((o) => o.value === value);

  const computePosition = useCallback((): MenuPosition | null => {
    const trigger = triggerRef.current;
    if (!trigger || typeof window === 'undefined') return null;

    const rect = trigger.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const minWidth = Math.max(160, Math.round(rect.width));
    const measuredWidth = menuRef.current?.offsetWidth ?? 0;
    const targetWidth = variant === 'hero' ? Math.max(minWidth, measuredWidth) : minWidth;
    const clampedWidth = Math.min(targetWidth, vw - VIEWPORT_MARGIN * 2);

    const estHeight = Math.min(
      MAX_MENU_HEIGHT,
      menuRef.current?.scrollHeight || Math.max(44, options.length * 36 + 8)
    );
    const spaceBelow = vh - rect.bottom - MENU_OFFSET - VIEWPORT_MARGIN;
    const spaceAbove = rect.top - MENU_OFFSET - VIEWPORT_MARGIN;
    const openUp = spaceBelow < estHeight && spaceAbove > spaceBelow;
    const available = openUp ? spaceAbove : spaceBelow;
    const maxHeight = Math.max(112, Math.min(MAX_MENU_HEIGHT, Math.floor(available)));
    const actualHeight = Math.min(estHeight, maxHeight);

    const rawLeft = align === 'right' ? rect.right - clampedWidth : rect.left;
    const left = Math.max(
      VIEWPORT_MARGIN,
      Math.min(rawLeft, vw - clampedWidth - VIEWPORT_MARGIN)
    );
    const rawTop = openUp ? rect.top - MENU_OFFSET - actualHeight : rect.bottom + MENU_OFFSET;
    const top = Math.max(
      VIEWPORT_MARGIN,
      Math.min(rawTop, vh - actualHeight - VIEWPORT_MARGIN)
    );

    return {
      top: Math.round(top),
      left: Math.round(left),
      width: variant === 'hero' ? undefined : Math.round(clampedWidth),
      minWidth: Math.round(Math.min(minWidth, vw - VIEWPORT_MARGIN * 2)),
      maxHeight,
      openUp,
    };
  }, [align, options.length, variant]);

  useLayoutEffect(() => {
    if (!open) {
      setMenuPos(null);
      return;
    }
    const pos = computePosition();
    if (pos) setMenuPos(pos);
    // Re-measure once after portal mounts so hero w-max menus clamp accurately.
    const raf = window.requestAnimationFrame(() => {
      const refined = computePosition();
      if (refined) setMenuPos(refined);
    });
    return () => window.cancelAnimationFrame(raf);
  }, [open, computePosition]);

  useEffect(() => {
    if (!open) return;
    const idx = options.findIndex((o) => o.value === value);
    setHighlightedIdx(idx >= 0 ? idx : 0);

    const onPointerDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (wrapRef.current?.contains(target) || menuRef.current?.contains(target)) {
        return;
      }
      setOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        setOpen(false);
        triggerRef.current?.focus();
      }
    };
    const onResize = () => {
      const next = computePosition();
      if (next) setMenuPos(next);
    };
    const onScroll = (e: Event) => {
      // Allow scrolling inside the menu itself; close cleanly on outside scroll.
      if (menuRef.current && e.target instanceof Node && menuRef.current.contains(e.target)) {
        return;
      }
      setOpen(false);
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('resize', onResize, { passive: true });
    window.addEventListener('scroll', onScroll, true);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('resize', onResize);
      window.removeEventListener('scroll', onScroll, true);
    };
  }, [open, options, value, computePosition]);

  const handleButtonKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>) => {
    if (disabled) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (!open) {
        setOpen(true);
        return;
      }
      const delta = e.key === 'ArrowDown' ? 1 : -1;
      setHighlightedIdx((prev) => {
        if (options.length === 0) return -1;
        let next = prev < 0 ? 0 : (prev + delta + options.length) % options.length;
        for (let i = 0; i < options.length; i++) {
          if (!options[next].disabled) return next;
          next = (next + delta + options.length) % options.length;
        }
        return prev;
      });
    } else if ((e.key === 'Enter' || e.key === ' ') && open) {
      e.preventDefault();
      const opt = options[highlightedIdx];
      if (opt && !opt.disabled) {
        onChange(opt.value);
        setOpen(false);
      }
    } else if (e.key === 'Escape' && open) {
      e.preventDefault();
      e.stopPropagation();
      setOpen(false);
    }
  };

  const defaultButtonCls =
    variant === 'hero'
      ? 'tv-hero-btn-glass flex min-h-[44px] sm:min-h-0 h-9 items-center justify-between gap-2 rounded-full pl-3.5 pr-8 text-[13px] font-semibold cursor-pointer whitespace-nowrap'
      : variant === 'compact'
      ? 'flex h-8 w-full items-center justify-between gap-2 rounded-[9px] pl-2.5 pr-7 text-[12.5px] font-medium cursor-pointer whitespace-nowrap'
      : 'flex min-h-[44px] sm:min-h-0 h-10 w-full items-center justify-between gap-2 rounded-[11px] pl-3 pr-8 text-base sm:text-[13.5px] cursor-pointer whitespace-nowrap';

  const defaultButtonStyle: React.CSSProperties | undefined =
    variant === 'hero'
      ? undefined
      : {
          backgroundColor: 'var(--surface-2)',
          color: 'var(--label)',
          boxShadow: 'inset 0 0 0 1px var(--hairline)',
        };

  const portalMenu =
    open && typeof document !== 'undefined'
      ? createPortal(
          <div
            ref={menuRef}
            id={listboxId}
            role="listbox"
            data-testid={testId ? `${testId}-menu` : undefined}
            className="fixed z-[100] max-h-60 overflow-y-auto overscroll-contain rounded-[12px] border border-black/15 bg-white p-1 shadow-[0_16px_40px_rgba(0,0,0,0.18)] dark:border-white/15 dark:bg-[#1C1C1E] dark:shadow-[0_20px_50px_rgba(0,0,0,0.85)]"
            style={
              menuPos
                ? {
                    top: menuPos.top,
                    left: menuPos.left,
                    width: menuPos.width,
                    minWidth: menuPos.minWidth,
                    maxWidth: `calc(100vw - ${VIEWPORT_MARGIN * 2}px)`,
                    maxHeight: menuPos.maxHeight,
                  }
                : { visibility: 'hidden', top: 0, left: 0 }
            }
          >
            {options.map((opt, idx) => {
              const isSelected = opt.value === value;
              const isHighlighted = idx === highlightedIdx;
              return (
                <button
                  key={opt.value}
                  type="button"
                  role="option"
                  aria-selected={isSelected}
                  disabled={opt.disabled}
                  onMouseEnter={() => setHighlightedIdx(idx)}
                  onClick={() => {
                    if (opt.disabled) return;
                    onChange(opt.value);
                    setOpen(false);
                    triggerRef.current?.focus();
                  }}
                  className={`flex min-h-[40px] sm:min-h-0 w-full items-center justify-between gap-3 rounded-[8px] px-2.5 py-2 text-left text-[14px] sm:text-[13px] transition-colors cursor-pointer disabled:cursor-not-allowed disabled:opacity-45 ${
                    isHighlighted
                      ? 'bg-[#F2F2F7] dark:bg-[#2C2C2E]'
                      : 'hover:bg-[#F2F2F7] dark:hover:bg-[#2C2C2E]'
                  }`}
                  style={{
                    color: 'var(--label)',
                    fontWeight: isSelected ? 600 : 500,
                  }}
                >
                  <span className="truncate">{opt.label}</span>
                  {isSelected && (
                    <Check
                      className="h-3.5 w-3.5 shrink-0"
                      style={{ color: 'var(--label)' }}
                    />
                  )}
                </button>
              );
            })}
          </div>,
          document.body
        )
      : null;

  return (
    <div ref={wrapRef} className={`relative ${className}`}>
      <button
        ref={triggerRef}
        id={id}
        data-testid={testId}
        type="button"
        disabled={disabled}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listboxId : undefined}
        aria-label={ariaLabel}
        onClick={() => {
          if (!disabled) setOpen((v) => !v);
        }}
        onKeyDown={handleButtonKeyDown}
        className={`${buttonClassName || defaultButtonCls} disabled:cursor-not-allowed disabled:opacity-50`}
        style={buttonStyle ?? defaultButtonStyle}
      >
        <span className="truncate">{selectedOption?.label ?? placeholder}</span>
        <ChevronDown
          aria-hidden="true"
          className={`pointer-events-none absolute top-1/2 h-3.5 w-3.5 -translate-y-1/2 transition-transform ${
            open ? 'rotate-180' : ''
          } right-2.5 ${variant === 'hero' ? 'text-white/75' : ''}`}
          style={variant === 'hero' ? undefined : { color: 'var(--label-3)' }}
        />
      </button>

      {portalMenu}
    </div>
  );
}
