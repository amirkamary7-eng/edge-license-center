import { ChevronLeft, Shield } from 'lucide-react';
import type { ReactNode } from 'react';

export interface PageHeaderProps {
  title: string;
  isBrandHeader?: boolean;
  canGoBack?: boolean;
  backLabel?: string;
  onBack?: () => void;
  userAvatar?: {
    displayName: string;
    username?: string | null;
    photoUrl?: string | null;
  } | null;
  endSlot?: ReactNode;
}

function getInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return 'E';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0] ?? ''}${parts[1][0] ?? ''}`.toUpperCase();
}

/**
 * Compact mobile-first sticky header (`h-14` / 56px).
 * Keeps aggregate sticky chrome <= 15% of mobile viewport alongside BottomNav.
 */
export function PageHeader({
  title,
  isBrandHeader = false,
  canGoBack = false,
  backLabel = 'Back',
  onBack,
  userAvatar,
  endSlot,
}: PageHeaderProps) {
  return (
    <header className="sticky top-0 z-30 h-14 bg-[#03060B]/92 backdrop-blur-md border-b border-white/[0.07]">
      <div className="h-full w-full max-w-[1040px] mx-auto px-4 sm:px-6 flex items-center justify-between gap-3">
        {/* Start zone: Back control or Brand / Page Title */}
        <div className="flex items-center gap-2.5 min-w-0">
          {canGoBack && onBack ? (
            <button
              type="button"
              onClick={onBack}
              aria-label={backLabel}
              className="min-w-[44px] min-h-[44px] -ms-2.5 flex items-center justify-center rounded-xl text-[#CBD5E1] hover:text-[#F3F5F8] hover:bg-white/[0.05] transition-colors shrink-0"
            >
              <ChevronLeft className="w-5 h-5 rtl:rotate-180" aria-hidden="true" />
            </button>
          ) : isBrandHeader ? (
            <span
              className="w-8 h-8 rounded-xl bg-[#0D1522] border border-[#D4AF37]/30 flex items-center justify-center shrink-0"
              aria-hidden="true"
            >
              <Shield className="w-4 h-4 text-[#D4AF37]" />
            </span>
          ) : null}

          <h1
            className={`truncate whitespace-nowrap ${
              isBrandHeader
                ? 'text-sm font-semibold tracking-[0.06em] text-[#F3F5F8]'
                : 'text-base font-semibold text-[#F3F5F8]'
            }`}
          >
            {title}
          </h1>
        </div>

        {/* End zone: Optional contextual action + verified Telegram identity avatar */}
        <div className="flex items-center gap-2 shrink-0">
          {endSlot}
          {userAvatar ? (
            <div className="flex items-center gap-2 ps-1">
              {userAvatar.username ? (
                <span
                  dir="ltr"
                  className="hidden sm:inline text-xs text-[#9AA6BA] font-mono max-w-[140px] truncate"
                >
                  @{userAvatar.username}
                </span>
              ) : null}
              {userAvatar.photoUrl ? (
                <img
                  src={userAvatar.photoUrl}
                  alt={userAvatar.displayName}
                  referrerPolicy="no-referrer"
                  className="w-8 h-8 rounded-full object-cover border border-white/[0.12] shrink-0"
                />
              ) : (
                <span
                  aria-label={userAvatar.displayName}
                  className="w-8 h-8 rounded-full bg-[#121C2B] border border-[#D4AF37]/30 text-[#F0D27A] text-xs font-semibold flex items-center justify-center shrink-0"
                >
                  {getInitials(userAvatar.displayName)}
                </span>
              )}
            </div>
          ) : null}
        </div>
      </div>
    </header>
  );
}
