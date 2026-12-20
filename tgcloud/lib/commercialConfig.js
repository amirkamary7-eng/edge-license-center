/**
 * EDGE LICENSE CENTER by AMIRBTC (@EDGE_LicenceBot)
 * Canonical Commercial Payment Configuration (`tgcloud/lib/commercialConfig.js`)
 * Phase 57.2.2 — DRY_RUN Only / Owner-Gated Verification
 *
 * Security & Governance Invariants:
 * - Official Polygon PoS Native USDC receiving wallet approved by owner is stored
 *   ONLY in `PENDING_OWNER_VERIFICATION` status until independent owner verification
 *   is recorded in a subsequent phase.
 * - NO live payable Production orders may be issued while status is
 *   `PENDING_OWNER_VERIFICATION` or `DISABLED`, and `LIVE` payment mode is
 *   unconditionally disabled in Phase 57.2.2.
 * - Mutations are strictly fail-closed and guarded by `expectedConfigVersion` CAS.
 */

export const COMMERCIAL_CONFIG_KV_KEY = 'config:commercial_payment';

export const COMMERCIAL_NETWORK = 'Polygon PoS';
export const COMMERCIAL_NETWORK_KEY = 'polygon_pos';
export const COMMERCIAL_CHAIN_ID = 137;
export const COMMERCIAL_CURRENCY_SYMBOL = 'USDC';
export const COMMERCIAL_TOKEN_STANDARD = 'ERC-20 (Native USDC)';
export const COMMERCIAL_TOKEN_CONTRACT = '0x3c499c542cef5e3811e1192ce70d8cc03d5c3359';
export const COMMERCIAL_TOKEN_DECIMALS = 6;
export const COMMERCIAL_ORDER_EXPIRY_MINUTES = 45;
export const COMMERCIAL_MIN_CONFIRMATIONS = 30;
export const COMMERCIAL_DEFAULT_PAYMENT_MODE = 'DRY_RUN';
export const COMMERCIAL_LIVE_PAYMENTS_ENABLED = false;

/**
 * Owner-approved official Polygon PoS Native USDC receiving wallet (Phase 57.2.1).
 * Stored exclusively with status `PENDING_OWNER_VERIFICATION` in Phase 57.2.2.
 * Local unit tests MUST use synthetic wallet addresses rather than this address.
 */
export const OWNER_APPROVED_RECEIVER_WALLET = '0xae723f7ef891c540fa21a3a2e297f9ac38a9b587';

export const COMMERCIAL_CONFIG_STATUSES = Object.freeze({
  PENDING_OWNER_VERIFICATION: 'PENDING_OWNER_VERIFICATION',
  ACTIVE_DRY_RUN: 'ACTIVE_DRY_RUN',
  ACTIVE_LIVE: 'ACTIVE_LIVE',
  DISABLED: 'DISABLED',
});

const VALID_CONFIG_STATUS_SET = new Set(Object.values(COMMERCIAL_CONFIG_STATUSES));

const ALLOWED_CONFIG_KEYS = new Set([
  'configVersion',
  'chainId',
  'network',
  'tokenContract',
  'tokenDecimals',
  'receiverWallet',
  'status',
  'updatedAt',
  'updatedByTelegramId',
]);

const EVM_ADDRESS_REGEX = /^0x[0-9a-f]{40}$/;
const ZERO_EVM_ADDRESS = '0x0000000000000000000000000000000000000000';
const TELEGRAM_ID_REGEX = /^\d{4,20}$/;

/**
 * Canonical fixed commercial plans (matching server-authoritative pricing).
 * Used ONLY for idempotent seeding/bootstrap without altering legacy migrations.
 */
export const CANONICAL_FIXED_PLANS = Object.freeze([
  Object.freeze({
    code: 'EDGE_1M',
    nameEn: '1 Month Access',
    nameFa: 'اشتراک ۱ ماهه',
    durationMonths: 1,
    durationDays: 30,
    priceUsdcMicro: 1_990_000,
    priceUsdDisplay: '1.99',
    maxDevices: 1,
    isActive: 1,
    sortOrder: 1,
  }),
  Object.freeze({
    code: 'EDGE_3M',
    nameEn: '3 Months Access',
    nameFa: 'اشتراک ۳ ماهه',
    durationMonths: 3,
    durationDays: 90,
    priceUsdcMicro: 4_990_000,
    priceUsdDisplay: '4.99',
    maxDevices: 1,
    isActive: 1,
    sortOrder: 2,
  }),
  Object.freeze({
    code: 'EDGE_6M',
    nameEn: '6 Months Access',
    nameFa: 'اشتراک ۶ ماهه',
    durationMonths: 6,
    durationDays: 180,
    priceUsdcMicro: 8_990_000,
    priceUsdDisplay: '8.99',
    maxDevices: 2,
    isActive: 1,
    sortOrder: 3,
  }),
  Object.freeze({
    code: 'EDGE_12M',
    nameEn: '12 Months Access',
    nameFa: 'اشتراک ۱۲ ماهه',
    durationMonths: 12,
    durationDays: 365,
    priceUsdcMicro: 16_990_000,
    priceUsdDisplay: '16.99',
    maxDevices: 2,
    isActive: 1,
    sortOrder: 4,
  }),
]);

export function normalizeEvmAddress(raw) {
  if (typeof raw !== 'string') {
    return null;
  }
  const normalized = raw.trim().toLowerCase();
  if (!EVM_ADDRESS_REGEX.test(normalized) || normalized === ZERO_EVM_ADDRESS) {
    return null;
  }
  return normalized;
}

/**
 * Builds the canonical initial configuration record storing the owner-approved
 * Polygon PoS wallet in `PENDING_OWNER_VERIFICATION` status (non-payable).
 */
export function buildDefaultPendingCommercialConfig(updatedByTelegramId, nowIso) {
  const actor = String(updatedByTelegramId ?? '').trim();
  if (!TELEGRAM_ID_REGEX.test(actor)) {
    throw new TypeError('updatedByTelegramId must be a valid 4..20 digit numeric string.');
  }
  const timestamp =
    typeof nowIso === 'string' && Number.isFinite(Date.parse(nowIso))
      ? new Date(Date.parse(nowIso)).toISOString()
      : new Date().toISOString();

  return Object.freeze({
    configVersion: 1,
    chainId: COMMERCIAL_CHAIN_ID,
    network: COMMERCIAL_NETWORK,
    tokenContract: COMMERCIAL_TOKEN_CONTRACT,
    tokenDecimals: COMMERCIAL_TOKEN_DECIMALS,
    receiverWallet: OWNER_APPROVED_RECEIVER_WALLET,
    status: COMMERCIAL_CONFIG_STATUSES.PENDING_OWNER_VERIFICATION,
    updatedAt: timestamp,
    updatedByTelegramId: actor,
  });
}

/**
 * Strict validator for commercial payment configuration records.
 * Rejects unknown fields, malformed/zero addresses, non-Polygon chains,
 * non-Native-USDC contracts, wrong decimals, and invalid version/status values.
 */
export function validateCommercialPaymentConfig(rawConfig) {
  if (!rawConfig || typeof rawConfig !== 'object' || Array.isArray(rawConfig)) {
    return {
      ok: false,
      code: 'CONFIG_MISSING_OR_INVALID',
      reason: 'CONFIG_NOT_A_PLAIN_OBJECT',
    };
  }

  for (const key of Object.keys(rawConfig)) {
    if (!ALLOWED_CONFIG_KEYS.has(key)) {
      return {
        ok: false,
        code: 'CONFIG_UNEXPECTED_FIELD',
        reason: `UNEXPECTED_FIELD:${key}`,
      };
    }
  }

  if (!Number.isInteger(rawConfig.configVersion) || rawConfig.configVersion < 1) {
    return {
      ok: false,
      code: 'CONFIG_INVALID_VERSION',
      reason: 'CONFIG_VERSION_MUST_BE_POSITIVE_INTEGER',
    };
  }

  if (rawConfig.chainId !== COMMERCIAL_CHAIN_ID) {
    return {
      ok: false,
      code: 'CONFIG_INVALID_CHAIN_ID',
      reason: 'ONLY_POLYGON_POS_CHAIN_137_ALLOWED',
    };
  }

  if (rawConfig.network !== COMMERCIAL_NETWORK) {
    return {
      ok: false,
      code: 'CONFIG_INVALID_NETWORK',
      reason: 'NETWORK_MUST_BE_POLYGON_POS',
    };
  }

  const normalizedToken = normalizeEvmAddress(rawConfig.tokenContract);
  if (normalizedToken !== COMMERCIAL_TOKEN_CONTRACT) {
    return {
      ok: false,
      code: 'CONFIG_INVALID_TOKEN_CONTRACT',
      reason: 'ONLY_NATIVE_USDC_POLYGON_CONTRACT_ALLOWED',
    };
  }

  if (rawConfig.tokenDecimals !== COMMERCIAL_TOKEN_DECIMALS) {
    return {
      ok: false,
      code: 'CONFIG_INVALID_TOKEN_DECIMALS',
      reason: 'TOKEN_DECIMALS_MUST_BE_6',
    };
  }

  const normalizedWallet = normalizeEvmAddress(rawConfig.receiverWallet);
  if (!normalizedWallet) {
    return {
      ok: false,
      code: 'CONFIG_INVALID_RECEIVER_WALLET',
      reason: 'MALFORMED_OR_ZERO_RECEIVER_WALLET',
    };
  }

  if (!VALID_CONFIG_STATUS_SET.has(rawConfig.status)) {
    return {
      ok: false,
      code: 'CONFIG_INVALID_STATUS',
      reason: 'UNKNOWN_CONFIG_STATUS',
    };
  }

  if (typeof rawConfig.updatedAt !== 'string' || !Number.isFinite(Date.parse(rawConfig.updatedAt))) {
    return {
      ok: false,
      code: 'CONFIG_INVALID_TIMESTAMP',
      reason: 'UPDATED_AT_MUST_BE_ISO_STRING',
    };
  }

  const actor = String(rawConfig.updatedByTelegramId ?? '').trim();
  if (!TELEGRAM_ID_REGEX.test(actor)) {
    return {
      ok: false,
      code: 'CONFIG_INVALID_ACTOR',
      reason: 'UPDATED_BY_TELEGRAM_ID_INVALID',
    };
  }

  return {
    ok: true,
    config: Object.freeze({
      configVersion: rawConfig.configVersion,
      chainId: COMMERCIAL_CHAIN_ID,
      network: COMMERCIAL_NETWORK,
      tokenContract: normalizedToken,
      tokenDecimals: COMMERCIAL_TOKEN_DECIMALS,
      receiverWallet: normalizedWallet,
      status: rawConfig.status,
      updatedAt: new Date(Date.parse(rawConfig.updatedAt)).toISOString(),
      updatedByTelegramId: actor,
    }),
  };
}

/**
 * Determines whether a validated commercial payment config permits issuing a
 * payable order in the requested payment mode.
 *
 * Fail-Closed guarantees:
 * - LIVE mode is unconditionally blocked in Phase 57.2.2.
 * - `PENDING_OWNER_VERIFICATION` and `DISABLED` configs can NEVER issue orders
 *   or present a deposit amount as payable.
 * - `ACTIVE_DRY_RUN` permits local/dry-run order state machine issuance only.
 */
export function canIssuePayableOrder(rawConfig, options = {}) {
  const paymentMode = options.paymentMode ?? COMMERCIAL_DEFAULT_PAYMENT_MODE;

  if (paymentMode !== 'DRY_RUN') {
    return {
      ok: false,
      code: 'LIVE_MODE_DISABLED_IN_PHASE',
      reason: 'LIVE_PAYMENTS_DISABLED_IN_PHASE_57_2_2',
    };
  }

  const validated = validateCommercialPaymentConfig(rawConfig);
  if (!validated.ok) {
    return validated;
  }

  const { config } = validated;

  if (config.status === COMMERCIAL_CONFIG_STATUSES.PENDING_OWNER_VERIFICATION) {
    return {
      ok: false,
      code: 'CONFIG_PENDING_OWNER_VERIFICATION',
      reason: 'RECEIVER_WALLET_NOT_INDEPENDENTLY_VERIFIED',
    };
  }

  if (config.status === COMMERCIAL_CONFIG_STATUSES.DISABLED) {
    return {
      ok: false,
      code: 'CONFIG_DISABLED',
      reason: 'COMMERCIAL_PAYMENT_CONFIG_DISABLED',
    };
  }

  if (config.status === COMMERCIAL_CONFIG_STATUSES.ACTIVE_LIVE) {
    return {
      ok: false,
      code: 'LIVE_MODE_DISABLED_IN_PHASE',
      reason: 'ACTIVE_LIVE_CONFIG_NOT_ALLOWED_IN_DRY_RUN_PHASE',
    };
  }

  if (config.status !== COMMERCIAL_CONFIG_STATUSES.ACTIVE_DRY_RUN) {
    return {
      ok: false,
      code: 'CONFIG_NOT_PAYABLE',
      reason: 'CONFIG_STATUS_NOT_ELIGIBLE_FOR_ORDER_ISSUANCE',
    };
  }

  return { ok: true, config };
}

/**
 * UI/Contract safety helper: returns false unless the configuration allows
 * displaying deposit instructions as payable.
 */
export function isPayableAmountDisplayAllowed(rawConfig, options = {}) {
  return canIssuePayableOrder(rawConfig, options).ok;
}

/**
 * Loads the canonical commercial payment config from KV with fail-closed validation.
 * Returns `{ ok: true, exists: false, config: null }` when absent, or
 * `{ ok: false, code, reason }` when KV read fails or the stored record is corrupt.
 */
export async function loadCommercialPaymentConfig(kvClient, options = {}) {
  if (!kvClient || typeof kvClient.get !== 'function') {
    return {
      ok: false,
      code: 'KV_UNAVAILABLE',
      reason: 'KV_CLIENT_MISSING',
    };
  }

  const consistent = options.consistent !== false;
  let stored;
  try {
    stored = await kvClient.get(COMMERCIAL_CONFIG_KV_KEY, { consistent });
  } catch {
    return {
      ok: false,
      code: 'KV_UNAVAILABLE',
      reason: 'KV_READ_FAILED',
    };
  }

  if (stored === null || stored === undefined) {
    return {
      ok: true,
      exists: false,
      config: null,
    };
  }

  const validated = validateCommercialPaymentConfig(stored);
  if (!validated.ok) {
    return validated;
  }

  return {
    ok: true,
    exists: true,
    config: validated.config,
  };
}

/**
 * Persists a validated commercial payment config with strict version monotonicity
 * and optimistic CAS (`expectedConfigVersion`). Uses `kv.compareAndSwap` when
 * exposed by the runtime, otherwise falls back to `kv.set`.
 */
export async function saveCommercialPaymentConfig(
  kvClient,
  candidateInput,
  { expectedConfigVersion, updatedByTelegramId, nowIso }
) {
  if (!kvClient || typeof kvClient.get !== 'function' || typeof kvClient.set !== 'function') {
    return {
      ok: false,
      code: 'KV_UNAVAILABLE',
      reason: 'KV_CLIENT_MISSING',
    };
  }

  if (
    expectedConfigVersion !== undefined &&
    (!Number.isInteger(expectedConfigVersion) || expectedConfigVersion < 0)
  ) {
    return {
      ok: false,
      code: 'INVALID_EXPECTED_CONFIG_VERSION',
      reason: 'EXPECTED_CONFIG_VERSION_MUST_BE_NON_NEGATIVE_INTEGER',
    };
  }

  let existingRaw = null;
  try {
    existingRaw = await kvClient.get(COMMERCIAL_CONFIG_KV_KEY, { consistent: true });
  } catch {
    return {
      ok: false,
      code: 'KV_UNAVAILABLE',
      reason: 'KV_READ_FAILED',
    };
  }

  let currentVersion = 0;
  if (existingRaw !== null && existingRaw !== undefined) {
    const existingCheck = validateCommercialPaymentConfig(existingRaw);
    if (!existingCheck.ok) {
      return {
        ok: false,
        code: 'KV_CONFIG_VERSION_CORRUPT',
        reason: existingCheck.reason,
      };
    }
    currentVersion = existingCheck.config.configVersion;
  }

  if (expectedConfigVersion !== undefined && currentVersion !== expectedConfigVersion) {
    return {
      ok: false,
      code: 'CONFIG_VERSION_MISMATCH',
      reason: 'EXPECTED_CONFIG_VERSION_MISMATCH',
      actualConfigVersion: currentVersion,
    };
  }

  const nextVersion = currentVersion + 1;
  const candidateToValidate = {
    configVersion: nextVersion,
    chainId: candidateInput?.chainId,
    network: candidateInput?.network,
    tokenContract: candidateInput?.tokenContract,
    tokenDecimals: candidateInput?.tokenDecimals,
    receiverWallet: candidateInput?.receiverWallet,
    status: candidateInput?.status,
    updatedAt:
      typeof nowIso === 'string' && Number.isFinite(Date.parse(nowIso))
        ? new Date(Date.parse(nowIso)).toISOString()
        : new Date().toISOString(),
    updatedByTelegramId: String(updatedByTelegramId ?? '').trim(),
  };

  const validated = validateCommercialPaymentConfig(candidateToValidate);
  if (!validated.ok) {
    return validated;
  }

  const recordToPersist = { ...validated.config };

  try {
    if (typeof kvClient.compareAndSwap === 'function') {
      const casRes = await kvClient.compareAndSwap(
        COMMERCIAL_CONFIG_KV_KEY,
        existingRaw ?? null,
        recordToPersist
      );
      if (!casRes || casRes.ok !== true) {
        return {
          ok: false,
          code: 'CONFIG_CAS_CONFLICT',
          reason: 'KV_COMPARE_AND_SWAP_CONFLICT',
        };
      }
    } else {
      const written = await kvClient.set(COMMERCIAL_CONFIG_KV_KEY, recordToPersist);
      if (!written) {
        return {
          ok: false,
          code: 'KV_WRITE_FAILED',
          reason: 'KV_SET_RETURNED_FALSE',
        };
      }
    }
  } catch {
    return {
      ok: false,
      code: 'KV_WRITE_FAILED',
      reason: 'KV_WRITE_EXCEPTION',
    };
  }

  return {
    ok: true,
    config: validated.config,
    previousConfigVersion: currentVersion,
  };
}
