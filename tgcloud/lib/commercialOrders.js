/**
 * EDGE LICENSE CENTER by AMIRBTC (@EDGE_LicenceBot)
 * Canonical Commercial Order State Machine (`tgcloud/lib/commercialOrders.js`)
 * Phase 57.2.2 — Local DRY_RUN Only (Zero Polygon RPC / Zero Live Payments)
 *
 * Guarantees:
 * - Server-authoritative plan pricing only (client price/wallet/chain overrides rejected).
 * - Mandatory `Idempotency-Key` with payload/actor hash conflict detection & stale-lease recovery.
 * - Single open order per (user_id, plan_code) enforced via standard `UNIQUE(user_id, plan_code, open_slot_key)`.
 * - Unique payable micro-USDC offset across held orders via standard `UNIQUE(payable_slot_key)`.
 * - Immutable Order Snapshot bound by SHA-256 `snapshot_hash` (WebCrypto, zero Node crypto import).
 * - Fail-closed without valid, active commercial config (`PENDING_OWNER_VERIFICATION` & `DISABLED` rejected).
 * - Zero multi-statement transactions (`db.transaction`) — strictly single-statement atomic SQL
 *   (`INSERT ... ON CONFLICT DO NOTHING RETURNING *`, `UPDATE ... WHERE ... RETURNING *`).
 */

import { db as defaultSdkDb, kv as defaultSdkKv } from 'sdk';
import { and, eq } from 'sdk/db';
import {
  CANONICAL_FIXED_PLANS,
  COMMERCIAL_ORDER_EXPIRY_MINUTES,
  canIssuePayableOrder,
  loadCommercialPaymentConfig,
  normalizeEvmAddress,
} from './commercialConfig.js';
import { bytesToHex } from './trialCrypto.js';
import {
  auditLogs,
  commercialIdempotency,
  orders,
  plans,
  users,
} from '../schema.js';

export const ORDER_STATUSES = Object.freeze({
  DRAFT_PHASE0: 'draft_phase0',
  PENDING_PAYMENT: 'pending_payment',
  TX_SUBMITTED: 'tx_submitted',
  VERIFYING: 'verifying',
  CONFIRMED: 'confirmed',
  CANCELLED: 'cancelled',
  EXPIRED: 'expired',
  REJECTED: 'rejected',
});

export const OPEN_ORDER_SLOT_KEY = 'OPEN';
export const ORDER_IDEMPOTENCY_SCOPE = 'commercial_create_order';
export const ORDER_IDEMPOTENCY_TTL_MS = 24 * 60 * 60 * 1000;
export const ORDER_IDEMPOTENCY_LEASE_MS = 30 * 1000;
export const ORDER_OFFSET_MIN = 1;
export const ORDER_OFFSET_MAX = 999;
export const ORDER_OFFSET_MAX_ATTEMPTS = 32;

const IDEMPOTENCY_KEY_REGEX = /^[A-Za-z0-9_.:-]{8,128}$/;
const ORDER_CODE_REGEX = /^EDGE-[A-F0-9]{12}$/;
const PLAN_CODE_REGEX = /^[A-Z0-9_]{3,32}$/;
const VALID_ORDER_TYPES = new Set(['new', 'renewal', 'upgrade']);

const FORBIDDEN_CLIENT_OVERRIDE_FIELDS = Object.freeze([
  'priceUsdcMicro',
  'baseAmountUsdcMicro',
  'payableAmountUsdcMicro',
  'uniqueOffsetMicro',
  'baseAmountUsd',
  'receiverWallet',
  'chainId',
  'network',
  'tokenContract',
  'tokenDecimals',
  'configVersion',
  'snapshotHash',
]);

/**
 * Explicit allowed state machine transitions.
 * Terminal states (`confirmed`, `cancelled`, `expired`, `rejected`) have ZERO outgoing transitions.
 */
export const ALLOWED_ORDER_TRANSITIONS = Object.freeze({
  [ORDER_STATUSES.DRAFT_PHASE0]: Object.freeze([
    ORDER_STATUSES.CANCELLED,
    ORDER_STATUSES.EXPIRED,
  ]),
  [ORDER_STATUSES.PENDING_PAYMENT]: Object.freeze([
    ORDER_STATUSES.TX_SUBMITTED,
    ORDER_STATUSES.CANCELLED,
    ORDER_STATUSES.EXPIRED,
  ]),
  [ORDER_STATUSES.TX_SUBMITTED]: Object.freeze([
    ORDER_STATUSES.VERIFYING,
    ORDER_STATUSES.EXPIRED,
    ORDER_STATUSES.REJECTED,
  ]),
  [ORDER_STATUSES.VERIFYING]: Object.freeze([
    ORDER_STATUSES.CONFIRMED,
    ORDER_STATUSES.REJECTED,
  ]),
  [ORDER_STATUSES.CONFIRMED]: Object.freeze([]),
  [ORDER_STATUSES.CANCELLED]: Object.freeze([]),
  [ORDER_STATUSES.EXPIRED]: Object.freeze([]),
  [ORDER_STATUSES.REJECTED]: Object.freeze([]),
});

const OPEN_STATUS_SET = new Set([
  ORDER_STATUSES.DRAFT_PHASE0,
  ORDER_STATUSES.PENDING_PAYMENT,
  ORDER_STATUSES.TX_SUBMITTED,
  ORDER_STATUSES.VERIFYING,
]);

const CANCELLABLE_STATUS_SET = new Set([
  ORDER_STATUSES.DRAFT_PHASE0,
  ORDER_STATUSES.PENDING_PAYMENT,
]);

const TERMINAL_STATUS_SET = new Set([
  ORDER_STATUSES.CONFIRMED,
  ORDER_STATUSES.CANCELLED,
  ORDER_STATUSES.EXPIRED,
  ORDER_STATUSES.REJECTED,
]);

export function isOpenOrderStatus(status) {
  return OPEN_STATUS_SET.has(status);
}

export function isCancellableOrderStatus(status) {
  return CANCELLABLE_STATUS_SET.has(status);
}

export function isTerminalOrderStatus(status) {
  return TERMINAL_STATUS_SET.has(status);
}

export function closedSlotKeyForOrder(orderCode) {
  return `CLOSED:${orderCode}`;
}

export function canTransitionOrder(fromStatus, toStatus) {
  const allowed = ALLOWED_ORDER_TRANSITIONS[fromStatus];
  if (!Array.isArray(allowed)) {
    return false;
  }
  return allowed.includes(toStatus);
}

export function assertValidOrderTransition(fromStatus, toStatus) {
  if (!canTransitionOrder(fromStatus, toStatus)) {
    const err = new Error(`Invalid order transition from '${fromStatus}' to '${toStatus}'.`);
    err.code = 'INVALID_ORDER_TRANSITION';
    throw err;
  }
  return true;
}

async function sha256Hex(text) {
  const encoder = new TextEncoder();
  const data = encoder.encode(text);
  const digest = await globalThis.crypto.subtle.digest('SHA-256', data);
  return bytesToHex(new Uint8Array(digest));
}

function generateOrderCode() {
  const bytes = new Uint8Array(6);
  globalThis.crypto.getRandomValues(bytes);
  return `EDGE-${bytesToHex(bytes).toUpperCase()}`;
}

function generateLeaseOwner() {
  const bytes = new Uint8Array(8);
  globalThis.crypto.getRandomValues(bytes);
  return `lease_${bytesToHex(bytes)}`;
}

function pickInitialOffset() {
  const bytes = new Uint32Array(1);
  globalThis.crypto.getRandomValues(bytes);
  return ORDER_OFFSET_MIN + (bytes[0] % ORDER_OFFSET_MAX);
}

function buildCanonicalSnapshotObject(order) {
  return {
    orderCode: order.orderCode,
    userId: order.userId,
    telegramId: String(order.telegramId),
    planId: order.planId,
    planCode: order.planCode,
    paymentMode: order.paymentMode,
    chainId: order.chainId,
    network: order.network,
    tokenContract: order.tokenContract,
    tokenDecimals: order.tokenDecimals,
    receiverWallet: order.receiverWallet,
    baseAmountUsdcMicro: order.baseAmountUsdcMicro,
    uniqueOffsetMicro: order.uniqueOffsetMicro,
    payableAmountUsdcMicro: order.payableAmountUsdcMicro,
    baseAmountUsd: order.baseAmountUsd,
    configVersion: order.configVersion,
    createdAt: order.createdAt,
    expiresAt: order.expiresAt,
  };
}

export async function computeOrderSnapshotHash(order) {
  const canonicalJson = JSON.stringify(buildCanonicalSnapshotObject(order));
  return sha256Hex(canonicalJson);
}

export async function verifyOrderSnapshotIntegrity(order) {
  if (!order || typeof order !== 'object' || typeof order.snapshotHash !== 'string') {
    return { ok: false, expectedHash: null, actualHash: null };
  }
  const expectedHash = await computeOrderSnapshotHash(order);
  return {
    ok: expectedHash === order.snapshotHash,
    expectedHash,
    actualHash: order.snapshotHash,
  };
}

/**
 * Guard proving cancelled, expired, rejected, confirmed, or snapshot-tampered
 * orders can NEVER become payable again.
 */
export async function assertOrderPayable(order, options = {}) {
  const nowMs = Number.isFinite(options.nowMs) ? options.nowMs : Date.now();
  const allowDryRun = options.allowDryRun === true;

  if (!order || typeof order !== 'object') {
    return { ok: false, code: 'ORDER_NOT_FOUND', reason: 'ORDER_MISSING' };
  }

  if (isTerminalOrderStatus(order.status)) {
    return {
      ok: false,
      code: 'ORDER_NOT_PAYABLE',
      reason: `ORDER_TERMINAL_${String(order.status).toUpperCase()}`,
    };
  }

  if (order.status === ORDER_STATUSES.TX_SUBMITTED || order.status === ORDER_STATUSES.VERIFYING) {
    return {
      ok: false,
      code: 'ORDER_ALREADY_PROCESSING',
      reason: `ORDER_STATUS_${String(order.status).toUpperCase()}`,
    };
  }

  if (order.status === ORDER_STATUSES.DRAFT_PHASE0 && !allowDryRun) {
    return {
      ok: false,
      code: 'ORDER_DRY_RUN_NOT_PAYABLE_LIVE',
      reason: 'DRAFT_PHASE0_NOT_PAYABLE_IN_LIVE_MODE',
    };
  }

  if (order.status !== ORDER_STATUSES.PENDING_PAYMENT && order.status !== ORDER_STATUSES.DRAFT_PHASE0) {
    return {
      ok: false,
      code: 'ORDER_NOT_PAYABLE',
      reason: 'UNSUPPORTED_ORDER_STATUS',
    };
  }

  const expiresMs = Date.parse(order.expiresAt);
  if (!Number.isFinite(expiresMs) || expiresMs <= nowMs) {
    return {
      ok: false,
      code: 'ORDER_EXPIRED',
      reason: 'ORDER_TTL_EXCEEDED',
    };
  }

  const integrity = await verifyOrderSnapshotIntegrity(order);
  if (!integrity.ok) {
    return {
      ok: false,
      code: 'ORDER_SNAPSHOT_CORRUPTED',
      reason: 'SNAPSHOT_HASH_MISMATCH',
    };
  }

  return { ok: true };
}

function serializeOrderRecord(row) {
  return Object.freeze({
    id: row.id,
    orderCode: row.orderCode,
    userId: row.userId,
    telegramId: row.telegramId,
    planId: row.planId,
    planCode: row.planCode,
    orderType: row.orderType,
    targetSubscriptionId: row.targetSubscriptionId ?? null,
    status: row.status,
    paymentMode: row.paymentMode,
    openSlotKey: row.openSlotKey,
    payableSlotKey: row.payableSlotKey,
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
    version: row.version,
    cancelReason: row.cancelReason ?? null,
    cancelledAt: row.cancelledAt ?? null,
    expiresAt: row.expiresAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  });
}

async function safeRecordOrderAudit(dbClient, entry) {
  try {
    await dbClient
      .insert(auditLogs)
      .values({
        actorType: entry.actorType ?? 'user',
        actorId: String(entry.actorId ?? 'unknown'),
        action: entry.action,
        entityType: 'commercial_order',
        entityId: String(entry.entityId ?? 'unknown'),
        metadataJson: JSON.stringify(entry.metadata ?? {}),
        createdAt: entry.createdAt,
      })
      .run();
  } catch {
    // Non-fatal: audit log write must never mask an authoritative state transition result
  }
}

async function expireOrderRowIfDue(dbClient, row, nowMs) {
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
    await safeRecordOrderAudit(dbClient, {
      actorType: 'system',
      actorId: 'order_state_machine',
      action: 'ORDER_EXPIRED',
      entityId: row.orderCode,
      metadata: {
        previousStatus: row.status,
        newStatus: ORDER_STATUSES.EXPIRED,
        expiresAt: row.expiresAt,
      },
      createdAt: nowIso,
    });
    return updated[0];
  }

  // Lost CAS race; return authoritative row
  const refetched = await dbClient.select().from(orders).where(eq(orders.id, row.id)).get();
  return refetched ?? row;
}

async function finalizeIdempotency(
  dbClient,
  { idempotencyRowId, leaseOwner, status, responseCode, payload, nowIso }
) {
  await dbClient
    .update(commercialIdempotency)
    .set({
      status,
      responseCode,
      responseBodyJson: JSON.stringify(payload),
      updatedAt: nowIso,
    })
    .where(
      and(
        eq(commercialIdempotency.id, idempotencyRowId),
        eq(commercialIdempotency.leaseOwner, leaseOwner)
      )
    )
    .run();
}

async function claimOrLoadIdempotency(
  dbClient,
  { scope, idempotencyKey, actorId, requestHash, nowMs, leaseOwner }
) {
  const nowIso = new Date(nowMs).toISOString();
  const leaseExpiresAt = new Date(nowMs + ORDER_IDEMPOTENCY_LEASE_MS).toISOString();
  const expiresAt = new Date(nowMs + ORDER_IDEMPOTENCY_TTL_MS).toISOString();

  const inserted = await dbClient
    .insert(commercialIdempotency)
    .values({
      scope,
      idempotencyKey,
      actorId,
      requestHash,
      status: 'in_progress',
      leaseOwner,
      leaseExpiresAt,
      createdAt: nowIso,
      updatedAt: nowIso,
      expiresAt,
    })
    .onConflictDoNothing()
    .returning();

  if (Array.isArray(inserted) && inserted.length === 1) {
    return { kind: 'acquired', row: inserted[0], recoveredStaleLease: false };
  }

  const existing = await dbClient
    .select()
    .from(commercialIdempotency)
    .where(
      and(
        eq(commercialIdempotency.scope, scope),
        eq(commercialIdempotency.idempotencyKey, idempotencyKey)
      )
    )
    .get();

  if (!existing) {
    return {
      kind: 'error',
      response: {
        ok: false,
        code: 'IDEMPOTENCY_STORAGE_ERROR',
        reason: 'IDEMPOTENCY_ROW_MISSING_AFTER_CONFLICT',
      },
    };
  }

  if (existing.actorId !== actorId || existing.requestHash !== requestHash) {
    return {
      kind: 'error',
      response: {
        ok: false,
        code: 'IDEMPOTENCY_KEY_PAYLOAD_MISMATCH',
        reason: 'IDEMPOTENCY_KEY_REUSED_WITH_DIFFERENT_REQUEST_OR_ACTOR',
      },
    };
  }

  if (existing.status === 'completed' || existing.status === 'failed') {
    let parsedBody = null;
    try {
      parsedBody = existing.responseBodyJson ? JSON.parse(existing.responseBodyJson) : null;
    } catch {
      parsedBody = null;
    }
    if (parsedBody && typeof parsedBody === 'object') {
      return {
        kind: 'replay',
        response: { ...parsedBody, idempotentReplay: true },
      };
    }
    return {
      kind: 'error',
      response: {
        ok: false,
        code: 'IDEMPOTENCY_CACHE_CORRUPT',
        reason: 'STORED_IDEMPOTENCY_RESPONSE_INVALID',
      },
    };
  }

  // Status is `in_progress`: check for stale lease crash-recovery takeover
  const leaseExpMs = Date.parse(existing.leaseExpiresAt);
  if (Number.isFinite(leaseExpMs) && leaseExpMs > nowMs) {
    return {
      kind: 'error',
      response: {
        ok: false,
        code: 'IDEMPOTENCY_IN_PROGRESS',
        reason: 'CONCURRENT_REQUEST_HOLDING_IDEMPOTENCY_LEASE',
      },
    };
  }

  const takenOver = await dbClient
    .update(commercialIdempotency)
    .set({
      leaseOwner,
      leaseExpiresAt,
      updatedAt: nowIso,
    })
    .where(
      and(
        eq(commercialIdempotency.id, existing.id),
        eq(commercialIdempotency.status, 'in_progress'),
        eq(commercialIdempotency.leaseOwner, existing.leaseOwner ?? '')
      )
    )
    .returning();

  if (Array.isArray(takenOver) && takenOver.length === 1) {
    return { kind: 'acquired', row: takenOver[0], recoveredStaleLease: true };
  }

  return {
    kind: 'error',
    response: {
      ok: false,
      code: 'IDEMPOTENCY_IN_PROGRESS',
      reason: 'STALE_LEASE_TAKEOVER_LOST_RACE',
    },
  };
}

/**
 * Idempotently seeds the canonical fixed plans into `plans` table.
 * Safe to invoke repeatedly in local tests or controlled bootstrap.
 */
export async function seedCanonicalPlans(dbClient = defaultSdkDb, nowIso = new Date().toISOString()) {
  const insertedCount = { value: 0 };
  for (const plan of CANONICAL_FIXED_PLANS) {
    const res = await dbClient
      .insert(plans)
      .values({
        code: plan.code,
        nameEn: plan.nameEn,
        nameFa: plan.nameFa,
        durationMonths: plan.durationMonths,
        durationDays: plan.durationDays,
        priceUsdcMicro: plan.priceUsdcMicro,
        priceUsdDisplay: plan.priceUsdDisplay,
        maxDevices: plan.maxDevices,
        isActive: plan.isActive,
        sortOrder: plan.sortOrder,
        createdAt: nowIso,
        updatedAt: nowIso,
      })
      .onConflictDoNothing({ target: plans.code })
      .returning();

    if (Array.isArray(res) && res.length === 1) {
      insertedCount.value += 1;
    }
  }
  return { ok: true, inserted: insertedCount.value, totalCanonical: CANONICAL_FIXED_PLANS.length };
}

/**
 * Creates a new commercial order or reuses an existing unexpired open order
 * for the same `(userId, planCode)`.
 */
export async function createOrReuseOrder(input, deps = {}) {
  const dbClient = deps.db ?? defaultSdkDb;
  const kvClient = deps.kv ?? defaultSdkKv;
  const nowMs = typeof deps.nowMs === 'function' ? deps.nowMs() : Date.now();
  const nowIso = new Date(nowMs).toISOString();

  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return { ok: false, code: 'INVALID_REQUEST', reason: 'INPUT_MUST_BE_PLAIN_OBJECT' };
  }

  for (const field of FORBIDDEN_CLIENT_OVERRIDE_FIELDS) {
    if (Object.prototype.hasOwnProperty.call(input, field) && input[field] !== undefined) {
      return {
        ok: false,
        code: 'CLIENT_PRICE_OR_CONFIG_OVERRIDE_FORBIDDEN',
        reason: `FORBIDDEN_OVERRIDE_FIELD:${field}`,
      };
    }
  }

  const paymentMode = input.paymentMode ?? 'DRY_RUN';
  if (paymentMode !== 'DRY_RUN') {
    return {
      ok: false,
      code: 'LIVE_MODE_DISABLED_IN_PHASE',
      reason: 'LIVE_PAYMENTS_DISABLED_IN_PHASE_57_2_2',
    };
  }

  const userId = input.userId;
  if (!Number.isInteger(userId) || userId <= 0) {
    return { ok: false, code: 'INVALID_USER_ID', reason: 'USER_ID_MUST_BE_POSITIVE_INTEGER' };
  }

  const telegramId = String(input.telegramId ?? '').trim();
  if (!/^\d{4,20}$/.test(telegramId)) {
    return { ok: false, code: 'INVALID_TELEGRAM_ID', reason: 'TELEGRAM_ID_INVALID' };
  }

  const planCode = typeof input.planCode === 'string' ? input.planCode.trim().toUpperCase() : '';
  if (!PLAN_CODE_REGEX.test(planCode)) {
    return { ok: false, code: 'INVALID_PLAN_CODE', reason: 'PLAN_CODE_MALFORMED' };
  }

  const orderType = input.orderType ?? 'new';
  if (!VALID_ORDER_TYPES.has(orderType)) {
    return { ok: false, code: 'INVALID_ORDER_TYPE', reason: 'UNKNOWN_ORDER_TYPE' };
  }

  let expectedSenderWallet = null;
  if (input.expectedSenderWallet !== undefined && input.expectedSenderWallet !== null) {
    expectedSenderWallet = normalizeEvmAddress(input.expectedSenderWallet);
    if (!expectedSenderWallet) {
      return { ok: false, code: 'INVALID_SENDER_WALLET', reason: 'MALFORMED_EXPECTED_SENDER_WALLET' };
    }
  }

  const idempotencyKey =
    typeof input.idempotencyKey === 'string' ? input.idempotencyKey.trim() : '';
  if (!IDEMPOTENCY_KEY_REGEX.test(idempotencyKey)) {
    return {
      ok: false,
      code: 'IDEMPOTENCY_KEY_REQUIRED',
      reason: 'IDEMPOTENCY_KEY_MISSING_OR_MALFORMED',
    };
  }

  const requestHash = await sha256Hex(
    JSON.stringify({
      scope: ORDER_IDEMPOTENCY_SCOPE,
      actorId: String(userId),
      telegramId,
      planCode,
      orderType,
      paymentMode,
      expectedSenderWallet,
    })
  );

  const leaseOwner = generateLeaseOwner();
  const idempClaim = await claimOrLoadIdempotency(dbClient, {
    scope: ORDER_IDEMPOTENCY_SCOPE,
    idempotencyKey,
    actorId: String(userId),
    requestHash,
    nowMs,
    leaseOwner,
  });

  if (idempClaim.kind === 'error' || idempClaim.kind === 'replay') {
    return idempClaim.response;
  }

  const idempotencyRowId = idempClaim.row.id;

  const failAndPersist = async (response, responseCode = 400) => {
    await finalizeIdempotency(dbClient, {
      idempotencyRowId,
      leaseOwner,
      status: 'failed',
      responseCode,
      payload: response,
      nowIso,
    });
    return response;
  };

  try {
    // 1. Validate commercial config (Fail-Closed: rejects missing, corrupt, PENDING_OWNER_VERIFICATION, DISABLED)
    const configLoaded = await loadCommercialPaymentConfig(kvClient, { consistent: true });
    if (!configLoaded.ok) {
      return failAndPersist(
        { ok: false, code: configLoaded.code, reason: configLoaded.reason },
        503
      );
    }
    if (!configLoaded.exists) {
      return failAndPersist(
        {
          ok: false,
          code: 'CONFIG_MISSING',
          reason: 'COMMERCIAL_PAYMENT_CONFIG_NOT_PROVISIONED',
        },
        503
      );
    }

    const payableCheck = canIssuePayableOrder(configLoaded.config, { paymentMode });
    if (!payableCheck.ok) {
      return failAndPersist(
        { ok: false, code: payableCheck.code, reason: payableCheck.reason },
        409
      );
    }
    const activeConfig = payableCheck.config;

    // 2. Verify authoritative user record exists and matches telegramId
    const userRow = await dbClient.select().from(users).where(eq(users.id, userId)).get();
    if (!userRow || String(userRow.telegramId) !== telegramId) {
      return failAndPersist(
        { ok: false, code: 'USER_NOT_FOUND_OR_MISMATCH', reason: 'AUTHORITATIVE_USER_MISMATCH' },
        404
      );
    }
    if (userRow.status !== 'active') {
      return failAndPersist(
        { ok: false, code: 'USER_RESTRICTED', reason: `USER_STATUS_${String(userRow.status).toUpperCase()}` },
        403
      );
    }

    // 3. Resolve authoritative server-side plan
    const planRow = await dbClient.select().from(plans).where(eq(plans.code, planCode)).get();
    if (!planRow) {
      return failAndPersist(
        { ok: false, code: 'PLAN_NOT_FOUND', reason: 'UNKNOWN_PLAN_CODE' },
        404
      );
    }
    if (planRow.isActive !== 1) {
      return failAndPersist(
        { ok: false, code: 'PLAN_INACTIVE', reason: 'PLAN_NOT_ACTIVE' },
        409
      );
    }
    if (!Number.isInteger(planRow.priceUsdcMicro) || planRow.priceUsdcMicro <= 0) {
      return failAndPersist(
        { ok: false, code: 'PLAN_PRICE_INVALID', reason: 'SERVER_PLAN_PRICE_CORRUPT' },
        500
      );
    }

    // 4. Check existing open order for `(userId, planCode)` and lazily expire if overdue
    const existingOpen = await dbClient
      .select()
      .from(orders)
      .where(
        and(
          eq(orders.userId, userId),
          eq(orders.planCode, planCode),
          eq(orders.openSlotKey, OPEN_ORDER_SLOT_KEY)
        )
      )
      .get();

    if (existingOpen) {
      const checked = await expireOrderRowIfDue(dbClient, existingOpen, nowMs);
      if (checked.openSlotKey === OPEN_ORDER_SLOT_KEY) {
        const integrity = await verifyOrderSnapshotIntegrity(checked);
        if (!integrity.ok) {
          return failAndPersist(
            {
              ok: false,
              code: 'ORDER_SNAPSHOT_CORRUPTED',
              reason: 'EXISTING_OPEN_ORDER_SNAPSHOT_HASH_MISMATCH',
            },
            500
          );
        }

        const reusedPayload = {
          ok: true,
          reused: true,
          recoveredStaleLease: idempClaim.recoveredStaleLease,
          order: serializeOrderRecord(checked),
        };
        await finalizeIdempotency(dbClient, {
          idempotencyRowId,
          leaseOwner,
          status: 'completed',
          responseCode: 200,
          payload: reusedPayload,
          nowIso,
        });
        await safeRecordOrderAudit(dbClient, {
          actorId: telegramId,
          action: 'ORDER_REUSED',
          entityId: checked.orderCode,
          metadata: { planCode, configVersion: checked.configVersion },
          createdAt: nowIso,
        });
        return reusedPayload;
      }
    }

    // 5. Allocate unique payable micro-offset and atomically insert new order with immutable snapshot
    const expiresAtIso = new Date(
      nowMs + COMMERCIAL_ORDER_EXPIRY_MINUTES * 60 * 1000
    ).toISOString();
    const startOffset = pickInitialOffset();

    for (let attempt = 0; attempt < ORDER_OFFSET_MAX_ATTEMPTS; attempt += 1) {
      const offsetMicro = ((startOffset - 1 + attempt) % ORDER_OFFSET_MAX) + 1;
      const payableAmountUsdcMicro = planRow.priceUsdcMicro + offsetMicro;
      const payableSlotKey = String(payableAmountUsdcMicro);
      const orderCode = generateOrderCode();

      const draftSnapshot = {
        orderCode,
        userId,
        telegramId,
        planId: planRow.id,
        planCode: planRow.code,
        paymentMode,
        chainId: activeConfig.chainId,
        network: activeConfig.network,
        tokenContract: activeConfig.tokenContract,
        tokenDecimals: activeConfig.tokenDecimals,
        receiverWallet: activeConfig.receiverWallet,
        baseAmountUsdcMicro: planRow.priceUsdcMicro,
        uniqueOffsetMicro: offsetMicro,
        payableAmountUsdcMicro,
        baseAmountUsd: planRow.priceUsdDisplay,
        configVersion: activeConfig.configVersion,
        createdAt: nowIso,
        expiresAt: expiresAtIso,
      };
      const snapshotHash = await computeOrderSnapshotHash(draftSnapshot);

      const inserted = await dbClient
        .insert(orders)
        .values({
          orderCode,
          userId,
          telegramId,
          planId: planRow.id,
          planCode: planRow.code,
          orderType,
          targetSubscriptionId:
            Number.isInteger(input.targetSubscriptionId) && input.targetSubscriptionId > 0
              ? input.targetSubscriptionId
              : null,
          status: ORDER_STATUSES.DRAFT_PHASE0,
          paymentMode,
          openSlotKey: OPEN_ORDER_SLOT_KEY,
          payableSlotKey,
          chainId: activeConfig.chainId,
          network: activeConfig.network,
          tokenContract: activeConfig.tokenContract,
          tokenDecimals: activeConfig.tokenDecimals,
          receiverWallet: activeConfig.receiverWallet,
          expectedSenderWallet,
          baseAmountUsdcMicro: planRow.priceUsdcMicro,
          uniqueOffsetMicro: offsetMicro,
          payableAmountUsdcMicro,
          baseAmountUsd: planRow.priceUsdDisplay,
          configVersion: activeConfig.configVersion,
          snapshotHash,
          version: 1,
          createdAt: nowIso,
          updatedAt: nowIso,
          expiresAt: expiresAtIso,
        })
        .onConflictDoNothing()
        .returning();

      if (Array.isArray(inserted) && inserted.length === 1) {
        const createdPayload = {
          ok: true,
          reused: false,
          recoveredStaleLease: idempClaim.recoveredStaleLease,
          order: serializeOrderRecord(inserted[0]),
        };
        await finalizeIdempotency(dbClient, {
          idempotencyRowId,
          leaseOwner,
          status: 'completed',
          responseCode: 201,
          payload: createdPayload,
          nowIso,
        });
        await safeRecordOrderAudit(dbClient, {
          actorId: telegramId,
          action: 'ORDER_CREATED',
          entityId: orderCode,
          metadata: {
            planCode: planRow.code,
            status: ORDER_STATUSES.DRAFT_PHASE0,
            paymentMode,
            configVersion: activeConfig.configVersion,
          },
          createdAt: nowIso,
        });
        return createdPayload;
      }

      // Conflict occurred: check if a concurrent request created an OPEN order for same (userId, planCode)
      const concurrentOpen = await dbClient
        .select()
        .from(orders)
        .where(
          and(
            eq(orders.userId, userId),
            eq(orders.planCode, planCode),
            eq(orders.openSlotKey, OPEN_ORDER_SLOT_KEY)
          )
        )
        .get();

      if (concurrentOpen) {
        const integrity = await verifyOrderSnapshotIntegrity(concurrentOpen);
        if (!integrity.ok) {
          return failAndPersist(
            {
              ok: false,
              code: 'ORDER_SNAPSHOT_CORRUPTED',
              reason: 'CONCURRENT_OPEN_ORDER_SNAPSHOT_HASH_MISMATCH',
            },
            500
          );
        }
        const reusedPayload = {
          ok: true,
          reused: true,
          recoveredStaleLease: idempClaim.recoveredStaleLease,
          order: serializeOrderRecord(concurrentOpen),
        };
        await finalizeIdempotency(dbClient, {
          idempotencyRowId,
          leaseOwner,
          status: 'completed',
          responseCode: 200,
          payload: reusedPayload,
          nowIso,
        });
        return reusedPayload;
      }
      // Otherwise payableSlotKey or orderCode collided -> retry next micro-offset
    }

    return failAndPersist(
      {
        ok: false,
        code: 'PAYABLE_OFFSET_EXHAUSTED',
        reason: 'NO_UNIQUE_PAYABLE_OFFSET_AVAILABLE',
      },
      503
    );
  } catch (err) {
    const errorPayload = {
      ok: false,
      code: 'ORDER_CREATE_INTERNAL_ERROR',
      reason: 'UNEXPECTED_ERROR',
    };
    try {
      await finalizeIdempotency(dbClient, {
        idempotencyRowId,
        leaseOwner,
        status: 'failed',
        responseCode: 500,
        payload: errorPayload,
        nowIso,
      });
    } catch {
      // Leave lease to expire naturally for crash recovery
    }
    return errorPayload;
  }
}

/**
 * Returns the caller's active/open order (optionally scoped by `planCode`).
 * Lazily expires overdue open orders and verifies snapshot integrity.
 */
export async function getActiveOrder(input, deps = {}) {
  const dbClient = deps.db ?? defaultSdkDb;
  const nowMs = typeof deps.nowMs === 'function' ? deps.nowMs() : Date.now();

  const userId = input?.userId;
  const telegramId = String(input?.telegramId ?? '').trim();
  if (!Number.isInteger(userId) || userId <= 0 || !/^\d{4,20}$/.test(telegramId)) {
    return { ok: false, code: 'INVALID_IDENTITY', reason: 'USER_OR_TELEGRAM_ID_INVALID' };
  }

  let queryCond = and(
    eq(orders.userId, userId),
    eq(orders.telegramId, telegramId),
    eq(orders.openSlotKey, OPEN_ORDER_SLOT_KEY)
  );

  if (input.planCode !== undefined && input.planCode !== null) {
    const planCode = String(input.planCode).trim().toUpperCase();
    if (!PLAN_CODE_REGEX.test(planCode)) {
      return { ok: false, code: 'INVALID_PLAN_CODE', reason: 'PLAN_CODE_MALFORMED' };
    }
    queryCond = and(
      eq(orders.userId, userId),
      eq(orders.telegramId, telegramId),
      eq(orders.planCode, planCode),
      eq(orders.openSlotKey, OPEN_ORDER_SLOT_KEY)
    );
  }

  const rows = await dbClient.select().from(orders).where(queryCond).all();
  const activeOrders = [];

  for (const row of rows) {
    const checked = await expireOrderRowIfDue(dbClient, row, nowMs);
    if (checked.openSlotKey === OPEN_ORDER_SLOT_KEY) {
      const integrity = await verifyOrderSnapshotIntegrity(checked);
      if (!integrity.ok) {
        return {
          ok: false,
          code: 'ORDER_SNAPSHOT_CORRUPTED',
          reason: 'SNAPSHOT_HASH_MISMATCH',
        };
      }
      activeOrders.push(serializeOrderRecord(checked));
    }
  }

  // Deterministic newest-first ordering
  activeOrders.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));

  return {
    ok: true,
    order: activeOrders[0] ?? null,
    activeCount: activeOrders.length,
  };
}

/**
 * Retrieves a single order by `orderCode` strictly owned by `(userId, telegramId)`.
 * Lazily expires overdue open orders and verifies snapshot integrity.
 */
export async function getOrder(input, deps = {}) {
  const dbClient = deps.db ?? defaultSdkDb;
  const nowMs = typeof deps.nowMs === 'function' ? deps.nowMs() : Date.now();

  const userId = input?.userId;
  const telegramId = String(input?.telegramId ?? '').trim();
  const orderCode = typeof input?.orderCode === 'string' ? input.orderCode.trim().toUpperCase() : '';

  if (!Number.isInteger(userId) || userId <= 0 || !/^\d{4,20}$/.test(telegramId)) {
    return { ok: false, code: 'INVALID_IDENTITY', reason: 'USER_OR_TELEGRAM_ID_INVALID' };
  }
  if (!ORDER_CODE_REGEX.test(orderCode)) {
    return { ok: false, code: 'INVALID_ORDER_CODE', reason: 'ORDER_CODE_MALFORMED' };
  }

  const row = await dbClient.select().from(orders).where(eq(orders.orderCode, orderCode)).get();
  if (!row || row.userId !== userId || String(row.telegramId) !== telegramId) {
    return { ok: false, code: 'ORDER_NOT_FOUND', reason: 'ORDER_NOT_FOUND_OR_NOT_OWNED' };
  }

  const checked = await expireOrderRowIfDue(dbClient, row, nowMs);
  const integrity = await verifyOrderSnapshotIntegrity(checked);
  if (!integrity.ok) {
    return {
      ok: false,
      code: 'ORDER_SNAPSHOT_CORRUPTED',
      reason: 'SNAPSHOT_HASH_MISMATCH',
    };
  }

  return {
    ok: true,
    order: serializeOrderRecord(checked),
  };
}

/**
 * Cancels an open cancellable order (`draft_phase0` or `pending_payment`) strictly
 * owned by `(userId, telegramId)`. Releases `openSlotKey` and `payableSlotKey`
 * atomically via CAS (`status` + `version`).
 */
export async function cancelOrder(input, deps = {}) {
  const dbClient = deps.db ?? defaultSdkDb;
  const nowMs = typeof deps.nowMs === 'function' ? deps.nowMs() : Date.now();
  const nowIso = new Date(nowMs).toISOString();

  const userId = input?.userId;
  const telegramId = String(input?.telegramId ?? '').trim();
  const orderCode = typeof input?.orderCode === 'string' ? input.orderCode.trim().toUpperCase() : '';
  const reasonRaw = typeof input?.reason === 'string' ? input.reason.trim() : 'USER_CANCELLED';
  const cancelReason = reasonRaw.slice(0, 200) || 'USER_CANCELLED';

  if (!Number.isInteger(userId) || userId <= 0 || !/^\d{4,20}$/.test(telegramId)) {
    return { ok: false, code: 'INVALID_IDENTITY', reason: 'USER_OR_TELEGRAM_ID_INVALID' };
  }
  if (!ORDER_CODE_REGEX.test(orderCode)) {
    return { ok: false, code: 'INVALID_ORDER_CODE', reason: 'ORDER_CODE_MALFORMED' };
  }

  const row = await dbClient.select().from(orders).where(eq(orders.orderCode, orderCode)).get();
  if (!row || row.userId !== userId || String(row.telegramId) !== telegramId) {
    return { ok: false, code: 'ORDER_NOT_FOUND', reason: 'ORDER_NOT_FOUND_OR_NOT_OWNED' };
  }

  const checked = await expireOrderRowIfDue(dbClient, row, nowMs);
  if (checked.status === ORDER_STATUSES.EXPIRED) {
    return {
      ok: false,
      code: 'ORDER_ALREADY_EXPIRED',
      reason: 'EXPIRED_ORDER_CANNOT_BE_CANCELLED',
      order: serializeOrderRecord(checked),
    };
  }

  if (checked.status === ORDER_STATUSES.CANCELLED) {
    return {
      ok: true,
      alreadyCancelled: true,
      order: serializeOrderRecord(checked),
    };
  }

  if (!isCancellableOrderStatus(checked.status) || !canTransitionOrder(checked.status, ORDER_STATUSES.CANCELLED)) {
    return {
      ok: false,
      code: 'ORDER_NOT_CANCELLABLE',
      reason: `CANNOT_CANCEL_FROM_${String(checked.status).toUpperCase()}`,
    };
  }

  const closedKey = closedSlotKeyForOrder(checked.orderCode);
  const updated = await dbClient
    .update(orders)
    .set({
      status: ORDER_STATUSES.CANCELLED,
      openSlotKey: closedKey,
      payableSlotKey: closedKey,
      cancelReason,
      cancelledAt: nowIso,
      version: checked.version + 1,
      updatedAt: nowIso,
    })
    .where(
      and(
        eq(orders.id, checked.id),
        eq(orders.status, checked.status),
        eq(orders.version, checked.version)
      )
    )
    .returning();

  if (!Array.isArray(updated) || updated.length !== 1) {
    const latest = await dbClient.select().from(orders).where(eq(orders.id, checked.id)).get();
    if (latest && latest.status === ORDER_STATUSES.CANCELLED) {
      return {
        ok: true,
        alreadyCancelled: true,
        order: serializeOrderRecord(latest),
      };
    }
    if (latest && latest.status === ORDER_STATUSES.EXPIRED) {
      return {
        ok: false,
        code: 'ORDER_ALREADY_EXPIRED',
        reason: 'EXPIRED_ORDER_CANNOT_BE_CANCELLED',
        order: serializeOrderRecord(latest),
      };
    }
    return {
      ok: false,
      code: 'ORDER_CONCURRENT_MODIFICATION',
      reason: 'CANCEL_CAS_CONFLICT',
    };
  }

  await safeRecordOrderAudit(dbClient, {
    actorId: telegramId,
    action: 'ORDER_CANCELLED',
    entityId: checked.orderCode,
    metadata: {
      previousStatus: checked.status,
      newStatus: ORDER_STATUSES.CANCELLED,
      reason: cancelReason,
    },
    createdAt: nowIso,
  });

  return {
    ok: true,
    alreadyCancelled: false,
    order: serializeOrderRecord(updated[0]),
  };
}
