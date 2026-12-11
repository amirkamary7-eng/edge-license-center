import {
  ChevronRight,
  Clock,
  CreditCard,
  Globe,
  Headphones,
  KeyRound,
  Link2,
  LogOut,
  ReceiptText,
  ShieldCheck,
  Smartphone,
} from 'lucide-react';
import { useState } from 'react';
import { FIXED_PLANS, TELEGRAM_BOT_HANDLE } from '../../../shared/constants';
import type {
  AuthSessionResponse,
  NotificationRecord,
  OrderRecord,
  PaymentRecord,
  SupportTicketRecord,
} from '../../../shared/types';
import type { PublicConfigResponse } from '../../api';
import { getShellDictionary } from '../../i18n/dictionaries';
import {
  formatLocalizedNumber,
  formatUsdcDisplay,
  type AppLocale,
} from '../../i18n/locale';
import type { PrimaryTab, SecondaryRoute } from '../../navigation/router';
import {
  closeTelegramMiniApp,
  type TelegramRuntimeSnapshot,
} from '../../telegram/webAppBridge';
import type { ThemeMode } from '../../theme/theme';
import { AdminView } from '../AdminView';
import { NotificationsView } from '../NotificationsView';
import { OrdersHistoryView } from '../OrdersHistoryView';
import { SettingsView } from '../SettingsView';
import { SupportCenterView } from '../SupportCenterView';
import {
  ActionButton,
  ConfirmDialog,
  StateBlock,
  StatusIndicator,
  SurfaceCard,
} from '../ui';

interface CommonShellProps {
  locale: AppLocale;
  session: AuthSessionResponse | null;
  runtime: TelegramRuntimeSnapshot;
  onSelectTab: (tab: PrimaryTab) => void;
  onPushRoute: (route: SecondaryRoute) => void;
}

function QuickActionRow({
  icon,
  label,
  hint,
  onClick,
}: {
  icon: React.ReactNode;
  label: string;
  hint?: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="w-full min-h-[54px] px-4 py-3 flex items-center justify-between gap-3 text-start hover:bg-white/[0.03] active:bg-white/[0.05] transition-colors"
    >
      <div className="flex items-center gap-3 min-w-0">
        <span
          className="w-9 h-9 rounded-xl bg-[#121C2B] border border-white/[0.08] flex items-center justify-center text-[#D4AF37] shrink-0"
          aria-hidden="true"
        >
          {icon}
        </span>
        <div className="min-w-0">
          <div className="text-sm font-medium text-[#F3F5F8] truncate">{label}</div>
          {hint ? <div className="text-xs text-[#9AA6BA] truncate mt-0.5">{hint}</div> : null}
        </div>
      </div>
      <ChevronRight
        className="w-4 h-4 text-[#64748B] shrink-0 rtl:rotate-180"
        aria-hidden="true"
      />
    </button>
  );
}

/**
 * 1. Home Shell — Honest Guest / Verified-Unlinked Dashboard foundation.
 * Zero fake subscriptions, payments, devices, or activity records.
 */
export function HomeShellView({
  locale,
  session,
  onSelectTab,
  onPushRoute,
}: CommonShellProps) {
  const t = getShellDictionary(locale);
  const isAuthenticated = Boolean(session?.authenticated);

  return (
    <div className="space-y-5">
      {/* Dominant Focal Anchor: Account Status Hero */}
      <SurfaceCard variant="hero" className="space-y-4">
        <StatusIndicator
          tone={isAuthenticated ? 'turquoise' : 'guest'}
          label={isAuthenticated ? t.common.authenticatedStatus : t.common.guestStatus}
          detail={isAuthenticated ? t.common.verifiedViaTelegram : TELEGRAM_BOT_HANDLE}
        />

        <div className="space-y-2">
          <h2 className="text-xl sm:text-2xl font-semibold text-[#F3F5F8] tracking-tight text-balance">
            {isAuthenticated ? t.home.authenticatedTitle : t.home.guestTitle}
          </h2>
          <p className="text-sm text-[#9AA6BA] leading-relaxed max-w-2xl">
            {isAuthenticated ? t.home.authenticatedSubtitle : t.home.guestSubtitle}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 pt-1">
          <ActionButton
            variant="primary"
            leadingIcon={<Link2 className="w-4 h-4" />}
            onClick={() => onPushRoute({ id: 'account_pairing' })}
          >
            {t.home.guestConnectCta}
          </ActionButton>
          <ActionButton
            variant="secondary"
            onClick={() => onSelectTab('subscription')}
          >
            {t.home.guestPlansCta}
          </ActionButton>
        </div>
      </SurfaceCard>

      {/* Responsive 2-column summary grid on desktop, single column on mobile */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <SurfaceCard variant="default" className="space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-sm font-semibold text-[#F3F5F8]">
              {t.home.subscriptionCardTitle}
            </h3>
            <StatusIndicator tone="neutral" label={t.common.guestStatus} />
          </div>
          <p className="text-sm text-[#9AA6BA] leading-relaxed">
            {t.home.subscriptionEmptyText}
          </p>
        </SurfaceCard>

        <SurfaceCard variant="default" className="space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-sm font-semibold text-[#F3F5F8]">
              {t.home.licenseCardTitle}
            </h3>
            <StatusIndicator tone="neutral" label={t.common.guestStatus} />
          </div>
          <p className="text-sm text-[#9AA6BA] leading-relaxed">
            {t.home.licenseEmptyText}
          </p>
        </SurfaceCard>
      </div>

      {/* Contextual Quick Actions */}
      <div className="space-y-2.5">
        <h3 className="text-xs font-medium text-[#9AA6BA] px-1">
          {t.home.quickActionsTitle}
        </h3>
        <SurfaceCard variant="default" padded={false} className="divide-y divide-white/[0.06] overflow-hidden">
          <QuickActionRow
            icon={<Link2 className="w-4 h-4" />}
            label={t.home.actionConnectApp}
            onClick={() => onPushRoute({ id: 'account_pairing' })}
          />
          <QuickActionRow
            icon={<CreditCard className="w-4 h-4" />}
            label={t.home.actionManageSubscription}
            onClick={() => onSelectTab('subscription')}
          />
          <QuickActionRow
            icon={<Smartphone className="w-4 h-4" />}
            label={t.home.actionManageDevices}
            onClick={() => onSelectTab('devices')}
          />
          <QuickActionRow
            icon={<ReceiptText className="w-4 h-4" />}
            label={t.home.actionViewOrders}
            onClick={() => onPushRoute({ id: 'orders' })}
          />
          <QuickActionRow
            icon={<Headphones className="w-4 h-4" />}
            label={t.home.actionContactSupport}
            onClick={() => onSelectTab('support')}
          />
        </SurfaceCard>
      </div>

      {/* Recent Activity — Honest Empty State */}
      <SurfaceCard variant="default" className="space-y-2">
        <h3 className="text-sm font-semibold text-[#F3F5F8]">
          {t.home.recentActivityTitle}
        </h3>
        <p className="text-sm text-[#9AA6BA]">{t.home.recentActivityEmpty}</p>
      </SurfaceCard>
    </div>
  );
}

/**
 * 2. Subscription Shell — Displays real authoritative `FIXED_PLANS` pricing
 * (zero invented prices, zero fake active subscriptions).
 */
export function SubscriptionShellView({
  locale,
  onPushRoute,
}: CommonShellProps) {
  const t = getShellDictionary(locale);

  return (
    <div className="space-y-5">
      <div className="space-y-1">
        <h2 className="text-lg font-semibold text-[#F3F5F8]">{t.subscription.title}</h2>
        <p className="text-sm text-[#9AA6BA]">{t.subscription.subtitle}</p>
      </div>

      <StateBlock
        kind="empty"
        title={t.subscription.emptyTitle}
        description={t.subscription.emptyDescription}
        actionLabel={t.subscription.viewOrdersCta}
        actionVariant="secondary"
        onAction={() => onPushRoute({ id: 'orders' })}
      />

      {/* Authoritative Public Plan Reference (read-only in Phase A) */}
      <div className="space-y-3">
        <div className="flex flex-wrap items-baseline justify-between gap-2 px-1">
          <h3 className="text-sm font-semibold text-[#F3F5F8]">
            {t.subscription.plansPreviewTitle}
          </h3>
          <span className="text-xs text-[#9AA6BA]">{t.subscription.plansPreviewHint}</span>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
          {FIXED_PLANS.map((plan) => {
            const isHighlighted = plan.code === 'EDGE_6M';
            const planName = locale === 'fa' ? plan.nameFa : plan.nameEn;
            const deviceLabel =
              plan.maxDevices === 1
                ? t.subscription.deviceSingular
                : t.subscription.devicePlural;

            return (
              <SurfaceCard
                key={plan.code}
                variant={isHighlighted ? 'accentGold' : 'default'}
                className="flex flex-col justify-between gap-3"
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="space-y-1 min-w-0">
                    <div className="text-sm font-semibold text-[#F3F5F8] truncate">
                      {planName}
                    </div>
                    <div className="text-xs text-[#9AA6BA] flex flex-wrap items-center gap-1.5">
                      <span className="tabular-nums">
                        {formatLocalizedNumber(plan.durationDays, locale)}{' '}
                        {locale === 'fa' ? 'روز' : 'days'}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span className="tabular-nums">
                        {formatLocalizedNumber(plan.maxDevices, locale)} {deviceLabel}
                      </span>
                    </div>
                  </div>
                  <div className="text-end shrink-0">
                    <div
                      dir="ltr"
                      className="text-base font-semibold text-[#F0D27A] font-mono tabular-nums"
                    >
                      {formatUsdcDisplay(plan.priceUsd.toFixed(2))}
                    </div>
                    {plan.savingsPercent > 0 ? (
                      <div className="text-xs text-[#55D6C8] mt-0.5 tabular-nums">
                        {t.subscription.savePrefix}{' '}
                        {formatLocalizedNumber(plan.savingsPercent, locale)}%
                      </div>
                    ) : null}
                  </div>
                </div>
              </SurfaceCard>
            );
          })}
        </div>
      </div>
    </div>
  );
}

/**
 * 3. Devices Shell — Honest empty state prepared for future Pairing & Devices phases.
 */
export function DevicesShellView({
  locale,
  onPushRoute,
}: CommonShellProps) {
  const t = getShellDictionary(locale);

  return (
    <div className="space-y-5">
      <div className="space-y-1">
        <h2 className="text-lg font-semibold text-[#F3F5F8]">{t.devices.title}</h2>
        <p className="text-sm text-[#9AA6BA]">{t.devices.subtitle}</p>
      </div>

      <StateBlock
        kind="empty"
        icon={<Smartphone className="w-5 h-5 text-[#55D6C8]" />}
        title={t.devices.emptyTitle}
        description={t.devices.emptyDescription}
        actionLabel={t.devices.connectCta}
        actionVariant="primary"
        onAction={() => onPushRoute({ id: 'account_pairing' })}
      />
    </div>
  );
}

/**
 * 4. Support Shell — Honest empty state prepared for Support workflow phase.
 */
export function SupportShellView({
  locale,
  onPushRoute,
}: CommonShellProps) {
  const t = getShellDictionary(locale);

  return (
    <div className="space-y-5">
      <div className="space-y-1">
        <h2 className="text-lg font-semibold text-[#F3F5F8]">{t.support.title}</h2>
        <p className="text-sm text-[#9AA6BA]">{t.support.subtitle}</p>
      </div>

      <StateBlock
        kind="empty"
        icon={<Headphones className="w-5 h-5 text-[#D4AF37]" />}
        title={t.support.emptyTitle}
        description={t.support.emptyDescription}
        actionLabel={t.support.newRequestCta}
        actionVariant="secondary"
        onAction={() => onPushRoute({ id: 'ticket_create' })}
      />
    </div>
  );
}

/**
 * 5. Account & Settings Shell — Language switcher (RTL/LTR), Telegram identity,
 * connection path, Orders shortcut, Owner Console (server-verified only), and safe Close dialog.
 */
export function AccountShellView({
  locale,
  onLocaleChange,
  session,
  runtime,
  onPushRoute,
}: CommonShellProps & { onLocaleChange: (next: AppLocale) => void }) {
  const t = getShellDictionary(locale);
  const [closeDialogOpen, setCloseDialogOpen] = useState(false);
  const [closeFeedback, setCloseFeedback] = useState<string | null>(null);

  const handleConfirmClose = () => {
    setCloseDialogOpen(false);
    const closed = closeTelegramMiniApp();
    if (!closed) {
      setCloseFeedback(t.account.browserCloseUnsupported);
    }
  };

  return (
    <div className="space-y-5">
      <div className="space-y-1">
        <h2 className="text-lg font-semibold text-[#F3F5F8]">{t.account.title}</h2>
      </div>

      {/* Telegram Identity */}
      {session ? (
        <SurfaceCard variant="default" className="space-y-3.5">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-sm font-semibold text-[#F3F5F8]">
              {t.account.identityTitle}
            </h3>
            <StatusIndicator tone="verified" label={t.common.verifiedViaTelegram} />
          </div>

          <dl className="divide-y divide-white/[0.06] text-sm">
            <div className="py-2.5 flex items-center justify-between gap-3">
              <dt className="text-[#9AA6BA]">{t.account.usernameLabel}</dt>
              <dd dir="ltr" className="font-mono text-[#F3F5F8] truncate">
                {session.user.username ? `@${session.user.username}` : session.user.first_name}
              </dd>
            </div>
            <div className="py-2.5 flex items-center justify-between gap-3">
              <dt className="text-[#9AA6BA]">{t.account.telegramIdLabel}</dt>
              <dd dir="ltr" className="font-mono tabular-nums text-[#F3F5F8]">
                {session.user.telegram_id}
              </dd>
            </div>
            <div className="py-2.5 flex items-center justify-between gap-3">
              <dt className="text-[#9AA6BA]">{t.account.statusLabel}</dt>
              <dd className="text-[#55D6C8]">{session.user.status}</dd>
            </div>
          </dl>
        </SurfaceCard>
      ) : (
        <StateBlock
          kind="unauthorized"
          title={t.common.telegramOnlyTitle}
          description={t.common.telegramOnlyDescription}
        />
      )}

      {/* EDGE App Connection */}
      <SurfaceCard variant="default" className="space-y-3">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-sm font-semibold text-[#F3F5F8]">
            {t.account.connectionTitle}
          </h3>
          <StatusIndicator tone="guest" label={t.common.guestStatus} />
        </div>
        <p className="text-sm text-[#9AA6BA] leading-relaxed">
          {t.account.connectionNotLinked}. {t.account.connectionHint}
        </p>
        <div>
          <ActionButton
            variant="secondary"
            size="sm"
            leadingIcon={<Link2 className="w-4 h-4" />}
            onClick={() => onPushRoute({ id: 'account_pairing' })}
          >
            {t.account.connectCta}
          </ActionButton>
        </div>
      </SurfaceCard>

      {/* Language & RTL/LTR Switcher */}
      <SurfaceCard variant="default" className="space-y-3.5">
        <div className="flex items-start gap-3">
          <span
            className="w-9 h-9 rounded-xl bg-[#121C2B] border border-white/[0.08] flex items-center justify-center text-[#D4AF37] shrink-0"
            aria-hidden="true"
          >
            <Globe className="w-4 h-4" />
          </span>
          <div className="space-y-0.5 min-w-0">
            <h3 className="text-sm font-semibold text-[#F3F5F8]">
              {t.account.languageTitle}
            </h3>
            <p className="text-xs text-[#9AA6BA] leading-relaxed">
              {t.account.languageSubtitle}
            </p>
          </div>
        </div>

        <div
          role="group"
          aria-label={t.account.languageTitle}
          className="grid grid-cols-2 gap-1.5 p-1 rounded-xl bg-[#03060B] border border-white/[0.08]"
        >
          <button
            type="button"
            onClick={() => onLocaleChange('fa')}
            aria-pressed={locale === 'fa'}
            className={`min-h-[44px] rounded-lg text-sm font-medium transition-colors ${
              locale === 'fa'
                ? 'bg-[#121C2B] text-[#F0D27A] border border-[#D4AF37]/30'
                : 'text-[#9AA6BA] hover:text-[#F3F5F8]'
            }`}
          >
            {t.account.languageFa}
          </button>
          <button
            type="button"
            onClick={() => onLocaleChange('en')}
            aria-pressed={locale === 'en'}
            className={`min-h-[44px] rounded-lg text-sm font-medium transition-colors ${
              locale === 'en'
                ? 'bg-[#121C2B] text-[#F0D27A] border border-[#D4AF37]/30'
                : 'text-[#9AA6BA] hover:text-[#F3F5F8]'
            }`}
          >
            {t.account.languageEn}
          </button>
        </div>
      </SurfaceCard>

      {/* Account Shortcuts + Conditional Server-Verified Owner Console */}
      <div className="space-y-2.5">
        <h3 className="text-xs font-medium text-[#9AA6BA] px-1">
          {t.account.shortcutsTitle}
        </h3>
        <SurfaceCard
          variant="default"
          padded={false}
          className="divide-y divide-white/[0.06] overflow-hidden"
        >
          <QuickActionRow
            icon={<ReceiptText className="w-4 h-4" />}
            label={t.account.ordersShortcut}
            onClick={() => onPushRoute({ id: 'orders' })}
          />
          {session?.adminRole ? (
            <QuickActionRow
              icon={<ShieldCheck className="w-4 h-4" />}
              label={t.account.ownerConsoleShortcut}
              hint={t.account.ownerConsoleHint}
              onClick={() => onPushRoute({ id: 'owner' })}
            />
          ) : null}
        </SurfaceCard>
      </div>

      {/* Close Mini App */}
      <div className="space-y-2">
        <ActionButton
          variant="ghost"
          fullWidth
          leadingIcon={<LogOut className="w-4 h-4" />}
          onClick={() => {
            setCloseFeedback(null);
            setCloseDialogOpen(true);
          }}
        >
          {t.account.closeMiniAppCta}
        </ActionButton>
        {closeFeedback ? (
          <p className="text-xs text-center text-[#9AA6BA]" role="status">
            {closeFeedback}
          </p>
        ) : null}
        {runtime.isTelegram ? null : (
          <p className="sr-only">{t.common.browserDevNotice}</p>
        )}
      </div>

      <ConfirmDialog
        open={closeDialogOpen}
        onClose={() => setCloseDialogOpen(false)}
        onConfirm={handleConfirmClose}
        title={t.account.closeConfirmTitle}
        description={t.account.closeConfirmDescription}
        confirmLabel={t.common.confirm}
        cancelLabel={t.common.cancel}
        closeLabel={t.common.close}
        confirmVariant="primary"
      />
    </div>
  );
}

/**
 * Secondary Route Shells (BackButton-driven).
 * Preserves existing AdminView + ServerlessProvisioningCard inside isolated `owner` route
 * and wires live Orders, Notifications, Support, and Settings views when data props are supplied.
 */
export function SecondaryRouteShellView({
  route,
  locale,
  session,
  themeMode = 'dark',
  config = null,
  orders = [],
  payments = [],
  tickets = [],
  notifications = [],
  acknowledgedNotificationIds = [],
  notificationsError = false,
  onLocaleChange,
  onThemeChange,
  onAcknowledgeNotification,
  onAcknowledgeAllNotifications,
  onRefreshData,
  onSelectTab,
  onPushRoute,
  onGoBack,
}: {
  route: SecondaryRoute;
  locale: AppLocale;
  session: AuthSessionResponse | null;
  themeMode?: ThemeMode;
  config?: PublicConfigResponse | null;
  orders?: OrderRecord[];
  payments?: PaymentRecord[];
  tickets?: SupportTicketRecord[];
  notifications?: NotificationRecord[];
  acknowledgedNotificationIds?: readonly number[];
  notificationsError?: boolean;
  onLocaleChange?: (next: AppLocale) => void;
  onThemeChange?: (next: ThemeMode) => void;
  onAcknowledgeNotification?: (id: number) => void;
  onAcknowledgeAllNotifications?: (ids: number[]) => void;
  onRefreshData?: () => Promise<void>;
  onSelectTab?: (tab: PrimaryTab) => void;
  onPushRoute?: (route: SecondaryRoute) => void;
  onGoBack: () => void;
}) {
  const t = getShellDictionary(locale);

  if (route.id === 'owner') {
    if (!session?.adminRole) {
      return (
        <StateBlock
          kind="unauthorized"
          title={t.secondaryShells.ownerUnauthorizedTitle}
          description={t.secondaryShells.ownerUnauthorizedDescription}
          actionLabel={t.secondaryShells.backToPrevious}
          onAction={onGoBack}
        />
      );
    }
    return <AdminView locale={locale} adminRole={session.adminRole} />;
  }

  if (route.id === 'settings') {
    return (
      <SettingsView
        locale={locale}
        themeMode={themeMode}
        onLocaleChange={onLocaleChange ?? (() => {})}
        onThemeChange={onThemeChange ?? (() => {})}
      />
    );
  }

  if (route.id === 'trial_handoff') {
    return (
      <SurfaceCard variant="accentTurquoise" className="space-y-4">
        <StatusIndicator
          tone="turquoise"
          label={
            route.token
              ? t.secondaryShells.trialTokenDetected
              : t.common.phasePreparedBadge
          }
        />
        <div className="space-y-1.5">
          <h2 className="text-lg font-semibold text-[var(--edge-text-primary)]">
            {t.secondaryShells.trialTitle}
          </h2>
          <p className="text-sm text-[var(--edge-text-secondary)] leading-relaxed">
            {t.secondaryShells.trialDescription}
          </p>
        </div>
        <ActionButton
          variant="secondary"
          leadingIcon={<Clock className="w-4 h-4" />}
          onClick={onGoBack}
        >
          {t.secondaryShells.backToPrevious}
        </ActionButton>
      </SurfaceCard>
    );
  }

  if (route.id === 'account_pairing') {
    return (
      <SurfaceCard variant="accentGold" className="space-y-4">
        <StatusIndicator
          tone="gold"
          label={
            route.token
              ? t.secondaryShells.pairingDeepLinkDetected
              : t.common.phasePreparedBadge
          }
        />
        <div className="space-y-1.5">
          <h2 className="text-lg font-semibold text-[var(--edge-text-primary)]">
            {t.secondaryShells.pairingTitle}
          </h2>
          <p className="text-sm text-[var(--edge-text-secondary)] leading-relaxed">
            {t.secondaryShells.pairingDescription}
          </p>
        </div>
        <ActionButton
          variant="secondary"
          leadingIcon={<KeyRound className="w-4 h-4" />}
          onClick={onGoBack}
        >
          {t.secondaryShells.backToPrevious}
        </ActionButton>
      </SurfaceCard>
    );
  }

  if (route.id === 'orders' || route.id === 'checkout') {
    if (!session?.authenticated && orders.length === 0) {
      return (
        <StateBlock
          kind="empty"
          icon={<ReceiptText className="w-5 h-5 text-[var(--edge-gold)]" />}
          title={t.secondaryShells.ordersTitle}
          description={t.secondaryShells.ordersDescription}
          actionLabel={t.secondaryShells.backToPrevious}
          onAction={onGoBack}
        />
      );
    }
    return (
      <OrdersHistoryView
        locale={locale}
        config={config}
        orders={orders}
        payments={payments}
        initialOrderCode={route.id === 'orders' ? route.orderCode : undefined}
        onRefreshData={onRefreshData ?? (async () => {})}
      />
    );
  }

  if (route.id === 'notifications') {
    return (
      <NotificationsView
        locale={locale}
        session={session}
        notifications={notifications}
        acknowledgedIds={acknowledgedNotificationIds}
        error={notificationsError}
        onAcknowledgeOne={onAcknowledgeNotification ?? (() => {})}
        onAcknowledgeAll={onAcknowledgeAllNotifications ?? (() => {})}
        onRetry={onRefreshData ? () => void onRefreshData() : undefined}
        onSelectTab={onSelectTab ?? (() => {})}
        onPushRoute={onPushRoute ?? (() => {})}
      />
    );
  }

  if (route.id === 'ticket_create' || route.id === 'ticket_detail') {
    return (
      <SupportCenterView
        locale={locale}
        session={session}
        tickets={tickets}
        orders={orders}
        initialMode={route.id === 'ticket_create' ? 'create' : 'detail'}
        initialTicketCode={route.id === 'ticket_detail' ? route.ticketCode : undefined}
        onRefreshData={onRefreshData ?? (async () => {})}
      />
    );
  }

  return (
    <StateBlock
      kind="empty"
      title={t.common.phasePreparedBadge}
      description={t.secondaryShells.ordersDescription}
      actionLabel={t.secondaryShells.backToPrevious}
      onAction={onGoBack}
    />
  );
}
