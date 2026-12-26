import {
  ArrowLeft,
  Check,
  CreditCard,
  Headphones,
  ShieldCheck,
  Smartphone,
  Sparkles,
} from 'lucide-react';
import { FIXED_PLANS } from '../../../shared/constants';
import type { PlanRecord } from '../../../shared/types';
import { APPROVED_NETWORK_TOKEN_LABEL } from './paymentDestination';
import {
  formatLocalizedNumber,
  formatUsdcDisplay,
  type AppLocale,
} from '../../i18n/locale';
import { ActionButton } from '../ui';

export interface PlanDetailViewProps {
  locale: AppLocale;
  plan: PlanRecord;
  isRenewal: boolean;
  onContinueToPayment: (plan: PlanRecord) => void;
  onBack: () => void;
  onOpenSupport?: () => void;
}

function getPlanDescription(plan: PlanRecord, locale: AppLocale): string {
  if (locale === 'fa') {
    switch (plan.code) {
      case 'EDGE_1M':
        return 'گزینه منعطف برای شروع و بررسی تمام امکانات حرفه‌ای روی یک دستگاه فعال.';
      case 'EDGE_3M':
        return 'تعادل مناسب میان هزینه و مدت دسترسی سه‌ماهه برای استفاده مداوم.';
      case 'EDGE_6M':
        return 'انتخاب کاربردی شش‌ماهه با صرفه‌جویی قابل توجه نسبت به خرید ماهانه.';
      case 'EDGE_12M':
        return 'به‌صرفه‌ترین پلن سالانه با بیشترین تخفیف و پایداری کامل در طول سال.';
      default:
        return 'دسترسی کامل به امکانات حرفه‌ای EDGE روی یک دستگاه فعال.';
    }
  }
  switch (plan.code) {
    case 'EDGE_1M':
      return 'Flexible entry option to explore every PRO feature on one active device.';
    case 'EDGE_3M':
      return 'Balanced three-month access designed for steady day-to-day usage.';
    case 'EDGE_6M':
      return 'Practical six-month plan with meaningful savings over monthly billing.';
    case 'EDGE_12M':
      return 'Highest annual value with maximum savings and uninterrupted access.';
    default:
      return 'Full access to EDGE PRO features on one active device.';
  }
}

/**
 * Dedicated compact mobile Plan Detail view.
 * Strictly displays USD pricing (zero local currency conversion) and enforces
 * the one-active-device UI policy with support-only device switching.
 */
export function PlanDetailView({
  locale,
  plan,
  isRenewal,
  onContinueToPayment,
  onBack,
  onOpenSupport,
}: PlanDetailViewProps) {
  const isBestValue = plan.code === 'EDGE_12M';
  const spec = FIXED_PLANS.find((item) => item.code === plan.code);
  const planName = locale === 'fa' ? plan.name_fa : plan.name_en;
  const durationText =
    locale === 'fa'
      ? `${formatLocalizedNumber(plan.duration_days, locale)} روز`
      : `${formatLocalizedNumber(plan.duration_days, locale)} days`;
  const oneDeviceLabel =
    locale === 'fa' ? '۱ دستگاه فعال' : '1 Active Device';

  const features =
    locale === 'fa'
      ? [
          {
            icon: ShieldCheck,
            tone: 'text-[#9a7411] dark:text-[#D4AF37]',
            text: 'لایسنس امضاشده RSA-2048 با اصالت‌سنجی رمزنگاری',
          },
          {
            icon: Smartphone,
            tone: 'text-[#0e8a83] dark:text-[#55D6C8]',
            text: 'ظرفیت دقیق: ۱ دستگاه فعال در هر اشتراک',
          },
          {
            icon: CreditCard,
            tone: 'text-[#0e8a83] dark:text-[#55D6C8]',
            text: `تسویه مستقیم روی شبکه ${APPROVED_NETWORK_TOKEN_LABEL}`,
          },
          {
            icon: Check,
            tone: 'text-[#0e8a83] dark:text-[#55D6C8]',
            text: `دسترسی کامل ${durationText} بدون محدودیت امکانات PRO`,
          },
        ]
      : [
          {
            icon: ShieldCheck,
            tone: 'text-[#9a7411] dark:text-[#D4AF37]',
            text: 'RSA-2048 cryptographically signed license',
          },
          {
            icon: Smartphone,
            tone: 'text-[#0e8a83] dark:text-[#55D6C8]',
            text: 'Strict allowance: 1 Active Device per subscription',
          },
          {
            icon: CreditCard,
            tone: 'text-[#0e8a83] dark:text-[#55D6C8]',
            text: `Direct settlement via ${APPROVED_NETWORK_TOKEN_LABEL}`,
          },
          {
            icon: Check,
            tone: 'text-[#0e8a83] dark:text-[#55D6C8]',
            text: `Full ${durationText} access to all PRO capabilities`,
          },
        ];

  return (
    <div data-testid="plan-detail-view" className="space-y-4">
      {/* Compact Hero Summary Card */}
      <div
        className={`rounded-2xl p-4 sm:p-5 border space-y-3 ${
          isBestValue
            ? 'edge-carousel-surface-best border-[var(--edge-border-gold)]'
            : 'bg-[var(--edge-surface-2)] border-[var(--edge-border-subtle)]'
        }`}
      >
        <div className="flex items-start justify-between gap-3">
          <div className="space-y-1 min-w-0">
            {isBestValue ? (
              <div
                dir="ltr"
                data-testid="detail-best-value-label"
                className="inline-flex items-center gap-1 text-[11px] font-bold tracking-[0.08em] text-[#9a7411] dark:text-[#F0D27A]"
              >
                <Sparkles className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Best Value</span>
              </div>
            ) : null}
            <h3 className="text-lg font-bold text-[var(--edge-text-primary)] truncate">
              {planName}
            </h3>
            <p className="text-xs text-[var(--edge-text-secondary)] tabular-nums">
              {durationText}
              <span className="mx-1.5 text-[var(--edge-text-muted)]">·</span>
              <span className="text-[#0b6f6a] dark:text-[#55D6C8] font-medium">
                {oneDeviceLabel}
              </span>
            </p>
          </div>

          <div className="text-end shrink-0" dir="ltr">
            <div
              data-testid="detail-plan-price"
              className="text-2xl font-bold font-mono tabular-nums text-[#9a7411] dark:text-[#F0D27A]"
            >
              {formatUsdcDisplay(plan.price_usd_display)}
            </div>
            {spec && spec.savingsPercent > 0 ? (
              <div className="text-[11px] font-medium text-[#0b6f6a] dark:text-[#55D6C8] tabular-nums">
                {locale === 'fa'
                  ? `${formatLocalizedNumber(spec.savingsPercent, locale)}% صرفه‌جویی`
                  : `Save ${formatLocalizedNumber(spec.savingsPercent, locale)}%`}
              </div>
            ) : null}
          </div>
        </div>

        <p className="text-xs sm:text-sm text-[var(--edge-text-secondary)] leading-relaxed pt-2 border-t border-[var(--edge-border-subtle)]">
          {getPlanDescription(plan, locale)}
        </p>
      </div>

      {/* PRO Features */}
      <div className="space-y-2.5">
        <div className="text-xs font-semibold text-[var(--edge-text-secondary)] px-0.5">
          {locale === 'fa' ? 'امکانات پلن PRO' : 'Included PRO Features'}
        </div>
        <ul className="rounded-2xl bg-[var(--edge-surface-2)] border border-[var(--edge-border-subtle)] divide-y divide-[var(--edge-border-subtle)]">
          {features.map((feat) => {
            const Icon = feat.icon;
            return (
              <li
                key={feat.text}
                className="flex items-center gap-2.5 px-3.5 py-2.5 text-xs text-[var(--edge-text-primary)]"
              >
                <Icon className={`w-4 h-4 shrink-0 ${feat.tone}`} aria-hidden="true" />
                <span className="leading-snug">{feat.text}</span>
              </li>
            );
          })}
        </ul>
      </div>

      {/* One-Device Policy & Support-Only Switch Notice */}
      <div className="rounded-xl bg-[var(--edge-surface-2)] border border-[var(--edge-border-subtle)] px-3.5 py-2.5 flex items-start justify-between gap-3">
        <div className="flex items-start gap-2 min-w-0">
          <Headphones
            className="w-4 h-4 text-[#D4AF37] shrink-0 mt-0.5"
            aria-hidden="true"
          />
          <p className="text-[11px] sm:text-xs text-[var(--edge-text-secondary)] leading-relaxed">
            {locale === 'fa'
              ? 'هر اشتراک فقط روی ۱ دستگاه فعال است. تعویض دستگاه فقط از طریق پشتیبانی انجام می‌شود.'
              : 'Each subscription is limited to 1 Active Device. Device switching is handled through official support only.'}
          </p>
        </div>
        {onOpenSupport ? (
          <button
            type="button"
            onClick={onOpenSupport}
            className="text-[11px] font-medium text-[#9a7411] dark:text-[#F0D27A] hover:underline whitespace-nowrap shrink-0 min-h-[44px] min-w-[44px] px-2 inline-flex items-center justify-center"
          >
            {locale === 'fa' ? 'پشتیبانی' : 'Support'}
          </button>
        ) : null}
      </div>

      {/* Actions */}
      <div className="pt-1 flex flex-col gap-2">
        <ActionButton
          variant="primary"
          fullWidth
          data-testid="plan-detail-continue-btn"
          onClick={() => onContinueToPayment(plan)}
        >
          {isRenewal
            ? locale === 'fa'
              ? 'ادامه به پرداخت و تمدید'
              : 'Continue to Payment & Renew'
            : locale === 'fa'
              ? 'ادامه به پرداخت'
              : 'Continue to Payment'}
        </ActionButton>
        <ActionButton
          variant="ghost"
          size="sm"
          fullWidth
          leadingIcon={<ArrowLeft className="w-3.5 h-3.5 rtl:rotate-180" />}
          onClick={onBack}
        >
          {locale === 'fa' ? 'بازگشت به پلن‌ها' : 'Back to Plans'}
        </ActionButton>
      </div>
    </div>
  );
}
