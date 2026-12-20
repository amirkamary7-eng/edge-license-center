import Database from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';
import {
  COMMERCIAL_CHAIN_ID,
  COMMERCIAL_CONFIG_STATUSES,
  COMMERCIAL_MIN_CONFIRMATIONS,
  COMMERCIAL_NETWORK,
  COMMERCIAL_TOKEN_CONTRACT,
  COMMERCIAL_TOKEN_DECIMALS,
  saveCommercialPaymentConfig,
} from '../lib/commercialConfig.js';
import { createOrReuseOrder, seedCanonicalPlans } from '../lib/commercialOrders.js';
import { ConfiguredBackendOwnerTelegramId } from '../lib/ownerConfig.js';
import {
  RPC_ADAPTER_ERROR_CODES,
  createPolygonRpcAdapter,
  detectRuntimeCapabilities,
  parseRetryAfterHeader,
  validateAllowlistedRpcUrls,
  verifyTxReceiptBlockConsistency,
} from '../lib/polygonRpcAdapter.js';
import {
  ERC20_TRANSFER_TOPIC,
  POLYGON_BRIDGED_USDCE_CONTRACT,
  POLYGON_CHAIN_ID,
  POLYGON_NATIVE_USDC_CONTRACT,
  VERIFICATION_OUTCOMES,
  evaluatePolygonReceiptAgainstSnapshot,
  inspectReceiptTransfers,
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

// Strictly synthetic non-routable mock URL & synthetic wallets ONLY.
// Zero real RPC providers, zero real API keys, zero real production owner wallet in tests.
const MOCK_RPC_URL = 'https://rpc-mock.example.invalid/polygon';
const MOCK_ALT_ALLOWED_URL = 'https://rpc-backup.example.invalid/polygon';
const MOCK_DISALLOWED_URL = 'https://evil-redirect.example.invalid/polygon';

const SYNTHETIC_RECEIVER = '0x1111111111111111111111111111111111111111';
const SYNTHETIC_SENDER_LEGIT = '0x3333333333333333333333333333333333333333';
const SYNTHETIC_SENDER_OTHER = '0x4444444444444444444444444444444444444444';
const SYNTHETIC_FAKE_TOKEN = '0x5555555555555555555555555555555555555555';

const TX_HASH = '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const BLOCK_HASH_VALID = '0x111122223333444455556666777788889999aaaabbbbccccddddeeeeffff0000';
const BLOCK_HASH_MISMATCH = '0x9999888877776666555544443333222211110000ffffeeeeddddccccbbbbaaaa';
const LATEST_BLOCK_HASH = '0xabcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789';

const OWNER_ID = ConfiguredBackendOwnerTelegramId;
const BASE_NOW_SEC = 1_765_500_000;
const BASE_NOW_MS = BASE_NOW_SEC * 1000;
const TX_BLOCK_NUM_DEC = 256;
const TX_BLOCK_NUM_HEX = '0x100';
const LATEST_BLOCK_NUM_HEX = `0x${(TX_BLOCK_NUM_DEC + COMMERCIAL_MIN_CONFIRMATIONS).toString(16)}`;
const TX_BLOCK_TS_SEC = BASE_NOW_SEC + 60;
const TX_BLOCK_TS_HEX = `0x${TX_BLOCK_TS_SEC.toString(16)}`;

const TRIAL_TABLES = [users, devices, trialActivations, requestNonces, auditLogs];
const ALL_SCHEMA_TABLES = [...TRIAL_TABLES, ...SYNTHETIC_PROBE_TABLES, ...COMMERCIAL_TABLES];
const ALL_FOREIGN_KEYS = [
  ...SCHEMA_FOREIGN_KEYS,
  ...SYNTHETIC_FOREIGN_KEYS,
  ...COMMERCIAL_FOREIGN_KEYS,
];

function padAddressTopic(address: string, prefixByteHex = '000000000000000000000000'): string {
  return `0x${prefixByteHex}${address.toLowerCase().replace(/^0x/, '')}`;
}

function encodeUint256Data(amount: number | bigint): string {
  return `0x${BigInt(amount).toString(16).padStart(64, '0')}`;
}

function makeOrderSnapshot(overrides: Record<string, unknown> = {}) {
  return {
    receiverWallet: SYNTHETIC_RECEIVER,
    expectedSenderWallet: SYNTHETIC_SENDER_LEGIT,
    payableAmountUsdcMicro: 25_000_000,
    createdAt: new Date(BASE_NOW_MS).toISOString(),
    expiresAt: new Date(BASE_NOW_MS + 30 * 60 * 1000).toISOString(),
    ...overrides,
  };
}

function makeTransferLog({
  contractAddress = POLYGON_NATIVE_USDC_CONTRACT,
  from = SYNTHETIC_SENDER_LEGIT,
  to = SYNTHETIC_RECEIVER,
  amountMicro = 25_000_000,
  removed,
  topics,
  data,
}: {
  contractAddress?: string;
  from?: string;
  to?: string;
  amountMicro?: number | bigint;
  removed?: boolean | string;
  topics?: string[];
  data?: string;
} = {}) {
  const base: Record<string, unknown> = {
    address: contractAddress,
    topics: topics ?? [ERC20_TRANSFER_TOPIC, padAddressTopic(from), padAddressTopic(to)],
    data: data ?? encodeUint256Data(amountMicro),
  };
  if (removed !== undefined) {
    base.removed = removed;
  }
  return base;
}

function makeFullChainFixtures({
  txHash = TX_HASH,
  receiptBlockHash = BLOCK_HASH_VALID,
  headerBlockHash = BLOCK_HASH_VALID,
  txBlockHash = BLOCK_HASH_VALID,
  blockNumber = TX_BLOCK_NUM_HEX,
  blockTimestampHex = TX_BLOCK_TS_HEX,
  status = '0x1',
  logs,
}: {
  txHash?: string;
  receiptBlockHash?: string;
  headerBlockHash?: string;
  txBlockHash?: string;
  blockNumber?: string;
  blockTimestampHex?: string;
  status?: string;
  logs?: Array<Record<string, unknown>>;
} = {}) {
  const tx = {
    hash: txHash,
    blockNumber,
    blockHash: txBlockHash,
    from: SYNTHETIC_SENDER_LEGIT,
    to: POLYGON_NATIVE_USDC_CONTRACT,
  };
  const receipt = {
    transactionHash: txHash,
    blockNumber,
    blockHash: receiptBlockHash,
    status,
    from: SYNTHETIC_SENDER_LEGIT,
    to: POLYGON_NATIVE_USDC_CONTRACT,
    logs: logs ?? [makeTransferLog()],
  };
  const block = {
    number: blockNumber,
    hash: headerBlockHash,
    timestamp: blockTimestampHex,
  };
  const latestBlock = {
    number: LATEST_BLOCK_NUM_HEX,
    hash: LATEST_BLOCK_HASH,
    timestamp: `0x${(TX_BLOCK_TS_SEC + 120).toString(16)}`,
  };
  return { tx, receipt, block, latestBlock };
}

function makeMockHttpResponse({
  status = 200,
  ok,
  url = MOCK_RPC_URL,
  redirected = false,
  headers = {},
  body,
}: {
  status?: number;
  ok?: boolean;
  url?: string;
  redirected?: boolean;
  headers?: Record<string, string>;
  body: string;
}) {
  const normalizedHeaders = new Map<string, string>();
  for (const [k, v] of Object.entries(headers)) {
    normalizedHeaders.set(k.toLowerCase(), v);
  }
  const encoded = new TextEncoder().encode(body);
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      if (encoded.byteLength > 0) {
        controller.enqueue(encoded);
      }
      controller.close();
    },
  });
  return {
    status,
    ok: ok ?? (status >= 200 && status < 300),
    url,
    redirected,
    bodyUsed: false,
    body: stream,
    headers: {
      get: (name: string) => normalizedHeaders.get(name.toLowerCase()) ?? null,
    },
  };
}

function makeJsonRpcFetchImpl(handler: (method: string, params: unknown[], id: unknown, url: string, init: any) => any) {
  return async (url: string, init: any) => {
    const req = JSON.parse(init.body);
    return handler(req.method, req.params, req.id, url, init);
  };
}

function createTestEnv(initialNowMs = BASE_NOW_MS) {
  const rawSqlite = new Database(':memory:');
  const dbClient = createTgcloudSqliteClient(rawSqlite);
  dbClient.applySchema(ALL_SCHEMA_TABLES, ALL_FOREIGN_KEYS);
  const kvClient = createStrictDocumentedKvStore();

  setActiveTestSdkRuntime({ db: dbClient, kv: kvClient });

  const deps = {
    db: dbClient,
    kv: kvClient,
    nowMs: () => initialNowMs,
  };

  return {
    rawSqlite,
    dbClient,
    kvClient,
    deps,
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

async function seedEnvWithOrder(env: ReturnType<typeof createTestEnv>, expectedSenderWallet: string | null = SYNTHETIC_SENDER_LEGIT) {
  const nowIso = new Date(BASE_NOW_MS).toISOString();
  await seedCanonicalPlans(env.dbClient, nowIso);

  const inserted = await env.dbClient
    .insert(users)
    .values({
      telegramId: '8200001',
      username: 'alice_hardened',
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
      idempotencyKey: 'idem-p5725-0001',
      ...(expectedSenderWallet ? { expectedSenderWallet } : {}),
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

describe('Phase 57.2.5 — Scope A & B: Verifier Hardening & Strict Polygon RPC Adapter (All 15 Mandatory Cases)', () => {
  it('1. rejects any receipt log with removed=true in both verifier and RPC adapter', async () => {
    const removedLog = makeTransferLog({ removed: true });
    const { receipt, block } = makeFullChainFixtures({ logs: [removedLog] });

    const inspected = inspectReceiptTransfers(receipt);
    expect(inspected.ok).toBe(false);
    expect(inspected.removedLogDetected).toBe(true);
    expect(inspected.reason).toBe('REMOVED_LOG_DETECTED');

    const evalRes = evaluatePolygonReceiptAgainstSnapshot({
      txHash: TX_HASH,
      chainId: POLYGON_CHAIN_ID,
      receipt,
      blockHeader: block,
      latestBlockNumber: TX_BLOCK_NUM_DEC + COMMERCIAL_MIN_CONFIRMATIONS,
      orderSnapshot: makeOrderSnapshot(),
    });
    expect(evalRes.ok).toBe(false);
    expect(evalRes.outcome).toBe(VERIFICATION_OUTCOMES.REJECTED);
    expect(evalRes.code).toBe('REMOVED_LOG_DETECTED');

    // Adapter also blocks removed=true logs immediately
    const adapter = createPolygonRpcAdapter({
      allowlistedUrls: [MOCK_RPC_URL],
      fetchImpl: makeJsonRpcFetchImpl((_method, _params, id) =>
        makeMockHttpResponse({
          body: JSON.stringify({ jsonrpc: '2.0', id, result: receipt }),
        })
      ),
    });
    const adapterRes = await adapter.getTransactionReceipt(TX_HASH);
    expect(adapterRes.ok).toBe(false);
    expect(adapterRes.code).toBe(RPC_ADAPTER_ERROR_CODES.REMOVED_LOG_DETECTED);
  });

  it('2. rejects receipt and block header with mismatched blockHash', () => {
    const { tx, receipt, block } = makeFullChainFixtures({
      receiptBlockHash: BLOCK_HASH_VALID,
      headerBlockHash: BLOCK_HASH_MISMATCH,
      txBlockHash: BLOCK_HASH_VALID,
    });

    const evalRes = evaluatePolygonReceiptAgainstSnapshot({
      txHash: TX_HASH,
      chainId: POLYGON_CHAIN_ID,
      receipt,
      blockHeader: block,
      transaction: tx,
      requireBlockHeader: true,
      latestBlockNumber: TX_BLOCK_NUM_DEC + COMMERCIAL_MIN_CONFIRMATIONS,
      orderSnapshot: makeOrderSnapshot(),
    });
    expect(evalRes.ok).toBe(false);
    expect(evalRes.outcome).toBe(VERIFICATION_OUTCOMES.AMBIGUOUS_RETRYABLE);
    expect(evalRes.code).toBe('BLOCK_HASH_MISMATCH');

    const consistency = verifyTxReceiptBlockConsistency({
      tx,
      receipt,
      block,
      expectedTxHash: TX_HASH,
    });
    expect(consistency.ok).toBe(false);
    expect(consistency.code).toBe(RPC_ADAPTER_ERROR_CODES.BLOCK_HASH_MISMATCH);
  });

  it('3. rejects Transfer logs whose topics.length is not strictly 3 (e.g. 2 or 4)', () => {
    const logWith2Topics = makeTransferLog({
      topics: [ERC20_TRANSFER_TOPIC, padAddressTopic(SYNTHETIC_SENDER_LEGIT)],
    });
    const logWith4Topics = makeTransferLog({
      topics: [
        ERC20_TRANSFER_TOPIC,
        padAddressTopic(SYNTHETIC_SENDER_LEGIT),
        padAddressTopic(SYNTHETIC_RECEIVER),
        encodeUint256Data(25_000_000),
      ],
    });

    for (const badLog of [logWith2Topics, logWith4Topics]) {
      const { receipt, block } = makeFullChainFixtures({ logs: [badLog] });
      const evalRes = evaluatePolygonReceiptAgainstSnapshot({
        txHash: TX_HASH,
        chainId: POLYGON_CHAIN_ID,
        receipt,
        blockHeader: block,
        latestBlockNumber: TX_BLOCK_NUM_DEC + COMMERCIAL_MIN_CONFIRMATIONS,
        orderSnapshot: makeOrderSnapshot(),
      });
      expect(evalRes.ok).toBe(false);
      expect(evalRes.outcome).toBe(VERIFICATION_OUTCOMES.REJECTED);
      expect(evalRes.code).toBe('MALFORMED_TRANSFER_LOG');
      expect(evalRes.reason).toBe('INVALID_TOPICS_LENGTH');
    }
  });

  it('4. rejects Transfer address topics with non-zero 12-byte ABI padding', () => {
    const badFromLog = makeTransferLog({
      topics: [
        ERC20_TRANSFER_TOPIC,
        padAddressTopic(SYNTHETIC_SENDER_LEGIT, '000000000000000000000001'), // dirty upper byte!
        padAddressTopic(SYNTHETIC_RECEIVER),
      ],
    });
    const badToLog = makeTransferLog({
      topics: [
        ERC20_TRANSFER_TOPIC,
        padAddressTopic(SYNTHETIC_SENDER_LEGIT),
        padAddressTopic(SYNTHETIC_RECEIVER, 'deadbeef0000000000000000'), // dirty upper bytes!
      ],
    });

    for (const badLog of [badFromLog, badToLog]) {
      const { receipt, block } = makeFullChainFixtures({ logs: [badLog] });
      const evalRes = evaluatePolygonReceiptAgainstSnapshot({
        txHash: TX_HASH,
        chainId: POLYGON_CHAIN_ID,
        receipt,
        blockHeader: block,
        latestBlockNumber: TX_BLOCK_NUM_DEC + COMMERCIAL_MIN_CONFIRMATIONS,
        orderSnapshot: makeOrderSnapshot(),
      });
      expect(evalRes.ok).toBe(false);
      expect(evalRes.outcome).toBe(VERIFICATION_OUTCOMES.REJECTED);
      expect(evalRes.code).toBe('MALFORMED_TRANSFER_LOG');
      expect(evalRes.reason).toBe('INVALID_TOPIC_ADDRESS_PADDING');
    }
  });

  it('5. rejects Transfer log.data shorter or longer than 32 bytes (must be exact 66 chars incl. 0x)', () => {
    const shortData = `0x${BigInt(25_000_000).toString(16)}`; // far shorter than 66 chars
    const longData = `0x${'0'.repeat(66)}`; // 33 bytes (68 chars)

    for (const badData of [shortData, longData, '0x']) {
      const { receipt, block } = makeFullChainFixtures({ logs: [makeTransferLog({ data: badData })] });
      const evalRes = evaluatePolygonReceiptAgainstSnapshot({
        txHash: TX_HASH,
        chainId: POLYGON_CHAIN_ID,
        receipt,
        blockHeader: block,
        latestBlockNumber: TX_BLOCK_NUM_DEC + COMMERCIAL_MIN_CONFIRMATIONS,
        orderSnapshot: makeOrderSnapshot(),
      });
      expect(evalRes.ok).toBe(false);
      expect(evalRes.outcome).toBe(VERIFICATION_OUTCOMES.REJECTED);
      expect(evalRes.code).toBe('MALFORMED_TRANSFER_LOG');
      expect(evalRes.reason).toBe('INVALID_TRANSFER_DATA_LENGTH');
    }
  });

  it('6. rejects fake Transfer event emitted from an unrelated contract', () => {
    const fakeLog = makeTransferLog({
      contractAddress: SYNTHETIC_FAKE_TOKEN,
      from: SYNTHETIC_SENDER_LEGIT,
      to: SYNTHETIC_RECEIVER,
      amountMicro: 25_000_000,
    });
    const { receipt, block } = makeFullChainFixtures({ logs: [fakeLog] });
    const evalRes = evaluatePolygonReceiptAgainstSnapshot({
      txHash: TX_HASH,
      chainId: POLYGON_CHAIN_ID,
      receipt,
      blockHeader: block,
      latestBlockNumber: TX_BLOCK_NUM_DEC + COMMERCIAL_MIN_CONFIRMATIONS,
      orderSnapshot: makeOrderSnapshot(),
    });
    expect(evalRes.ok).toBe(false);
    expect(evalRes.outcome).toBe(VERIFICATION_OUTCOMES.REJECTED);
    expect(evalRes.code).toBe('NO_MATCHING_NATIVE_USDC_TRANSFER');
  });

  it('7. selects the legitimate sender transfer when multiple equal-amount Transfers exist in one tx, and rejects ambiguous unpinned duplicates & split payments', () => {
    const otherSenderLog = makeTransferLog({
      from: SYNTHETIC_SENDER_OTHER,
      to: SYNTHETIC_RECEIVER,
      amountMicro: 25_000_000,
    });
    const legitSenderLog = makeTransferLog({
      from: SYNTHETIC_SENDER_LEGIT,
      to: SYNTHETIC_RECEIVER,
      amountMicro: 25_000_000,
    });
    const { receipt, block } = makeFullChainFixtures({ logs: [otherSenderLog, legitSenderLog] });

    // With expectedSenderWallet pinned, legitimate second log MUST be selected cleanly
    const pinnedRes = evaluatePolygonReceiptAgainstSnapshot({
      txHash: TX_HASH,
      chainId: POLYGON_CHAIN_ID,
      receipt,
      blockHeader: block,
      latestBlockNumber: TX_BLOCK_NUM_DEC + COMMERCIAL_MIN_CONFIRMATIONS,
      orderSnapshot: makeOrderSnapshot({ expectedSenderWallet: SYNTHETIC_SENDER_LEGIT }),
    });
    expect(pinnedRes.ok).toBe(true);
    expect(pinnedRes.outcome).toBe(VERIFICATION_OUTCOMES.VERIFIED_DRY_RUN);
    expect(pinnedRes.senderAddress).toBe(SYNTHETIC_SENDER_LEGIT);

    // Without expectedSenderWallet pinned, two equal exact transfers MUST fail closed as ambiguous
    const unpinnedRes = evaluatePolygonReceiptAgainstSnapshot({
      txHash: TX_HASH,
      chainId: POLYGON_CHAIN_ID,
      receipt,
      blockHeader: block,
      latestBlockNumber: TX_BLOCK_NUM_DEC + COMMERCIAL_MIN_CONFIRMATIONS,
      orderSnapshot: makeOrderSnapshot({ expectedSenderWallet: null }),
    });
    expect(unpinnedRes.ok).toBe(false);
    expect(unpinnedRes.code).toBe('AMBIGUOUS_MULTIPLE_MATCHING_TRANSFERS');

    // Split payment summing to exact amount MUST be rejected under single-transfer policy
    const splitFixtures = makeFullChainFixtures({
      logs: [
        makeTransferLog({ from: SYNTHETIC_SENDER_LEGIT, to: SYNTHETIC_RECEIVER, amountMicro: 10_000_000 }),
        makeTransferLog({ from: SYNTHETIC_SENDER_LEGIT, to: SYNTHETIC_RECEIVER, amountMicro: 15_000_000 }),
      ],
    });
    const splitRes = evaluatePolygonReceiptAgainstSnapshot({
      txHash: TX_HASH,
      chainId: POLYGON_CHAIN_ID,
      receipt: splitFixtures.receipt,
      blockHeader: splitFixtures.block,
      latestBlockNumber: TX_BLOCK_NUM_DEC + COMMERCIAL_MIN_CONFIRMATIONS,
      orderSnapshot: makeOrderSnapshot({ expectedSenderWallet: SYNTHETIC_SENDER_LEGIT }),
    });
    expect(splitRes.ok).toBe(false);
    expect(splitRes.code).toBe('SPLIT_PAYMENT_NOT_ACCEPTED');
  });

  it('8. explicitly rejects bridged USDC.e contract transfers', () => {
    const { receipt, block } = makeFullChainFixtures({
      logs: [
        makeTransferLog({
          contractAddress: POLYGON_BRIDGED_USDCE_CONTRACT,
          amountMicro: 25_000_000,
        }),
      ],
    });
    const evalRes = evaluatePolygonReceiptAgainstSnapshot({
      txHash: TX_HASH,
      chainId: POLYGON_CHAIN_ID,
      receipt,
      blockHeader: block,
      latestBlockNumber: TX_BLOCK_NUM_DEC + COMMERCIAL_MIN_CONFIRMATIONS,
      orderSnapshot: makeOrderSnapshot(),
    });
    expect(evalRes.ok).toBe(false);
    expect(evalRes.outcome).toBe(VERIFICATION_OUTCOMES.REJECTED);
    expect(evalRes.code).toBe('BRIDGED_USDCE_NOT_ACCEPTED');
  });

  it('9. rejects reverted transaction receipt (status=0x0)', () => {
    const { receipt, block } = makeFullChainFixtures({ status: '0x0' });
    const evalRes = evaluatePolygonReceiptAgainstSnapshot({
      txHash: TX_HASH,
      chainId: POLYGON_CHAIN_ID,
      receipt,
      blockHeader: block,
      latestBlockNumber: TX_BLOCK_NUM_DEC + COMMERCIAL_MIN_CONFIRMATIONS,
      orderSnapshot: makeOrderSnapshot(),
    });
    expect(evalRes.ok).toBe(false);
    expect(evalRes.outcome).toBe(VERIFICATION_OUTCOMES.REJECTED);
    expect(evalRes.code).toBe('TX_REVERTED');
  });

  it('10. rejects JSON-RPC response with mismatched id', async () => {
    const adapter = createPolygonRpcAdapter({
      allowlistedUrls: [MOCK_RPC_URL],
      fetchImpl: makeJsonRpcFetchImpl((_method, _params, id) =>
        makeMockHttpResponse({
          body: JSON.stringify({ jsonrpc: '2.0', id: Number(id) + 999, result: '0x89' }),
        })
      ),
    });
    const res = await adapter.getChainId();
    expect(res.ok).toBe(false);
    expect(res.code).toBe(RPC_ADAPTER_ERROR_CODES.RPC_INVALID_ID);
  });

  it('11. rejects malformed, truncated, empty, or incomplete JSON-RPC responses', async () => {
    const badBodies = [
      '',
      '{"jsonrpc":"2.0","id":1,"res', // truncated JSON
      '[]', // non-object envelope
      JSON.stringify({ jsonrpc: '1.0', id: 1, result: '0x89' }), // wrong version
      JSON.stringify({ jsonrpc: '2.0', id: 1 }), // missing result
    ];

    for (const body of badBodies) {
      const adapter = createPolygonRpcAdapter({
        allowlistedUrls: [MOCK_RPC_URL],
        fetchImpl: async () => makeMockHttpResponse({ body }),
      });
      const res = await adapter.getChainId();
      expect(res.ok).toBe(false);
      expect([
        RPC_ADAPTER_ERROR_CODES.RPC_INVALID_JSON,
        RPC_ADAPTER_ERROR_CODES.RPC_INVALID_ENVELOPE,
        RPC_ADAPTER_ERROR_CODES.RPC_INCOMPLETE_RESPONSE,
      ]).toContain(res.code);
    }
  });

  it('12. detects HTTP 429 rate limiting and parses Retry-After header', async () => {
    expect(parseRetryAfterHeader('17')).toBe(17);
    expect(parseRetryAfterHeader('999999')).toBe(86_400);
    const futureHttpDate = new Date(BASE_NOW_MS + 42_000).toUTCString();
    expect(parseRetryAfterHeader(futureHttpDate, BASE_NOW_MS)).toBe(42);

    const adapter = createPolygonRpcAdapter({
      allowlistedUrls: [MOCK_RPC_URL],
      nowMs: () => BASE_NOW_MS,
      fetchImpl: async () =>
        makeMockHttpResponse({
          status: 429,
          ok: false,
          headers: { 'Retry-After': '15' },
          body: JSON.stringify({ error: 'rate limit' }),
        }),
    });
    const res = await adapter.getChainId();
    expect(res.ok).toBe(false);
    expect(res.code).toBe(RPC_ADAPTER_ERROR_CODES.RPC_RATE_LIMITED);
    expect(res.retryable).toBe(true);
    expect(res.retryAfterSec).toBe(15);
    expect(res.status).toBe(429);
  });

  it('13. blocks HTTP 3xx redirects and auto-followed redirects escaping the allowlist', async () => {
    // (a) Direct 302 response
    const adapter302 = createPolygonRpcAdapter({
      allowlistedUrls: [MOCK_RPC_URL, MOCK_ALT_ALLOWED_URL],
      fetchImpl: async () =>
        makeMockHttpResponse({
          status: 302,
          ok: false,
          headers: { location: MOCK_DISALLOWED_URL },
          body: '',
        }),
    });
    const res302 = await adapter302.getChainId();
    expect(res302.ok).toBe(false);
    expect(res302.code).toBe(RPC_ADAPTER_ERROR_CODES.RPC_REDIRECT_BLOCKED);

    // (b) Runtime auto-followed redirect to host outside allowlist
    const adapterEscaped = createPolygonRpcAdapter({
      allowlistedUrls: [MOCK_RPC_URL, MOCK_ALT_ALLOWED_URL],
      fetchImpl: async (_url: string, init: any) => {
        const req = JSON.parse(init.body);
        return makeMockHttpResponse({
          status: 200,
          ok: true,
          redirected: true,
          url: MOCK_DISALLOWED_URL,
          body: JSON.stringify({ jsonrpc: '2.0', id: req.id, result: '0x89' }),
        });
      },
    });
    const resEscaped = await adapterEscaped.getChainId();
    expect(resEscaped.ok).toBe(false);
    expect(resEscaped.code).toBe(RPC_ADAPTER_ERROR_CODES.RPC_REDIRECT_BLOCKED);

    // (c) Phase 57.2.7A strict rule: ANY response with redirected === true is rejected fail-closed
    const adapterAnyRedirect = createPolygonRpcAdapter({
      allowlistedUrls: [MOCK_RPC_URL, MOCK_ALT_ALLOWED_URL],
      fetchImpl: async (_url: string, init: any) => {
        const req = JSON.parse(init.body);
        return makeMockHttpResponse({
          status: 200,
          ok: true,
          redirected: true,
          url: MOCK_ALT_ALLOWED_URL,
          body: JSON.stringify({ jsonrpc: '2.0', id: req.id, result: '0x89' }),
        });
      },
    });
    const resAnyRedirect = await adapterAnyRedirect.getChainId();
    expect(resAnyRedirect.ok).toBe(false);
    expect(resAnyRedirect.code).toBe(RPC_ADAPTER_ERROR_CODES.RPC_REDIRECT_BLOCKED);

    // Allowlist validator rejects HTTP, credentials, and private/loopback hosts
    expect(validateAllowlistedRpcUrls(['http://rpc-mock.example.invalid']).ok).toBe(false);
    expect(validateAllowlistedRpcUrls(['https://user:pass@rpc-mock.example.invalid']).ok).toBe(false);
    expect(validateAllowlistedRpcUrls(['https://127.0.0.1/rpc']).ok).toBe(false);
    expect(validateAllowlistedRpcUrls(['https://169.254.169.254/latest']).ok).toBe(false);
    expect(validateAllowlistedRpcUrls(['https://10.0.0.5/rpc']).ok).toBe(false);
    expect(validateAllowlistedRpcUrls(['https://localhost/rpc']).ok).toBe(false);
  });

  it('14. explicitly reports timeoutGuaranteed=false when platform timeout cannot be guaranteed (no false claims)', async () => {
    // Default adapter configuration (even on Node) does NOT falsely claim tgcloud timeout guarantee
    const defaultCaps = detectRuntimeCapabilities();
    expect(defaultCaps.timeoutGuaranteed).toBe(false);
    expect(defaultCaps.redirectManualGuaranteed).toBe(false);

    // Forced no-timer / no-AbortController simulation (matching tgcloud Cloud Runtime constraints)
    const noTimerAdapter = createPolygonRpcAdapter({
      allowlistedUrls: [MOCK_RPC_URL],
      forceNoTimers: true,
      forceNoAbortController: true,
      fetchImpl: makeJsonRpcFetchImpl((_method, _params, id) =>
        makeMockHttpResponse({
          body: JSON.stringify({ jsonrpc: '2.0', id, result: '0x89' }),
        })
      ),
    });
    expect(noTimerAdapter.capabilities.timerAvailable).toBe(false);
    expect(noTimerAdapter.capabilities.abortControllerAvailable).toBe(false);
    expect(noTimerAdapter.capabilities.timeoutGuaranteed).toBe(false);
    expect(noTimerAdapter.capabilities.limitationNote).toContain('NOT_GUARANTEED');

    const res = await noTimerAdapter.getChainId();
    expect(res.ok).toBe(true);
    expect(res.timeoutGuaranteed).toBe(false);
  });

  it('15. creates ZERO payment, order-confirmation, subscription, or license rows on any RPC adapter error (and verifies happy path stays strictly DRY_RUN)', async () => {
    const env = trackEnv(createTestEnv());
    const { alice, order } = await seedEnvWithOrder(env);
    const amountMicro = order.snapshot.payableAmountUsdcMicro;

    const failingScenarios = [
      // HTTP 429
      createPolygonRpcAdapter({
        allowlistedUrls: [MOCK_RPC_URL],
        fetchImpl: async () =>
          makeMockHttpResponse({
            status: 429,
            ok: false,
            headers: { 'Retry-After': '10' },
            body: '',
          }),
      }),
      // Redirect outside allowlist
      createPolygonRpcAdapter({
        allowlistedUrls: [MOCK_RPC_URL],
        fetchImpl: async (_url: string, init: any) => {
          const req = JSON.parse(init.body);
          return makeMockHttpResponse({
            status: 200,
            redirected: true,
            url: MOCK_DISALLOWED_URL,
            body: JSON.stringify({ jsonrpc: '2.0', id: req.id, result: '0x89' }),
          });
        },
      }),
      // Wrong JSON-RPC id
      createPolygonRpcAdapter({
        allowlistedUrls: [MOCK_RPC_URL],
        fetchImpl: makeJsonRpcFetchImpl((_m, _p, id) =>
          makeMockHttpResponse({
            body: JSON.stringify({ jsonrpc: '2.0', id: Number(id) + 5, result: '0x89' }),
          })
        ),
      }),
      // Invalid JSON
      createPolygonRpcAdapter({
        allowlistedUrls: [MOCK_RPC_URL],
        fetchImpl: async () => makeMockHttpResponse({ body: '{truncated' }),
      }),
      // Block hash mismatch between receipt and header
      createPolygonRpcAdapter({
        allowlistedUrls: [MOCK_RPC_URL],
        fetchImpl: makeJsonRpcFetchImpl((method, params, id) => {
          const fixtures = makeFullChainFixtures({
            receiptBlockHash: BLOCK_HASH_VALID,
            headerBlockHash: BLOCK_HASH_MISMATCH,
            txBlockHash: BLOCK_HASH_VALID,
            logs: [makeTransferLog({ amountMicro })],
          });
          if (method === 'eth_chainId') {
            return makeMockHttpResponse({ body: JSON.stringify({ jsonrpc: '2.0', id, result: '0x89' }) });
          }
          if (method === 'eth_getTransactionByHash') {
            return makeMockHttpResponse({ body: JSON.stringify({ jsonrpc: '2.0', id, result: fixtures.tx }) });
          }
          if (method === 'eth_getTransactionReceipt') {
            return makeMockHttpResponse({ body: JSON.stringify({ jsonrpc: '2.0', id, result: fixtures.receipt }) });
          }
          if (method === 'eth_getBlockByNumber') {
            const blk = params[0] === 'latest' ? fixtures.latestBlock : fixtures.block;
            return makeMockHttpResponse({ body: JSON.stringify({ jsonrpc: '2.0', id, result: blk }) });
          }
          return makeMockHttpResponse({ status: 500, ok: false, body: '' });
        }),
      }),
      // Removed log in receipt
      createPolygonRpcAdapter({
        allowlistedUrls: [MOCK_RPC_URL],
        fetchImpl: makeJsonRpcFetchImpl((method, params, id) => {
          const fixtures = makeFullChainFixtures({
            logs: [makeTransferLog({ amountMicro, removed: true })],
          });
          if (method === 'eth_chainId') {
            return makeMockHttpResponse({ body: JSON.stringify({ jsonrpc: '2.0', id, result: '0x89' }) });
          }
          if (method === 'eth_getTransactionByHash') {
            return makeMockHttpResponse({ body: JSON.stringify({ jsonrpc: '2.0', id, result: fixtures.tx }) });
          }
          if (method === 'eth_getTransactionReceipt') {
            return makeMockHttpResponse({ body: JSON.stringify({ jsonrpc: '2.0', id, result: fixtures.receipt }) });
          }
          if (method === 'eth_getBlockByNumber') {
            const blk = params[0] === 'latest' ? fixtures.latestBlock : fixtures.block;
            return makeMockHttpResponse({ body: JSON.stringify({ jsonrpc: '2.0', id, result: blk }) });
          }
          return makeMockHttpResponse({ status: 500, ok: false, body: '' });
        }),
      }),
    ];

    for (const adapter of failingScenarios) {
      const res = await verifyPolygonPaymentWithRpc(
        {
          orderCode: order.orderCode,
          txHash: TX_HASH,
          userId: alice.id,
          telegramId: alice.telegramId,
        },
        { ...env.deps, rpcProvider: adapter }
      );
      expect(res).toBeDefined();
      expect(res!.ok).toBe(false);
      expect(res!.paymentMode).toBe('DRY_RUN');
      expect(res!.subscriptionUpdated).toBe(false);
      expect(res!.licenseIssued).toBe(false);
      await assertZeroCommercialSideEffects(env.dbClient);
      const storedOrder = await env.dbClient.select().from(orders).all();
      expect(storedOrder[0]!.status).toBe('draft_phase0');
    }

    // End-to-end valid strict-adapter flow verifies cleanly in DRY_RUN with zero license/subscription issuance
    const validAdapter = createPolygonRpcAdapter({
      allowlistedUrls: [MOCK_RPC_URL],
      forceNoTimers: true,
      forceNoAbortController: true,
      fetchImpl: makeJsonRpcFetchImpl((method, params, id) => {
        const fixtures = makeFullChainFixtures({
          logs: [
            makeTransferLog({ from: SYNTHETIC_SENDER_OTHER, to: SYNTHETIC_RECEIVER, amountMicro }),
            makeTransferLog({ from: SYNTHETIC_SENDER_LEGIT, to: SYNTHETIC_RECEIVER, amountMicro }),
          ],
        });
        if (method === 'eth_chainId') {
          return makeMockHttpResponse({ body: JSON.stringify({ jsonrpc: '2.0', id, result: '0x89' }) });
        }
        if (method === 'eth_getTransactionByHash') {
          return makeMockHttpResponse({ body: JSON.stringify({ jsonrpc: '2.0', id, result: fixtures.tx }) });
        }
        if (method === 'eth_getTransactionReceipt') {
          return makeMockHttpResponse({ body: JSON.stringify({ jsonrpc: '2.0', id, result: fixtures.receipt }) });
        }
        if (method === 'eth_getBlockByNumber') {
          const blk = params[0] === 'latest' ? fixtures.latestBlock : fixtures.block;
          return makeMockHttpResponse({ body: JSON.stringify({ jsonrpc: '2.0', id, result: blk }) });
        }
        return makeMockHttpResponse({ status: 500, ok: false, body: '' });
      }),
    });

    const okRes = await verifyPolygonPaymentWithRpc(
      {
        orderCode: order.orderCode,
        txHash: TX_HASH,
        userId: alice.id,
        telegramId: alice.telegramId,
      },
      { ...env.deps, rpcProvider: validAdapter }
    );
    expect(okRes).toBeDefined();
    expect(okRes!.ok).toBe(true);
    expect(okRes!.outcome).toBe(VERIFICATION_OUTCOMES.VERIFIED_DRY_RUN);
    expect(okRes!.paymentMode).toBe('DRY_RUN');
    expect(okRes!.subscriptionUpdated).toBe(false);
    expect(okRes!.licenseIssued).toBe(false);
    expect((okRes as { timeoutGuaranteed?: boolean }).timeoutGuaranteed).toBe(false);
    expect((okRes as { payment: { senderAddress: string } }).payment.senderAddress).toBe(
      SYNTHETIC_SENDER_LEGIT
    );
    expect(await env.dbClient.select().from(subscriptions).all()).toHaveLength(0);
    expect(await env.dbClient.select().from(licenses).all()).toHaveLength(0);
    expect(await env.dbClient.select().from(licenseHistory).all()).toHaveLength(0);
  });
});
