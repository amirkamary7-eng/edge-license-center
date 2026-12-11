import { Check, Copy, ReceiptText, Search } from 'lucide-react';
import { useState } from 'react';
import type { OrderRecord, PaymentRecord } from '../../shared/types';
import { apiClient, type PublicConfigResponse } from '../api';
import { getShellDictionary } from '../i18n/dictionaries';
import { formatLocalizedDate, type AppLocale } from '../i18n/locale';
import { triggerHaptic } from '../telegram/webAppBridge';
import { ActionButton, BottomSheet, StateBlock, StatusIndicator, SurfaceCard } from './ui';

export interface OrdersHistoryViewProps {
  locale: AppLocale;
  config: PublicConfigResponse | null;
  orders: OrderRecord[];
  payments: PaymentRecord[];
  initialOrderCode?: string;
  onRefreshData: () => Promise<void>;
}

function formatMicroUsdc(micro: number): string {
  return (micro / 1_000_000).toFixed(6);
}

export function OrdersHistoryView({
  locale,
  config,
  orders,
  payments,
  initialOrderCode,
  onRefreshData,
}: OrdersHistoryViewProps) {
  const t = getShellDictionary(locale);
  const [query, setQuery] = useState('');
  const [activeOrderCode, setActiveOrderCode] = useState<string | null>(
    initialOrderCode ?? null
  );
  const [txHash, setTxHash] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [feedback, setFeedback] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const q = query.trim().toLowerCase();
  const filteredOrders = orders.filter(
    (o) =>
      !q ||
      o.order_code.toLowerCase().includes(q) ||
      o.status.toLowerCase().includes(q) ||
      (o.plan_code ?? '').toLowerCase().includes(q)
  );
  const filteredPayments = payments.filter(
    (p) =>
      !q ||
      p.tx_hash.toLowerCase().includes(q) ||
      (p.order_code ?? '').toLowerCase().includes(q) ||
      p.status.toLowerCase().includes(q)
  );

  const selectedOrder =
    orders.find((o) => o.order_code === activeOrderCode) ?? null;

  const copyText = async (key: string, val: string) => {
    try {
      await navigator.clipboard.writeText(val);
      setCopiedKey(key);
      setTimeout(() => setCopiedKey(null), 1500);
    } catch {
      setCopiedKey(null);
    }
  };

  const handleSubmitTx = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!selectedOrder || !txHash.trim()) return;
    setFeedback(null);
    setSubmitting(true);
    try {
      const res = await apiClient.submitTx(selectedOrder.order_code, txHash.trim());
      setTxHash('');
      await onRefreshData();
      setFeedback({
        kind: 'ok',
        text: res.dryRunBlocked
          ? t.subscription.txSuccessDryRun
          : t.subscription.txSuccessLive,
      });
      triggerHaptic('success');
    } catch (err) {
      setFeedback({ kind: 'err', text: (err as Error).message });
      triggerHaptic('error');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="space-y-5">
      <div className="space-y-1">
        <h2 className="text-lg font-semibold text-[var(--edge-text-primary)]">{t.orders.title}</h2>
        <p className="text-sm text-[var(--edge-text-secondary)]">{t.orders.subtitle}</p>
      </div>

      <div className="relative">
        <Search
          className="w-4 h-4 text-[var(--edge-text-muted)] absolute top-1/2 -translate-y-1/2 start-3.5 pointer-events-none"
          aria-hidden="true"
        />
        <input
          type="text"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={t.orders.searchPlaceholder}
          className="w-full min-h-[44px] ps-10 pe-3.5 rounded-xl bg-[var(--edge-surface-1)] border border-[var(--edge-border-subtle)] focus:border-[var(--edge-gold-solid)] focus:outline-none text-xs text-[var(--edge-text-primary)]"
        />
      </div>

      {/* Orders Cards (Mobile-First) */}
      <section className="space-y-2.5">
        <h3 className="text-xs font-semibold text-[var(--edge-text-secondary)] px-1">
          {t.orders.ordersHeading}
        </h3>
        {filteredOrders.length === 0 ? (
          <StateBlock
            kind="empty"
            icon={<ReceiptText className="w-5 h-5 text-[var(--edge-gold)]" />}
            title={t.orders.ordersHeading}
            description={t.orders.emptyOrders}
          />
        ) : (
          <div className="space-y-2.5">
            {filteredOrders.map((order) => (
              <SurfaceCard key={order.id} variant="default" className="space-y-2.5">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div dir="ltr" className="text-xs font-mono font-semibold text-[var(--edge-text-primary)]">
                      {order.order_code}
                    </div>
                    <div className="text-sm font-medium text-[var(--edge-text-primary)] mt-0.5">
                      {locale === 'fa'
                        ? order.plan_name_fa ?? order.plan_code
                        : order.plan_name_en ?? order.plan_code}
                    </div>
                  </div>
                  <div className="text-end shrink-0">
                    <div dir="ltr" className="text-sm font-mono font-bold text-[var(--edge-gold)]">
                      ${order.expected_amount_usd}
                    </div>
                    <div dir="ltr" className="text-[11px] font-mono text-[var(--edge-turquoise)]">
                      {order.status}
                    </div>
                  </div>
                </div>

                <div className="flex items-center justify-between gap-2 pt-2 border-t border-[var(--edge-border-subtle)] text-xs">
                  <span className="text-[var(--edge-text-muted)] tabular-nums">
                    {formatLocalizedDate(order.created_at, locale)}
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      setFeedback(null);
                      setActiveOrderCode(order.order_code);
                    }}
                    className="text-[var(--edge-gold)] hover:underline font-medium"
                  >
                    {t.orders.submitTxAction}
                  </button>
                </div>
              </SurfaceCard>
            ))}
          </div>
        )}
      </section>

      {/* Submitted Payments Cards */}
      <section className="space-y-2.5">
        <h3 className="text-xs font-semibold text-[var(--edge-text-secondary)] px-1">
          {t.orders.paymentsHeading}
        </h3>
        {filteredPayments.length === 0 ? (
          <SurfaceCard variant="default" className="text-xs text-[var(--edge-text-secondary)]">
            {t.orders.emptyPayments}
          </SurfaceCard>
        ) : (
          <div className="space-y-2.5">
            {filteredPayments.map((pay) => (
              <SurfaceCard key={pay.id} variant="default" className="space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <span dir="ltr" className="text-xs font-mono text-[var(--edge-text-primary)]">
                    {pay.order_code ?? `#${pay.order_id}`}
                  </span>
                  <StatusIndicator
                    tone={pay.status === 'confirmed' ? 'turquoise' : 'gold'}
                    label={pay.status}
                  />
                </div>
                <div className="flex items-center justify-between gap-2 text-xs">
                  <code dir="ltr" className="font-mono text-[var(--edge-text-secondary)] truncate">
                    {pay.tx_hash.slice(0, 12)}...{pay.tx_hash.slice(-8)}
                  </code>
                  <span dir="ltr" className="font-mono tabular-nums text-[var(--edge-gold)]">
                    ${(pay.amount_usdc_micro / 1_000_000).toFixed(2)} USDC
                  </span>
                </div>
              </SurfaceCard>
            ))}
          </div>
        )}
      </section>

      {/* Order Checkout & TxID Sheet */}
      <BottomSheet
        open={Boolean(selectedOrder)}
        onClose={() => setActiveOrderCode(null)}
        title={selectedOrder ? `${t.subscription.checkoutTitle} · ${selectedOrder.order_code}` : ''}
        closeLabel={t.common.close}
      >
        {selectedOrder ? (
          <form onSubmit={handleSubmitTx} className="space-y-4">
            <div className="rounded-xl bg-[var(--edge-surface-2)] border border-[var(--edge-border-gold)] p-3.5 space-y-2 text-xs">
              <div className="flex items-center justify-between">
                <span className="text-[var(--edge-text-secondary)]">
                  {t.subscription.exactPayableLabel}
                </span>
                <button
                  type="button"
                  onClick={() =>
                    void copyText(
                      'amount',
                      formatMicroUsdc(
                        selectedOrder.payable_amount_usdc_micro ??
                          selectedOrder.expected_amount_usdc_micro
                      )
                    )
                  }
                  className="inline-flex items-center gap-1 font-mono font-bold text-[var(--edge-gold)]"
                  dir="ltr"
                >
                  <span>
                    {formatMicroUsdc(
                      selectedOrder.payable_amount_usdc_micro ??
                        selectedOrder.expected_amount_usdc_micro
                    )}{' '}
                    USDC
                  </span>
                  {copiedKey === 'amount' ? (
                    <Check className="w-3.5 h-3.5 text-[var(--edge-turquoise)]" />
                  ) : (
                    <Copy className="w-3.5 h-3.5" />
                  )}
                </button>
              </div>
              <div className="space-y-1">
                <div className="flex items-center justify-between">
                  <span className="text-[var(--edge-text-secondary)]">
                    {t.subscription.destinationWalletLabel}
                  </span>
                  <button
                    type="button"
                    onClick={() => void copyText('dest', selectedOrder.destination_wallet)}
                    className="text-[var(--edge-gold)]"
                  >
                    {copiedKey === 'dest' ? t.common.copied : t.common.copy}
                  </button>
                </div>
                <code dir="ltr" className="block font-mono text-[11px] break-all">
                  {selectedOrder.destination_wallet}
                </code>
              </div>
              {config?.network.usdcContractAddress ? (
                <div className="text-[11px] text-[var(--edge-text-muted)] font-mono break-all" dir="ltr">
                  USDC: {config.network.usdcContractAddress}
                </div>
              ) : null}
            </div>

            <div className="space-y-1.5">
              <label
                htmlFor="orderSheetTxHash"
                className="block text-xs font-medium text-[var(--edge-text-primary)]"
              >
                {t.subscription.txHashLabel}
              </label>
              <input
                id="orderSheetTxHash"
                type="text"
                dir="ltr"
                required
                value={txHash}
                onChange={(e) => setTxHash(e.target.value)}
                placeholder={t.subscription.txHashPlaceholder}
                className="w-full min-h-[44px] px-3.5 py-2 rounded-xl bg-[var(--edge-bg-canvas)] border border-[var(--edge-border-strong)] focus:border-[var(--edge-gold-solid)] focus:outline-none text-xs font-mono text-[var(--edge-text-primary)]"
              />
            </div>

            {feedback ? (
              <p
                role="status"
                className={`text-xs ${
                  feedback.kind === 'ok'
                    ? 'text-[var(--edge-turquoise)]'
                    : 'text-[var(--edge-danger-text)]'
                }`}
              >
                {feedback.text}
              </p>
            ) : null}

            <ActionButton
              type="submit"
              variant="primary"
              fullWidth
              loading={submitting}
              disabled={!txHash.trim()}
            >
              {submitting ? t.subscription.txSubmitting : t.subscription.submitTxCta}
            </ActionButton>
          </form>
        ) : null}
      </BottomSheet>
    </div>
  );
}
