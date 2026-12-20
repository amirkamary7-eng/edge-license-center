import { X } from 'lucide-react';
import { useEffect, type ReactNode } from 'react';

export interface BottomSheetProps {
  open: boolean;
  onClose: () => void;
  title: string;
  description?: string;
  closeLabel: string;
  dataTestId?: string;
  children?: ReactNode;
  footer?: ReactNode;
}

/**
 * Mobile-first Bottom Sheet (expands cleanly into a centered modal sheet on desktop).
 * Supports Escape key dismissal, backdrop tap, body scroll locking, and Telegram safe-area clearance.
 */
export function BottomSheet({
  open,
  onClose,
  title,
  description,
  closeLabel,
  dataTestId,
  children,
  footer,
}: BottomSheetProps) {
  useEffect(() => {
    if (!open || typeof window === 'undefined') return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    const prevOverflow =
      typeof document !== 'undefined' && document.body ? document.body.style.overflow : '';
    if (typeof document !== 'undefined' && document.body) {
      document.body.style.overflow = 'hidden';
    }
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      if (typeof document !== 'undefined' && document.body) {
        document.body.style.overflow = prevOverflow;
      }
    };
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      className="edge-backdrop-transition fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/72 backdrop-blur-sm sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-label={title}
      data-testid={dataTestId}
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className="edge-sheet-transition w-full sm:max-w-lg bg-[var(--edge-surface-1)] border-t sm:border border-[var(--edge-border-strong)] rounded-t-3xl sm:rounded-2xl max-h-[86dvh] flex flex-col overflow-hidden edge-safe-bottom-bar shadow-2xl">
        {/* Mobile grab handle */}
        <div className="sm:hidden flex justify-center pt-3 pb-1 shrink-0" aria-hidden="true">
          <span className="w-10 h-1 rounded-full bg-[var(--edge-border-strong)]" />
        </div>

        {/* Header */}
        <div className="flex items-start justify-between gap-3 px-5 pt-3 pb-3.5 border-b border-[var(--edge-border-subtle)] shrink-0">
          <div className="min-w-0 space-y-1">
            <h2 className="text-base sm:text-lg font-semibold text-[var(--edge-text-primary)] text-balance">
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
            data-testid={dataTestId ? `${dataTestId}-close` : undefined}
            className="min-w-[44px] min-h-[44px] -me-2 -mt-2 flex items-center justify-center rounded-xl text-[var(--edge-text-secondary)] hover:text-[var(--edge-text-primary)] hover:bg-[var(--edge-surface-2)] transition-colors shrink-0"
          >
            <X className="w-4.5 h-4.5" aria-hidden="true" />
          </button>
        </div>

        {/* Independently scrollable body */}
        {children ? (
          <div className="px-5 py-4 overflow-y-auto overscroll-contain text-sm text-[var(--edge-text-primary)] flex-1">
            {children}
          </div>
        ) : null}

        {/* Optional footer actions */}
        {footer ? (
          <div className="px-5 py-3.5 border-t border-[var(--edge-border-subtle)] bg-[var(--edge-surface-2)] shrink-0">
            {footer}
          </div>
        ) : null}
      </div>
    </div>
  );
}
