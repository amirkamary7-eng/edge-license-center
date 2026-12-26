import {
  ChevronLeft,
  ChevronRight,
  Smartphone,
  Sparkles,
} from 'lucide-react';
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
} from 'react';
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
import { triggerHaptic, type TelegramWebAppLike } from '../telegram/webAppBridge';
import type { DerivedAccountSummary } from '../utils/accountData';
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
import { ActionButton, BottomSheet, StatusIndicator, SurfaceCard } from './ui';

export const SUBSCRIPTION_CAROUSEL_INTERVAL_MS = 5000;
export const MANUAL_INTERACTION_RESUME_DELAY_MS = 6500;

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

/**
 * Scrolls ONLY the horizontal carousel track to center `card`, avoiding vertical
 * window jumps that `card.scrollIntoView()` can cause on mobile WebViews.
 */
function scrollTrackToCenterCard(
  track: HTMLDivElement | null,
  index: number,
  behavior: ScrollBehavior
): void {
  if (!track || !track.children) return;
  const card = track.children[index] as HTMLElement | undefined;
  if (!card) return;
  if (typeof track.getBoundingClientRect !== 'function' || typeof card.getBoundingClientRect !== 'function') {
    return;
  }
  const trackRect = track.getBoundingClientRect();
  const cardRect = card.getBoundingClientRect();
  if (trackRect.width <= 0 || cardRect.width <= 0) return;
  const delta = cardRect.left + cardRect.width / 2 - (trackRect.left + trackRect.width / 2);
  if (typeof track.scrollBy === 'function') {
    try {
      track.scrollBy({ left: delta, behavior });
      return;
    } catch {
      // Fallback below
    }
  }
  track.scrollLeft += delta;
}

export interface SubscriptionPlanCarouselProps {
  locale: AppLocale;
  plans: PlanRecord[];
  isRenewal?: boolean;
  pauseAutoAdvance?: boolean;
  webApp?: TelegramWebAppLike | null;
  onSelectPlan: (plan: PlanRecord) => void;
}

/**
 * Reusable compact horizontal floating plan carousel (Phase BOT 1.3.B hardened):
 * - Auto-advances every 5s via a single managed interval unless paused or reduced-motion is active.
 * - Initial mount immediately centers `EDGE_12M` horizontally so active card, dot, and glow match from frame 1.
 * - Live-subscribes to OS `prefers-reduced-motion` changes during the session.
 * - Independent hover/focus/manual-cooldown pause flags so `mouseLeave` / `blur` never bypass an active cooldown.
 * - 44x44px minimum touch targets on pagination dots and prev/next controls; keyboard-accessible cards (Enter/Space)
 *   without nested interactive buttons, plus double-activation lock.
 */
export function SubscriptionPlanCarousel({
  locale,
  plans,
  isRenewal = false,
  pauseAutoAdvance = false,
  webApp,
  onSelectPlan,
}: SubscriptionPlanCarouselProps) {
  const t = getShellDictionary(locale);
  const trackRef = useRef<HTMLDivElement | null>(null);
  const programmaticScrollRef = useRef(false);
  const didInitialAlignRef = useRef(false);
  const selectLockRef = useRef(false);

  // Separate pause sources prevent mouseLeave / blur from canceling a manual cooldown timer
  const hoverPausedRef = useRef(false);
  const focusPausedRef = useRef(false);
  const pointerDownRef = useRef(false);
  const cooldownActiveRef = useRef(false);

  const autoAdvanceTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const resumeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const scrollSyncTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const programmaticResetTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const selectLockTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const [activeIndex, setActiveIndex] = useState<number>(() => {
    const bestIdx = plans.findIndex((plan) => plan.code === 'EDGE_12M');
    return bestIdx >= 0 ? bestIdx : 0;
  });
  const [isPaused, setIsPaused] = useState(false);
  const [reducedMotion, setReducedMotion] = useState<boolean>(() => prefersReducedMotion());

  // Live subscription to prefers-reduced-motion changes
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    let mql: MediaQueryList | null = null;
    try {
      mql = window.matchMedia('(prefers-reduced-motion: reduce)');
    } catch {
      return;
    }
    setReducedMotion(mql.matches);
    const handleChange = (event: MediaQueryListEvent) => {
      setReducedMotion(event.matches);
    };
    if (typeof mql.addEventListener === 'function') {
      mql.addEventListener('change', handleChange);
      return () => mql?.removeEventListener('change', handleChange);
    }
    if (typeof mql.addListener === 'function') {
      mql.addListener(handleChange);
      return () => mql?.removeListener(handleChange);
    }
    return undefined;
  }, []);

  const syncPauseState = useCallback(() => {
    const nextPaused =
      hoverPausedRef.current ||
      focusPausedRef.current ||
      pointerDownRef.current ||
      cooldownActiveRef.current;
    setIsPaused(nextPaused);
  }, []);

  const startCooldown = useCallback(() => {
    if (resumeTimerRef.current) {
      clearTimeout(resumeTimerRef.current);
      resumeTimerRef.current = null;
    }
    cooldownActiveRef.current = true;
    syncPauseState();
    resumeTimerRef.current = setTimeout(() => {
      cooldownActiveRef.current = false;
      resumeTimerRef.current = null;
      syncPauseState();
    }, MANUAL_INTERACTION_RESUME_DELAY_MS);
  }, [syncPauseState]);

  const holdManualPause = useCallback(() => {
    if (resumeTimerRef.current) {
      clearTimeout(resumeTimerRef.current);
      resumeTimerRef.current = null;
    }
    cooldownActiveRef.current = true;
    syncPauseState();
  }, [syncPauseState]);

  // Clear all timers strictly on unmount
  useEffect(() => {
    return () => {
      if (autoAdvanceTimerRef.current) clearInterval(autoAdvanceTimerRef.current);
      if (resumeTimerRef.current) clearTimeout(resumeTimerRef.current);
      if (scrollSyncTimerRef.current) clearTimeout(scrollSyncTimerRef.current);
      if (programmaticResetTimerRef.current) clearTimeout(programmaticResetTimerRef.current);
      if (selectLockTimerRef.current) clearTimeout(selectLockTimerRef.current);
    };
  }, []);

  // Clamp activeIndex if plans list changes dynamically
  useEffect(() => {
    if (plans.length === 0) return;
    setActiveIndex((prev) => (prev >= plans.length ? 0 : prev));
  }, [plans.length]);

  const alignToIndex = useCallback((index: number, behavior: ScrollBehavior) => {
    programmaticScrollRef.current = true;
    scrollTrackToCenterCard(trackRef.current, index, behavior);
    if (programmaticResetTimerRef.current) {
      clearTimeout(programmaticResetTimerRef.current);
    }
    programmaticResetTimerRef.current = setTimeout(
      () => {
        programmaticScrollRef.current = false;
        programmaticResetTimerRef.current = null;
      },
      behavior === 'auto' ? 80 : 450
    );
  }, []);

  // Initial mount horizontal alignment so EDGE_12M is visible immediately on narrow screens
  useEffect(() => {
    if (didInitialAlignRef.current || plans.length === 0) return;
    didInitialAlignRef.current = true;
    const rafId =
      typeof requestAnimationFrame === 'function'
        ? requestAnimationFrame(() => alignToIndex(activeIndex, 'auto'))
        : null;
    if (rafId === null) {
      alignToIndex(activeIndex, 'auto');
    }
    return () => {
      if (rafId !== null && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(rafId);
      }
    };
  }, [plans.length, activeIndex, alignToIndex]);

  // Re-align on programmatic activeIndex updates (auto-advance / dots / prev / next)
  useEffect(() => {
    if (!programmaticScrollRef.current) return;
    alignToIndex(activeIndex, reducedMotion ? 'auto' : 'smooth');
  }, [activeIndex, reducedMotion, alignToIndex]);

  // Single managed auto-advance interval (never spawns duplicate intervals)
  useEffect(() => {
    if (autoAdvanceTimerRef.current) {
      clearInterval(autoAdvanceTimerRef.current);
      autoAdvanceTimerRef.current = null;
    }
    if (plans.length <= 1 || isPaused || reducedMotion || pauseAutoAdvance) {
      return undefined;
    }
    autoAdvanceTimerRef.current = setInterval(() => {
      programmaticScrollRef.current = true;
      setActiveIndex((prev) => getNextCarouselIndex(prev, plans.length, 1));
    }, SUBSCRIPTION_CAROUSEL_INTERVAL_MS);
    return () => {
      if (autoAdvanceTimerRef.current) {
        clearInterval(autoAdvanceTimerRef.current);
        autoAdvanceTimerRef.current = null;
      }
    };
  }, [plans.length, isPaused, reducedMotion, pauseAutoAdvance]);

  // Sync activeIndex when the user manually swipes horizontally (direction-agnostic RTL & LTR)
  const handleTrackScroll = () => {
    if (programmaticScrollRef.current) return;
    holdManualPause();
    if (scrollSyncTimerRef.current) clearTimeout(scrollSyncTimerRef.current);
    scrollSyncTimerRef.current = setTimeout(() => {
      const track = trackRef.current;
      if (!track) return;
      const trackRect = track.getBoundingClientRect();
      const trackCenter = trackRect.left + trackRect.width / 2;
      let closestIdx = 0;
      let closestDist = Number.POSITIVE_INFINITY;
      Array.from(track.children).forEach((child, idx) => {
        const rect = (child as HTMLElement).getBoundingClientRect();
        const center = rect.left + rect.width / 2;
        const dist = Math.abs(center - trackCenter);
        if (dist < closestDist) {
          closestDist = dist;
          closestIdx = idx;
        }
      });
      setActiveIndex(closestIdx);
      scrollSyncTimerRef.current = null;
      if (!pointerDownRef.current) {
        startCooldown();
      }
    }, 120);
  };

  const handleJumpTo = (index: number) => {
    programmaticScrollRef.current = true;
    setActiveIndex(index);
    startCooldown();
    triggerHaptic('selection', webApp);
  };

  const handleCardSelect = (plan: PlanRecord, index: number) => {
    if (selectLockRef.current) return;
    selectLockRef.current = true;
    if (selectLockTimerRef.current) clearTimeout(selectLockTimerRef.current);
    selectLockTimerRef.current = setTimeout(() => {
      selectLockRef.current = false;
      selectLockTimerRef.current = null;
    }, 320);

    programmaticScrollRef.current = true;
    setActiveIndex(index);
    startCooldown();
    triggerHaptic('light', webApp);
    onSelectPlan(plan);
  };

  const handleCardKeyDown = (
    event: KeyboardEvent<HTMLElement>,
    plan: PlanRecord,
    index: number
  ) => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      handleCardSelect(plan, index);
    }
  };

  if (plans.length === 0) {
    return null;
  }

  return (
    <div
      role="region"
      aria-roledescription="carousel"
      aria-label={t.subscription.plansPreviewTitle}
      data-testid="subscription-carousel"
      data-paused={isPaused ? 'true' : 'false'}
      data-reduced-motion={reducedMotion ? 'true' : 'false'}
      onMouseEnter={() => {
        hoverPausedRef.current = true;
        syncPauseState();
      }}
      onMouseLeave={() => {
        // Clears ONLY hover flag; never cancels an active manual cooldown timer
        hoverPausedRef.current = false;
        syncPauseState();
      }}
      onFocusCapture={() => {
        focusPausedRef.current = true;
        syncPauseState();
      }}
      onBlurCapture={(event) => {
        // Clears ONLY focus flag; never cancels an active manual cooldown timer
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
          focusPausedRef.current = false;
          syncPauseState();
        }
      }}
      onPointerDown={() => {
        pointerDownRef.current = true;
        holdManualPause();
      }}
      onPointerUp={() => {
        pointerDownRef.current = false;
        startCooldown();
      }}
      onPointerCancel={() => {
        pointerDownRef.current = false;
        startCooldown();
      }}
      onTouchStart={() => {
        pointerDownRef.current = true;
        holdManualPause();
      }}
      onTouchEnd={() => {
        pointerDownRef.current = false;
        startCooldown();
      }}
      className="space-y-2.5"
    >
      {/* Compact Controls Row: 44x44px touch-safe Dots + Prev/Next */}
      <div className="flex items-center justify-between gap-1">
        <div
          role="tablist"
          data-testid="carousel-pagination"
          aria-label={t.subscription.plansPreviewTitle}
          className="flex items-center gap-0"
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
                onClick={() => handleJumpTo(idx)}
                className="min-w-[44px] min-h-[44px] flex items-center justify-center rounded-xl"
              >
                <span
                  aria-hidden="true"
                  className={`h-1.5 rounded-full transition-[width,background-color] duration-200 ${
                    isSelected
                      ? 'w-6 bg-gradient-to-r from-[#D4AF37] to-[#20B2AA]'
                      : 'w-1.5 bg-[var(--edge-border-strong)]'
                  }`}
                />
              </button>
            );
          })}
        </div>

        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            data-testid="carousel-prev-btn"
            aria-label={t.subscription.prevPlanLabel}
            onClick={() =>
              handleJumpTo(getNextCarouselIndex(activeIndex, plans.length, -1))
            }
            className="min-w-[44px] min-h-[44px] flex items-center justify-center rounded-xl bg-[var(--edge-surface-1)] border border-[var(--edge-border-subtle)] text-[var(--edge-text-secondary)] hover:text-[#9a7411] dark:hover:text-[#F0D27A] hover:border-[var(--edge-border-gold)] transition-colors"
          >
            <ChevronLeft className="w-4 h-4 rtl:rotate-180" aria-hidden="true" />
          </button>
          <button
            type="button"
            data-testid="carousel-next-btn"
            aria-label={t.subscription.nextPlanLabel}
            onClick={() =>
              handleJumpTo(getNextCarouselIndex(activeIndex, plans.length, 1))
            }
            className="min-w-[44px] min-h-[44px] flex items-center justify-center rounded-xl bg-[var(--edge-surface-1)] border border-[var(--edge-border-subtle)] text-[var(--edge-text-secondary)] hover:text-[#9a7411] dark:hover:text-[#F0D27A] hover:border-[var(--edge-border-gold)] transition-colors"
          >
            <ChevronRight className="w-4 h-4 rtl:rotate-180" aria-hidden="true" />
          </button>
        </div>
      </div>

      {/* Horizontal Floating Snap Track */}
      <div
        ref={trackRef}
        onScroll={handleTrackScroll}
        className="flex gap-3 overflow-x-auto snap-x snap-mandatory edge-no-scrollbar py-2 px-[10%] sm:px-2"
      >
        {plans.map((plan, idx) => {
          const isSelected = idx === activeIndex;
          const isBestValue = plan.code === 'EDGE_12M';
          const planName = locale === 'fa' ? plan.name_fa : plan.name_en;
          const durationText =
            locale === 'fa'
              ? `${formatLocalizedNumber(plan.duration_days, locale)} روز`
              : `${formatLocalizedNumber(plan.duration_days, locale)} days`;
          const oneDeviceText =
            locale === 'fa' ? '۱ دستگاه فعال' : '1 Active Device';
          const ctaText = isRenewal
            ? locale === 'fa'
              ? 'مشاهده و تمدید'
              : 'View & Renew'
            : locale === 'fa'
              ? 'انتخاب و جزئیات'
              : 'Select & Details';

          return (
            <div
              key={plan.code}
              className={`snap-center shrink-0 w-[82%] max-w-[280px] sm:w-[272px] edge-carousel-ring ${
                isSelected ? 'edge-carousel-ring-active scale-[1.01]' : 'opacity-90'
              }`}
            >
              <article
                role="button"
                tabIndex={0}
                aria-label={`${planName} — ${formatUsdcDisplay(plan.price_usd_display)} — ${oneDeviceText}${isBestValue ? ' — Best Value' : ''}`}
                data-testid={`plan-card-${plan.code}`}
                data-plan-card={plan.code}
                data-active={isSelected ? 'true' : 'false'}
                data-best-value={isBestValue ? 'true' : 'false'}
                onClick={() => handleCardSelect(plan, idx)}
                onKeyDown={(event) => handleCardKeyDown(event, plan, idx)}
                className={`edge-carousel-surface ${
                  isBestValue ? 'edge-carousel-surface-best' : ''
                } h-full p-4 flex flex-col justify-between gap-3.5 cursor-pointer select-none focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-[#D4AF37]`}
              >
                {/* Essential Header: Plan Name + Duration + Best Value strictly on EDGE_12M */}
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between gap-2 min-h-[18px]">
                    <span className="text-[11px] font-medium text-[var(--edge-text-secondary)] tabular-nums">
                      {durationText}
                    </span>
                    {isBestValue ? (
                      <span
                        dir="ltr"
                        data-testid="best-value-label"
                        className="inline-flex items-center gap-1 text-[10.5px] font-bold tracking-[0.06em] text-[#9a7411] dark:text-[#F0D27A]"
                      >
                        <Sparkles className="w-3 h-3" aria-hidden="true" />
                        <span>Best Value</span>
                      </span>
                    ) : null}
                  </div>

                  <h3 className="text-base font-semibold text-[var(--edge-text-primary)] truncate">
                    {planName}
                  </h3>
                </div>

                {/* Essential Price & One-Device Policy */}
                <div className="flex items-end justify-between gap-2 pt-2.5 border-t border-[var(--edge-border-subtle)]">
                  <div dir="ltr" className="min-w-0">
                    <div className="text-2xl font-bold font-mono tabular-nums text-[#9a7411] dark:text-[#F0D27A] leading-none">
                      {formatUsdcDisplay(plan.price_usd_display)}
                    </div>
                  </div>
                  <div className="inline-flex items-center gap-1 text-[11px] font-medium text-[#0b6f6a] dark:text-[#55D6C8] shrink-0">
                    <Smartphone className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                    <span>{oneDeviceText}</span>
                  </div>
                </div>

                {/* Visual CTA indicator inside keyboard-accessible article (avoids nested interactive buttons) */}
                <span
                  data-testid={`select-plan-${plan.code}`}
                  aria-hidden="true"
                  className={`w-full min-h-[44px] rounded-xl text-xs font-semibold flex items-center justify-center transition-[background-color,border-color,color,filter] duration-150 ${
                    isSelected || isBestValue
                      ? 'bg-[#D4AF37] text-[#03060B]'
                      : 'bg-[var(--edge-surface-elevated)] text-[var(--edge-text-primary)] border border-[var(--edge-border-strong)]'
                  }`}
                >
                  {ctaText}
                </span>
              </article>
            </div>
          );
        })}
      </div>
    </div>
  );
}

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

/**
 * Standalone SubscriptionCarouselView preserved for backward compatibility
 * with any secondary consumers/tests; powered by the exact same Phase BOT 1.3.B
 * TxHashLookupBar, SubscriptionPlanCarousel, PlanDetailView, and PaymentPageView.
 */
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
  const submittingTxRef = useRef(false);
  const creatingOrderRef = useRef(false);

  const [detailPlan, setDetailPlan] = useState<PlanRecord | null>(null);
  const [checkoutPlan, setCheckoutPlan] = useState<PlanRecord | null>(null);
  const [senderWallet, setSenderWallet] = useState('');
  const [creatingOrder, setCreatingOrder] = useState(false);
  const [activeOrder, setActiveOrder] = useState<OrderRecord | null>(null);
  const [txHash, setTxHash] = useState('');
  const [submittingTx, setSubmittingTx] = useState(false);
  const [checkoutFeedback, setCheckoutFeedback] = useState<{
    kind: CheckoutFeedbackKind;
    text: string;
  } | null>(null);
  const [copiedField, setCopiedField] = useState<string | null>(null);

  const isRenewal = summary.state === 'active' || summary.state === 'expired';

  const handleOpenDetail = (plan: PlanRecord) => {
    setDetailPlan(plan);
    setCheckoutPlan(null);
  };

  const handleContinueToPayment = (plan: PlanRecord) => {
    setDetailPlan(null);
    setCheckoutPlan(plan);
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
    triggerHaptic('light');
  };

  const handleCreateOrder = async (selectedPlan: PlanRecord) => {
    if (creatingOrderRef.current) return;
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
      triggerHaptic('success');
    } catch (err) {
      setCheckoutFeedback({ kind: 'err', text: (err as Error).message });
      triggerHaptic('error');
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
      triggerHaptic(res.dryRunBlocked ? 'selection' : 'success');
    } catch (err) {
      setCheckoutFeedback({ kind: 'err', text: (err as Error).message });
      triggerHaptic('error');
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

  return (
    <div className="space-y-4">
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
            {summary.expiresAt
              ? ` · ${t.home.expiresLabel}: ${formatLocalizedDate(summary.expiresAt, locale)}`
              : ''}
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

      <TxHashLookupBar locale={locale} paymentMode={config?.paymentMode} />

      <SubscriptionPlanCarousel
        locale={locale}
        plans={plans}
        isRenewal={isRenewal}
        pauseAutoAdvance={detailPlan !== null || checkoutPlan !== null}
        onSelectPlan={handleOpenDetail}
      />

      <BottomSheet
        open={detailPlan !== null}
        onClose={() => setDetailPlan(null)}
        title={
          detailPlan
            ? locale === 'fa'
              ? `جزئیات ${detailPlan.name_fa}`
              : `${detailPlan.name_en} Details`
            : ''
        }
        closeLabel={t.common.close}
        dataTestId="modal-plan-detail"
      >
        {detailPlan ? (
          <PlanDetailView
            locale={locale}
            plan={detailPlan}
            isRenewal={isRenewal}
            onContinueToPayment={handleContinueToPayment}
            onBack={() => setDetailPlan(null)}
          />
        ) : null}
      </BottomSheet>

      <BottomSheet
        open={checkoutPlan !== null}
        onClose={() => setCheckoutPlan(null)}
        title={
          checkoutPlan
            ? `${t.subscription.checkoutTitle} · ${
                locale === 'fa' ? checkoutPlan.name_fa : checkoutPlan.name_en
              }`
            : t.subscription.checkoutTitle
        }
        closeLabel={t.common.close}
        dataTestId="modal-checkout"
      >
        {checkoutPlan ? (
          <PaymentPageView
            locale={locale}
            plan={checkoutPlan}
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
            onBackToDetail={() => {
              const target = checkoutPlan;
              setCheckoutPlan(null);
              setDetailPlan(target);
            }}
          />
        ) : null}
      </BottomSheet>
    </div>
  );
}
