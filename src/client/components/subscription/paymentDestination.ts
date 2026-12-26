import type { OrderRecord } from '../../../shared/types';

/**
 * Single authoritative UI-only destination wallet address approved by the project owner
 * (Phase BOT 1.3.B). Never mutate backend/shared/cloud constants from UI modules.
 */
export const APPROVED_UI_DESTINATION_WALLET =
  '0xae723f7ef891c540fa21a3a2e297f9ac38a9b587' as const;

export const APPROVED_NETWORK_TOKEN_LABEL = 'Polygon PoS — USDC' as const;

export const EVM_ADDRESS_RE = /^0x[a-fA-F0-9]{40}$/;
export const TX_HASH_RE = /^0x[a-fA-F0-9]{64}$/;

export function normalizeEvmAddress(value: string | null | undefined): string {
  return (value ?? '').trim().toLowerCase();
}

export type OrderDestinationResolution =
  | {
      status: 'no_order';
      displayAddress: null;
      qrValue: null;
      mismatchAddress: null;
    }
  | {
      status: 'verified';
      displayAddress: typeof APPROVED_UI_DESTINATION_WALLET;
      qrValue: typeof APPROVED_UI_DESTINATION_WALLET;
      mismatchAddress: null;
    }
  | {
      status: 'mismatch';
      displayAddress: null;
      qrValue: null;
      mismatchAddress: string;
    };

/**
 * Single UI resolver feeding both the displayed destination wallet text and the QR code.
 * - Without a real active order: returns `no_order` (no payable address, no QR).
 * - If activeOrder provides a missing, malformed, or different address: returns `mismatch`
 *   (halts payment, hides QR and usable address, exposes raw mismatch for honest warning).
 * - Only when activeOrder.destination_wallet matches `APPROVED_UI_DESTINATION_WALLET`
 *   (case-insensitive): returns `verified` with the exact single canonical source string.
 */
export function resolveOrderPaymentDestination(
  activeOrder: OrderRecord | null | undefined
): OrderDestinationResolution {
  if (!activeOrder) {
    return {
      status: 'no_order',
      displayAddress: null,
      qrValue: null,
      mismatchAddress: null,
    };
  }

  const raw = (activeOrder.destination_wallet ?? '').trim();
  if (!EVM_ADDRESS_RE.test(raw)) {
    return {
      status: 'mismatch',
      displayAddress: null,
      qrValue: null,
      mismatchAddress: raw,
    };
  }

  if (normalizeEvmAddress(raw) !== normalizeEvmAddress(APPROVED_UI_DESTINATION_WALLET)) {
    return {
      status: 'mismatch',
      displayAddress: null,
      qrValue: null,
      mismatchAddress: raw,
    };
  }

  return {
    status: 'verified',
    displayAddress: APPROVED_UI_DESTINATION_WALLET,
    qrValue: APPROVED_UI_DESTINATION_WALLET,
    mismatchAddress: null,
  };
}

export interface OrderExpiryState {
  hasRealExpiry: boolean;
  expiresAtMs: number;
  remainingMs: number | null;
  isExpired: boolean;
  isInvalidExpiry: boolean;
}

export function evaluateOrderExpiry(
  activeOrder: OrderRecord | null | undefined,
  nowMs: number
): OrderExpiryState {
  if (!activeOrder || !activeOrder.expires_at) {
    return {
      hasRealExpiry: false,
      expiresAtMs: Number.NaN,
      remainingMs: null,
      isExpired: false,
      isInvalidExpiry: Boolean(activeOrder && !activeOrder.expires_at),
    };
  }

  const expiresAtMs = Date.parse(activeOrder.expires_at);
  if (!Number.isFinite(expiresAtMs)) {
    return {
      hasRealExpiry: false,
      expiresAtMs: Number.NaN,
      remainingMs: null,
      isExpired: false,
      isInvalidExpiry: true,
    };
  }

  const remainingMs = expiresAtMs - nowMs;
  return {
    hasRealExpiry: true,
    expiresAtMs,
    remainingMs,
    isExpired: remainingMs <= 0,
    isInvalidExpiry: false,
  };
}
