import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { AccountSettingsView } from '../src/client/components/AccountSettingsView';
import { DevicesManagementView } from '../src/client/components/DevicesManagementView';
import { HomeDashboardView } from '../src/client/components/HomeDashboardView';
import { NotificationsView } from '../src/client/components/NotificationsView';
import { SettingsView } from '../src/client/components/SettingsView';
import {
  BottomNav,
  PageHeader,
  SecondaryRouteShellView,
} from '../src/client/components/shell';
import {
  getNextCarouselIndex,
  SUBSCRIPTION_CAROUSEL_INTERVAL_MS,
  SubscriptionCarouselView,
} from '../src/client/components/SubscriptionCarouselView';
import { SupportCenterView } from '../src/client/components/SupportCenterView';
import {
  createInitialNavigationState,
  navigationReducer,
  shouldShowBackButton,
} from '../src/client/navigation/router';
import {
  detectTelegramRuntime,
  type TelegramWebAppLike,
} from '../src/client/telegram/webAppBridge';
import {
  applyDocumentTheme,
  DEFAULT_THEME_MODE,
  readStoredThemeMode,
  resolveEffectiveTheme,
  selectAndPersistTheme,
  THEME_STORAGE_KEY,
} from '../src/client/theme/theme';
import {
  buildRecentActivity,
  categorizeNotification,
  countUnreadNotifications,
  deriveAccountSummary,
  getAuthoritativeFallbackPlans,
  maskFingerprint,
} from '../src/client/utils/accountData';
import type {
  AuthSessionResponse,
  DeviceRecord,
  LicenseRecord,
  NotificationRecord,
  OrderRecord,
  SubscriptionRecord,
  SupportTicketRecord,
} from '../src/shared/types';
import { FIXED_PLANS } from '../src/shared/constants';
import { getShellDictionary } from '../src/client/i18n/dictionaries';

function makeSession(overrides?: Partial<AuthSessionResponse>): AuthSessionResponse {
  return {
    authenticated: true,
    authMode: 'telegram_init_data',
    phase: '1.8',
    paymentMode: 'DRY_RUN',
    licenseMode: 'ACTIVE',
    user: {
      id: 42,
      telegram_id: '777888999',
      username: 'amirbtc_user',
      first_name: 'Amir',
      last_name: 'Hossein',
      language_code: 'fa',
      status: 'active',
      created_at: '2026-10-01T10:00:00.000Z',
      updated_at: '2026-12-01T10:00:00.000Z',
      last_seen_at: '2026-12-10T10:00:00.000Z',
    },
    adminRole: null,
    permissions: [],
    channelMembership: {
      channel: '@AMIR_BTC_2024',
      status: 'member',
      ownerBypass: false,
      checkedAtIso: '2026-12-10T10:00:00.000Z',
    },
    ...overrides,
  };
}

function makeTelegramRuntime(opts?: { isPremium?: boolean }) {
  const webApp: TelegramWebAppLike = {
    initData: 'query_id=AAHd&user=%7B%22id%22%3A777888999%7D&hash=abc',
    initDataUnsafe: {
      user: {
        id: 777888999,
        first_name: 'Amir',
        last_name: 'Hossein',
        username: 'amirbtc_user',
        language_code: 'fa',
        photo_url: 'https://t.me/i/userpic/320/edge.jpg',
        is_premium: opts?.isPremium ?? false,
      },
    },
    platform: 'android',
    version: '8.1',
  };
  return detectTelegramRuntime({ webApp, isDevBuild: false, hostname: 'app.edge.test' });
}

describe('Phase 1.8.3.6 — Dashboard States & Truthful Account Derivation', () => {
  const plans = getAuthoritativeFallbackPlans();
  const futureDate = '2027-06-01T00:00:00.000Z';
  const pastDate = '2025-01-01T00:00:00.000Z';
  const nowMs = Date.parse('2026-12-11T12:00:00.000Z');

  it('derives FREE, pending_payment, expired, and PRO states strictly from backend records', () => {
    const freeSummary = deriveAccountSummary({
      subscriptions: [],
      licenses: [],
      orders: [],
      plans,
      nowMs,
    });
    expect(freeSummary.tier).toBe('FREE');
    expect(freeSummary.state).toBe('free');
    expect(freeSummary.isAppConnected).toBe(false);

    const pendingOrder: OrderRecord = {
      id: 1,
      order_code: 'ORD-2026-1001',
      user_id: 42,
      plan_id: 3,
      plan_code: 'EDGE_6M',
      expected_amount_usdc_micro: 8990000,
      expected_amount_usd: '8.99',
      network: 'Polygon PoS',
      token_contract: '0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359',
      destination_wallet: '0x1111111111111111111111111111111111111111',
      status: 'pending_payment',
      expires_at: futureDate,
      created_at: '2026-12-11T10:00:00.000Z',
      updated_at: '2026-12-11T10:00:00.000Z',
    };

    const pendingSummary = deriveAccountSummary({
      subscriptions: [],
      licenses: [],
      orders: [pendingOrder],
      plans,
      nowMs,
    });
    expect(pendingSummary.tier).toBe('FREE');
    expect(pendingSummary.state).toBe('pending_payment');

    const expiredSub: SubscriptionRecord = {
      id: 5,
      user_id: 42,
      plan_id: 1,
      order_id: 1,
      status: 'expired',
      starts_at: '2024-12-01T00:00:00.000Z',
      expires_at: pastDate,
      auto_renew_reminded: 1,
      created_at: '2024-12-01T00:00:00.000Z',
      updated_at: pastDate,
    };

    const expiredSummary = deriveAccountSummary({
      subscriptions: [expiredSub],
      licenses: [],
      orders: [],
      plans,
      nowMs,
    });
    expect(expiredSummary.tier).toBe('FREE');
    expect(expiredSummary.state).toBe('expired');

    const activeSub: SubscriptionRecord = {
      id: 9,
      user_id: 42,
      plan_id: 3,
      order_id: 1,
      status: 'active',
      starts_at: '2026-12-01T00:00:00.000Z',
      expires_at: futureDate,
      auto_renew_reminded: 0,
      created_at: '2026-12-01T00:00:00.000Z',
      updated_at: '2026-12-01T00:00:00.000Z',
    };
    const activeDevice: DeviceRecord = {
      id: 7,
      license_id: 3,
      user_id: 42,
      device_fingerprint: 'abcdef1234567890fedcba0987654321',
      device_model: 'Pixel 9 Pro',
      android_version: '15',
      app_version: '2.4.0',
      status: 'active',
      first_bound_at: '2026-12-02T00:00:00.000Z',
      last_seen_at: '2026-12-11T11:30:00.000Z',
    };
    const activeLic: LicenseRecord & { devices: DeviceRecord[] } = {
      id: 3,
      license_key: 'EDGE-PRO-KEY-2026',
      subscription_id: 9,
      user_id: 42,
      rsa_key_id: 'rsa-v1',
      payload_json: '{}',
      signature_base64: 'sig',
      status: 'active',
      max_devices: 3,
      issued_at: '2026-12-01T00:00:00.000Z',
      expires_at: futureDate,
      revoked_at: null,
      revoke_reason: null,
      last_validated_at: '2026-12-11T11:30:00.000Z',
      devices: [activeDevice],
    };

    const proSummary = deriveAccountSummary({
      subscriptions: [activeSub],
      licenses: [activeLic],
      orders: [],
      plans,
      nowMs,
    });
    expect(proSummary.tier).toBe('PRO');
    expect(proSummary.state).toBe('active');
    expect(proSummary.isAppConnected).toBe(true);
    expect(proSummary.activeDevicesCount).toBe(1);
    expect(proSummary.deviceLimit).toBe(3);
  });

  it('renders Guest, PRO Active, and Real Recent Activity views cleanly in HomeDashboardView', () => {
    const guestRuntime = detectTelegramRuntime({ webApp: null, isDevBuild: true, hostname: 'localhost' });
    const guestSummary = deriveAccountSummary({
      subscriptions: [],
      licenses: [],
      orders: [],
      plans,
      nowMs,
    });

    const guestHtml = renderToStaticMarkup(
      React.createElement(HomeDashboardView, {
        locale: 'en',
        session: null,
        runtime: guestRuntime,
        summary: guestSummary,
        recentActivity: [],
        unreadNotificationsCount: 0,
        onSelectTab: () => {},
        onPushRoute: () => {},
      })
    );
    expect(guestHtml).toContain('Welcome to EDGE License Center');
    expect(guestHtml).toContain('FREE');
    expect(guestHtml).toContain('No recent account activity yet.');

    const proSub: SubscriptionRecord = {
      id: 9,
      user_id: 42,
      plan_id: 3,
      order_id: 1,
      status: 'active',
      starts_at: '2026-12-01T00:00:00.000Z',
      expires_at: futureDate,
      auto_renew_reminded: 0,
      created_at: '2026-12-01T00:00:00.000Z',
      updated_at: '2026-12-01T00:00:00.000Z',
    };
    const proSummary = deriveAccountSummary({
      subscriptions: [proSub],
      licenses: [],
      orders: [],
      plans,
      nowMs,
    });
    const activity = buildRecentActivity({
      orders: [
        {
          id: 10,
          order_code: 'ORD-REAL-999',
          user_id: 42,
          plan_id: 3,
          plan_code: 'EDGE_6M',
          expected_amount_usdc_micro: 8990000,
          expected_amount_usd: '8.99',
          network: 'Polygon PoS',
          token_contract: '0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359',
          destination_wallet: '0x1111111111111111111111111111111111111111',
          status: 'confirmed',
          expires_at: futureDate,
          created_at: '2026-12-10T10:00:00.000Z',
          updated_at: '2026-12-10T10:00:00.000Z',
        },
      ],
      payments: [],
      subscriptions: [proSub],
      licenses: [],
      tickets: [],
      notifications: [],
    });

    const proHtml = renderToStaticMarkup(
      React.createElement(HomeDashboardView, {
        locale: 'en',
        session: makeSession(),
        runtime: makeTelegramRuntime({ isPremium: true }),
        summary: proSummary,
        recentActivity: activity,
        unreadNotificationsCount: 3,
        onSelectTab: () => {},
        onPushRoute: () => {},
      })
    );
    expect(proHtml).toContain('Amir Hossein');
    expect(proHtml).toContain('@amirbtc_user');
    expect(proHtml).toContain('PRO');
    expect(proHtml).toContain('Telegram Premium');
    expect(proHtml).toContain('ORD-REAL-999');
    expect(proHtml).toContain('3 unread');
  });
});

describe('Phase 1.8.3.6 — Profile-Focused Account & Settings', () => {
  const plans = getAuthoritativeFallbackPlans();

  it('renders AccountSettingsView focused cleanly on Telegram Profile Card with PRO/FREE start & Settings gear', () => {
    const proSub: SubscriptionRecord = {
      id: 9,
      user_id: 42,
      plan_id: 3,
      order_id: 1,
      status: 'active',
      starts_at: '2026-12-01T00:00:00.000Z',
      expires_at: '2027-06-01T00:00:00.000Z',
      auto_renew_reminded: 0,
      created_at: '2026-12-01T00:00:00.000Z',
      updated_at: '2026-12-01T00:00:00.000Z',
    };
    const proSummary = deriveAccountSummary({
      subscriptions: [proSub],
      licenses: [],
      orders: [],
      plans,
    });

    const html = renderToStaticMarkup(
      React.createElement(AccountSettingsView, {
        locale: 'en',
        themeMode: 'dark',
        session: makeSession(),
        runtime: makeTelegramRuntime({ isPremium: true }),
        summary: proSummary,
        onPushRoute: () => {},
      })
    );

    expect(html).toContain('data-testid="account-tier-badge"');
    expect(html).toContain('PRO');
    expect(html).toContain('data-testid="account-settings-gear"');
    expect(html).toContain('Amir Hossein');
    expect(html).toContain('777888999');
    expect(html).toContain('https://t.me/i/userpic/320/edge.jpg');
    expect(html).not.toContain('Owner Console');
  });

  it('shows Owner Console ONLY when server-verified adminRole is present', () => {
    const freeSummary = deriveAccountSummary({
      subscriptions: [],
      licenses: [],
      orders: [],
      plans,
    });
    const adminHtml = renderToStaticMarkup(
      React.createElement(AccountSettingsView, {
        locale: 'en',
        themeMode: 'dark',
        session: makeSession({ adminRole: 'super_admin' }),
        runtime: makeTelegramRuntime(),
        summary: freeSummary,
        onPushRoute: () => {},
      })
    );
    expect(adminHtml).toContain('Owner Console');
  });

  it('renders SettingsView with Dark/Light/System theme options, RTL/LTR languages, Terms, Privacy, About, and Version', () => {
    const html = renderToStaticMarkup(
      React.createElement(SettingsView, {
        locale: 'fa',
        themeMode: 'light',
        onLocaleChange: () => {},
        onThemeChange: () => {},
      })
    );
    expect(html).toContain('data-theme-option="dark"');
    expect(html).toContain('data-theme-option="light"');
    expect(html).toContain('data-theme-option="system"');
    expect(html).toContain('تم نمایش');
    expect(html).toContain('قوانین و شرایط استفاده');
    expect(html).toContain('حریم خصوصی');
    expect(html).toContain('درباره AMIRBTC');
    expect(html).toContain('1.8.3.6 Obsidian');
  });
});

describe('Phase 1.8.3.6 — Subscription Horizontal Carousel', () => {
  const plans = getAuthoritativeFallbackPlans();

  it('uses authoritative FIXED_PLANS catalog, 5s auto-advance interval, and wrap-around prev/next indexing', () => {
    expect(SUBSCRIPTION_CAROUSEL_INTERVAL_MS).toBe(5000);
    expect(plans.map((p) => p.code)).toEqual(FIXED_PLANS.map((p) => p.code));
    expect(getNextCarouselIndex(0, 4, -1)).toBe(3);
    expect(getNextCarouselIndex(3, 4, 1)).toBe(0);
    expect(getNextCarouselIndex(1, 4, 1)).toBe(2);
  });

  it('renders graphical horizontal plan cards with controls and active indicators', () => {
    const freeSummary = deriveAccountSummary({
      subscriptions: [],
      licenses: [],
      orders: [],
      plans,
    });

    const html = renderToStaticMarkup(
      React.createElement(SubscriptionCarouselView, {
        locale: 'en',
        session: makeSession(),
        config: null,
        plans,
        orders: [],
        summary: freeSummary,
        onRefreshData: async () => {},
        onPushRoute: () => {},
      })
    );

    expect(html).toContain('data-testid="subscription-carousel"');
    expect(html).toContain('data-testid="carousel-prev-btn"');
    expect(html).toContain('data-testid="carousel-next-btn"');
    expect(html).toContain('data-plan-card="EDGE_1M"');
    expect(html).toContain('data-plan-card="EDGE_6M"');
    expect(html).toContain('data-plan-card="EDGE_12M"');
    expect(html).toContain('$1.99 USDC');
    expect(html).toContain('$8.99 USDC');
    expect(html).toContain('$16.99 USDC');
    expect(html).toContain('data-carousel-dot="0"');
    expect(html).toContain('Best Value');
    expect(html).toContain('data-testid="best-value-label"');
    expect(html).toContain('1 Active Device');
    const bestValueMatches = html.match(/data-testid="best-value-label"/g) ?? [];
    expect(bestValueMatches).toHaveLength(1);
    expect(html).toMatch(/data-plan-card="EDGE_12M"[^>]*data-active="true"[^>]*data-best-value="true"/);
    expect(html).toMatch(/data-plan-card="EDGE_6M"[^>]*data-best-value="false"/);
    expect(html).toContain('role="button"');
    expect(html).toContain('tabindex="0"');
  });
});

describe('Phase 1.8.3.6 — Devices Management, Notifications & Support Center', () => {
  const plans = getAuthoritativeFallbackPlans();

  it('renders bound Android devices with masked fingerprints and hides private keys', () => {
    const masked = maskFingerprint('1234567890abcdef1234567890abcdef');
    expect(masked).toBe('123456...cdef');

    const device: DeviceRecord = {
      id: 1,
      license_id: 2,
      user_id: 42,
      device_fingerprint: 'abcdef1234567890fedcba0987654321',
      device_model: 'Samsung Galaxy S24 Ultra',
      android_version: '14',
      app_version: '2.5.1',
      status: 'active',
      first_bound_at: '2026-12-01T00:00:00.000Z',
      last_seen_at: '2026-12-11T10:00:00.000Z',
    };
    const lic: LicenseRecord & { devices: DeviceRecord[] } = {
      id: 2,
      license_key: 'EDGE-KEY-ABC-9999',
      subscription_id: 1,
      user_id: 42,
      rsa_key_id: 'rsa-v1',
      payload_json: '{}',
      signature_base64: 'sig',
      status: 'active',
      max_devices: 5,
      issued_at: '2026-12-01T00:00:00.000Z',
      expires_at: '2027-12-01T00:00:00.000Z',
      revoked_at: null,
      revoke_reason: null,
      last_validated_at: '2026-12-11T10:00:00.000Z',
      devices: [device],
    };

    const summary = deriveAccountSummary({
      subscriptions: [],
      licenses: [lic],
      orders: [],
      plans,
      nowMs: Date.parse('2026-12-11T12:00:00.000Z'),
    });

    const html = renderToStaticMarkup(
      React.createElement(DevicesManagementView, {
        locale: 'en',
        session: makeSession(),
        summary,
        onRefreshData: async () => {},
        onPushRoute: () => {},
      })
    );
    expect(html).toContain('Samsung Galaxy S24 Ultra');
    expect(html).toContain('abcdef...4321');
    expect(html).not.toContain('abcdef1234567890fedcba0987654321');
    expect(html).not.toContain('Unlink Device');
    expect(html).toContain('Request via Support');
    expect(html).toContain('All plans are limited to 1 active device.');
    expect(html).toContain('Self-service unbinding is disabled; device replacement requires an official support ticket.');
    expect(html).toContain('1 / 5');
  });

  it('categorizes real notifications accurately, counts unread items, and renders empty state honestly', () => {
    const notes: NotificationRecord[] = [
      {
        id: 1,
        user_id: 42,
        channel: 'mini_app',
        type: 'payment_confirmed',
        title: 'Payment Verified',
        body: 'Your USDC payment is confirmed.',
        status: 'sent',
        attempts: 1,
        last_error: null,
        sent_at: '2026-12-11T09:00:00.000Z',
        created_at: '2026-12-11T09:00:00.000Z',
      },
      {
        id: 2,
        user_id: 42,
        channel: 'mini_app',
        type: 'ticket_replied',
        title: 'Support Reply',
        body: 'Admin answered your ticket.',
        status: 'read',
        attempts: 1,
        last_error: null,
        sent_at: '2026-12-11T08:00:00.000Z',
        created_at: '2026-12-11T08:00:00.000Z',
      },
    ];

    expect(categorizeNotification(notes[0])).toBe('payment');
    expect(categorizeNotification(notes[1])).toBe('support');
    expect(countUnreadNotifications(notes, [])).toBe(1);
    expect(countUnreadNotifications(notes, [1])).toBe(0);

    const listHtml = renderToStaticMarkup(
      React.createElement(NotificationsView, {
        locale: 'en',
        session: makeSession(),
        notifications: notes,
        acknowledgedIds: [],
        onAcknowledgeOne: () => {},
        onAcknowledgeAll: () => {},
        onSelectTab: () => {},
        onPushRoute: () => {},
      })
    );
    expect(listHtml).toContain('Payment Verified');
    expect(listHtml).toContain('read-receipt sync');

    const emptyHtml = renderToStaticMarkup(
      React.createElement(NotificationsView, {
        locale: 'en',
        session: makeSession(),
        notifications: [],
        acknowledgedIds: [],
        onAcknowledgeOne: () => {},
        onAcknowledgeAll: () => {},
        onSelectTab: () => {},
        onPushRoute: () => {},
      })
    );
    expect(emptyHtml).toContain('No notifications yet');
  });

  it('renders SupportCenterView ticket list, detail timeline with admin_reply, and create mode truthful gaps', () => {
    const ticket: SupportTicketRecord = {
      id: 11,
      ticket_code: 'TKT-2026-0042',
      user_id: 42,
      order_id: null,
      subject: '[Payment & TxID] TxID delay',
      message: 'Submitted my Polygon transaction 10 minutes ago.',
      status: 'resolved',
      priority: 'high',
      assigned_admin_id: 1,
      admin_reply: 'Payment verified and license issued.',
      created_at: '2026-12-11T08:00:00.000Z',
      updated_at: '2026-12-11T08:15:00.000Z',
      closed_at: null,
    };

    const listHtml = renderToStaticMarkup(
      React.createElement(SupportCenterView, {
        locale: 'en',
        session: makeSession(),
        tickets: [ticket],
        orders: [],
        onRefreshData: async () => {},
      })
    );
    expect(listHtml).toContain('TKT-2026-0042');
    expect(listHtml).toContain('Answered');

    const detailHtml = renderToStaticMarkup(
      React.createElement(SupportCenterView, {
        locale: 'en',
        session: makeSession(),
        tickets: [ticket],
        orders: [],
        initialMode: 'detail',
        initialTicketCode: 'TKT-2026-0042',
        onRefreshData: async () => {},
      })
    );
    expect(detailHtml).toContain('data-testid="ticket-timeline"');
    expect(detailHtml).toContain('Submitted my Polygon transaction 10 minutes ago.');
    expect(detailHtml).toContain('Payment verified and license issued.');
    expect(detailHtml).toContain('dedicated backend endpoints');

    const createHtml = renderToStaticMarkup(
      React.createElement(SupportCenterView, {
        locale: 'en',
        session: makeSession(),
        tickets: [],
        orders: [],
        initialMode: 'create',
        onRefreshData: async () => {},
      })
    );
    expect(createHtml).toContain('File attachments require backend upload storage support');
  });
});

describe('Phase 1.8.3.6 — Theme Switching, Floating Glass Dock & RTL/LTR Navigation', () => {
  it('supports Dark / Light / System themes, persists state, toggles .dark, and updates Telegram chrome colors', () => {
    const store = new Map<string, string>();
    const storage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => store.set(k, v),
    };
    const classes = new Set<string>();
    const fakeDoc = {
      documentElement: {
        classList: {
          toggle: (token: string, force?: boolean) => {
            if (force) classes.add(token);
            else classes.delete(token);
          },
        },
        dataset: {} as Record<string, string | undefined>,
      },
    };
    const webApp: TelegramWebAppLike = {
      colorScheme: 'light',
      setHeaderColor: vi.fn(),
      setBackgroundColor: vi.fn(),
      setBottomBarColor: vi.fn(),
    };

    expect(DEFAULT_THEME_MODE).toBe('dark');
    expect(readStoredThemeMode(storage)).toBe('dark');

    const lightRes = selectAndPersistTheme('light', { storage, doc: fakeDoc, webApp });
    expect(lightRes).toEqual({ mode: 'light', effective: 'light', persisted: true });
    expect(store.get(THEME_STORAGE_KEY)).toBe('light');
    expect(classes.has('dark')).toBe(false);
    expect(webApp.setHeaderColor).toHaveBeenCalledWith('#F5F7FB');

    const darkRes = selectAndPersistTheme('dark', { storage, doc: fakeDoc, webApp });
    expect(darkRes).toEqual({ mode: 'dark', effective: 'dark', persisted: true });
    expect(classes.has('dark')).toBe(true);
    expect(webApp.setHeaderColor).toHaveBeenCalledWith('#03060B');

    // System follows Telegram WebApp colorScheme cleanly when provided
    expect(resolveEffectiveTheme('system', { webApp })).toBe('light');
    expect(applyDocumentTheme('system', { doc: fakeDoc, webApp })).toBe('light');
  });

  it('renders Floating Glass BottomNav dock and PageHeader unread badge, plus BackButton stack for settings', () => {
    const navHtml = renderToStaticMarkup(
      React.createElement(BottomNav, {
        activeTab: 'home',
        onSelectTab: () => {},
        labels: getShellDictionary('fa').tabs,
      })
    );
    expect(navHtml).toContain('data-testid="floating-glass-bottom-nav"');
    expect(navHtml).toContain('edge-glass-dock');
    expect(navHtml).toContain('backdrop-blur-md');

    const headerHtml = renderToStaticMarkup(
      React.createElement(PageHeader, {
        title: 'EDGE LICENSE CENTER',
        isBrandHeader: true,
        unreadNotificationsCount: 4,
        onOpenNotifications: () => {},
        connectionStatus: { connected: true, label: 'Connected' },
      })
    );
    expect(headerHtml).toContain('data-testid="header-notifications-btn"');
    expect(headerHtml).toContain('data-testid="header-notifications-badge"');
    expect(headerHtml).toContain('>4<');
    expect(headerHtml).toContain('Connected');

    let nav = createInitialNavigationState();
    nav = navigationReducer(nav, { type: 'SELECT_TAB', tab: 'account' });
    nav = navigationReducer(nav, { type: 'PUSH_ROUTE', route: { id: 'settings' } });
    expect(shouldShowBackButton(nav)).toBe(true);

    const settingsRouteHtml = renderToStaticMarkup(
      React.createElement(SecondaryRouteShellView, {
        route: { id: 'settings' },
        locale: 'en',
        session: null,
        themeMode: 'dark',
        onGoBack: () => {},
      })
    );
    expect(settingsRouteHtml).toContain('data-testid="settings-view"');
  });
});

describe('Phase 1.8.3.8 — Targeted Visual & RTL Refinement Regressions', () => {
  const plans = getAuthoritativeFallbackPlans();

  it('1. Places Account PRO/FREE badge at logical start without dir="ltr" on the positioned inset element so RTL never collides with end gear', () => {
    const freeSummary = deriveAccountSummary({
      subscriptions: [],
      licenses: [],
      orders: [],
      plans,
    });

    const faHtml = renderToStaticMarkup(
      React.createElement(AccountSettingsView, {
        locale: 'fa',
        themeMode: 'dark',
        session: null,
        runtime: detectTelegramRuntime({ webApp: null, isDevBuild: true, hostname: 'localhost' }),
        summary: freeSummary,
        onPushRoute: () => {},
      })
    );

    const badgeMatch = /<span[^>]*data-testid="account-tier-badge"[^>]*>/.exec(faHtml);
    expect(badgeMatch?.[0]).toBeTruthy();
    expect(badgeMatch![0]).toContain('start-4');
    expect(badgeMatch![0]).not.toContain('dir="ltr"');
    expect(faHtml).toContain('<span dir="ltr" class="inline-block">FREE</span>');
    expect(faHtml).toContain('data-testid="account-settings-gear"');
    expect(faHtml).toContain('end-3');
  });

  it('2. Uses concise "Plans" label in BottomNav EN while preserving full "Subscription" title and Persian nav labels', () => {
    const en = getShellDictionary('en');
    const fa = getShellDictionary('fa');

    expect(en.tabs.subscription).toBe('Subscription');
    expect(en.navTabs.subscription).toBe('Plans');
    expect(fa.navTabs).toEqual(fa.tabs);

    const enNavHtml = renderToStaticMarkup(
      React.createElement(BottomNav, {
        activeTab: 'subscription',
        onSelectTab: () => {},
        labels: en.navTabs,
      })
    );
    expect(enNavHtml).toContain('>Plans<');
    expect(enNavHtml).not.toContain('truncate');
  });

  it('3. Allows two-line Hero heading wrapping and compact mobile CTA stacking under 420px without losing PRO/FREE badge or BiDi handles', () => {
    const guestSummary = deriveAccountSummary({
      subscriptions: [],
      licenses: [],
      orders: [],
      plans,
    });

    const html = renderToStaticMarkup(
      React.createElement(HomeDashboardView, {
        locale: 'fa',
        session: null,
        runtime: detectTelegramRuntime({ webApp: null, isDevBuild: true, hostname: 'localhost' }),
        summary: guestSummary,
        recentActivity: [],
        unreadNotificationsCount: 0,
        onSelectTab: () => {},
        onPushRoute: () => {},
      })
    );

    expect(html).toContain('line-clamp-2');
    expect(html).not.toContain('<h2 class="text-base sm:text-lg font-semibold text-[var(--edge-text-primary)] truncate"');
    expect(html).toContain('data-testid="home-connection-strip"');
    expect(html).toContain('flex-col min-[420px]:flex-row');
    expect(html).toContain('data-testid="home-connect-cta"');
    expect(html).toContain('data-testid="home-account-tier"');
    expect(html).toContain('<span dir="ltr" class="font-mono inline-block">@EDGE_LicenceBot</span>');
  });

  it('4. Renders a single primary CTA in Support empty state and shows header action only when tickets exist', () => {
    const emptyHtml = renderToStaticMarkup(
      React.createElement(SupportCenterView, {
        locale: 'en',
        session: makeSession(),
        tickets: [],
        orders: [],
        onRefreshData: async () => {},
      })
    );
    expect(emptyHtml).not.toContain('data-testid="support-header-new-btn"');
    expect(emptyHtml.match(/Create Support Request/g)).toHaveLength(1);

    const ticket: SupportTicketRecord = {
      id: 1,
      ticket_code: 'TKT-2026-0001',
      user_id: 42,
      order_id: null,
      subject: 'Test',
      message: 'Help',
      status: 'open',
      priority: 'normal',
      assigned_admin_id: null,
      admin_reply: null,
      created_at: '2026-12-11T08:00:00.000Z',
      updated_at: '2026-12-11T08:00:00.000Z',
      closed_at: null,
    };
    const populatedHtml = renderToStaticMarkup(
      React.createElement(SupportCenterView, {
        locale: 'en',
        session: makeSession(),
        tickets: [ticket],
        orders: [],
        onRefreshData: async () => {},
      })
    );
    expect(populatedHtml).toContain('data-testid="support-header-new-btn"');
  });

  it('5. Places Subscription carousel indicators above the horizontal plan track for above-dock visibility', () => {
    const freeSummary = deriveAccountSummary({
      subscriptions: [],
      licenses: [],
      orders: [],
      plans,
    });
    const html = renderToStaticMarkup(
      React.createElement(SubscriptionCarouselView, {
        locale: 'en',
        session: makeSession(),
        config: null,
        plans,
        orders: [],
        summary: freeSummary,
        onRefreshData: async () => {},
        onPushRoute: () => {},
      })
    );
    const paginationPos = html.indexOf('data-testid="carousel-pagination"');
    const firstPlanPos = html.indexOf('data-plan-card="EDGE_1M"');
    expect(paginationPos).toBeGreaterThan(-1);
    expect(firstPlanPos).toBeGreaterThan(paginationPos);
  });

  it('6. Renders Notifications category strip with horizontal scroll, scroll-fade affordance, and System reachability', () => {
    const html = renderToStaticMarkup(
      React.createElement(NotificationsView, {
        locale: 'en',
        session: makeSession(),
        notifications: [],
        acknowledgedIds: [],
        onAcknowledgeOne: () => {},
        onAcknowledgeAll: () => {},
        onSelectTab: () => {},
        onPushRoute: () => {},
      })
    );
    expect(html).toContain('data-testid="notification-filter-strip"');
    expect(html).toContain('data-filter-category="support"');
    expect(html).toContain('data-filter-category="system"');
    expect(html).toContain('bg-gradient-to-l');
    expect(html).toContain('rtl:bg-gradient-to-r');
  });

  it('7. Isolates @EDGE_LicenceBot in dir="ltr" spans inside Persian Settings & Account views', () => {
    const settingsHtml = renderToStaticMarkup(
      React.createElement(SettingsView, {
        locale: 'fa',
        themeMode: 'dark',
        onLocaleChange: () => {},
        onThemeChange: () => {},
      })
    );
    expect(settingsHtml).toContain('<span dir="ltr" class="inline-block font-mono">@EDGE_LicenceBot</span>');
  });

  it('8. Configures theme-aware Light (#F5F7FB) / Dark (#03060B) body styling in index.html', async () => {
    const fs = await import('node:fs');
    const path = await import('node:path');
    const indexHtml = fs.readFileSync(path.resolve(process.cwd(), 'index.html'), 'utf8');
    expect(indexHtml).toContain('bg-[#F5F7FB]');
    expect(indexHtml).toContain('dark:bg-[#03060B]');
    expect(indexHtml).toContain('dark:text-[#F3F5F8]');
  });
});

