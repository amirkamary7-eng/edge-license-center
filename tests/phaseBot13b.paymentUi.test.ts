import QRCode from 'qrcode';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { FIXED_PLANS, PAYMENT_NETWORK } from '../src/shared/constants';
import type { OrderRecord } from '../src/shared/types';
import { getShellDictionary } from '../src/client/i18n/dictionaries';
import { getAuthoritativeFallbackPlans } from '../src/client/utils/accountData';
import {
  APPROVED_NETWORK_TOKEN_LABEL,
  APPROVED_UI_DESTINATION_WALLET,
  evaluateOrderExpiry,
  resolveOrderPaymentDestination,
} from '../src/client/components/subscription/paymentDestination';
import { PaymentPageView } from '../src/client/components/subscription/PaymentPageView';
import { TxHashLookupBar } from '../src/client/components/subscription/TxHashLookupBar';

const EXPECTED_WALLET = '0xae723f7ef891c540fa21a3a2e297f9ac38a9b587';
const OLD_BACKEND_WALLET = '0xf5fdefb5b02be3b7e16df37859dca111526bcc05';
const USDC_CONTRACT = '0x3c499c542cef5e3811e1192ce70d8cc03d5c3359';

function makeOrder(overrides?: Partial<OrderRecord>): OrderRecord {
  const futureIso = new Date(Date.now() + 30 * 60 * 1000).toISOString();
  return {
    id: 101,
    order_code: 'EDGE-TEST-101',
    user_id: 7,
    plan_id: 4,
    plan_code: 'EDGE_12M',
    expected_amount_usdc_micro: 16_990_000,
    payable_amount_usdc_micro: 16_990_123,
    expected_amount_usd: '16.99',
    network: 'Polygon PoS',
    token_contract: USDC_CONTRACT,
    destination_wallet: EXPECTED_WALLET,
    status: 'pending_payment',
    expires_at: futureIso,
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
    ...overrides,
  };
}

function renderPayment(activeOrder: OrderRecord | null, locale: 'fa' | 'en' = 'fa') {
  const plans = getAuthoritativeFallbackPlans();
  const plan = plans.find((p) => p.code === 'EDGE_12M') ?? plans[0];
  return renderToStaticMarkup(
    React.createElement(PaymentPageView, {
      locale,
      plan,
      config: {
        brandName: 'EDGE LICENSE CENTER',
        brandOwner: 'AMIRBTC',
        botHandle: '@EDGE_LicenceBot',
        phase: 'PHASE_0_BOOTSTRAP',
        paymentMode: 'DRY_RUN',
        licenseMode: 'DRY_RUN',
        network: {
          name: PAYMENT_NETWORK.name,
          chainId: PAYMENT_NETWORK.chainId,
          currencySymbol: PAYMENT_NETWORK.currencySymbol,
          tokenStandard: PAYMENT_NETWORK.tokenStandard,
          usdcContractAddress: USDC_CONTRACT,
          destinationWalletAddress: OLD_BACKEND_WALLET,
          minConfirmations: 30,
        },
        plans,
      },
      activeOrder,
      senderWallet: '',
      onSenderWalletChange: () => {},
      creatingOrder: false,
      onCreateOrder: async () => {},
      txHash: '0x' + 'a'.repeat(64),
      onTxHashChange: () => {},
      submittingTx: false,
      onSubmitTx: async () => {},
      checkoutFeedback: null,
      copiedField: null,
      onCopy: async () => {},
      isRenewal: false,
    })
  );
}

describe('Phase BOT 1.3.B — Wallet QR, Contract Removal, Pre-Order Gating & Expiry Safety', () => {
  it('1. Single UI destination wallet matches the exact approved owner address', () => {
    expect(APPROVED_UI_DESTINATION_WALLET).toBe(EXPECTED_WALLET);
    expect(APPROVED_UI_DESTINATION_WALLET).not.toBe(OLD_BACKEND_WALLET);
  });

  it('2. QR generator encodes strictly the exact approved destination wallet', () => {
    const qr = QRCode.create(APPROVED_UI_DESTINATION_WALLET, {
      errorCorrectionLevel: 'M',
    });
    const decoder = new TextDecoder();
    const decoded = qr.segments
      .map((seg) =>
        typeof seg.data === 'string'
          ? seg.data
          : decoder.decode(seg.data as Uint8Array)
      )
      .join('');
    expect(decoded).toBe(EXPECTED_WALLET);
  });

  it('3. Resolver returns no_order without activeOrder, verified on match, mismatch on discrepancy', () => {
    expect(resolveOrderPaymentDestination(null)).toEqual({
      status: 'no_order',
      displayAddress: null,
      qrValue: null,
      mismatchAddress: null,
    });

    expect(resolveOrderPaymentDestination(makeOrder())).toEqual({
      status: 'verified',
      displayAddress: EXPECTED_WALLET,
      qrValue: EXPECTED_WALLET,
      mismatchAddress: null,
    });

    expect(
      resolveOrderPaymentDestination(
        makeOrder({ destination_wallet: EXPECTED_WALLET.toUpperCase().replace('0X', '0x') })
      ).status
    ).toBe('verified');

    const mismatch = resolveOrderPaymentDestination(
      makeOrder({ destination_wallet: OLD_BACKEND_WALLET })
    );
    expect(mismatch.status).toBe('mismatch');
    expect(mismatch.displayAddress).toBeNull();
    expect(mismatch.qrValue).toBeNull();
    expect(mismatch.mismatchAddress).toBe(OLD_BACKEND_WALLET);
  });

  it('4. Hides payable address and QR before a real order exists and never shows Contract', () => {
    const html = renderPayment(null, 'fa');
    expect(html).toContain('data-testid="payment-order-required-notice"');
    expect(html).toContain('برای دریافت آدرس پرداخت و QR ابتدا باید سفارش معتبر ایجاد شود.');
    expect(html).not.toContain('data-testid="payment-destination-section"');
    expect(html).not.toContain('data-testid="wallet-qr-container"');
    expect(html).not.toContain(EXPECTED_WALLET);
    expect(html).not.toContain(OLD_BACKEND_WALLET);
    expect(html).not.toContain(USDC_CONTRACT);
    expect(html).toContain(APPROVED_NETWORK_TOKEN_LABEL);
  });

  it('5. Halts payment and hides QR/copyable address on order wallet mismatch', () => {
    const html = renderPayment(makeOrder({ destination_wallet: OLD_BACKEND_WALLET }), 'fa');
    expect(html).toContain('data-testid="payment-wallet-mismatch-error"');
    expect(html).not.toContain('data-testid="payment-destination-section"');
    expect(html).not.toContain('data-testid="wallet-qr-container"');
    expect(html).not.toContain('data-testid="payment-copy-wallet-btn"');
    expect(html).not.toContain(USDC_CONTRACT);
    expect(html).toMatch(/data-testid="payment-tx-submit-btn"[^>]*disabled=""|disabled=""[^>]*data-testid="payment-tx-submit-btn"/);
  });

  it('6. Renders verified wallet & QR and removes Contract on matching active order', () => {
    const html = renderPayment(makeOrder({ destination_wallet: EXPECTED_WALLET }), 'fa');
    expect(html).toContain('data-testid="payment-destination-section"');
    expect(html).toContain(`data-testid="payment-destination-wallet"`);
    expect(html).toContain(EXPECTED_WALLET);
    expect(html).toContain('data-testid="wallet-qr-container"');
    expect(html).not.toContain(OLD_BACKEND_WALLET);
    expect(html).not.toContain(USDC_CONTRACT);
    expect(html).toContain(APPROVED_NETWORK_TOKEN_LABEL);
  });

  it('7. Blocks TX submission and displays clear expiry notice when order is expired', () => {
    const pastIso = new Date(Date.now() - 60_000).toISOString();
    expect(evaluateOrderExpiry(makeOrder({ expires_at: pastIso }), Date.now()).isExpired).toBe(true);
    const html = renderPayment(makeOrder({ expires_at: pastIso }), 'fa');
    expect(html).toContain('data-testid="payment-order-expired-notice"');
    expect(html).toMatch(/data-testid="payment-tx-input"[^>]*disabled=""|disabled=""[^>]*data-testid="payment-tx-input"/);
    expect(html).toMatch(/data-testid="payment-tx-submit-btn"[^>]*disabled=""|disabled=""[^>]*data-testid="payment-tx-submit-btn"/);
  });

  it('8. Uses honest non-success DRY_RUN copy in FA and EN and disables lookup submit in DRY_RUN', () => {
    expect(getShellDictionary('fa').subscription.txSuccessDryRun).toBe(
      'درخواست در حالت آزمایشی ثبت شد. این عملیات به معنی تأیید تراکنش در شبکه بلاکچین یا فعال‌سازی اشتراک نیست.'
    );
    expect(getShellDictionary('en').subscription.txSuccessDryRun).toBe(
      'Request recorded in DRY_RUN mode. This does not mean the transaction was verified on-chain or the subscription was activated.'
    );

    const lookupHtml = renderToStaticMarkup(
      React.createElement(TxHashLookupBar, { locale: 'fa', paymentMode: 'DRY_RUN' })
    );
    expect(lookupHtml).toMatch(/data-testid="tx-lookup-submit"[^>]*disabled=""|disabled=""[^>]*data-testid="tx-lookup-submit"/);
  });

  it('9. Preserves frozen backend constants untouched', () => {
    expect(FIXED_PLANS.find((p) => p.code === 'EDGE_12M')?.priceUsd).toBe(16.99);
    expect(PAYMENT_NETWORK.usdcContractAddress.toLowerCase()).toBe(USDC_CONTRACT);
  });
});
