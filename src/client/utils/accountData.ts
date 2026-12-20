/**
 * EDGE LICENSE CENTER by AMIRBTC (@EDGE_LicenceBot)
 * Pure Truthful Data Derivation & Formatting Helpers — Phase 1.8.3.6
 *
 * Strictly derives PRO/FREE tier, device usage, notification categories,
 * unread counters, and recent activity from real backend records (zero fabrication).
 */

import { FIXED_PLANS } from '../../shared/constants';
import type { MinimalStorage } from '../i18n/locale';
import type {
  DeviceRecord,
  LicenseRecord,
  NotificationRecord,
  OrderRecord,
  PaymentRecord,
  PlanRecord,
  SubscriptionRecord,
  SupportTicketRecord,
} from '../../shared/types';

export type AccountTier = 'PRO' | 'FREE';

export type SubscriptionUiState =
  | 'active'
  | 'pending_payment'
  | 'expired'
  | 'free';

export type NotificationCategory =
  | 'all'
  | 'subscription'
  | 'payment'
  | 'device'
  | 'support'
  | 'system';

export type ActivityItemKind =
  | 'order'
  | 'payment'
  | 'subscription'
  | 'device'
  | 'ticket'
  | 'notification';

export interface DerivedAccountSummary {
  tier: AccountTier;
  state: SubscriptionUiState;
  activeSubscription: SubscriptionRecord | null;
  activeLicense: (LicenseRecord & { devices: DeviceRecord[] }) | null;
  activePlan: PlanRecord | null;
  pendingOrder: OrderRecord | null;
  expiresAt: string | null;
  remainingDays: number | null;
  boundDevices: Array<DeviceRecord & { licenseKey: string; licenseStatus: LicenseRecord['status'] }>;
  activeDevicesCount: number;
  deviceLimit: number;
  lastDeviceActivityAt: string | null;
  isAppConnected: boolean;
}

export interface ActivityFeedEntry {
  id: string;
  kind: ActivityItemKind;
  titleEn: string;
  titleFa: string;
  detail: string;
  timestamp: string;
  status: string;
}

export const ACKNOWLEDGED_NOTIFICATIONS_KEY = 'edge_acknowledged_notification_ids';

export function maskFingerprint(fingerprint: string): string {
  const clean = fingerprint.trim();
  if (clean.length <= 14) return clean;
  return `${clean.slice(0, 6)}...${clean.slice(-4)}`;
}

export function deriveAccountSummary(opts: {
  subscriptions: SubscriptionRecord[];
  licenses: Array<LicenseRecord & { devices: DeviceRecord[] }>;
  orders: OrderRecord[];
  plans?: PlanRecord[];
  nowMs?: number;
}): DerivedAccountSummary {
  const nowMs = opts.nowMs ?? Date.now();
  const plans = opts.plans ?? [];

  const activeSubscription =
    opts.subscriptions.find(
      (sub) => sub.status === 'active' && new Date(sub.expires_at).getTime() > nowMs
    ) ?? null;

  const activeLicense =
    opts.licenses.find(
      (lic) => lic.status === 'active' && new Date(lic.expires_at).getTime() > nowMs
    ) ?? null;

  const isPro = Boolean(activeSubscription || activeLicense);
  const tier: AccountTier = isPro ? 'PRO' : 'FREE';

  const pendingOrder =
    opts.orders.find((o) =>
      o.status === 'pending_payment' ||
      o.status === 'tx_submitted' ||
      o.status === 'verifying'
    ) ?? null;

  const hasExpiredHistory =
    opts.subscriptions.some(
      (sub) => sub.status !== 'active' || new Date(sub.expires_at).getTime() <= nowMs
    ) ||
    opts.licenses.some(
      (lic) => lic.status !== 'active' || new Date(lic.expires_at).getTime() <= nowMs
    );

  const state: SubscriptionUiState = isPro
    ? 'active'
    : pendingOrder
      ? 'pending_payment'
      : hasExpiredHistory
        ? 'expired'
        : 'free';

  const activePlan = activeSubscription
    ? plans.find((p) => p.id === activeSubscription.plan_id) ?? null
    : null;

  const expiresAt = activeSubscription?.expires_at ?? activeLicense?.expires_at ?? null;
  const remainingDays = expiresAt
    ? Math.max(0, Math.ceil((new Date(expiresAt).getTime() - nowMs) / (1000 * 60 * 60 * 24)))
    : null;

  const boundDevices: Array<
    DeviceRecord & { licenseKey: string; licenseStatus: LicenseRecord['status'] }
  > = [];

  for (const lic of opts.licenses) {
    for (const dev of lic.devices ?? []) {
      boundDevices.push({
        ...dev,
        licenseKey: lic.license_key,
        licenseStatus: lic.status,
      });
    }
  }

  boundDevices.sort(
    (a, b) => new Date(b.last_seen_at).getTime() - new Date(a.last_seen_at).getTime()
  );

  const activeDevices = boundDevices.filter((d) => d.status === 'active');
  const activeDevicesCount = activeDevices.length;
  const deviceLimit = activeLicense?.max_devices ?? activePlan?.max_devices ?? 0;
  const lastDeviceActivityAt = boundDevices[0]?.last_seen_at ?? null;
  const isAppConnected = activeDevicesCount > 0;

  return {
    tier,
    state,
    activeSubscription,
    activeLicense,
    activePlan,
    pendingOrder,
    expiresAt,
    remainingDays,
    boundDevices,
    activeDevicesCount,
    deviceLimit,
    lastDeviceActivityAt,
    isAppConnected,
  };
}

export function categorizeNotification(
  notification: Pick<NotificationRecord, 'type' | 'title' | 'body'>
): Exclude<NotificationCategory, 'all'> {
  const type = notification.type.toLowerCase();
  if (type.includes('pay') || type.includes('tx') || type.includes('order')) {
    return type.includes('order') && type.includes('expire') ? 'subscription' : 'payment';
  }
  if (type.includes('sub') || type.includes('renew') || type.includes('license')) {
    return 'subscription';
  }
  if (type.includes('device') || type.includes('pair') || type.includes('unbind')) {
    return 'device';
  }
  if (type.includes('ticket') || type.includes('support') || type.includes('reply')) {
    return 'support';
  }
  return 'system';
}

export function readAcknowledgedNotificationIds(
  customStorage?: MinimalStorage | null
): number[] {
  const storage =
    customStorage !== undefined
      ? customStorage
      : typeof window !== 'undefined'
        ? (() => {
            try {
              return window.localStorage ?? null;
            } catch {
              return null;
            }
          })()
        : null;
  if (!storage) return [];
  try {
    const raw = storage.getItem(ACKNOWLEDGED_NOTIFICATIONS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((id): id is number => typeof id === 'number' && Number.isFinite(id));
  } catch {
    return [];
  }
}

export function persistAcknowledgedNotificationIds(
  ids: number[],
  customStorage?: MinimalStorage | null
): boolean {
  const storage =
    customStorage !== undefined
      ? customStorage
      : typeof window !== 'undefined'
        ? (() => {
            try {
              return window.localStorage ?? null;
            } catch {
              return null;
            }
          })()
        : null;
  if (!storage) return false;
  try {
    const unique = Array.from(new Set(ids)).slice(0, 200);
    storage.setItem(ACKNOWLEDGED_NOTIFICATIONS_KEY, JSON.stringify(unique));
    return true;
  } catch {
    return false;
  }
}

export function isNotificationUnread(
  notification: NotificationRecord,
  acknowledgedIds: readonly number[]
): boolean {
  if (notification.status === 'read') return false;
  return !acknowledgedIds.includes(notification.id);
}

export function countUnreadNotifications(
  notifications: readonly NotificationRecord[],
  acknowledgedIds: readonly number[]
): number {
  let count = 0;
  for (const item of notifications) {
    if (isNotificationUnread(item, acknowledgedIds)) {
      count += 1;
    }
  }
  return count;
}

export function buildRecentActivity(opts: {
  orders: OrderRecord[];
  payments: PaymentRecord[];
  subscriptions: SubscriptionRecord[];
  licenses: Array<LicenseRecord & { devices: DeviceRecord[] }>;
  tickets: SupportTicketRecord[];
  notifications: NotificationRecord[];
  limit?: number;
}): ActivityFeedEntry[] {
  const entries: ActivityFeedEntry[] = [];

  for (const order of opts.orders) {
    entries.push({
      id: `order:${order.id}`,
      kind: 'order',
      titleEn: `Order ${order.order_code}`,
      titleFa: `سفارش ${order.order_code}`,
      detail: `${order.plan_code ?? 'EDGE'} · $${order.expected_amount_usd} USDC`,
      timestamp: order.updated_at || order.created_at,
      status: order.status,
    });
  }

  for (const pay of opts.payments) {
    entries.push({
      id: `payment:${pay.id}`,
      kind: 'payment',
      titleEn: `Payment ${pay.order_code ?? `#${pay.order_id}`}`,
      titleFa: `پرداخت ${pay.order_code ?? `#${pay.order_id}`}`,
      detail: `$${(pay.amount_usdc_micro / 1_000_000).toFixed(2)} USDC`,
      timestamp: pay.updated_at || pay.created_at,
      status: pay.status,
    });
  }

  for (const lic of opts.licenses) {
    for (const dev of lic.devices ?? []) {
      entries.push({
        id: `device:${dev.id}`,
        kind: 'device',
        titleEn: dev.device_model ?? 'EDGE Android Device',
        titleFa: dev.device_model ?? 'دستگاه اندروید EDGE',
        detail: maskFingerprint(dev.device_fingerprint),
        timestamp: dev.last_seen_at || dev.first_bound_at,
        status: dev.status,
      });
    }
  }

  for (const ticket of opts.tickets) {
    entries.push({
      id: `ticket:${ticket.id}`,
      kind: 'ticket',
      titleEn: `Ticket ${ticket.ticket_code}`,
      titleFa: `تیکت ${ticket.ticket_code}`,
      detail: ticket.subject,
      timestamp: ticket.updated_at || ticket.created_at,
      status: ticket.status,
    });
  }

  for (const note of opts.notifications) {
    entries.push({
      id: `notification:${note.id}`,
      kind: 'notification',
      titleEn: note.title,
      titleFa: note.title,
      detail: note.body,
      timestamp: note.sent_at || note.created_at,
      status: note.status,
    });
  }

  entries.sort(
    (a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime()
  );

  return entries.slice(0, opts.limit ?? 8);
}

/**
 * Converts authoritative `FIXED_PLANS` into consistent PlanRecord-compatible fallback
 * when offline or unauthenticated. Never creates second pricing numbers.
 */
export function getAuthoritativeFallbackPlans(): PlanRecord[] {
  return FIXED_PLANS.map((spec, idx) => ({
    id: idx + 1,
    code: spec.code,
    name_en: spec.nameEn,
    name_fa: spec.nameFa,
    duration_months: spec.durationMonths,
    duration_days: spec.durationDays,
    price_usdc_micro: spec.priceUsdcMicro,
    price_usd_display: spec.priceUsd.toFixed(2),
    max_devices: spec.maxDevices,
    is_active: 1,
    sort_order: idx + 1,
    created_at: '',
    updated_at: '',
  }));
}

export type AppConnectionState = 'CONNECTED' | 'NOT CONNECTED' | 'UNKNOWN';

export type SubscriptionHeroState =
  | 'ACTIVE PRO'
  | 'ACTIVE TRIAL'
  | 'NO ACTIVE SUBSCRIPTION'
  | 'EXPIRED'
  | 'GUEST'
  | 'LOADING'
  | 'ERROR';

/**
 * Strictly separates Telegram WebApp session from EDGE Android app connection.
 * A Telegram session alone NEVER reports CONNECTED; only verified active device pairing does.
 */
export function deriveAppConnectionState(opts: {
  authenticated: boolean;
  loading: boolean;
  error: boolean;
  pairingLoaded: boolean;
  activeDevicesCount: number;
}): AppConnectionState {
  if (!opts.authenticated || opts.loading || opts.error || !opts.pairingLoaded) {
    return 'UNKNOWN';
  }
  return opts.activeDevicesCount > 0 ? 'CONNECTED' : 'NOT CONNECTED';
}

/**
 * Strictly derives the Subscription Hero Card status from real backend state.
 * Never fabricates ACTIVE PRO or ACTIVE TRIAL when data is absent, loading, or failed.
 */
export function deriveSubscriptionHeroState(opts: {
  authenticated: boolean;
  loading: boolean;
  error: boolean;
  summary: DerivedAccountSummary;
  trialActive?: boolean;
}): SubscriptionHeroState {
  if (opts.loading) return 'LOADING';
  if (opts.error) return 'ERROR';
  if (!opts.authenticated) return 'GUEST';
  if (opts.summary.tier === 'PRO' && opts.summary.state === 'active') {
    return 'ACTIVE PRO';
  }
  if (opts.trialActive === true) {
    return 'ACTIVE TRIAL';
  }
  if (opts.summary.state === 'expired') {
    return 'EXPIRED';
  }
  return 'NO ACTIVE SUBSCRIPTION';
}

/**
 * Determines whether a plan carries the authoritative BEST VALUE designation.
 * Uses backend metadata when provided, falling back solely to frozen `FIXED_PLANS`.
 */
export function isPlanBestValue(plan: PlanRecord): boolean {
  const withFlag = plan as PlanRecord & {
    is_best_value?: boolean | number;
    badge?: string;
    badge_en?: string;
  };
  if (typeof withFlag.is_best_value === 'boolean') {
    return withFlag.is_best_value;
  }
  if (typeof withFlag.is_best_value === 'number') {
    return withFlag.is_best_value === 1;
  }
  if (typeof withFlag.badge_en === 'string') {
    return withFlag.badge_en.trim().toLowerCase() === 'best value';
  }
  if (typeof withFlag.badge === 'string') {
    return withFlag.badge.trim().toLowerCase() === 'best value';
  }
  const spec = FIXED_PLANS.find((item) => item.code === plan.code);
  return spec?.badgeEn === 'Best Value';
}

