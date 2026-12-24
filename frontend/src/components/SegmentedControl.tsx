import React, { useLayoutEffect, useRef, useState } from 'react';

export interface SegmentOption<T extends string> {
  value: T;
  label: string;
  icon?: React.ReactNode;
}

interface SegmentedControlProps<T extends string> {
  options: SegmentOption<T>[];
  value: T;
  onChange: (value: T) => void;
  ariaLabel: string;
  size?: 'sm' | 'md';
  className?: string;
}

export function SegmentedControl<T extends string>({
  options,
  value,
  onChange,
  ariaLabel,
  size = 'md',
  className = '',
}: SegmentedControlProps<T>) {
  const containerRef = useRef<HTMLDivElement>(null);
  const buttonRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  const [thumb, setThumb] = useState<{ left: number; width: number }>({
    left: 0,
    width: 0,
  });

  useLayoutEffect(() => {
    const updateThumb = () => {
      const container = containerRef.current;
      const activeBtn = buttonRefs.current[value];
      if (!container || !activeBtn) return;
      const cRect = container.getBoundingClientRect();
      const bRect = activeBtn.getBoundingClientRect();
      setThumb({
        left: bRect.left - cRect.left,
        width: bRect.width,
      });
    };

    updateThumb();
    const ro = new ResizeObserver(updateThumb);
    if (containerRef.current) ro.observe(containerRef.current);
    return () => ro.disconnect();
  }, [value, options.length]);

  const paddingClass = size === 'sm' ? 'px-2.5 py-1 text-[12px]' : 'px-3.5 py-1.5 text-[13px]';

  return (
    <div
      ref={containerRef}
      role="tablist"
      aria-label={ariaLabel}
      className={`relative inline-flex items-center rounded-full p-1 select-none ${className}`}
      style={{
        backgroundColor: 'var(--seg-track)',
      }}
    >
      <span
        aria-hidden="true"
        className="pointer-events-none absolute top-1 bottom-1 rounded-full"
        style={{
          left: 0,
          width: `${thumb.width}px`,
          transform: `translateX(${thumb.left}px)`,
          backgroundColor: 'var(--seg-thumb)',
          boxShadow: 'var(--seg-thumb-shadow)',
          transition: 'transform 300ms var(--spring), width 300ms var(--spring)',
        }}
      />
      {options.map((opt) => {
        const active = opt.value === value;
        return (
          <button
            key={opt.value}
            ref={(el) => {
              buttonRefs.current[opt.value] = el;
            }}
            type="button"
            role="tab"
            aria-selected={active}
            onClick={() => onChange(opt.value)}
            className={`relative z-10 inline-flex items-center justify-center gap-1.5 rounded-full whitespace-nowrap shrink-0 cursor-pointer transition-colors duration-200 ${paddingClass} ${
              active ? 'font-semibold' : 'font-medium'
            }`}
            style={{
              color: active ? 'var(--seg-thumb-fg)' : 'var(--seg-inactive-fg)',
            }}
          >
            {opt.icon}
            <span>{opt.label}</span>
          </button>
        );
      })}
    </div>
  );
}
