import Database from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';
import { createGetActiveOrderHandler } from '../endpoints/getActiveOrder.js';
import { createGetCommercialConfigHandler } from '../endpoints/getCommercialConfig.js';
import { createGetOrderHandler } from '../endpoints/getOrder.js';
import { createGetOrderPaymentStatusHandler } from '../endpoints/getOrderPaymentStatus.js';
import { createListOrdersHandler } from '../endpoints/listOrders.js';
import { createListPlansHandler } from '../endpoints/listPlans.js';
import {
  COMMERCIAL_CHAIN_ID,
  COMMERCIAL_CONFIG_STATUSES,
  COMMERCIAL_MIN_CONFIRMATIONS,
  COMMERCIAL_NETWORK,
  COMMERCIAL_TOKEN_CONTRACT,
  COMMERCIAL_TOKEN_DECIMALS,
  OWNER_APPROVED_RECEIVER_WALLET,
  saveCommercialPaymentConfig,
} from '../lib/commercialConfig.js';
import {
  ORDER_STATUSES,
  createOrReuseOrder,
  seedCanonicalPlans,
} from '../lib/commercialOrders.js';
import { ConfiguredBackendOwnerTelegramId } from '../lib/ownerConfig.js';
import {
  ERC20_TRANSFER_TOPIC,
  POLYGON_BRIDGED_USDCE_CONTRACT,
  POLYGON_CHAIN_ID,
  POLYGON_NATIVE_USDC_CONTRACT,
  VERIFICATION_OUTCOMES,
  VERIFY_LOCK_LEASE_MS,
  verifyPolygonPaymentWithRpc,
} from '../lib/polygonVerifier.js';
import {
  COMMERCIAL_FOREIGN_KEYS,
  COMMERCIAL_TABLES,
  SCHEMA_FOREIGN_KEYS,
  SYNTHETIC_FOREIGN_KEYS,
  SYNTHETIC_PROBE_TABLES,
} from '../lib/schemaMetadata.js';
import {
  WALLET_OWNERSHIP_GATE_KV_KEY,
  WALLET_OWNERSHIP_STATUSES,
  buildPendingWalletOwnershipGateRecord,
  evaluateWalletOwnershipGate,
  loadWalletOwnershipGateStatus,
  validateWalletOwnershipAttestationRecord,
} from '../lib/walletOwnershipGate.js';
import {
  auditLogs,
  devices,
  entityFences,
  licenseHistory,
  licenses,
  orders,
  payments,
  requestNonces,
  subscriptions,
  trialActivations,
  users,
} from '../schema.js';
import {
  createStrictDocumentedKvStore,
  createTgcloudSqliteClient,
  setActiveTestSdkRuntime,
} from '../testing/tgcloudSqliteRuntime.js';

// Strictly synthetic wallets ONLY — NEVER use real production owner wallet in order/tx mocks.
const SYNTHETIC_RECEIVER = '0x1111111111111111111111111111111111111111';
const SYNTHETIC_WRONG_RECEIVER = '0x2222222222222222222222222222222222222222';
const SYNTHETIC_SENDER = '0x3333333333333333333333333333333333333333';

const TX_HASH_1 = '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const TX_HASH_2 = '0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
const TX_HASH_3 = '0xcccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc';

const OWNER_ID = ConfiguredBackendOwnerTelegramId;
const BASE_NOW_SEC = 1_765_500_000;
const BASE_NOW_MS = BASE_NOW_SEC * 1000;

const TRIAL_TABLES = [users, devices, trialActivations, requestNonces, auditLogs];
const ALL_SCHEMA_TABLES = [...TRIAL_TABLES, ...SYNTHETIC_PROBE_TABLES, ...COMMERCIAL_TABLES];
const ALL_FOREIGN_KEYS = [
  ...SCHEMA_FOREIGN_KEYS,
  ...SYNTHETIC_FOREIGN_KEYS,
  ...COMMERCIAL_FOREIGN_KEYS,
];

function padAddressTopic(address: string): string {
  return `0x${'0'.repeat(24)}${address.toLowerCase().replace(/^0x/, '')}`;
}

function encodeUint256Data(amount: number | bigint): string {
  return `0x${BigInt(amount).toString(16).padStart(64, '0')}`;
}

function makeReceipt({
  txHash = TX_HASH_1,
  status = '0x1',
  blockNumber = '0x100', // 256
  contractAddress = POLYGON_NATIVE_USDC_CONTRACT,
  from = SYNTHETIC_SENDER,
  to = SYNTHETIC_RECEIVER,
  amountMicro,
}: {
  txHash?: string;
  status?: string;
  blockNumber?: string;
  contractAddress?: string;
  from?: string;
  to?: string;
  amountMicro: number | bigint;
}) {
  return {
    transactionHash: txHash,
    status,
    blockNumber,
    from,
    to: contractAddress,
    logs: [
      {
        address: contractAddress,
        topics: [ERC20_TRANSFER_TOPIC, padAddressTopic(from), padAddressTopic(to)],
        data: encodeUint256Data(amountMicro),
      },
    ],
  };
}

function makeMockRpc({
  chainId = POLYGON_CHAIN_ID,
  receipt,
  latestBlockNumber = 256 + COMMERCIAL_MIN_CONFIRMATIONS, // 286 -> 31 confirmations
  blockTimestamp = BASE_NOW_SEC + 120,
}: {
  chainId?: number | null;
  receipt?: any;
  latestBlockNumber?: number | null;
  blockTimestamp?: number | null;
}) {
  return {
    async getChainId() {
      return chainId as number;
    },
    async getTransactionReceipt(_txHash: string) {
      return receipt;
    },
    async getLatestBlockNumber() {
      return latestBlockNumber as number;
    },
    async getBlockTimestamp(_blockNumberHex: string) {
      return blockTimestamp;
    },
  };
}

function createTestEnv(initialNowMs = BASE_NOW_MS) {
  let currentNowMs = initialNowMs;
  const rawSqlite = new Database(':memory:');
  const dbClient = createTgcloudSqliteClient(rawSqlite);
  dbClient.applySchema(ALL_SCHEMA_TABLES, ALL_FOREIGN_KEYS);
  const kvClient = createStrictDocumentedKvStore();

  setActiveTestSdkRuntime({ db: dbClient, kv: kvClient });

  const makeCtx = (telegramId: string, authDateOffsetSec = 0) => ({
    initData: {
      user: { id: Number(telegramId), username: `u_${telegramId}` },
      auth_date: Math.floor(currentNowMs / 1000) + authDateOffsetSec,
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
    deps,
    makeCtx,
    getNowMs: () => currentNowMs,
    advanceMs: (ms: number) => {
      currentNowMs += ms;
    },
    close: () => rawSqlite.close(),
  };
}

const openEnvs: Array<ReturnType<typeof createTestEnv>> = [];
function trackEnv(env: ReturnType<typeof createTestEnv>) {
  openEnvs.push(env);
  return env;
}

afterEach(() => {
  while (openEnvs.length > 0) {
    openEnvs.pop()?.close();
  }
});

async function seedEnvWithOrder(
  env: ReturnType<typeof createTestEnv>,
  options: {
    configStatus?: string;
    expectedSenderWallet?: string | null;
    planCode?: string;
    idemKey?: string;
  } = {}
) {
  const nowIso = new Date(env.getNowMs()).toISOString();
  await seedCanonicalPlans(env.dbClient, nowIso);

  const insertedUsers = await env.dbClient
    .insert(users)
    .values([
      {
        telegramId: '8100001',
        username: 'alice',
        firstName: 'Alice',
        status: 'active',
        createdAt: nowIso,
        updatedAt: nowIso,
      },
      {
        telegramId: '8100002',
        username: 'bob',
        firstName: 'Bob',
        status: 'active',
        createdAt: nowIso,
        updatedAt: nowIso,
      },
    ])
    .returning();

  const alice = insertedUsers[0]!;
  const bob = insertedUsers[1]!;

  await saveCommercialPaymentConfig(
    env.kvClient,
    {
      chainId: COMMERCIAL_CHAIN_ID,
      network: COMMERCIAL_NETWORK,
      tokenContract: COMMERCIAL_TOKEN_CONTRACT,
      tokenDecimals: COMMERCIAL_TOKEN_DECIMALS,
      receiverWallet: SYNTHETIC_RECEIVER,
      status: options.configStatus ?? COMMERCIAL_CONFIG_STATUSES.ACTIVE_DRY_RUN,
    },
    { expectedConfigVersion: 0, updatedByTelegramId: OWNER_ID, nowIso }
  );

  let order = null;
  if ((options.configStatus ?? COMMERCIAL_CONFIG_STATUSES.ACTIVE_DRY_RUN) === COMMERCIAL_CONFIG_STATUSES.ACTIVE_DRY_RUN) {
    const orderRes = await createOrReuseOrder(
      {
        userId: alice.id,
        telegramId: alice.telegramId,
        planCode: options.planCode ?? 'EDGE_1M',
        idempotencyKey: options.idemKey ?? 'idem-p5723-0001',
        ...(options.expectedSenderWallet !== undefined
          ? { expectedSenderWallet: options.expectedSenderWallet }
          : {}),
      },
      env.deps
    );
    expect(orderRes.ok).toBe(true);
    order = orderRes.order;
  }

  return { alice, bob, order, nowIso };
}

async function assertZeroLicenseOrSubscriptionSideEffects(
  dbClient: ReturnType<typeof createTgcloudSqliteClient>
) {
  expect(await dbClient.select().from(subscriptions).all()).toHaveLength(0);
  expect(await dbClient.select().from(licenses).all()).toHaveLength(0);
  expect(await dbClient.select().from(licenseHistory).all()).toHaveLength(0);
}

describe('Phase 57.2.3 — Scope A: Independent Wallet Ownership Gate', () => {
  it('keeps PENDING_OWNER_VERIFICATION locked and blocks ACTIVE_LIVE regardless of attestation record', async () => {
    const env = trackEnv(createTestEnv());
    const pending = buildPendingWalletOwnershipGateRecord();
    expect(pending.status).toBe(WALLET_OWNERSHIP_STATUSES.PENDING_OWNER_VERIFICATION);
    expect(pending.walletAddress).toBe(OWNER_APPROVED_RECEIVER_WALLET);
    expect(pending.verifiedAt).toBeNull();
    expect(pending.proofMethod).toBeNull();

    const evalPending = evaluateWalletOwnershipGate(pending);
    expect(evalPending.allowedForActiveLive).toBe(false);
    expect(evalPending.code).toBe('WALLET_OWNERSHIP_PENDING_VERIFICATION');

    const kvDefault = await loadWalletOwnershipGateStatus(env.kvClient);
    expect(kvDefault.status).toBe(WALLET_OWNERSHIP_STATUSES.PENDING_OWNER_VERIFICATION);
    expect(kvDefault.allowedForActiveLive).toBe(false);

    // Rejects forbidden secret fields such as privateKey
    const badSecretField = validateWalletOwnershipAttestationRecord({
      ...pending,
      privateKey: 'forbidden',
    });
    expect(badSecretField.ok).toBe(false);
    expect(badSecretField.code).toBe('GATE_UNEXPECTED_FIELD');

    // Rejects non-owner verifier
    const badOwner = validateWalletOwnershipAttestationRecord({
      schemaVersion: 'wallet-ownership-gate-v1',
      walletAddress: OWNER_APPROVED_RECEIVER_WALLET,
      chainId: 137,
      status: WALLET_OWNERSHIP_STATUSES.VERIFIED_BY_OWNER,
      proofMethod: 'EIP191_PERSONAL_SIGN_OUT_OF_BAND',
      challengeRef: 'chal-ref-001',
      proofDigestSha256: 'a'.repeat(64),
      verifiedByTelegramId: '999999999',
      verifiedAt: new Date(BASE_NOW_MS).toISOString(),
      auditTrailRef: 'audit-ref-001',
    });
    expect(badOwner.ok).toBe(false);
    expect(badOwner.code).toBe('GATE_VERIFIER_NOT_OWNER');

    // Even with structurally valid owner attestation, Phase 57.2.3 keeps ACTIVE_LIVE disabled
    const validAttestation = {
      schemaVersion: 'wallet-ownership-gate-v1',
      walletAddress: OWNER_APPROVED_RECEIVER_WALLET,
      chainId: 137,
      status: WALLET_OWNERSHIP_STATUSES.VERIFIED_BY_OWNER,
      proofMethod: 'EIP191_PERSONAL_SIGN_OUT_OF_BAND',
      challengeRef: 'chal-ref-001',
      proofDigestSha256: 'b'.repeat(64),
      verifiedByTelegramId: OWNER_ID,
      verifiedAt: new Date(BASE_NOW_MS).toISOString(),
      auditTrailRef: 'audit-ref-001',
    };
    await env.kvClient.set(WALLET_OWNERSHIP_GATE_KV_KEY, validAttestation);
    const gateEval = await loadWalletOwnershipGateStatus(env.kvClient);
    expect(gateEval.status).toBe(WALLET_OWNERSHIP_STATUSES.VERIFIED_BY_OWNER);
    expect(gateEval.allowedForActiveLive).toBe(false);
    expect(gateEval.code).toBe('LIVE_MODE_DISABLED_IN_PHASE');
  });
});

describe('Phase 57.2.3 — Scope B: Canonical Commercial Read APIs', () => {
  it('enforces verified Telegram initData identity, ownership isolation, secret scrubbing, and fail-closed errors', async () => {
    const env = trackEnv(createTestEnv());
    const { alice, bob, order } = await seedEnvWithOrder(env);

    const getConfig = createGetCommercialConfigHandler(env.deps);
    const listPlans = createListPlansHandler(env.deps);
    const getActiveOrder = createGetActiveOrderHandler(env.deps);
    const getOrder = createGetOrderHandler(env.deps);
    const listOrders = createListOrdersHandler(env.deps);
    const getOrderPaymentStatus = createGetOrderPaymentStatusHandler(env.deps);

    // Reject missing initData & spoofed telegramId input
    await expect(getCommercialConfigSafe(getConfig, {}, {})).rejects.toMatchObject({
      parameters: { code: 'UNAUTHORIZED' },
    });
    await expect(
      getOrder({ orderCode: order.orderCode, telegramId: alice.telegramId }, env.makeCtx(bob.telegramId))
    ).rejects.toMatchObject({ parameters: { code: 'UNEXPECTED_PAYLOAD_FIELD' } });
    await expect(
      listOrders({ userId: alice.id }, env.makeCtx(bob.telegramId))
    ).rejects.toMatchObject({ parameters: { code: 'UNEXPECTED_PAYLOAD_FIELD' } });

    // Stale auth_date rejected
    await expect(
      listPlans({}, env.makeCtx(alice.telegramId, -301))
    ).rejects.toMatchObject({ parameters: { code: 'AUTH_DATE_EXPIRED' } });

    // getCommercialConfig never leaks updatedByTelegramId and enforces DRY_RUN
    const cfgRes = await getConfig({}, env.makeCtx(alice.telegramId));
    expect(cfgRes.ok).toBe(true);
    expect(cfgRes.paymentMode).toBe('DRY_RUN');
    expect(cfgRes.livePaymentsEnabled).toBe(false);
    expect(cfgRes.minConfirmations).toBe(COMMERCIAL_MIN_CONFIRMATIONS);
    expect((cfgRes as Record<string, unknown>).updatedByTelegramId).toBeUndefined();
    expect(cfgRes.walletOwnershipGateStatus).toBe(
      WALLET_OWNERSHIP_STATUSES.PENDING_OWNER_VERIFICATION
    );

    // When config status is PENDING_OWNER_VERIFICATION, receiverWallet MUST be null
    await saveCommercialPaymentConfig(
      env.kvClient,
      {
        chainId: COMMERCIAL_CHAIN_ID,
        network: COMMERCIAL_NETWORK,
        tokenContract: COMMERCIAL_TOKEN_CONTRACT,
        tokenDecimals: COMMERCIAL_TOKEN_DECIMALS,
        receiverWallet: SYNTHETIC_RECEIVER,
        status: COMMERCIAL_CONFIG_STATUSES.PENDING_OWNER_VERIFICATION,
      },
      { expectedConfigVersion: 1, updatedByTelegramId: OWNER_ID, nowIso: new Date(env.getNowMs()).toISOString() }
    );
    const pendingCfgRes = await getConfig({}, env.makeCtx(alice.telegramId));
    expect(pendingCfgRes.payableDisplayAllowed).toBe(false);
    expect(pendingCfgRes.receiverWallet).toBeNull();

    // Restore ACTIVE_DRY_RUN synthetic config for verifier/status reads
    await saveCommercialPaymentConfig(
      env.kvClient,
      {
        chainId: COMMERCIAL_CHAIN_ID,
        network: COMMERCIAL_NETWORK,
        tokenContract: COMMERCIAL_TOKEN_CONTRACT,
        tokenDecimals: COMMERCIAL_TOKEN_DECIMALS,
        receiverWallet: SYNTHETIC_RECEIVER,
        status: COMMERCIAL_CONFIG_STATUSES.ACTIVE_DRY_RUN,
      },
      { expectedConfigVersion: 2, updatedByTelegramId: OWNER_ID, nowIso: new Date(env.getNowMs()).toISOString() }
    );

    // listPlans returns 4 sorted canonical plans
    const plansRes = await listPlans({}, env.makeCtx(alice.telegramId));
    expect(plansRes.ok).toBe(true);
    expect(plansRes.plans.map((p: any) => p.code)).toEqual([
      'EDGE_1M',
      'EDGE_3M',
      'EDGE_6M',
      'EDGE_12M',
    ]);

    // Alice can read her own active order, order detail, listOrders, and payment status
    const activeRes = await getActiveOrder({}, env.makeCtx(alice.telegramId));
    expect(activeRes.ok).toBe(true);
    expect(activeRes.order!.orderCode).toBe(order.orderCode);

    const detailRes = await getOrder({ orderCode: order.orderCode }, env.makeCtx(alice.telegramId));
    expect(detailRes.ok).toBe(true);
    expect(detailRes.order!.orderCode).toBe(order.orderCode);

    const listRes = await listOrders(
      { limit: 10, status: ORDER_STATUSES.DRAFT_PHASE0 },
      env.makeCtx(alice.telegramId)
    );
    expect(listRes.ok).toBe(true);
    expect(listRes.total).toBe(1);

    const statusRes = await getOrderPaymentStatus(
      { orderCode: order.orderCode },
      env.makeCtx(alice.telegramId)
    );
    expect(statusRes.ok).toBe(true);
    expect(statusRes.payment).toBeNull();
    expect(statusRes.licenseIssued).toBe(false);
    expect(statusRes.subscriptionUpdated).toBe(false);

    // Bob CANNOT view Alice's order or payment status
    await expect(
      getOrder({ orderCode: order.orderCode }, env.makeCtx(bob.telegramId))
    ).rejects.toMatchObject({ parameters: { code: 'ORDER_NOT_FOUND' } });
    await expect(
      getOrderPaymentStatus({ orderCode: order.orderCode }, env.makeCtx(bob.telegramId))
    ).rejects.toMatchObject({ parameters: { code: 'ORDER_NOT_FOUND' } });
    const bobList = await listOrders({}, env.makeCtx(bob.telegramId));
    expect(bobList.orders).toHaveLength(0);
    expect(bobList.total).toBe(0);
  });
});

async function getCommercialConfigSafe(handler: any, input: any, ctx: any) {
  return handler(input, ctx);
}

describe('Phase 57.2.3 — Scope C: Polygon PoS Native USDC Verifier (All 17 Mandatory Tests)', () => {
  it('1 & 3 & 17. accepts valid Polygon chainId 137 Native USDC transfer in DRY_RUN and NEVER issues License or Subscription', async () => {
    const env = trackEnv(createTestEnv());
    const { alice, order } = await seedEnvWithOrder(env, {
      expectedSenderWallet: SYNTHETIC_SENDER,
    });

    const rpcProvider = makeMockRpc({
      chainId: 137,
      receipt: makeReceipt({
        txHash: TX_HASH_1,
        amountMicro: order.snapshot.payableAmountUsdcMicro,
      }),
      latestBlockNumber: 256 + COMMERCIAL_MIN_CONFIRMATIONS,
      blockTimestamp: BASE_NOW_SEC + 60,
    });

    const res = await verifyPolygonPaymentWithRpc(
      {
        orderCode: order.orderCode,
        txHash: TX_HASH_1,
        userId: alice.id,
        telegramId: alice.telegramId,
      },
      { ...env.deps, rpcProvider }
    );

    expect(res.ok).toBe(true);
    expect(res.outcome).toBe(VERIFICATION_OUTCOMES.VERIFIED_DRY_RUN);
    expect(res.code).toBe('VERIFIED_DRY_RUN');
    expect(res.paymentMode).toBe('DRY_RUN');
    expect(res.subscriptionUpdated).toBe(false);
    expect(res.licenseIssued).toBe(false);
    const verifiedPayment = (res as { payment: { status: string; tokenContract: string; amountUsdcMicro: number } }).payment;
    expect(verifiedPayment.status).toBe('verifying');
    expect(verifiedPayment.tokenContract).toBe(POLYGON_NATIVE_USDC_CONTRACT);
    expect(verifiedPayment.amountUsdcMicro).toBe(order.snapshot.payableAmountUsdcMicro);

    // Order itself stays non-confirmed in DRY_RUN and read endpoint reflects payment without license
    const statusHandler = createGetOrderPaymentStatusHandler(env.deps);
    const readStatus = await statusHandler(
      { orderCode: order.orderCode },
      env.makeCtx(alice.telegramId)
    );
    expect(readStatus.payment!.txHash).toBe(TX_HASH_1);
    expect(readStatus.licenseIssued).toBe(false);
    expect(readStatus.subscriptionUpdated).toBe(false);

    await assertZeroLicenseOrSubscriptionSideEffects(env.dbClient);
  });

  it('2. rejects wrong chainId', async () => {
    const env = trackEnv(createTestEnv());
    const { alice, order } = await seedEnvWithOrder(env);
    const rpcProvider = makeMockRpc({
      chainId: 1, // Ethereum mainnet, not Polygon PoS
      receipt: makeReceipt({ amountMicro: order.snapshot.payableAmountUsdcMicro }),
    });

    const res = await verifyPolygonPaymentWithRpc(
      { orderCode: order.orderCode, txHash: TX_HASH_1, userId: alice.id, telegramId: alice.telegramId },
      { ...env.deps, rpcProvider }
    );
    expect(res.ok).toBe(false);
    expect(res.outcome).toBe(VERIFICATION_OUTCOMES.REJECTED);
    expect(res.code).toBe('WRONG_CHAIN_ID');
    await assertZeroLicenseOrSubscriptionSideEffects(env.dbClient);
  });

  it('4. explicitly rejects bridged USDC.e contract', async () => {
    const env = trackEnv(createTestEnv());
    const { alice, order } = await seedEnvWithOrder(env);
    const rpcProvider = makeMockRpc({
      receipt: makeReceipt({
        contractAddress: POLYGON_BRIDGED_USDCE_CONTRACT,
        amountMicro: order.snapshot.payableAmountUsdcMicro,
      }),
    });

    const res = await verifyPolygonPaymentWithRpc(
      { orderCode: order.orderCode, txHash: TX_HASH_1, userId: alice.id, telegramId: alice.telegramId },
      { ...env.deps, rpcProvider }
    );
    expect(res.ok).toBe(false);
    expect(res.outcome).toBe(VERIFICATION_OUTCOMES.REJECTED);
    expect(res.code).toBe('BRIDGED_USDCE_NOT_ACCEPTED');
    await assertZeroLicenseOrSubscriptionSideEffects(env.dbClient);
  });

  it('5. rejects wrong receiver wallet', async () => {
    const env = trackEnv(createTestEnv());
    const { alice, order } = await seedEnvWithOrder(env);
    const rpcProvider = makeMockRpc({
      receipt: makeReceipt({
        to: SYNTHETIC_WRONG_RECEIVER,
        amountMicro: order.snapshot.payableAmountUsdcMicro,
      }),
    });

    const res = await verifyPolygonPaymentWithRpc(
      { orderCode: order.orderCode, txHash: TX_HASH_1, userId: alice.id, telegramId: alice.telegramId },
      { ...env.deps, rpcProvider }
    );
    expect(res.ok).toBe(false);
    expect(res.outcome).toBe(VERIFICATION_OUTCOMES.REJECTED);
    expect(res.code).toBe('WRONG_RECEIVER');
    await assertZeroLicenseOrSubscriptionSideEffects(env.dbClient);
  });

  it('6. rejects underpaid and overpaid amounts against immutable snapshot', async () => {
    const env = trackEnv(createTestEnv());
    const { alice, order } = await seedEnvWithOrder(env);

    const underRpc = makeMockRpc({
      receipt: makeReceipt({ amountMicro: order.snapshot.payableAmountUsdcMicro - 1 }),
    });
    const underRes = await verifyPolygonPaymentWithRpc(
      { orderCode: order.orderCode, txHash: TX_HASH_1, userId: alice.id, telegramId: alice.telegramId },
      { ...env.deps, rpcProvider: underRpc }
    );
    expect(underRes.ok).toBe(false);
    expect(underRes.code).toBe('UNDERPAID_AMOUNT');

    const overRpc = makeMockRpc({
      receipt: makeReceipt({
        txHash: TX_HASH_2,
        amountMicro: order.snapshot.payableAmountUsdcMicro + 1,
      }),
    });
    const overRes = await verifyPolygonPaymentWithRpc(
      { orderCode: order.orderCode, txHash: TX_HASH_2, userId: alice.id, telegramId: alice.telegramId },
      { ...env.deps, rpcProvider: overRpc }
    );
    expect(overRes.ok).toBe(false);
    expect(overRes.code).toBe('OVERPAID_AMOUNT');
    await assertZeroLicenseOrSubscriptionSideEffects(env.dbClient);
  });

  it('7. rejects malformed TxHash', async () => {
    const env = trackEnv(createTestEnv());
    const { alice, order } = await seedEnvWithOrder(env);
    const rpcProvider = makeMockRpc({
      receipt: makeReceipt({ amountMicro: order.snapshot.payableAmountUsdcMicro }),
    });

    const res = await verifyPolygonPaymentWithRpc(
      { orderCode: order.orderCode, txHash: '0x1234-bad', userId: alice.id, telegramId: alice.telegramId },
      { ...env.deps, rpcProvider }
    );
    expect(res.ok).toBe(false);
    expect(res.code).toBe('INVALID_TX_HASH');
    await assertZeroLicenseOrSubscriptionSideEffects(env.dbClient);
  });

  it('8. rejects duplicate TxHash across same or different orders', async () => {
    const env = trackEnv(createTestEnv());
    const { alice, bob, order } = await seedEnvWithOrder(env);
    const bobOrderRes = await createOrReuseOrder(
      {
        userId: bob.id,
        telegramId: bob.telegramId,
        planCode: 'EDGE_1M',
        idempotencyKey: 'idem-bob-dup-tx-1',
      },
      env.deps
    );
    expect(bobOrderRes.ok).toBe(true);

    const rpcProvider = makeMockRpc({
      receipt: makeReceipt({ txHash: TX_HASH_1, amountMicro: order.snapshot.payableAmountUsdcMicro }),
    });

    const first = await verifyPolygonPaymentWithRpc(
      { orderCode: order.orderCode, txHash: TX_HASH_1, userId: alice.id, telegramId: alice.telegramId },
      { ...env.deps, rpcProvider }
    );
    expect(first.ok).toBe(true);

    const dupSame = await verifyPolygonPaymentWithRpc(
      { orderCode: order.orderCode, txHash: TX_HASH_1, userId: alice.id, telegramId: alice.telegramId },
      { ...env.deps, rpcProvider }
    );
    expect(dupSame.ok).toBe(false);
    expect(dupSame.code).toBe('DUPLICATE_TX_HASH');

    const dupOther = await verifyPolygonPaymentWithRpc(
      {
        orderCode: bobOrderRes.order.orderCode,
        txHash: TX_HASH_1,
        userId: bob.id,
        telegramId: bob.telegramId,
      },
      { ...env.deps, rpcProvider }
    );
    expect(dupOther.ok).toBe(false);
    expect(dupOther.code).toBe('DUPLICATE_TX_HASH');
    await assertZeroLicenseOrSubscriptionSideEffects(env.dbClient);
  });

  it('9. rejects transaction mined before order creation window', async () => {
    const env = trackEnv(createTestEnv());
    const { alice, order } = await seedEnvWithOrder(env);
    const rpcProvider = makeMockRpc({
      receipt: makeReceipt({ amountMicro: order.snapshot.payableAmountUsdcMicro }),
      blockTimestamp: BASE_NOW_SEC - 120, // > 60s before order creation
    });

    const res = await verifyPolygonPaymentWithRpc(
      { orderCode: order.orderCode, txHash: TX_HASH_1, userId: alice.id, telegramId: alice.telegramId },
      { ...env.deps, rpcProvider }
    );
    expect(res.ok).toBe(false);
    expect(res.code).toBe('TX_PREDATES_ORDER');
    await assertZeroLicenseOrSubscriptionSideEffects(env.dbClient);
  });

  it('10. rejects transaction mined after order expiry', async () => {
    const env = trackEnv(createTestEnv());
    const { alice, order } = await seedEnvWithOrder(env);
    const expiresSec = Math.floor(Date.parse(order.expiresAt) / 1000);
    const rpcProvider = makeMockRpc({
      receipt: makeReceipt({ amountMicro: order.snapshot.payableAmountUsdcMicro }),
      blockTimestamp: expiresSec + 10,
    });

    const res = await verifyPolygonPaymentWithRpc(
      { orderCode: order.orderCode, txHash: TX_HASH_1, userId: alice.id, telegramId: alice.telegramId },
      { ...env.deps, rpcProvider }
    );
    expect(res.ok).toBe(false);
    expect(res.code).toBe('TX_AFTER_ORDER_EXPIRY');
    await assertZeroLicenseOrSubscriptionSideEffects(env.dbClient);
  });

  it('11. returns PENDING_CONFIRMATIONS when confirmations are below authoritative server threshold', async () => {
    const env = trackEnv(createTestEnv());
    const { alice, order } = await seedEnvWithOrder(env);
    const rpcProvider = makeMockRpc({
      receipt: makeReceipt({
        blockNumber: '0x100', // 256
        amountMicro: order.snapshot.payableAmountUsdcMicro,
      }),
      latestBlockNumber: 256 + COMMERCIAL_MIN_CONFIRMATIONS - 5, // 26 confirmations (< 30)
    });

    const res = await verifyPolygonPaymentWithRpc(
      { orderCode: order.orderCode, txHash: TX_HASH_1, userId: alice.id, telegramId: alice.telegramId },
      { ...env.deps, rpcProvider }
    );
    expect(res.ok).toBe(false);
    expect(res.outcome).toBe(VERIFICATION_OUTCOMES.PENDING_CONFIRMATIONS);
    expect(res.code).toBe('INSUFFICIENT_CONFIRMATIONS');
    expect(await env.dbClient.select().from(payments).all()).toHaveLength(0);

    // Client cannot override minConfirmations
    const overrideRes = await verifyPolygonPaymentWithRpc(
      {
        orderCode: order.orderCode,
        txHash: TX_HASH_1,
        userId: alice.id,
        telegramId: alice.telegramId,
        minConfirmations: 1,
      },
      { ...env.deps, rpcProvider }
    );
    expect(overrideRes.ok).toBe(false);
    expect(overrideRes.code).toBe('CLIENT_VERIFICATION_OVERRIDE_FORBIDDEN');
    await assertZeroLicenseOrSubscriptionSideEffects(env.dbClient);
  });

  it('12. fails closed as AMBIGUOUS_RETRYABLE on RPC timeout', async () => {
    const env = trackEnv(createTestEnv());
    const { alice, order } = await seedEnvWithOrder(env);
    const slowRpc = {
      async getChainId() {
        return 137;
      },
      async getTransactionReceipt() {
        await new Promise((resolve) => setTimeout(resolve, 200));
        return makeReceipt({ amountMicro: order.snapshot.payableAmountUsdcMicro });
      },
      async getLatestBlockNumber() {
        return 300;
      },
      async getBlockTimestamp() {
        return BASE_NOW_SEC + 60;
      },
    };

    const res = await verifyPolygonPaymentWithRpc(
      { orderCode: order.orderCode, txHash: TX_HASH_1, userId: alice.id, telegramId: alice.telegramId },
      { ...env.deps, rpcProvider: slowRpc, rpcTimeoutMs: 25 }
    );
    expect(res.ok).toBe(false);
    expect(res.outcome).toBe(VERIFICATION_OUTCOMES.AMBIGUOUS_RETRYABLE);
    expect(res.code).toBe('RPC_TIMEOUT');
    expect(await env.dbClient.select().from(payments).all()).toHaveLength(0);
    await assertZeroLicenseOrSubscriptionSideEffects(env.dbClient);
  });

  it('13. fails closed as AMBIGUOUS_RETRYABLE on incomplete or missing RPC responses', async () => {
    const env = trackEnv(createTestEnv());
    const { alice, order } = await seedEnvWithOrder(env);

    // Null receipt (submitted txHash alone never confirms)
    const nullReceiptRes = await verifyPolygonPaymentWithRpc(
      { orderCode: order.orderCode, txHash: TX_HASH_1, userId: alice.id, telegramId: alice.telegramId },
      { ...env.deps, rpcProvider: makeMockRpc({ receipt: null }) }
    );
    expect(nullReceiptRes.ok).toBe(false);
    expect(nullReceiptRes.outcome).toBe(VERIFICATION_OUTCOMES.AMBIGUOUS_RETRYABLE);
    expect(nullReceiptRes.code).toBe('RECEIPT_NOT_FOUND');

    // Receipt missing logs & status
    const incompleteReceiptRes = await verifyPolygonPaymentWithRpc(
      { orderCode: order.orderCode, txHash: TX_HASH_1, userId: alice.id, telegramId: alice.telegramId },
      {
        ...env.deps,
        rpcProvider: makeMockRpc({ receipt: { transactionHash: TX_HASH_1 } }),
      }
    );
    expect(incompleteReceiptRes.ok).toBe(false);
    expect(incompleteReceiptRes.outcome).toBe(VERIFICATION_OUTCOMES.AMBIGUOUS_RETRYABLE);
    expect(incompleteReceiptRes.code).toBe('RPC_INCOMPLETE_RESPONSE');

    // Missing blockTimestamp
    const missingTsRes = await verifyPolygonPaymentWithRpc(
      { orderCode: order.orderCode, txHash: TX_HASH_1, userId: alice.id, telegramId: alice.telegramId },
      {
        ...env.deps,
        rpcProvider: makeMockRpc({
          receipt: makeReceipt({ amountMicro: order.snapshot.payableAmountUsdcMicro }),
          blockTimestamp: null,
        }),
      }
    );
    expect(missingTsRes.ok).toBe(false);
    expect(missingTsRes.outcome).toBe(VERIFICATION_OUTCOMES.AMBIGUOUS_RETRYABLE);
    expect(missingTsRes.code).toBe('BLOCK_TIMESTAMP_MISSING');
    await assertZeroLicenseOrSubscriptionSideEffects(env.dbClient);
  });

  it('14. prevents concurrent verification race via entity_fences lock and recovers stale locks', async () => {
    const env = trackEnv(createTestEnv());
    const { alice, order } = await seedEnvWithOrder(env);

    let releaseRpc!: () => void;
    const rpcStarted = new Promise<void>((resolve) => {
      releaseRpc = resolve;
    });
    let allowFinish!: () => void;
    const gate = new Promise<void>((resolve) => {
      allowFinish = resolve;
    });

    const slowLockRpc = {
      async getChainId() {
        releaseRpc();
        await gate;
        return 137;
      },
      async getTransactionReceipt() {
        return makeReceipt({ txHash: TX_HASH_1, amountMicro: order.snapshot.payableAmountUsdcMicro });
      },
      async getLatestBlockNumber() {
        return 300;
      },
      async getBlockTimestamp() {
        return BASE_NOW_SEC + 60;
      },
    };

    const firstPromise = verifyPolygonPaymentWithRpc(
      { orderCode: order.orderCode, txHash: TX_HASH_1, userId: alice.id, telegramId: alice.telegramId },
      { ...env.deps, rpcProvider: slowLockRpc }
    );
    await rpcStarted;

    // Second concurrent call immediately hits active lock
    const secondRes = await verifyPolygonPaymentWithRpc(
      { orderCode: order.orderCode, txHash: TX_HASH_2, userId: alice.id, telegramId: alice.telegramId },
      {
        ...env.deps,
        rpcProvider: makeMockRpc({
          receipt: makeReceipt({ txHash: TX_HASH_2, amountMicro: order.snapshot.payableAmountUsdcMicro }),
        }),
      }
    );
    expect(secondRes.ok).toBe(false);
    expect(secondRes.outcome).toBe(VERIFICATION_OUTCOMES.AMBIGUOUS_RETRYABLE);
    expect(secondRes.code).toBe('VERIFICATION_IN_PROGRESS');

    allowFinish();
    const firstRes = await firstPromise;
    expect(firstRes.ok).toBe(true);

    // Lock released cleanly after completion
    expect(await env.dbClient.select().from(entityFences).all()).toHaveLength(0);

    // Crash-recovery test: stale lock left behind on a new order is taken over after lease expiry
    const secondOrderRes = await createOrReuseOrder(
      {
        userId: alice.id,
        telegramId: alice.telegramId,
        planCode: 'EDGE_3M',
        idempotencyKey: 'idem-stale-lock-order',
      },
      env.deps
    );
    expect(secondOrderRes.ok).toBe(true);
    const nowIso = new Date(env.getNowMs()).toISOString();
    await env.dbClient
      .insert(entityFences)
      .values({
        fenceKind: 'lock',
        entityType: 'order',
        entityId: secondOrderRes.order.orderCode,
        lockSlotKey: 'LOCK',
        lockHolder: 'crashed_verifier',
        state: 'active',
        expiresAt: new Date(env.getNowMs() + VERIFY_LOCK_LEASE_MS).toISOString(),
        createdAt: nowIso,
        updatedAt: nowIso,
      })
      .run();

    env.advanceMs(VERIFY_LOCK_LEASE_MS + 1_000);
    const recoveredRes = await verifyPolygonPaymentWithRpc(
      {
        orderCode: secondOrderRes.order.orderCode,
        txHash: TX_HASH_3,
        userId: alice.id,
        telegramId: alice.telegramId,
      },
      {
        ...env.deps,
        rpcProvider: makeMockRpc({
          receipt: makeReceipt({
            txHash: TX_HASH_3,
            amountMicro: secondOrderRes.order.snapshot.payableAmountUsdcMicro,
          }),
          blockTimestamp: Math.floor(env.getNowMs() / 1000),
        }),
      }
    );
    expect(recoveredRes.ok).toBe(true);
    expect((recoveredRes as { recoveredStaleLock?: boolean }).recoveredStaleLock).toBe(true);
    await assertZeroLicenseOrSubscriptionSideEffects(env.dbClient);
  });

  it('15. rejects tampered order snapshot before trusting on-chain values', async () => {
    const env = trackEnv(createTestEnv());
    const { alice, order } = await seedEnvWithOrder(env);

    env.rawSqlite
      .prepare(`UPDATE orders SET payable_amount_usdc_micro = 1 WHERE order_code = ?`)
      .run(order.orderCode);

    const res = await verifyPolygonPaymentWithRpc(
      { orderCode: order.orderCode, txHash: TX_HASH_1, userId: alice.id, telegramId: alice.telegramId },
      {
        ...env.deps,
        rpcProvider: makeMockRpc({ receipt: makeReceipt({ amountMicro: 1 }) }),
      }
    );
    expect(res.ok).toBe(false);
    expect(res.code).toBe('ORDER_SNAPSHOT_CORRUPTED');
    await assertZeroLicenseOrSubscriptionSideEffects(env.dbClient);
  });

  it('16. fails closed when RPC provider is absent or config is disabled / pending / missing', async () => {
    const env = trackEnv(createTestEnv());
    const { alice, order } = await seedEnvWithOrder(env);

    // No RPC provider -> live Polygon RPC disabled
    const noRpcRes = await verifyPolygonPaymentWithRpc(
      { orderCode: order.orderCode, txHash: TX_HASH_1, userId: alice.id, telegramId: alice.telegramId },
      env.deps
    );
    expect(noRpcRes.ok).toBe(false);
    expect(noRpcRes.code).toBe('RPC_PROVIDER_NOT_CONFIGURED');

    const rpcProvider = makeMockRpc({
      receipt: makeReceipt({ amountMicro: order.snapshot.payableAmountUsdcMicro }),
    });

    // Disabled config
    await saveCommercialPaymentConfig(
      env.kvClient,
      {
        chainId: COMMERCIAL_CHAIN_ID,
        network: COMMERCIAL_NETWORK,
        tokenContract: COMMERCIAL_TOKEN_CONTRACT,
        tokenDecimals: COMMERCIAL_TOKEN_DECIMALS,
        receiverWallet: SYNTHETIC_RECEIVER,
        status: COMMERCIAL_CONFIG_STATUSES.DISABLED,
      },
      { expectedConfigVersion: 1, updatedByTelegramId: OWNER_ID, nowIso: new Date(env.getNowMs()).toISOString() }
    );
    const disabledRes = await verifyPolygonPaymentWithRpc(
      { orderCode: order.orderCode, txHash: TX_HASH_1, userId: alice.id, telegramId: alice.telegramId },
      { ...env.deps, rpcProvider }
    );
    expect(disabledRes.ok).toBe(false);
    expect(disabledRes.code).toBe('CONFIG_DISABLED');

    // PENDING_OWNER_VERIFICATION config
    await saveCommercialPaymentConfig(
      env.kvClient,
      {
        chainId: COMMERCIAL_CHAIN_ID,
        network: COMMERCIAL_NETWORK,
        tokenContract: COMMERCIAL_TOKEN_CONTRACT,
        tokenDecimals: COMMERCIAL_TOKEN_DECIMALS,
        receiverWallet: SYNTHETIC_RECEIVER,
        status: COMMERCIAL_CONFIG_STATUSES.PENDING_OWNER_VERIFICATION,
      },
      { expectedConfigVersion: 2, updatedByTelegramId: OWNER_ID, nowIso: new Date(env.getNowMs()).toISOString() }
    );
    const pendingRes = await verifyPolygonPaymentWithRpc(
      { orderCode: order.orderCode, txHash: TX_HASH_1, userId: alice.id, telegramId: alice.telegramId },
      { ...env.deps, rpcProvider }
    );
    expect(pendingRes.ok).toBe(false);
    expect(pendingRes.code).toBe('CONFIG_PENDING_OWNER_VERIFICATION');

    await assertZeroLicenseOrSubscriptionSideEffects(env.dbClient);
  });
});
