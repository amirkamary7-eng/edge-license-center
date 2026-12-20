import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import App from '../src/App';
import { LanguageOnboardingView } from '../src/client/components/shell';
import {
  SinglePagePortalView,
  type ActivePortalModal,
  type SinglePagePortalViewProps,
} from '../src/client/components/SinglePagePortalView';
import { LOCALE_STORAGE_KEY } from '../src/client/i18n/locale';
import { MISSING_LEGAL_AND_CONTACT_ITEMS } from '../src/client/i18n/singlePageCopy';
import {
  detectTelegramRuntime,
  syncTelegramBackButton,
  type TelegramWebAppLike,
} from '../src/client/telegram/webAppBridge';
import {
  deriveAccountSummary,
  deriveAppConnectionState,
  deriveSubscriptionHeroState,
  getAuthoritativeFallbackPlans,
  isPlanBestValue,
} from '../src/client/utils/accountData';
import type {
  AuthSessionResponse,
  DeviceRecord,
  LicenseRecord,
  NotificationRecord,
  PlanRecord,
  SubscriptionRecord,
} from '../src/shared/types';

function makeAuthSession(overrides?: Partial<AuthSessionResponse>): AuthSessionResponse {
  return {
    authenticated: true,
    authMode: 'telegram_init_data',
    phase: 'phase57',
    paymentMode: 'DRY_RUN',
    licenseMode: 'DRY_RUN',
    user: {
      id: 42,
      telegram_id: '700100200',
      username: 'amir_trader',
      first_name: 'Amir',
      last_name: 'Test',
      language_code: 'fa',
      status: 'active',
      created_at: '2026-01-01T00:00:00.000Z',
      updated_at: '2026-01-01T00:00:00.000Z',
      last_seen_at: '2026-12-20T00:00:00.000Z',
    },
    adminRole: null,
    permissions: [],
    channelMembership: {
      channel: '@AMIR_BTC_2024',
      status: 'member',
      ownerBypass: false,
      checkedAtIso: '2026-12-20T00:00:00.000Z',
    },
    ...overrides,
  };
}

function makeActiveSubscription(): SubscriptionRecord {
  return {
    id: 101,
    user_id: 42,
    order_id: 201,
    plan_id: 4,
    status: 'active',
    starts_at: '2026-01-01T00:00:00.000Z',
    expires_at: '2027-01-01T00:00:00.000Z',
    auto_renew_reminded: 0,
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z',
  };
}

function makeExpiredSubscription(): SubscriptionRecord {
  return {
    ...makeActiveSubscription(),
    id: 102,
    status: 'expired',
    starts_at: '2025-01-01T00:00:00.000Z',
    expires_at: '2026-01-01T00:00:00.000Z',
  };
}

function makeLicenseWithDevice(bound: boolean): Array<LicenseRecord & { devices: DeviceRecord[] }> {
  return [
    {
      id: 301,
      license_key: 'EDGE-TEST-KEY-0001',
      subscription_id: 101,
      user_id: 42,
      rsa_key_id: 'rsa-test-v1',
      payload_json: '{}',
      signature_base64: 'c2ln',
      status: 'active',
      max_devices: 2,
      issued_at: '2026-01-01T00:00:00.000Z',
      expires_at: '2027-01-01T00:00:00.000Z',
      revoked_at: null,
      revoke_reason: null,
      last_validated_at: null,
      updated_at: '2026-01-01T00:00:00.000Z',
      devices: bound
        ? [
            {
              id: 401,
              license_id: 301,
              user_id: 42,
              device_fingerprint: 'abcdef0123456789abcdef0123456789',
              device_model: 'Pixel 9 Pro',
              android_version: '15',
              app_version: '2.4.0',
              status: 'active',
              first_bound_at: '2026-01-02T00:00:00.000Z',
              last_seen_at: '2026-12-19T12:00:00.000Z',
            },
          ]
        : [],
    },
  ];
}

function makeUnreadNotification(): NotificationRecord {
  return {
    id: 501,
    user_id: 42,
    channel: 'mini_app',
    type: 'subscription_notice',
    title: 'System Notice',
    body: 'Real server notification body.',
    status: 'sent',
    attempts: 1,
    last_error: null,
    sent_at: '2026-12-19T10:00:00.000Z',
    created_at: '2026-12-19T10:00:00.000Z',
  };
}

function makePortalProps(
  overrides?: Partial<SinglePagePortalViewProps>
): SinglePagePortalViewProps {
  const plans = getAuthoritativeFallbackPlans();
  const runtime = detectTelegramRuntime({
    webApp: {
      initData: 'user=%7B%22id%22%3A700100200%7D&auth_date=1700000000&hash=ok',
      initDataUnsafe: {
        user: {
          id: 700100200,
          first_name: 'Amir',
          username: 'amir_trader',
          photo_url: 'https://t.me/i/userpic/320/example.jpg',
        },
      },
      ready: () => {},
      expand: () => {},
    },
    isDevBuild: true,
    hostname: 'localhost',
  });

  return {
    locale: 'en',
    onLocaleChange: () => {},
    session: makeAuthSession(),
    runtime,
    isOffline: false,
    loadingSession: false,
    loadingWorkspace: false,
    sessionError: false,
    workspaceDataError: false,
    pairingLoaded: true,
    config: null,
    catalogSource: 'fallback',
    plans,
    orders: [],
    tickets: [],
    notifications: [],
    acknowledgedNotificationIds: [],
    notificationsError: false,
    notificationsLoaded: true,
    summary: deriveAccountSummary({
      subscriptions: [],
      licenses: [],
      orders: [],
      plans,
    }),
    initialModal: null,
    onRetrySession: async () => {},
    onRefreshData: async () => {},
    onAcknowledgeNotification: () => {},
    onAcknowledgeAllNotifications: () => {},
    unreadNotificationsCount: 0,
    ...overrides,
  };
}

describe('Phase 57 — Premium Single-Page Mini App Redesign', () => {
  it('1. derives truthful Android connection state (Telegram session alone never means CONNECTED)', () => {
    expect(
      deriveAppConnectionState({
        authenticated: false,
        loading: false,
        error: false,
        pairingLoaded: true,
        activeDevicesCount: 1,
      })
    ).toBe('UNKNOWN');

    expect(
      deriveAppConnectionState({
        authenticated: true,
        loading: true,
        error: false,
        pairingLoaded: true,
        activeDevicesCount: 1,
      })
    ).toBe('UNKNOWN');

    expect(
      deriveAppConnectionState({
        authenticated: true,
        loading: false,
        error: true,
        pairingLoaded: true,
        activeDevicesCount: 1,
      })
    ).toBe('UNKNOWN');

    expect(
      deriveAppConnectionState({
        authenticated: true,
        loading: false,
        error: false,
        pairingLoaded: false,
        activeDevicesCount: 1,
      })
    ).toBe('UNKNOWN');

    expect(
      deriveAppConnectionState({
        authenticated: true,
        loading: false,
        error: false,
        pairingLoaded: true,
        activeDevicesCount: 0,
      })
    ).toBe('NOT CONNECTED');

    expect(
      deriveAppConnectionState({
        authenticated: true,
        loading: false,
        error: false,
        pairingLoaded: true,
        activeDevicesCount: 1,
      })
    ).toBe('CONNECTED');
  });

  it('2. derives all 7 truthful Subscription Hero Card states without fabricating data', () => {
    const plans = getAuthoritativeFallbackPlans();
    const emptySummary = deriveAccountSummary({
      subscriptions: [],
      licenses: [],
      orders: [],
      plans,
    });
    const activeSummary = deriveAccountSummary({
      subscriptions: [makeActiveSubscription()],
      licenses: makeLicenseWithDevice(true),
      orders: [],
      plans,
    });
    const expiredSummary = deriveAccountSummary({
      subscriptions: [makeExpiredSubscription()],
      licenses: [],
      orders: [],
      plans,
    });

    expect(
      deriveSubscriptionHeroState({
        authenticated: true,
        loading: true,
        error: false,
        summary: emptySummary,
      })
    ).toBe('LOADING');

    expect(
      deriveSubscriptionHeroState({
        authenticated: true,
        loading: false,
        error: true,
        summary: activeSummary,
      })
    ).toBe('ERROR');

    expect(
      deriveSubscriptionHeroState({
        authenticated: false,
        loading: false,
        error: false,
        summary: activeSummary,
      })
    ).toBe('GUEST');

    expect(
      deriveSubscriptionHeroState({
        authenticated: true,
        loading: false,
        error: false,
        summary: activeSummary,
      })
    ).toBe('ACTIVE PRO');

    expect(
      deriveSubscriptionHeroState({
        authenticated: true,
        loading: false,
        error: false,
        summary: emptySummary,
        trialActive: true,
      })
    ).toBe('ACTIVE TRIAL');

    expect(
      deriveSubscriptionHeroState({
        authenticated: true,
        loading: false,
        error: false,
        summary: expiredSummary,
      })
    ).toBe('EXPIRED');

    expect(
      deriveSubscriptionHeroState({
        authenticated: true,
        loading: false,
        error: false,
        summary: emptySummary,
      })
    ).toBe('NO ACTIVE SUBSCRIPTION');
  });

  it('3. marks BEST VALUE strictly from authoritative plan metadata or FIXED_PLANS', () => {
    const plans = getAuthoritativeFallbackPlans();
    const best = plans.filter((p) => isPlanBestValue(p));
    expect(best.map((p) => p.code)).toEqual(['EDGE_12M']);

    // Backend override disables BEST VALUE when explicitly false
    const overridden = {
      ...plans.find((p) => p.code === 'EDGE_12M')!,
      is_best_value: false,
    } as PlanRecord;
    expect(isPlanBestValue(overridden)).toBe(false);

    // Backend override enables BEST VALUE on a specified plan
    const promoted = {
      ...plans.find((p) => p.code === 'EDGE_6M')!,
      is_best_value: true,
    } as PlanRecord;
    expect(isPlanBestValue(promoted)).toBe(true);
  });

  it('4. renders single scrollable page with NO bottom nav, NO tabs, NO profile page in EN (LTR) and FA (RTL)', () => {
    const enHtml = renderToStaticMarkup(
      React.createElement(SinglePagePortalView, makePortalProps({ locale: 'en' }))
    );
    expect(enHtml).toContain('data-testid="single-page-portal"');
    expect(enHtml).toContain('dir="ltr"');
    expect(enHtml).toContain('data-testid="header-display-name"');
    expect(enHtml).toContain('data-testid="header-connection-status"');
    expect(enHtml).toContain('data-testid="header-notifications-btn"');
    expect(enHtml).toContain('data-testid="subscription-hero-card"');
    expect(enHtml).toContain('data-testid="quick-action-support"');
    expect(enHtml).toContain('data-testid="quick-action-faq"');
    expect(enHtml).toContain('data-testid="plans-section"');
    expect(enHtml).toContain('data-testid="edge-introduction"');
    expect(enHtml).toContain('data-testid="portal-footer"');
    expect(enHtml).toContain('data-testid="footer-link-about"');
    expect(enHtml).toContain('data-testid="footer-link-terms"');
    expect(enHtml).toContain('data-testid="footer-link-privacy"');
    expect(enHtml).toContain('data-testid="footer-link-contact"');
    expect(enHtml).toContain('data-testid="footer-lang-fa"');
    expect(enHtml).toContain('data-testid="footer-lang-en"');

    // Strictly forbidden navigation chrome
    expect(enHtml).not.toContain('data-testid="floating-glass-bottom-nav"');
    expect(enHtml).not.toContain('data-tab="');
    expect(enHtml).not.toContain('data-tab="account"');
    expect(enHtml).not.toContain('data-testid="account-settings-view"');

    const faHtml = renderToStaticMarkup(
      React.createElement(SinglePagePortalView, makePortalProps({ locale: 'fa' }))
    );
    expect(faHtml).toContain('dir="rtl"');
    expect(faHtml).toContain('پشتیبانی');
    expect(faHtml).toContain('سوالات متداول');
    expect(faHtml).toContain('درباره ما');
    expect(faHtml).toContain('قوانین و شرایط');
    expect(faHtml).toContain('حریم خصوصی');
    expect(faHtml).toContain('تماس با ما');
  });

  it('5. renders truthful header photo, connection labels, and notification unread badge across Guest / Error / Connected', () => {
    const plans = getAuthoritativeFallbackPlans();

    // Guest: UNKNOWN connection, no unread badge even if a non-zero prop were accidentally passed
    const guestHtml = renderToStaticMarkup(
      React.createElement(
        SinglePagePortalView,
        makePortalProps({
          session: null,
          pairingLoaded: false,
          notificationsLoaded: false,
          unreadNotificationsCount: 3,
        })
      )
    );
    expect(guestHtml).toContain('UNKNOWN');
    expect(guestHtml).toContain('GUEST');
    expect(guestHtml).not.toContain('data-testid="header-notifications-badge"');

    // Connected PRO user with 1 real unread notification
    const proSummary = deriveAccountSummary({
      subscriptions: [makeActiveSubscription()],
      licenses: makeLicenseWithDevice(true),
      orders: [],
      plans,
    });
    const connectedHtml = renderToStaticMarkup(
      React.createElement(
        SinglePagePortalView,
        makePortalProps({
          summary: proSummary,
          pairingLoaded: true,
          notifications: [makeUnreadNotification()],
          notificationsLoaded: true,
          unreadNotificationsCount: 1,
        })
      )
    );
    expect(connectedHtml).toContain('CONNECTED');
    expect(connectedHtml).toContain('ACTIVE PRO');
    expect(connectedHtml).toContain('data-testid="header-notifications-badge"');
    expect(connectedHtml).toContain('https://t.me/i/userpic/320/example.jpg');

    // Authenticated without bound device -> NOT CONNECTED
    const notConnectedHtml = renderToStaticMarkup(
      React.createElement(
        SinglePagePortalView,
        makePortalProps({
          pairingLoaded: true,
          notificationsError: true,
          notificationsLoaded: false,
          unreadNotificationsCount: 2,
        })
      )
    );
    expect(notConnectedHtml).toContain('NOT CONNECTED');
    expect(notConnectedHtml).toContain('NO ACTIVE SUBSCRIPTION');
    expect(notConnectedHtml).not.toContain('data-testid="header-notifications-badge"');

    // Error & Loading Hero states
    const errHtml = renderToStaticMarkup(
      React.createElement(
        SinglePagePortalView,
        makePortalProps({ workspaceDataError: true, pairingLoaded: false })
      )
    );
    expect(errHtml).toContain('ERROR');
    expect(errHtml).toContain('UNKNOWN');

    const loadHtml = renderToStaticMarkup(
      React.createElement(
        SinglePagePortalView,
        makePortalProps({ loadingWorkspace: true })
      )
    );
    expect(loadHtml).toContain('LOADING');

    // Active Trial (only when explicitly true from verified source)
    const trialHtml = renderToStaticMarkup(
      React.createElement(
        SinglePagePortalView,
        makePortalProps({
          trialActive: true,
          trialExpiresAt: '2026-12-23T00:00:00.000Z',
        })
      )
    );
    expect(trialHtml).toContain('ACTIVE TRIAL');

    // Expired state
    const expiredSummary = deriveAccountSummary({
      subscriptions: [makeExpiredSubscription()],
      licenses: [],
      orders: [],
      plans,
    });
    const expiredHtml = renderToStaticMarkup(
      React.createElement(
        SinglePagePortalView,
        makePortalProps({ summary: expiredSummary })
      )
    );
    expect(expiredHtml).toContain('EXPIRED');
  });

  it('6. renders BEST VALUE strictly on EDGE_12M fallback plan and supports backend plans', () => {
    const html = renderToStaticMarkup(
      React.createElement(SinglePagePortalView, makePortalProps({ catalogSource: 'backend' }))
    );
    expect(html).toContain('data-testid="plan-card-EDGE_1M"');
    expect(html).toContain('data-testid="plan-card-EDGE_3M"');
    expect(html).toContain('data-testid="plan-card-EDGE_6M"');
    expect(html).toContain('data-testid="plan-card-EDGE_12M"');
    const matches = html.match(/data-testid="best-value-label"/g) ?? [];
    expect(matches).toHaveLength(1);
  });

  it('7. renders all 4 Footer Popups with real handles, close buttons, missing content disclosures, and zero fabricated contacts', () => {
    const footerModals: Array<{ modal: ActivePortalModal; testId: string; mustContain: string }> = [
      { modal: { kind: 'about' }, testId: 'modal-about', mustContain: '@EDGE_LicenceBot' },
      { modal: { kind: 'terms' }, testId: 'modal-terms', mustContain: 'Polygon PoS' },
      { modal: { kind: 'privacy' }, testId: 'modal-privacy', mustContain: 'Secret Protection' },
      { modal: { kind: 'contact' }, testId: 'modal-contact', mustContain: '@AMIR_BTC_2024' },
    ];

    for (const entry of footerModals) {
      const html = renderToStaticMarkup(
        React.createElement(
          SinglePagePortalView,
          makePortalProps({ locale: 'en', initialModal: entry.modal })
        )
      );
      expect(html).toContain(`data-testid="${entry.testId}"`);
      expect(html).toContain(`data-testid="${entry.testId}-close"`);
      expect(html).toContain(entry.mustContain);
      // Verify zero fabricated email addresses or placeholder phone numbers
      expect(html).not.toMatch(/[a-zA-Z0-9._%+-]+@edge[a-zA-Z0-9.-]*\.(com|io|org|net)/i);
      expect(html).not.toContain('example.com');
    }

    expect(MISSING_LEGAL_AND_CONTACT_ITEMS.length).toBeGreaterThanOrEqual(4);
  });

  it('8. renders FAQ, Support, Notifications, Checkout, and Trial Handoff modals cleanly and blocks Owner Console for non-admins', () => {
    const plans = getAuthoritativeFallbackPlans();

    const modals: Array<{ modal: ActivePortalModal; testId: string }> = [
      { modal: { kind: 'faq' }, testId: 'modal-faq' },
      { modal: { kind: 'support' }, testId: 'modal-support' },
      { modal: { kind: 'notifications' }, testId: 'modal-notifications' },
      { modal: { kind: 'checkout', plan: plans[3] }, testId: 'modal-checkout' },
      { modal: { kind: 'trial_handoff', token: 'T'.repeat(64) }, testId: 'modal-trial-handoff' },
    ];

    for (const entry of modals) {
      const html = renderToStaticMarkup(
        React.createElement(
          SinglePagePortalView,
          makePortalProps({ initialModal: entry.modal })
        )
      );
      expect(html).toContain(`data-testid="${entry.testId}"`);
      expect(html).toContain(`data-testid="${entry.testId}-close"`);
    }

    // Non-admin cannot see Owner Console modal content even if requested
    const blockedOwnerHtml = renderToStaticMarkup(
      React.createElement(
        SinglePagePortalView,
        makePortalProps({
          session: makeAuthSession({ adminRole: null }),
          initialModal: { kind: 'owner' },
        })
      )
    );
    expect(blockedOwnerHtml).not.toContain('data-testid="modal-owner-console"');
  });

  it('9. synchronizes Telegram BackButton strictly with modal open/close state', () => {
    const show = vi.fn();
    const hide = vi.fn();
    const onClick = vi.fn();
    const offClick = vi.fn();
    const mockWebApp: TelegramWebAppLike = {
      BackButton: { show, hide, onClick, offClick },
    };

    const closeHandler = vi.fn();
    const cleanupOpen = syncTelegramBackButton(true, closeHandler, mockWebApp);
    expect(show).toHaveBeenCalledTimes(1);
    expect(onClick).toHaveBeenCalledWith(closeHandler);
    cleanupOpen();
    expect(offClick).toHaveBeenCalledWith(closeHandler);

    const cleanupClosed = syncTelegramBackButton(false, closeHandler, mockWebApp);
    expect(hide).toHaveBeenCalledTimes(1);
    cleanupClosed();
  });

  it('10. App renders SinglePagePortalView on saved locale with zero BottomNav', () => {
    const saved = new Map<string, string>([[LOCALE_STORAGE_KEY, 'fa']]);
    const origWindow = (globalThis as { window?: unknown }).window;
    try {
      (globalThis as { window?: unknown }).window = {
        localStorage: {
          getItem: (k: string) => saved.get(k) ?? null,
          setItem: (k: string, v: string) => saved.set(k, v),
        },
        location: { hostname: 'localhost', search: '' },
      };

      const html = renderToStaticMarkup(React.createElement(App));
      expect(html).toContain('data-testid="single-page-portal"');
      expect(html).toContain('dir="rtl"');
      expect(html).not.toContain('data-testid="floating-glass-bottom-nav"');
      expect(html).not.toContain('data-tab="home"');
    } finally {
      if (origWindow === undefined) {
        delete (globalThis as { window?: unknown }).window;
      } else {
        (globalThis as { window?: unknown }).window = origWindow;
      }
    }
  });

  it('11. Onboarding footnote points to the Footer language switcher in FA and EN (no Account settings)', () => {
    const onboardingHtml = renderToStaticMarkup(
      React.createElement(LanguageOnboardingView, {
        onSelectLocale: () => {},
      })
    );
    expect(onboardingHtml).not.toContain('Account settings');
    expect(onboardingHtml).not.toContain('بخش حساب');
    expect(onboardingHtml).toContain('in the footer');
    expect(onboardingHtml).toContain('فوتر پایین صفحه');
  });

  it('12. isolates @handles and Latin technical tokens with <bdi dir="ltr"> in Persian RTL without affecting EN LTR or clickable links', () => {
    const aboutFa = renderToStaticMarkup(
      React.createElement(
        SinglePagePortalView,
        makePortalProps({ locale: 'fa', initialModal: { kind: 'about' } })
      )
    );
    expect(aboutFa).toContain('<bdi dir="ltr">@EDGE_LicenceBot</bdi>');
    expect(aboutFa).toContain('<bdi dir="ltr">@AMIR_BTC_2024</bdi>');

    const termsFa = renderToStaticMarkup(
      React.createElement(
        SinglePagePortalView,
        makePortalProps({ locale: 'fa', initialModal: { kind: 'terms' } })
      )
    );
    expect(termsFa).toContain('<bdi dir="ltr">@EDGE_LicenceBot</bdi>');
    expect(termsFa).toContain('<bdi dir="ltr">ERC-20 (Native USDC)</bdi>');

    const contactFa = renderToStaticMarkup(
      React.createElement(
        SinglePagePortalView,
        makePortalProps({ locale: 'fa', initialModal: { kind: 'contact' } })
      )
    );
    expect(contactFa).toContain('<bdi dir="ltr">@EDGE_LicenceBot</bdi>');
    expect(contactFa).toContain('href="https://t.me/EDGE_LicenceBot"');
    expect(contactFa).toContain('href="https://t.me/AMIR_BTC_2024"');

    // English LTR remains untouched (no unnecessary <bdi> wrappers)
    const termsEn = renderToStaticMarkup(
      React.createElement(
        SinglePagePortalView,
        makePortalProps({ locale: 'en', initialModal: { kind: 'terms' } })
      )
    );
    expect(termsEn).not.toContain('<bdi');
    expect(termsEn).toContain('@EDGE_LicenceBot');
    expect(termsEn).toContain('ERC-20 (Native USDC)');
  });

  it('13. uses responsive balanced Footer layout and matched Quick Actions card heights', () => {
    const enHtml = renderToStaticMarkup(
      React.createElement(SinglePagePortalView, makePortalProps({ locale: 'en' }))
    );
    expect(enHtml).toContain('grid-cols-2');
    expect(enHtml).toContain('min-[380px]:flex-nowrap');
    expect(enHtml).toContain('items-stretch');

    const faHtml = renderToStaticMarkup(
      React.createElement(SinglePagePortalView, makePortalProps({ locale: 'fa' }))
    );
    expect(faHtml).toContain('راهنمای پرداخت و لایسنس');
  });
});
