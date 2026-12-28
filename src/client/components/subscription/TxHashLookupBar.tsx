import { Activity, Info, Search } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import type { AppLocale } from '../../i18n/locale';

export interface TxHashLookupBarProps {
  locale: AppLocale;
  paymentMode?: string;
}

const TX_HASH_RE = /^0x[a-fA-F0-9]{64}$/;

/**
 * Premium transaction-entry surface. This component validates hash syntax only;
 * actual payment verification and license issuance remain in the authenticated order flow.
 */
export function TxHashLookupBar({ locale, paymentMode }: TxHashLookupBarProps) {
  const [txInput, setTxInput] = useState('');
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const isLive = paymentMode === 'LIVE';
  const trimmed = txInput.trim();
  const isValidSyntax = trimmed.length > 0 && TX_HASH_RE.test(trimmed);

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (!trimmed) {
      setStatusMessage(
        locale === 'fa'
          ? 'ابتدا هش تراکنش Polygon PoS را وارد کنید.'
          : 'Enter your Polygon PoS transaction hash first.'
      );
      return;
    }
    if (!TX_HASH_RE.test(trimmed)) {
      setStatusMessage(
        locale === 'fa'
          ? 'ساختار هش نامعتبر است؛ باید 0x به‌همراه ۶۴ رقم هگز باشد.'
          : 'Invalid hash format; expected 0x followed by 64 hexadecimal characters.'
      );
      return;
    }
    setStatusMessage(
      locale === 'fa'
        ? 'قالب هش معتبر است. برای ثبت و بررسی واقعی، ابتدا پلن را انتخاب و سفارش فعال را از بخش پرداخت تکمیل کنید.'
        : 'Hash format is valid. For actual submission and verification, select a plan and continue through its active checkout.'
    );
  };

  return (
    <section
      aria-label={locale === 'fa' ? 'ثبت و پیگیری تراکنش' : 'Transaction entry and tracking'}
      data-testid="tx-hash-lookup-bar"
      data-payment-mode={isLive ? 'live' : 'inactive'}
      className="relative overflow-hidden rounded-[1.35rem] border border-[var(--edge-border-gold)] bg-[var(--edge-surface-1)] p-3.5 sm:p-4 shadow-[0_18px_42px_-30px_rgba(212,175,55,0.45)]"
    >
      <div
        aria-hidden="true"
        className="pointer-events-none absolute -top-14 end-[-2rem] h-36 w-36 rounded-full bg-[#D4AF37]/[0.08] blur-3xl"
      />
      <div className="relative space-y-3">
        <div className="flex items-center justify-between gap-3">
          <div className="flex min-w-0 items-center gap-2.5">
            <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-[var(--edge-border-gold)] bg-[#D4AF37]/[0.08] text-[#A7831E] dark:text-[#F0D27A]">
              <Activity className="h-4 w-4" aria-hidden="true" />
            </span>
            <div className="min-w-0">
              <h2 className="text-sm font-semibold text-[var(--edge-text-primary)]">
                {locale === 'fa' ? 'ورود هش تراکنش' : 'Transaction hash'}
              </h2>
              <p className="mt-0.5 text-[10px] sm:text-[11px] text-[var(--edge-text-muted)]">
                {locale === 'fa' ? 'پرداخت Native USDC · شبکه Polygon PoS' : 'Native USDC · Polygon PoS network'}
              </p>
            </div>
          </div>
          <span className="inline-flex shrink-0 items-center gap-1 rounded-full border border-[var(--edge-border-turquoise)] bg-[var(--edge-turquoise)]/[0.07] px-2 py-1 text-[9px] font-semibold text-[var(--edge-turquoise-light)]">
            <Activity className="h-3 w-3" aria-hidden="true" />
            {locale === 'fa' ? 'POLYGON' : 'POLYGON'}
          </span>
        </div>

        <form onSubmit={handleSubmit} className="flex flex-col gap-2 sm:flex-row sm:items-center">
          <div className="relative min-w-0 flex-1">
            <Search
              className="absolute start-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--edge-text-muted)]"
              aria-hidden="true"
            />
            <input
              type="text"
              dir={trimmed.length > 0 ? 'ltr' : locale === 'fa' ? 'rtl' : 'ltr'}
              value={txInput}
              onChange={(event) => {
                setTxInput(event.target.value);
                if (statusMessage) setStatusMessage(null);
              }}
              spellCheck={false}
              autoComplete="off"
              aria-label={locale === 'fa' ? 'هش تراکنش Polygon PoS' : 'Polygon PoS transaction hash'}
              placeholder={locale === 'fa' ? 'هش تراکنش 0x را وارد کنید' : 'Paste transaction hash (0x…)'}
              data-testid="tx-lookup-input"
              className="min-h-[46px] w-full rounded-xl border border-[var(--edge-border-strong)] bg-[var(--edge-bg-canvas)] pe-3 ps-9 text-xs font-mono text-[var(--edge-text-primary)] placeholder:text-[var(--edge-text-muted)] transition-colors focus:border-[#D4AF37] focus:outline-none"
            />
          </div>
          <button
            type="submit"
            disabled={!isLive}
            data-testid="tx-lookup-submit"
            className="inline-flex min-h-[46px] shrink-0 items-center justify-center gap-2 rounded-xl border border-[var(--edge-border-gold)] bg-[#D4AF37] px-4 text-xs font-bold text-[#03060B] transition-[filter,transform,opacity] hover:brightness-105 active:scale-[0.98] disabled:opacity-50 disabled:cursor-not-allowed disabled:bg-[var(--edge-surface-2)] disabled:text-[var(--edge-text-muted)] disabled:border-[var(--edge-border-subtle)]"
          >
            <Search className="h-3.5 w-3.5" aria-hidden="true" />
            {locale === 'fa' ? 'بررسی قالب' : 'Check format'}
          </button>
        </form>

        <div
          className="flex items-start gap-2 rounded-xl border border-[var(--edge-border-subtle)] bg-[var(--edge-surface-2)]/70 px-3 py-2 text-[10px] leading-relaxed text-[var(--edge-text-secondary)] sm:text-[11px]"
          role="status"
          aria-live="polite"
        >
          <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#D4AF37]" aria-hidden="true" />
          <span data-testid="tx-lookup-status">
            {statusMessage
              ? statusMessage
              : trimmed.length > 0 && !isValidSyntax
                ? locale === 'fa'
                  ? 'ساختار هش نامعتبر است؛ 0x و ۶۴ رقم هگز لازم است.'
                  : 'Invalid hash format; 0x and 64 hexadecimal characters are required.'
                : !isLive
                  ? locale === 'fa'
                    ? 'بررسی زنده شبکه هنوز فعال نیست. پس از انتخاب پلن، ثبت هش و پیگیری پرداخت از مسیر سفارش انجام می‌شود.'
                    : 'Live network verification is not enabled. After selecting a plan, submit and track payment through its order checkout.'
                  : locale === 'fa'
                    ? 'هش را وارد کنید؛ بررسی واقعی پس از ثبت در سفارش فعال انجام می‌شود.'
                    : 'Enter the hash; actual verification runs after submission to an active order.'}
          </span>
        </div>
      </div>
    </section>
  );
}
