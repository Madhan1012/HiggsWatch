import { useEffect } from 'react';

interface ConfirmDialogProps {
  open: boolean;
  title: string;
  description: string;
  confirmLabel: string;
  destructive?: boolean;
  children?: React.ReactNode;
  onCancel: () => void;
  onConfirm: () => void;
}

export function ConfirmDialog({
  open,
  title,
  description,
  confirmLabel,
  destructive = false,
  children,
  onCancel,
  onConfirm,
}: ConfirmDialogProps) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onCancel();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onCancel]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-[70] flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="confirm-dialog-title"
    >
      <button
        type="button"
        aria-label="Cancel dialog"
        onClick={onCancel}
        className="fixed inset-0 backdrop-blur-[8px]"
        style={{ backgroundColor: 'var(--backdrop)' }}
      />

      <div
        className="tv-vibrancy-strong animate-tv-modal relative z-10 w-full max-w-[420px] rounded-[20px] p-6"
        style={{
          boxShadow: 'var(--shadow-modal), inset 0 0 0 1px var(--hairline-strong)',
        }}
      >
        <h2
          id="confirm-dialog-title"
          className="font-display text-[19px] font-bold"
          style={{ color: 'var(--label)' }}
        >
          {title}
        </h2>
        <p
          className="mt-2 text-[14px] leading-relaxed"
          style={{ color: 'var(--label-2)' }}
        >
          {description}
        </p>

        {children && <div className="mt-4">{children}</div>}

        <div className="mt-6 flex items-center justify-end gap-2.5">
          <button
            type="button"
            onClick={onCancel}
            className="tv-btn-glass rounded-full px-4 py-2 text-[13.5px] font-medium cursor-pointer"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={onConfirm}
            className={`rounded-full px-5 py-2 text-[13.5px] font-semibold cursor-pointer transition-transform active:scale-95 ${
              destructive ? 'text-white' : 'tv-btn-primary'
            }`}
            style={destructive ? { backgroundColor: 'var(--red)' } : undefined}
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
