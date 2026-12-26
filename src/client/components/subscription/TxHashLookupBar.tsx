import { Info, Search } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import type { AppLocale } from '../../i18n/locale';

export interface TxHashLookupBarProps {
  locale: AppLocale;
  paymentMode?: string;
}

const TX_HASH_RE = /^0x[a-fA-F0-9]{64}$/;

/**
 * Compact, low-height TX Hash check bar placed directly above subscription plans.
 * Strictly honest: never simulates or claims on-chain Polygon PoS verification when
 * live verification is inactive (`paymentMode !== 'LIVE'`) or no public lookup API exists.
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
          ? 'ابتدا هش تراکنش Polygon PoS (با 0x) را وارد کنید.'
          : 'Enter a Polygon PoS transaction hash starting with 0x.'
      );
      return;
    }
    if (!TX_HASH_RE.test(trimmed)) {
      setStatusMessage(
        locale === 'fa'
          ? 'ساختار هش نامعتبر است (باید با 0x شروع و ۶۶ کاراکتر هگز باشد).'
          : 'Invalid hash format (expected 0x followed by 64 hex characters).'
      );
      return;
    }
    if (!isLive) {
      setStatusMessage(
        locale === 'fa'
          ? 'بررسی زنده روی شبکه Polygon PoS هنوز متصل نیست؛ هیچ تأیید آن‌چینی انجام نشده است.'
          : 'Live Polygon PoS verification is not connected yet; no on-chain check was performed.'
      );
      return;
    }
    setStatusMessage(
      locale === 'fa'
        ? 'ساختار هش معتبر است؛ برای ثبت و بررسی تراکنش، از صفحه پرداخت سفارش فعال خود اقدام کنید.'
        : 'Hash format looks valid; submit it inside your active order payment view for verification.'
    );
  };

  return (
    <section
      aria-label={locale === 'fa' ? 'بررسی تراکنش' : 'Transaction check'}
      data-testid="tx-hash-lookup-bar"
      className="edge-floating-bar rounded-2xl p-2.5 sm:px-3.5 sm:py-2.5"
    >
      <form
        onSubmit={handleSubmit}
        className="flex flex-col sm:flex-row sm:items-center gap-2"
      >
        <div className="relative flex-1 min-w-0">
          <Search
            className="w-4 h-4 text-[var(--edge-text-muted)] absolute top-1/2 -translate-y-1/2 start-3 pointer-events-none"
            aria-hidden="true"
          />
          <input
            type="text"
            dir="ltr"
            value={txInput}
            onChange={(event) => {
              setTxInput(event.target.value);
              if (statusMessage) setStatusMessage(null);
            }}
            spellCheck={false}
            autoComplete="off"
            aria-label={
              locale === 'fa' ? 'هش تراکنش Polygon PoS' : 'Polygon PoS TX Hash'
            }
            placeholder={
              locale === 'fa'
                ? 'هش تراکنش (0x...)'
                : 'Transaction hash (0x...)'
            }
            data-testid="tx-lookup-input"
            className="w-full min-h-[44px] ps-9 pe-3 rounded-xl bg-[var(--edge-bg-canvas)] border border-[var(--edge-border-subtle)] focus:border-[#D4AF37] focus:outline-none text-xs font-mono text-[var(--edge-text-primary)] placeholder:text-[var(--edge-text-muted)]"
          />
        </div>

        <button
          type="submit"
          disabled={!isLive}
          data-testid="tx-lookup-submit"
          className="min-h-[44px] px-4 rounded-xl text-xs font-semibold whitespace-nowrap shrink-0 border transition-[background-color,border-color,color,opacity] duration-150 bg-[#121C2B] text-[#F0D27A] border-[var(--edge-border-gold)] hover:bg-[#19263a] disabled:opacity-50 disabled:cursor-not-allowed disabled:bg-[var(--edge-surface-2)] disabled:text-[var(--edge-text-muted)] disabled:border-[var(--edge-border-subtle)]"
        >
          {locale === 'fa' ? 'بررسی تراکنش' : 'Verify TX'}
        </button>
      </form>

      <div className="mt-1.5 px-1 flex items-start gap-1.5 text-[11px] leading-snug text-[var(--edge-text-muted)]">
        <Info className="w-3.5 h-3.5 shrink-0 mt-0.5 text-[#D4AF37]/80" aria-hidden="true" />
        <span data-testid="tx-lookup-status">
          {statusMessage
            ? statusMessage
            : trimmed.length > 0 && !isValidSyntax
              ? locale === 'fa'
                ? 'ساختار هش نامعتبر است (باید با 0x شروع و ۶۶ کاراکتر هگز باشد).'
                : 'Invalid hash format (expected 0x followed by 64 hex characters).'
              : !isLive
                ? locale === 'fa'
                  ? 'بررسی آنلاین روی Polygon PoS هنوز فعال نیست (حالت آزمایشی).'
                  : 'Live Polygon PoS lookup is not active yet (dry-run mode).'
                : isValidSyntax
                  ? locale === 'fa'
                    ? 'قالب هش معتبر است؛ برای ثبت آن از صفحه پرداخت سفارش فعال اقدام کنید.'
                    : 'Hash format is valid; submit it inside your active order payment view.'
                  : locale === 'fa'
                    ? 'برای پیگیری تراکنش ثبت‌شده، هش ۶۶ کاراکتری 0x را وارد کنید.'
                    : 'Enter a 66-character 0x hash to check your recorded transfer.'}
        </span>
      </div>
    </section>
  );
}
