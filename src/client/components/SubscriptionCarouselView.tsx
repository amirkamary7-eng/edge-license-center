import {
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  CreditCard,
  ShieldCheck,
  Sparkles,
  Zap,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { FIXED_PLANS } from '../../shared/constants';
import type { AuthSessionResponse, OrderRecord, PlanRecord } from '../../shared/types';
import { apiClient, type PublicConfigResponse } from '../api';
import { getShellDictionary } from '../i18n/dictionaries';
import {
  formatLocalizedDate,
  formatLocalizedNumber,
  formatUsdcDisplay,
  type AppLocale,
} from '../i18n/locale';
import type { SecondaryRoute } from '../navigation/router';
import { triggerHaptic } from '../telegram/webAppBridge';
import type { DerivedAccountSummary } from '../utils/accountData';
import { ActionButton, BottomSheet, StatusIndicator, SurfaceCard } from './ui';

export const SUBSCRIPTION_CAROUSEL_INTERVAL_MS = 5000;

export interface SubscriptionCarouselViewProps {
  locale: AppLocale;
  session: AuthSessionResponse | null;
  config: PublicConfigResponse | null;
  plans: PlanRecord[];
  orders: OrderRecord[];
  summary: DerivedAccountSummary;
  onRefreshData: () => Promise<void>;
  onPushRoute: (route: SecondaryRoute) => void;
}

export function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  try {
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  } catch {
    return false;
  }
}

export function getNextCarouselIndex(current: number, length: number, step: 1 | -1): number {
  if (length <= 0) return 0;
  return (current + step + length) % length;
}

export function SubscriptionCarouselView({
  locale,
  session,
  config,
  plans,
  orders,
  summary,
  onRefreshData,
  onPushRoute,
}: SubscriptionCarouselViewProps) {
  const t = getShellDictionary(locale);
  const trackRef = useRef<HTMLDivElement | null>(null);
  const [activeIndex, setActiveIndex] = useState<number>(() => {
    const recIdx = plans.findIndex((p) => p.code === 'EDGE_6M');
    return recIdx >= 0 ? recIdx : 0;
  });
  const [isPaused, setIsPaused] = useState(false);

  // Checkout sheet & order submission states
  const [checkoutOpen, setCheckoutOpen] = useState(false);
  const [selectedPlan, setSelectedPlan] = useState<PlanRecord | null>(null);
  const [senderWallet, setSenderWallet] = useState('');
  const [creatingOrder, setCreatingOrder] = useState(false);
  const [activeOrder, setActiveOrder] = useState<OrderRecord | null>(null);
  const [txHash, setTxHash] = useState('');
  const [submittingTx, setSubmittingTx] = useState(false);
  const [checkoutFeedback, setCheckoutFeedback] = useState<{
    kind: 'ok' | 'err';
    text: string;
  } | null>(null);
  const [copiedField, setCopiedField] = useState<string | null>(null);

  const reducedMotion = useMemo(() => prefersReducedMotion(), []);

  // Auto-advance every 5 seconds unless paused or reduced-motion requested
  useEffect(() => {
    if (plans.length <= 1 || isPaused || reducedMotion || checkoutOpen) return;
    const timer = setInterval(() => {
      setActiveIndex((prev) => getNextCarouselIndex(prev, plans.length, 1));
    }, SUBSCRIPTION_CAROUSEL_INTERVAL_MS);
    return () => clearInterval(timer);
  }, [plans.length, isPaused, reducedMotion, checkoutOpen]);

  // Keep scroll track aligned with activeIndex when changed programmatically
  useEffect(() => {
    const track = trackRef.current;
    if (!track || typeof track.children !== 'object') return;
    const card = track.children[activeIndex] as HTMLElement | undefined;
    if (card && typeof card.scrollIntoView === 'function') {
      try {
        card.scrollIntoView({
          behavior: reducedMotion ? 'auto' : 'smooth',
          block: 'nearest',
          inline: 'center',
        });
      } catch {
        // Ignore jsdom / unsupported scrollIntoView options
      }
    }
  }, [activeIndex, reducedMotion]);

  const handleSelectPlan = (index: number) => {
    setActiveIndex(index);
    triggerHaptic('selection');
  };

  const handleOpenCheckout = (plan: PlanRecord) => {
    setSelectedPlan(plan);
    setCheckoutFeedback(null);
    const matchingOpenOrder =
      orders.find(
        (o) =>
          o.plan_code === plan.code &&
          (o.status === 'pending_payment' || o.status === 'tx_submitted')
      ) ?? null;
    setActiveOrder(matchingOpenOrder);
    setCheckoutOpen(true);
    triggerHaptic('light');
  };

  const handleCreateOrder = async () => {
    if (!selectedPlan) return;
    setCheckoutFeedback(null);
    if (!session?.authenticated) {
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
      triggerHaptic('success');
    } catch (err) {
      setCheckoutFeedback({ kind: 'err', text: (err as Error).message });
      triggerHaptic('error');
    } finally {
      setCreatingOrder(false);
    }
  };

  const handleSubmitTx = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!activeOrder || !txHash.trim()) return;
    setCheckoutFeedback(null);
    setSubmittingTx(true);
    try {
      const res = await apiClient.submitTx(activeOrder.order_code, txHash.trim());
      setActiveOrder(res.order);
      setTxHash('');
      await onRefreshData();
      setCheckoutFeedback({
        kind: 'ok',
        text: res.dryRunBlocked
          ? t.subscription.txSuccessDryRun
          : t.subscription.txSuccessLive,
      });
      triggerHaptic('success');
    } catch (err) {
      setCheckoutFeedback({ kind: 'err', text: (err as Error).message });
      triggerHaptic('error');
    } finally {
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

  const exactPayable = activeOrder
    ? (
        (activeOrder.payable_amount_usdc_micro ?? activeOrder.expected_amount_usdc_micro) /
        1_000_000
      ).toFixed(6)
    : null;

  return (
    <div className="space-y-5">
      {/* Header & Truthful Current Subscription Banner */}
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="space-y-1">
          <h2 className="text-lg font-semibold text-[var(--edge-text-primary)]">
            {t.subscription.title}
          </h2>
          <p className="text-sm text-[var(--edge-text-secondary)]">
            {t.subscription.subtitle}
          </p>
        </div>

        <ActionButton
          variant="secondary"
          size="sm"
          onClick={() => onPushRoute({ id: 'orders' })}
        >
          {t.subscription.viewOrdersCta}
        </ActionButton>
      </div>

      {summary.state === 'active' ? (
        <SurfaceCard variant="accentTurquoise" className="space-y-1.5">
          <StatusIndicator tone="turquoise" label={t.subscription.activePlanBanner} />
          <p className="text-xs text-[var(--edge-text-secondary)] tabular-nums">
            {summary.activePlan
              ? locale === 'fa'
                ? summary.activePlan.name_fa
                : summary.activePlan.name_en
              : t.home.proBadge}
            {summary.expiresAt ? ` · ${t.home.expiresLabel}: ${formatLocalizedDate(summary.expiresAt, locale)}` : ''}
          </p>
        </SurfaceCard>
      ) : summary.state === 'pending_payment' && summary.pendingOrder ? (
        <SurfaceCard variant="accentGold" className="flex items-center justify-between gap-3">
          <div className="space-y-1 min-w-0">
            <StatusIndicator tone="warning" label={t.subscription.pendingOrderBanner} />
            <div dir="ltr" className="text-xs font-mono text-[var(--edge-text-secondary)] truncate">
              {summary.pendingOrder.order_code} · ${summary.pendingOrder.expected_amount_usd} USDC
            </div>
          </div>
          <ActionButton
            variant="primary"
            size="sm"
            onClick={() =>
              onPushRoute({
                id: 'orders',
                orderCode: summary.pendingOrder?.order_code,
              })
            }
          >
            {t.home.completeOrderCta}
          </ActionButton>
        </SurfaceCard>
      ) : summary.state === 'expired' ? (
        <SurfaceCard variant="default" className="space-y-1">
          <StatusIndicator tone="danger" label={t.subscription.expiredPlanBanner} />
        </SurfaceCard>
      ) : (
        <SurfaceCard variant="default" className="space-y-1">
          <StatusIndicator tone="neutral" label={t.subscription.emptyTitle} />
          <p className="text-xs text-[var(--edge-text-secondary)]">
            {t.subscription.emptyDescription}
          </p>
        </SurfaceCard>
      )}

      {/* Graphical Horizontal Plan Carousel */}
      <section
        aria-roledescription="carousel"
        aria-label={t.subscription.plansPreviewTitle}
        data-testid="subscription-carousel"
        data-paused={isPaused ? 'true' : 'false'}
        onMouseEnter={() => setIsPaused(true)}
        onMouseLeave={() => setIsPaused(false)}
        onFocusCapture={() => setIsPaused(true)}
        onBlurCapture={() => setIsPaused(false)}
        onPointerDown={() => setIsPaused(true)}
        onTouchStart={() => setIsPaused(true)}
        className="space-y-3"
      >
        <div className="flex items-center justify-between gap-2 px-0.5">
          <div className="space-y-0.5">
            <h3 className="text-sm font-semibold text-[var(--edge-text-primary)]">
              {t.subscription.plansPreviewTitle}
            </h3>
            <p className="text-xs text-[var(--edge-text-secondary)]">
              {t.subscription.carouselHint}
            </p>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              data-testid="carousel-prev-btn"
              aria-label={t.subscription.prevPlanLabel}
              onClick={() =>
                handleSelectPlan(getNextCarouselIndex(activeIndex, plans.length, -1))
              }
              className="min-w-[44px] min-h-[44px] flex items-center justify-center rounded-xl bg-[var(--edge-surface-1)] border border-[var(--edge-border-strong)] text-[var(--edge-text-primary)] hover:border-[var(--edge-border-gold)] transition-colors"
            >
              <ChevronLeft className="w-4 h-4 rtl:rotate-180" aria-hidden="true" />
            </button>
            <button
              type="button"
              data-testid="carousel-next-btn"
              aria-label={t.subscription.nextPlanLabel}
              onClick={() =>
                handleSelectPlan(getNextCarouselIndex(activeIndex, plans.length, 1))
              }
              className="min-w-[44px] min-h-[44px] flex items-center justify-center rounded-xl bg-[var(--edge-surface-1)] border border-[var(--edge-border-strong)] text-[var(--edge-text-primary)] hover:border-[var(--edge-border-gold)] transition-colors"
            >
              <ChevronRight className="w-4 h-4 rtl:rotate-180" aria-hidden="true" />
            </button>
          </div>
        </div>

        {/* Carousel Slide Indicators (positioned above track for immediate visibility) */}
        <div
          role="tablist"
          data-testid="carousel-pagination"
          aria-label={t.subscription.plansPreviewTitle}
          className="flex items-center justify-center gap-1.5 py-0.5"
        >
          {plans.map((plan, idx) => {
            const isSelected = idx === activeIndex;
            const planName = locale === 'fa' ? plan.name_fa : plan.name_en;
            return (
              <button
                key={plan.code}
                type="button"
                role="tab"
                aria-selected={isSelected}
                aria-label={planName}
                data-carousel-dot={idx}
                onClick={() => handleSelectPlan(idx)}
                className="min-w-[28px] min-h-[28px] flex items-center justify-center"
              >
                <span
                  aria-hidden="true"
                  className={`h-1.5 rounded-full transition-all duration-200 ${
                    isSelected
                      ? 'w-7 bg-[var(--edge-gold-solid)]'
                      : 'w-2 bg-[var(--edge-border-strong)]'
                  }`}
                />
              </button>
            );
          })}
        </div>

        {/* Horizontal Snap Track */}
        <div
          ref={trackRef}
          className="flex gap-3.5 overflow-x-auto snap-x snap-mandatory edge-no-scrollbar py-1 px-0.5"
        >
          {plans.map((plan, idx) => {
            const spec = FIXED_PLANS.find((f) => f.code === plan.code);
            const isSelected = idx === activeIndex;
            const isRecommended = plan.code === 'EDGE_6M';
            const isBestValue = plan.code === 'EDGE_12M';
            const planName = locale === 'fa' ? plan.name_fa : plan.name_en;
            const deviceLabel =
              plan.max_devices === 1
                ? t.subscription.deviceSingular
                : t.subscription.devicePlural;
            const badgeText = isRecommended
              ? t.subscription.recommendedBadge
              : isBestValue
                ? t.subscription.bestValueBadge
                : plan.code === 'EDGE_3M'
                  ? t.subscription.popularBadge
                  : t.subscription.starterBadge;

            return (
              <article
                key={plan.code}
                data-plan-card={plan.code}
                data-active={isSelected ? 'true' : 'false'}
                className={`snap-center shrink-0 w-[86%] sm:w-[320px] rounded-2xl p-5 border flex flex-col justify-between gap-4 transition-[border-color,transform] duration-200 ${
                  isRecommended || isBestValue
                    ? 'edge-plan-card-gradient-gold'
                    : 'edge-plan-card-gradient-turquoise'
                } ${
                  isSelected
                    ? 'border-[var(--edge-gold-solid)]'
                    : 'border-[var(--edge-border-subtle)] opacity-90'
                }`}
              >
                <div className="space-y-4">
                  <div className="flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[var(--edge-gold)]">
                      {isRecommended || isBestValue ? (
                        <Sparkles className="w-3.5 h-3.5" aria-hidden="true" />
                      ) : (
                        <Zap className="w-3.5 h-3.5 text-[var(--edge-turquoise)]" aria-hidden="true" />
                      )}
                      <span>{badgeText}</span>
                    </span>

                    {spec && spec.savingsPercent > 0 ? (
                      <span className="text-xs font-medium text-[var(--edge-turquoise)] tabular-nums">
                        {t.subscription.savePrefix}{' '}
                        {formatLocalizedNumber(spec.savingsPercent, locale)}%
                      </span>
                    ) : null}
                  </div>

                  <div>
                    <h4 className="text-lg font-semibold text-[var(--edge-text-primary)]">
                      {planName}
                    </h4>
                    <div className="mt-2 flex items-baseline gap-1.5" dir="ltr">
                      <span className="text-3xl font-bold font-mono tabular-nums text-[var(--edge-gold)]">
                        {formatUsdcDisplay(plan.price_usd_display)}
                      </span>
                    </div>
                  </div>

                  <ul className="space-y-2 pt-3 border-t border-[var(--edge-border-subtle)] text-xs text-[var(--edge-text-secondary)]">
                    <li className="flex items-center gap-2">
                      <Check className="w-3.5 h-3.5 text-[var(--edge-turquoise)] shrink-0" aria-hidden="true" />
                      <span className="tabular-nums">
                        {formatLocalizedNumber(plan.duration_days, locale)}{' '}
                        {locale === 'fa' ? 'روز اعتبار کامل' : 'days full access'}
                      </span>
                    </li>
                    <li className="flex items-center gap-2">
                      <Check className="w-3.5 h-3.5 text-[var(--edge-turquoise)] shrink-0" aria-hidden="true" />
                      <span className="tabular-nums">
                        {formatLocalizedNumber(plan.max_devices, locale)} {deviceLabel}
                      </span>
                    </li>
                    <li className="flex items-center gap-2">
                      <ShieldCheck className="w-3.5 h-3.5 text-[var(--edge-gold)] shrink-0" aria-hidden="true" />
                      <span>{t.subscription.featureRsa}</span>
                    </li>
                    <li className="flex items-center gap-2">
                      <CreditCard className="w-3.5 h-3.5 text-[var(--edge-turquoise)] shrink-0" aria-hidden="true" />
                      <span>{t.subscription.featurePolygon}</span>
                    </li>
                  </ul>
                </div>

                <ActionButton
                  variant={isSelected || isRecommended ? 'primary' : 'secondary'}
                  fullWidth
                  onClick={() => handleOpenCheckout(plan)}
                >
                  {summary.state === 'active' || summary.state === 'expired'
                    ? t.subscription.renewCta
                    : t.subscription.purchaseCta}
                </ActionButton>
              </article>
            );
          })}
        </div>
      </section>

      <p className="text-xs text-center text-[var(--edge-text-muted)]">
        {t.subscription.plansPreviewHint}
      </p>

      {/* Checkout & TxID Submission Sheet */}
      <BottomSheet
        open={checkoutOpen}
        onClose={() => setCheckoutOpen(false)}
        title={
          selectedPlan
            ? `${t.subscription.checkoutTitle} · ${
                locale === 'fa' ? selectedPlan.name_fa : selectedPlan.name_en
              }`
            : t.subscription.checkoutTitle
        }
        closeLabel={t.common.close}
      >
        {selectedPlan ? (
          <div className="space-y-4">
            {!activeOrder ? (
              <>
                <div className="rounded-xl bg-[var(--edge-surface-2)] border border-[var(--edge-border-subtle)] p-3.5 flex items-center justify-between gap-3">
                  <div>
                    <div className="text-sm font-semibold text-[var(--edge-text-primary)]">
                      {locale === 'fa' ? selectedPlan.name_fa : selectedPlan.name_en}
                    </div>
                    <div className="text-xs text-[var(--edge-text-secondary)] tabular-nums">
                      {formatLocalizedNumber(selectedPlan.duration_days, locale)}{' '}
                      {locale === 'fa' ? 'روز' : 'days'} ·{' '}
                      {formatLocalizedNumber(selectedPlan.max_devices, locale)}{' '}
                      {selectedPlan.max_devices === 1
                        ? t.subscription.deviceSingular
                        : t.subscription.devicePlural}
                    </div>
                  </div>
                  <div dir="ltr" className="text-base font-bold font-mono text-[var(--edge-gold)]">
                    ${selectedPlan.price_usd_display}
                  </div>
                </div>

                <div className="space-y-1.5">
                  <label
                    htmlFor="checkoutSenderWallet"
                    className="block text-xs font-medium text-[var(--edge-text-primary)]"
                  >
                    {t.subscription.senderWalletLabel}
                  </label>
                  <input
                    id="checkoutSenderWallet"
                    type="text"
                    dir="ltr"
                    value={senderWallet}
                    onChange={(e) => setSenderWallet(e.target.value)}
                    placeholder={t.subscription.senderWalletPlaceholder}
                    className="w-full min-h-[44px] px-3.5 py-2 rounded-xl bg-[var(--edge-bg-canvas)] border border-[var(--edge-border-strong)] focus:border-[var(--edge-gold-solid)] focus:outline-none text-xs font-mono text-[var(--edge-text-primary)]"
                  />
                  <p className="text-xs text-[var(--edge-text-secondary)]">
                    {config?.paymentMode === 'LIVE'
                      ? t.subscription.walletHintRequired
                      : t.subscription.walletHintOptional}
                  </p>
                </div>

                {checkoutFeedback ? (
                  <p
                    role="alert"
                    className={`text-xs leading-relaxed ${
                      checkoutFeedback.kind === 'ok'
                        ? 'text-[var(--edge-turquoise)]'
                        : 'text-[var(--edge-danger-text)]'
                    }`}
                  >
                    {checkoutFeedback.text}
                  </p>
                ) : null}

                <ActionButton
                  variant="primary"
                  fullWidth
                  loading={creatingOrder}
                  onClick={() => void handleCreateOrder()}
                >
                  {summary.state === 'active'
                    ? t.subscription.renewCta
                    : t.subscription.purchaseCta}
                </ActionButton>
              </>
            ) : (
              <form onSubmit={handleSubmitTx} className="space-y-4">
                <div className="rounded-xl bg-[var(--edge-surface-2)] border border-[var(--edge-border-gold)] p-3.5 space-y-2.5 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[var(--edge-text-secondary)]">Order</span>
                    <code dir="ltr" className="font-mono font-semibold text-[var(--edge-text-primary)]">
                      {activeOrder.order_code}
                    </code>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[var(--edge-text-secondary)]">
                      {t.subscription.exactPayableLabel}
                    </span>
                    <button
                      type="button"
                      onClick={() => exactPayable && void copyText('amount', exactPayable)}
                      className="inline-flex items-center gap-1.5 font-mono font-bold text-[var(--edge-gold)]"
                      dir="ltr"
                    >
                      <span>{exactPayable} USDC</span>
                      {copiedField === 'amount' ? (
                        <Check className="w-3.5 h-3.5 text-[var(--edge-turquoise)]" />
                      ) : (
                        <Copy className="w-3.5 h-3.5" />
                      )}
                    </button>
                  </div>
                </div>

                <div className="space-y-1.5">
                  <div className="flex items-center justify-between text-xs">
                    <span className="text-[var(--edge-text-secondary)]">
                      {t.subscription.destinationWalletLabel}
                    </span>
                    <button
                      type="button"
                      onClick={() => void copyText('wallet', activeOrder.destination_wallet)}
                      className="text-[var(--edge-gold)] hover:underline"
                    >
                      {copiedField === 'wallet' ? t.common.copied : t.common.copy}
                    </button>
                  </div>
                  <code
                    dir="ltr"
                    className="block p-2.5 rounded-xl bg-[var(--edge-bg-canvas)] border border-[var(--edge-border-subtle)] font-mono text-[11px] break-all text-[var(--edge-text-primary)]"
                  >
                    {activeOrder.destination_wallet}
                  </code>
                </div>

                {config?.network.usdcContractAddress ? (
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between text-xs">
                      <span className="text-[var(--edge-text-secondary)]">
                        {t.subscription.usdcContractLabel}
                      </span>
                      <button
                        type="button"
                        onClick={() =>
                          void copyText('contract', config.network.usdcContractAddress)
                        }
                        className="text-[var(--edge-turquoise)] hover:underline"
                      >
                        {copiedField === 'contract' ? t.common.copied : t.common.copy}
                      </button>
                    </div>
                    <code
                      dir="ltr"
                      className="block p-2.5 rounded-xl bg-[var(--edge-bg-canvas)] border border-[var(--edge-border-subtle)] font-mono text-[11px] break-all text-[var(--edge-text-secondary)]"
                    >
                      {config.network.usdcContractAddress}
                    </code>
                  </div>
                ) : null}

                <div className="space-y-1.5">
                  <label
                    htmlFor="checkoutTxHash"
                    className="block text-xs font-medium text-[var(--edge-text-primary)]"
                  >
                    {t.subscription.txHashLabel}
                  </label>
                  <input
                    id="checkoutTxHash"
                    type="text"
                    dir="ltr"
                    required
                    value={txHash}
                    onChange={(e) => setTxHash(e.target.value)}
                    placeholder={t.subscription.txHashPlaceholder}
                    className="w-full min-h-[44px] px-3.5 py-2 rounded-xl bg-[var(--edge-bg-canvas)] border border-[var(--edge-border-strong)] focus:border-[var(--edge-gold-solid)] focus:outline-none text-xs font-mono text-[var(--edge-text-primary)]"
                  />
                </div>

                {checkoutFeedback ? (
                  <p
                    role="status"
                    className={`text-xs leading-relaxed ${
                      checkoutFeedback.kind === 'ok'
                        ? 'text-[var(--edge-turquoise)]'
                        : 'text-[var(--edge-danger-text)]'
                    }`}
                  >
                    {checkoutFeedback.text}
                  </p>
                ) : null}

                <ActionButton
                  type="submit"
                  variant="primary"
                  fullWidth
                  loading={submittingTx}
                  disabled={!txHash.trim()}
                >
                  {submittingTx ? t.subscription.txSubmitting : t.subscription.submitTxCta}
                </ActionButton>
              </form>
            )}
          </div>
        ) : null}
      </BottomSheet>
    </div>
  );
}
