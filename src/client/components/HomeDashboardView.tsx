import {
  Bell,
  ChevronRight,
  CreditCard,
  Headphones,
  Link2,
  ReceiptText,
  ShieldCheck,
  Smartphone,
  Sparkles,
} from 'lucide-react';
import { TELEGRAM_BOT_HANDLE } from '../../shared/constants';
import type { AuthSessionResponse } from '../../shared/types';
import { getShellDictionary } from '../i18n/dictionaries';
import {
  formatLocalizedDate,
  formatLocalizedNumber,
  type AppLocale,
} from '../i18n/locale';
import type { PrimaryTab, SecondaryRoute } from '../navigation/router';
import type { TelegramRuntimeSnapshot } from '../telegram/webAppBridge';
import type {
  ActivityFeedEntry,
  DerivedAccountSummary,
} from '../utils/accountData';
import { ActionButton, StatusIndicator, SurfaceCard } from './ui';

export interface HomeDashboardViewProps {
  locale: AppLocale;
  session: AuthSessionResponse | null;
  runtime: TelegramRuntimeSnapshot;
  summary: DerivedAccountSummary;
  recentActivity: ActivityFeedEntry[];
  unreadNotificationsCount: number;
  onSelectTab: (tab: PrimaryTab) => void;
  onPushRoute: (route: SecondaryRoute) => void;
}

function getInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return 'E';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0] ?? ''}${parts[1][0] ?? ''}`.toUpperCase();
}

export function HomeDashboardView({
  locale,
  session,
  runtime,
  summary,
  recentActivity,
  unreadNotificationsCount,
  onSelectTab,
  onPushRoute,
}: HomeDashboardViewProps) {
  const t = getShellDictionary(locale);
  const isAuthenticated = Boolean(session?.authenticated);

  const firstName = session?.user.first_name ?? runtime.displayUserHint.firstName;
  const lastName = session?.user.last_name ?? runtime.displayUserHint.lastName;
  const fullName = [firstName, lastName].filter(Boolean).join(' ').trim();
  const username = session?.user.username ?? runtime.displayUserHint.username;
  const photoUrl = runtime.displayUserHint.photoUrl;
  const languageCode = session?.user.language_code ?? runtime.displayUserHint.languageCode;
  const isTelegramPremium = runtime.displayUserHint.isPremium;

  const isPro = summary.tier === 'PRO';
  const quotaMax = Math.max(summary.deviceLimit, summary.activeDevicesCount);

  return (
    <div className="space-y-4">
      {/* 1. Hero Identity & Account Tier Card */}
      <SurfaceCard variant="hero" className="space-y-3.5">
        <div className="flex items-start justify-between gap-2.5">
          <div className="flex items-start gap-3 min-w-0 flex-1">
            {photoUrl ? (
              <img
                src={photoUrl}
                alt={fullName || t.brand.shortName}
                referrerPolicy="no-referrer"
                className="w-12 h-12 rounded-2xl object-cover border border-[var(--edge-border-gold)] shrink-0"
              />
            ) : (
              <span
                aria-hidden="true"
                className="w-12 h-12 rounded-2xl bg-[var(--edge-surface-elevated)] border border-[var(--edge-border-gold)] text-[var(--edge-gold)] text-sm font-bold flex items-center justify-center shrink-0"
              >
                {getInitials(fullName || 'EDGE')}
              </span>
            )}

            <div className="min-w-0 flex-1 space-y-1">
              <div className="flex flex-wrap items-start gap-1.5">
                <h2 className="text-base sm:text-lg font-semibold text-[var(--edge-text-primary)] leading-snug line-clamp-2 text-balance">
                  {fullName || t.home.guestTitle}
                </h2>
                {isTelegramPremium ? (
                  <span
                    className="inline-flex items-center gap-1 text-[11px] font-medium text-[var(--edge-gold)] mt-1"
                    title={t.home.telegramPremiumLabel}
                  >
                    <Sparkles className="w-3.5 h-3.5" aria-hidden="true" />
                    <span className="sr-only">{t.home.telegramPremiumLabel}</span>
                  </span>
                ) : null}
              </div>

              <div className="flex flex-wrap items-center gap-1.5 text-xs text-[var(--edge-text-secondary)]">
                {username ? (
                  <span dir="ltr" className="font-mono">
                    @{username}
                  </span>
                ) : isAuthenticated ? (
                  <span>{t.common.verifiedViaTelegram}</span>
                ) : (
                  <span dir="ltr" className="font-mono inline-block">
                    {TELEGRAM_BOT_HANDLE}
                  </span>
                )}
                {languageCode ? (
                  <>
                    <span aria-hidden="true">·</span>
                    <span dir="ltr" className="font-mono uppercase">
                      {languageCode}
                    </span>
                  </>
                ) : null}
              </div>
            </div>
          </div>

          {/* Account Tier Mark (PRO / FREE) */}
          <div
            data-testid="home-account-tier"
            className={`px-2.5 py-1 rounded-lg text-[11px] font-bold tracking-[0.08em] border shrink-0 ${
              isPro
                ? 'bg-[#D4AF37]/15 border-[var(--edge-border-gold)] text-[var(--edge-gold)]'
                : 'bg-[var(--edge-surface-2)] border-[var(--edge-border-strong)] text-[var(--edge-text-secondary)]'
            }`}
          >
            <span dir="ltr" className="inline-block">
              {isPro ? t.home.proBadge : t.home.freeBadge}
            </span>
          </div>
        </div>

        {/* Connected App Status Strip */}
        <div
          data-testid="home-connection-strip"
          className="rounded-xl bg-[var(--edge-surface-1)]/75 border border-[var(--edge-border-subtle)] px-3.5 py-2.5 flex flex-col min-[420px]:flex-row min-[420px]:items-center justify-between gap-2.5"
        >
          <div className="min-w-0 space-y-0.5">
            <StatusIndicator
              tone={summary.isAppConnected ? 'turquoise' : isAuthenticated ? 'gold' : 'guest'}
              label={
                summary.isAppConnected
                  ? t.home.connectedBannerTitle
                  : t.home.unlinkedBannerTitle
              }
              detail={
                summary.isAppConnected
                  ? `${formatLocalizedNumber(summary.activeDevicesCount, locale)} ${t.subscription.devicePlural}`
                  : isAuthenticated
                    ? t.common.verifiedViaTelegram
                    : undefined
              }
            />
            {!summary.isAppConnected ? (
              <p className="text-xs text-[var(--edge-text-secondary)] leading-relaxed">
                {t.home.unlinkedBannerBody}
              </p>
            ) : null}
          </div>

          <button
            type="button"
            data-testid="home-connect-cta"
            onClick={() => onPushRoute({ id: 'account_pairing' })}
            className="w-full min-[420px]:w-auto min-h-[38px] px-3.5 rounded-lg bg-[var(--edge-surface-elevated)] hover:brightness-110 border border-[var(--edge-border-strong)] text-xs font-medium text-[var(--edge-text-primary)] whitespace-nowrap shrink-0 flex items-center justify-center"
          >
            {summary.isAppConnected ? t.home.actionManageDevices : t.home.guestConnectCta}
          </button>
        </div>
      </SurfaceCard>

      {/* 2. Subscription & Device Overviews (2-Column Responsive Grid) */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
        {/* Subscription Overview Card */}
        <SurfaceCard variant="default" className="flex flex-col justify-between gap-3.5">
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-[var(--edge-text-secondary)]">
                {t.home.subscriptionCardTitle}
              </span>
              <StatusIndicator
                tone={
                  summary.state === 'active'
                    ? 'turquoise'
                    : summary.state === 'pending_payment'
                      ? 'warning'
                      : summary.state === 'expired'
                        ? 'danger'
                        : 'neutral'
                }
                label={
                  summary.state === 'active'
                    ? t.home.activeSubLabel
                    : summary.state === 'pending_payment'
                      ? t.home.pendingSubLabel
                      : summary.state === 'expired'
                        ? t.home.expiredSubLabel
                        : t.home.freeSubLabel
                }
              />
            </div>

            {summary.state === 'active' ? (
              <div className="space-y-1">
                <div className="text-base font-semibold text-[var(--edge-text-primary)]">
                  {summary.activePlan
                    ? locale === 'fa'
                      ? summary.activePlan.name_fa
                      : summary.activePlan.name_en
                    : t.home.proBadge}
                </div>
                {summary.expiresAt ? (
                  <p className="text-xs text-[var(--edge-text-secondary)] tabular-nums">
                    {t.home.expiresLabel}: {formatLocalizedDate(summary.expiresAt, locale)}
                    {summary.remainingDays !== null ? (
                      <>
                        {' · '}
                        {formatLocalizedNumber(summary.remainingDays, locale)}{' '}
                        {t.home.remainingDaysUnit}
                      </>
                    ) : null}
                  </p>
                ) : null}
              </div>
            ) : summary.state === 'pending_payment' && summary.pendingOrder ? (
              <div className="space-y-1">
                <div dir="ltr" className="text-sm font-mono font-semibold text-[var(--edge-gold)]">
                  {summary.pendingOrder.order_code}
                </div>
                <p className="text-xs text-[var(--edge-text-secondary)]">
                  ${summary.pendingOrder.expected_amount_usd} USDC · {summary.pendingOrder.status}
                </p>
              </div>
            ) : (
              <p className="text-sm text-[var(--edge-text-secondary)] leading-relaxed">
                {summary.state === 'expired'
                  ? t.subscription.expiredPlanBanner
                  : t.home.subscriptionEmptyText}
              </p>
            )}
          </div>

          <div className="pt-1">
            {summary.state === 'pending_payment' ? (
              <ActionButton
                variant="primary"
                size="sm"
                fullWidth
                leadingIcon={<ReceiptText className="w-4 h-4" />}
                onClick={() =>
                  onPushRoute({
                    id: 'orders',
                    orderCode: summary.pendingOrder?.order_code,
                  })
                }
              >
                {t.home.completeOrderCta}
              </ActionButton>
            ) : (
              <ActionButton
                variant={summary.state === 'active' ? 'secondary' : 'primary'}
                size="sm"
                fullWidth
                leadingIcon={<CreditCard className="w-4 h-4" />}
                onClick={() => onSelectTab('subscription')}
              >
                {summary.state === 'active' || summary.state === 'expired'
                  ? t.home.renewCta
                  : t.home.upgradeCta}
              </ActionButton>
            )}
          </div>
        </SurfaceCard>

        {/* Device Overview Card */}
        <SurfaceCard variant="default" className="flex flex-col justify-between gap-3.5">
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-[var(--edge-text-secondary)]">
                {t.home.licenseCardTitle}
              </span>
              <span
                dir="ltr"
                className="text-xs font-mono tabular-nums text-[var(--edge-turquoise)] font-semibold"
              >
                {formatLocalizedNumber(summary.activeDevicesCount, locale)} /{' '}
                {formatLocalizedNumber(quotaMax, locale)}
              </span>
            </div>

            {summary.boundDevices.length > 0 ? (
              <div className="space-y-1">
                <div className="text-base font-semibold text-[var(--edge-text-primary)] truncate">
                  {summary.boundDevices[0]?.device_model ?? t.devices.title}
                </div>
                <p className="text-xs text-[var(--edge-text-secondary)] tabular-nums">
                  {t.home.lastConnectionLabel}:{' '}
                  {summary.lastDeviceActivityAt
                    ? formatLocalizedDate(summary.lastDeviceActivityAt, locale)
                    : '—'}
                </p>
              </div>
            ) : (
              <p className="text-sm text-[var(--edge-text-secondary)] leading-relaxed">
                {t.home.licenseEmptyText}
              </p>
            )}
          </div>

          <div className="pt-1">
            <ActionButton
              variant="secondary"
              size="sm"
              fullWidth
              leadingIcon={<Smartphone className="w-4 h-4" />}
              onClick={() => onSelectTab('devices')}
            >
              {t.home.actionManageDevices}
            </ActionButton>
          </div>
        </SurfaceCard>
      </div>

      {/* 3. Quick Access & Notification Center Shortcut */}
      <SurfaceCard variant="default" padded={false} className="divide-y divide-[var(--edge-border-subtle)] overflow-hidden">
        <button
          type="button"
          onClick={() => onPushRoute({ id: 'notifications' })}
          className="w-full min-h-[54px] px-4 py-3 flex items-center justify-between gap-3 text-start hover:bg-[var(--edge-surface-2)] transition-colors"
        >
          <div className="flex items-center gap-3 min-w-0">
            <span
              className="w-9 h-9 rounded-xl bg-[var(--edge-surface-2)] border border-[var(--edge-border-subtle)] flex items-center justify-center text-[var(--edge-gold)] shrink-0"
              aria-hidden="true"
            >
              <Bell className="w-4 h-4" />
            </span>
            <div className="min-w-0">
              <div className="text-sm font-medium text-[var(--edge-text-primary)] truncate">
                {t.home.notificationsLabel}
              </div>
              <div className="text-xs text-[var(--edge-text-secondary)] tabular-nums">
                {unreadNotificationsCount > 0
                  ? `${formatLocalizedNumber(unreadNotificationsCount, locale)} ${t.home.unreadLabel}`
                  : t.notifications.subtitle}
              </div>
            </div>
          </div>
          <ChevronRight
            className="w-4 h-4 text-[var(--edge-text-muted)] shrink-0 rtl:rotate-180"
            aria-hidden="true"
          />
        </button>

        <button
          type="button"
          onClick={() => onPushRoute({ id: 'orders' })}
          className="w-full min-h-[54px] px-4 py-3 flex items-center justify-between gap-3 text-start hover:bg-[var(--edge-surface-2)] transition-colors"
        >
          <div className="flex items-center gap-3 min-w-0">
            <span
              className="w-9 h-9 rounded-xl bg-[var(--edge-surface-2)] border border-[var(--edge-border-subtle)] flex items-center justify-center text-[var(--edge-turquoise)] shrink-0"
              aria-hidden="true"
            >
              <ReceiptText className="w-4 h-4" />
            </span>
            <div className="min-w-0">
              <div className="text-sm font-medium text-[var(--edge-text-primary)] truncate">
                {t.home.actionViewOrders}
              </div>
              <div className="text-xs text-[var(--edge-text-secondary)] truncate">
                {t.orders.subtitle}
              </div>
            </div>
          </div>
          <ChevronRight
            className="w-4 h-4 text-[var(--edge-text-muted)] shrink-0 rtl:rotate-180"
            aria-hidden="true"
          />
        </button>

        <button
          type="button"
          onClick={() => onSelectTab('support')}
          className="w-full min-h-[54px] px-4 py-3 flex items-center justify-between gap-3 text-start hover:bg-[var(--edge-surface-2)] transition-colors"
        >
          <div className="flex items-center gap-3 min-w-0">
            <span
              className="w-9 h-9 rounded-xl bg-[var(--edge-surface-2)] border border-[var(--edge-border-subtle)] flex items-center justify-center text-[var(--edge-gold)] shrink-0"
              aria-hidden="true"
            >
              <Headphones className="w-4 h-4" />
            </span>
            <div className="min-w-0">
              <div className="text-sm font-medium text-[var(--edge-text-primary)] truncate">
                {t.home.actionContactSupport}
              </div>
              <div className="text-xs text-[var(--edge-text-secondary)] truncate">
                {t.support.subtitle}
              </div>
            </div>
          </div>
          <ChevronRight
            className="w-4 h-4 text-[var(--edge-text-muted)] shrink-0 rtl:rotate-180"
            aria-hidden="true"
          />
        </button>

        {session?.adminRole ? (
          <button
            type="button"
            onClick={() => onPushRoute({ id: 'owner' })}
            className="w-full min-h-[54px] px-4 py-3 flex items-center justify-between gap-3 text-start hover:bg-[var(--edge-surface-2)] transition-colors"
          >
            <div className="flex items-center gap-3 min-w-0">
              <span
                className="w-9 h-9 rounded-xl bg-[#D4AF37]/10 border border-[var(--edge-border-gold)] flex items-center justify-center text-[var(--edge-gold)] shrink-0"
                aria-hidden="true"
              >
                <ShieldCheck className="w-4 h-4" />
              </span>
              <div className="min-w-0">
                <div className="text-sm font-medium text-[var(--edge-text-primary)] truncate">
                  {t.account.ownerConsoleShortcut}
                </div>
                <div className="text-xs text-[var(--edge-text-secondary)] truncate">
                  {t.account.ownerConsoleHint}
                </div>
              </div>
            </div>
            <ChevronRight
              className="w-4 h-4 text-[var(--edge-text-muted)] shrink-0 rtl:rotate-180"
              aria-hidden="true"
            />
          </button>
        ) : null}
      </SurfaceCard>

      {/* 4. Recent Activity (Strictly Truthful) */}
      <SurfaceCard variant="default" className="space-y-3">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-sm font-semibold text-[var(--edge-text-primary)]">
            {t.home.recentActivityTitle}
          </h3>
          {recentActivity.length > 0 ? (
            <button
              type="button"
              onClick={() => onPushRoute({ id: 'orders' })}
              className="text-xs font-medium text-[var(--edge-gold)] hover:underline"
            >
              {t.home.actionViewOrders}
            </button>
          ) : null}
        </div>

        {recentActivity.length === 0 ? (
          <div className="flex items-center gap-2.5 py-2 text-sm text-[var(--edge-text-secondary)]">
            <Link2 className="w-4 h-4 text-[var(--edge-text-muted)] shrink-0" aria-hidden="true" />
            <span>{t.home.recentActivityEmpty}</span>
          </div>
        ) : (
          <ul className="divide-y divide-[var(--edge-border-subtle)]">
            {recentActivity.map((item) => (
              <li
                key={item.id}
                className="py-2.5 first:pt-0 last:pb-0 flex items-start justify-between gap-3"
              >
                <div className="min-w-0 space-y-0.5">
                  <div className="text-sm font-medium text-[var(--edge-text-primary)] truncate">
                    {locale === 'fa' ? item.titleFa : item.titleEn}
                  </div>
                  <div className="text-xs text-[var(--edge-text-secondary)] truncate">
                    {item.detail}
                  </div>
                </div>
                <div className="text-end shrink-0 space-y-0.5">
                  <div dir="ltr" className="text-[11px] font-mono text-[var(--edge-turquoise)]">
                    {item.status}
                  </div>
                  <div className="text-[11px] text-[var(--edge-text-muted)] tabular-nums">
                    {formatLocalizedDate(item.timestamp, locale)}
                  </div>
                </div>
              </li>
            ))}
          </ul>
        )}
      </SurfaceCard>
    </div>
  );
}
