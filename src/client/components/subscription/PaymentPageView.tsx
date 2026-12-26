import {
  AlertTriangle,
  ArrowLeft,
  Check,
  Clock,
  Copy,
  ShieldAlert,
  ShieldCheck,
} from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import type { OrderRecord, PlanRecord } from '../../../shared/types';
import type { PublicConfigResponse } from '../../api';
import { getShellDictionary } from '../../i18n/dictionaries';
import {
  formatLocalizedNumber,
  formatUsdcDisplay,
  type AppLocale,
} from '../../i18n/locale';
import { ActionButton } from '../ui';
import {
  APPROVED_NETWORK_TOKEN_LABEL,
  APPROVED_UI_DESTINATION_WALLET,
  evaluateOrderExpiry,
  resolveOrderPaymentDestination,
} from './paymentDestination';
import { WalletQrCode } from './WalletQrCode';

export type CheckoutFeedbackKind = 'ok' | 'info' | 'err';

export interface PaymentPageViewProps {
  locale: AppLocale;
  plan: PlanRecord;
  config: PublicConfigResponse | null;
  activeOrder: OrderRecord | null;
  senderWallet: string;
  onSenderWalletChange: (next: string) => void;
  creatingOrder: boolean;
  onCreateOrder: (plan: PlanRecord) => Promise<void>;
  txHash: string;
  onTxHashChange: (next: string) => void;
  submittingTx: boolean;
  onSubmitTx: (event: FormEvent) => Promise<void>;
  checkoutFeedback: { kind: CheckoutFeedbackKind; text: string } | null;
  copiedField: string | null;
  onCopy: (field: string, value: string) => Promise<void>;
  isRenewal: boolean;
  onBackToDetail?: () => void;
}

function formatRemainingCountdown(msLeft: number): string {
  const totalSeconds = Math.max(0, Math.floor(msLeft / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  const pad = (value: number) => String(value).padStart(2, '0');
  if (hours > 0) {
    return `${pad(hours)}:${pad(minutes)}:${pad(seconds)}`;
  }
  return `${pad(minutes)}:${pad(seconds)}`;
}

function feedbackToneClass(kind: CheckoutFeedbackKind): string {
  if (kind === 'ok') {
    return 'text-[#0b6f6a] dark:text-[#55D6C8]';
  }
  if (kind === 'info') {
    return 'rounded-xl bg-[#EAB308]/10 border border-[#EAB308]/30 px-3.5 py-2.5 text-[var(--edge-warning)]';
  }
  return 'text-[#b91c1c] dark:text-[#F07178]';
}

/**
 * Dedicated compact mobile Payment Page view (Phase BOT 1.3.B hardened):
 * - Single UI source of truth for destination wallet & QR (`APPROVED_UI_DESTINATION_WALLET`).
 * - NEVER renders destination wallet or QR before a real active order exists.
 * - Halts payment, hides QR & copyable address, and surfaces a clear error if activeOrder
 *   returns a mismatched or invalid destination wallet.
 * - Never displays USDC smart-contract address inside payment UI (shows `Polygon PoS — USDC`).
 * - Disables & guards TX Hash submission when order is expired, mismatched, or missing.
 */
export function PaymentPageView({
  locale,
  plan,
  config,
  activeOrder,
  senderWallet,
  onSenderWalletChange,
  creatingOrder,
  onCreateOrder,
  txHash,
  onTxHashChange,
  submittingTx,
  onSubmitTx,
  checkoutFeedback,
  copiedField,
  onCopy,
  isRenewal,
  onBackToDetail,
}: PaymentPageViewProps) {
  const t = getShellDictionary(locale);
  const planName = locale === 'fa' ? plan.name_fa : plan.name_en;
  const isLive = config?.paymentMode === 'LIVE';

  const destination = resolveOrderPaymentDestination(activeOrder);

  const exactPayable = activeOrder
    ? (
        (activeOrder.payable_amount_usdc_micro ??
          activeOrder.expected_amount_usdc_micro) / 1_000_000
      ).toFixed(6)
    : null;

  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const expiry = evaluateOrderExpiry(activeOrder, nowMs);

  useEffect(() => {
    if (!expiry.hasRealExpiry) return;
    setNowMs(Date.now());
    const timer = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [expiry.hasRealExpiry, expiry.expiresAtMs]);

  const txSubmissionBlocked =
    !activeOrder ||
    destination.status !== 'verified' ||
    expiry.isExpired ||
    expiry.isInvalidExpiry;

  const handleGuardedSubmit = (event: FormEvent) => {
    event.preventDefault();
    const latestExpiry = evaluateOrderExpiry(activeOrder, Date.now());
    if (
      !activeOrder ||
      destination.status !== 'verified' ||
      latestExpiry.isExpired ||
      latestExpiry.isInvalidExpiry ||
      !txHash.trim() ||
      submittingTx
    ) {
      return;
    }
    void onSubmitTx(event);
  };

  const durationText =
    locale === 'fa'
      ? `${formatLocalizedNumber(plan.duration_days, locale)} روز`
      : `${formatLocalizedNumber(plan.duration_days, locale)} days`;
  const oneDeviceLabel =
    locale === 'fa' ? '۱ دستگاه فعال' : '1 Active Device';

  return (
    <div data-testid="payment-page-view" className="space-y-4">
      {/* Compact Selected Plan Summary */}
      <div className="rounded-2xl bg-[var(--edge-surface-2)] border border-[var(--edge-border-subtle)] p-3.5 flex items-center justify-between gap-3">
        <div className="min-w-0 space-y-0.5">
          <div className="text-sm font-semibold text-[var(--edge-text-primary)] truncate">
            {planName}
          </div>
          <div className="text-[11px] text-[var(--edge-text-secondary)] tabular-nums">
            {durationText}
            <span className="mx-1.5 text-[var(--edge-text-muted)]">·</span>
            <span className="text-[#0b6f6a] dark:text-[#55D6C8] font-medium">
              {oneDeviceLabel}
            </span>
          </div>
        </div>
        <div className="text-end shrink-0" dir="ltr">
          <div className="text-lg font-bold font-mono tabular-nums text-[#9a7411] dark:text-[#F0D27A]">
            {formatUsdcDisplay(plan.price_usd_display)}
          </div>
          <div
            data-testid="payment-network-label"
            className="text-[10px] font-medium text-[var(--edge-text-muted)]"
          >
            {APPROVED_NETWORK_TOKEN_LABEL}
          </div>
        </div>
      </div>

      {/* Honest Dry-Run / Non-Live Verification Notice */}
      {!isLive ? (
        <div
          data-testid="payment-dry-run-notice"
          className="rounded-xl bg-[#EAB308]/10 border border-[#EAB308]/30 px-3.5 py-2.5 flex items-start gap-2 text-[11px] leading-relaxed text-[var(--edge-warning)]"
        >
          <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
          <span>
            {locale === 'fa'
              ? 'حالت آزمایشی (DRY_RUN) فعال است: ثبت سفارش یا ارسال هش تراکنش هیچ تسویه واقعی یا تأیید آن‌چین انجام نمی‌دهد.'
              : 'Dry-run mode is active: creating an order or submitting a TX hash does not perform live on-chain verification or settlement.'}
          </span>
        </div>
      ) : null}

      {/* Real Order Facts (ONLY when real backend order exists) */}
      {activeOrder ? (
        <div className="rounded-2xl bg-[var(--edge-surface-2)] border border-[var(--edge-border-gold)] p-3.5 space-y-2 text-xs">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[var(--edge-text-secondary)]">
              {locale === 'fa' ? 'شناسه سفارش' : 'Order ID'}
            </span>
            <button
              type="button"
              onClick={() => void onCopy('orderCode', activeOrder.order_code)}
              className="min-h-[44px] min-w-[44px] px-1 inline-flex items-center justify-end gap-1.5 font-mono font-semibold text-[var(--edge-text-primary)] hover:text-[#9a7411] dark:hover:text-[#F0D27A]"
              dir="ltr"
            >
              <span data-testid="payment-order-code">{activeOrder.order_code}</span>
              {copiedField === 'orderCode' ? (
                <Check className="w-3.5 h-3.5 text-[#20B2AA]" aria-hidden="true" />
              ) : (
                <Copy className="w-3.5 h-3.5 text-[var(--edge-text-muted)]" aria-hidden="true" />
              )}
            </button>
          </div>

          <div className="flex items-center justify-between gap-2 pt-1 border-t border-[var(--edge-border-subtle)]">
            <span className="text-[var(--edge-text-secondary)]">
              {t.subscription.exactPayableLabel}
            </span>
            <button
              type="button"
              onClick={() => exactPayable && void onCopy('amount', exactPayable)}
              className="min-h-[44px] min-w-[44px] px-1 inline-flex items-center justify-end gap-1.5 font-mono font-bold text-[#9a7411] dark:text-[#F0D27A]"
              dir="ltr"
            >
              <span data-testid="payment-exact-usdc">{exactPayable} USDC</span>
              {copiedField === 'amount' ? (
                <Check className="w-3.5 h-3.5 text-[#20B2AA]" aria-hidden="true" />
              ) : (
                <Copy className="w-3.5 h-3.5" aria-hidden="true" />
              )}
            </button>
          </div>

          <div className="flex items-center justify-between gap-2 pt-2 border-t border-[var(--edge-border-subtle)]">
            <span className="text-[var(--edge-text-secondary)]">
              {locale === 'fa' ? 'شبکه و توکن' : 'Network & Token'}
            </span>
            <span dir="ltr" className="font-mono font-medium text-[#0b6f6a] dark:text-[#55D6C8]">
              {APPROVED_NETWORK_TOKEN_LABEL}
            </span>
          </div>

          {expiry.hasRealExpiry && expiry.remainingMs !== null ? (
            <div className="flex items-center justify-between gap-2 pt-2 border-t border-[var(--edge-border-subtle)]">
              <span className="inline-flex items-center gap-1.5 text-[var(--edge-text-secondary)]">
                <Clock className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                <span>{locale === 'fa' ? 'زمان باقی‌مانده' : 'Time Remaining'}</span>
              </span>
              <span
                dir="ltr"
                data-testid="payment-countdown"
                data-expired={expiry.isExpired ? 'true' : 'false'}
                className={`font-mono font-semibold tabular-nums ${
                  expiry.isExpired
                    ? 'text-[#b91c1c] dark:text-[#F07178]'
                    : 'text-[#0b6f6a] dark:text-[#55D6C8]'
                }`}
              >
                {expiry.isExpired
                  ? locale === 'fa'
                    ? 'منقضی شده'
                    : 'Expired'
                  : formatRemainingCountdown(expiry.remainingMs)}
              </span>
            </div>
          ) : null}
        </div>
      ) : (
        <div
          data-testid="payment-order-required-notice"
          className="rounded-2xl bg-[var(--edge-surface-2)] border border-[var(--edge-border-subtle)] p-4 flex items-start gap-2.5 text-xs leading-relaxed text-[var(--edge-text-secondary)]"
        >
          <AlertTriangle className="w-4 h-4 text-[#D4AF37] shrink-0 mt-0.5" aria-hidden="true" />
          <span>
            {locale === 'fa'
              ? 'برای دریافت آدرس پرداخت و QR ابتدا باید سفارش معتبر ایجاد شود.'
              : 'A valid order must be created first to receive the payment address and QR code.'}
          </span>
        </div>
      )}

      {/* Order Destination Mismatch Halt Error (NEVER hide discrepancy, NEVER show QR/copyable address) */}
      {destination.status === 'mismatch' ? (
        <div
          role="alert"
          data-testid="payment-wallet-mismatch-error"
          className="rounded-2xl bg-[#EF4444]/10 border border-[#EF4444]/40 p-4 space-y-2 text-xs leading-relaxed text-[#b91c1c] dark:text-[#F07178]"
        >
          <div className="flex items-start gap-2 font-semibold">
            <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
            <span>
              {locale === 'fa'
                ? 'پرداخت متوقف شد: مغایرت در آدرس کیف پول مقصد سفارش'
                : 'Payment halted: order destination wallet mismatch'}
            </span>
          </div>
          <p className="text-[11px] text-[var(--edge-text-secondary)]">
            {locale === 'fa'
              ? 'آدرس مقصد بازگشتی از سفارش با آدرس تأییدشده مالک پروژه مطابقت ندارد. برای جلوگیری از خطا، QR و آدرس قابل پرداخت مخفی شده و ارسال هش تراکنش مسدود است. لطفاً با پشتیبانی تماس بگیرید.'
              : 'The destination wallet returned by this order does not match the project owner’s approved address. QR code and payable address are hidden and TX submission is blocked. Please contact support.'}
          </p>
          <div className="pt-1 text-[10.5px] font-mono text-[var(--edge-text-muted)] space-y-1">
            <div>
              {locale === 'fa' ? 'آدرس تأییدشده:' : 'Approved:'}{' '}
              <span dir="ltr" className="break-all select-all">
                {APPROVED_UI_DESTINATION_WALLET}
              </span>
            </div>
            <div>
              {locale === 'fa' ? 'مقدار دریافتی از سفارش:' : 'Order value:'}{' '}
              <span dir="ltr" className="break-all">
                {destination.mismatchAddress || (locale === 'fa' ? '(خالی)' : '(empty)')}
              </span>
            </div>
          </div>
        </div>
      ) : null}

      {/* Verified Destination Wallet + Real Scannable QR Code (STRICTLY AFTER ORDER + ADDRESS MATCH) */}
      {destination.status === 'verified' ? (
        <div
          data-testid="payment-destination-section"
          className="rounded-2xl bg-[var(--edge-surface-2)] border border-[var(--edge-border-subtle)] p-4 space-y-3"
        >
          <div className="flex flex-col items-center gap-2.5">
            <WalletQrCode address={destination.qrValue} locale={locale} size={160} />
            <p className="text-[11px] text-[var(--edge-text-muted)] text-center">
              {locale === 'fa'
                ? `فقط واریز روی شبکه ${APPROVED_NETWORK_TOKEN_LABEL}`
                : `Send only via ${APPROVED_NETWORK_TOKEN_LABEL}`}
            </p>
          </div>

          <div className="space-y-1.5 pt-2 border-t border-[var(--edge-border-subtle)]">
            <div className="flex items-center justify-between gap-2 text-[11px]">
              <span className="text-[var(--edge-text-secondary)]">
                {t.subscription.destinationWalletLabel}
              </span>
              <button
                type="button"
                data-testid="payment-copy-wallet-btn"
                onClick={() => void onCopy('wallet', destination.displayAddress)}
                className="min-h-[44px] min-w-[44px] px-2 inline-flex items-center justify-end gap-1 text-[#9a7411] dark:text-[#F0D27A] font-medium hover:underline"
              >
                {copiedField === 'wallet' ? (
                  <>
                    <Check className="w-3.5 h-3.5 text-[#20B2AA]" aria-hidden="true" />
                    <span>{t.common.copied}</span>
                  </>
                ) : (
                  <>
                    <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>{t.common.copy}</span>
                  </>
                )}
              </button>
            </div>
            <code
              dir="ltr"
              data-testid="payment-destination-wallet"
              className="block p-2.5 rounded-xl bg-[var(--edge-bg-canvas)] border border-[var(--edge-border-subtle)] font-mono text-[11px] break-all text-[var(--edge-text-primary)]"
            >
              {destination.displayAddress}
            </code>
          </div>
        </div>
      ) : null}

      {/* Expiry / Invalid Expiry Alert */}
      {activeOrder && (expiry.isExpired || expiry.isInvalidExpiry) ? (
        <div
          role="alert"
          data-testid="payment-order-expired-notice"
          className="rounded-xl bg-[#EF4444]/10 border border-[#EF4444]/35 px-3.5 py-2.5 flex items-start gap-2 text-[11px] leading-relaxed text-[#b91c1c] dark:text-[#F07178]"
        >
          <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
          <span>
            {expiry.isExpired
              ? locale === 'fa'
                ? 'مهلت این سفارش به پایان رسیده است. ارسال هش تراکنش برای سفارش منقضی‌شده امکان‌پذیر نیست؛ لطفاً سفارش جدید ایجاد کنید.'
                : 'This order has expired. Submitting a transaction hash for an expired order is disabled. Please create a new order.'
              : locale === 'fa'
                ? 'زمان انقضای سفارش معتبر نیست. ارسال هش تراکنش متوقف شده است.'
                : 'Order expiration timestamp is invalid. Transaction submission is disabled.'}
          </span>
        </div>
      ) : null}

      {/* Step A: Create Order OR Step B: Submit TX Hash */}
      {!activeOrder ? (
        <div className="space-y-3">
          <div className="space-y-1.5">
            <label
              htmlFor="portalCheckoutSenderWallet"
              className="block text-xs font-medium text-[var(--edge-text-primary)]"
            >
              {t.subscription.senderWalletLabel}
            </label>
            <input
              id="portalCheckoutSenderWallet"
              type="text"
              dir="ltr"
              value={senderWallet}
              onChange={(event) => onSenderWalletChange(event.target.value)}
              placeholder={t.subscription.senderWalletPlaceholder}
              className="w-full min-h-[44px] px-3.5 py-2 rounded-xl bg-[var(--edge-bg-canvas)] border border-[var(--edge-border-strong)] focus:border-[#D4AF37] focus:outline-none text-xs font-mono text-[var(--edge-text-primary)]"
            />
            <p className="text-[11px] text-[var(--edge-text-muted)] leading-relaxed">
              {isLive
                ? t.subscription.walletHintRequired
                : t.subscription.walletHintOptional}
            </p>
          </div>

          {checkoutFeedback ? (
            <p
              role={checkoutFeedback.kind === 'err' ? 'alert' : 'status'}
              data-testid="payment-feedback"
              data-feedback-kind={checkoutFeedback.kind}
              className={`text-xs leading-relaxed ${feedbackToneClass(checkoutFeedback.kind)}`}
            >
              {checkoutFeedback.text}
            </p>
          ) : null}

          <ActionButton
            variant="primary"
            fullWidth
            loading={creatingOrder}
            data-testid="create-order-btn"
            onClick={() => void onCreateOrder(plan)}
          >
            {isRenewal
              ? locale === 'fa'
                ? 'ایجاد سفارش تمدید'
                : 'Create Renewal Order'
              : locale === 'fa'
                ? 'ایجاد سفارش پرداخت'
                : 'Create Payment Order'}
          </ActionButton>
        </div>
      ) : (
        <form onSubmit={handleGuardedSubmit} className="space-y-3">
          <div className="space-y-1.5">
            <label
              htmlFor="portalCheckoutTxHash"
              className="block text-xs font-medium text-[var(--edge-text-primary)]"
            >
              {t.subscription.txHashLabel}
            </label>
            <input
              id="portalCheckoutTxHash"
              type="text"
              dir="ltr"
              required
              disabled={txSubmissionBlocked}
              value={txHash}
              onChange={(event) => onTxHashChange(event.target.value)}
              placeholder={t.subscription.txHashPlaceholder}
              data-testid="payment-tx-input"
              className="w-full min-h-[44px] px-3.5 py-2 rounded-xl bg-[var(--edge-bg-canvas)] border border-[var(--edge-border-strong)] focus:border-[#D4AF37] focus:outline-none text-xs font-mono text-[var(--edge-text-primary)] disabled:opacity-50 disabled:cursor-not-allowed"
            />
          </div>

          {checkoutFeedback ? (
            <p
              role={checkoutFeedback.kind === 'err' ? 'alert' : 'status'}
              data-testid="payment-feedback"
              data-feedback-kind={checkoutFeedback.kind}
              className={`text-xs leading-relaxed ${feedbackToneClass(checkoutFeedback.kind)}`}
            >
              {checkoutFeedback.text}
            </p>
          ) : null}

          <ActionButton
            type="submit"
            variant="primary"
            fullWidth
            loading={submittingTx}
            disabled={txSubmissionBlocked || !txHash.trim()}
            data-testid="payment-tx-submit-btn"
          >
            {submittingTx ? t.subscription.txSubmitting : t.subscription.submitTxCta}
          </ActionButton>
        </form>
      )}

      {/* Subtle Policy Footer + Optional Back to Detail */}
      <div className="pt-1 space-y-2">
        <div className="flex items-center justify-center gap-1.5 text-[11px] text-[var(--edge-text-muted)] text-center">
          <ShieldCheck className="w-3.5 h-3.5 text-[#D4AF37] shrink-0" aria-hidden="true" />
          <span>
            {locale === 'fa'
              ? '۱ دستگاه فعال · تعویض دستگاه فقط از طریق پشتیبانی'
              : '1 Active Device · Switching via official support only'}
          </span>
        </div>

        {onBackToDetail ? (
          <ActionButton
            variant="ghost"
            size="sm"
            fullWidth
            leadingIcon={<ArrowLeft className="w-3.5 h-3.5 rtl:rotate-180" />}
            onClick={onBackToDetail}
          >
            {locale === 'fa' ? 'بازگشت به جزئیات پلن' : 'Back to Plan Details'}
          </ActionButton>
        ) : null}
      </div>
    </div>
  );
}
