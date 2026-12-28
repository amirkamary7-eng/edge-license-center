/**
 * EDGE LICENSE CENTER by AMIRBTC (@EDGE_LicenceBot)
 * Phase 57 — Premium Single-Page Vertical Scrollable Mini App
 *
 * Strict invariants:
 * - Single scrollable page: Header, Subscription Hero Card, Quick Actions (Support/FAQ),
 *   Plans, EDGE Introduction, and Footer (About, Terms & Conditions, Privacy Policy, Contact Us).
 * - ZERO Bottom Navigation, ZERO tabs, ZERO Profile page / Account Menu, ZERO standalone legal pages.
 * - Single active Modal/Popup slot (prevents duplicate stacked popups) synchronized with
 *   Telegram WebApp BackButton and Escape key.
 * - Strictly truthful state: Telegram session != Android app pairing; zero fabricated
 *   subscriptions, trials, expiries, unread counts, or legal/contact details.
 */

import {
  AlertTriangle,
  Bell,
  ChevronDown,
  Clock,
  ExternalLink,
  Headphones,
  HelpCircle,
  Info,
  Link2,
  Link2Off,
  Loader2,
  Shield,
  ShieldCheck,
  WifiOff,
} from 'lucide-react';
import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import {
  OFFICIAL_CHANNEL_HANDLE,
  OFFICIAL_CHANNEL_URL,
  TELEGRAM_BOT_HANDLE,
} from '../../shared/constants';
import type {
  AuthSessionResponse,
  NotificationRecord,
  OrderRecord,
  PlanRecord,
  SupportTicketRecord,
} from '../../shared/types';
import { apiClient, type PublicConfigResponse } from '../api';
import { getShellDictionary } from '../i18n/dictionaries';
import {
  formatLocalizedDate,
  formatLocalizedNumber,
  type AppLocale,
} from '../i18n/locale';
import {
  getSinglePageCopy,
  TELEGRAM_BOT_URL,
  type FooterModalKind,
} from '../i18n/singlePageCopy';
import {
  syncTelegramBackButton,
  triggerHaptic,
  type TelegramRuntimeSnapshot,
  type TelegramWebAppLike,
} from '../telegram/webAppBridge';
import {
  deriveAppConnectionState,
  deriveSubscriptionHeroState,
  type AppConnectionState,
  type DerivedAccountSummary,
  type SubscriptionHeroState,
} from '../utils/accountData';
import { AdminView } from './AdminView';
import { NotificationsView } from './NotificationsView';
import {
  evaluateOrderExpiry,
  resolveOrderPaymentDestination,
} from './subscription/paymentDestination';
import {
  PaymentPageView,
  type CheckoutFeedbackKind,
} from './subscription/PaymentPageView';
import { PlanDetailView } from './subscription/PlanDetailView';
import { TxHashLookupBar } from './subscription/TxHashLookupBar';
import { SubscriptionPlanCarousel } from './SubscriptionCarouselView';
import { SupportCenterView } from './SupportCenterView';
import { TrialHandoffView } from './TrialHandoffView';
import { ActionButton, BottomSheet } from './ui';

export type ActivePortalModal =
  | null
  | { kind: 'about' }
  | { kind: 'terms' }
  | { kind: 'privacy' }
  | { kind: 'contact' }
  | { kind: 'faq' }
  | { kind: 'support' }
  | { kind: 'notifications' }
  | { kind: 'plan_detail'; plan: PlanRecord }
  | { kind: 'checkout'; plan: PlanRecord; fromDetail?: boolean }
  | { kind: 'trial_handoff'; token?: string }
  | { kind: 'owner' };

export interface SinglePagePortalViewProps {
  locale: AppLocale;
  onLocaleChange: (next: AppLocale) => void;
  session: AuthSessionResponse | null;
  runtime: TelegramRuntimeSnapshot;
  isOffline: boolean;
  loadingSession: boolean;
  loadingWorkspace: boolean;
  sessionError: boolean;
  workspaceDataError: boolean;
  pairingLoaded: boolean;
  trialActive?: boolean;
  trialExpiresAt?: string | null;
  config: PublicConfigResponse | null;
  catalogSource: 'backend' | 'fallback' | 'error';
  plans: PlanRecord[];
  orders: OrderRecord[];
  tickets: SupportTicketRecord[];
  notifications: NotificationRecord[];
  acknowledgedNotificationIds: readonly number[];
  notificationsError: boolean;
  notificationsLoaded: boolean;
  summary: DerivedAccountSummary;
  initialModal?: ActivePortalModal;
  webApp?: TelegramWebAppLike | null;
  onRetrySession: () => Promise<void>;
  onRefreshData: () => Promise<void>;
  onRecheckChannelMembership?: () => Promise<void>;
  onAcknowledgeNotification: (id: number) => void;
  onAcknowledgeAllNotifications: (ids: number[]) => void;
  unreadNotificationsCount: number;
}

function getInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return 'E';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0] ?? ''}${parts[1][0] ?? ''}`.toUpperCase();
}

const BIDI_TOKEN_RE =
  /(@[A-Za-z0-9_]+|ERC-20\s*\(Native USDC\)|Polygon PoS\s*\(USDC\)|Native USDC|RSA-2048|Polygon PoS|Telegram Serverless|EDGE LICENSE CENTER|Mini App)/g;

/**
 * Isolates Latin technical tokens and @handles inside Persian RTL sentences
 * using standard `<bdi dir="ltr">` without touching English LTR rendering or global CSS.
 */
function renderBidiText(text: string, locale: AppLocale): ReactNode {
  if (locale !== 'fa') return text;
  const parts = text.split(BIDI_TOKEN_RE);
  if (parts.length === 1) return text;
  return parts.map((part, idx) =>
    idx % 2 === 1 ? (
      <bdi key={`${idx}-${part}`} dir="ltr">
        {part}
      </bdi>
    ) : (
      part
    )
  );
}

function resolveHeroStyle(state: SubscriptionHeroState): {
  accentClass: string;
  labelClass: string;
  Icon: typeof ShieldCheck;
} {
  switch (state) {
    case 'ACTIVE PRO':
      return {
        accentClass: 'border-[var(--edge-border-gold)]',
        labelClass: 'text-[#F0D27A] dark:text-[#F0D27A] text-[#7c5c09]',
        Icon: ShieldCheck,
      };
    case 'ACTIVE TRIAL':
      return {
        accentClass: 'border-[var(--edge-border-turquoise)]',
        labelClass: 'text-[#0b6f6a] dark:text-[#55D6C8]',
        Icon: Clock,
      };
    case 'EXPIRED':
    case 'ERROR':
      return {
        accentClass: 'border-[#F07178]/40',
        labelClass: 'text-[#b91c1c] dark:text-[#F07178]',
        Icon: AlertTriangle,
      };
    case 'LOADING':
      return {
        accentClass: 'border-[var(--edge-border-strong)]',
        labelClass: 'text-[var(--edge-text-secondary)]',
        Icon: Loader2,
      };
    case 'GUEST':
    case 'NO ACTIVE SUBSCRIPTION':
    default:
      return {
        accentClass: 'border-[var(--edge-border-strong)]',
        labelClass: 'text-[var(--edge-text-secondary)]',
        Icon: Shield,
      };
  }
}

function resolveConnectionTone(state: AppConnectionState): {
  textClass: string;
  Icon: typeof Link2;
} {
  switch (state) {
    case 'CONNECTED':
      return {
        textClass: 'text-[#0b6f6a] dark:text-[#55D6C8]',
        Icon: Link2,
      };
    case 'NOT CONNECTED':
      return {
        textClass: 'text-[var(--edge-text-secondary)]',
        Icon: Link2Off,
      };
    case 'UNKNOWN':
      return {
        textClass: 'text-[#92400e] dark:text-[#F0D27A]',
        Icon: HelpCircle,
      };
  }
}

function heroKeyFromState(
  state: SubscriptionHeroState
): keyof Pick<
  ReturnType<typeof getSinglePageCopy>['hero'],
  | 'ACTIVE_PRO'
  | 'ACTIVE_TRIAL'
  | 'NO_ACTIVE_SUBSCRIPTION'
  | 'EXPIRED'
  | 'GUEST'
  | 'LOADING'
  | 'ERROR'
> {
  switch (state) {
    case 'ACTIVE PRO':
      return 'ACTIVE_PRO';
    case 'ACTIVE TRIAL':
      return 'ACTIVE_TRIAL';
    case 'NO ACTIVE SUBSCRIPTION':
      return 'NO_ACTIVE_SUBSCRIPTION';
    case 'EXPIRED':
      return 'EXPIRED';
    case 'GUEST':
      return 'GUEST';
    case 'LOADING':
      return 'LOADING';
    case 'ERROR':
      return 'ERROR';
  }
}

export function SinglePagePortalView({
  locale,
  onLocaleChange,
  session,
  runtime,
  isOffline,
  loadingSession,
  loadingWorkspace,
  sessionError,
  workspaceDataError,
  pairingLoaded,
  trialActive = false,
  trialExpiresAt = null,
  config,
  catalogSource,
  plans,
  orders,
  tickets,
  notifications,
  acknowledgedNotificationIds,
  notificationsError,
  notificationsLoaded,
  summary,
  initialModal = null,
  webApp,
  onRetrySession,
  onRefreshData,
  onRecheckChannelMembership,
  onAcknowledgeNotification,
  onAcknowledgeAllNotifications,
  unreadNotificationsCount,
}: SinglePagePortalViewProps) {
  const copy = getSinglePageCopy(locale);
  const t = getShellDictionary(locale);

  // Single active modal state — strictly prevents multiple stacked/duplicate popups
  const [activeModal, setActiveModal] = useState<ActivePortalModal>(initialModal);
  const [expandedFaqId, setExpandedFaqId] = useState<string | null>(
    copy.faqItems[0]?.id ?? null
  );

  // Checkout state (preserves full existing order creation + TxID submission flow)
  const [senderWallet, setSenderWallet] = useState('');
  const [creatingOrder, setCreatingOrder] = useState(false);
  const [activeOrder, setActiveOrder] = useState<OrderRecord | null>(null);
  const [txHash, setTxHash] = useState('');
  const [submittingTx, setSubmittingTx] = useState(false);
  const creatingOrderRef = useRef(false);
  const submittingTxRef = useRef(false);
  const [checkoutFeedback, setCheckoutFeedback] = useState<{
    kind: CheckoutFeedbackKind;
    text: string;
  } | null>(null);
  const [copiedField, setCopiedField] = useState<string | null>(null);

  const openModal = useCallback(
    (next: NonNullable<ActivePortalModal>) => {
      triggerHaptic('light', webApp);
      setActiveModal((current) => {
        if (current?.kind === next.kind) {
          if (
            (next.kind === 'checkout' && current.kind === 'checkout') ||
            (next.kind === 'plan_detail' && current.kind === 'plan_detail')
          ) {
            return next;
          }
          return current;
        }
        return next;
      });
    },
    [webApp]
  );

  const closeModal = useCallback(() => {
    triggerHaptic('selection', webApp);
    setActiveModal(null);
    setCheckoutFeedback(null);
  }, [webApp]);

  // Telegram native BackButton closes active modal first instead of exiting Mini App
  useEffect(() => {
    return syncTelegramBackButton(activeModal !== null, closeModal, webApp);
  }, [activeModal, closeModal, webApp]);

  const isAuthenticated = Boolean(session?.authenticated);
  const firstName = session?.user.first_name ?? runtime.displayUserHint.firstName;
  const lastName = session?.user.last_name ?? runtime.displayUserHint.lastName;
  const displayName =
    [firstName, lastName].filter(Boolean).join(' ').trim() || copy.guestName;
  const photoUrl = runtime.displayUserHint.photoUrl;

  const isHeroLoading =
    loadingSession || (isAuthenticated && loadingWorkspace && !summary.activeSubscription && !summary.activeLicense && !workspaceDataError);
  const isHeroError = sessionError || (isAuthenticated && workspaceDataError);

  const connectionState = deriveAppConnectionState({
    authenticated: isAuthenticated,
    loading: loadingSession || (isAuthenticated && loadingWorkspace),
    error: isHeroError,
    pairingLoaded,
    activeDevicesCount: summary.activeDevicesCount,
  });

  const heroState = deriveSubscriptionHeroState({
    authenticated: isAuthenticated,
    loading: isHeroLoading,
    error: isHeroError,
    summary,
    trialActive,
  });

  const heroContent = copy.hero[heroKeyFromState(heroState)];
  const heroStyle = resolveHeroStyle(heroState);
  const HeroIcon = heroStyle.Icon;
  const connectionTone = resolveConnectionTone(connectionState);
  const ConnectionIcon = connectionTone.Icon;

  const showUnreadCount =
    isAuthenticated && notificationsLoaded && !notificationsError && unreadNotificationsCount > 0;

  const handleOpenPlanDetail = (plan: PlanRecord) => {
    openModal({ kind: 'plan_detail', plan });
  };

  const handleOpenCheckout = (plan: PlanRecord, fromDetail = false) => {
    setCheckoutFeedback(null);
    setTxHash('');
    const matchingOpenOrder =
      orders.find(
        (o) =>
          o.plan_code === plan.code &&
          (o.status === 'pending_payment' ||
            o.status === 'tx_submitted' ||
            o.status === 'verifying')
      ) ?? null;
    setActiveOrder(matchingOpenOrder);
    openModal({ kind: 'checkout', plan, fromDetail });
  };

  const handleContinuePendingOrder = () => {
    if (!summary.pendingOrder) return;
    const planMatch =
      plans.find(
        (p) =>
          p.id === summary.pendingOrder?.plan_id ||
          p.code === summary.pendingOrder?.plan_code
      ) ?? plans[0];
    if (!planMatch) return;
    setCheckoutFeedback(null);
    setTxHash('');
    setActiveOrder(summary.pendingOrder);
    openModal({ kind: 'checkout', plan: planMatch });
  };

  const handleCreateOrder = async (selectedPlan: PlanRecord) => {
    if (creatingOrderRef.current) return;
    setCheckoutFeedback(null);
    if (!isAuthenticated) {
      setCheckoutFeedback({ kind: 'err', text: t.subscription.authRequiredCheckout });
      return;
    }

    const trimmedWallet = senderWallet.trim();
    if (config?.paymentMode === 'LIVE' && !trimmedWallet) {
      setCheckoutFeedback({ kind: 'err', text: t.subscription.senderWalletError });
      return;
    }
    if (trimmedWallet && !/^0x[a-fA-F0-9]{40}$/.test(trimmedWallet)) {
      setCheckoutFeedback({ kind: 'err', text: t.subscription.senderWalletError });
      return;
    }

    creatingOrderRef.current = true;
    setCreatingOrder(true);
    try {
      const orderType = summary.state === 'active' ? 'renew' : 'new';
      const res = await apiClient.createOrder(selectedPlan.code, {
        orderType,
        targetSubscriptionId:
          orderType === 'renew' ? summary.activeSubscription?.id : undefined,
        expectedSenderWallet: trimmedWallet || undefined,
      });
      setActiveOrder(res.order);
      await onRefreshData();
      triggerHaptic('success', webApp);
    } catch (err) {
      setCheckoutFeedback({ kind: 'err', text: (err as Error).message });
      triggerHaptic('error', webApp);
    } finally {
      creatingOrderRef.current = false;
      setCreatingOrder(false);
    }
  };

  const handleSubmitTx = async (event: FormEvent) => {
    event.preventDefault();
    if (submittingTxRef.current || !activeOrder || !txHash.trim()) return;
    const destination = resolveOrderPaymentDestination(activeOrder);
    const expiry = evaluateOrderExpiry(activeOrder, Date.now());
    if (destination.status !== 'verified' || expiry.isExpired || expiry.isInvalidExpiry) {
      return;
    }

    setCheckoutFeedback(null);
    submittingTxRef.current = true;
    setSubmittingTx(true);
    try {
      const res = await apiClient.submitTx(activeOrder.order_code, txHash.trim());
      setActiveOrder(res.order);
      setTxHash('');
      await onRefreshData();
      setCheckoutFeedback({
        kind: res.dryRunBlocked ? 'info' : 'ok',
        text: res.dryRunBlocked
          ? t.subscription.txSuccessDryRun
          : t.subscription.txSuccessLive,
      });
      triggerHaptic(res.dryRunBlocked ? 'selection' : 'success', webApp);
    } catch (err) {
      setCheckoutFeedback({ kind: 'err', text: (err as Error).message });
      triggerHaptic('error', webApp);
    } finally {
      submittingTxRef.current = false;
      setSubmittingTx(false);
    }
  };

  const copyText = async (field: string, value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedField(field);
      setTimeout(() => setCopiedField(null), 1600);
    } catch {
      setCopiedField(null);
    }
  };

  const openExternalTelegram = (url: string) => {
    const tg = webApp as
      | (TelegramWebAppLike & { openTelegramLink?: (target: string) => void })
      | null
      | undefined;
    const winTg =
      typeof window !== 'undefined'
        ? (window.Telegram?.WebApp as { openTelegramLink?: (target: string) => void } | undefined)
        : undefined;
    const opener = tg?.openTelegramLink ?? winTg?.openTelegramLink;
    if (typeof opener === 'function') {
      opener(url);
      return;
    }
    if (typeof window !== 'undefined') {
      window.open(url, '_blank', 'noopener,noreferrer');
    }
  };

  const isRenewal = heroState === 'ACTIVE PRO' || heroState === 'EXPIRED';

  const scrollToPlans = () => {
    if (typeof document === 'undefined') return;
    document.getElementById('edge-plans-section')?.scrollIntoView({ behavior: 'smooth' });
  };

  const activeFooterModal: FooterModalKind | null =
    activeModal &&
    (activeModal.kind === 'about' ||
      activeModal.kind === 'terms' ||
      activeModal.kind === 'privacy' ||
      activeModal.kind === 'contact')
      ? activeModal.kind
      : null;

  return (
    <div
      data-testid="single-page-portal"
      dir={locale === 'fa' ? 'rtl' : 'ltr'}
      className="edge-viewport edge-portal-canvas text-[var(--edge-text-primary)] min-h-[var(--edge-viewport-height)] flex flex-col overflow-x-clip"
    >
      {/* 1. Compact Single-Row Header */}
      <header className="sticky top-0 z-30 h-16 edge-glass-header backdrop-blur-md">
        <div className="h-full w-full max-w-[760px] mx-auto px-4 sm:px-6 flex items-center justify-between gap-3">
          {/* Start: Telegram Avatar + Display Name + Real App Connection State */}
          <div className="flex items-center gap-3 min-w-0 flex-1">
            {photoUrl ? (
              <img
                src={photoUrl}
                alt={displayName}
                referrerPolicy="no-referrer"
                className="w-10 h-10 rounded-full object-cover border border-[var(--edge-border-gold)] shrink-0"
              />
            ) : (
              <span
                aria-hidden="true"
                className="w-10 h-10 rounded-full bg-[#121C2B] border border-[var(--edge-border-gold)] text-[#F0D27A] text-xs font-semibold flex items-center justify-center shrink-0"
              >
                {getInitials(displayName)}
              </span>
            )}

            <div className="min-w-0 flex-1">
              <div
                data-testid="header-display-name"
                className="text-sm font-semibold text-[var(--edge-text-primary)] truncate leading-snug"
              >
                {displayName}
              </div>
              <div
                data-testid="header-connection-status"
                data-connection-state={connectionState}
                className={`flex items-center gap-1.5 text-[11px] leading-tight mt-0.5 ${connectionTone.textClass}`}
              >
                <ConnectionIcon className="w-3 h-3 shrink-0" aria-hidden="true" />
                <span className="truncate font-medium">
                  {copy.connection.caption}: {copy.connection[connectionState]}
                </span>
              </div>
            </div>
          </div>

          {/* End: Notifications Bell Button */}
          <button
            type="button"
            onClick={() => openModal({ kind: 'notifications' })}
            aria-label={
              showUnreadCount
                ? `${copy.notificationsAria} (${unreadNotificationsCount})`
                : copy.notificationsAria
            }
            data-testid="header-notifications-btn"
            className="relative min-w-[44px] min-h-[44px] rounded-xl flex items-center justify-center text-[var(--edge-text-secondary)] hover:text-[var(--edge-text-primary)] hover:bg-[var(--edge-surface-2)] transition-colors shrink-0"
          >
            <Bell className="w-5 h-5" aria-hidden="true" />
            {showUnreadCount ? (
              <span
                data-testid="header-notifications-badge"
                dir="ltr"
                className="absolute top-1.5 end-1.5 min-w-[16px] h-4 px-1 rounded-full bg-[#D4AF37] text-[#03060B] text-[10px] font-bold font-mono tabular-nums flex items-center justify-center leading-none"
              >
                {unreadNotificationsCount > 99 ? '99+' : unreadNotificationsCount}
              </span>
            ) : null}
          </button>
        </div>
      </header>

      {/* Subtle Offline Notice */}
      {isOffline ? (
        <div
          role="alert"
          className="bg-[#EAB308]/10 border-b border-[#EAB308]/25 text-[var(--edge-warning)] text-xs"
        >
          <div className="w-full max-w-[760px] mx-auto px-4 sm:px-6 py-2 flex items-center gap-2">
            <WifiOff className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
            <span>{t.common.offlineTitle}</span>
          </div>
        </div>
      ) : null}

      {/* Main Single-Page Scrollable Canvas */}
      <main className="flex-1 w-full max-w-[760px] mx-auto px-4 sm:px-6 pt-5 pb-10 edge-safe-bottom-bar space-y-6">
        {/* 2. Subscription Hero Card */}
        <section
          aria-label={copy.hero.eyebrow}
          data-testid="subscription-hero-card"
          data-hero-state={heroState}
          className={`edge-portal-hero relative rounded-3xl p-5 sm:p-7 border ${heroStyle.accentClass} overflow-hidden`}
        >
          <div className="space-y-5">
            <div className="flex items-start justify-between gap-4">
              <div className="space-y-2 min-w-0">
                <div className="flex items-center gap-2 text-xs text-[var(--edge-text-secondary)]">
                  <Shield className="w-3.5 h-3.5 text-[#D4AF37] shrink-0" aria-hidden="true" />
                  <span dir="ltr" className="font-semibold tracking-[0.06em] text-[var(--edge-text-primary)]">
                    {copy.brandTitle}
                  </span>
                  <span aria-hidden="true" className="text-[var(--edge-text-muted)]">·</span>
                  <span>{copy.hero.eyebrow}</span>
                </div>

                <h1
                  data-testid="hero-status-title"
                  className={`text-2xl sm:text-3xl font-bold tracking-tight text-balance flex items-center gap-2.5 ${
                    heroState === 'ACTIVE PRO'
                      ? 'text-[#7c5c09] dark:text-[#F0D27A]'
                      : heroState === 'ACTIVE TRIAL'
                        ? 'text-[#0b6f6a] dark:text-[#55D6C8]'
                        : heroState === 'EXPIRED' || heroState === 'ERROR'
                          ? 'text-[#b91c1c] dark:text-[#F07178]'
                          : 'text-[var(--edge-text-primary)]'
                  }`}
                >
                  <HeroIcon
                    className={`w-6 h-6 shrink-0 ${heroStyle.labelClass} ${
                      heroState === 'LOADING' ? 'animate-spin' : ''
                    }`}
                    aria-hidden="true"
                  />
                  <span>{heroContent.title}</span>
                </h1>

                <p className="text-sm text-[var(--edge-text-secondary)] leading-relaxed max-w-xl">
                  {heroContent.description}
                </p>
              </div>
            </div>

            {/* Verified Subscription Details (ONLY when valid backend data exists) */}
            {heroState === 'ACTIVE PRO' ? (
              <dl className="grid grid-cols-1 sm:grid-cols-3 gap-4 pt-4 border-t border-[var(--edge-border-subtle)] text-xs">
                <div className="space-y-1">
                  <dt className="text-[var(--edge-text-muted)]">{copy.hero.planLabel}</dt>
                  <dd className="text-sm font-semibold text-[var(--edge-text-primary)]">
                    {summary.activePlan
                      ? locale === 'fa'
                        ? summary.activePlan.name_fa
                        : summary.activePlan.name_en
                      : 'PRO'}
                  </dd>
                </div>
                {summary.expiresAt ? (
                  <div className="space-y-1">
                    <dt className="text-[var(--edge-text-muted)]">{copy.hero.expiresLabel}</dt>
                    <dd className="text-sm font-semibold text-[var(--edge-text-primary)] tabular-nums">
                      {formatLocalizedDate(summary.expiresAt, locale)}
                      {summary.remainingDays !== null ? (
                        <span className="block text-[11px] font-normal text-[#0b6f6a] dark:text-[#55D6C8] mt-0.5">
                          {formatLocalizedNumber(summary.remainingDays, locale)}{' '}
                          {copy.hero.remainingDaysUnit}
                        </span>
                      ) : null}
                    </dd>
                  </div>
                ) : null}
                <div className="space-y-1">
                  <dt className="text-[var(--edge-text-muted)]">{copy.hero.devicesLabel}</dt>
                  <dd dir="ltr" className="text-sm font-mono font-semibold tabular-nums text-[#0b6f6a] dark:text-[#55D6C8] text-start sm:text-start">
                    {formatLocalizedNumber(summary.activeDevicesCount, locale)}
                    {summary.deviceLimit > 0
                      ? ` / ${formatLocalizedNumber(summary.deviceLimit, locale)}`
                      : ''}
                  </dd>
                </div>
              </dl>
            ) : heroState === 'ACTIVE TRIAL' && trialExpiresAt ? (
              <dl className="pt-4 border-t border-[var(--edge-border-subtle)] text-xs">
                <div className="space-y-1">
                  <dt className="text-[var(--edge-text-muted)]">{copy.hero.expiresLabel}</dt>
                  <dd className="text-sm font-semibold text-[#0b6f6a] dark:text-[#55D6C8] tabular-nums">
                    {formatLocalizedDate(trialExpiresAt, locale, { includeTime: true })}
                  </dd>
                </div>
              </dl>
            ) : null}

            {/* Pending Order Action (when a real open order exists) */}
            {isAuthenticated && summary.pendingOrder ? (
              <div className="pt-4 border-t border-[var(--edge-border-subtle)] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="space-y-0.5 text-xs min-w-0">
                  <div className="font-medium text-[#92400e] dark:text-[#F0D27A]">
                    {copy.hero.pendingOrderNotice}
                  </div>
                  <div dir="ltr" className="font-mono text-[var(--edge-text-secondary)] truncate">
                    {summary.pendingOrder.order_code} · ${summary.pendingOrder.expected_amount_usd} USDC
                  </div>
                </div>
                <ActionButton
                  variant="primary"
                  size="sm"
                  onClick={handleContinuePendingOrder}
                >
                  {copy.hero.pendingOrderCta}
                </ActionButton>
              </div>
            ) : null}

            {/* Primary Hero Action */}
            <div className="flex flex-wrap items-center gap-2.5 pt-1">
              {heroState === 'ERROR' ? (
                <ActionButton
                  variant="primary"
                  onClick={() => void onRetrySession()}
                >
                  {copy.hero.retryCta}
                </ActionButton>
              ) : !isAuthenticated ? (
                <>
                  <ActionButton
                    variant="primary"
                    onClick={() => openExternalTelegram(TELEGRAM_BOT_URL)}
                    trailingIcon={<ExternalLink className="w-4 h-4" />}
                  >
                    {copy.hero.openBotCta}
                  </ActionButton>
                  <ActionButton
                    variant="secondary"
                    size="sm"
                    onClick={scrollToPlans}
                  >
                    {copy.hero.viewPlansCta}
                  </ActionButton>
                </>
              ) : (
                <ActionButton
                  variant="primary"
                  onClick={scrollToPlans}
                >
                  {copy.hero.viewPlansCta}
                </ActionButton>
              )}

              {session?.adminRole ? (
                <ActionButton
                  variant="secondary"
                  size="sm"
                  leadingIcon={<ShieldCheck className="w-4 h-4 text-[#D4AF37]" />}
                  onClick={() => openModal({ kind: 'owner' })}
                >
                  {copy.hero.ownerConsoleCta}
                </ActionButton>
              ) : null}
            </div>
          </div>
        </section>

        {/* 3. Quick Actions: Support & FAQ */}
        <section aria-label={copy.quickActions.sectionTitle} className="space-y-2">
          <h2 className="text-xs font-semibold text-[var(--edge-text-secondary)] px-0.5">
            {copy.quickActions.sectionTitle}
          </h2>
          <div className="grid grid-cols-2 gap-2.5 items-stretch">
            <button
              type="button"
              data-testid="quick-action-support"
              onClick={() => openModal({ kind: 'support' })}
              className="edge-portal-card rounded-2xl border border-[var(--edge-border-subtle)] hover:border-[var(--edge-border-gold)] p-3 sm:p-3.5 text-start flex flex-row items-center gap-3 h-full min-h-[76px] transition-[border-color,transform] duration-150 active:scale-[0.98]"
            >
              <span
                className="w-9 h-9 rounded-xl bg-[var(--edge-surface-2)] border border-[var(--edge-border-gold)] flex items-center justify-center text-[#9a7411] dark:text-[#D4AF37] shrink-0"
                aria-hidden="true"
              >
                <Headphones className="w-4 h-4" />
              </span>
              <div className="space-y-0.5 min-w-0">
                <div className="text-xs sm:text-sm font-semibold text-[var(--edge-text-primary)] truncate">
                  {copy.quickActions.supportTitle}
                </div>
                <div className="text-[10px] sm:text-[11px] text-[var(--edge-text-secondary)] leading-snug line-clamp-2">
                  {copy.quickActions.supportSubtitle}
                </div>
              </div>
            </button>

            <button
              type="button"
              data-testid="quick-action-faq"
              onClick={() => openModal({ kind: 'faq' })}
              className="edge-portal-card rounded-2xl border border-[var(--edge-border-subtle)] hover:border-[var(--edge-border-turquoise)] p-3 sm:p-3.5 text-start flex flex-row items-center gap-3 h-full min-h-[76px] transition-[border-color,transform] duration-150 active:scale-[0.98]"
            >
              <span
                className="w-9 h-9 rounded-xl bg-[var(--edge-surface-2)] border border-[var(--edge-border-turquoise)] flex items-center justify-center text-[#0e8a83] dark:text-[#20B2AA] shrink-0"
                aria-hidden="true"
              >
                <HelpCircle className="w-4 h-4" />
              </span>
              <div className="space-y-0.5 min-w-0">
                <div className="text-xs sm:text-sm font-semibold text-[var(--edge-text-primary)] truncate">
                  {copy.quickActions.faqTitle}
                </div>
                <div className="text-[10px] sm:text-[11px] text-[var(--edge-text-secondary)] leading-snug line-clamp-2">
                  {copy.quickActions.faqSubtitle}
                </div>
              </div>
            </button>
          </div>
        </section>

        {/* 4. Transaction entry panel */}
        <TxHashLookupBar locale={locale} paymentMode={config?.paymentMode} />

        {/* 5. Premium Horizontal Plan Carousel */}
        <section
          id="edge-plans-section"
          data-testid="plans-section"
          className="space-y-4 scroll-mt-20"
        >
          <div className="space-y-1 px-0.5">
            <h2 className="text-lg sm:text-xl font-semibold text-[var(--edge-text-primary)]">
              {copy.plans.sectionTitle}
            </h2>
            <p className="text-xs sm:text-sm text-[var(--edge-text-secondary)]">
              {renderBidiText(copy.plans.sectionSubtitle, locale)}
            </p>
          </div>

          <SubscriptionPlanCarousel
            locale={locale}
            plans={plans}
            isRenewal={isRenewal}
            webApp={webApp}
            onSelectPlan={handleOpenPlanDetail}
          />

          {catalogSource !== 'backend' ? (
            <p className="text-[11px] text-[var(--edge-text-muted)] text-center">
              {catalogSource === 'error'
                ? copy.plans.catalogErrorNote
                : copy.plans.catalogFallbackNote}
            </p>
          ) : null}
        </section>

        {/* 5.5. Concise EDGE Introduction */}
        <section
          aria-label={copy.intro.title}
          data-testid="edge-introduction"
          className="rounded-3xl p-5 sm:p-6 bg-[var(--edge-surface-2)] border border-[var(--edge-border-subtle)] space-y-5"
        >
          <div className="space-y-1.5">
            <div className="text-xs font-medium text-[#9a7411] dark:text-[#D4AF37]">
              {copy.intro.eyebrow}
            </div>
            <h2 className="text-lg font-semibold text-[var(--edge-text-primary)]">
              {copy.intro.title}
            </h2>
            <p className="text-sm text-[var(--edge-text-secondary)] leading-relaxed">
              {renderBidiText(copy.intro.summary, locale)}
            </p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 pt-4 border-t border-[var(--edge-border-subtle)]">
            {copy.intro.pillars.map((pillar) => (
              <div key={pillar.title} className="space-y-1">
                <h3 className="text-xs font-semibold text-[var(--edge-text-primary)]">
                  {renderBidiText(pillar.title, locale)}
                </h3>
                <p className="text-xs text-[var(--edge-text-secondary)] leading-relaxed">
                  {renderBidiText(pillar.detail, locale)}
                </p>
              </div>
            ))}
          </div>
        </section>

        {/* 6. Minimal Footer with Legal & Info Modal Triggers */}
        <footer
          data-testid="portal-footer"
          className="pt-6 border-t border-[var(--edge-border-subtle)] space-y-4"
        >
          <nav
            aria-label="Footer"
            className="grid grid-cols-2 justify-items-center gap-x-3 gap-y-0 min-[380px]:flex min-[380px]:flex-nowrap min-[380px]:items-center min-[380px]:justify-center min-[380px]:gap-x-5 sm:gap-x-7 text-[11px] sm:text-xs text-[var(--edge-text-secondary)]"
          >
            <button
              type="button"
              data-testid="footer-link-about"
              onClick={() => openModal({ kind: 'about' })}
              className="min-h-[40px] px-1 hover:text-[#9a7411] dark:hover:text-[#F0D27A] transition-colors whitespace-nowrap"
            >
              {copy.footer.about}
            </button>
            <button
              type="button"
              data-testid="footer-link-terms"
              onClick={() => openModal({ kind: 'terms' })}
              className="min-h-[40px] px-1 hover:text-[#9a7411] dark:hover:text-[#F0D27A] transition-colors whitespace-nowrap"
            >
              {copy.footer.terms}
            </button>
            <button
              type="button"
              data-testid="footer-link-privacy"
              onClick={() => openModal({ kind: 'privacy' })}
              className="min-h-[40px] px-1 hover:text-[#9a7411] dark:hover:text-[#F0D27A] transition-colors whitespace-nowrap"
            >
              {copy.footer.privacy}
            </button>
            <button
              type="button"
              data-testid="footer-link-contact"
              onClick={() => openModal({ kind: 'contact' })}
              className="min-h-[40px] px-1 hover:text-[#9a7411] dark:hover:text-[#F0D27A] transition-colors whitespace-nowrap"
            >
              {copy.footer.contact}
            </button>
          </nav>

          <div className="flex flex-col sm:flex-row items-center justify-center gap-2.5 text-[11px] text-[var(--edge-text-muted)]">
            <span dir="ltr">{copy.footer.copyright}</span>
            <span aria-hidden="true" className="hidden sm:inline">·</span>
            <div role="group" aria-label={copy.footer.langSwitchLabel} className="inline-flex items-center gap-1.5 rounded-full border border-[var(--edge-border-subtle)] bg-[var(--edge-surface-1)] px-2.5 py-1">
              <button
                type="button"
                data-testid="footer-lang-fa"
                onClick={() => onLocaleChange('fa')}
                aria-pressed={locale === 'fa'}
                className={`min-h-[36px] px-2.5 rounded-full transition-colors ${
                  locale === 'fa'
                    ? 'text-[#9a7411] dark:text-[#F0D27A] font-semibold'
                    : 'hover:text-[var(--edge-text-primary)]'
                }`}
              >
                فارسی
              </button>
              <span aria-hidden="true">/</span>
              <button
                type="button"
                data-testid="footer-lang-en"
                onClick={() => onLocaleChange('en')}
                aria-pressed={locale === 'en'}
                className={`min-h-[36px] px-2.5 rounded-full transition-colors ${
                  locale === 'en'
                    ? 'text-[#9a7411] dark:text-[#F0D27A] font-semibold'
                    : 'hover:text-[var(--edge-text-primary)]'
                }`}
              >
                EN
              </button>
            </div>
          </div>
        </footer>
      </main>

      {/* ==================== Single Active Modal / Popup Slot ==================== */}

      {/* Footer Modals: About, Terms & Conditions, Privacy Policy, Contact Us */}
      <BottomSheet
        open={activeFooterModal !== null}
        onClose={closeModal}
        title={
          activeFooterModal ? copy.modals[activeFooterModal].title : ''
        }
        closeLabel={copy.modals.close}
        dataTestId={activeFooterModal ? `modal-${activeFooterModal}` : undefined}
      >
        {activeFooterModal === 'contact' ? (
          <div className="space-y-4">
            <p className="text-sm text-[var(--edge-text-secondary)] leading-relaxed">
              {renderBidiText(copy.modals.contact.intro, locale)}
            </p>

            <div className="space-y-2.5">
              <div className="rounded-2xl bg-[var(--edge-surface-2)] border border-[var(--edge-border-subtle)] p-4 flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <div className="text-xs text-[var(--edge-text-muted)]">
                    {copy.modals.contact.botLabel}
                  </div>
                  <div dir="ltr" className="text-sm font-mono font-semibold text-[var(--edge-text-primary)] truncate mt-0.5">
                    {TELEGRAM_BOT_HANDLE}
                  </div>
                </div>
                <a
                  href={TELEGRAM_BOT_URL}
                  target="_blank"
                  rel="noopener noreferrer"
                  onClick={() => openExternalTelegram(TELEGRAM_BOT_URL)}
                  className="shrink-0 inline-flex items-center gap-1.5 min-h-[40px] px-3.5 rounded-xl bg-[#D4AF37] text-[#03060B] text-xs font-semibold hover:brightness-105 transition-[filter]"
                >
                  <span>{copy.modals.contact.openBotCta}</span>
                  <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
                </a>
              </div>

              <div className="rounded-2xl bg-[var(--edge-surface-2)] border border-[var(--edge-border-subtle)] p-4 flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <div className="text-xs text-[var(--edge-text-muted)]">
                    {copy.modals.contact.channelLabel}
                  </div>
                  <div dir="ltr" className="text-sm font-mono font-semibold text-[var(--edge-text-primary)] truncate mt-0.5">
                    {OFFICIAL_CHANNEL_HANDLE}
                  </div>
                </div>
                <a
                  href={OFFICIAL_CHANNEL_URL}
                  target="_blank"
                  rel="noopener noreferrer"
                  onClick={() => openExternalTelegram(OFFICIAL_CHANNEL_URL)}
                  className="shrink-0 inline-flex items-center gap-1.5 min-h-[40px] px-3.5 rounded-xl bg-[#121C2B] border border-[var(--edge-border-strong)] text-[#F3F5F8] text-xs font-medium hover:border-[var(--edge-border-gold)] transition-colors"
                >
                  <span>{copy.modals.contact.openChannelCta}</span>
                  <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
                </a>
              </div>
            </div>

            <ActionButton
              variant="secondary"
              fullWidth
              leadingIcon={<Headphones className="w-4 h-4" />}
              onClick={() => openModal({ kind: 'support' })}
            >
              {copy.modals.contact.openSupportModalCta}
            </ActionButton>

            <div className="rounded-xl bg-[var(--edge-surface-2)] border border-[var(--edge-border-subtle)] p-3.5 flex items-start gap-2.5 text-xs text-[var(--edge-text-secondary)] leading-relaxed">
              <Info className="w-4 h-4 text-[#D4AF37] shrink-0 mt-0.5" aria-hidden="true" />
              <span>{copy.modals.contact.missingNote}</span>
            </div>
          </div>
        ) : activeFooterModal ? (
          <div className="space-y-4">
            <p className="text-sm text-[var(--edge-text-secondary)] leading-relaxed">
              {renderBidiText(copy.modals[activeFooterModal].intro, locale)}
            </p>

            <div className="space-y-3">
              {copy.modals[activeFooterModal].sections.map((section) => (
                <div
                  key={section.heading}
                  className="rounded-2xl bg-[var(--edge-surface-2)] border border-[var(--edge-border-subtle)] p-4 space-y-1.5"
                >
                  <h3 className="text-sm font-semibold text-[var(--edge-text-primary)]">
                    {section.heading}
                  </h3>
                  <p className="text-xs sm:text-sm text-[var(--edge-text-secondary)] leading-relaxed">
                    {renderBidiText(section.body, locale)}
                  </p>
                </div>
              ))}
            </div>

            <div className="rounded-xl bg-[var(--edge-surface-2)] border border-[var(--edge-border-subtle)] p-3.5 flex items-start gap-2.5 text-xs text-[var(--edge-text-secondary)] leading-relaxed">
              <Info className="w-4 h-4 text-[#D4AF37] shrink-0 mt-0.5" aria-hidden="true" />
              <span>{copy.modals[activeFooterModal].missingNote}</span>
            </div>
          </div>
        ) : null}
      </BottomSheet>

      {/* FAQ Modal */}
      <BottomSheet
        open={activeModal?.kind === 'faq'}
        onClose={closeModal}
        title={copy.modals.faqTitle}
        closeLabel={copy.modals.close}
        dataTestId="modal-faq"
      >
        <div className="divide-y divide-[var(--edge-border-subtle)]">
          {copy.faqItems.map((item) => {
            const isOpen = expandedFaqId === item.id;
            return (
              <div key={item.id} className="py-3 first:pt-0 last:pb-0">
                <button
                  type="button"
                  aria-expanded={isOpen}
                  onClick={() => setExpandedFaqId(isOpen ? null : item.id)}
                  className="w-full min-h-[44px] flex items-center justify-between gap-3 text-start text-sm font-medium text-[var(--edge-text-primary)] hover:text-[#9a7411] dark:hover:text-[#F0D27A] transition-colors"
                >
                  <span>{item.question}</span>
                  <ChevronDown
                    className={`w-4 h-4 shrink-0 text-[var(--edge-text-muted)] transition-transform duration-150 ${
                      isOpen ? 'rotate-180' : ''
                    }`}
                    aria-hidden="true"
                  />
                </button>
                {isOpen ? (
                  <p className="pt-2 text-xs sm:text-sm text-[var(--edge-text-secondary)] leading-relaxed">
                    {renderBidiText(item.answer, locale)}
                  </p>
                ) : null}
              </div>
            );
          })}
        </div>
      </BottomSheet>

      {/* Support Modal (reuses existing SupportCenterView completely intact) */}
      <BottomSheet
        open={activeModal?.kind === 'support'}
        onClose={closeModal}
        title={copy.modals.supportTitle}
        closeLabel={copy.modals.close}
        dataTestId="modal-support"
      >
        <SupportCenterView
          locale={locale}
          session={session}
          tickets={tickets}
          orders={orders}
          onRefreshData={onRefreshData}
        />
      </BottomSheet>

      {/* Notifications Modal (reuses existing NotificationsView completely intact) */}
      <BottomSheet
        open={activeModal?.kind === 'notifications'}
        onClose={closeModal}
        title={copy.modals.notificationsTitle}
        closeLabel={copy.modals.close}
        dataTestId="modal-notifications"
      >
        <NotificationsView
          locale={locale}
          session={session}
          notifications={notifications}
          acknowledgedIds={acknowledgedNotificationIds}
          loading={loadingWorkspace}
          error={notificationsError}
          onAcknowledgeOne={onAcknowledgeNotification}
          onAcknowledgeAll={onAcknowledgeAllNotifications}
          onRetry={() => void onRefreshData()}
          onSelectTab={() => {
            closeModal();
            scrollToPlans();
          }}
          onPushRoute={() => closeModal()}
        />
      </BottomSheet>

      {/* Dedicated Plan Detail Modal */}
      <BottomSheet
        open={activeModal?.kind === 'plan_detail'}
        onClose={closeModal}
        title={
          activeModal?.kind === 'plan_detail'
            ? locale === 'fa'
              ? `جزئیات ${activeModal.plan.name_fa}`
              : `${activeModal.plan.name_en} Details`
            : ''
        }
        closeLabel={copy.modals.close}
        dataTestId="modal-plan-detail"
      >
        {activeModal?.kind === 'plan_detail' ? (
          <PlanDetailView
            locale={locale}
            plan={activeModal.plan}
            isRenewal={isRenewal}
            onContinueToPayment={(selected) => handleOpenCheckout(selected, true)}
            onBack={closeModal}
            onOpenSupport={() => openModal({ kind: 'support' })}
          />
        ) : null}
      </BottomSheet>

      {/* Dedicated Payment Page Modal (preserves full existing Order Creation + TxID Submission flow) */}
      <BottomSheet
        open={activeModal?.kind === 'checkout'}
        onClose={closeModal}
        title={
          activeModal?.kind === 'checkout'
            ? `${t.subscription.checkoutTitle} · ${
                locale === 'fa' ? activeModal.plan.name_fa : activeModal.plan.name_en
              }`
            : t.subscription.checkoutTitle
        }
        closeLabel={copy.modals.close}
        dataTestId="modal-checkout"
      >
        {activeModal?.kind === 'checkout' ? (
          <PaymentPageView
            locale={locale}
            plan={activeModal.plan}
            config={config}
            activeOrder={activeOrder}
            senderWallet={senderWallet}
            onSenderWalletChange={setSenderWallet}
            creatingOrder={creatingOrder}
            onCreateOrder={handleCreateOrder}
            txHash={txHash}
            onTxHashChange={setTxHash}
            submittingTx={submittingTx}
            onSubmitTx={handleSubmitTx}
            checkoutFeedback={checkoutFeedback}
            copiedField={copiedField}
            onCopy={copyText}
            isRenewal={isRenewal}
            onBackToDetail={
              activeModal.fromDetail
                ? () => openModal({ kind: 'plan_detail', plan: activeModal.plan })
                : undefined
            }
          />
        ) : null}
      </BottomSheet>

      {/* Trial Handoff Deep-Link Modal (preserves existing attested Serverless RPC flow intact) */}
      <BottomSheet
        open={activeModal?.kind === 'trial_handoff'}
        onClose={closeModal}
        title={t.routes.trialHandoff}
        closeLabel={copy.modals.close}
        dataTestId="modal-trial-handoff"
      >
        {activeModal?.kind === 'trial_handoff' ? (
          <TrialHandoffView
            locale={locale}
            runtime={runtime}
            session={session}
            handoffToken={activeModal.token ?? runtime.startParam ?? undefined}
            isOffline={isOffline}
            onRecheckChannelMembership={onRecheckChannelMembership}
            onSelectTab={() => {
              closeModal();
              scrollToPlans();
            }}
            onPushRoute={() => closeModal()}
            onGoBack={closeModal}
          />
        ) : null}
      </BottomSheet>

      {/* Server-Verified Owner Console Modal (NEVER exposed to non-admin users) */}
      <BottomSheet
        open={activeModal?.kind === 'owner' && Boolean(session?.adminRole)}
        onClose={closeModal}
        title={copy.hero.ownerConsoleCta}
        closeLabel={copy.modals.close}
        dataTestId="modal-owner-console"
      >
        {activeModal?.kind === 'owner' && session?.adminRole ? (
          <AdminView locale={locale} adminRole={session.adminRole} />
        ) : null}
      </BottomSheet>
    </div>
  );
}
