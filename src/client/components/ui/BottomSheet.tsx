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
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/70 backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
      aria-label={title}
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className="edge-sheet-transition w-full sm:max-w-md bg-[#0D1522] border-t sm:border border-white/[0.1] rounded-t-3xl sm:rounded-2xl max-h-[85dvh] flex flex-col overflow-hidden edge-safe-bottom-bar">
        {/* Mobile grab handle */}
        <div className="sm:hidden flex justify-center pt-3 pb-1" aria-hidden="true">
          <span className="w-10 h-1 rounded-full bg-white/15" />
        </div>

        {/* Header */}
        <div className="flex items-start justify-between gap-3 px-5 pt-3 pb-3 border-b border-white/[0.07]">
          <div className="min-w-0 space-y-1">
            <h2 className="text-base font-semibold text-[#F3F5F8] text-balance">{title}</h2>
            {description ? (
              <p className="text-xs text-[#9AA6BA] leading-relaxed">{description}</p>
            ) : null}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={closeLabel}
            className="min-w-[44px] min-h-[44px] -me-2 -mt-2 flex items-center justify-center rounded-xl text-[#9AA6BA] hover:text-[#F3F5F8] hover:bg-white/[0.05] transition-colors shrink-0"
          >
            <X className="w-4 h-4" aria-hidden="true" />
          </button>
        </div>

        {/* Body */}
        {children ? (
          <div className="px-5 py-4 overflow-y-auto text-sm text-[#CBD5E1]">{children}</div>
        ) : null}

        {/* Footer Actions */}
        {footer ? (
          <div className="px-5 py-4 border-t border-white/[0.07] bg-[#080E18]/80">{footer}</div>
        ) : null}
      </div>
    </div>
  );
}
