import Database from 'better-sqlite3';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  COMMERCIAL_CHAIN_ID,
  COMMERCIAL_CONFIG_STATUSES,
  COMMERCIAL_NETWORK,
  COMMERCIAL_TOKEN_CONTRACT,
  COMMERCIAL_TOKEN_DECIMALS,
  canIssuePayableOrder,
  saveCommercialPaymentConfig,
} from '../lib/commercialConfig.js';
import { createOrReuseOrder, seedCanonicalPlans } from '../lib/commercialOrders.js';
import { ConfiguredBackendOwnerTelegramId } from '../lib/ownerConfig.js';
import {
  MAX_RETRY_AFTER_SECONDS,
  RPC_ADAPTER_ERROR_CODES,
  createPolygonRpcAdapter,
  parseRetryAfterHeader,
} from '../lib/polygonRpcAdapter.js';
import {
  VERIFICATION_OUTCOMES,
  verifyPolygonPaymentWithRpc,
} from '../lib/polygonVerifier.js';
import {
  COMMERCIAL_FOREIGN_KEYS,
  COMMERCIAL_TABLES,
  SCHEMA_FOREIGN_KEYS,
  SYNTHETIC_FOREIGN_KEYS,
  SYNTHETIC_PROBE_TABLES,
} from '../lib/schemaMetadata.js';
import { PHASE_ALLOWS_ACTIVE_LIVE } from '../lib/walletOwnershipGate.js';
import {
  auditLogs,
  devices,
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

const MOCK_RPC_URL = 'https://rpc-mock.example.invalid/polygon';
const SYNTHETIC_RECEIVER = '0x1111111111111111111111111111111111111111';
const SYNTHETIC_SENDER = '0x3333333333333333333333333333333333333333';
const TX_HASH = '0xcccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc';

const OWNER_ID = ConfiguredBackendOwnerTelegramId;
// Sunday, 20 Dec 2026 12:00:00 GMT
const FIXED_NOW_MS = Date.UTC(2026, 11, 20, 12, 0, 0);

const TRIAL_TABLES = [users, devices, trialActivations, requestNonces, auditLogs];
const ALL_SCHEMA_TABLES = [...TRIAL_TABLES, ...SYNTHETIC_PROBE_TABLES, ...COMMERCIAL_TABLES];
const ALL_FOREIGN_KEYS = [
  ...SCHEMA_FOREIGN_KEYS,
  ...SYNTHETIC_FOREIGN_KEYS,
  ...COMMERCIAL_FOREIGN_KEYS,
];

function makeHeaders(map: Record<string, string> = {}) {
  const normalized = new Map<string, string>();
  for (const [k, v] of Object.entries(map)) {
    normalized.set(k.toLowerCase(), v);
  }
  return {
    get: (name: string) => normalized.get(name.toLowerCase()) ?? null,
  };
}

function make429Response(retryAfterValue?: string) {
  return {
    status: 429,
    ok: false,
    url: MOCK_RPC_URL,
    redirected: false,
    bodyUsed: false,
    body: new ReadableStream<Uint8Array>({
      start(controller) {
        controller.close();
      },
    }),
    headers: makeHeaders(retryAfterValue !== undefined ? { 'Retry-After': retryAfterValue } : {}),
    text: async () => {
      throw new Error('UNSAFE_RES_TEXT_MUST_NEVER_BE_CALLED');
    },
    json: async () => {
      throw new Error('UNSAFE_RES_JSON_MUST_NEVER_BE_CALLED');
    },
  };
}

function createTestEnv() {
  const rawSqlite = new Database(':memory:');
  const dbClient = createTgcloudSqliteClient(rawSqlite);
  dbClient.applySchema(ALL_SCHEMA_TABLES, ALL_FOREIGN_KEYS);
  const kvClient = createStrictDocumentedKvStore();
  setActiveTestSdkRuntime({ db: dbClient, kv: kvClient });
  return {
    rawSqlite,
    dbClient,
    kvClient,
    deps: {
      db: dbClient,
      kv: kvClient,
      nowMs: () => FIXED_NOW_MS,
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
  vi.restoreAllMocks();
  while (openEnvs.length > 0) {
    openEnvs.pop()?.close();
  }
});

async function seedEnvWithOrder(env: ReturnType<typeof createTestEnv>) {
  const nowIso = new Date(FIXED_NOW_MS).toISOString();
  await seedCanonicalPlans(env.dbClient, nowIso);
  const inserted = await env.dbClient
    .insert(users)
    .values({
      telegramId: '8500001',
      username: 'alice_5727a4',
      firstName: 'Alice',
      status: 'active',
      createdAt: nowIso,
      updatedAt: nowIso,
    })
    .returning();
  const alice = inserted[0]!;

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
    { expectedConfigVersion: 0, updatedByTelegramId: OWNER_ID, nowIso }
  );

  const orderRes = await createOrReuseOrder(
    {
      userId: alice.id,
      telegramId: alice.telegramId,
      planCode: 'EDGE_1M',
      idempotencyKey: 'idem-p5727a4-0001',
      expectedSenderWallet: SYNTHETIC_SENDER,
    },
    env.deps
  );
  expect(orderRes.ok).toBe(true);
  return { alice, order: orderRes.order };
}

async function assertZeroCommercialSideEffects(dbClient: ReturnType<typeof createTgcloudSqliteClient>) {
  expect(await dbClient.select().from(payments).all()).toHaveLength(0);
  expect(await dbClient.select().from(subscriptions).all()).toHaveLength(0);
  expect(await dbClient.select().from(licenses).all()).toHaveLength(0);
  expect(await dbClient.select().from(licenseHistory).all()).toHaveLength(0);
}

describe('Phase 57.2.7A.4 — Strict RFC 9110 Retry-After Parsing Remediation', () => {
  it('accepts valid non-negative delta-seconds (incl. 0, 10) and clamps values above 86400', () => {
    expect(parseRetryAfterHeader('0', FIXED_NOW_MS)).toBe(0);
    expect(parseRetryAfterHeader('10', FIXED_NOW_MS)).toBe(10);
    expect(parseRetryAfterHeader('  10\t', FIXED_NOW_MS)).toBe(10); // RFC 9110 OWS
    expect(parseRetryAfterHeader('86400', FIXED_NOW_MS)).toBe(MAX_RETRY_AFTER_SECONDS);
    expect(parseRetryAfterHeader('86401', FIXED_NOW_MS)).toBe(MAX_RETRY_AFTER_SECONDS);
    expect(parseRetryAfterHeader('9999999', FIXED_NOW_MS)).toBe(MAX_RETRY_AFTER_SECONDS);
    // Exceeds MAX_SAFE_INTEGER -> fail closed null
    expect(parseRetryAfterHeader('99999999999999999999999', FIXED_NOW_MS)).toBeNull();
  });

  it('rejects negative numbers (-5, -1, -100, -0), positive sign (+5), decimals, and non-numeric strings', () => {
    const dateParseSpy = vi.spyOn(Date, 'parse');
    const invalidInputs = [
      '-5',
      '-1',
      '-100',
      '-0',
      '+5',
      '+0',
      '5.5',
      '1e3',
      '10s',
      '0x10',
      '1 0',
      '',
      '   ',
      '\t',
      '10\n',
      'not-a-number',
      'abc',
      '2026-12-20T12:00:15Z', // ISO-8601 is NOT an RFC 9110 HTTP-date
      '12/20/2026',
    ];
    for (const raw of invalidInputs) {
      expect(parseRetryAfterHeader(raw, FIXED_NOW_MS), `Expected "${raw}" to return null`).toBeNull();
    }
    expect(parseRetryAfterHeader(null as unknown as string, FIXED_NOW_MS)).toBeNull();
    expect(parseRetryAfterHeader(undefined as unknown as string, FIXED_NOW_MS)).toBeNull();
    expect(parseRetryAfterHeader(10 as unknown as string, FIXED_NOW_MS)).toBeNull();
    expect(parseRetryAfterHeader('10', Number.NaN)).toBeNull();
    // Prove parser NEVER falls back to permissive Date.parse()
    expect(dateParseSpy).not.toHaveBeenCalled();
  });

  it('accepts valid RFC 9110 HTTP-date formats (IMF-fixdate, RFC 850, asctime) for future, past, and far-future clamped', () => {
    // IMF-fixdate (future)
    expect(parseRetryAfterHeader('Sun, 20 Dec 2026 12:00:15 GMT', FIXED_NOW_MS)).toBe(15);
    // IMF-fixdate (past -> 0)
    expect(parseRetryAfterHeader('Sat, 19 Dec 2026 12:00:00 GMT', FIXED_NOW_MS)).toBe(0);
    // IMF-fixdate (far future -> clamped to 86400)
    expect(parseRetryAfterHeader('Thu, 31 Dec 2026 12:00:00 GMT', FIXED_NOW_MS)).toBe(MAX_RETRY_AFTER_SECONDS);
    // RFC 850 obs-date (future, 2-digit year 26 -> 2026)
    expect(parseRetryAfterHeader('Sunday, 20-Dec-26 12:00:25 GMT', FIXED_NOW_MS)).toBe(25);
    // RFC 850 obs-date (past -> 0)
    expect(parseRetryAfterHeader('Saturday, 19-Dec-26 12:00:00 GMT', FIXED_NOW_MS)).toBe(0);
    // ANSI C asctime() (single-digit day with double space, past -> 0)
    expect(parseRetryAfterHeader('Sun Nov  6 08:49:37 1994', FIXED_NOW_MS)).toBe(0);
    // ANSI C asctime() (future)
    expect(parseRetryAfterHeader('Sun Dec 20 12:00:30 2026', FIXED_NOW_MS)).toBe(30);
    // Exact boundary: valid leap-day year 2024 (Thu, 29 Feb 2024)
    expect(parseRetryAfterHeader('Thu, 29 Feb 2024 00:00:00 GMT', FIXED_NOW_MS)).toBe(0);
  });

  it('rejects malformed, wrong-weekday, trailing-character, non-GMT, and out-of-range HTTP-dates', () => {
    const invalidDates = [
      'Sun, 20 Dec 2026 12:00:15 GMT extra', // trailing extra chars
      'prefix Sun, 20 Dec 2026 12:00:15 GMT', // leading extra chars
      'Sun, 20 Dec 2026 12:00:15 GMT\n', // trailing LF
      'Sun, 20 Dec 2026 12:00:15 UTC', // wrong timezone (must be GMT)
      'sun, 20 Dec 2026 12:00:15 GMT', // wrong case
      'Mon, 20 Dec 2026 12:00:15 GMT', // wrong weekday (20 Dec 2026 is Sun)
      'Fri, 29 Feb 2025 00:00:00 GMT', // non-leap year Feb 29
      'Sat, 32 Jan 2026 00:00:00 GMT', // day out of range
      'Sun, 20 Dec 2026 24:00:00 GMT', // hour out of range
      'Sun, 20 Dec 2026 12:60:00 GMT', // minute out of range
      'Sun, 20 Dec 2026 12:00:60 GMT', // second out of range
      'Thu, 01 Jan 1969 00:00:00 GMT', // year < 1970 (out of range)
      'Wed, 01 Jan 1800 00:00:00 GMT', // year < 1970 (out of range)
      'Sun, 01 Jan 10000 00:00:00 GMT', // 5-digit year
      'Sun, 2 Dec 2026 12:00:15 GMT', // IMF-fixdate requires 2-digit day
    ];
    for (const raw of invalidDates) {
      expect(parseRetryAfterHeader(raw, FIXED_NOW_MS), `Expected "${raw}" to return null`).toBeNull();
    }
  });

  it('maps HTTP 429 with invalid Retry-After (-5, -0, +5, bad date) to REJECTED / retryable: false with zero side effects', async () => {
    const env = trackEnv(createTestEnv());
    const { alice, order } = await seedEnvWithOrder(env);

    for (const badHeader of ['-5', '-1', '-0', '+5', 'Sun, 20 Dec 2026 12:00:15 GMT extra', 'not-a-date']) {
      let fetchCalls = 0;
      const adapter = createPolygonRpcAdapter({
        allowlistedUrls: [MOCK_RPC_URL],
        nowMs: () => FIXED_NOW_MS,
        fetchImpl: async () => {
          fetchCalls += 1;
          return make429Response(badHeader);
        },
      });

      const adapterRes = await adapter.getChainId();
      expect(fetchCalls, badHeader).toBe(1); // No internal retry loop
      expect(adapterRes.ok, badHeader).toBe(false);
      expect(adapterRes.code, badHeader).toBe(RPC_ADAPTER_ERROR_CODES.RPC_RATE_LIMITED);
      expect(adapterRes.reason, badHeader).toBe('HTTP_429_MISSING_VALID_RETRY_AFTER');
      expect(adapterRes.retryable, badHeader).toBe(false);
      expect(adapterRes.retryAfterSec, badHeader).toBeNull();

      const verifierRes = await verifyPolygonPaymentWithRpc(
        { orderCode: order.orderCode, txHash: TX_HASH, userId: alice.id, telegramId: alice.telegramId },
        { ...env.deps, rpcProvider: adapter }
      );
      expect(verifierRes.ok, badHeader).toBe(false);
      expect(verifierRes.outcome, badHeader).toBe(VERIFICATION_OUTCOMES.REJECTED);
      expect(verifierRes.retryable, badHeader).toBe(false);
      expect(verifierRes.paymentMode, badHeader).toBe('DRY_RUN');
      expect(verifierRes.subscriptionUpdated, badHeader).toBe(false);
      expect(verifierRes.licenseIssued, badHeader).toBe(false);
    }

    // Confirm valid Retry-After ('0', '10', valid past & future HTTP-dates) remain retryable in single-call mode
    for (const [goodHeader, expectedSec] of [
      ['0', 0],
      ['10', 10],
      ['Sat, 19 Dec 2026 12:00:00 GMT', 0],
      ['Sun, 20 Dec 2026 12:00:15 GMT', 15],
    ] as const) {
      let fetchCalls = 0;
      const adapter = createPolygonRpcAdapter({
        allowlistedUrls: [MOCK_RPC_URL],
        nowMs: () => FIXED_NOW_MS,
        fetchImpl: async () => {
          fetchCalls += 1;
          return make429Response(goodHeader);
        },
      });
      const res = await verifyPolygonPaymentWithRpc(
        { orderCode: order.orderCode, txHash: TX_HASH, userId: alice.id, telegramId: alice.telegramId },
        { ...env.deps, rpcProvider: adapter }
      );
      expect(fetchCalls, goodHeader).toBe(1);
      expect(res.ok, goodHeader).toBe(false);
      expect(res.outcome, goodHeader).toBe(VERIFICATION_OUTCOMES.AMBIGUOUS_RETRYABLE);
      expect(res.retryable, goodHeader).toBe(true);
      expect(res.retryAfterSec, goodHeader).toBe(expectedSec);
      expect(res.paymentMode, goodHeader).toBe('DRY_RUN');
      expect(res.subscriptionUpdated, goodHeader).toBe(false);
      expect(res.licenseIssued, goodHeader).toBe(false);
    }

    // Verify ACTIVE_LIVE remains hard-blocked and zero commercial side effects occurred
    expect(PHASE_ALLOWS_ACTIVE_LIVE).toBe(false);
    const liveCheck = canIssuePayableOrder(
      {
        configVersion: 1,
        chainId: COMMERCIAL_CHAIN_ID,
        network: COMMERCIAL_NETWORK,
        tokenContract: COMMERCIAL_TOKEN_CONTRACT,
        tokenDecimals: COMMERCIAL_TOKEN_DECIMALS,
        receiverWallet: SYNTHETIC_RECEIVER,
        status: COMMERCIAL_CONFIG_STATUSES.ACTIVE_LIVE,
        updatedAt: new Date(FIXED_NOW_MS).toISOString(),
        updatedByTelegramId: OWNER_ID,
      },
      { paymentMode: 'DRY_RUN' }
    );
    expect(liveCheck.ok).toBe(false);
    expect('code' in liveCheck ? liveCheck.code : undefined).toBe('LIVE_MODE_DISABLED_IN_PHASE');

    await assertZeroCommercialSideEffects(env.dbClient);
    const storedOrders = await env.dbClient.select().from(orders).all();
    expect(storedOrders[0]!.status).toBe('draft_phase0');
  });
});
