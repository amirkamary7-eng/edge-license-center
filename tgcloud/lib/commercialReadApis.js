/**
 * EDGE LICENSE CENTER by AMIRBTC (@EDGE_LicenceBot)
 * Canonical Commercial Read APIs (`tgcloud/lib/commercialReadApis.js`)
 * Phase 57.2.3 — DRY_RUN Only / Fail-Closed / Verified Telegram initData Identity
 *
 * Security Invariants:
 * - Caller identity is extracted EXCLUSIVELY from verified `ctx.initData.user.id`.
 * - Any `telegramId`, `userId`, or unexpected identity override field in `input`
 *   is unconditionally rejected (`UNEXPECTED_PAYLOAD_FIELD`).
 * - Orders belonging to other users are strictly invisible (returns `ORDER_NOT_FOUND`).
 * - Sensitive config internals, secrets, keys, and unverified payable wallet addresses
 *   are never leaked to clients.
 * - All endpoints fail closed if canonical DB/KV data is unavailable or corrupted.
 */

import { EndpointError, db as defaultSdkDb, kv as defaultSdkKv } from 'sdk';
import { and, eq } from 'sdk/db';
import {
  COMMERCIAL_CHAIN_ID,
  COMMERCIAL_CONFIG_STATUSES,
  COMMERCIAL_CURRENCY_SYMBOL,
  COMMERCIAL_DEFAULT_PAYMENT_MODE,
  COMMERCIAL_LIVE_PAYMENTS_ENABLED,
  COMMERCIAL_MIN_CONFIRMATIONS,
  COMMERCIAL_NETWORK,
  COMMERCIAL_ORDER_EXPIRY_MINUTES,
  COMMERCIAL_TOKEN_CONTRACT,
  COMMERCIAL_TOKEN_DECIMALS,
  COMMERCIAL_TOKEN_STANDARD,
  isPayableAmountDisplayAllowed,
  loadCommercialPaymentConfig,
} from './commercialConfig.js';
import {
  ORDER_STATUSES,
  closedSlotKeyForOrder,
  canTransitionOrder,
  getActiveOrder as getOrderStateActive,
  getOrder as getOrderStateByCode,
  isOpenOrderStatus,
  verifyOrderSnapshotIntegrity,
} from './commercialOrders.js';
import { loadWalletOwnershipGateStatus } from './walletOwnershipGate.js';
import { orders, payments, plans, users } from '../schema.js';

export const READ_AUTH_DATE_MAX_AGE_SECONDS = 300;
export const READ_AUTH_DATE_MAX_FUTURE_SKEW_SECONDS = 30;
export const LIST_ORDERS_DEFAULT_LIMIT = 20;
export const LIST_ORDERS_MAX_LIMIT = 50;

const TELEGRAM_ID_REGEX = /^\d{4,20}$/;
const PLAN_CODE_REGEX = /^[A-Z0-9_]{3,32}$/;
const ORDER_CODE_REGEX = /^EDGE-[A-F0-9]{12}$/;
const VALID_ORDER_STATUS_SET = new Set(Object.values(ORDER_STATUSES));

function throwEndpointError(description, code, reason, extra = {}) {
  throw new EndpointError(description, {
    code,
    reason,
    ...extra,
  });
}

function assertAllowedInputKeys(input, allowedKeysSet) {
  if (input === undefined || input === null) {
    return {};
  }
  if (typeof input !== 'object' || Array.isArray(input)) {
    throwEndpointError(
      'Request input must be a plain object.',
      'INVALID_PAYLOAD_SCHEMA',
      'INPUT_NOT_A_PLAIN_OBJECT'
    );
  }
  for (const key of Object.keys(input)) {
    if (!allowedKeysSet.has(key)) {
      throwEndpointError(
        'Unexpected field in request payload.',
        'UNEXPECTED_PAYLOAD_FIELD',
        `FIELD_NOT_ALLOWED:${key}`,
        { field: key }
      );
    }
  }
  return input;
}

/**
 * Authenticates the caller exclusively from Telegram-verified `ctx.initData`.
 * Never reads or trusts any client-supplied user/telegram identifier.
 */
export function authenticateVerifiedTelegramCaller(ctx, nowSec, options = {}) {
  const maxAgeSec =
    Number.isInteger(options.maxAuthDateAgeSeconds) && options.maxAuthDateAgeSeconds > 0
      ? options.maxAuthDateAgeSeconds
      : READ_AUTH_DATE_MAX_AGE_SECONDS;

  const initData = ctx?.initData;
  if (!initData || typeof initData !== 'object') {
    throwEndpointError(
      'Missing verified Telegram initData context.',
      'UNAUTHORIZED',
      'MISSING_INIT_DATA'
    );
  }

  const rawUserId = initData?.user?.id;
  const telegramId =
    typeof rawUserId === 'string' || typeof rawUserId === 'number'
      ? String(rawUserId).trim()
      : '';

  if (!TELEGRAM_ID_REGEX.test(telegramId)) {
    throwEndpointError(
      'Missing or malformed verified Telegram user ID.',
      'UNAUTHORIZED',
      'INVALID_TELEGRAM_USER_ID'
    );
  }

  const authDate = initData.auth_date;
  if (!Number.isInteger(authDate) || authDate <= 0) {
    throwEndpointError(
      'Missing or invalid initData auth_date.',
      'AUTH_DATE_INVALID',
      'MISSING_OR_NON_INTEGER_AUTH_DATE'
    );
  }

  if (authDate > nowSec + READ_AUTH_DATE_MAX_FUTURE_SKEW_SECONDS) {
    throwEndpointError(
      'initData auth_date is in the future.',
      'AUTH_DATE_FUTURE',
      'AUTH_DATE_FUTURE_SKEW_EXCEEDED'
    );
  }

  if (nowSec - authDate > maxAgeSec) {
    throwEndpointError(
      'initData auth_date is expired; reopen the Mini App.',
      'AUTH_DATE_EXPIRED',
      'AUTH_DATE_MAX_AGE_EXCEEDED'
    );
  }

  return { telegramId, authDate };
}

async function resolveAuthoritativeUserByTelegramId(dbClient, telegramId) {
  let row;
  try {
    row = await dbClient.select().from(users).where(eq(users.telegramId, telegramId)).get();
  } catch {
    throwEndpointError(
      'Canonical user store is unavailable.',
      'DB_UNAVAILABLE',
      'USER_LOOKUP_FAILED'
    );
  }
  return row ?? null;
}

function formatPublicOrder(row) {
  return Object.freeze({
    orderCode: row.orderCode,
    planCode: row.planCode,
    orderType: row.orderType,
    status: row.status,
    paymentMode: row.paymentMode,
    snapshot: Object.freeze({
      chainId: row.chainId,
      network: row.network,
      tokenContract: row.tokenContract,
      tokenDecimals: row.tokenDecimals,
      receiverWallet: row.receiverWallet,
      baseAmountUsdcMicro: row.baseAmountUsdcMicro,
      uniqueOffsetMicro: row.uniqueOffsetMicro,
      payableAmountUsdcMicro: row.payableAmountUsdcMicro,
      baseAmountUsd: row.baseAmountUsd,
      configVersion: row.configVersion,
      createdAt: row.createdAt,
      expiresAt: row.expiresAt,
      snapshotHash: row.snapshotHash,
    }),
    expectedSenderWallet: row.expectedSenderWallet ?? null,
    cancelReason: row.cancelReason ?? null,
    cancelledAt: row.cancelledAt ?? null,
    expiresAt: row.expiresAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  });
}

function stripInternalOrderFields(serializedOrder) {
  if (!serializedOrder) {
    return null;
  }
  return Object.freeze({
    orderCode: serializedOrder.orderCode,
    planCode: serializedOrder.planCode,
    orderType: serializedOrder.orderType,
    status: serializedOrder.status,
    paymentMode: serializedOrder.paymentMode,
    snapshot: serializedOrder.snapshot,
    expectedSenderWallet: serializedOrder.expectedSenderWallet ?? null,
    cancelReason: serializedOrder.cancelReason ?? null,
    cancelledAt: serializedOrder.cancelledAt ?? null,
    expiresAt: serializedOrder.expiresAt,
    createdAt: serializedOrder.createdAt,
    updatedAt: serializedOrder.updatedAt,
  });
}

async function expireOrderRowSafely(dbClient, row, nowMs) {
  if (!row || !isOpenOrderStatus(row.status)) {
    return row;
  }
  const expiresMs = Date.parse(row.expiresAt);
  if (Number.isFinite(expiresMs) && expiresMs > nowMs) {
    return row;
  }
  if (!canTransitionOrder(row.status, ORDER_STATUSES.EXPIRED)) {
    return row;
  }
  const nowIso = new Date(nowMs).toISOString();
  const closedKey = closedSlotKeyForOrder(row.orderCode);
  const updated = await dbClient
    .update(orders)
    .set({
      status: ORDER_STATUSES.EXPIRED,
      openSlotKey: closedKey,
      payableSlotKey: closedKey,
      version: row.version + 1,
      updatedAt: nowIso,
    })
    .where(and(eq(orders.id, row.id), eq(orders.status, row.status), eq(orders.version, row.version)))
    .returning();

  if (Array.isArray(updated) && updated.length === 1) {
    return updated[0];
  }
  const refetched = await dbClient.select().from(orders).where(eq(orders.id, row.id)).get();
  return refetched ?? row;
}

// ============================================================================
// 1. getCommercialConfig
// ============================================================================
export function createGetCommercialConfigHandler(deps = {}) {
  const getKv = () => deps.kv ?? defaultSdkKv;
  const getNowMs = () => (typeof deps.nowMs === 'function' ? deps.nowMs() : Date.now());

  return async function handleGetCommercialConfig(input, ctx) {
    const nowSec = Math.floor(getNowMs() / 1000);
    authenticateVerifiedTelegramCaller(ctx, nowSec, deps);
    assertAllowedInputKeys(input, new Set());

    const kvClient = getKv();
    const loaded = await loadCommercialPaymentConfig(kvClient, { consistent: true });
    if (!loaded.ok) {
      throwEndpointError(
        'Commercial payment configuration is unavailable or invalid.',
        'CONFIG_UNAVAILABLE',
        loaded.reason ?? loaded.code
      );
    }

    const gateStatus = await loadWalletOwnershipGateStatus(kvClient);
    if (!gateStatus.ok) {
      throwEndpointError(
        'Wallet ownership gate status cannot be read safely.',
        'GATE_STATUS_UNAVAILABLE',
        gateStatus.reason ?? gateStatus.code
      );
    }

    if (!loaded.exists) {
      return {
        ok: true,
        provisioned: false,
        configVersion: 0,
        chainId: COMMERCIAL_CHAIN_ID,
        network: COMMERCIAL_NETWORK,
        currencySymbol: COMMERCIAL_CURRENCY_SYMBOL,
        tokenStandard: COMMERCIAL_TOKEN_STANDARD,
        tokenContract: COMMERCIAL_TOKEN_CONTRACT,
        tokenDecimals: COMMERCIAL_TOKEN_DECIMALS,
        orderExpiryMinutes: COMMERCIAL_ORDER_EXPIRY_MINUTES,
        minConfirmations: COMMERCIAL_MIN_CONFIRMATIONS,
        paymentMode: COMMERCIAL_DEFAULT_PAYMENT_MODE,
        livePaymentsEnabled: COMMERCIAL_LIVE_PAYMENTS_ENABLED,
        status: COMMERCIAL_CONFIG_STATUSES.PENDING_OWNER_VERIFICATION,
        receiverWallet: null,
        payableDisplayAllowed: false,
        walletOwnershipGateStatus: gateStatus.status,
      };
    }

    const { config } = loaded;
    const payableDisplayAllowed = isPayableAmountDisplayAllowed(config, {
      paymentMode: COMMERCIAL_DEFAULT_PAYMENT_MODE,
    });

    // Never expose `updatedByTelegramId` or expose an unverified wallet as payable
    return {
      ok: true,
      provisioned: true,
      configVersion: config.configVersion,
      chainId: config.chainId,
      network: config.network,
      currencySymbol: COMMERCIAL_CURRENCY_SYMBOL,
      tokenStandard: COMMERCIAL_TOKEN_STANDARD,
      tokenContract: config.tokenContract,
      tokenDecimals: config.tokenDecimals,
      orderExpiryMinutes: COMMERCIAL_ORDER_EXPIRY_MINUTES,
      minConfirmations: COMMERCIAL_MIN_CONFIRMATIONS,
      paymentMode: COMMERCIAL_DEFAULT_PAYMENT_MODE,
      livePaymentsEnabled: COMMERCIAL_LIVE_PAYMENTS_ENABLED,
      status: config.status,
      receiverWallet: payableDisplayAllowed ? config.receiverWallet : null,
      payableDisplayAllowed,
      walletOwnershipGateStatus: gateStatus.status,
    };
  };
}

// ============================================================================
// 2. listPlans
// ============================================================================
export function createListPlansHandler(deps = {}) {
  const getDb = () => deps.db ?? defaultSdkDb;
  const getNowMs = () => (typeof deps.nowMs === 'function' ? deps.nowMs() : Date.now());

  return async function handleListPlans(input, ctx) {
    const nowSec = Math.floor(getNowMs() / 1000);
    authenticateVerifiedTelegramCaller(ctx, nowSec, deps);
    assertAllowedInputKeys(input, new Set());

    const dbClient = getDb();
    let rows;
    try {
      rows = await dbClient.select().from(plans).where(eq(plans.isActive, 1)).all();
    } catch {
      throwEndpointError(
        'Canonical plan catalog is unavailable.',
        'PLANS_UNAVAILABLE',
        'PLANS_QUERY_FAILED'
      );
    }

    if (!Array.isArray(rows) || rows.length === 0) {
      throwEndpointError(
        'No active canonical commercial plans are configured.',
        'NO_ACTIVE_PLANS',
        'CANONICAL_PLANS_EMPTY'
      );
    }

    const sorted = [...rows].sort((a, b) => a.sortOrder - b.sortOrder);
    return {
      ok: true,
      chainId: COMMERCIAL_CHAIN_ID,
      network: COMMERCIAL_NETWORK,
      currencySymbol: COMMERCIAL_CURRENCY_SYMBOL,
      tokenDecimals: COMMERCIAL_TOKEN_DECIMALS,
      paymentMode: COMMERCIAL_DEFAULT_PAYMENT_MODE,
      plans: sorted.map((p) =>
        Object.freeze({
          code: p.code,
          nameEn: p.nameEn,
          nameFa: p.nameFa,
          durationMonths: p.durationMonths,
          durationDays: p.durationDays,
          priceUsdcMicro: p.priceUsdcMicro,
          priceUsdDisplay: p.priceUsdDisplay,
          maxDevices: p.maxDevices,
          sortOrder: p.sortOrder,
        })
      ),
    };
  };
}

// ============================================================================
// 3. getActiveOrder
// ============================================================================
export function createGetActiveOrderHandler(deps = {}) {
  const getDb = () => deps.db ?? defaultSdkDb;
  const getNowMs = () => (typeof deps.nowMs === 'function' ? deps.nowMs() : Date.now());

  return async function handleGetActiveOrder(input, ctx) {
    const nowMs = getNowMs();
    const { telegramId } = authenticateVerifiedTelegramCaller(ctx, Math.floor(nowMs / 1000), deps);
    const body = assertAllowedInputKeys(input, new Set(['planCode']));

    let planCode = undefined;
    if (body.planCode !== undefined && body.planCode !== null) {
      planCode = String(body.planCode).trim().toUpperCase();
      if (!PLAN_CODE_REGEX.test(planCode)) {
        throwEndpointError(
          'Malformed planCode parameter.',
          'INVALID_PLAN_CODE',
          'PLAN_CODE_MALFORMED'
        );
      }
    }

    const dbClient = getDb();
    const userRow = await resolveAuthoritativeUserByTelegramId(dbClient, telegramId);
    if (!userRow) {
      return { ok: true, order: null, activeCount: 0 };
    }

    let result;
    try {
      result = await getOrderStateActive(
        {
          userId: userRow.id,
          telegramId,
          ...(planCode !== undefined ? { planCode } : {}),
        },
        { db: dbClient, nowMs: () => nowMs }
      );
    } catch {
      throwEndpointError(
        'Canonical order store is unavailable.',
        'DB_UNAVAILABLE',
        'ACTIVE_ORDER_QUERY_FAILED'
      );
    }

    if (!result.ok) {
      throwEndpointError(
        'Failed to retrieve active order safely.',
        result.code,
        result.reason
      );
    }

    return {
      ok: true,
      order: stripInternalOrderFields(result.order),
      activeCount: result.activeCount,
    };
  };
}

// ============================================================================
// 4. getOrder
// ============================================================================
export function createGetOrderHandler(deps = {}) {
  const getDb = () => deps.db ?? defaultSdkDb;
  const getNowMs = () => (typeof deps.nowMs === 'function' ? deps.nowMs() : Date.now());

  return async function handleGetOrder(input, ctx) {
    const nowMs = getNowMs();
    const { telegramId } = authenticateVerifiedTelegramCaller(ctx, Math.floor(nowMs / 1000), deps);
    const body = assertAllowedInputKeys(input, new Set(['orderCode']));

    const orderCode = typeof body.orderCode === 'string' ? body.orderCode.trim().toUpperCase() : '';
    if (!ORDER_CODE_REGEX.test(orderCode)) {
      throwEndpointError(
        'Malformed or missing orderCode parameter.',
        'INVALID_ORDER_CODE',
        'ORDER_CODE_MALFORMED'
      );
    }

    const dbClient = getDb();
    const userRow = await resolveAuthoritativeUserByTelegramId(dbClient, telegramId);
    if (!userRow) {
      throwEndpointError(
        'Order not found.',
        'ORDER_NOT_FOUND',
        'ORDER_NOT_FOUND_OR_NOT_OWNED'
      );
    }

    let result;
    try {
      result = await getOrderStateByCode(
        {
          userId: userRow.id,
          telegramId,
          orderCode,
        },
        { db: dbClient, nowMs: () => nowMs }
      );
    } catch {
      throwEndpointError(
        'Canonical order store is unavailable.',
        'DB_UNAVAILABLE',
        'ORDER_QUERY_FAILED'
      );
    }

    if (!result.ok) {
      throwEndpointError('Order could not be retrieved.', result.code, result.reason);
    }

    return {
      ok: true,
      order: stripInternalOrderFields(result.order),
    };
  };
}

// ============================================================================
// 5. listOrders
// ============================================================================
export function createListOrdersHandler(deps = {}) {
  const getDb = () => deps.db ?? defaultSdkDb;
  const getNowMs = () => (typeof deps.nowMs === 'function' ? deps.nowMs() : Date.now());

  return async function handleListOrders(input, ctx) {
    const nowMs = getNowMs();
    const { telegramId } = authenticateVerifiedTelegramCaller(ctx, Math.floor(nowMs / 1000), deps);
    const body = assertAllowedInputKeys(input, new Set(['limit', 'status']));

    let limit = LIST_ORDERS_DEFAULT_LIMIT;
    if (body.limit !== undefined) {
      if (!Number.isInteger(body.limit) || body.limit < 1 || body.limit > LIST_ORDERS_MAX_LIMIT) {
        throwEndpointError(
          `limit must be an integer between 1 and ${LIST_ORDERS_MAX_LIMIT}.`,
          'INVALID_LIMIT',
          'LIMIT_OUT_OF_RANGE'
        );
      }
      limit = body.limit;
    }

    let statusFilter = null;
    if (body.status !== undefined && body.status !== null) {
      const normalizedStatus = String(body.status).trim().toLowerCase();
      if (!VALID_ORDER_STATUS_SET.has(normalizedStatus)) {
        throwEndpointError(
          'Invalid order status filter.',
          'INVALID_STATUS_FILTER',
          'UNKNOWN_ORDER_STATUS'
        );
      }
      statusFilter = normalizedStatus;
    }

    const dbClient = getDb();
    const userRow = await resolveAuthoritativeUserByTelegramId(dbClient, telegramId);
    if (!userRow) {
      return { ok: true, orders: [], total: 0 };
    }

    let rows;
    try {
      rows = await dbClient
        .select()
        .from(orders)
        .where(and(eq(orders.userId, userRow.id), eq(orders.telegramId, telegramId)))
        .all();
    } catch {
      throwEndpointError(
        'Canonical order store is unavailable.',
        'DB_UNAVAILABLE',
        'ORDERS_LIST_QUERY_FAILED'
      );
    }

    const formatted = [];
    for (const row of rows) {
      const checked = await expireOrderRowSafely(dbClient, row, nowMs);
      const integrity = await verifyOrderSnapshotIntegrity(checked);
      if (!integrity.ok) {
        throwEndpointError(
          'Order snapshot integrity check failed.',
          'ORDER_SNAPSHOT_CORRUPTED',
          'SNAPSHOT_HASH_MISMATCH'
        );
      }
      if (!statusFilter || checked.status === statusFilter) {
        formatted.push(formatPublicOrder(checked));
      }
    }

    formatted.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));

    return {
      ok: true,
      orders: formatted.slice(0, limit),
      total: formatted.length,
    };
  };
}

// ============================================================================
// 6. getOrderPaymentStatus
// ============================================================================
export function createGetOrderPaymentStatusHandler(deps = {}) {
  const getDb = () => deps.db ?? defaultSdkDb;
  const getNowMs = () => (typeof deps.nowMs === 'function' ? deps.nowMs() : Date.now());

  return async function handleGetOrderPaymentStatus(input, ctx) {
    const nowMs = getNowMs();
    const { telegramId } = authenticateVerifiedTelegramCaller(ctx, Math.floor(nowMs / 1000), deps);
    const body = assertAllowedInputKeys(input, new Set(['orderCode']));

    const orderCode = typeof body.orderCode === 'string' ? body.orderCode.trim().toUpperCase() : '';
    if (!ORDER_CODE_REGEX.test(orderCode)) {
      throwEndpointError(
        'Malformed or missing orderCode parameter.',
        'INVALID_ORDER_CODE',
        'ORDER_CODE_MALFORMED'
      );
    }

    const dbClient = getDb();
    const userRow = await resolveAuthoritativeUserByTelegramId(dbClient, telegramId);
    if (!userRow) {
      throwEndpointError(
        'Order not found.',
        'ORDER_NOT_FOUND',
        'ORDER_NOT_FOUND_OR_NOT_OWNED'
      );
    }

    let orderRow;
    try {
      orderRow = await dbClient.select().from(orders).where(eq(orders.orderCode, orderCode)).get();
    } catch {
      throwEndpointError(
        'Canonical order store is unavailable.',
        'DB_UNAVAILABLE',
        'ORDER_PAYMENT_STATUS_QUERY_FAILED'
      );
    }

    if (!orderRow || orderRow.userId !== userRow.id || String(orderRow.telegramId) !== telegramId) {
      throwEndpointError(
        'Order not found.',
        'ORDER_NOT_FOUND',
        'ORDER_NOT_FOUND_OR_NOT_OWNED'
      );
    }

    const checkedOrder = await expireOrderRowSafely(dbClient, orderRow, nowMs);
    const integrity = await verifyOrderSnapshotIntegrity(checkedOrder);
    if (!integrity.ok) {
      throwEndpointError(
        'Order snapshot integrity check failed.',
        'ORDER_SNAPSHOT_CORRUPTED',
        'SNAPSHOT_HASH_MISMATCH'
      );
    }

    let paymentRows;
    try {
      paymentRows = await dbClient
        .select()
        .from(payments)
        .where(eq(payments.orderId, checkedOrder.id))
        .all();
    } catch {
      throwEndpointError(
        'Canonical payments store is unavailable.',
        'DB_UNAVAILABLE',
        'PAYMENT_LOOKUP_FAILED'
      );
    }

    const activePayment =
      paymentRows.find((p) => p.activeSlotKey === 'ACTIVE') ??
      paymentRows.sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))[0] ??
      null;

    return {
      ok: true,
      orderCode: checkedOrder.orderCode,
      orderStatus: checkedOrder.status,
      paymentMode: checkedOrder.paymentMode,
      snapshotExpiresAt: checkedOrder.expiresAt,
      expectedChainId: checkedOrder.chainId,
      expectedTokenContract: checkedOrder.tokenContract,
      expectedAmountUsdcMicro: checkedOrder.payableAmountUsdcMicro,
      minConfirmations: COMMERCIAL_MIN_CONFIRMATIONS,
      payment: activePayment
        ? Object.freeze({
            txHash: activePayment.txHash,
            status: activePayment.status,
            chainId: activePayment.chainId,
            tokenContract: activePayment.tokenContract,
            amountUsdcMicro: activePayment.amountUsdcMicro,
            blockNumber: activePayment.blockNumber ?? null,
            confirmations: activePayment.confirmations,
            verificationNote: activePayment.verificationNote ?? null,
            verifiedAt: activePayment.verifiedAt ?? null,
            updatedAt: activePayment.updatedAt,
          })
        : null,
      subscriptionUpdated: false,
      licenseIssued: false,
    };
  };
}
