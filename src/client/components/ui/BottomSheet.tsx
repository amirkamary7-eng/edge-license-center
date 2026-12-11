import { X } from 'lucide-react';
import { useEffect, type ReactNode } from 'react';

export interface BottomSheetProps {
  open: boolean;
  onClose: () => void;
  title: string;
  description?: string;
  closeLabel: string;
  children?: ReactNode;
  footer?: ReactNode;
}

/**
 * Mobile-first Bottom Sheet (expands cleanly into a centered modal sheet on desktop).
 * Supports Escape key dismissal, backdrop tap, and Telegram safe-area bottom clearance.
 */
export function BottomSheet({
  open,
  onClose,
  title,
  description,
  closeLabel,
  children,
  footer,
}: BottomSheetProps) {
  useEffect(() => {
    if (!open || typeof window === 'undefined') return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/65 backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
      aria-label={title}
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className="edge-sheet-transition w-full sm:max-w-md bg-[var(--edge-surface-1)] border-t sm:border border-[var(--edge-border-strong)] rounded-t-3xl sm:rounded-2xl max-h-[85dvh] flex flex-col overflow-hidden edge-safe-bottom-bar">
        {/* Mobile grab handle */}
        <div className="sm:hidden flex justify-center pt-3 pb-1" aria-hidden="true">
          <span className="w-10 h-1 rounded-full bg-[var(--edge-border-strong)]" />
        </div>

        {/* Header */}
        <div className="flex items-start justify-between gap-3 px-5 pt-3 pb-3 border-b border-[var(--edge-border-subtle)]">
          <div className="min-w-0 space-y-1">
            <h2 className="text-base font-semibold text-[var(--edge-text-primary)] text-balance">
              {title}
            </h2>
            {description ? (
              <p className="text-xs text-[var(--edge-text-secondary)] leading-relaxed">
                {description}
              </p>
            ) : null}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={closeLabel}
            className="min-w-[44px] min-h-[44px] -me-2 -mt-2 flex items-center justify-center rounded-xl text-[var(--edge-text-secondary)] hover:text-[var(--edge-text-primary)] hover:bg-[var(--edge-surface-2)] transition-colors shrink-0"
          >
            <X className="w-4 h-4" aria-hidden="true" />
          </button>
        </div>

        {/* Body */}
        {children ? (
          <div className="px-5 py-4 overflow-y-auto text-sm text-[var(--edge-text-primary)]">
            {children}
          </div>
        ) : null}

        {/* Footer Actions */}
        {footer ? (
          <div className="px-5 py-4 border-t border-[var(--edge-border-subtle)] bg-[var(--edge-surface-2)]">
            {footer}
          </div>
        ) : null}
      </div>
    </div>
  );
}
