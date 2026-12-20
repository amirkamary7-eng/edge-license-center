import Database from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';
import {
  COMMERCIAL_CONFIG_CHALLENGE_SCOPE,
  COMMERCIAL_CONFIG_CHALLENGE_TTL_SECONDS,
  createCommercialConfigAdminHandler,
} from '../endpoints/adminCommercialConfig.js';
import {
  COMMERCIAL_CHAIN_ID,
  COMMERCIAL_CONFIG_KV_KEY,
  COMMERCIAL_CONFIG_STATUSES,
  COMMERCIAL_NETWORK,
  COMMERCIAL_TOKEN_CONTRACT,
  COMMERCIAL_TOKEN_DECIMALS,
  OWNER_APPROVED_RECEIVER_WALLET,
  buildDefaultPendingCommercialConfig,
  canIssuePayableOrder,
  isPayableAmountDisplayAllowed,
  loadCommercialPaymentConfig,
  saveCommercialPaymentConfig,
  validateCommercialPaymentConfig,
} from '../lib/commercialConfig.js';
import {
  OPEN_ORDER_SLOT_KEY,
  ORDER_IDEMPOTENCY_LEASE_MS,
  ORDER_IDEMPOTENCY_SCOPE,
  ORDER_STATUSES,
  assertOrderPayable,
  assertValidOrderTransition,
  cancelOrder,
  closedSlotKeyForOrder,
  createOrReuseOrder,
  getActiveOrder,
  getOrder,
  seedCanonicalPlans,
  verifyOrderSnapshotIntegrity,
} from '../lib/commercialOrders.js';
import { ConfiguredBackendOwnerTelegramId } from '../lib/ownerConfig.js';
import {
  COMMERCIAL_FOREIGN_KEYS,
  COMMERCIAL_TABLES,
  COMMERCIAL_TABLE_NAMES,
  SCHEMA_FOREIGN_KEYS,
  SYNTHETIC_FOREIGN_KEYS,
  SYNTHETIC_PROBE_TABLES,
  SYNTHETIC_PROBE_TABLE_NAMES,
} from '../lib/schemaMetadata.js';
import {
  auditLogs,
  commercialIdempotency,
  devices,
  orders,
  plans,
  requestNonces,
  trialActivations,
  users,
} from '../schema.js';
import {
  createStrictDocumentedKvStore,
  createTgcloudSqliteClient,
  eq,
  setActiveTestSdkRuntime,
} from '../testing/tgcloudSqliteRuntime.js';

// Strictly synthetic test wallets — NEVER use real production owner wallet in order/tx mocks.
const SYNTHETIC_WALLET_A = '0x1111111111111111111111111111111111111111';
const SYNTHETIC_WALLET_B = '0x2222222222222222222222222222222222222222';
const SYNTHETIC_SENDER = '0x3333333333333333333333333333333333333333';

const OWNER_ID = ConfiguredBackendOwnerTelegramId;
const NON_OWNER_ID = '999888777';

const BASE_NOW_SEC = 1_765_400_000;
const BASE_NOW_MS = BASE_NOW_SEC * 1000;

const TRIAL_TABLES = [users, devices, trialActivations, requestNonces, auditLogs];
const ALL_SCHEMA_TABLES = [...TRIAL_TABLES, ...SYNTHETIC_PROBE_TABLES, ...COMMERCIAL_TABLES];
const ALL_FOREIGN_KEYS = [
  ...SCHEMA_FOREIGN_KEYS,
  ...SYNTHETIC_FOREIGN_KEYS,
  ...COMMERCIAL_FOREIGN_KEYS,
];

function createCommercialTestContext(initialNowMs = BASE_NOW_MS) {
  let currentNowMs = initialNowMs;
  const rawSqlite = new Database(':memory:');
  const dbClient = createTgcloudSqliteClient(rawSqlite);
  dbClient.applySchema(ALL_SCHEMA_TABLES, ALL_FOREIGN_KEYS);
  const kvClient = createStrictDocumentedKvStore();

  setActiveTestSdkRuntime({ db: dbClient, kv: kvClient });

  const adminHandler = createCommercialConfigAdminHandler({
    db: dbClient,
    kv: kvClient,
    nowMs: () => currentNowMs,
  });

  const makeOwnerCtx = (authDateOffsetSec = 0) => ({
    initData: {
      user: { id: Number(OWNER_ID), username: 'owner_test' },
      auth_date: Math.floor(currentNowMs / 1000) + authDateOffsetSec,
    },
  });

  const makeNonOwnerCtx = () => ({
    initData: {
      user: { id: Number(NON_OWNER_ID), username: 'intruder_test' },
      auth_date: Math.floor(currentNowMs / 1000),
    },
  });

  const deps = {
    db: dbClient,
    kv: kvClient,
    nowMs: () => currentNowMs,
  };

  return {
    rawSqlite,
    dbClient,
    kvClient,
    adminHandler,
    deps,
    makeOwnerCtx,
    makeNonOwnerCtx,
    getNowMs: () => currentNowMs,
    advanceMs: (deltaMs: number) => {
      currentNowMs += deltaMs;
    },
    setNowMs: (nextMs: number) => {
      currentNowMs = nextMs;
    },
    close: () => rawSqlite.close(),
  };
}

async function seedSyntheticUsers(dbClient: ReturnType<typeof createTgcloudSqliteClient>, nowIso: string) {
  const inserted = await dbClient
    .insert(users)
    .values([
      {
        telegramId: '7100001',
        username: 'alice',
        firstName: 'Alice',
        status: 'active',
        createdAt: nowIso,
        updatedAt: nowIso,
      },
      {
        telegramId: '7100002',
        username: 'bob',
        firstName: 'Bob',
        status: 'active',
        createdAt: nowIso,
        updatedAt: nowIso,
      },
      {
        telegramId: '7100003',
        username: 'suspended_user',
        firstName: 'Suspended',
        status: 'suspended',
        createdAt: nowIso,
        updatedAt: nowIso,
      },
    ])
    .returning();

  return {
    alice: inserted[0]!,
    bob: inserted[1]!,
    suspended: inserted[2]!,
  };
}

async function seedActiveDryRunConfig(
  kvClient: ReturnType<typeof createStrictDocumentedKvStore>,
  wallet = SYNTHETIC_WALLET_A,
  nowIso = new Date(BASE_NOW_MS).toISOString(),
  expectedConfigVersion = 0
) {
  const res = await saveCommercialPaymentConfig(
    kvClient,
    {
      chainId: COMMERCIAL_CHAIN_ID,
      network: COMMERCIAL_NETWORK,
      tokenContract: COMMERCIAL_TOKEN_CONTRACT,
      tokenDecimals: COMMERCIAL_TOKEN_DECIMALS,
      receiverWallet: wallet,
      status: COMMERCIAL_CONFIG_STATUSES.ACTIVE_DRY_RUN,
    },
    {
      expectedConfigVersion,
      updatedByTelegramId: OWNER_ID,
      nowIso,
    }
  );
  expect(res.ok).toBe(true);
  return res;
}

function makeSyntheticConfigPayload(
  wallet = SYNTHETIC_WALLET_A,
  status: string = COMMERCIAL_CONFIG_STATUSES.ACTIVE_DRY_RUN
) {
  return {
    chainId: COMMERCIAL_CHAIN_ID,
    network: COMMERCIAL_NETWORK,
    tokenContract: COMMERCIAL_TOKEN_CONTRACT,
    tokenDecimals: COMMERCIAL_TOKEN_DECIMALS,
    receiverWallet: wallet,
    status,
  };
}

const openContexts: Array<ReturnType<typeof createCommercialTestContext>> = [];

function trackCtx(ctx: ReturnType<typeof createCommercialTestContext>) {
  openContexts.push(ctx);
  return ctx;
}

afterEach(() => {
  while (openContexts.length > 0) {
    openContexts.pop()?.close();
  }
});

describe('Phase 57.2.2 — Canonical Commercial Schema, Wallet Config & Order State Machine', () => {
  it('1. creates a valid DRY_RUN order using authoritative server-side plan pricing and rejects client overrides', async () => {
    const ctx = trackCtx(createCommercialTestContext());
    const nowIso = new Date(ctx.getNowMs()).toISOString();
    await seedCanonicalPlans(ctx.dbClient, nowIso);
    const { alice } = await seedSyntheticUsers(ctx.dbClient, nowIso);
    await seedActiveDryRunConfig(ctx.kvClient, SYNTHETIC_WALLET_A, nowIso);

    // Client-supplied price/wallet/chain override must be rejected immediately
    const overrideRes = await createOrReuseOrder(
      {
        userId: alice.id,
        telegramId: alice.telegramId,
        planCode: 'EDGE_1M',
        idempotencyKey: 'idem-override-001',
        priceUsdcMicro: 100,
        receiverWallet: SYNTHETIC_WALLET_B,
      },
      ctx.deps
    );
    expect(overrideRes.ok).toBe(false);
    expect(overrideRes.code).toBe('CLIENT_PRICE_OR_CONFIG_OVERRIDE_FORBIDDEN');

    const res = await createOrReuseOrder(
      {
        userId: alice.id,
        telegramId: alice.telegramId,
        planCode: 'EDGE_3M',
        idempotencyKey: 'idem-valid-001',
        expectedSenderWallet: SYNTHETIC_SENDER,
      },
      ctx.deps
    );

    expect(res.ok).toBe(true);
    expect(res.reused).toBe(false);
    expect(res.order.status).toBe(ORDER_STATUSES.DRAFT_PHASE0);
    expect(res.order.paymentMode).toBe('DRY_RUN');
    expect(res.order.openSlotKey).toBe(OPEN_ORDER_SLOT_KEY);
    expect(res.order.snapshot.chainId).toBe(137);
    expect(res.order.snapshot.tokenContract).toBe(COMMERCIAL_TOKEN_CONTRACT);
    expect(res.order.snapshot.tokenDecimals).toBe(6);
    expect(res.order.snapshot.receiverWallet).toBe(SYNTHETIC_WALLET_A);
    expect(res.order.snapshot.baseAmountUsdcMicro).toBe(4_990_000);
    expect(res.order.snapshot.uniqueOffsetMicro).toBeGreaterThanOrEqual(1);
    expect(res.order.snapshot.uniqueOffsetMicro).toBeLessThanOrEqual(999);
    expect(res.order.snapshot.payableAmountUsdcMicro).toBe(
      4_990_000 + res.order.snapshot.uniqueOffsetMicro
    );
    expect(res.order.snapshot.configVersion).toBe(1);
    expect(res.order.payableSlotKey).toBe(String(res.order.snapshot.payableAmountUsdcMicro));
    expect(res.order.expectedSenderWallet).toBe(SYNTHETIC_SENDER);
    expect(res.order.snapshot.snapshotHash).toMatch(/^[0-9a-f]{64}$/);
  });

  it('2. rejects unknown, inactive plans and restricted users', async () => {
    const ctx = trackCtx(createCommercialTestContext());
    const nowIso = new Date(ctx.getNowMs()).toISOString();
    await seedCanonicalPlans(ctx.dbClient, nowIso);
    const { alice, suspended } = await seedSyntheticUsers(ctx.dbClient, nowIso);
    await seedActiveDryRunConfig(ctx.kvClient, SYNTHETIC_WALLET_A, nowIso);

    const unknownRes = await createOrReuseOrder(
      {
        userId: alice.id,
        telegramId: alice.telegramId,
        planCode: 'EDGE_99M',
        idempotencyKey: 'idem-unknown-plan-1',
      },
      ctx.deps
    );
    expect(unknownRes.ok).toBe(false);
    expect(unknownRes.code).toBe('PLAN_NOT_FOUND');

    // Deactivate EDGE_6M
    await ctx.dbClient
      .update(plans)
      .set({ isActive: 0, updatedAt: nowIso })
      .where(eq(plans.code, 'EDGE_6M'))
      .run();

    const inactiveRes = await createOrReuseOrder(
      {
        userId: alice.id,
        telegramId: alice.telegramId,
        planCode: 'EDGE_6M',
        idempotencyKey: 'idem-inactive-plan-1',
      },
      ctx.deps
    );
    expect(inactiveRes.ok).toBe(false);
    expect(inactiveRes.code).toBe('PLAN_INACTIVE');

    const restrictedRes = await createOrReuseOrder(
      {
        userId: suspended.id,
        telegramId: suspended.telegramId,
        planCode: 'EDGE_1M',
        idempotencyKey: 'idem-suspended-user-1',
      },
      ctx.deps
    );
    expect(restrictedRes.ok).toBe(false);
    expect(restrictedRes.code).toBe('USER_RESTRICTED');
  });

  it('3. prevents duplicate open orders for same user and plan while allowing different plans or users', async () => {
    const ctx = trackCtx(createCommercialTestContext());
    const nowIso = new Date(ctx.getNowMs()).toISOString();
    await seedCanonicalPlans(ctx.dbClient, nowIso);
    const { alice, bob } = await seedSyntheticUsers(ctx.dbClient, nowIso);
    await seedActiveDryRunConfig(ctx.kvClient, SYNTHETIC_WALLET_A, nowIso);

    const first = await createOrReuseOrder(
      {
        userId: alice.id,
        telegramId: alice.telegramId,
        planCode: 'EDGE_1M',
        idempotencyKey: 'idem-dedupe-001',
      },
      ctx.deps
    );
    const second = await createOrReuseOrder(
      {
        userId: alice.id,
        telegramId: alice.telegramId,
        planCode: 'EDGE_1M',
        idempotencyKey: 'idem-dedupe-002',
      },
      ctx.deps
    );
    expect(first.ok).toBe(true);
    expect(second.ok).toBe(true);
    expect(second.reused).toBe(true);
    expect(second.order.orderCode).toBe(first.order.orderCode);

    // Different plan for same user creates a distinct order
    const otherPlan = await createOrReuseOrder(
      {
        userId: alice.id,
        telegramId: alice.telegramId,
        planCode: 'EDGE_3M',
        idempotencyKey: 'idem-dedupe-003',
      },
      ctx.deps
    );
    expect(otherPlan.ok).toBe(true);
    expect(otherPlan.reused).toBe(false);
    expect(otherPlan.order.orderCode).not.toBe(first.order.orderCode);

    // Same plan for different user creates a distinct order with distinct payable micro-amount
    const bobOrder = await createOrReuseOrder(
      {
        userId: bob.id,
        telegramId: bob.telegramId,
        planCode: 'EDGE_1M',
        idempotencyKey: 'idem-dedupe-004',
      },
      ctx.deps
    );
    expect(bobOrder.ok).toBe(true);
    expect(bobOrder.reused).toBe(false);
    expect(bobOrder.order.snapshot.payableAmountUsdcMicro).not.toBe(
      first.order.snapshot.payableAmountUsdcMicro
    );

    const allOrders = await ctx.dbClient.select().from(orders).all();
    expect(allOrders).toHaveLength(3);
  });

  it('4. enforces mandatory Idempotency-Key with exact replay and conflict detection', async () => {
    const ctx = trackCtx(createCommercialTestContext());
    const nowIso = new Date(ctx.getNowMs()).toISOString();
    await seedCanonicalPlans(ctx.dbClient, nowIso);
    const { alice, bob } = await seedSyntheticUsers(ctx.dbClient, nowIso);
    await seedActiveDryRunConfig(ctx.kvClient, SYNTHETIC_WALLET_A, nowIso);

    const missingKey = await createOrReuseOrder(
      {
        userId: alice.id,
        telegramId: alice.telegramId,
        planCode: 'EDGE_1M',
      },
      ctx.deps
    );
    expect(missingKey.ok).toBe(false);
    expect(missingKey.code).toBe('IDEMPOTENCY_KEY_REQUIRED');

    const created = await createOrReuseOrder(
      {
        userId: alice.id,
        telegramId: alice.telegramId,
        planCode: 'EDGE_1M',
        idempotencyKey: 'idem-stable-key-01',
      },
      ctx.deps
    );
    expect(created.ok).toBe(true);

    // Exact retry replays stored response
    const replay = await createOrReuseOrder(
      {
        userId: alice.id,
        telegramId: alice.telegramId,
        planCode: 'EDGE_1M',
        idempotencyKey: 'idem-stable-key-01',
      },
      ctx.deps
    );
    expect(replay.ok).toBe(true);
    expect(replay.idempotentReplay).toBe(true);
    expect(replay.order.orderCode).toBe(created.order.orderCode);

    // Same key with different plan payload -> conflict
    const diffPlan = await createOrReuseOrder(
      {
        userId: alice.id,
        telegramId: alice.telegramId,
        planCode: 'EDGE_12M',
        idempotencyKey: 'idem-stable-key-01',
      },
      ctx.deps
    );
    expect(diffPlan.ok).toBe(false);
    expect(diffPlan.code).toBe('IDEMPOTENCY_KEY_PAYLOAD_MISMATCH');

    // Same key by another user -> conflict
    const diffActor = await createOrReuseOrder(
      {
        userId: bob.id,
        telegramId: bob.telegramId,
        planCode: 'EDGE_1M',
        idempotencyKey: 'idem-stable-key-01',
      },
      ctx.deps
    );
    expect(diffActor.ok).toBe(false);
    expect(diffActor.code).toBe('IDEMPOTENCY_KEY_PAYLOAD_MISMATCH');
  });

  it('5. recovers active and specific orders strictly scoped to owner', async () => {
    const ctx = trackCtx(createCommercialTestContext());
    const nowIso = new Date(ctx.getNowMs()).toISOString();
    await seedCanonicalPlans(ctx.dbClient, nowIso);
    const { alice, bob } = await seedSyntheticUsers(ctx.dbClient, nowIso);
    await seedActiveDryRunConfig(ctx.kvClient, SYNTHETIC_WALLET_A, nowIso);

    const created = await createOrReuseOrder(
      {
        userId: alice.id,
        telegramId: alice.telegramId,
        planCode: 'EDGE_6M',
        idempotencyKey: 'idem-recover-001',
      },
      ctx.deps
    );
    expect(created.ok).toBe(true);

    const active = await getActiveOrder(
      { userId: alice.id, telegramId: alice.telegramId, planCode: 'EDGE_6M' },
      ctx.deps
    );
    expect(active.ok).toBe(true);
    expect(active.order?.orderCode).toBe(created.order.orderCode);

    const fetched = await getOrder(
      {
        userId: alice.id,
        telegramId: alice.telegramId,
        orderCode: created.order.orderCode,
      },
      ctx.deps
    );
    expect(fetched.ok).toBe(true);
    expect(fetched.order!.orderCode).toBe(created.order.orderCode);

    // Cross-user access denied
    const bobFetch = await getOrder(
      {
        userId: bob.id,
        telegramId: bob.telegramId,
        orderCode: created.order.orderCode,
      },
      ctx.deps
    );
    expect(bobFetch.ok).toBe(false);
    expect(bobFetch.code).toBe('ORDER_NOT_FOUND');

    const bobActive = await getActiveOrder(
      { userId: bob.id, telegramId: bob.telegramId },
      ctx.deps
    );
    expect(bobActive.ok).toBe(true);
    expect(bobActive.order).toBeNull();
  });

  it('6. detects tampered immutable snapshot fields via snapshotHash verification', async () => {
    const ctx = trackCtx(createCommercialTestContext());
    const nowIso = new Date(ctx.getNowMs()).toISOString();
    await seedCanonicalPlans(ctx.dbClient, nowIso);
    const { alice } = await seedSyntheticUsers(ctx.dbClient, nowIso);
    await seedActiveDryRunConfig(ctx.kvClient, SYNTHETIC_WALLET_A, nowIso);

    const created = await createOrReuseOrder(
      {
        userId: alice.id,
        telegramId: alice.telegramId,
        planCode: 'EDGE_1M',
        idempotencyKey: 'idem-tamper-001',
      },
      ctx.deps
    );
    expect(created.ok).toBe(true);

    // Tamper receiver_wallet directly in SQLite
    ctx.rawSqlite
      .prepare(`UPDATE orders SET receiver_wallet = ? WHERE order_code = ?`)
      .run(SYNTHETIC_WALLET_B, created.order.orderCode);

    const rawRow = await ctx.dbClient
      .select()
      .from(orders)
      .where(eq(orders.orderCode, created.order.orderCode))
      .get();
    const integrity = await verifyOrderSnapshotIntegrity(rawRow);
    expect(integrity.ok).toBe(false);

    const getRes = await getOrder(
      {
        userId: alice.id,
        telegramId: alice.telegramId,
        orderCode: created.order.orderCode,
      },
      ctx.deps
    );
    expect(getRes.ok).toBe(false);
    expect(getRes.code).toBe('ORDER_SNAPSHOT_CORRUPTED');

    const payableRes = await assertOrderPayable(rawRow, {
      nowMs: ctx.getNowMs(),
      allowDryRun: true,
    });
    expect(payableRes.ok).toBe(false);
    expect(payableRes.code).toBe('ORDER_SNAPSHOT_CORRUPTED');
  });

  it('7. keeps existing order snapshot immutable when commercial config changes', async () => {
    const ctx = trackCtx(createCommercialTestContext());
    const nowIso = new Date(ctx.getNowMs()).toISOString();
    await seedCanonicalPlans(ctx.dbClient, nowIso);
    const { alice, bob } = await seedSyntheticUsers(ctx.dbClient, nowIso);
    await seedActiveDryRunConfig(ctx.kvClient, SYNTHETIC_WALLET_A, nowIso, 0);

    const orderV1 = await createOrReuseOrder(
      {
        userId: alice.id,
        telegramId: alice.telegramId,
        planCode: 'EDGE_1M',
        idempotencyKey: 'idem-cfg-v1-001',
      },
      ctx.deps
    );
    expect(orderV1.ok).toBe(true);
    expect(orderV1.order.snapshot.receiverWallet).toBe(SYNTHETIC_WALLET_A);
    expect(orderV1.order.snapshot.configVersion).toBe(1);

    // Rotate synthetic config from v1 (wallet A) to v2 (wallet B)
    ctx.advanceMs(5_000);
    await seedActiveDryRunConfig(
      ctx.kvClient,
      SYNTHETIC_WALLET_B,
      new Date(ctx.getNowMs()).toISOString(),
      1
    );

    // Existing order v1 remains bound to wallet A and configVersion 1
    const refetchedV1 = await getOrder(
      {
        userId: alice.id,
        telegramId: alice.telegramId,
        orderCode: orderV1.order.orderCode,
      },
      ctx.deps
    );
    expect(refetchedV1.ok).toBe(true);
    expect(refetchedV1.order!.snapshot.receiverWallet).toBe(SYNTHETIC_WALLET_A);
    expect(refetchedV1.order!.snapshot.configVersion).toBe(1);
    expect(refetchedV1.order!.snapshot.snapshotHash).toBe(orderV1.order.snapshot.snapshotHash);

    // New order picks up wallet B and configVersion 2
    const orderV2 = await createOrReuseOrder(
      {
        userId: bob.id,
        telegramId: bob.telegramId,
        planCode: 'EDGE_1M',
        idempotencyKey: 'idem-cfg-v2-001',
      },
      ctx.deps
    );
    expect(orderV2.ok).toBe(true);
    expect(orderV2.order.snapshot.receiverWallet).toBe(SYNTHETIC_WALLET_B);
    expect(orderV2.order.snapshot.configVersion).toBe(2);
  });

  it('8. cancels open cancellable orders atomically and releases slot keys cleanly', async () => {
    const ctx = trackCtx(createCommercialTestContext());
    const nowIso = new Date(ctx.getNowMs()).toISOString();
    await seedCanonicalPlans(ctx.dbClient, nowIso);
    const { alice, bob } = await seedSyntheticUsers(ctx.dbClient, nowIso);
    await seedActiveDryRunConfig(ctx.kvClient, SYNTHETIC_WALLET_A, nowIso);

    const created = await createOrReuseOrder(
      {
        userId: alice.id,
        telegramId: alice.telegramId,
        planCode: 'EDGE_1M',
        idempotencyKey: 'idem-cancel-001',
      },
      ctx.deps
    );
    expect(created.ok).toBe(true);

    // Another user cannot cancel Alice's order
    const unauthorizedCancel = await cancelOrder(
      {
        userId: bob.id,
        telegramId: bob.telegramId,
        orderCode: created.order.orderCode,
      },
      ctx.deps
    );
    expect(unauthorizedCancel.ok).toBe(false);
    expect(unauthorizedCancel.code).toBe('ORDER_NOT_FOUND');

    const cancelled = await cancelOrder(
      {
        userId: alice.id,
        telegramId: alice.telegramId,
        orderCode: created.order.orderCode,
        reason: 'USER_CHANGED_PLAN',
      },
      ctx.deps
    );
    expect(cancelled.ok).toBe(true);
    expect(cancelled.alreadyCancelled).toBe(false);
    expect(cancelled.order!.status).toBe(ORDER_STATUSES.CANCELLED);
    expect(cancelled.order!.openSlotKey).toBe(closedSlotKeyForOrder(created.order.orderCode));
    expect(cancelled.order!.payableSlotKey).toBe(closedSlotKeyForOrder(created.order.orderCode));
    expect(cancelled.order!.cancelReason).toBe('USER_CHANGED_PLAN');

    // Second cancel is idempotent
    const secondCancel = await cancelOrder(
      {
        userId: alice.id,
        telegramId: alice.telegramId,
        orderCode: created.order.orderCode,
      },
      ctx.deps
    );
    expect(secondCancel.ok).toBe(true);
    expect(secondCancel.alreadyCancelled).toBe(true);

    // User can create a brand-new order for the same plan after cancellation
    const replacement = await createOrReuseOrder(
      {
        userId: alice.id,
        telegramId: alice.telegramId,
        planCode: 'EDGE_1M',
        idempotencyKey: 'idem-cancel-002',
      },
      ctx.deps
    );
    expect(replacement.ok).toBe(true);
    expect(replacement.reused).toBe(false);
    expect(replacement.order.orderCode).not.toBe(created.order.orderCode);

    // Cannot cancel orders that progressed to tx_submitted
    ctx.rawSqlite
      .prepare(`UPDATE orders SET status = 'tx_submitted' WHERE order_code = ?`)
      .run(replacement.order.orderCode);

    const blockedCancel = await cancelOrder(
      {
        userId: alice.id,
        telegramId: alice.telegramId,
        orderCode: replacement.order.orderCode,
      },
      ctx.deps
    );
    expect(blockedCancel.ok).toBe(false);
    expect(blockedCancel.code).toBe('ORDER_NOT_CANCELLABLE');
  });

  it('9. prevents paying or reopening cancelled or expired orders and enforces state transitions', async () => {
    const ctx = trackCtx(createCommercialTestContext());
    const nowIso = new Date(ctx.getNowMs()).toISOString();
    await seedCanonicalPlans(ctx.dbClient, nowIso);
    const { alice } = await seedSyntheticUsers(ctx.dbClient, nowIso);
    await seedActiveDryRunConfig(ctx.kvClient, SYNTHETIC_WALLET_A, nowIso);

    // Terminal states have zero outgoing transitions
    for (const terminal of [
      ORDER_STATUSES.CANCELLED,
      ORDER_STATUSES.EXPIRED,
      ORDER_STATUSES.REJECTED,
      ORDER_STATUSES.CONFIRMED,
    ]) {
      for (const next of Object.values(ORDER_STATUSES)) {
        expect(() => assertValidOrderTransition(terminal, next)).toThrow();
      }
    }

    // Cancelled order can never become payable
    const cOrder = await createOrReuseOrder(
      {
        userId: alice.id,
        telegramId: alice.telegramId,
        planCode: 'EDGE_1M',
        idempotencyKey: 'idem-exp-001',
      },
      ctx.deps
    );
    await cancelOrder(
      {
        userId: alice.id,
        telegramId: alice.telegramId,
        orderCode: cOrder.order.orderCode,
      },
      ctx.deps
    );
    const cancelledRow = await ctx.dbClient
      .select()
      .from(orders)
      .where(eq(orders.orderCode, cOrder.order.orderCode))
      .get();
    const payCancelled = await assertOrderPayable(cancelledRow, {
      nowMs: ctx.getNowMs(),
      allowDryRun: true,
    });
    expect(payCancelled.ok).toBe(false);
    expect(payCancelled.code).toBe('ORDER_NOT_PAYABLE');

    // Create another order and advance clock past 45-minute expiry
    const eOrder = await createOrReuseOrder(
      {
        userId: alice.id,
        telegramId: alice.telegramId,
        planCode: 'EDGE_3M',
        idempotencyKey: 'idem-exp-002',
      },
      ctx.deps
    );
    ctx.advanceMs(46 * 60 * 1000);

    const expiredRead = await getOrder(
      {
        userId: alice.id,
        telegramId: alice.telegramId,
        orderCode: eOrder.order.orderCode,
      },
      ctx.deps
    );
    expect(expiredRead.ok).toBe(true);
    expect(expiredRead.order!.status).toBe(ORDER_STATUSES.EXPIRED);
    expect(expiredRead.order!.openSlotKey).toBe(closedSlotKeyForOrder(eOrder.order.orderCode));

    const expiredCancel = await cancelOrder(
      {
        userId: alice.id,
        telegramId: alice.telegramId,
        orderCode: eOrder.order.orderCode,
      },
      ctx.deps
    );
    expect(expiredCancel.ok).toBe(false);
    expect(expiredCancel.code).toBe('ORDER_ALREADY_EXPIRED');

    const expiredRow = await ctx.dbClient
      .select()
      .from(orders)
      .where(eq(orders.orderCode, eOrder.order.orderCode))
      .get();
    const payExpired = await assertOrderPayable(expiredRow, {
      nowMs: ctx.getNowMs(),
      allowDryRun: true,
    });
    expect(payExpired.ok).toBe(false);
    expect(payExpired.code).toBe('ORDER_NOT_PAYABLE');

    // A fresh order for same plan succeeds after expiry released slot keys
    const afterExpiry = await createOrReuseOrder(
      {
        userId: alice.id,
        telegramId: alice.telegramId,
        planCode: 'EDGE_3M',
        idempotencyKey: 'idem-exp-003',
      },
      ctx.deps
    );
    expect(afterExpiry.ok).toBe(true);
    expect(afterExpiry.reused).toBe(false);
  });

  it('10. rejects missing, PENDING_OWNER_VERIFICATION, DISABLED, and LIVE mode configs for payable orders', async () => {
    const ctx = trackCtx(createCommercialTestContext());
    const nowIso = new Date(ctx.getNowMs()).toISOString();
    await seedCanonicalPlans(ctx.dbClient, nowIso);
    const { alice } = await seedSyntheticUsers(ctx.dbClient, nowIso);

    // Verify canonical pending default descriptor records the owner-approved wallet
    // strictly as PENDING_OWNER_VERIFICATION and non-payable (never used in order/tx mocks).
    const pendingDefault = buildDefaultPendingCommercialConfig(OWNER_ID, nowIso);
    expect(pendingDefault.status).toBe(COMMERCIAL_CONFIG_STATUSES.PENDING_OWNER_VERIFICATION);
    expect(pendingDefault.receiverWallet).toBe(OWNER_APPROVED_RECEIVER_WALLET);
    const pendingCheck = canIssuePayableOrder(pendingDefault, { paymentMode: 'DRY_RUN' }) as {
      ok: boolean;
      code?: string;
    };
    expect(pendingCheck.ok).toBe(false);
    expect(pendingCheck.code).toBe('CONFIG_PENDING_OWNER_VERIFICATION');
    expect(isPayableAmountDisplayAllowed(pendingDefault, { paymentMode: 'DRY_RUN' })).toBe(false);

    // Missing config in KV -> fail closed
    const missingCfgOrder = await createOrReuseOrder(
      {
        userId: alice.id,
        telegramId: alice.telegramId,
        planCode: 'EDGE_1M',
        idempotencyKey: 'idem-cfg-miss-001',
      },
      ctx.deps
    );
    expect(missingCfgOrder.ok).toBe(false);
    expect(missingCfgOrder.code).toBe('CONFIG_MISSING');

    // Synthetic PENDING_OWNER_VERIFICATION config -> fail closed
    await saveCommercialPaymentConfig(
      ctx.kvClient,
      makeSyntheticConfigPayload(SYNTHETIC_WALLET_A, COMMERCIAL_CONFIG_STATUSES.PENDING_OWNER_VERIFICATION),
      { expectedConfigVersion: 0, updatedByTelegramId: OWNER_ID, nowIso }
    );
    const pendingOrder = await createOrReuseOrder(
      {
        userId: alice.id,
        telegramId: alice.telegramId,
        planCode: 'EDGE_1M',
        idempotencyKey: 'idem-cfg-pend-001',
      },
      ctx.deps
    );
    expect(pendingOrder.ok).toBe(false);
    expect(pendingOrder.code).toBe('CONFIG_PENDING_OWNER_VERIFICATION');

    // Synthetic DISABLED config -> fail closed
    await saveCommercialPaymentConfig(
      ctx.kvClient,
      makeSyntheticConfigPayload(SYNTHETIC_WALLET_A, COMMERCIAL_CONFIG_STATUSES.DISABLED),
      { expectedConfigVersion: 1, updatedByTelegramId: OWNER_ID, nowIso }
    );
    const disabledOrder = await createOrReuseOrder(
      {
        userId: alice.id,
        telegramId: alice.telegramId,
        planCode: 'EDGE_1M',
        idempotencyKey: 'idem-cfg-dis-001',
      },
      ctx.deps
    );
    expect(disabledOrder.ok).toBe(false);
    expect(disabledOrder.code).toBe('CONFIG_DISABLED');

    // Even with valid synthetic config, LIVE paymentMode is unconditionally blocked in Phase 57.2.2
    const liveModeOrder = await createOrReuseOrder(
      {
        userId: alice.id,
        telegramId: alice.telegramId,
        planCode: 'EDGE_1M',
        idempotencyKey: 'idem-cfg-live-001',
        paymentMode: 'LIVE',
      },
      ctx.deps
    );
    expect(liveModeOrder.ok).toBe(false);
    expect(liveModeOrder.code).toBe('LIVE_MODE_DISABLED_IN_PHASE');

    // Strict validator rejects non-Polygon chainId, wrong token contract, malformed wallet
    expect(
      validateCommercialPaymentConfig({
        configVersion: 1,
        ...makeSyntheticConfigPayload(SYNTHETIC_WALLET_A),
        chainId: 1,
        updatedAt: nowIso,
        updatedByTelegramId: OWNER_ID,
      }).ok
    ).toBe(false);
    expect(
      validateCommercialPaymentConfig({
        configVersion: 1,
        ...makeSyntheticConfigPayload(SYNTHETIC_WALLET_A),
        tokenContract: '0x2791bca1f2de4661ed88a30c99a7a9449aa84174',
        updatedAt: nowIso,
        updatedByTelegramId: OWNER_ID,
      }).ok
    ).toBe(false);
    expect(
      validateCommercialPaymentConfig({
        configVersion: 1,
        ...makeSyntheticConfigPayload('0x0000000000000000000000000000000000000000'),
        updatedAt: nowIso,
        updatedByTelegramId: OWNER_ID,
      }).ok
    ).toBe(false);
  });

  it('11. enforces owner-only access, fresh auth_date, one-time challenge, CAS, and audit logging on config mutations', async () => {
    const ctx = trackCtx(createCommercialTestContext());

    // Non-owner rejected
    await expect(
      ctx.adminHandler({ action: 'issueChallenge' }, ctx.makeNonOwnerCtx())
    ).rejects.toMatchObject({ parameters: { code: 'FORBIDDEN_NOT_OWNER' } });

    // Stale auth_date (>300s) rejected
    await expect(
      ctx.adminHandler({ action: 'issueChallenge' }, ctx.makeOwnerCtx(-301))
    ).rejects.toMatchObject({ parameters: { code: 'AUTH_DATE_EXPIRED' } });

    // Future auth_date (>30s) rejected
    await expect(
      ctx.adminHandler({ action: 'issueChallenge' }, ctx.makeOwnerCtx(31))
    ).rejects.toMatchObject({ parameters: { code: 'AUTH_DATE_FUTURE' } });

    // Owner gets status before provisioning
    const initialStatus = await ctx.adminHandler({ action: 'getStatus' }, ctx.makeOwnerCtx());
    expect(initialStatus.ok).toBe(true);
    expect(initialStatus.provisioned).toBe(false);
    expect(initialStatus.payableDisplayAllowed).toBe(false);

    // Owner issues one-time challenge
    const ch = await ctx.adminHandler({ action: 'issueChallenge' }, ctx.makeOwnerCtx());
    expect(ch.ok).toBe(true);
    expect(ch.scope).toBe(COMMERCIAL_CONFIG_CHALLENGE_SCOPE);
    expect(ch.challenge).toMatch(/^[0-9a-f]{64}$/);
    expect(ch.ttlSeconds).toBe(COMMERCIAL_CONFIG_CHALLENGE_TTL_SECONDS);

    // Attempting ACTIVE_LIVE is rejected BEFORE consuming challenge
    await expect(
      ctx.adminHandler(
        {
          action: 'updateConfig',
          challenge: ch.challenge,
          expectedConfigVersion: 0,
          config: makeSyntheticConfigPayload(
            SYNTHETIC_WALLET_A,
            COMMERCIAL_CONFIG_STATUSES.ACTIVE_LIVE
          ),
        },
        ctx.makeOwnerCtx()
      )
    ).rejects.toMatchObject({ parameters: { code: 'LIVE_MODE_DISABLED_IN_PHASE' } });

    // Same challenge still succeeds with valid ACTIVE_DRY_RUN synthetic config
    const updated = await ctx.adminHandler(
      {
        action: 'updateConfig',
        challenge: ch.challenge,
        expectedConfigVersion: 0,
        config: makeSyntheticConfigPayload(
          SYNTHETIC_WALLET_A,
          COMMERCIAL_CONFIG_STATUSES.ACTIVE_DRY_RUN
        ),
      },
      ctx.makeOwnerCtx()
    );
    expect(updated.ok).toBe(true);
    expect(updated.config!.configVersion).toBe(1);
    expect(updated.previousConfigVersion).toBe(0);

    // Replay of consumed challenge rejected
    await expect(
      ctx.adminHandler(
        {
          action: 'updateConfig',
          challenge: ch.challenge,
          expectedConfigVersion: 1,
          config: makeSyntheticConfigPayload(SYNTHETIC_WALLET_B),
        },
        ctx.makeOwnerCtx()
      )
    ).rejects.toMatchObject({ parameters: { code: 'CHALLENGE_INVALID_OR_REPLAYED' } });

    // CAS mismatch rejected
    const ch2 = await ctx.adminHandler({ action: 'issueChallenge' }, ctx.makeOwnerCtx());
    await expect(
      ctx.adminHandler(
        {
          action: 'updateConfig',
          challenge: ch2.challenge,
          expectedConfigVersion: 0, // stale! actual is 1
          config: makeSyntheticConfigPayload(SYNTHETIC_WALLET_B),
        },
        ctx.makeOwnerCtx()
      )
    ).rejects.toMatchObject({ parameters: { code: 'CONFIG_VERSION_MISMATCH' } });

    // Expired challenge rejected
    const ch3 = await ctx.adminHandler({ action: 'issueChallenge' }, ctx.makeOwnerCtx());
    ctx.advanceMs((COMMERCIAL_CONFIG_CHALLENGE_TTL_SECONDS + 5) * 1000);
    await expect(
      ctx.adminHandler(
        {
          action: 'updateConfig',
          challenge: ch3.challenge,
          expectedConfigVersion: 1,
          config: makeSyntheticConfigPayload(SYNTHETIC_WALLET_B),
        },
        ctx.makeOwnerCtx()
      )
    ).rejects.toMatchObject({ parameters: { code: 'CHALLENGE_EXPIRED' } });

    // Confirm KV state preserved at v1 wallet A and audit logs written
    const loaded = await loadCommercialPaymentConfig(ctx.kvClient, { consistent: true });
    expect(loaded.ok).toBe(true);
    expect(loaded.config?.configVersion).toBe(1);
    expect(loaded.config?.receiverWallet).toBe(SYNTHETIC_WALLET_A);
    expect(COMMERCIAL_CONFIG_KV_KEY).toBe('config:commercial_payment');

    const logs = await ctx.dbClient.select().from(auditLogs).all();
    expect(logs.some((l: any) => l.action === 'COMMERCIAL_CONFIG_UPDATED')).toBe(true);
    expect(logs.some((l: any) => l.action === 'COMMERCIAL_CONFIG_ACCESS_DENIED')).toBe(true);
  });

  it('12. maintains strict non-interference with Trial and stg_* tables and zero partial unique indexes in commercial schema', async () => {
    const ctx = trackCtx(createCommercialTestContext());
    const nowIso = new Date(ctx.getNowMs()).toISOString();
    await seedCanonicalPlans(ctx.dbClient, nowIso);
    const { alice } = await seedSyntheticUsers(ctx.dbClient, nowIso);
    await seedActiveDryRunConfig(ctx.kvClient, SYNTHETIC_WALLET_A, nowIso);

    // Commercial tables must use zero partial unique indexes (`whereClause`)
    for (const tbl of COMMERCIAL_TABLES) {
      for (const c of tbl.__constraints) {
        expect(c.whereClause).toBeUndefined();
      }
    }
    expect(COMMERCIAL_TABLE_NAMES).toHaveLength(10);

    await createOrReuseOrder(
      {
        userId: alice.id,
        telegramId: alice.telegramId,
        planCode: 'EDGE_1M',
        idempotencyKey: 'idem-iso-001',
      },
      ctx.deps
    );

    // Trial tables (`devices`, `trial_activations`) untouched
    expect(await ctx.dbClient.select().from(devices).all()).toHaveLength(0);
    expect(await ctx.dbClient.select().from(trialActivations).all()).toHaveLength(0);

    // All 11 `stg_*` tables remain completely empty
    for (const tblName of SYNTHETIC_PROBE_TABLE_NAMES) {
      const countRow = ctx.rawSqlite
        .prepare(`SELECT COUNT(*) AS cnt FROM "${tblName}"`)
        .get() as { cnt: number };
      expect(countRow.cnt).toBe(0);
    }

    // Foreign key check passes under PRAGMA foreign_keys = ON
    expect(ctx.dbClient.getForeignKeyPragma()).toBe(1);
    expect(ctx.dbClient.checkForeignKeys()).toHaveLength(0);
  });

  it('13. handles race conditions safely across concurrent create, cancel, and challenge consumption', async () => {
    const ctx = trackCtx(createCommercialTestContext());
    const nowIso = new Date(ctx.getNowMs()).toISOString();
    await seedCanonicalPlans(ctx.dbClient, nowIso);
    const { alice } = await seedSyntheticUsers(ctx.dbClient, nowIso);
    await seedActiveDryRunConfig(ctx.kvClient, SYNTHETIC_WALLET_A, nowIso);

    // Concurrent createOrReuseOrder with two distinct idempotency keys
    const [r1, r2] = await Promise.all([
      createOrReuseOrder(
        {
          userId: alice.id,
          telegramId: alice.telegramId,
          planCode: 'EDGE_1M',
          idempotencyKey: 'idem-race-create-01',
        },
        ctx.deps
      ),
      createOrReuseOrder(
        {
          userId: alice.id,
          telegramId: alice.telegramId,
          planCode: 'EDGE_1M',
          idempotencyKey: 'idem-race-create-02',
        },
        ctx.deps
      ),
    ]);
    expect(r1.ok).toBe(true);
    expect(r2.ok).toBe(true);
    expect(r1.order.orderCode).toBe(r2.order.orderCode);
    expect([r1.reused, r2.reused].sort()).toEqual([false, true]);
    expect(await ctx.dbClient.select().from(orders).all()).toHaveLength(1);

    // Concurrent cancelOrder on the same open order
    const [c1, c2] = await Promise.all([
      cancelOrder(
        {
          userId: alice.id,
          telegramId: alice.telegramId,
          orderCode: r1.order.orderCode,
        },
        ctx.deps
      ),
      cancelOrder(
        {
          userId: alice.id,
          telegramId: alice.telegramId,
          orderCode: r1.order.orderCode,
        },
        ctx.deps
      ),
    ]);
    expect(c1.ok && c2.ok).toBe(true);
    expect([Boolean(c1.alreadyCancelled), Boolean(c2.alreadyCancelled)].sort()).toEqual([
      false,
      true,
    ]);

    // Concurrent config updates reusing a single one-time challenge
    const ch = await ctx.adminHandler({ action: 'issueChallenge' }, ctx.makeOwnerCtx());
    const results = await Promise.allSettled([
      ctx.adminHandler(
        {
          action: 'updateConfig',
          challenge: ch.challenge,
          expectedConfigVersion: 1,
          config: makeSyntheticConfigPayload(SYNTHETIC_WALLET_B),
        },
        ctx.makeOwnerCtx()
      ),
      ctx.adminHandler(
        {
          action: 'updateConfig',
          challenge: ch.challenge,
          expectedConfigVersion: 1,
          config: makeSyntheticConfigPayload(SYNTHETIC_WALLET_B),
        },
        ctx.makeOwnerCtx()
      ),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const rejected = results.find((r) => r.status === 'rejected') as PromiseRejectedResult;
    expect(rejected.reason.parameters.code).toBe('CHALLENGE_INVALID_OR_REPLAYED');
  });

  it('14. recovers crashed in_progress idempotency leases after expiry while blocking active leases', async () => {
    const ctx = trackCtx(createCommercialTestContext());
    const nowIso = new Date(ctx.getNowMs()).toISOString();
    await seedCanonicalPlans(ctx.dbClient, nowIso);
    const { alice } = await seedSyntheticUsers(ctx.dbClient, nowIso);
    await seedActiveDryRunConfig(ctx.kvClient, SYNTHETIC_WALLET_A, nowIso);

    // First create an active order normally
    const existing = await createOrReuseOrder(
      {
        userId: alice.id,
        telegramId: alice.telegramId,
        planCode: 'EDGE_1M',
        idempotencyKey: 'idem-crash-seed-001',
      },
      ctx.deps
    );
    expect(existing.ok).toBe(true);

    // Read the exact requestHash produced by the matching request
    const seedRow = await ctx.dbClient
      .select()
      .from(commercialIdempotency)
      .where(eq(commercialIdempotency.idempotencyKey, 'idem-crash-seed-001'))
      .get();

    // Simulate a crashed mid-flight worker holding an `in_progress` lease
    const crashedKey = 'idem-crash-recover-01';
    await ctx.dbClient
      .insert(commercialIdempotency)
      .values({
        scope: ORDER_IDEMPOTENCY_SCOPE,
        idempotencyKey: crashedKey,
        actorId: String(alice.id),
        requestHash: seedRow.requestHash,
        status: 'in_progress',
        leaseOwner: 'crashed_worker_01',
        leaseExpiresAt: new Date(ctx.getNowMs() + ORDER_IDEMPOTENCY_LEASE_MS).toISOString(),
        createdAt: nowIso,
        updatedAt: nowIso,
        expiresAt: new Date(ctx.getNowMs() + 3600_000).toISOString(),
      })
      .run();

    // Active lease blocks concurrent duplicate
    const blocked = await createOrReuseOrder(
      {
        userId: alice.id,
        telegramId: alice.telegramId,
        planCode: 'EDGE_1M',
        idempotencyKey: crashedKey,
      },
      ctx.deps
    );
    expect(blocked.ok).toBe(false);
    expect(blocked.code).toBe('IDEMPOTENCY_IN_PROGRESS');

    // Advance clock past lease expiration -> takeover succeeds & recovers existing open order
    ctx.advanceMs(ORDER_IDEMPOTENCY_LEASE_MS + 1_000);
    const recovered = await createOrReuseOrder(
      {
        userId: alice.id,
        telegramId: alice.telegramId,
        planCode: 'EDGE_1M',
        idempotencyKey: crashedKey,
      },
      ctx.deps
    );
    expect(recovered.ok).toBe(true);
    expect(recovered.reused).toBe(true);
    expect(recovered.recoveredStaleLease).toBe(true);
    expect(recovered.order.orderCode).toBe(existing.order.orderCode);
  });
});
