import Database from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';
import {
  COMMERCIAL_CHAIN_ID,
  COMMERCIAL_CONFIG_STATUSES,
  COMMERCIAL_NETWORK,
  COMMERCIAL_TOKEN_CONTRACT,
  COMMERCIAL_TOKEN_DECIMALS,
  saveCommercialPaymentConfig,
} from '../lib/commercialConfig.js';
import { createOrReuseOrder, seedCanonicalPlans } from '../lib/commercialOrders.js';
import { ConfiguredBackendOwnerTelegramId } from '../lib/ownerConfig.js';
import {
  DEFAULT_MAX_RESPONSE_BYTES,
  RPC_ADAPTER_ERROR_CODES,
  createPolygonRpcAdapter,
  expandIpv6ToHextets,
  isDisallowedHost,
  validateAllowlistedRpcUrls,
  verifyFinalResponseUrlAgainstAllowlist,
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
const MOCK_RPC_URL = 'https://rpc-mock.example.invalid/polygon';
const MOCK_DISALLOWED_URL = 'https://evil-redirect.example.invalid/polygon';
const SYNTHETIC_RECEIVER = '0x1111111111111111111111111111111111111111';
const SYNTHETIC_SENDER = '0x3333333333333333333333333333333333333333';
const TX_HASH = '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';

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

function makeHeaders(map: Record<string, string> = {}) {
  const normalized = new Map<string, string>();
  for (const [k, v] of Object.entries(map)) {
    normalized.set(k.toLowerCase(), v);
  }
  return {
    get: (name: string) => normalized.get(name.toLowerCase()) ?? null,
  };
}

function makeStreamResponse(options: {
  status?: number;
  ok?: boolean;
  url?: string | undefined;
  redirected?: boolean;
  headers?: Record<string, string>;
  body: ReadableStream<Uint8Array> | AsyncIterable<Uint8Array> | null | undefined;
}) {
  const status = options.status ?? 200;
  const resolvedUrl = Object.prototype.hasOwnProperty.call(options, 'url')
    ? options.url
    : MOCK_RPC_URL;
  return {
    status,
    ok: options.ok ?? (status >= 200 && status < 300),
    url: resolvedUrl,
    redirected: options.redirected ?? false,
    bodyUsed: false,
    body: options.body,
    headers: makeHeaders(options.headers ?? {}),
    // Intentionally poison res.text() & res.json() to prove adapter NEVER calls them!
    text: async () => {
      throw new Error('UNSAFE_RES_TEXT_MUST_NEVER_BE_CALLED');
    },
    json: async () => {
      throw new Error('UNSAFE_RES_JSON_MUST_NEVER_BE_CALLED');
    },
  };
}

function textToStream(text: string): ReadableStream<Uint8Array> {
  const bytes = new TextEncoder().encode(text);
  return new ReadableStream<Uint8Array>({
    start(controller) {
      if (bytes.byteLength > 0) {
        controller.enqueue(bytes);
      }
      controller.close();
    },
  });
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
      nowMs: () => BASE_NOW_MS,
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

async function seedEnvWithOrder(env: ReturnType<typeof createTestEnv>) {
  const nowIso = new Date(BASE_NOW_MS).toISOString();
  await seedCanonicalPlans(env.dbClient, nowIso);
  const inserted = await env.dbClient
    .insert(users)
    .values({
      telegramId: '8300001',
      username: 'alice_5727a',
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
      idempotencyKey: 'idem-p5727a-0001',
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

describe('Phase 57.2.7A — Independent Security Remediation Suite (15 Mandatory Cases)', () => {
  it('1. rejects all canonicalized hex IPv6-mapped IPv4, loopback, unspecified, private, and link-local IPv6 forms', () => {
    const blockedUrls = [
      'https://[::ffff:7f00:1]/rpc',
      'https://[::ffff:a00:1]/rpc',
      'https://[::ffff:a9fe:a9fe]/rpc',
      'https://[::ffff:c0a8:101]/rpc',
      'https://[::ffff:ac10:1]/rpc',
      'https://[::ffff:127.0.0.1]/rpc',
      'https://[::ffff:169.254.169.254]/rpc',
      'https://[::ffff:10.0.0.1]/rpc',
      'https://[0:0:0:0:0:ffff:7f00:0001]/rpc',
      'https://[::1]/rpc',
      'https://[::]/rpc',
      'https://[fc00::1]/rpc',
      'https://[fd12:3456:789a::1]/rpc',
      'https://[fe80::1]/rpc',
      'https://[ff02::1]/rpc',
      'https://[64:ff9b::7f00:1]/rpc',
      'https://[::7f00:1]/rpc',
      'https://[2001:db8::1]/rpc',
    ];

    for (const url of blockedUrls) {
      const check = validateAllowlistedRpcUrls([url]);
      expect(check.ok, `Expected ${url} to be rejected`).toBe(false);
      expect(check.code).toBe(RPC_ADAPTER_ERROR_CODES.RPC_ALLOWLIST_INVALID);
    }

    // Confirm canonicalizer parses WHATWG-normalized hex mapped IPv4 accurately
    expect(expandIpv6ToHextets('::ffff:7f00:1')).toEqual([0, 0, 0, 0, 0, 0xffff, 0x7f00, 0x0001]);
    expect(expandIpv6ToHextets('::ffff:a9fe:a9fe')).toEqual([0, 0, 0, 0, 0, 0xffff, 0xa9fe, 0xa9fe]);
    expect(isDisallowedHost('::ffff:7f00:1')).toBe(true);
    expect(isDisallowedHost('::ffff:a00:1')).toBe(true);
    expect(isDisallowedHost('::ffff:a9fe:a9fe')).toBe(true);
    expect(isDisallowedHost('::ffff:c0a8:101')).toBe(true);
    expect(isDisallowedHost('::ffff:ac10:1')).toBe(true);
    expect(isDisallowedHost('::ffff:0808:0808')).toBe(false); // public 8.8.8.8 sanity check
  });

  it('2. rejects localhost with trailing dot and other ambiguous hostnames or embedded credentials', () => {
    const blocked = [
      'https://localhost./rpc',
      'https://sub.localhost./rpc',
      'https://rpc-mock.example.invalid./rpc',
      'https://rpc-mock..example.invalid/rpc',
      'https://user:pass@rpc-mock.example.invalid/rpc',
      'https://onlyuser@rpc-mock.example.invalid/rpc',
      'https://foo.local./rpc',
    ];
    for (const url of blocked) {
      const res = validateAllowlistedRpcUrls([url]);
      expect(res.ok, `Expected ${url} to be rejected`).toBe(false);
      expect(res.code).toBe(RPC_ADAPTER_ERROR_CODES.RPC_ALLOWLIST_INVALID);
    }
  });

  it('3. rejects explicit HTTPS ports other than 443', () => {
    for (const port of [80, 444, 8080, 8443, 8545]) {
      const res = validateAllowlistedRpcUrls([`https://rpc-mock.example.invalid:${port}/polygon`]);
      expect(res.ok).toBe(false);
      expect(res.code).toBe(RPC_ADAPTER_ERROR_CODES.RPC_ALLOWLIST_INVALID);
      expect(res.reason).toBe('NON_STANDARD_HTTPS_PORT_FORBIDDEN');
    }
  });

  it('4. accepts default HTTPS port (omitted or explicit :443 stripped by WHATWG URL parser)', () => {
    const omitted = validateAllowlistedRpcUrls(['https://rpc-mock.example.invalid/polygon']);
    const explicit443 = validateAllowlistedRpcUrls(['https://rpc-mock.example.invalid:443/polygon']);
    expect(omitted.ok).toBe(true);
    expect(explicit443.ok).toBe(true);
    expect(explicit443.entries![0]!.origin).toBe('https://rpc-mock.example.invalid');
  });

  it('5. fails closed when res.url is empty or undefined', async () => {
    const allowlist = validateAllowlistedRpcUrls([MOCK_RPC_URL]);
    expect(allowlist.ok).toBe(true);

    expect(verifyFinalResponseUrlAgainstAllowlist({ status: 200, url: '', redirected: false }, allowlist.entries).ok).toBe(false);
    expect(verifyFinalResponseUrlAgainstAllowlist({ status: 200, url: '   ', redirected: false }, allowlist.entries).ok).toBe(false);
    expect(verifyFinalResponseUrlAgainstAllowlist({ status: 200, url: undefined, redirected: false }, allowlist.entries).ok).toBe(false);

    const adapter = createPolygonRpcAdapter({
      allowlistedUrls: [MOCK_RPC_URL],
      fetchImpl: async () =>
        makeStreamResponse({
          status: 200,
          url: undefined,
          redirected: false,
          body: textToStream(JSON.stringify({ jsonrpc: '2.0', id: 1, result: '0x89' })),
        }),
    });
    const res = await adapter.getChainId();
    expect(res.ok).toBe(false);
    expect(res.code).toBe(RPC_ADAPTER_ERROR_CODES.RPC_REDIRECT_BLOCKED);
    expect(res.retryable).toBe(false);
  });

  it('6. unconditionally rejects any response with res.redirected === true', async () => {
    const adapter = createPolygonRpcAdapter({
      allowlistedUrls: [MOCK_RPC_URL],
      fetchImpl: async () =>
        makeStreamResponse({
          status: 200,
          url: MOCK_RPC_URL, // even if same allowlisted URL!
          redirected: true,
          body: textToStream(JSON.stringify({ jsonrpc: '2.0', id: 1, result: '0x89' })),
        }),
    });
    const res = await adapter.getChainId();
    expect(res.ok).toBe(false);
    expect(res.code).toBe(RPC_ADAPTER_ERROR_CODES.RPC_REDIRECT_BLOCKED);
    expect(res.retryable).toBe(false);
  });

  it('7. rejects final URL outside allowlist or with non-443 port / disallowed IPv6', async () => {
    const badFinalUrls = [
      MOCK_DISALLOWED_URL,
      'https://rpc-mock.example.invalid:8443/polygon',
      'https://[::ffff:7f00:1]/polygon',
      'https://localhost./polygon',
      'http://rpc-mock.example.invalid/polygon',
    ];
    for (const badUrl of badFinalUrls) {
      const adapter = createPolygonRpcAdapter({
        allowlistedUrls: [MOCK_RPC_URL],
        fetchImpl: async () =>
          makeStreamResponse({
            status: 200,
            url: badUrl,
            redirected: false,
            body: textToStream(JSON.stringify({ jsonrpc: '2.0', id: 1, result: '0x89' })),
          }),
      });
      const res = await adapter.getChainId();
      expect(res.ok, `Expected final URL ${badUrl} to be blocked`).toBe(false);
      expect(res.code).toBe(RPC_ADAPTER_ERROR_CODES.RPC_REDIRECT_BLOCKED);
      expect(res.retryable).toBe(false);
    }
  });

  it('8. rejects responses with Content-Length > 1 MiB BEFORE reading the stream body', async () => {
    let readerRequested = false;
    let streamCancelled = false;
    const body = {
      getReader() {
        readerRequested = true;
        return {
          read: async () => ({ done: false, value: new Uint8Array(10) }),
          cancel: async () => {
            streamCancelled = true;
          },
          releaseLock() {},
        };
      },
      async cancel() {
        streamCancelled = true;
      },
    } as unknown as ReadableStream<Uint8Array>;
    const adapter = createPolygonRpcAdapter({
      allowlistedUrls: [MOCK_RPC_URL],
      fetchImpl: async () =>
        makeStreamResponse({
          status: 200,
          headers: { 'Content-Length': String(DEFAULT_MAX_RESPONSE_BYTES + 1) },
          body,
        }),
    });
    const res = await adapter.getChainId();
    expect(res.ok).toBe(false);
    expect(res.code).toBe(RPC_ADAPTER_ERROR_CODES.RPC_RESPONSE_TOO_LARGE);
    expect(res.retryable).toBe(false);
    expect(readerRequested).toBe(false);
    expect(streamCancelled).toBe(true);
  });

  it('9. stops reading and rejects streaming response without Content-Length once it exceeds 1 MiB', async () => {
    let chunksPulled = 0;
    let streamCancelled = false;
    const chunkSize = 256 * 1024; // 256 KiB per chunk (4 chunks = 1 MiB, 5th chunk crosses cap)
    const oversizedStream = new ReadableStream<Uint8Array>({
      pull(controller) {
        chunksPulled += 1;
        controller.enqueue(new Uint8Array(chunkSize).fill(0x61));
      },
      cancel() {
        streamCancelled = true;
      },
    });

    const adapter = createPolygonRpcAdapter({
      allowlistedUrls: [MOCK_RPC_URL],
      fetchImpl: async () =>
        makeStreamResponse({
          status: 200,
          body: oversizedStream,
        }),
    });
    const res = await adapter.getChainId();
    expect(res.ok).toBe(false);
    expect(res.code).toBe(RPC_ADAPTER_ERROR_CODES.RPC_RESPONSE_TOO_LARGE);
    expect(res.retryable).toBe(false);
    expect(chunksPulled).toBeLessThanOrEqual(6);
    expect(streamCancelled).toBe(true);
  });

  it('10. fails closed on incomplete or throwing stream reads (and supports async-iterable body)', async () => {
    const throwingStream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('{"jsonrpc":"2.0",'));
      },
      pull(controller) {
        controller.error(new Error('network stream reset'));
      },
    });

    const adapterErr = createPolygonRpcAdapter({
      allowlistedUrls: [MOCK_RPC_URL],
      fetchImpl: async () => makeStreamResponse({ status: 200, body: throwingStream }),
    });
    const errRes = await adapterErr.getChainId();
    expect(errRes.ok).toBe(false);
    expect(errRes.code).toBe(RPC_ADAPTER_ERROR_CODES.RPC_INVALID_JSON);

    // Async iterable body (matches tgcloud `for await (const chunk of res.body)`) works cleanly
    const asyncIterableBody: AsyncIterable<Uint8Array> = {
      async *[Symbol.asyncIterator]() {
        yield new TextEncoder().encode('{"jsonrpc":"2.0","id":1,');
        yield new TextEncoder().encode('"result":"0x89"}');
      },
    };
    const adapterIter = createPolygonRpcAdapter({
      allowlistedUrls: [MOCK_RPC_URL],
      fetchImpl: async () => makeStreamResponse({ status: 200, body: asyncIterableBody }),
    });
    const okRes = await adapterIter.getChainId();
    expect(okRes.ok).toBe(true);
    expect(okRes.value).toBe(137);
  });

  it('11. fails closed without falling back to res.text() or res.json() when stream reader is unavailable', async () => {
    const adapter = createPolygonRpcAdapter({
      allowlistedUrls: [MOCK_RPC_URL],
      fetchImpl: async () =>
        makeStreamResponse({
          status: 200,
          body: null,
        }),
    });
    const res = await adapter.getChainId();
    expect(res.ok).toBe(false);
    expect(res.code).toBe(RPC_ADAPTER_ERROR_CODES.RPC_INCOMPLETE_RESPONSE);
    expect(res.reason).toBe('STREAM_READER_UNAVAILABLE');
    expect(res.retryable).toBe(false);
  });

  it('12. preserves retryable: false in verifyPolygonPaymentWithRpc mapAdapterFailure (incl. RPC_RESPONSE_TOO_LARGE)', async () => {
    const env = trackEnv(createTestEnv());
    const { alice, order } = await seedEnvWithOrder(env);

    const tooLargeAdapter = createPolygonRpcAdapter({
      allowlistedUrls: [MOCK_RPC_URL],
      fetchImpl: async () =>
        makeStreamResponse({
          status: 200,
          headers: { 'Content-Length': String(DEFAULT_MAX_RESPONSE_BYTES + 100) },
          body: textToStream(''),
        }),
    });

    const res = await verifyPolygonPaymentWithRpc(
      { orderCode: order.orderCode, txHash: TX_HASH, userId: alice.id, telegramId: alice.telegramId },
      { ...env.deps, rpcProvider: tooLargeAdapter }
    );
    expect(res.ok).toBe(false);
    expect(res.code).toBe(RPC_ADAPTER_ERROR_CODES.RPC_RESPONSE_TOO_LARGE);
    expect(res.outcome).toBe(VERIFICATION_OUTCOMES.REJECTED);
    expect(res.retryable).toBe(false);
    await assertZeroCommercialSideEffects(env.dbClient);
  });

  it('13. classifies HTTP 401, 403, and 404 as strictly non-retryable REJECTED errors', async () => {
    const env = trackEnv(createTestEnv());
    const { alice, order } = await seedEnvWithOrder(env);

    for (const status of [401, 403, 404]) {
      const adapter = createPolygonRpcAdapter({
        allowlistedUrls: [MOCK_RPC_URL],
        fetchImpl: async () =>
          makeStreamResponse({
            status,
            ok: false,
            body: textToStream('denied'),
          }),
      });
      const adapterRes = await adapter.getChainId();
      expect(adapterRes.ok).toBe(false);
      expect(adapterRes.status).toBe(status);
      expect(adapterRes.retryable).toBe(false);

      const verifierRes = await verifyPolygonPaymentWithRpc(
        { orderCode: order.orderCode, txHash: TX_HASH, userId: alice.id, telegramId: alice.telegramId },
        { ...env.deps, rpcProvider: adapter }
      );
      expect(verifierRes.ok).toBe(false);
      expect(verifierRes.outcome).toBe(VERIFICATION_OUTCOMES.REJECTED);
      expect(verifierRes.retryable).toBe(false);
      expect(verifierRes.status).toBe(status);
    }
    await assertZeroCommercialSideEffects(env.dbClient);
  });

  it('14. allows HTTP 429 retry ONLY when a valid Retry-After header is present', async () => {
    const env = trackEnv(createTestEnv());
    const { alice, order } = await seedEnvWithOrder(env);

    // 429 WITH valid Retry-After -> AMBIGUOUS_RETRYABLE, retryable: true
    const withRetryAfter = createPolygonRpcAdapter({
      allowlistedUrls: [MOCK_RPC_URL],
      fetchImpl: async () =>
        makeStreamResponse({
          status: 429,
          ok: false,
          headers: { 'Retry-After': '20' },
          body: textToStream(''),
        }),
    });
    const resRetry = await verifyPolygonPaymentWithRpc(
      { orderCode: order.orderCode, txHash: TX_HASH, userId: alice.id, telegramId: alice.telegramId },
      { ...env.deps, rpcProvider: withRetryAfter }
    );
    expect(resRetry.ok).toBe(false);
    expect(resRetry.outcome).toBe(VERIFICATION_OUTCOMES.AMBIGUOUS_RETRYABLE);
    expect(resRetry.retryable).toBe(true);
    expect(resRetry.retryAfterSec).toBe(20);

    // 429 WITHOUT Retry-After -> REJECTED, retryable: false
    const withoutRetryAfter = createPolygonRpcAdapter({
      allowlistedUrls: [MOCK_RPC_URL],
      fetchImpl: async () =>
        makeStreamResponse({
          status: 429,
          ok: false,
          body: textToStream(''),
        }),
    });
    const resNoRetry = await verifyPolygonPaymentWithRpc(
      { orderCode: order.orderCode, txHash: TX_HASH, userId: alice.id, telegramId: alice.telegramId },
      { ...env.deps, rpcProvider: withoutRetryAfter }
    );
    expect(resNoRetry.ok).toBe(false);
    expect(resNoRetry.outcome).toBe(VERIFICATION_OUTCOMES.REJECTED);
    expect(resNoRetry.retryable).toBe(false);
    await assertZeroCommercialSideEffects(env.dbClient);
  });

  it('15. creates ZERO payment, order confirmation, subscription, or license rows on any remediated error path', async () => {
    const env = trackEnv(createTestEnv());
    const { alice, order } = await seedEnvWithOrder(env);

    const errorAdapters = [
      createPolygonRpcAdapter({
        allowlistedUrls: [MOCK_RPC_URL],
        fetchImpl: async () =>
          makeStreamResponse({
            status: 200,
            url: undefined,
            body: textToStream('{"jsonrpc":"2.0","id":1,"result":"0x89"}'),
          }),
      }),
      createPolygonRpcAdapter({
        allowlistedUrls: [MOCK_RPC_URL],
        fetchImpl: async () =>
          makeStreamResponse({
            status: 200,
            redirected: true,
            url: MOCK_RPC_URL,
            body: textToStream('{"jsonrpc":"2.0","id":1,"result":"0x89"}'),
          }),
      }),
      createPolygonRpcAdapter({
        allowlistedUrls: [MOCK_RPC_URL],
        fetchImpl: async () =>
          makeStreamResponse({
            status: 200,
            body: null,
          }),
      }),
      createPolygonRpcAdapter({
        allowlistedUrls: [MOCK_RPC_URL],
        fetchImpl: async () =>
          makeStreamResponse({
            status: 503,
            ok: false,
            body: textToStream('upstream unavailable'),
          }),
      }),
    ];

    for (const adapter of errorAdapters) {
      const res = await verifyPolygonPaymentWithRpc(
        { orderCode: order.orderCode, txHash: TX_HASH, userId: alice.id, telegramId: alice.telegramId },
        { ...env.deps, rpcProvider: adapter }
      );
      expect(res.ok).toBe(false);
      expect(res.paymentMode).toBe('DRY_RUN');
      expect(res.subscriptionUpdated).toBe(false);
      expect(res.licenseIssued).toBe(false);
    }

    // Transient 503 remains retryable while keeping zero DB side effects
    const lastRes = await verifyPolygonPaymentWithRpc(
      { orderCode: order.orderCode, txHash: TX_HASH, userId: alice.id, telegramId: alice.telegramId },
      { ...env.deps, rpcProvider: errorAdapters[3]! }
    );
    expect(lastRes.outcome).toBe(VERIFICATION_OUTCOMES.AMBIGUOUS_RETRYABLE);
    expect(lastRes.retryable).toBe(true);

    await assertZeroCommercialSideEffects(env.dbClient);
    const storedOrder = await env.dbClient.select().from(orders).all();
    expect(storedOrder[0]!.status).toBe('draft_phase0');
  });
});
