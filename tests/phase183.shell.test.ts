import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import App from '../src/App';
import {
  AccountShellView,
  AppShell,
  BottomNav,
  DevicesShellView,
  HomeShellView,
  LanguageOnboardingView,
  PageHeader,
  SecondaryRouteShellView,
  SubscriptionShellView,
  SupportShellView,
} from '../src/client/components/shell';
import {
  ActionButton,
  BottomSheet,
  ConfirmDialog,
  SkeletonBlock,
  StateBlock,
  StatusIndicator,
  SurfaceCard,
} from '../src/client/components/ui';
import { getShellDictionary, shellDictionaries } from '../src/client/i18n/dictionaries';
import {
  applyDocumentLocale,
  DEFAULT_LOCALE,
  formatLocalizedDate,
  formatLocalizedNumber,
  formatUsdcDisplay,
  getDirection,
  loadPersistedLocale,
  LOCALE_STORAGE_KEY,
  persistLocale,
  readStoredLocale,
  selectAndPersistLocale,
  shouldShowLanguageOnboarding,
  type MinimalStorage,
} from '../src/client/i18n/locale';
import {
  createInitialNavigationState,
  getActiveSecondaryRoute,
  navigationReducer,
  parseStartParam,
  PRIMARY_TABS,
  shouldShowBackButton,
} from '../src/client/navigation/router';
import {
  closeTelegramMiniApp,
  detectTelegramRuntime,
  EDGE_CHROME_COLORS,
  initTelegramWebApp,
  syncTelegramBackButton,
  syncViewportAndSafeAreas,
  triggerHaptic,
  type TelegramWebAppLike,
} from '../src/client/telegram/webAppBridge';

function collectLeafKeyPaths(obj: Record<string, unknown>, prefix = ''): string[] {
  const keys: string[] = [];
  for (const [k, v] of Object.entries(obj)) {
    const full = prefix ? `${prefix}.${k}` : k;
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      keys.push(...collectLeafKeyPaths(v as Record<string, unknown>, full));
    } else {
      keys.push(full);
    }
  }
  return keys.sort();
}

function getValueByPath(obj: Record<string, unknown>, path: string): unknown {
  return path.split('.').reduce<unknown>((acc, key) => {
    if (acc && typeof acc === 'object') return (acc as Record<string, unknown>)[key];
    return undefined;
  }, obj);
}

describe('Phase 1.8.3 (Phase A) — Localization, RTL/LTR & Formatting', () => {
  it('resolves Persian (fa, RTL) as default locale with English (en, LTR) available', () => {
    expect(DEFAULT_LOCALE).toBe('fa');
    expect(getDirection('fa')).toBe('rtl');
    expect(getDirection('en')).toBe('ltr');
  });

  it('persists and restores locale cleanly with safe fallback on invalid storage values', () => {
    const store = new Map<string, string>();
    const storage: MinimalStorage = {
      getItem: (k) => store.get(k) ?? null,
      setItem: (k, v) => {
        store.set(k, v);
      },
    };

    expect(loadPersistedLocale(storage)).toBe('fa');
    expect(persistLocale('en', storage)).toBe(true);
    expect(store.get(LOCALE_STORAGE_KEY)).toBe('en');
    expect(loadPersistedLocale(storage)).toBe('en');

    // Corrupted / unsupported value falls back to default locale
    store.set(LOCALE_STORAGE_KEY, 'fr');
    expect(loadPersistedLocale(storage)).toBe('fa');
  });

  it('updates document lang and dir accurately when switching RTL <-> LTR', () => {
    const fakeDoc = { documentElement: { lang: '', dir: '' } };
    applyDocumentLocale('fa', fakeDoc);
    expect(fakeDoc.documentElement).toEqual({ lang: 'fa', dir: 'rtl' });

    applyDocumentLocale('en', fakeDoc);
    expect(fakeDoc.documentElement).toEqual({ lang: 'en', dir: 'ltr' });
  });

  it('enforces exact recursive translation key parity and non-empty strings across fa and en', () => {
    const faKeys = collectLeafKeyPaths(shellDictionaries.fa as unknown as Record<string, unknown>);
    const enKeys = collectLeafKeyPaths(shellDictionaries.en as unknown as Record<string, unknown>);

    expect(faKeys.length).toBeGreaterThan(40);
    expect(faKeys).toEqual(enKeys);

    for (const key of faKeys) {
      const faVal = getValueByPath(shellDictionaries.fa as unknown as Record<string, unknown>, key);
      const enVal = getValueByPath(shellDictionaries.en as unknown as Record<string, unknown>, key);
      expect(typeof faVal, `fa.${key}`).toBe('string');
      expect(typeof enVal, `en.${key}`).toBe('string');
      expect((faVal as string).trim().length, `fa.${key} non-empty`).toBeGreaterThan(0);
      expect((enVal as string).trim().length, `en.${key} non-empty`).toBeGreaterThan(0);
    }
  });

  it('formats localized numbers, dates, and unambiguous BiDi-safe USDC amounts', () => {
    expect(formatLocalizedNumber(365, 'en')).toBe('365');
    expect(formatLocalizedNumber(365, 'fa')).toBe('۳۶۵');
    expect(formatUsdcDisplay('8.99')).toBe('$8.99 USDC');
    expect(formatUsdcDisplay('$16.99')).toBe('$16.99 USDC');
    expect(formatLocalizedDate('2026-12-11T12:00:00Z', 'en')).toContain('2026');
    expect(formatLocalizedDate('2026-12-11T12:00:00Z', 'fa').length).toBeGreaterThan(4);
  });
});

describe('Phase 1.8.3.1 — First-Launch Language Selection Acceptance Criteria', () => {
  function createMemoryStorage(): { store: Map<string, string>; storage: MinimalStorage } {
    const store = new Map<string, string>();
    return {
      store,
      storage: {
        getItem: (k) => store.get(k) ?? null,
        setItem: (k, v) => {
          store.set(k, v);
        },
      },
    };
  }

  it('1. First launch without a stored locale displays the explicit English / فارسی selector (never silently defaults)', () => {
    const { storage } = createMemoryStorage();
    expect(readStoredLocale(storage)).toBeNull();
    expect(shouldShowLanguageOnboarding(storage)).toBe(true);

    // Rendering App without stored locale (node env has no window.localStorage) MUST render LanguageOnboardingView
    const appHtml = renderToStaticMarkup(React.createElement(App));
    expect(appHtml).toContain('data-testid="language-onboarding"');
    expect(appHtml).toContain('data-locale-option="en"');
    expect(appHtml).toContain('data-locale-option="fa"');
    expect(appHtml).toContain('English');
    expect(appHtml).toContain('فارسی');
    expect(appHtml).not.toContain('data-tab="home"');
  });

  it('2. Selecting English persists "en" and immediately applies LTR direction', () => {
    const { store, storage } = createMemoryStorage();
    const fakeDoc = { documentElement: { lang: 'fa', dir: 'rtl' } };

    const result = selectAndPersistLocale('en', { storage, doc: fakeDoc });
    expect(result).toEqual({ locale: 'en', dir: 'ltr', persisted: true });
    expect(store.get(LOCALE_STORAGE_KEY)).toBe('en');
    expect(fakeDoc.documentElement).toEqual({ lang: 'en', dir: 'ltr' });
    expect(readStoredLocale(storage)).toBe('en');
    expect(shouldShowLanguageOnboarding(storage)).toBe(false);
  });

  it('3. Selecting Persian persists "fa" and immediately applies RTL direction', () => {
    const { store, storage } = createMemoryStorage();
    const fakeDoc = { documentElement: { lang: 'en', dir: 'ltr' } };

    const result = selectAndPersistLocale('fa', { storage, doc: fakeDoc });
    expect(result).toEqual({ locale: 'fa', dir: 'rtl', persisted: true });
    expect(store.get(LOCALE_STORAGE_KEY)).toBe('fa');
    expect(fakeDoc.documentElement).toEqual({ lang: 'fa', dir: 'rtl' });
    expect(readStoredLocale(storage)).toBe('fa');
    expect(shouldShowLanguageOnboarding(storage)).toBe(false);
  });

  it('4. Relaunch with a saved locale skips the onboarding selector and renders the main AppShell', () => {
    const saved = new Map<string, string>([[LOCALE_STORAGE_KEY, 'en']]);
    const origWindow = (globalThis as { window?: unknown }).window;
    try {
      (globalThis as { window?: unknown }).window = {
        localStorage: {
          getItem: (k: string) => saved.get(k) ?? null,
          setItem: (k: string, v: string) => saved.set(k, v),
        },
        location: { hostname: 'localhost', search: '' },
      };

      expect(shouldShowLanguageOnboarding()).toBe(false);
      expect(readStoredLocale()).toBe('en');

      const appHtml = renderToStaticMarkup(React.createElement(App));
      expect(appHtml).not.toContain('data-testid="language-onboarding"');
      expect(appHtml).toContain('data-testid="single-page-portal"');
      expect(appHtml).not.toContain('data-testid="floating-glass-bottom-nav"');
      expect(appHtml).not.toContain('data-tab="home"');
    } finally {
      if (origWindow === undefined) {
        delete (globalThis as { window?: unknown }).window;
      } else {
        (globalThis as { window?: unknown }).window = origWindow;
      }
    }
  });

  it('5. Changing locale from Account updates UI, document direction, and persistence', () => {
    const { store, storage } = createMemoryStorage();
    const fakeDoc = { documentElement: { lang: 'en', dir: 'ltr' } };
    const runtime = detectTelegramRuntime({ webApp: null, isDevBuild: true, hostname: 'localhost' });

    selectAndPersistLocale('en', { storage, doc: fakeDoc });
    const enHtml = renderToStaticMarkup(
      React.createElement(AccountShellView, {
        locale: 'en',
        onLocaleChange: () => {},
        session: null,
        runtime,
        onSelectTab: () => {},
        onPushRoute: () => {},
      })
    );
    expect(enHtml).toContain('Interface Language');
    expect(enHtml).toContain('aria-pressed="true"');

    // User switches to Persian from Account settings
    selectAndPersistLocale('fa', { storage, doc: fakeDoc });
    expect(store.get(LOCALE_STORAGE_KEY)).toBe('fa');
    expect(fakeDoc.documentElement).toEqual({ lang: 'fa', dir: 'rtl' });

    const faHtml = renderToStaticMarkup(
      React.createElement(AccountShellView, {
        locale: 'fa',
        onLocaleChange: () => {},
        session: null,
        runtime,
        onSelectTab: () => {},
        onPushRoute: () => {},
      })
    );
    expect(faHtml).toContain('زبان رابط کاربری');
  });

  it('6. Missing, invalid, or unavailable storage safely returns user to first-launch selector', () => {
    const { store, storage } = createMemoryStorage();

    // Invalid string values
    for (const badValue of ['', 'de', 'FA', 'EN', 'null', 'undefined', '<script>']) {
      store.set(LOCALE_STORAGE_KEY, badValue);
      expect(readStoredLocale(storage), `badValue=${badValue}`).toBeNull();
      expect(shouldShowLanguageOnboarding(storage), `badValue=${badValue}`).toBe(true);
    }

    // Storage throwing SecurityError / QuotaExceededError
    const brokenStorage: MinimalStorage = {
      getItem: () => {
        throw new Error('SecurityError: storage denied');
      },
      setItem: () => {
        throw new Error('QuotaExceededError');
      },
    };
    expect(readStoredLocale(brokenStorage)).toBeNull();
    expect(shouldShowLanguageOnboarding(brokenStorage)).toBe(true);
    expect(persistLocale('en', brokenStorage)).toBe(false);
    expect(readStoredLocale(null)).toBeNull();
  });

  it('7. LanguageOnboardingView renders cleanly with isolated LTR and RTL blocks for both directions', () => {
    const html = renderToStaticMarkup(
      React.createElement(LanguageOnboardingView, {
        onSelectLocale: () => {},
      })
    );
    expect(html).toContain('dir="ltr"');
    expect(html).toContain('dir="rtl"');
    expect(html).toContain('Choose your language');
    expect(html).toContain('زبان خود را انتخاب کنید');
    expect(html).toContain('Left-to-Right · English');
    expect(html).toContain('راست‌به‌چپ · فارسی');
    expect(html).toContain('edge-viewport');
    expect(html).toContain('edge-safe-bottom-bar');
  });
});

describe('Phase 1.8.3 (Phase A) — Navigation History Stack & Deep-Link Namespaces', () => {
  it('defines exactly 5 primary destinations in the approved order', () => {
    expect(PRIMARY_TABS).toEqual(['home', 'subscription', 'devices', 'support', 'account']);
  });

  it('hides BackButton on root tabs, shows it on secondary routes, and pops cleanly', () => {
    let state = createInitialNavigationState();
    expect(state.activeTab).toBe('home');
    expect(shouldShowBackButton(state)).toBe(false);
    expect(getActiveSecondaryRoute(state)).toBeNull();

    // Push first secondary route
    state = navigationReducer(state, { type: 'PUSH_ROUTE', route: { id: 'orders' } });
    expect(shouldShowBackButton(state)).toBe(true);
    expect(getActiveSecondaryRoute(state)).toEqual({ id: 'orders' });

    // Push nested secondary route
    state = navigationReducer(state, {
      type: 'PUSH_ROUTE',
      route: { id: 'checkout', planCode: 'EDGE_6M' },
    });
    expect(state.stack).toHaveLength(2);
    expect(getActiveSecondaryRoute(state)).toEqual({ id: 'checkout', planCode: 'EDGE_6M' });

    // Pop returns to previous secondary route
    state = navigationReducer(state, { type: 'POP_ROUTE' });
    expect(shouldShowBackButton(state)).toBe(true);
    expect(getActiveSecondaryRoute(state)).toEqual({ id: 'orders' });

    // Pop again returns to root tab and hides BackButton
    state = navigationReducer(state, { type: 'POP_ROUTE' });
    expect(shouldShowBackButton(state)).toBe(false);
    expect(getActiveSecondaryRoute(state)).toBeNull();
    expect(state.activeTab).toBe('home');

    // Switching tab from a deep stack clears secondary stack cleanly
    state = navigationReducer(state, { type: 'PUSH_ROUTE', route: { id: 'account_pairing' } });
    state = navigationReducer(state, { type: 'SELECT_TAB', tab: 'devices' });
    expect(state.activeTab).toBe('devices');
    expect(shouldShowBackButton(state)).toBe(false);
  });

  it('strictly separates Trial Handoff (64-char Base64URL) and Account Pairing (pair_*) namespaces', () => {
    const validTrialToken = 'A'.repeat(64);
    expect(parseStartParam(validTrialToken)).toEqual({
      namespace: 'trial',
      token: validTrialToken,
    });

    // Even if a `pair_` string happens to be exactly 64 chars total, it MUST route to pairing, never trial
    const pair64 = `pair_${'B'.repeat(59)}`;
    expect(pair64).toHaveLength(64);
    expect(parseStartParam(pair64)).toEqual({
      namespace: 'pairing',
      token: 'B'.repeat(59),
    });

    // Malformed `pair_` tokens fail closed to `none` instead of falling through to trial
    expect(parseStartParam('pair_short')).toEqual({ namespace: 'none' });
    expect(parseStartParam('pair_invalid!chars!1234567890')).toEqual({ namespace: 'none' });

    // Other supported namespaces
    expect(parseStartParam('plan_EDGE_6M')).toEqual({ namespace: 'plan', planCode: 'EDGE_6M' });
    expect(parseStartParam('order_ORD-2026-0001')).toEqual({
      namespace: 'order',
      orderCode: 'ORD-2026-0001',
    });
    expect(parseStartParam('support')).toEqual({ namespace: 'support' });

    // Invalid / empty / oversized / XSS payloads fail closed to `none`
    expect(parseStartParam('')).toEqual({ namespace: 'none' });
    expect(parseStartParam(null)).toEqual({ namespace: 'none' });
    expect(parseStartParam('<script>alert(1)</script>')).toEqual({ namespace: 'none' });
    expect(parseStartParam('A'.repeat(63))).toEqual({ namespace: 'none' });
    expect(parseStartParam('A'.repeat(65))).toEqual({ namespace: 'none' });
    expect(parseStartParam('plan_EDGE_99M')).toEqual({ namespace: 'none' });
  });

  it('initializes navigation stack accurately from deep-link intents', () => {
    const trialToken = 'Z'.repeat(64);
    const trialNav = createInitialNavigationState(trialToken);
    expect(trialNav.activeTab).toBe('home');
    expect(shouldShowBackButton(trialNav)).toBe(true);
    expect(getActiveSecondaryRoute(trialNav)).toEqual({ id: 'trial_handoff', token: trialToken });

    const pairNav = createInitialNavigationState('pair_AbCdEfGh1234567890');
    expect(pairNav.activeTab).toBe('devices');
    expect(shouldShowBackButton(pairNav)).toBe(true);
    expect(getActiveSecondaryRoute(pairNav)).toEqual({
      id: 'account_pairing',
      token: 'AbCdEfGh1234567890',
    });
  });
});

describe('Phase 1.8.3 (Phase A) — Telegram WebApp Bridge vs Browser Modes', () => {
  it('distinguishes Telegram WebApp, Browser Development, and Unauthenticated Production Browser cleanly', () => {
    const telegramRuntime = detectTelegramRuntime({
      webApp: {
        initData: 'query_id=AAHd&user=%7B%22id%22%3A123%7D&hash=abc',
        initDataUnsafe: {
          start_param: 'pair_AbCdEfGh1234567890',
          user: { first_name: 'Amir', username: 'amirbtc', photo_url: 'https://t.me/i/userpic/1.jpg' },
        },
        platform: 'android',
        version: '8.0',
      },
      isDevBuild: false,
      hostname: 'edge.example.com',
    });
    expect(telegramRuntime.mode).toBe('telegram_webapp');
    expect(telegramRuntime.isTelegram).toBe(true);
    expect(telegramRuntime.hasInitData).toBe(true);
    expect(telegramRuntime.startParam).toBe('pair_AbCdEfGh1234567890');
    expect(telegramRuntime.displayUserHint.firstName).toBe('Amir');

    // Plain browser on localhost (even when telegram-web-app.js stub exists with empty initData)
    const devBrowser = detectTelegramRuntime({
      webApp: { initData: '', platform: 'unknown' },
      isDevBuild: true,
      hostname: 'localhost',
    });
    expect(devBrowser.mode).toBe('browser_development');
    expect(devBrowser.isTelegram).toBe(false);
    expect(devBrowser.hasInitData).toBe(false);

    // Non-Telegram browser in production: MUST stay unauthenticated (zero auth bypass)
    const prodBrowser = detectTelegramRuntime({
      webApp: { initData: '', platform: 'unknown' },
      isDevBuild: false,
      hostname: 'miniapp.edge-license.com',
    });
    expect(prodBrowser.mode).toBe('browser_unauthenticated');
    expect(prodBrowser.isTelegram).toBe(false);
    expect(prodBrowser.hasInitData).toBe(false);
  });

  it('invokes ready, expand, EDGE chrome colors, safe-area sync, BackButton, Haptics, and close', () => {
    const listeners = new Map<string, () => void>();
    const backClicks = new Set<() => void>();
    const mockWebApp: TelegramWebAppLike = {
      ready: vi.fn(),
      expand: vi.fn(),
      close: vi.fn(),
      setHeaderColor: vi.fn(),
      setBackgroundColor: vi.fn(),
      setBottomBarColor: vi.fn(),
      viewportStableHeight: 742,
      safeAreaInset: { top: 44, bottom: 34, left: 0, right: 0 },
      onEvent: vi.fn((ev, cb) => listeners.set(ev, cb)),
      offEvent: vi.fn((ev) => listeners.delete(ev)),
      BackButton: {
        show: vi.fn(),
        hide: vi.fn(),
        onClick: vi.fn((cb) => backClicks.add(cb)),
        offClick: vi.fn((cb) => backClicks.delete(cb)),
      },
      HapticFeedback: {
        selectionChanged: vi.fn(),
        impactOccurred: vi.fn(),
        notificationOccurred: vi.fn(),
      },
    };

    const cssProps = new Map<string, string>();
    const rootStyle = { setProperty: (k: string, v: string) => cssProps.set(k, v) };

    const teardown = initTelegramWebApp({ webApp: mockWebApp, rootStyle });
    expect(mockWebApp.ready).toHaveBeenCalledTimes(1);
    expect(mockWebApp.expand).toHaveBeenCalledTimes(1);
    expect(mockWebApp.setHeaderColor).toHaveBeenCalledWith(EDGE_CHROME_COLORS.header);
    expect(mockWebApp.setBackgroundColor).toHaveBeenCalledWith(EDGE_CHROME_COLORS.background);
    expect(mockWebApp.setBottomBarColor).toHaveBeenCalledWith(EDGE_CHROME_COLORS.bottomBar);
    expect(cssProps.get('--edge-viewport-height')).toBe('742px');
    expect(cssProps.get('--edge-safe-top')).toBe('44px');
    expect(cssProps.get('--edge-safe-bottom')).toBe('34px');

    // BackButton show/hide binding
    const onBack = vi.fn();
    const detachBack = syncTelegramBackButton(true, onBack, mockWebApp);
    expect(mockWebApp.BackButton!.show).toHaveBeenCalledTimes(1);
    expect(backClicks.has(onBack)).toBe(true);
    detachBack();
    expect(backClicks.has(onBack)).toBe(false);

    syncTelegramBackButton(false, onBack, mockWebApp);
    expect(mockWebApp.BackButton!.hide).toHaveBeenCalledTimes(1);

    // Haptics + Close
    expect(triggerHaptic('selection', mockWebApp)).toBe(true);
    expect(triggerHaptic('light', mockWebApp)).toBe(true);
    expect(triggerHaptic('success', mockWebApp)).toBe(true);
    expect(closeTelegramMiniApp(mockWebApp)).toBe(true);
    expect(mockWebApp.close).toHaveBeenCalledTimes(1);

    // Graceful no-op in plain browser (webApp = null)
    expect(triggerHaptic('selection', null)).toBe(false);
    expect(closeTelegramMiniApp(null)).toBe(false);
    syncViewportAndSafeAreas(null, rootStyle);

    teardown();
    expect(mockWebApp.offEvent).toHaveBeenCalledWith('viewportChanged', expect.any(Function));
  });
});

describe('Phase 1.8.3 (Phase A) — Responsive Shell, Safe-Area & Component Rendering', () => {
  it('renders BottomNav with 5 accessible destinations, safe-area bar, and active indicator', () => {
    const html = renderToStaticMarkup(
      React.createElement(BottomNav, {
        activeTab: 'devices',
        onSelectTab: () => {},
        labels: getShellDictionary('en').tabs,
      })
    );

    expect(html).toContain('grid-cols-5');
    expect(html).toContain('edge-safe-bottom-bar');
    expect(html).toContain('min-h-[48px]');
    expect(html).toContain('data-tab="home"');
    expect(html).toContain('data-tab="subscription"');
    expect(html).toContain('data-tab="devices"');
    expect(html).toContain('data-tab="support"');
    expect(html).toContain('data-tab="account"');
    expect(html).toContain('aria-current="page"');
  });

  it('renders AppShell with safe-area viewport, content bottom clearance, and desktop expansion', () => {
    const t = getShellDictionary('fa');
    const html = renderToStaticMarkup(
      React.createElement(AppShell, {
        header: {
          title: t.brand.name,
          isBrandHeader: true,
          canGoBack: false,
        },
        activeTab: 'home',
        onSelectTab: () => {},
        tabLabels: t.tabs,
        transitionKey: 'tab:home',
        browserDevNotice: t.common.browserDevNotice,
        children: React.createElement('div', null, 'Shell Body'),
      })
    );

    expect(html).toContain('edge-viewport');
    expect(html).toContain('edge-main-clearance');
    expect(html).toContain('max-w-[1040px]');
    expect(html).toContain('bg-[#03060B]');
    expect(html).toContain('edge-view-transition');
    expect(html).toContain(t.common.browserDevNotice);
  });

  it('renders PageHeader with RTL-mirrored Back icon on secondary routes', () => {
    const html = renderToStaticMarkup(
      React.createElement(PageHeader, {
        title: 'Orders & Payments',
        canGoBack: true,
        backLabel: 'Back',
        onBack: () => {},
      })
    );

    expect(html).toContain('aria-label="Back"');
    expect(html).toContain('rtl:rotate-180');
    expect(html).toContain('min-w-[44px]');
    expect(html).toContain('min-h-[44px]');
  });

  it('renders all 7 reusable UI primitives cleanly without static pill clutter or fake data', () => {
    const html = renderToStaticMarkup(
      React.createElement(
        'div',
        null,
        React.createElement(SurfaceCard, { variant: 'hero', children: 'Hero Content' }),
        React.createElement(StatusIndicator, { tone: 'turquoise', label: 'Connected', detail: '1 device' }),
        React.createElement(ActionButton, { variant: 'primary', loading: true }, 'Save'),
        React.createElement(SkeletonBlock, { variant: 'hero' }),
        React.createElement(StateBlock, {
          kind: 'offline',
          title: 'Offline',
          description: 'Reconnect to continue',
          actionLabel: 'Retry',
          onAction: () => {},
        }),
        React.createElement(
          BottomSheet,
          { open: true, onClose: () => {}, title: 'Details', closeLabel: 'Close' },
          'Sheet Content'
        ),
        React.createElement(ConfirmDialog, {
          open: true,
          onClose: () => {},
          onConfirm: () => {},
          title: 'Confirm Action',
          description: 'Please confirm',
          confirmLabel: 'Confirm',
          cancelLabel: 'Cancel',
          closeLabel: 'Close',
        })
      )
    );

    expect(html).toContain('edge-hero-surface');
    expect(html).toContain('Connected');
    expect(html).toContain('aria-busy="true"');
    expect(html).toContain('edge-skeleton-pulse');
    expect(html).toContain('role="alert"');
    expect(html).toContain('role="dialog"');
    expect(html).toContain('edge-safe-bottom-bar');
  });

  it('renders all 5 destination shells honestly with zero fake user data and strict owner gate', () => {
    const runtime = detectTelegramRuntime({ webApp: null, isDevBuild: true, hostname: 'localhost' });
    const common = {
      locale: 'en' as const,
      session: null,
      runtime,
      onSelectTab: () => {},
      onPushRoute: () => {},
    };

    const homeHtml = renderToStaticMarkup(React.createElement(HomeShellView, common));
    const subHtml = renderToStaticMarkup(React.createElement(SubscriptionShellView, common));
    const devHtml = renderToStaticMarkup(React.createElement(DevicesShellView, common));
    const supHtml = renderToStaticMarkup(React.createElement(SupportShellView, common));
    const accHtml = renderToStaticMarkup(
      React.createElement(AccountShellView, { ...common, onLocaleChange: () => {} })
    );
    const ownerDeniedHtml = renderToStaticMarkup(
      React.createElement(SecondaryRouteShellView, {
        route: { id: 'owner' },
        locale: 'en',
        session: null,
        onGoBack: () => {},
      })
    );

    expect(homeHtml).toContain('No active subscription is linked');
    expect(homeHtml).toContain('No recent account activity yet.');
    // Subscription displays authoritative FIXED_PLANS pricing ($1.99 .. $16.99) and honest empty active state
    expect(subHtml).toContain('$1.99 USDC');
    expect(subHtml).toContain('$16.99 USDC');
    expect(subHtml).toContain('No active subscription');
    // Devices & Support show honest empty states
    expect(devHtml).toContain('No devices connected yet');
    expect(supHtml).toContain('No support requests yet');
    // Account hides Owner Console when unauthenticated and isolates BiDi language controls
    expect(accHtml).not.toContain('Owner Console');
    expect(accHtml).toContain('Launch via Official Telegram Bot');
    // Owner secondary route fails closed when no verified adminRole exists
    expect(ownerDeniedHtml).toContain('Restricted to Authorized Owner');
  });
});
