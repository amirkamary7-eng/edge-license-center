import { useCallback, useEffect, useMemo, useState } from 'react';
import { apiClient } from './client/api';
import {
  AccountShellView,
  AppShell,
  DevicesShellView,
  HomeShellView,
  LanguageOnboardingView,
  SecondaryRouteShellView,
  SubscriptionShellView,
  SupportShellView,
} from './client/components/shell';
import { SkeletonBlock, StateBlock } from './client/components/ui';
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
} from './client/telegram/webAppBridge';
import type { AuthSessionResponse } from './shared/types';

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
    case 'owner':
      return t.routes.owner;
  }
}

export default function App() {
  // First-launch requirement (Phase 1.8.3.1):
  // `null` means no valid stored locale exists -> render explicit English / فارسی selector.
  const [selectedLocale, setSelectedLocale] = useState<AppLocale | null>(() =>
    readStoredLocale()
  );
  const [isOffline, setIsOffline] = useState<boolean>(() =>
    typeof navigator !== 'undefined' ? navigator.onLine === false : false
  );
  const [loadingSession, setLoadingSession] = useState<boolean>(false);
  const [sessionError, setSessionError] = useState<boolean>(false);
  const [session, setSession] = useState<AuthSessionResponse | null>(null);

  const runtime = useMemo(() => detectTelegramRuntime(), []);
  const {
    activeTab,
    activeSecondary,
    canGoBack,
    selectTab,
    pushRoute,
    goBack,
  } = useNavigation({
    initialStartParam: runtime.startParam,
    backButtonDisabled: selectedLocale === null,
  });

  // Apply lang + RTL/LTR direction whenever a valid locale is active
  useEffect(() => {
    if (selectedLocale) {
      applyDocumentLocale(selectedLocale);
    }
  }, [selectedLocale]);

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

  // Authenticate strictly when genuine Telegram initData is present (zero auth bypass)
  const hydrateSession = useCallback(async () => {
    if (!runtime.hasInitData) {
      setSession(null);
      setSessionError(false);
      setLoadingSession(false);
      return;
    }

    setLoadingSession(true);
    setSessionError(false);
    try {
      await apiClient.exchangeTelegramSession();
      const verified = await apiClient.getSession();
      setSession(verified);
    } catch {
      setSession(null);
      setSessionError(true);
    } finally {
      setLoadingSession(false);
    }
  }, [runtime.hasInitData]);

  useEffect(() => {
    void hydrateSession();
  }, [hydrateSession]);

  const handleLocaleChange = useCallback((next: AppLocale) => {
    triggerHaptic('selection');
    selectAndPersistLocale(next);
    setSelectedLocale(next);
  }, []);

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

    if (sessionError && runtime.hasInitData && !activeSecondary) {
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
          onGoBack={goBack}
        />
      );
    }

    const commonProps = {
      locale,
      session,
      runtime,
      onSelectTab: selectTab,
      onPushRoute: pushRoute,
    };

    switch (activeTab) {
      case 'home':
        return <HomeShellView {...commonProps} />;
      case 'subscription':
        return <SubscriptionShellView {...commonProps} />;
      case 'devices':
        return <DevicesShellView {...commonProps} />;
      case 'support':
        return <SupportShellView {...commonProps} />;
      case 'account':
        return (
          <AccountShellView
            {...commonProps}
            onLocaleChange={handleLocaleChange}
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
        endSlot: !activeSecondary ? (
          <button
            type="button"
            onClick={() => handleLocaleChange(locale === 'fa' ? 'en' : 'fa')}
            aria-label={t.account.languageTitle}
            className="min-w-[44px] min-h-[44px] px-2 flex items-center justify-center rounded-xl text-xs font-medium text-[#9AA6BA] hover:text-[#F0D27A] hover:bg-white/[0.04] transition-colors whitespace-nowrap shrink-0"
          >
            {locale === 'fa' ? 'EN' : 'فا'}
          </button>
        ) : undefined,
      }}
      activeTab={activeTab}
      onSelectTab={selectTab}
      tabLabels={t.tabs}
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
