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
  DEFAULT_MAX_RESPONSE_BYTES,
  MAX_RETRY_AFTER_SECONDS,
  RPC_ADAPTER_ERROR_CODES,
  createPolygonRpcAdapter,
  isDisallowedHost,
  parseRetryAfterHeader,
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

// Strictly synthetic non-routable URLs and wallets ONLY.
const MOCK_RPC_URL = 'https://rpc-mock.example.invalid/polygon';
const MOCK_DISALLOWED_URL = 'https://evil-redirect.example.invalid/polygon';
const SYNTHETIC_RECEIVER = '0x1111111111111111111111111111111111111111';
const SYNTHETIC_SENDER = '0x3333333333333333333333333333333333333333';
const TX_HASH = '0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';

const OWNER_ID = ConfiguredBackendOwnerTelegramId;
const BASE_NOW_MS = 1_765_500_000_000;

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

function makePoisonedResponse(options: {
  status?: number;
  ok?: boolean;
  url?: string | undefined;
  redirected?: boolean;
  headers?: Record<string, string>;
  body: unknown;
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
  vi.restoreAllMocks();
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
      telegramId: '8400001',
      username: 'alice_5727a2',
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
      idempotencyKey: 'idem-p5727a2-0001',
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

describe('Phase 57.2.7A.2 — Final Local RPC Adapter Hardening', () => {
  describe('A. IPv6 Transition Prefixes (6to4 2002::/16 & Teredo 2001:0000::/32)', () => {
    it('blocks all CIDR boundaries inside 2002::/16 (6to4) and allows adjacent outside boundaries', () => {
      const blocked = [
        '2002::',
        '2002::1',
        '2002:7f00:0001::1',
        '2002:a9fe:a9fe::1',
        '2002:ffff:ffff:ffff:ffff:ffff:ffff:ffff',
      ];
      for (const ip of blocked) {
        expect(isDisallowedHost(ip), `Expected 6to4 ${ip} to be blocked`).toBe(true);
        const allow = validateAllowlistedRpcUrls([`https://[${ip}]/rpc`]);
        expect(allow.ok, `Expected https://[${ip}]/rpc to be rejected`).toBe(false);
        expect(allow.code).toBe(RPC_ADAPTER_ERROR_CODES.RPC_ALLOWLIST_INVALID);
      }

      const allowedBoundaries = [
        '2001:ffff:ffff:ffff:ffff:ffff:ffff:ffff',
        '2003::',
        '2003::1',
      ];
      for (const ip of allowedBoundaries) {
        expect(isDisallowedHost(ip), `Expected boundary ${ip} outside 2002::/16 to be allowed`).toBe(false);
        expect(validateAllowlistedRpcUrls([`https://[${ip}]/rpc`]).ok).toBe(true);
      }
    });

    it('blocks all CIDR boundaries inside 2001:0000::/32 (Teredo) and allows adjacent outside boundaries', () => {
      const blocked = [
        '2001:0::',
        '2001:0000::1',
        '2001:0000:4136:e378:8000:63bf:3fff:fdd2',
        '2001:0000:ffff:ffff:ffff:ffff:ffff:ffff',
      ];
      for (const ip of blocked) {
        expect(isDisallowedHost(ip), `Expected Teredo ${ip} to be blocked`).toBe(true);
        const allow = validateAllowlistedRpcUrls([`https://[${ip}]/rpc`]);
        expect(allow.ok, `Expected https://[${ip}]/rpc to be rejected`).toBe(false);
        expect(allow.code).toBe(RPC_ADAPTER_ERROR_CODES.RPC_ALLOWLIST_INVALID);
      }

      const allowedBoundaries = [
        '2000:ffff:ffff:ffff:ffff:ffff:ffff:ffff',
        '2001:0001::',
        '2001:0001::1',
      ];
      for (const ip of allowedBoundaries) {
        expect(isDisallowedHost(ip), `Expected boundary ${ip} outside 2001:0000::/32 to be allowed`).toBe(false);
        expect(validateAllowlistedRpcUrls([`https://[${ip}]/rpc`]).ok).toBe(true);
      }
    });
  });

  describe('B. Final Response URL Query, Fragment, Malformed & Unexpected Encoding Policy', () => {
    it('accepts clean allowlisted final URLs and rejects query, fragment, malformed, traversal, and encoded variants', () => {
      const allowlist = validateAllowlistedRpcUrls([MOCK_RPC_URL]);
      expect(allowlist.ok).toBe(true);

      const allowedUrls = [
        MOCK_RPC_URL,
        'https://rpc-mock.example.invalid/polygon/',
        'https://rpc-mock.example.invalid/polygon/v2',
        'https://rpc-mock.example.invalid:443/polygon',
      ];
      for (const url of allowedUrls) {
        const res = verifyFinalResponseUrlAgainstAllowlist(
          { status: 200, url, redirected: false },
          allowlist.entries
        );
        expect(res.ok, `Expected clean final URL ${url} to pass`).toBe(true);
      }

      const blockedUrls: Array<[string | undefined | null, string]> = [
        ['https://rpc-mock.example.invalid/polygon?foo=bar', 'FINAL_RESPONSE_URL_QUERY_FORBIDDEN'],
        ['https://rpc-mock.example.invalid/polygon?', 'FINAL_RESPONSE_URL_QUERY_FORBIDDEN'],
        ['https://rpc-mock.example.invalid/polygon#frag', 'FINAL_RESPONSE_URL_FRAGMENT_FORBIDDEN'],
        ['https://rpc-mock.example.invalid/polygon#', 'FINAL_RESPONSE_URL_FRAGMENT_FORBIDDEN'],
        ['https://rpc-mock.example.invalid/polygon?a=1#b', 'FINAL_RESPONSE_URL_QUERY_FORBIDDEN'],
        ['', 'FINAL_RESPONSE_URL_MISSING_OR_EMPTY'],
        ['   ', 'FINAL_RESPONSE_URL_MALFORMED_CHARS'],
        [undefined, 'FINAL_RESPONSE_URL_MISSING_OR_EMPTY'],
        [null, 'FINAL_RESPONSE_URL_MISSING_OR_EMPTY'],
        ['https://rpc-mock.example.invalid/polygon\n', 'FINAL_RESPONSE_URL_MALFORMED_CHARS'],
        ['https://rpc-mock.example.invalid/polygon\\evil', 'FINAL_RESPONSE_URL_MALFORMED_CHARS'],
        ['not-a-valid-url', 'FINAL_RESPONSE_URL_UNPARSEABLE'],
        ['https://rpc-mock.example.invalid/polygon/%ZZ', 'FINAL_RESPONSE_URL_ENCODING_FORBIDDEN'],
        ['https://rpc-mock.example.invalid/polygon/%2', 'FINAL_RESPONSE_URL_ENCODING_FORBIDDEN'],
        ['https://rpc-mock.example.invalid/poly%67on', 'FINAL_RESPONSE_URL_ENCODING_FORBIDDEN'],
        ['https://rpc-mock.example.invalid/polygon%2fsub', 'FINAL_RESPONSE_URL_ENCODING_FORBIDDEN'],
        ['https://rpc-mock.example.invalid/polygon%3ffoo=bar', 'FINAL_RESPONSE_URL_ENCODING_FORBIDDEN'],
        ['https://rpc-mock.example.invalid/polygon%23frag', 'FINAL_RESPONSE_URL_ENCODING_FORBIDDEN'],
        ['https://rpc-mock.example.invalid/polygon/%252f', 'FINAL_RESPONSE_URL_ENCODING_FORBIDDEN'],
        ['https://rpc-mock.%65xample.invalid/polygon', 'FINAL_RESPONSE_URL_ENCODING_FORBIDDEN'],
        ['https://rpc-mock.example.invalid/polygon/../polygon', 'FINAL_RESPONSE_URL_PATH_TRAVERSAL_FORBIDDEN'],
        ['https://rpc-mock.example.invalid/polygon/./sub', 'FINAL_RESPONSE_URL_PATH_TRAVERSAL_FORBIDDEN'],
        ['https://rpc-mock.example.invalid/polygon/..', 'FINAL_RESPONSE_URL_PATH_TRAVERSAL_FORBIDDEN'],
        [MOCK_DISALLOWED_URL, 'REDIRECT_ESCAPED_ALLOWLIST'],
      ];

      for (const [badUrl, expectedReason] of blockedUrls) {
        const res = verifyFinalResponseUrlAgainstAllowlist(
          { status: 200, url: badUrl as string, redirected: false },
          allowlist.entries
        );
        expect(res.ok, `Expected final URL ${String(badUrl)} to be rejected`).toBe(false);
        expect(res.code).toBe(RPC_ADAPTER_ERROR_CODES.RPC_REDIRECT_BLOCKED);
        expect(res.reason).toBe(expectedReason);
      }

      // Invalid allowlistEntries fails closed
      expect(
        verifyFinalResponseUrlAgainstAllowlist({ status: 200, url: MOCK_RPC_URL, redirected: false }, []).ok
      ).toBe(false);
    });
  });

  describe('C. Redirect Stream Cleanup (Never Masks RPC_REDIRECT_BLOCKED)', () => {
    it('cancels response body on redirect rejection and preserves RPC_REDIRECT_BLOCKED / retryable: false', async () => {
      const cases = [
        { name: 'HTTP 302', status: 302, url: MOCK_RPC_URL, redirected: false },
        { name: 'redirected: true', status: 200, url: MOCK_RPC_URL, redirected: true },
        { name: 'escaped allowlist', status: 200, url: MOCK_DISALLOWED_URL, redirected: false },
        { name: 'query string', status: 200, url: `${MOCK_RPC_URL}?leak=1`, redirected: false },
      ];

      for (const testCase of cases) {
        let cancelCalled = 0;
        const body = {
          getReader() {
            throw new Error('BODY_MUST_NOT_BE_READ_ON_REDIRECT');
          },
          async cancel() {
            cancelCalled += 1;
          },
        };
        const adapter = createPolygonRpcAdapter({
          allowlistedUrls: [MOCK_RPC_URL],
          fetchImpl: async () =>
            makePoisonedResponse({
              status: testCase.status,
              url: testCase.url,
              redirected: testCase.redirected,
              body,
            }),
        });
        const res = await adapter.getChainId();
        expect(res.ok, testCase.name).toBe(false);
        expect(res.code, testCase.name).toBe(RPC_ADAPTER_ERROR_CODES.RPC_REDIRECT_BLOCKED);
        expect(res.retryable, testCase.name).toBe(false);
        expect(cancelCalled, `Expected body.cancel() on ${testCase.name}`).toBe(1);
      }
    });

    it('swallows sync throw, async rejection, and throwing .body getter without masking RPC_REDIRECT_BLOCKED', async () => {
      const syncThrowBody = {
        cancel() {
          throw new Error('SYNC_CANCEL_BOOM');
        },
      };
      const asyncRejectBody = {
        cancel: async () => {
          throw new Error('ASYNC_CANCEL_BOOM');
        },
      };

      const adapterSync = createPolygonRpcAdapter({
        allowlistedUrls: [MOCK_RPC_URL],
        fetchImpl: async () =>
          makePoisonedResponse({ status: 307, url: MOCK_DISALLOWED_URL, body: syncThrowBody }),
      });
      const resSync = await adapterSync.getChainId();
      expect(resSync.ok).toBe(false);
      expect(resSync.code).toBe(RPC_ADAPTER_ERROR_CODES.RPC_REDIRECT_BLOCKED);
      expect(resSync.retryable).toBe(false);

      const adapterAsync = createPolygonRpcAdapter({
        allowlistedUrls: [MOCK_RPC_URL],
        fetchImpl: async () =>
          makePoisonedResponse({ status: 200, redirected: true, url: MOCK_RPC_URL, body: asyncRejectBody }),
      });
      const resAsync = await adapterAsync.getChainId();
      expect(resAsync.ok).toBe(false);
      expect(resAsync.code).toBe(RPC_ADAPTER_ERROR_CODES.RPC_REDIRECT_BLOCKED);
      expect(resAsync.retryable).toBe(false);

      const adapterThrowingGetter = createPolygonRpcAdapter({
        allowlistedUrls: [MOCK_RPC_URL],
        fetchImpl: async () => ({
          status: 302,
          ok: false,
          url: MOCK_DISALLOWED_URL,
          redirected: false,
          headers: makeHeaders(),
          get body() {
            throw new Error('BODY_GETTER_BOOM');
          },
        }),
      });
      const resGetter = await adapterThrowingGetter.getChainId();
      expect(resGetter.ok).toBe(false);
      expect(resGetter.code).toBe(RPC_ADAPTER_ERROR_CODES.RPC_REDIRECT_BLOCKED);
      expect(resGetter.retryable).toBe(false);
    });
  });

  describe('D. Large String Chunk Pre-Encode Guard (1 MiB Hard Cap, Zero Buffer Fallback)', () => {
    it('rejects oversized ASCII, multibyte UTF-8, and emoji string chunks BEFORE calling TextEncoder.encode()', async () => {
      const encodeSpy = vi.spyOn(TextEncoder.prototype, 'encode');
      const oversizedCases = [
        { name: 'ASCII > 1 MiB', chunk: 'a'.repeat(DEFAULT_MAX_RESPONSE_BYTES + 1) },
        { name: 'Multibyte 3-byte UTF-8 > 1 MiB (length < 1 MiB)', chunk: '€'.repeat(400_000) },
        { name: 'Surrogate pair 4-byte emoji > 1 MiB (length < 1 MiB)', chunk: '😀'.repeat(300_000) },
      ];

      for (const tc of oversizedCases) {
        encodeSpy.mockClear();
        let streamCancelled = false;
        const body = {
          getReader() {
            return {
              read: async () => ({ done: false, value: tc.chunk }),
              cancel: async () => {
                streamCancelled = true;
              },
              releaseLock() {},
            };
          },
          async cancel() {
            streamCancelled = true;
          },
        };
        const adapter = createPolygonRpcAdapter({
          allowlistedUrls: [MOCK_RPC_URL],
          fetchImpl: async () => makePoisonedResponse({ status: 200, body }),
        });
        const res = await adapter.getChainId();
        expect(res.ok, tc.name).toBe(false);
        expect(res.code, tc.name).toBe(RPC_ADAPTER_ERROR_CODES.RPC_RESPONSE_TOO_LARGE);
        expect(res.retryable, tc.name).toBe(false);
        expect(streamCancelled, `Expected cancel on ${tc.name}`).toBe(true);
        expect(encodeSpy, `TextEncoder.encode must NOT run for ${tc.name}`).not.toHaveBeenCalled();
      }
    });

    it('rejects cumulative string chunks exceeding 1 MiB via async iterator without encoding the overflowing chunk', async () => {
      const encodeSpy = vi.spyOn(TextEncoder.prototype, 'encode');
      let pulled = 0;
      const chunk1 = 'x'.repeat(600_000);
      const chunk2 = 'y'.repeat(500_000); // 600k + 500k = 1.1M > 1 MiB
      const chunk3 = 'z'.repeat(100);
      const iterBody: AsyncIterable<string> = {
        async *[Symbol.asyncIterator]() {
          pulled += 1;
          yield chunk1;
          pulled += 1;
          yield chunk2;
          pulled += 1;
          yield chunk3;
        },
      };

      const adapter = createPolygonRpcAdapter({
        allowlistedUrls: [MOCK_RPC_URL],
        fetchImpl: async () => makePoisonedResponse({ status: 200, body: iterBody }),
      });
      const res = await adapter.getChainId();
      expect(res.ok).toBe(false);
      expect(res.code).toBe(RPC_ADAPTER_ERROR_CODES.RPC_RESPONSE_TOO_LARGE);
      expect(res.retryable).toBe(false);
      expect(pulled).toBe(2);
      expect(encodeSpy).toHaveBeenCalledTimes(1); // Only chunk1 encoded; chunk2 rejected before encode!
    });

    it('still decodes valid small UTF-8 string chunks cleanly', async () => {
      const iterBody: AsyncIterable<string> = {
        async *[Symbol.asyncIterator]() {
          yield '{"jsonrpc":"2.0","id":1,';
          yield '"result":"0x89"}';
        },
      };
      const adapter = createPolygonRpcAdapter({
        allowlistedUrls: [MOCK_RPC_URL],
        fetchImpl: async () => makePoisonedResponse({ status: 200, body: iterBody }),
      });
      const res = await adapter.getChainId();
      expect(res.ok).toBe(true);
      expect(res.value).toBe(137);
    });
  });

  describe('E. Async Iterator Cleanup Isolation (Sync Throw & Async Reject)', () => {
    it('does not mask STREAM_READ_ERROR when iterator.return() throws synchronously or rejects asynchronously', async () => {
      for (const returnBehavior of ['sync-throw', 'async-reject'] as const) {
        let returnCalls = 0;
        let cancelCalls = 0;
        const body = {
          [Symbol.asyncIterator]() {
            let step = 0;
            return {
              async next() {
                step += 1;
                if (step === 1) {
                  return { done: false, value: new TextEncoder().encode('{"jsonrpc":"2.0",') };
                }
                throw new Error('ITERATOR_NEXT_FAILED');
              },
              return() {
                returnCalls += 1;
                if (returnBehavior === 'sync-throw') {
                  throw new Error('SYNC_RETURN_CRASH');
                }
                return Promise.reject(new Error('ASYNC_RETURN_CRASH'));
              },
            };
          },
          async cancel() {
            cancelCalls += 1;
            throw new Error('CANCEL_ALSO_THROWS');
          },
        };

        const adapter = createPolygonRpcAdapter({
          allowlistedUrls: [MOCK_RPC_URL],
          fetchImpl: async () => makePoisonedResponse({ status: 200, body }),
        });
        const res = await adapter.getChainId();
        expect(res.ok, returnBehavior).toBe(false);
        expect(res.code, returnBehavior).toBe(RPC_ADAPTER_ERROR_CODES.RPC_INVALID_JSON);
        expect(res.reason, returnBehavior).toBe('STREAM_READ_ERROR');
        expect(returnCalls, returnBehavior).toBe(1);
        expect(cancelCalls, returnBehavior).toBe(1);
      }
    });

    it('preserves RPC_RESPONSE_TOO_LARGE and retryable: false even when iterator.return() throws synchronously', async () => {
      let returnCalls = 0;
      const body = {
        [Symbol.asyncIterator]() {
          return {
            async next() {
              return { done: false, value: new Uint8Array(DEFAULT_MAX_RESPONSE_BYTES + 1) };
            },
            return() {
              returnCalls += 1;
              throw new Error('SYNC_RETURN_CRASH_ON_TOO_LARGE');
            },
          };
        },
        async cancel() {
          throw new Error('CANCEL_CRASH_ON_TOO_LARGE');
        },
      };

      const adapter = createPolygonRpcAdapter({
        allowlistedUrls: [MOCK_RPC_URL],
        fetchImpl: async () => makePoisonedResponse({ status: 200, body }),
      });
      const res = await adapter.getChainId();
      expect(res.ok).toBe(false);
      expect(res.code).toBe(RPC_ADAPTER_ERROR_CODES.RPC_RESPONSE_TOO_LARGE);
      expect(res.reason).toBe('STREAM_EXCEEDS_MAX_BYTES');
      expect(res.retryable).toBe(false);
      expect(returnCalls).toBe(1);
    });

    it('preserves invalid-step and invalid-chunk error reasons when iterator.return() throws synchronously', async () => {
      const invalidStepBody = {
        [Symbol.asyncIterator]() {
          return {
            async next() {
              return null as unknown as IteratorResult<Uint8Array>;
            },
            return() {
              throw new Error('SYNC_RETURN_BOOM');
            },
          };
        },
      };
      const adapterStep = createPolygonRpcAdapter({
        allowlistedUrls: [MOCK_RPC_URL],
        fetchImpl: async () => makePoisonedResponse({ status: 200, body: invalidStepBody }),
      });
      const stepRes = await adapterStep.getChainId();
      expect(stepRes.ok).toBe(false);
      expect(stepRes.code).toBe(RPC_ADAPTER_ERROR_CODES.RPC_INVALID_JSON);
      expect(stepRes.reason).toBe('STREAM_READ_RESULT_INVALID');

      const invalidChunkBody = {
        [Symbol.asyncIterator]() {
          return {
            async next() {
              return { done: false, value: 12345 };
            },
            return() {
              throw new Error('SYNC_RETURN_BOOM');
            },
          };
        },
      };
      const adapterChunk = createPolygonRpcAdapter({
        allowlistedUrls: [MOCK_RPC_URL],
        fetchImpl: async () => makePoisonedResponse({ status: 200, body: invalidChunkBody }),
      });
      const chunkRes = await adapterChunk.getChainId();
      expect(chunkRes.ok).toBe(false);
      expect(chunkRes.code).toBe(RPC_ADAPTER_ERROR_CODES.RPC_INVALID_JSON);
      expect(chunkRes.reason).toBe('STREAM_CHUNK_TYPE_INVALID');
    });
  });

  describe('Retry-After Policy Documentation Tests (No Retry Loop in Adapter)', () => {
    it('documents Retry-After: 0 and past HTTP-date returning 0, clamping, and single-call adapter behavior', async () => {
      const nowMs = Date.UTC(2026, 11, 20, 12, 0, 0);
      expect(parseRetryAfterHeader('0', nowMs)).toBe(0);
      expect(parseRetryAfterHeader('Sat, 19 Dec 2026 12:00:00 GMT', nowMs)).toBe(0); // past date -> 0
      expect(parseRetryAfterHeader('Sun, 20 Dec 2026 12:00:15 GMT', nowMs)).toBe(15);
      expect(parseRetryAfterHeader('9999999', nowMs)).toBe(MAX_RETRY_AFTER_SECONDS);
      // Phase 57.2.7A.4: negative numeric strings like '-5' are strictly rejected (no longer parsed via Date.parse).
      expect(parseRetryAfterHeader('-5', nowMs)).toBeNull();
      expect(parseRetryAfterHeader('not-a-date', nowMs)).toBeNull();
      expect(parseRetryAfterHeader('', nowMs)).toBeNull();
      expect(parseRetryAfterHeader(null as unknown as string, nowMs)).toBeNull();

      let fetchCalls = 0;
      const adapter = createPolygonRpcAdapter({
        allowlistedUrls: [MOCK_RPC_URL],
        nowMs: () => nowMs,
        fetchImpl: async () => {
          fetchCalls += 1;
          return makePoisonedResponse({
            status: 429,
            ok: false,
            headers: { 'Retry-After': '0' },
            body: textToStream(''),
          });
        },
      });
      const res = await adapter.getChainId();
      expect(fetchCalls).toBe(1); // Strictly ZERO internal retry loop
      expect(res.ok).toBe(false);
      expect(res.code).toBe(RPC_ADAPTER_ERROR_CODES.RPC_RATE_LIMITED);
      expect(res.retryable).toBe(true);
      expect(res.retryAfterSec).toBe(0); // Caller MUST enforce minimum backoff & max attempts
    });
  });

  describe('DRY_RUN & ACTIVE_LIVE Lock + Zero Commercial Side Effects', () => {
    it('emits zero payment, subscription, license, or license_history rows across all hardened failure paths', async () => {
      const env = trackEnv(createTestEnv());
      const { alice, order } = await seedEnvWithOrder(env);

      // Verify ACTIVE_LIVE remains hard-blocked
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
          updatedAt: new Date(BASE_NOW_MS).toISOString(),
          updatedByTelegramId: OWNER_ID,
        },
        { paymentMode: 'DRY_RUN' }
      );
      expect(liveCheck.ok).toBe(false);
      expect('code' in liveCheck ? liveCheck.code : undefined).toBe('LIVE_MODE_DISABLED_IN_PHASE');

      const adapters = [
        // Redirect with query string & throwing body cancel
        createPolygonRpcAdapter({
          allowlistedUrls: [MOCK_RPC_URL],
          fetchImpl: async () =>
            makePoisonedResponse({
              status: 200,
              url: `${MOCK_RPC_URL}?x=1`,
              body: {
                cancel() {
                  throw new Error('CANCEL_FAIL');
                },
              },
            }),
        }),
        // Oversized string chunk
        createPolygonRpcAdapter({
          allowlistedUrls: [MOCK_RPC_URL],
          fetchImpl: async () =>
            makePoisonedResponse({
              status: 200,
              body: {
                [Symbol.asyncIterator]() {
                  return {
                    async next() {
                      return { done: false, value: 'a'.repeat(DEFAULT_MAX_RESPONSE_BYTES + 10) };
                    },
                    return() {
                      throw new Error('RETURN_FAIL');
                    },
                  };
                },
              },
            }),
        }),
        // Throwing async iterator with throwing return()
        createPolygonRpcAdapter({
          allowlistedUrls: [MOCK_RPC_URL],
          fetchImpl: async () =>
            makePoisonedResponse({
              status: 200,
              body: {
                [Symbol.asyncIterator]() {
                  return {
                    async next() {
                      throw new Error('READ_FAIL');
                    },
                    return() {
                      throw new Error('RETURN_FAIL');
                    },
                  };
                },
              },
            }),
        }),
      ];

      for (const adapter of adapters) {
        const res = await verifyPolygonPaymentWithRpc(
          { orderCode: order.orderCode, txHash: TX_HASH, userId: alice.id, telegramId: alice.telegramId },
          { ...env.deps, rpcProvider: adapter }
        );
        expect(res.ok).toBe(false);
        expect(res.paymentMode).toBe('DRY_RUN');
        expect(res.subscriptionUpdated).toBe(false);
        expect(res.licenseIssued).toBe(false);
      }

      await assertZeroCommercialSideEffects(env.dbClient);
      const storedOrder = await env.dbClient.select().from(orders).all();
      expect(storedOrder[0]!.status).toBe('draft_phase0');
    });
  });
});
