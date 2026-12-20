import { useCallback, useEffect, useMemo, useState } from 'react';
import { apiClient, type PublicConfigResponse } from './client/api';
import {
  ChannelMembershipGateView,
  type ClientChannelGateState,
  LanguageOnboardingView,
} from './client/components/shell';
import {
  type ActivePortalModal,
  SinglePagePortalView,
} from './client/components/SinglePagePortalView';
import { StateBlock } from './client/components/ui';
import { getShellDictionary } from './client/i18n/dictionaries';
import {
  applyDocumentLocale,
  readStoredLocale,
  selectAndPersistLocale,
  type AppLocale,
} from './client/i18n/locale';
import { parseStartParam } from './client/navigation/router';
import {
  detectTelegramRuntime,
  initTelegramWebApp,
  triggerHaptic,
  type TelegramRuntimeSnapshot,
} from './client/telegram/webAppBridge';
import {
  applyDocumentTheme,
  readStoredThemeMode,
} from './client/theme/theme';
import {
  countUnreadNotifications,
  deriveAccountSummary,
  getAuthoritativeFallbackPlans,
  persistAcknowledgedNotificationIds,
  readAcknowledgedNotificationIds,
} from './client/utils/accountData';
import { TELEGRAM_BOT_USERNAME } from './shared/constants';
import type {
  AuthSessionResponse,
  DeviceRecord,
  LicenseRecord,
  NotificationRecord,
  OrderRecord,
  SubscriptionRecord,
  SupportTicketRecord,
} from './shared/types';

export interface AppProps {
  runtimeOverride?: TelegramRuntimeSnapshot;
}

export default function App({ runtimeOverride }: AppProps) {
  // First-launch requirement: `null` means no valid stored locale exists -> show explicit FA / EN selector.
  const [selectedLocale, setSelectedLocale] = useState<AppLocale | null>(() =>
    readStoredLocale()
  );
  const [themeMode] = useState(() => readStoredThemeMode());
  const [isOffline, setIsOffline] = useState<boolean>(() =>
    typeof navigator !== 'undefined' ? navigator.onLine === false : false
  );
  const [loadingSession, setLoadingSession] = useState<boolean>(false);
  const [sessionError, setSessionError] = useState<boolean>(false);
  const [session, setSession] = useState<AuthSessionResponse | null>(null);

  // Real backend workspace records (zero fabrication)
  const [publicConfig, setPublicConfig] = useState<PublicConfigResponse | null>(null);
  const [catalogSource, setCatalogSource] = useState<'backend' | 'fallback' | 'error'>('fallback');
  const [orders, setOrders] = useState<OrderRecord[]>([]);
  const [licenses, setLicenses] = useState<Array<LicenseRecord & { devices: DeviceRecord[] }>>([]);
  const [subscriptions, setSubscriptions] = useState<SubscriptionRecord[]>([]);
  const [tickets, setTickets] = useState<SupportTicketRecord[]>([]);
  const [notifications, setNotifications] = useState<NotificationRecord[]>([]);
  const [notificationsError, setNotificationsError] = useState<boolean>(false);
  const [notificationsLoaded, setNotificationsLoaded] = useState<boolean>(false);
  const [workspaceDataError, setWorkspaceDataError] = useState<boolean>(false);
  const [pairingLoaded, setPairingLoaded] = useState<boolean>(false);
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

  // Deep-link initial modal (strictly preserves Trial handoff namespace isolation)
  const initialModal = useMemo<ActivePortalModal>(() => {
    const intent = parseStartParam(runtime.startParam);
    if (intent.namespace === 'trial') {
      return { kind: 'trial_handoff', token: intent.token };
    }
    return null;
  }, [runtime.startParam]);

  // Apply lang + RTL/LTR direction whenever a valid locale is active
  useEffect(() => {
    if (selectedLocale) {
      applyDocumentLocale(selectedLocale);
    }
  }, [selectedLocale]);

  // Apply theme preference (defaults to luxury dark surface tokens)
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
        try {
          const cfg = await configPromise;
          setPublicConfig(cfg);
          setCatalogSource(cfg.plans?.length ? 'backend' : 'fallback');
        } catch {
          setCatalogSource('error');
        }
        setOrders([]);
        setLicenses([]);
        setSubscriptions([]);
        setTickets([]);
        setNotifications([]);
        setNotificationsError(false);
        setNotificationsLoaded(false);
        setWorkspaceDataError(false);
        setPairingLoaded(false);
        return;
      }

      const [cfgRes, ordRes, licRes, tktRes, noteRes] = await Promise.allSettled([
        configPromise,
        apiClient.listOrders(),
        apiClient.listLicenses(),
        apiClient.listTickets(),
        apiClient.listNotifications(),
      ]);

      if (cfgRes.status === 'fulfilled') {
        setPublicConfig(cfgRes.value);
        setCatalogSource(cfgRes.value.plans?.length ? 'backend' : 'fallback');
      } else {
        setCatalogSource('error');
      }

      const rejectedReasons = [ordRes, licRes, tktRes, noteRes]
        .filter((r): r is PromiseRejectedResult => r.status === 'rejected')
        .map((r) => (r.reason as { code?: string } | undefined)?.code);

      if (rejectedReasons.includes('CHANNEL_MEMBERSHIP_REQUIRED')) {
        setGateStatus('not_member');
        setOrders([]);
        setLicenses([]);
        setSubscriptions([]);
        setTickets([]);
        setNotifications([]);
        setNotificationsLoaded(false);
        setPairingLoaded(false);
        setWorkspaceDataError(false);
        return;
      }
      if (rejectedReasons.includes('CHANNEL_VERIFICATION_UNAVAILABLE')) {
        setGateStatus('verification_unavailable');
        setPairingLoaded(false);
        setNotificationsLoaded(false);
        return;
      }

      if (ordRes.status === 'fulfilled') setOrders(ordRes.value.orders);
      if (licRes.status === 'fulfilled') {
        setLicenses(licRes.value.licenses);
        setSubscriptions(licRes.value.subscriptions);
        setPairingLoaded(true);
        setWorkspaceDataError(false);
      } else {
        setPairingLoaded(false);
        setWorkspaceDataError(true);
      }
      if (tktRes.status === 'fulfilled') setTickets(tktRes.value.tickets);
      if (noteRes.status === 'fulfilled') {
        setNotifications(noteRes.value.notifications);
        setNotificationsError(false);
        setNotificationsLoaded(true);
      } else {
        setNotificationsError(true);
        setNotificationsLoaded(false);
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

  const unreadNotificationsCount = useMemo(
    () =>
      session?.authenticated && notificationsLoaded && !notificationsError
        ? countUnreadNotifications(notifications, acknowledgedNotificationIds)
        : 0,
    [session, notificationsLoaded, notificationsError, notifications, acknowledgedNotificationIds]
  );

  // Server-authoritative fail-closed checks BEFORE onboarding, deep links, Trial, or Portal
  if (runtime.hasInitData && isOffline && !session) {
    const offlineDict = getShellDictionary(selectedLocale ?? 'fa');
    return (
      <div className="edge-viewport edge-portal-canvas px-5 py-10 flex items-center justify-center">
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
      <div className="edge-viewport edge-portal-canvas px-5 py-10 flex items-center justify-center">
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
        className="edge-viewport edge-portal-canvas px-5 py-10 flex items-center justify-center"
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
                className="inline-flex items-center justify-center gap-2 min-h-[44px] px-5 py-2.5 rounded-xl text-sm font-semibold bg-[#D4AF37] text-[#03060B] hover:brightness-110 transition-[filter,transform] active:scale-[0.98]"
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

  return (
    <SinglePagePortalView
      locale={selectedLocale}
      onLocaleChange={handleLocaleChange}
      session={session}
      runtime={runtime}
      isOffline={isOffline}
      loadingSession={loadingSession}
      loadingWorkspace={loadingWorkspace}
      sessionError={sessionError}
      workspaceDataError={workspaceDataError}
      pairingLoaded={pairingLoaded}
      config={publicConfig}
      catalogSource={catalogSource}
      plans={plans}
      orders={orders}
      tickets={tickets}
      notifications={notifications}
      acknowledgedNotificationIds={acknowledgedNotificationIds}
      notificationsError={notificationsError}
      notificationsLoaded={notificationsLoaded}
      summary={summary}
      initialModal={initialModal}
      onRetrySession={hydrateSession}
      onRefreshData={() => refreshWorkspaceData(Boolean(session?.authenticated))}
      onRecheckChannelMembership={handleVerifyMembership}
      onAcknowledgeNotification={handleAcknowledgeOne}
      onAcknowledgeAllNotifications={handleAcknowledgeAll}
      unreadNotificationsCount={unreadNotificationsCount}
    />
  );
}
