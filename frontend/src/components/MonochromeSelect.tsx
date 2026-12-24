import React, { useEffect, useId, useRef, useState } from 'react';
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

/**
 * Reusable strict-monochrome Apple TV popover select.
 * Replaces native OS <select> menus to eliminate blue browser option highlights.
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
  const [open, setOpen] = useState(false);
  const [highlightedIdx, setHighlightedIdx] = useState<number>(-1);

  const selectedOption = options.find((o) => o.value === value);

  useEffect(() => {
    if (!open) return;
    const idx = options.findIndex((o) => o.value === value);
    setHighlightedIdx(idx >= 0 ? idx : 0);

    const onPointerDown = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown, true);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown, true);
    };
  }, [open, options, value]);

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
      ? 'tv-hero-btn-glass flex h-9 items-center justify-between gap-2 rounded-full pl-3.5 pr-8 text-[13px] font-semibold cursor-pointer whitespace-nowrap'
      : variant === 'compact'
      ? 'flex h-8 w-full items-center justify-between gap-2 rounded-[9px] pl-2.5 pr-7 text-[12.5px] font-medium cursor-pointer whitespace-nowrap'
      : 'flex h-10 w-full items-center justify-between gap-2 rounded-[11px] pl-3 pr-8 text-[13.5px] cursor-pointer whitespace-nowrap';

  const defaultButtonStyle: React.CSSProperties | undefined =
    variant === 'hero'
      ? undefined
      : {
          backgroundColor: 'var(--surface-2)',
          color: 'var(--label)',
          boxShadow: 'inset 0 0 0 1px var(--hairline)',
        };

  return (
    <div ref={wrapRef} className={`relative ${className}`}>
      <button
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
          } ${variant === 'hero' ? 'right-2.5 text-white/75' : 'right-2.5'}`}
          style={variant === 'hero' ? undefined : { color: 'var(--label-3)' }}
        />
      </button>

      {open && (
        <div
          id={listboxId}
          role="listbox"
          className={`absolute top-full z-[90] mt-1.5 max-h-[260px] min-w-[160px] overflow-y-auto rounded-[12px] border border-black/15 bg-white p-1 shadow-[0_16px_40px_rgba(0,0,0,0.18)] dark:border-white/15 dark:bg-[#1C1C1E] dark:shadow-[0_20px_50px_rgba(0,0,0,0.85)] ${
            align === 'right' ? 'right-0' : 'left-0'
          } ${variant === 'hero' ? 'w-max' : 'w-full'}`}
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
                }}
                className={`flex w-full items-center justify-between gap-3 rounded-[8px] px-2.5 py-2 text-left text-[13px] transition-colors cursor-pointer disabled:cursor-not-allowed disabled:opacity-45 ${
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
        </div>
      )}
    </div>
  );
}
