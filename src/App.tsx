import { useCallback, useEffect, useMemo, useState } from 'react';
import { apiClient, type PublicConfigResponse } from './client/api';
import { AccountSettingsView } from './client/components/AccountSettingsView';
import { DevicesManagementView } from './client/components/DevicesManagementView';
import { HomeDashboardView } from './client/components/HomeDashboardView';
import {
  AppShell,
  ChannelMembershipGateView,
  type ClientChannelGateState,
  LanguageOnboardingView,
  SecondaryRouteShellView,
} from './client/components/shell';
import { SubscriptionCarouselView } from './client/components/SubscriptionCarouselView';
import { SupportCenterView } from './client/components/SupportCenterView';
import { SkeletonBlock, StateBlock } from './client/components/ui';
import { TELEGRAM_BOT_USERNAME } from './shared/constants';
import { getShellDictionary } from './client/i18n/dictionaries';
import {
  applyDocumentLocale,
  readStoredLocale,
  selectAndPersistLocale,
  type AppLocale,
} from './client/i18n/locale';
import type { SecondaryRoute } from './client/navigation/router';
import { useNavigation } from './client/navigation/useNavigation';
import {
  detectTelegramRuntime,
  initTelegramWebApp,
  triggerHaptic,
  type TelegramRuntimeSnapshot,
} from './client/telegram/webAppBridge';
import {
  applyDocumentTheme,
  readStoredThemeMode,
  selectAndPersistTheme,
  type ThemeMode,
} from './client/theme/theme';
import {
  buildRecentActivity,
  countUnreadNotifications,
  deriveAccountSummary,
  getAuthoritativeFallbackPlans,
  persistAcknowledgedNotificationIds,
  readAcknowledgedNotificationIds,
} from './client/utils/accountData';
import type {
  AuthSessionResponse,
  DeviceRecord,
  LicenseRecord,
  NotificationRecord,
  OrderRecord,
  PaymentRecord,
  SubscriptionRecord,
  SupportTicketRecord,
} from './shared/types';

function resolveSecondaryTitle(
  route: SecondaryRoute,
  t: ReturnType<typeof getShellDictionary>
): string {
  switch (route.id) {
    case 'orders':
      return t.routes.orders;
    case 'checkout':
      return t.routes.checkout;
    case 'device_detail':
      return t.routes.deviceDetail;
    case 'ticket_create':
      return t.routes.ticketCreate;
    case 'ticket_detail':
      return t.routes.ticketDetail;
    case 'trial_handoff':
      return t.routes.trialHandoff;
    case 'account_pairing':
      return t.routes.accountPairing;
    case 'notifications':
      return t.routes.notifications;
    case 'settings':
      return t.routes.settings;
    case 'owner':
      return t.routes.owner;
  }
}

export interface AppProps {
  runtimeOverride?: TelegramRuntimeSnapshot;
}

export default function App({ runtimeOverride }: AppProps) {
  // First-launch requirement (Phase 1.8.3.1):
  // `null` means no valid stored locale exists -> render explicit English / فارسی selector.
  const [selectedLocale, setSelectedLocale] = useState<AppLocale | null>(() =>
    readStoredLocale()
  );
  const [themeMode, setThemeMode] = useState<ThemeMode>(() => readStoredThemeMode());
  const [isOffline, setIsOffline] = useState<boolean>(() =>
    typeof navigator !== 'undefined' ? navigator.onLine === false : false
  );
  const [loadingSession, setLoadingSession] = useState<boolean>(false);
  const [sessionError, setSessionError] = useState<boolean>(false);
  const [session, setSession] = useState<AuthSessionResponse | null>(null);

  // Real backend workspace records (zero fabrication)
  const [publicConfig, setPublicConfig] = useState<PublicConfigResponse | null>(null);
  const [orders, setOrders] = useState<OrderRecord[]>([]);
  const [payments, setPayments] = useState<PaymentRecord[]>([]);
  const [licenses, setLicenses] = useState<Array<LicenseRecord & { devices: DeviceRecord[] }>>([]);
  const [subscriptions, setSubscriptions] = useState<SubscriptionRecord[]>([]);
  const [tickets, setTickets] = useState<SupportTicketRecord[]>([]);
  const [notifications, setNotifications] = useState<NotificationRecord[]>([]);
  const [notificationsError, setNotificationsError] = useState<boolean>(false);
  const [acknowledgedNotificationIds, setAcknowledgedNotificationIds] = useState<number[]>(() =>
    readAcknowledgedNotificationIds()
  );
  const [loadingWorkspace, setLoadingWorkspace] = useState<boolean>(false);

  const runtime = useMemo(
    () => runtimeOverride ?? detectTelegramRuntime(),
    [runtimeOverride]
  );
  const [gateStatus, setGateStatus] = useState<ClientChannelGateState>(() =>
    runtime.hasInitData ? 'checking' : 'verified_member'
  );
  const [verifyingGate, setVerifyingGate] = useState<boolean>(false);
  const [verifyFeedback, setVerifyFeedback] = useState<'none' | 'still_not_member' | 'unavailable'>(
    'none'
  );

  const {
    activeTab,
    activeSecondary,
    canGoBack,
    selectTab,
    pushRoute,
    goBack,
  } = useNavigation({
    initialStartParam: runtime.startParam,
    backButtonDisabled:
      selectedLocale === null ||
      (runtime.hasInitData && gateStatus !== 'verified_member'),
  });

  // Apply lang + RTL/LTR direction whenever a valid locale is active
  useEffect(() => {
    if (selectedLocale) {
      applyDocumentLocale(selectedLocale);
    }
  }, [selectedLocale]);

  // Apply Dark / Light / System theme & listen to system color scheme changes
  useEffect(() => {
    applyDocumentTheme(themeMode);
    if (themeMode !== 'system' || typeof window === 'undefined' || !window.matchMedia) {
      return;
    }
    const media = window.matchMedia('(prefers-color-scheme: light)');
    const handleChange = () => applyDocumentTheme('system');
    media.addEventListener?.('change', handleChange);
    return () => media.removeEventListener?.('change', handleChange);
  }, [themeMode]);

  // Initialize Telegram WebApp bridge (ready, expand, chrome colors, safe-area sync)
  useEffect(() => {
    return initTelegramWebApp();
  }, []);

  // Track real browser/WebView online/offline connectivity
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const handleOnline = () => setIsOffline(false);
    const handleOffline = () => setIsOffline(true);
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, []);

  const refreshWorkspaceData = useCallback(async (hasAuthenticatedSession: boolean) => {
    setLoadingWorkspace(true);
    try {
      const configPromise = apiClient.getPublicConfig();

      if (!hasAuthenticatedSession) {
        const cfg = await configPromise.catch(() => null);
        if (cfg) setPublicConfig(cfg);
        setOrders([]);
        setPayments([]);
        setLicenses([]);
        setSubscriptions([]);
        setTickets([]);
        setNotifications([]);
        setNotificationsError(false);
        return;
      }

      const [cfgRes, ordRes, payRes, licRes, tktRes, noteRes] = await Promise.allSettled([
        configPromise,
        apiClient.listOrders(),
        apiClient.listPayments(),
        apiClient.listLicenses(),
        apiClient.listTickets(),
        apiClient.listNotifications(),
      ]);

      if (cfgRes.status === 'fulfilled') setPublicConfig(cfgRes.value);

      const rejectedReasons = [ordRes, payRes, licRes, tktRes, noteRes]
        .filter((r): r is PromiseRejectedResult => r.status === 'rejected')
        .map((r) => (r.reason as { code?: string } | undefined)?.code);

      if (rejectedReasons.includes('CHANNEL_MEMBERSHIP_REQUIRED')) {
        setGateStatus('not_member');
        setOrders([]);
        setPayments([]);
        setLicenses([]);
        setSubscriptions([]);
        setTickets([]);
        setNotifications([]);
        return;
      }
      if (rejectedReasons.includes('CHANNEL_VERIFICATION_UNAVAILABLE')) {
        setGateStatus('verification_unavailable');
        return;
      }

      if (ordRes.status === 'fulfilled') setOrders(ordRes.value.orders);
      if (payRes.status === 'fulfilled') setPayments(payRes.value.payments);
      if (licRes.status === 'fulfilled') {
        setLicenses(licRes.value.licenses);
        setSubscriptions(licRes.value.subscriptions);
      }
      if (tktRes.status === 'fulfilled') setTickets(tktRes.value.tickets);
      if (noteRes.status === 'fulfilled') {
        setNotifications(noteRes.value.notifications);
        setNotificationsError(false);
      } else {
        setNotificationsError(true);
      }
    } finally {
      setLoadingWorkspace(false);
    }
  }, []);

  // Authenticate strictly when genuine Telegram initData is present (zero auth bypass)
  const hydrateSession = useCallback(async () => {
    if (!runtime.hasInitData) {
      setSession(null);
      setSessionError(false);
      setLoadingSession(false);
      setGateStatus('verified_member');
      await refreshWorkspaceData(false);
      return;
    }

    setLoadingSession(true);
    setSessionError(false);
    setGateStatus('checking');
    setVerifyFeedback('none');
    try {
      await apiClient.exchangeTelegramSession();
      const verified = await apiClient.getSession();
      setSession(verified);

      const serverStatus = verified.channelMembership?.status ?? 'verification_unavailable';
      if (serverStatus === 'member') {
        setGateStatus('verified_member');
        await refreshWorkspaceData(Boolean(verified.authenticated));
      } else if (serverStatus === 'non_member') {
        setGateStatus('not_member');
        await refreshWorkspaceData(false);
      } else {
        setGateStatus('verification_unavailable');
        await refreshWorkspaceData(false);
      }
    } catch {
      setSession(null);
      setSessionError(true);
      setGateStatus('verification_unavailable');
      await refreshWorkspaceData(false);
    } finally {
      setLoadingSession(false);
    }
  }, [runtime.hasInitData, refreshWorkspaceData]);

  useEffect(() => {
    void hydrateSession();
  }, [hydrateSession]);

  const handleVerifyMembership = useCallback(async () => {
    if (!runtime.hasInitData || verifyingGate) return;
    setVerifyingGate(true);
    try {
      const result = await apiClient.verifyChannelMembership();
      if (result.status === 'member') {
        triggerHaptic('success');
        setVerifyFeedback('none');
        setGateStatus('verified_member');
        const refreshed = await apiClient.getSession().catch(() => null);
        if (refreshed) {
          setSession(refreshed);
        }
        await refreshWorkspaceData(true);
      } else if (result.status === 'non_member') {
        triggerHaptic('warning');
        setGateStatus('not_member');
        setVerifyFeedback('still_not_member');
      } else {
        triggerHaptic('error');
        setGateStatus('verification_unavailable');
        setVerifyFeedback('unavailable');
      }
    } catch {
      triggerHaptic('error');
      setGateStatus('verification_unavailable');
      setVerifyFeedback('unavailable');
    } finally {
      setVerifyingGate(false);
    }
  }, [runtime.hasInitData, verifyingGate, refreshWorkspaceData]);

  const handleLocaleChange = useCallback((next: AppLocale) => {
    triggerHaptic('selection');
    selectAndPersistLocale(next);
    setSelectedLocale(next);
  }, []);

  const handleThemeChange = useCallback((next: ThemeMode) => {
    triggerHaptic('selection');
    selectAndPersistTheme(next);
    setThemeMode(next);
  }, []);

  const handleAcknowledgeOne = useCallback((id: number) => {
    setAcknowledgedNotificationIds((prev) => {
      if (prev.includes(id)) return prev;
      const next = [id, ...prev];
      persistAcknowledgedNotificationIds(next);
      return next;
    });
  }, []);

  const handleAcknowledgeAll = useCallback((ids: number[]) => {
    setAcknowledgedNotificationIds((prev) => {
      const next = Array.from(new Set([...ids, ...prev]));
      persistAcknowledgedNotificationIds(next);
      return next;
    });
  }, []);

  const plans = useMemo(
    () => (publicConfig?.plans?.length ? publicConfig.plans : getAuthoritativeFallbackPlans()),
    [publicConfig]
  );

  const summary = useMemo(
    () =>
      deriveAccountSummary({
        subscriptions,
        licenses,
        orders,
        plans,
      }),
    [subscriptions, licenses, orders, plans]
  );

  const recentActivity = useMemo(
    () =>
      buildRecentActivity({
        orders,
        payments,
        subscriptions,
        licenses,
        tickets,
        notifications,
        limit: 6,
      }),
    [orders, payments, subscriptions, licenses, tickets, notifications]
  );

  const unreadNotificationsCount = useMemo(
    () => countUnreadNotifications(notifications, acknowledgedNotificationIds),
    [notifications, acknowledgedNotificationIds]
  );

  // Server-authoritative fail-closed checks BEFORE onboarding, deep links, Trial, Pairing, or AppShell
  if (runtime.hasInitData && isOffline && !session) {
    const offlineDict = getShellDictionary(selectedLocale ?? 'fa');
    return (
      <div className="edge-viewport bg-[#F5F7FB] dark:bg-[#03060B] px-5 py-10 flex items-center justify-center">
        <div className="w-full max-w-md">
          <StateBlock
            kind="offline"
            title={offlineDict.common.offlineTitle}
            description={offlineDict.common.offlineDescription}
            actionLabel={offlineDict.common.retry}
            onAction={() => void hydrateSession()}
          />
        </div>
      </div>
    );
  }

  if (runtime.hasInitData && sessionError) {
    const errDict = getShellDictionary(selectedLocale ?? 'fa');
    return (
      <div className="edge-viewport bg-[#F5F7FB] dark:bg-[#03060B] px-5 py-10 flex items-center justify-center">
        <div className="w-full max-w-md">
          <StateBlock
            kind="error"
            title={errDict.common.errorTitle}
            description={errDict.common.errorDescription}
            actionLabel={errDict.common.retry}
            onAction={() => void hydrateSession()}
          />
        </div>
      </div>
    );
  }

  if (runtime.hasInitData && (loadingSession || gateStatus !== 'verified_member')) {
    const effectiveGateState: Exclude<ClientChannelGateState, 'verified_member'> =
      loadingSession || gateStatus === 'checking' || gateStatus === 'verified_member'
        ? 'checking'
        : gateStatus;
    return (
      <ChannelMembershipGateView
        state={effectiveGateState}
        locale={selectedLocale}
        verifying={verifyingGate}
        feedbackKind={verifyFeedback}
        onVerifyMembership={() => void handleVerifyMembership()}
        onSelectLocale={handleLocaleChange}
      />
    );
  }

  if (runtime.mode === 'browser_unauthenticated') {
    const lockDict = getShellDictionary(selectedLocale ?? 'fa');
    return (
      <div
        data-testid="telegram-only-lock"
        className="edge-viewport bg-[#F5F7FB] dark:bg-[#03060B] px-5 py-10 flex items-center justify-center"
      >
        <div className="w-full max-w-md">
          <StateBlock
            kind="unauthorized"
            title={lockDict.common.telegramOnlyTitle}
            description={lockDict.common.telegramOnlyDescription}
            secondaryAction={
              <a
                href={`https://t.me/${TELEGRAM_BOT_USERNAME}`}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center justify-center gap-2 min-h-[44px] px-5 py-2.5 rounded-xl text-sm font-semibold bg-[var(--edge-gold)] text-[#03060B] hover:brightness-110 transition-[filter,transform] active:scale-[0.98]"
              >
                {lockDict.common.openInTelegram}
              </a>
            }
          />
        </div>
      </div>
    );
  }

  // First-launch explicit language selection screen (skipped on subsequent launches)
  if (selectedLocale === null) {
    return (
      <LanguageOnboardingView
        onSelectLocale={handleLocaleChange}
        browserDevNotice={
          runtime.mode === 'browser_development'
            ? getShellDictionary('en').common.browserDevNotice
            : null
        }
      />
    );
  }

  const locale: AppLocale = selectedLocale;
  const t = getShellDictionary(locale);

  const headerTitle = activeSecondary
    ? resolveSecondaryTitle(activeSecondary, t)
    : activeTab === 'home'
      ? t.brand.name
      : t.tabs[activeTab];

  const userAvatar = session
    ? {
        displayName: session.user.first_name,
        username: session.user.username,
        photoUrl: runtime.displayUserHint.photoUrl,
      }
    : runtime.isTelegram && runtime.displayUserHint.firstName
      ? {
          displayName: runtime.displayUserHint.firstName,
          username: runtime.displayUserHint.username,
          photoUrl: runtime.displayUserHint.photoUrl,
        }
      : null;

  const transitionKey = activeSecondary
    ? `secondary:${activeSecondary.id}`
    : `tab:${activeTab}`;

  const hideBottomNav = Boolean(activeSecondary);

  const handleRefreshAuthenticated = () =>
    refreshWorkspaceData(Boolean(session?.authenticated));

  const renderContent = () => {
    if (isOffline && !session && runtime.hasInitData) {
      return (
        <StateBlock
          kind="offline"
          title={t.common.offlineTitle}
          description={t.common.offlineDescription}
          actionLabel={t.common.retry}
          onAction={() => void hydrateSession()}
        />
      );
    }

    if (loadingSession) {
      return (
        <div className="space-y-4" aria-label={t.common.loading}>
          <SkeletonBlock variant="hero" />
          <SkeletonBlock variant="card" count={2} />
        </div>
      );
    }

    if (sessionError && runtime.hasInitData) {
      return (
        <StateBlock
          kind="error"
          title={t.common.errorTitle}
          description={t.common.errorDescription}
          actionLabel={t.common.retry}
          onAction={() => void hydrateSession()}
        />
      );
    }

    if (activeSecondary) {
      return (
        <SecondaryRouteShellView
          route={activeSecondary}
          locale={locale}
          session={session}
          runtime={runtime}
          isOffline={isOffline}
          themeMode={themeMode}
          config={publicConfig}
          orders={orders}
          payments={payments}
          tickets={tickets}
          notifications={notifications}
          acknowledgedNotificationIds={acknowledgedNotificationIds}
          notificationsError={notificationsError}
          onLocaleChange={handleLocaleChange}
          onThemeChange={handleThemeChange}
          onAcknowledgeNotification={handleAcknowledgeOne}
          onAcknowledgeAllNotifications={handleAcknowledgeAll}
          onRecheckChannelMembership={handleVerifyMembership}
          onRefreshData={handleRefreshAuthenticated}
          onSelectTab={selectTab}
          onPushRoute={pushRoute}
          onGoBack={goBack}
        />
      );
    }

    switch (activeTab) {
      case 'home':
        return (
          <HomeDashboardView
            locale={locale}
            session={session}
            runtime={runtime}
            summary={summary}
            recentActivity={recentActivity}
            unreadNotificationsCount={unreadNotificationsCount}
            onSelectTab={selectTab}
            onPushRoute={pushRoute}
          />
        );
      case 'subscription':
        return (
          <SubscriptionCarouselView
            locale={locale}
            session={session}
            config={publicConfig}
            plans={plans}
            orders={orders}
            summary={summary}
            onRefreshData={handleRefreshAuthenticated}
            onPushRoute={pushRoute}
          />
        );
      case 'devices':
        return (
          <DevicesManagementView
            locale={locale}
            session={session}
            summary={summary}
            loading={loadingWorkspace}
            onRefreshData={handleRefreshAuthenticated}
            onPushRoute={pushRoute}
          />
        );
      case 'support':
        return (
          <SupportCenterView
            locale={locale}
            session={session}
            tickets={tickets}
            orders={orders}
            onRefreshData={handleRefreshAuthenticated}
          />
        );
      case 'account':
        return (
          <AccountSettingsView
            locale={locale}
            themeMode={themeMode}
            session={session}
            runtime={runtime}
            summary={summary}
            onPushRoute={pushRoute}
          />
        );
    }
  };

  return (
    <AppShell
      header={{
        title: headerTitle,
        isBrandHeader: !activeSecondary && activeTab === 'home',
        canGoBack,
        backLabel: t.common.back,
        onBack: goBack,
        userAvatar,
        connectionStatus:
          !activeSecondary && activeTab === 'home'
            ? {
                connected: summary.isAppConnected,
                label: summary.isAppConnected
                  ? t.common.connectedStatus
                  : t.common.guestStatus,
              }
            : null,
        unreadNotificationsCount,
        notificationsLabel: t.routes.notifications,
        onOpenNotifications: !activeSecondary
          ? () => pushRoute({ id: 'notifications' })
          : undefined,
      }}
      activeTab={activeTab}
      onSelectTab={selectTab}
      tabLabels={t.navTabs}
      hideBottomNav={hideBottomNav}
      transitionKey={transitionKey}
      browserDevNotice={
        runtime.mode === 'browser_development' ? t.common.browserDevNotice : null
      }
      offlineBannerText={isOffline ? t.common.offlineTitle : null}
    >
      {renderContent()}
    </AppShell>
  );
}
