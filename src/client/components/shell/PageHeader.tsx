import { Bell, ChevronLeft, Shield } from 'lucide-react';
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
  connectionStatus?: {
    connected: boolean;
    label: string;
  } | null;
  unreadNotificationsCount?: number;
  notificationsLabel?: string;
  onOpenNotifications?: () => void;
  endSlot?: ReactNode;
}

function getInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return 'E';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0] ?? ''}${parts[1][0] ?? ''}`.toUpperCase();
}

/**
 * Compact mobile-first translucent glass header (`h-14` / 56px).
 * Displays brand/page title, real connection state, notification icon with unread counter,
 * and optional end action / Telegram identity avatar.
 */
export function PageHeader({
  title,
  isBrandHeader = false,
  canGoBack = false,
  backLabel = 'Back',
  onBack,
  userAvatar,
  connectionStatus,
  unreadNotificationsCount = 0,
  notificationsLabel = 'Notifications',
  onOpenNotifications,
  endSlot,
}: PageHeaderProps) {
  return (
    <header className="sticky top-0 z-30 h-14 edge-glass-header backdrop-blur-md">
      <div className="h-full w-full max-w-[1040px] mx-auto px-4 sm:px-6 flex items-center justify-between gap-2.5">
        {/* Start zone: Back control or Brand / Page Title */}
        <div className="flex items-center gap-2.5 min-w-0">
          {canGoBack && onBack ? (
            <button
              type="button"
              onClick={onBack}
              aria-label={backLabel}
              className="min-w-[44px] min-h-[44px] -ms-2.5 flex items-center justify-center rounded-xl text-[var(--edge-text-secondary)] hover:text-[var(--edge-text-primary)] hover:bg-[var(--edge-surface-2)] transition-colors shrink-0"
            >
              <ChevronLeft className="w-5 h-5 rtl:rotate-180" aria-hidden="true" />
            </button>
          ) : isBrandHeader ? (
            <span
              className="w-8 h-8 rounded-xl bg-[var(--edge-surface-2)] border border-[var(--edge-border-gold)] flex items-center justify-center shrink-0"
              aria-hidden="true"
            >
              <Shield className="w-4 h-4 text-[var(--edge-gold)]" />
            </span>
          ) : null}

          <div className="min-w-0">
            <h1
              className={`truncate whitespace-nowrap ${
                isBrandHeader
                  ? 'text-sm font-semibold tracking-[0.06em] text-[var(--edge-text-primary)]'
                  : 'text-base font-semibold text-[var(--edge-text-primary)]'
              }`}
            >
              {title}
            </h1>
            {isBrandHeader && connectionStatus ? (
              <div className="flex items-center gap-1.5 text-[11px] leading-none mt-0.5">
                <span
                  aria-hidden="true"
                  className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                    connectionStatus.connected
                      ? 'bg-[var(--edge-turquoise)]'
                      : 'bg-[var(--edge-text-muted)]'
                  }`}
                />
                <span
                  className={`truncate ${
                    connectionStatus.connected
                      ? 'text-[var(--edge-turquoise)]'
                      : 'text-[var(--edge-text-secondary)]'
                  }`}
                >
                  {connectionStatus.label}
                </span>
              </div>
            ) : null}
          </div>
        </div>

        {/* End zone: Notifications button, optional slot & Telegram avatar */}
        <div className="flex items-center gap-1.5 shrink-0">
          {endSlot}

          {onOpenNotifications ? (
            <button
              type="button"
              onClick={onOpenNotifications}
              aria-label={
                unreadNotificationsCount > 0
                  ? `${notificationsLabel} (${unreadNotificationsCount})`
                  : notificationsLabel
              }
              data-testid="header-notifications-btn"
              className="relative min-w-[44px] min-h-[44px] flex items-center justify-center rounded-xl text-[var(--edge-text-secondary)] hover:text-[var(--edge-text-primary)] hover:bg-[var(--edge-surface-2)] transition-colors shrink-0"
            >
              <Bell className="w-[18px] h-[18px]" aria-hidden="true" />
              {unreadNotificationsCount > 0 ? (
                <span
                  data-testid="header-notifications-badge"
                  dir="ltr"
                  className="absolute top-1.5 end-1.5 min-w-[16px] h-4 px-1 rounded-full bg-[var(--edge-gold-solid)] text-[var(--edge-gold-on-solid)] text-[10px] font-bold font-mono tabular-nums flex items-center justify-center leading-none"
                >
                  {unreadNotificationsCount > 99 ? '99+' : unreadNotificationsCount}
                </span>
              ) : null}
            </button>
          ) : null}

          {userAvatar ? (
            <div className="flex items-center gap-2 ps-0.5">
              {userAvatar.username ? (
                <span
                  dir="ltr"
                  className="hidden sm:inline text-xs text-[var(--edge-text-secondary)] font-mono max-w-[140px] truncate"
                >
                  @{userAvatar.username}
                </span>
              ) : null}
              {userAvatar.photoUrl ? (
                <img
                  src={userAvatar.photoUrl}
                  alt={userAvatar.displayName}
                  referrerPolicy="no-referrer"
                  className="w-8 h-8 rounded-full object-cover border border-[var(--edge-border-strong)] shrink-0"
                />
              ) : (
                <span
                  aria-label={userAvatar.displayName}
                  className="w-8 h-8 rounded-full bg-[var(--edge-surface-elevated)] border border-[var(--edge-border-gold)] text-[var(--edge-gold)] text-xs font-semibold flex items-center justify-center shrink-0"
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
