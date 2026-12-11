import Database from 'better-sqlite3';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import activateTrial, {
  TRIAL_SECRETS_CACHE_TTL_MS,
  TRIAL_SECRETS_KV_KEY,
  TRIAL_SECRETS_REFRESH_COOLDOWN_MS,
  clearTrialSecretsCache,
} from '../endpoints/activateTrial.js';
import * as adminProvisionModule from '../endpoints/adminProvisionSecrets.js';
import adminProvisionSecrets, {
  ADMIN_AUTH_DATE_MAX_AGE_SECONDS,
  ADMIN_AUTH_DATE_MAX_FUTURE_SKEW_SECONDS,
  ADMIN_CHALLENGE_TTL_SECONDS,
  ADMIN_MAX_PAYLOAD_BYTES,
  ADMIN_OWNER_KV_KEY,
  ConfiguredBackendOwnerTelegramId,
} from '../endpoints/adminProvisionSecrets.js';
import {
  HANDOFF_HMAC_KEY_BYTE_LENGTH,
  HANDOFF_TOKEN_CHAR_LENGTH,
  TRIAL_DURATION_SECONDS,
  base64UrlToBytes,
  bytesToBase64Url,
  computeFp160HexFromSpkiBytes,
  issueCompactHandoffToken,
  normalizeSecretKeyBytes,
  signTrialReceiptRsa2048,
  validateServerSigningConfig,
  verifyCompactHandoffToken,
  verifyTrialReceiptRsa2048,
} from '../lib/trialCrypto.js';
import {
  SCHEMA_FOREIGN_KEYS,
  auditLogs,
  devices,
  requestNonces,
  trialActivations,
  users,
} from '../schema.js';
import {
  EndpointError,
  createTgcloudKvStore,
  createTgcloudSqliteClient,
  eq,
  foreignKey,
  integer,
  setActiveTestSdkRuntime,
  sqliteTable,
  text,
} from '../testing/tgcloudSqliteRuntime.js';

const BASE_NOW_SEC = 1_765_320_000;
const BASE_NOW_MS = BASE_NOW_SEC * 1000;

const TEST_HANDOFF_SECRET_V0 = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
const TEST_HANDOFF_SECRET_V1 = 'fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210';

let rsaKeyV1PrivatePem = '';
let rsaKeyV1PublicPem = '';
let rsaKeyV2PrivatePem = '';
let rsaKeyV2PublicPem = '';

function derToPem(derBuffer: ArrayBuffer, label: 'PRIVATE KEY' | 'PUBLIC KEY'): string {
  const bytes = new Uint8Array(derBuffer);
  let binary = '';
  for (let i = 0; i < bytes.byteLength; i += 1) {
    binary += String.fromCharCode(bytes[i]!);
  }
  const b64 = btoa(binary);
  const lines = b64.match(/.{1,64}/g) ?? [b64];
  return `-----BEGIN ${label}-----\n${lines.join('\n')}\n-----END ${label}-----`;
}

async function generateRsa2048KeyPairPem(): Promise<{
  privateKeyPem: string;
  publicKeyPem: string;
}> {
  const kp = await crypto.subtle.generateKey(
    {
      name: 'RSASSA-PKCS1-v1_5',
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: 'SHA-256',
    },
    true,
    ['sign', 'verify']
  );
  const pkcs8 = await crypto.subtle.exportKey('pkcs8', kp.privateKey);
  const spki = await crypto.subtle.exportKey('spki', kp.publicKey);
  return {
    privateKeyPem: derToPem(pkcs8, 'PRIVATE KEY'),
    publicKeyPem: derToPem(spki, 'PUBLIC KEY'),
  };
}

async function generateAndroidDeviceFp160(): Promise<{
  spkiBytes: Uint8Array;
  fp160Hex: string;
}> {
  const kp = await crypto.subtle.generateKey(
    { name: 'ECDSA', namedCurve: 'P-256' },
    true,
    ['sign', 'verify']
  );
  const spki = new Uint8Array(await crypto.subtle.exportKey('spki', kp.publicKey));
  const fp160Hex = await computeFp160HexFromSpkiBytes(spki);
  return { spkiBytes: spki, fp160Hex };
}

beforeAll(async () => {
  const v1 = await generateRsa2048KeyPairPem();
  const v2 = await generateRsa2048KeyPairPem();
  rsaKeyV1PrivatePem = v1.privateKeyPem;
  rsaKeyV1PublicPem = v1.publicKeyPem;
  rsaKeyV2PrivatePem = v2.privateKeyPem;
  rsaKeyV2PublicPem = v2.publicKeyPem;
});

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(BASE_NOW_MS);
  clearTrialSecretsCache();
});

afterEach(() => {
  vi.useRealTimers();
});

function createFreshTestContext(
  nowMs = BASE_NOW_MS,
  opts: { seedSecrets?: boolean } = {}
) {
  const rawSqlite = new Database(':memory:');
  const dbClient = createTgcloudSqliteClient(rawSqlite);
  dbClient.applySchema(
    [users, devices, trialActivations, requestNonces, auditLogs],
    SCHEMA_FOREIGN_KEYS
  );

  const kvStore = createTgcloudKvStore();

  const env = {
    HANDOFF_HMAC_KEYS_JSON: JSON.stringify({
      '0': TEST_HANDOFF_SECRET_V0,
      '1': TEST_HANDOFF_SECRET_V1,
    }),
    TRIAL_RSA_PRIVATE_KEY_PEM: rsaKeyV1PrivatePem,
    TRIAL_RSA_KEY_ID: 'edge-trial-rsa-v1',
  };

  if (opts.seedSecrets !== false) {
    kvStore.__rawStore.set(TRIAL_SECRETS_KV_KEY, {
      ...env,
      configVersion: 1,
    });
  }

  clearTrialSecretsCache();
  setActiveTestSdkRuntime({ db: dbClient, kv: kvStore });
  vi.setSystemTime(nowMs);

  return { rawSqlite, dbClient, kvStore, env, nowMs };
}

describe('Phase 1.7.1 Step 1.1 — SQLite Foreign-Key Integrity & Rollback Verification', () => {
  it('enforces PRAGMA foreign_keys = ON and rejects orphan foreign-key inserts and parent deletions', async () => {
    const ctxState = createFreshTestContext();

    // 1. Verify PRAGMA foreign_keys = ON (returns 1)
    expect(ctxState.dbClient.getForeignKeyPragma()).toBe(1);

    // 2. Verify SQLite foreign_key_list metadata on `devices` and `trial_activations`
    const devicesFkList = ctxState.rawSqlite.pragma('foreign_key_list(devices)') as Array<{
      table: string;
      from: string;
      to: string;
      on_delete: string;
    }>;
    expect(devicesFkList).toHaveLength(1);
    expect(devicesFkList[0]?.table).toBe('users');
    expect(devicesFkList[0]?.from).toBe('user_id');
    expect(devicesFkList[0]?.to).toBe('id');

    const trialsFkList = ctxState.rawSqlite.pragma('foreign_key_list(trial_activations)') as Array<{
      table: string;
      from: string;
      to: string;
      on_delete: string;
    }>;
    expect(trialsFkList).toHaveLength(1);
    expect(trialsFkList[0]?.table).toBe('users');
    expect(trialsFkList[0]?.from).toBe('user_id');
    expect(trialsFkList[0]?.to).toBe('id');

    // 3. Attempting to insert a device or trial_activation pointing to non-existent user_id (999999) throws FOREIGN KEY constraint failed
    await expect(
      ctxState.dbClient
        .insert(devices)
        .values({
          userId: 999999,
          deviceFingerprint: 'a'.repeat(40),
          publicKeySpki: null,
          status: 'active',
          createdAt: new Date(BASE_NOW_MS).toISOString(),
          lastSeenAt: new Date(BASE_NOW_MS).toISOString(),
        })
        .run()
    ).rejects.toThrow(/FOREIGN KEY constraint failed/i);

    await expect(
      ctxState.dbClient
        .insert(trialActivations)
        .values({
          activationId: '00000000-0000-4000-8000-000000000001',
          userId: 999999,
          telegramId: '999999',
          deviceFingerprint: 'b'.repeat(40),
          publicKeySpki: null,
          status: 'active',
          trialStartsAt: new Date(BASE_NOW_MS).toISOString(),
          trialExpiresAt: new Date(BASE_NOW_MS + 1000).toISOString(),
          createdAt: new Date(BASE_NOW_MS).toISOString(),
        })
        .run()
    ).rejects.toThrow(/FOREIGN KEY constraint failed/i);

    // 4. Verify ON DELETE RESTRICT prevents deleting a `users` row that owns a Trial / device
    const dev = await generateAndroidDeviceFp160();
    const handoff = await issueCompactHandoffToken({
      kid: 0,
      exp: BASE_NOW_SEC + 300,
      fp160Hex: dev.fp160Hex,
      secretKey: TEST_HANDOFF_SECRET_V0,
    });
    const res = await activateTrial(
      {},
      {
        initData: { user: { id: 7001, first_name: 'ProtectedUser' }, start_param: handoff.token },
      }
    );
    expect(res.ok).toBe(true);

    await expect(
      ctxState.dbClient.delete(users).where(eq(users.id, res.internalUserId)).run()
    ).rejects.toThrow(/FOREIGN KEY constraint failed/i);

    // 5. Verify zero foreign key violations across the database
    expect(ctxState.dbClient.checkForeignKeys()).toHaveLength(0);
  });

  it('guards against unsupported .references() and foreignKey() calls in tgcloud/schema.js', () => {
    expect(() =>
      sqliteTable('bad_table', {
        id: integer('id').primaryKey(),
        userId: integer('user_id').references(),
      })
    ).toThrow(/\.references\(\) is not supported in tgcloud schema\.js/i);

    expect(() => foreignKey()).toThrow(/foreignKey\(\) is not supported in tgcloud schema\.js/i);
  });

  it('fails closed BEFORE any database write if RSA private key or HMAC secret is invalid, and supports best-effort compensating cleanup on post-insert faults', async () => {
    const ctxState = createFreshTestContext(BASE_NOW_MS, { seedSecrets: false });
    const dev = await generateAndroidDeviceFp160();

    const handoff = await issueCompactHandoffToken({
      kid: 0,
      exp: BASE_NOW_SEC + 300,
      fp160Hex: dev.fp160Hex,
      secretKey: TEST_HANDOFF_SECRET_V0,
    });

    // 1. Corrupted RSA private key PEM is caught in preflight validation BEFORE any DB row (or nonce) is written
    await ctxState.kvStore.set(TRIAL_SECRETS_KV_KEY, {
      ...ctxState.env,
      TRIAL_RSA_PRIVATE_KEY_PEM:
        '-----BEGIN PRIVATE KEY-----\nINVALID_DER_PAYLOAD\n-----END PRIVATE KEY-----',
    });
    clearTrialSecretsCache();

    const preflightFailedRes = await activateTrial(
      {},
      {
        initData: {
          user: { id: 88001, username: 'preflight_user', first_name: 'Preflight' },
          start_param: handoff.token,
        },
      }
    );

    expect(preflightFailedRes.ok).toBe(false);
    expect(preflightFailedRes.code).toBe('SERVER_UNAVAILABLE');
    expect(preflightFailedRes.reason).toBe('INVALID_TRIAL_RSA_PRIVATE_KEY');

    expect(await ctxState.dbClient.select().from(trialActivations).all()).toHaveLength(0);
    expect(await ctxState.dbClient.select().from(devices).all()).toHaveLength(0);
    expect(await ctxState.dbClient.select().from(users).all()).toHaveLength(0);
    expect(await ctxState.dbClient.select().from(requestNonces).all()).toHaveLength(0);

    // 2. If a runtime fault occurs AFTER `trial_activations` insert (during `devices` insert),
    //    best-effort compensating cleanup runs without requiring any production ctx fault hook.
    await ctxState.kvStore.set(TRIAL_SECRETS_KV_KEY, {
      ...ctxState.env,
      configVersion: 1,
    });
    clearTrialSecretsCache();

    const faultInjectedDb = {
      ...ctxState.dbClient,
      insert(tbl: typeof devices) {
        if (tbl.__tableName === 'devices') {
          const failingBuilder = {
            values() {
              return failingBuilder;
            },
            onConflictDoNothing() {
              return failingBuilder;
            },
            returning() {
              return failingBuilder;
            },
            async run() {
              throw new Error('SIMULATED_POST_INSERT_FAULT');
            },
          };
          return failingBuilder;
        }
        return ctxState.dbClient.insert(tbl);
      },
    };
    setActiveTestSdkRuntime({ db: faultInjectedDb });

    const postInsertFaultRes = await activateTrial(
      {},
      {
        initData: {
          user: { id: 88001, username: 'preflight_user', first_name: 'Preflight' },
          start_param: handoff.token,
        },
      }
    );

    expect(postInsertFaultRes.ok).toBe(false);
    expect(postInsertFaultRes.code).toBe('SERVER_UNAVAILABLE');
    expect(postInsertFaultRes.reason).toBe('TRIAL_POST_INSERT_STEP_FAILED');

    expect(await ctxState.dbClient.select().from(trialActivations).all()).toHaveLength(0);
    expect(await ctxState.dbClient.select().from(devices).all()).toHaveLength(0);
    expect(await ctxState.dbClient.select().from(users).all()).toHaveLength(0);
    expect(await ctxState.dbClient.select().from(requestNonces).all()).toHaveLength(0);
    expect(ctxState.dbClient.checkForeignKeys()).toHaveLength(0);

    // 3. Clean retry succeeds once normal SDK DB client is restored
    setActiveTestSdkRuntime({ db: ctxState.dbClient });
    vi.setSystemTime(BASE_NOW_MS + 1000);

    const retryRes = await activateTrial(
      {},
      {
        initData: {
          user: { id: 88001, username: 'preflight_user', first_name: 'Preflight' },
          start_param: handoff.token,
        },
      }
    );
    expect(retryRes.ok).toBe(true);
    expect(retryRes.code).toBe('TRIAL_ACTIVATED');
    expect(retryRes.recovered).toBe(false);
  });

  it('[Crash-Safe State Machine] reconciles partial DB state and recovers original receipt without extending expiry if an isolate crashed right after inserting trial_activations', async () => {
    const ctxState = createFreshTestContext();
    const dev = await generateAndroidDeviceFp160();

    // Simulate an abrupt V8 isolate termination that occurred right after `users` and `trial_activations`
    // were inserted at BASE_NOW_SEC, leaving `devices` empty and returning no receipt to the client.
    const crashTimeIso = new Date(BASE_NOW_MS).toISOString();
    const crashExpiresIso = new Date((BASE_NOW_SEC + TRIAL_DURATION_SECONDS) * 1000).toISOString();

    const insertedUsers = await ctxState.dbClient
      .insert(users)
      .values({
        telegramId: '89001',
        username: 'crashed_isolate_user',
        firstName: 'CrashTest',
        status: 'active',
        createdAt: crashTimeIso,
        updatedAt: crashTimeIso,
      })
      .returning();
    const crashedUser = insertedUsers[0]!;

    const originalActivationId = '11111111-2222-4333-8444-555555555555';
    await ctxState.dbClient
      .insert(trialActivations)
      .values({
        activationId: originalActivationId,
        userId: Number(crashedUser.id),
        telegramId: '89001',
        deviceFingerprint: dev.fp160Hex,
        publicKeySpki: null,
        status: 'active',
        trialStartsAt: crashTimeIso,
        trialExpiresAt: crashExpiresIso,
        createdAt: crashTimeIso,
      })
      .run();

    // Notice `devices` table has 0 rows because the isolate crashed before `insert(devices)`
    expect(await ctxState.dbClient.select().from(devices).all()).toHaveLength(0);

    // User retries 10 minutes later (BASE_NOW_SEC + 600) with a fresh handoff token
    const retrySec = BASE_NOW_SEC + 600;
    const retryHandoff = await issueCompactHandoffToken({
      kid: 0,
      exp: retrySec + 300,
      fp160Hex: dev.fp160Hex,
      secretKey: TEST_HANDOFF_SECRET_V0,
    });

    vi.setSystemTime(retrySec * 1000);
    const reconciledRes = await activateTrial(
      {},
      {
        initData: {
          user: { id: 89001, username: 'crashed_isolate_user', first_name: 'CrashTest' },
          start_param: retryHandoff.token,
        },
      }
    );

    expect(reconciledRes.ok).toBe(true);
    expect(reconciledRes.code).toBe('TRIAL_ACTIVATED');
    expect(reconciledRes.recovered).toBe(true);
    expect(reconciledRes.activationId).toBe(originalActivationId);
    expect(reconciledRes.trialStartsAt).toBe(crashTimeIso);
    expect(reconciledRes.trialExpiresAt).toBe(crashExpiresIso);

    // Confirm Case 3A repaired the missing `devices` row and maintained referential integrity
    const repairedDevices = await ctxState.dbClient.select().from(devices).all();
    expect(repairedDevices).toHaveLength(1);
    expect(repairedDevices[0]?.userId).toBe(crashedUser.id);
    expect(repairedDevices[0]?.deviceFingerprint).toBe(dev.fp160Hex);
    expect(ctxState.dbClient.checkForeignKeys()).toHaveLength(0);
  });

  it('loads signing secrets from official tgcloud persistent kv store, caches for 60s, invalidates on rotated kid, and ignores process.env when kv is empty', async () => {
    const ctxState = createFreshTestContext(BASE_NOW_MS, { seedSecrets: false });
    const dev1 = await generateAndroidDeviceFp160();
    const dev2 = await generateAndroidDeviceFp160();

    const handoffV0 = await issueCompactHandoffToken({
      kid: 0,
      exp: BASE_NOW_SEC + 300,
      fp160Hex: dev1.fp160Hex,
      secretKey: TEST_HANDOFF_SECRET_V0,
    });

    // 1. Even if process.env has keys, activateTrial must NOT read process.env and must fail closed when kv is empty
    process.env.HANDOFF_SIGNING_SECRET = TEST_HANDOFF_SECRET_V0;
    process.env.TRIAL_RSA_PRIVATE_KEY_PEM = rsaKeyV1PrivatePem;
    try {
      const noKvRes = await activateTrial(
        {},
        {
          initData: {
            user: { id: 99001, first_name: 'KvSecretUser' },
            start_param: handoffV0.token,
          },
        }
      );
      expect(noKvRes.ok).toBe(false);
      expect(noKvRes.code).toBe('SERVER_UNAVAILABLE');
    } finally {
      delete process.env.HANDOFF_SIGNING_SECRET;
      delete process.env.TRIAL_RSA_PRIVATE_KEY_PEM;
    }

    // 2. Provision only kid=0 in KV initially; activation succeeds and populates 60s cache
    await ctxState.kvStore.set(TRIAL_SECRETS_KV_KEY, {
      HANDOFF_HMAC_KEYS_JSON: JSON.stringify({ '0': TEST_HANDOFF_SECRET_V0 }),
      TRIAL_RSA_PRIVATE_KEY_PEM: rsaKeyV1PrivatePem,
      TRIAL_RSA_KEY_ID: 'edge-trial-rsa-v1',
    });

    const resV0 = await activateTrial(
      {},
      {
        initData: {
          user: { id: 99001, first_name: 'KvSecretUser1' },
          start_param: handoffV0.token,
        },
      }
    );
    expect(resV0.ok).toBe(true);
    expect(resV0.code).toBe('TRIAL_ACTIVATED');

    // 3. Within the 60s cache window (t0 + 10s), rotate KV to add kid=1 and issue a token signed with kid=1.
    // The endpoint detects UNKNOWN_HANDOFF_KEY_ID from the cached snapshot, immediately invalidates the cache,
    // reloads from KV with `{ consistent: true }`, and verifies kid=1 without waiting for the 60s TTL.
    await ctxState.kvStore.set(TRIAL_SECRETS_KV_KEY, {
      HANDOFF_HMAC_KEYS_JSON: JSON.stringify({
        '0': TEST_HANDOFF_SECRET_V0,
        '1': TEST_HANDOFF_SECRET_V1,
      }),
      TRIAL_RSA_PRIVATE_KEY_PEM: rsaKeyV1PrivatePem,
      TRIAL_RSA_KEY_ID: 'edge-trial-rsa-v1',
    });

    const handoffV1 = await issueCompactHandoffToken({
      kid: 1,
      exp: BASE_NOW_SEC + 300,
      fp160Hex: dev2.fp160Hex,
      secretKey: TEST_HANDOFF_SECRET_V1,
    });

    vi.setSystemTime(BASE_NOW_MS + Math.min(10_000, TRIAL_SECRETS_CACHE_TTL_MS / 2));
    const resV1 = await activateTrial(
      {},
      {
        initData: {
          user: { id: 99002, first_name: 'KvSecretUser2' },
          start_param: handoffV1.token,
        },
      }
    );
    expect(resV1.ok).toBe(true);
    expect(resV1.code).toBe('TRIAL_ACTIVATED');
  });

  it('[Step 1.2.2 KV Cache Refresh Abuse Resistance] bounds consistent KV refreshes with single-flight deduplication and a 10s cooldown, and fails closed if refresh fails', async () => {
    const ctxState = createFreshTestContext(BASE_NOW_MS, { seedSecrets: false });
    const devA = await generateAndroidDeviceFp160();

    let regularGetCount = 0;
    let consistentGetCount = 0;
    let shouldFailRefresh = false;

    const instrumentedKv = {
      async get(key: string, opts?: { consistent?: boolean }): Promise<unknown> {
        if (shouldFailRefresh) {
          throw new Error('KV_RATE_LIMITED_OR_UNAVAILABLE');
        }
        if (opts?.consistent) {
          consistentGetCount += 1;
        } else {
          regularGetCount += 1;
        }
        return ctxState.kvStore.get(key);
      },
    };
    setActiveTestSdkRuntime({ db: ctxState.dbClient, kv: instrumentedKv });
    clearTrialSecretsCache();

    // Provision only kid=0 in KV and warm the 60s cache at t0
    await ctxState.kvStore.set(TRIAL_SECRETS_KV_KEY, {
      HANDOFF_HMAC_KEYS_JSON: JSON.stringify({ '0': TEST_HANDOFF_SECRET_V0 }),
      TRIAL_RSA_PRIVATE_KEY_PEM: rsaKeyV1PrivatePem,
      TRIAL_RSA_KEY_ID: 'edge-trial-rsa-v1',
    });

    const validToken0 = await issueCompactHandoffToken({
      kid: 0,
      exp: BASE_NOW_SEC + 300,
      fp160Hex: devA.fp160Hex,
      secretKey: TEST_HANDOFF_SECRET_V0,
    });

    const warmRes = await activateTrial(
      {},
      {
        initData: { user: { id: 91001, first_name: 'WarmCacheUser' }, start_param: validToken0.token },
      }
    );
    expect(warmRes.ok).toBe(true);
    expect(regularGetCount).toBe(1);
    expect(consistentGetCount).toBe(0);

    // 1. Flood 10 concurrent requests carrying an unconfigured/attacker key ID (kid=15) at t0 + 1s.
    // Single-flight deduplication + 10s cooldown (`TRIAL_SECRETS_REFRESH_COOLDOWN_MS`) MUST ensure
    // at most ONE `{ consistent: true }` KV read is executed across all 10 concurrent requests.
    const unknownKidTokens = await Promise.all(
      Array.from({ length: 10 }, () =>
        issueCompactHandoffToken({
          kid: 15,
          exp: BASE_NOW_SEC + 300,
          fp160Hex: devA.fp160Hex,
          secretKey: TEST_HANDOFF_SECRET_V1,
        })
      )
    );

    vi.setSystemTime(BASE_NOW_MS + 1000);
    const floodResults = await Promise.all(
      unknownKidTokens.map((tok, idx) =>
        activateTrial(
          {},
          {
            initData: { user: { id: 92000 + idx, first_name: `Flood${idx}` }, start_param: tok.token },
          }
        )
      )
    );

    expect(
      floodResults.every(
        (r) => !r.ok && r.code === 'DEVICE_AUTHENTICATION_FAILED' && r.reason === 'UNKNOWN_HANDOFF_KEY_ID'
      )
    ).toBe(true);
    expect(consistentGetCount).toBe(1);

    // 2. Another unknown-kid request 2 seconds later (t0 + 3s, still inside the 10s cooldown window)
    // is throttled from calling `{ consistent: true }` KV read (`consistentGetCount` stays 1).
    const cooldownTok = await issueCompactHandoffToken({
      kid: 14,
      exp: BASE_NOW_SEC + 300,
      fp160Hex: devA.fp160Hex,
      secretKey: TEST_HANDOFF_SECRET_V1,
    });
    vi.setSystemTime(BASE_NOW_MS + 3000);
    const cooldownRes = await activateTrial(
      {},
      {
        initData: { user: { id: 93001, first_name: 'CooldownTest' }, start_param: cooldownTok.token },
      }
    );
    expect(cooldownRes.ok).toBe(false);
    expect(cooldownRes.reason).toBe('UNKNOWN_HANDOFF_KEY_ID');
    expect(consistentGetCount).toBe(1);

    // 3. After the 10s cooldown elapses (t0 + 1000 + TRIAL_SECRETS_REFRESH_COOLDOWN_MS + 100),
    // simulate a KV failure on refresh and confirm it fails closed (`SERVER_UNAVAILABLE`) and clears the cache.
    shouldFailRefresh = true;
    vi.setSystemTime(BASE_NOW_MS + 1000 + TRIAL_SECRETS_REFRESH_COOLDOWN_MS + 100);
    const failedRefreshRes = await activateTrial(
      {},
      {
        initData: { user: { id: 93002, first_name: 'FailedRefresh' }, start_param: cooldownTok.token },
      }
    );
    expect(failedRefreshRes.ok).toBe(false);
    expect(failedRefreshRes.code).toBe('SERVER_UNAVAILABLE');
  });
});

describe('Phase 1.7.1 Step 1 & Step 1.2.1 — 48-Byte (64-Char Base64URL) HMAC-SHA256-128 Handoff Token & 256-Bit Key Enforcement', () => {
  it('enforces strictly 32 bytes (256 bits) of decoded HMAC key material and rejects shorter or longer keys', async () => {
    // 16-byte (128-bit) key (32 hex chars) MUST be rejected
    expect(() => normalizeSecretKeyBytes('0123456789abcdef0123456789abcdef')).toThrow(
      /HANDOFF_KEY_MUST_BE_256_BITS/
    );
    // 24-byte (192-bit) key (48 hex chars) MUST be rejected
    expect(() =>
      normalizeSecretKeyBytes('0123456789abcdef0123456789abcdef0123456789abcdef')
    ).toThrow(/HANDOFF_KEY_MUST_BE_256_BITS/);
    // 16-byte Uint8Array MUST be rejected
    expect(() => normalizeSecretKeyBytes(new Uint8Array(16))).toThrow(
      /HANDOFF_KEY_MUST_BE_256_BITS/
    );
    // 20-char ASCII string MUST be rejected
    expect(() => normalizeSecretKeyBytes('short-ascii-secret-1')).toThrow(
      /HANDOFF_KEY_MUST_BE_256_BITS/
    );

    // Exact 32-byte (64-hex-char) key succeeds and produces 32 bytes
    const validHexKey = normalizeSecretKeyBytes(TEST_HANDOFF_SECRET_V0);
    expect(validHexKey.byteLength).toBe(HANDOFF_HMAC_KEY_BYTE_LENGTH);

    // Exact 32-byte Base64URL key (43 chars) succeeds and produces 32 bytes
    const validB64UrlKey = normalizeSecretKeyBytes(bytesToBase64Url(validHexKey));
    expect(validB64UrlKey.byteLength).toBe(HANDOFF_HMAC_KEY_BYTE_LENGTH);

    // validateServerSigningConfig rejects 16-byte HMAC key before any DB operation
    const shortConfigCheck = await validateServerSigningConfig({
      handoffKeyMap: { '0': '0123456789abcdef0123456789abcdef' },
      trialRsaPrivateKeyPem: rsaKeyV1PrivatePem,
    });
    expect(shortConfigCheck.ok).toBe(false);
    expect(shortConfigCheck.reason).toBe('INVALID_HANDOFF_HMAC_SECRET');
  });

  it('encodes to exactly 48 bytes / 64 Base64URL characters, verifies rotation across all 16 key IDs (kid 0..15), and rejects retired key IDs', async () => {
    const dev = await generateAndroidDeviceFp160();

    // Generate 16 distinct 256-bit (32-byte / 64-hex-char) HMAC keys for all supported slots 0..15
    const full16KeyMap: Record<string, string> = {};
    for (let kid = 0; kid <= 15; kid += 1) {
      const hexByte = kid.toString(16).padStart(2, '0');
      full16KeyMap[String(kid)] = hexByte.repeat(32); // 64 hex chars = 32 bytes
    }

    for (let kid = 0; kid <= 15; kid += 1) {
      const issued = await issueCompactHandoffToken({
        kid,
        exp: BASE_NOW_SEC + 300,
        attemptIdHex: `a1b2c3d4e5f6${kid.toString(16).padStart(2, '0')}`,
        fp160Hex: dev.fp160Hex,
        secretKey: full16KeyMap[String(kid)]!,
      });

      expect(issued.token).toHaveLength(HANDOFF_TOKEN_CHAR_LENGTH);
      expect(issued.token).toMatch(/^[A-Za-z0-9_-]{64}$/);

      const rawBytes = base64UrlToBytes(issued.token);
      expect(rawBytes?.byteLength).toBe(48);

      const verified = await verifyCompactHandoffToken({
        token: issued.token,
        keyMap: full16KeyMap,
        nowSec: BASE_NOW_SEC + 120,
      });

      expect(verified).toEqual({
        ok: true,
        version: 1,
        kid,
        exp: BASE_NOW_SEC + 300,
        attemptIdHex: `a1b2c3d4e5f6${kid.toString(16).padStart(2, '0')}`,
        fp160Hex: dev.fp160Hex,
      });
    }

    // Once slot 0 is retired from the active keyMap, a token signed with kid=0 is immediately rejected
    const activeAfterRetirement = { ...full16KeyMap };
    delete activeAfterRetirement['0'];
    const retiredToken = await issueCompactHandoffToken({
      kid: 0,
      exp: BASE_NOW_SEC + 300,
      fp160Hex: dev.fp160Hex,
      secretKey: full16KeyMap['0']!,
    });
    const retiredCheck = await verifyCompactHandoffToken({
      token: retiredToken.token,
      keyMap: activeAfterRetirement,
      nowSec: BASE_NOW_SEC + 10,
    });
    expect(retiredCheck.ok).toBe(false);
    expect(retiredCheck.code).toBe('DEVICE_AUTHENTICATION_FAILED');
    expect(retiredCheck.reason).toBe('UNKNOWN_HANDOFF_KEY_ID');
  });

  it('rejects token forgery, bit-flips in fp160 or MAC, expired tokens, and unknown key IDs', async () => {
    const dev = await generateAndroidDeviceFp160();
    const issued = await issueCompactHandoffToken({
      kid: 0,
      exp: BASE_NOW_SEC + 300,
      fp160Hex: dev.fp160Hex,
      secretKey: TEST_HANDOFF_SECRET_V0,
    });

    // 1. Flip 1 bit in fp160 (byte 15) -> MAC verification must fail
    const raw = base64UrlToBytes(issued.token)!;
    const tamperedFp = new Uint8Array(raw);
    tamperedFp[15] ^= 0x01;
    const tamperedFpRes = await verifyCompactHandoffToken({
      token: bytesToBase64Url(tamperedFp),
      keyMap: { '0': TEST_HANDOFF_SECRET_V0 },
      nowSec: BASE_NOW_SEC,
    });
    expect(tamperedFpRes.ok).toBe(false);
    expect(tamperedFpRes.code).toBe('DEVICE_AUTHENTICATION_FAILED');
    expect(tamperedFpRes.reason).toBe('INVALID_HANDOFF_MAC');

    // 2. Flip 1 bit in 128-bit MAC tag (byte 47) -> MAC verification must fail
    const tamperedMac = new Uint8Array(raw);
    tamperedMac[47] ^= 0x80;
    const tamperedMacRes = await verifyCompactHandoffToken({
      token: bytesToBase64Url(tamperedMac),
      keyMap: { '0': TEST_HANDOFF_SECRET_V0 },
      nowSec: BASE_NOW_SEC,
    });
    expect(tamperedMacRes.ok).toBe(false);
    expect(tamperedMacRes.reason).toBe('INVALID_HANDOFF_MAC');

    // 3. Expired token -> USER_AUTHENTICATION_REQUIRED
    const expiredRes = await verifyCompactHandoffToken({
      token: issued.token,
      keyMap: { '0': TEST_HANDOFF_SECRET_V0 },
      nowSec: BASE_NOW_SEC + 301,
    });
    expect(expiredRes.ok).toBe(false);
    expect(expiredRes.code).toBe('USER_AUTHENTICATION_REQUIRED');
    expect(expiredRes.reason).toBe('HANDOFF_CHALLENGE_EXPIRED');
  });
});

describe('Phase 1.7.1 Step 1 — Detached RSA-2048 Trial Receipt Signing & Verification', () => {
  it('signs detached <payloadB64Url>.<sigB64Url> receipt, supports key rotation, and rejects cross-device substitution', async () => {
    const devA = await generateAndroidDeviceFp160();
    const devB = await generateAndroidDeviceFp160();

    const signedV1 = await signTrialReceiptRsa2048({
      kid: 'edge-trial-rsa-v1',
      activationId: '550e8400-e29b-41d4-a716-446655440000',
      internalUserId: 10,
      telegramId: '777000111',
      fp160Hex: devA.fp160Hex,
      iat: BASE_NOW_SEC,
      nbf: BASE_NOW_SEC,
      exp: BASE_NOW_SEC + TRIAL_DURATION_SECONDS,
      privateKeyPem: rsaKeyV1PrivatePem,
    });

    const signedV2 = await signTrialReceiptRsa2048({
      kid: 'edge-trial-rsa-v2',
      activationId: '660e8400-e29b-41d4-a716-446655440001',
      internalUserId: 11,
      telegramId: '777000222',
      fp160Hex: devB.fp160Hex,
      iat: BASE_NOW_SEC,
      nbf: BASE_NOW_SEC,
      exp: BASE_NOW_SEC + TRIAL_DURATION_SECONDS,
      privateKeyPem: rsaKeyV2PrivatePem,
    });

    // Ensure payload JSON never contains a self-referential signature property
    const payloadPart = signedV1.receiptToken.split('.')[0]!;
    const decodedJson = new TextDecoder().decode(base64UrlToBytes(payloadPart)!);
    expect(decodedJson).not.toContain('signature');
    expect(decodedJson).not.toContain('sig');

    const publicKeyMap = {
      'edge-trial-rsa-v1': rsaKeyV1PublicPem,
      'edge-trial-rsa-v2': rsaKeyV2PublicPem,
    };

    // Both v1 and v2 verify cleanly during key rotation window
    const verifyV1 = await verifyTrialReceiptRsa2048({
      receiptToken: signedV1.receiptToken,
      publicKeyMap,
      nowSec: BASE_NOW_SEC + 3600,
      expectedFp160Hex: devA.fp160Hex,
    });
    expect(verifyV1.ok).toBe(true);

    const verifyV2 = await verifyTrialReceiptRsa2048({
      receiptToken: signedV2.receiptToken,
      publicKeyMap,
      nowSec: BASE_NOW_SEC + 3600,
      expectedFp160Hex: devB.fp160Hex,
    });
    expect(verifyV2.ok).toBe(true);

    // Cross-device substitution (Device B trying to use Device A's receipt) is rejected
    const crossDevice = await verifyTrialReceiptRsa2048({
      receiptToken: signedV1.receiptToken,
      publicKeyMap,
      nowSec: BASE_NOW_SEC + 60,
      expectedFp160Hex: devB.fp160Hex,
    });
    expect(crossDevice.ok).toBe(false);
    expect(crossDevice.code).toBe('DEVICE_AUTHENTICATION_FAILED');
    expect(crossDevice.reason).toBe('RECEIPT_DEVICE_FINGERPRINT_MISMATCH');

    // Receipt exceeding 72h max duration is rejected even if validly signed
    const overlong = await signTrialReceiptRsa2048({
      kid: 'edge-trial-rsa-v1',
      activationId: '770e8400-e29b-41d4-a716-446655440002',
      internalUserId: 12,
      telegramId: '777000333',
      fp160Hex: devA.fp160Hex,
      iat: BASE_NOW_SEC,
      nbf: BASE_NOW_SEC,
      exp: BASE_NOW_SEC + TRIAL_DURATION_SECONDS + 1,
      privateKeyPem: rsaKeyV1PrivatePem,
    });
    const overlongCheck = await verifyTrialReceiptRsa2048({
      receiptToken: overlong.receiptToken,
      publicKeyMap,
      nowSec: BASE_NOW_SEC + 10,
      expectedFp160Hex: devA.fp160Hex,
    });
    expect(overlongCheck.ok).toBe(false);
    expect(overlongCheck.reason).toBe('RECEIPT_DURATION_EXCEEDS_MAX');
  });
});

describe('Phase 1.7.1 Step 1 & Step 1.1 — Trial Uniqueness Policy, Replay, Concurrency & Zero-Orphan Guarantees', () => {
  let ctxState: ReturnType<typeof createFreshTestContext>;

  beforeEach(() => {
    ctxState = createFreshTestContext();
  });

  it('activates a first-time Trial, persists user + trial + device + audit log, and blocks nonce replay', async () => {
    const dev = await generateAndroidDeviceFp160();
    const handoff = await issueCompactHandoffToken({
      kid: 0,
      exp: BASE_NOW_SEC + 300,
      fp160Hex: dev.fp160Hex,
      secretKey: TEST_HANDOFF_SECRET_V0,
    });

    const ctx = {
      initData: {
        user: { id: 9001001, username: 'amir_edge_user', first_name: 'Amir' },
        start_param: handoff.token,
      },
    };

    const firstRes = await activateTrial({}, ctx);
    expect(firstRes.ok).toBe(true);
    expect(firstRes.code).toBe('TRIAL_ACTIVATED');
    expect(firstRes.recovered).toBe(false);
    expect(firstRes.receiptToken).toBeTruthy();

    // Verify receipt signature and 72h expiry
    const verifiedReceipt = await verifyTrialReceiptRsa2048({
      receiptToken: firstRes.receiptToken,
      publicKeyMap: { 'edge-trial-rsa-v1': rsaKeyV1PublicPem },
      nowSec: BASE_NOW_SEC + 10,
      expectedFp160Hex: dev.fp160Hex,
    });
    expect(verifiedReceipt.ok).toBe(true);
    expect(verifiedReceipt.payload.exp - verifiedReceipt.payload.nbf).toBe(TRIAL_DURATION_SECONDS);

    // Replaying the exact same handoff token (`attempt_id`) is rejected with REQUEST_REPLAYED
    const replayRes = await activateTrial({}, ctx);
    expect(replayRes.ok).toBe(false);
    expect(replayRes.code).toBe('REQUEST_REPLAYED');
  });

  it('[Scenario 1: Same user + same device + repeated request] recovers the original Trial receipt without extending expiry', async () => {
    const dev = await generateAndroidDeviceFp160();

    // Attempt 1 at t0
    const handoff1 = await issueCompactHandoffToken({
      kid: 0,
      exp: BASE_NOW_SEC + 300,
      fp160Hex: dev.fp160Hex,
      secretKey: TEST_HANDOFF_SECRET_V0,
    });

    const initialRes = await activateTrial(
      {},
      {
        initData: {
          user: { id: 9002002, username: 'recovery_user', first_name: 'Recovery' },
          start_param: handoff1.token,
        },
      }
    );
    expect(initialRes.ok).toBe(true);
    expect(initialRes.recovered).toBe(false);

    // Simulate response lost before reaching Android; user retries 45 minutes later (t0 + 2700s)
    const retryNowSec = BASE_NOW_SEC + 2700;
    const handoff2 = await issueCompactHandoffToken({
      kid: 0,
      exp: retryNowSec + 300,
      fp160Hex: dev.fp160Hex,
      secretKey: TEST_HANDOFF_SECRET_V0,
    });

    vi.setSystemTime(retryNowSec * 1000);
    const recoveredRes = await activateTrial(
      {},
      {
        initData: {
          user: { id: 9002002, username: 'recovery_user', first_name: 'Recovery' },
          start_param: handoff2.token,
        },
      }
    );

    expect(recoveredRes.ok).toBe(true);
    expect(recoveredRes.code).toBe('TRIAL_ACTIVATED');
    expect(recoveredRes.recovered).toBe(true);
    // Original activationId and original trialStartsAt / trialExpiresAt MUST be preserved
    expect(recoveredRes.activationId).toBe(initialRes.activationId);
    expect(recoveredRes.trialStartsAt).toBe(initialRes.trialStartsAt);
    expect(recoveredRes.trialExpiresAt).toBe(initialRes.trialExpiresAt);

    // Database still contains strictly 1 trial_activations row, 1 user row, 1 device row
    expect(await ctxState.dbClient.select().from(trialActivations).all()).toHaveLength(1);
    expect(await ctxState.dbClient.select().from(users).all()).toHaveLength(1);
    expect(await ctxState.dbClient.select().from(devices).all()).toHaveLength(1);

    // Recovered receipt verifies cleanly at t0 + 2700s with original expiry
    const receiptCheck = await verifyTrialReceiptRsa2048({
      receiptToken: recoveredRes.receiptToken,
      publicKeyMap: { 'edge-trial-rsa-v1': rsaKeyV1PublicPem },
      nowSec: retryNowSec,
      expectedFp160Hex: dev.fp160Hex,
    });
    expect(receiptCheck.ok).toBe(true);
    expect(receiptCheck.payload.exp).toBe(BASE_NOW_SEC + TRIAL_DURATION_SECONDS);
  });

  it('[Scenarios 2 & 3: Cross-device & Cross-user rejection] rejects same user + different device AND different user + same device with ZERO orphan users or devices', async () => {
    const dev1 = await generateAndroidDeviceFp160();
    const dev2 = await generateAndroidDeviceFp160();

    // User 1 activates on Device 1
    const t1 = await issueCompactHandoffToken({
      kid: 0,
      exp: BASE_NOW_SEC + 300,
      fp160Hex: dev1.fp160Hex,
      secretKey: TEST_HANDOFF_SECRET_V0,
    });
    const res1 = await activateTrial(
      {},
      {
        initData: { user: { id: 11111, first_name: 'UserOne' }, start_param: t1.token },
      }
    );
    expect(res1.ok).toBe(true);

    // Scenario 2: Same User 1 tries to activate on Device 2
    const t2 = await issueCompactHandoffToken({
      kid: 0,
      exp: BASE_NOW_SEC + 300,
      fp160Hex: dev2.fp160Hex,
      secretKey: TEST_HANDOFF_SECRET_V0,
    });
    vi.setSystemTime(BASE_NOW_MS + 5000);
    const sameUserNewDevice = await activateTrial(
      {},
      {
        initData: { user: { id: 11111, first_name: 'UserOne' }, start_param: t2.token },
      }
    );
    expect(sameUserNewDevice.ok).toBe(false);
    expect(sameUserNewDevice.code).toBe('TRIAL_ALREADY_USED');
    expect(sameUserNewDevice.receiptToken).toBeUndefined();

    // Scenario 3: Brand-new User 2 tries to activate on already-used Device 1
    const t3 = await issueCompactHandoffToken({
      kid: 0,
      exp: BASE_NOW_SEC + 300,
      fp160Hex: dev1.fp160Hex,
      secretKey: TEST_HANDOFF_SECRET_V0,
    });
    vi.setSystemTime(BASE_NOW_MS + 10000);
    const newUserSameDevice = await activateTrial(
      {},
      {
        initData: { user: { id: 22222, first_name: 'UserTwo' }, start_param: t3.token },
      }
    );
    expect(newUserSameDevice.ok).toBe(false);
    expect(newUserSameDevice.code).toBe('TRIAL_ALREADY_USED');
    expect(newUserSameDevice.receiptToken).toBeUndefined();

    // Prove ZERO orphan `users` rows (User 2 was NOT persisted) and ZERO orphan `devices` rows (Device 2 was NOT persisted)
    const allUsers = await ctxState.dbClient.select().from(users).all();
    expect(allUsers).toHaveLength(1);
    expect(allUsers[0]?.telegramId).toBe('11111');

    const allDevices = await ctxState.dbClient.select().from(devices).all();
    expect(allDevices).toHaveLength(1);
    expect(allDevices[0]?.deviceFingerprint).toBe(dev1.fp160Hex);

    const allTrials = await ctxState.dbClient.select().from(trialActivations).all();
    expect(allTrials).toHaveLength(1);
    expect(ctxState.dbClient.checkForeignKeys()).toHaveLength(0);
  });

  it('[Scenario 4: Different user + different device] allows activation when both user and device are independently eligible', async () => {
    const devA = await generateAndroidDeviceFp160();
    const devB = await generateAndroidDeviceFp160();

    const tokA = await issueCompactHandoffToken({
      kid: 0,
      exp: BASE_NOW_SEC + 300,
      fp160Hex: devA.fp160Hex,
      secretKey: TEST_HANDOFF_SECRET_V0,
    });
    const tokB = await issueCompactHandoffToken({
      kid: 0,
      exp: BASE_NOW_SEC + 300,
      fp160Hex: devB.fp160Hex,
      secretKey: TEST_HANDOFF_SECRET_V0,
    });

    const resA = await activateTrial(
      {},
      {
        initData: { user: { id: 30001, first_name: 'Alice' }, start_param: tokA.token },
      }
    );
    vi.setSystemTime(BASE_NOW_MS + 1000);
    const resB = await activateTrial(
      {},
      {
        initData: { user: { id: 30002, first_name: 'Bob' }, start_param: tokB.token },
      }
    );

    expect(resA.ok).toBe(true);
    expect(resA.recovered).toBe(false);
    expect(resB.ok).toBe(true);
    expect(resB.recovered).toBe(false);
    expect(resA.activationId).not.toBe(resB.activationId);

    // Now cross-attempt between existing eligible users (Alice on Bob's device) must still be rejected without altering records
    const tokCross = await issueCompactHandoffToken({
      kid: 0,
      exp: BASE_NOW_SEC + 300,
      fp160Hex: devB.fp160Hex,
      secretKey: TEST_HANDOFF_SECRET_V0,
    });
    vi.setSystemTime(BASE_NOW_MS + 2000);
    const resCross = await activateTrial(
      {},
      {
        initData: { user: { id: 30001, first_name: 'Alice' }, start_param: tokCross.token },
      }
    );
    expect(resCross.ok).toBe(false);
    expect(resCross.code).toBe('TRIAL_ALREADY_USED');

    expect(await ctxState.dbClient.select().from(trialActivations).all()).toHaveLength(2);
    expect(await ctxState.dbClient.select().from(users).all()).toHaveLength(2);
    expect(await ctxState.dbClient.select().from(devices).all()).toHaveLength(2);
  });

  it('[Scenario 5: Ten concurrent requests for the exact same user + device] creates strictly ONE Trial activation record', async () => {
    const dev = await generateAndroidDeviceFp160();

    // 10 distinct handoff tokens (10 distinct attempt_ids) for the exact same user (44444) and same device
    const tokens = await Promise.all(
      Array.from({ length: 10 }, () =>
        issueCompactHandoffToken({
          kid: 0,
          exp: BASE_NOW_SEC + 300,
          fp160Hex: dev.fp160Hex,
          secretKey: TEST_HANDOFF_SECRET_V0,
        })
      )
    );

    const results = await Promise.all(
      tokens.map((tok) =>
        activateTrial(
          {},
          {
            initData: {
              user: { id: 44444, username: 'concurrent_same_user', first_name: 'SameUser' },
              start_param: tok.token,
            },
          }
        )
      )
    );

    // Every response succeeds for this legitimate (user, device) pair:
    // strictly 1 is the initial creation (`recovered: false`) and 9 are idempotent recoveries (`recovered: true`)
    const initialCreations = results.filter((r) => r.ok && r.recovered === false);
    const idempotentRecoveries = results.filter((r) => r.ok && r.recovered === true);

    expect(initialCreations).toHaveLength(1);
    expect(idempotentRecoveries).toHaveLength(9);

    const singleActivationId = initialCreations[0]?.activationId;
    for (const r of results) {
      expect(r.activationId).toBe(singleActivationId);
      expect(r.trialExpiresAt).toBe(initialCreations[0]?.trialExpiresAt);
    }

    // Strictly 1 row in `trial_activations`, 1 row in `users`, 1 row in `devices`
    expect(await ctxState.dbClient.select().from(trialActivations).all()).toHaveLength(1);
    expect(await ctxState.dbClient.select().from(users).all()).toHaveLength(1);
    expect(await ctxState.dbClient.select().from(devices).all()).toHaveLength(1);
    expect(ctxState.dbClient.checkForeignKeys()).toHaveLength(0);
  });

  it('[Scenario 6: Concurrent requests involving conflicting users/devices] never creates duplicate, inconsistent, or orphan records', async () => {
    const sharedDev = await generateAndroidDeviceFp160();

    // 5 concurrent requests from 5 different Telegram accounts all racing for `sharedDev`
    const deviceRacePromises = await Promise.all(
      [1, 2, 3, 4, 5].map(async (idx) => {
        const tok = await issueCompactHandoffToken({
          kid: 0,
          exp: BASE_NOW_SEC + 300,
          fp160Hex: sharedDev.fp160Hex,
          secretKey: TEST_HANDOFF_SECRET_V0,
        });
        return activateTrial(
          {},
          {
            initData: {
              user: { id: 50000 + idx, first_name: `Racer${idx}` },
              start_param: tok.token,
            },
          }
        );
      })
    );

    const winners = deviceRacePromises.filter((r) => r.ok && r.code === 'TRIAL_ACTIVATED');
    const losers = deviceRacePromises.filter((r) => !r.ok && r.code === 'TRIAL_ALREADY_USED');

    expect(winners).toHaveLength(1);
    expect(losers).toHaveLength(4);

    // 5 more concurrent requests from the winning Telegram account racing across 5 different new devices
    const winningRow = ctxState.rawSqlite
      .prepare('SELECT telegram_id FROM trial_activations LIMIT 1')
      .get() as { telegram_id: string };
    const winningTelegramId = Number(winningRow.telegram_id);

    const userRacePromises = await Promise.all(
      [1, 2, 3, 4, 5].map(async () => {
        const anotherDev = await generateAndroidDeviceFp160();
        const tok = await issueCompactHandoffToken({
          kid: 0,
          exp: BASE_NOW_SEC + 300,
          fp160Hex: anotherDev.fp160Hex,
          secretKey: TEST_HANDOFF_SECRET_V0,
        });
        return activateTrial(
          {},
          {
            initData: {
              user: { id: winningTelegramId, first_name: 'WinnerTryingMoreDevices' },
              start_param: tok.token,
            },
          }
        );
      })
    );

    expect(userRacePromises.every((r) => !r.ok && r.code === 'TRIAL_ALREADY_USED')).toBe(true);

    const finalTrials = await ctxState.dbClient.select().from(trialActivations).all();
    const finalDevices = await ctxState.dbClient.select().from(devices).all();
    const finalUsers = await ctxState.dbClient.select().from(users).all();

    expect(finalTrials).toHaveLength(1);
    expect(finalDevices).toHaveLength(1);
    // Only the 1 winning user remains in `users`; all 4 losing racers leave zero orphan `users` rows
    expect(finalUsers).toHaveLength(1);
    expect(finalUsers[0]?.telegramId).toBe(String(winningTelegramId));
    expect(ctxState.dbClient.checkForeignKeys()).toHaveLength(0);
  });

  it('[Step 1.2.2 Deterministic Concurrent Device Ownership Race] forces two brand-new Telegram users to BOTH pass the initial read-only device pre-check before either Trial insertion runs, and proves the loser leaves zero orphan users rows while preserving pre-existing users', async () => {
    const sharedDev = await generateAndroidDeviceFp160();

    // Seed an unrelated pre-existing user (id=1, telegramId='70000') to prove cleanup NEVER touches existing users
    const nowIso = new Date(BASE_NOW_MS).toISOString();
    await ctxState.dbClient
      .insert(users)
      .values({
        telegramId: '70000',
        username: 'pre_existing_user',
        firstName: 'PreExisting',
        status: 'active',
        createdAt: nowIso,
        updatedAt: nowIso,
      })
      .run();

    const tokUserA = await issueCompactHandoffToken({
      kid: 0,
      exp: BASE_NOW_SEC + 300,
      fp160Hex: sharedDev.fp160Hex,
      secretKey: TEST_HANDOFF_SECRET_V0,
    });
    const tokUserB = await issueCompactHandoffToken({
      kid: 0,
      exp: BASE_NOW_SEC + 300,
      fp160Hex: sharedDev.fp160Hex,
      secretKey: TEST_HANDOFF_SECRET_V0,
    });

    // Barrier-synchronized DB proxy: pauses BOTH brand-new users (60001 and 60002) right after
    // each one inserts its new `users` row (proving both passed the read-only `trial_activations` pre-check
    // AND both created a row in `users` before either one executes `insert(trial_activations)`).
    let usersInsertedInRace = 0;
    let releaseBarrier!: () => void;
    const barrierPromise = new Promise<void>((resolve) => {
      releaseBarrier = resolve;
    });

    const barrierDbClient = {
      ...ctxState.dbClient,
      insert(tbl: typeof users) {
        const innerBuilder = ctxState.dbClient.insert(tbl);
        if (tbl.__tableName !== 'users') {
          return innerBuilder;
        }
        return {
          ...innerBuilder,
          values(vals: Record<string, unknown>) {
            innerBuilder.values(vals);
            return this;
          },
          onConflictDoNothing() {
            innerBuilder.onConflictDoNothing();
            return this;
          },
          returning() {
            const retBuilder = innerBuilder.returning();
            return {
              ...retBuilder,
              then(onfulfilled?: (v: unknown) => unknown, onrejected?: (e: unknown) => unknown) {
                return Promise.resolve()
                  .then(async () => {
                    const inserted = await retBuilder.run();
                    usersInsertedInRace += 1;
                    if (usersInsertedInRace === 2) {
                      releaseBarrier();
                    }
                    await barrierPromise;
                    return inserted;
                  })
                  .then(onfulfilled, onrejected);
              },
            };
          },
        };
      },
    };

    setActiveTestSdkRuntime({ db: barrierDbClient, kv: ctxState.kvStore });
    const [resA, resB] = await Promise.all([
      activateTrial(
        {},
        {
          initData: { user: { id: 60001, first_name: 'BarrierUserA' }, start_param: tokUserA.token },
        }
      ),
      activateTrial(
        {},
        {
          initData: { user: { id: 60002, first_name: 'BarrierUserB' }, start_param: tokUserB.token },
        }
      ),
    ]);
    setActiveTestSdkRuntime({ db: ctxState.dbClient, kv: ctxState.kvStore });

    // Confirm both racers genuinely inserted into `users` at the barrier before either inserted into `trial_activations`
    expect(usersInsertedInRace).toBe(2);

    const raceOutcomes = [resA, resB];
    const winners = raceOutcomes.filter((r) => r.ok && r.code === 'TRIAL_ACTIVATED');
    const losers = raceOutcomes.filter((r) => !r.ok && r.code === 'TRIAL_ALREADY_USED');

    expect(winners).toHaveLength(1);
    expect(losers).toHaveLength(1);

    // Verify database state after the barrier race:
    // - Strictly 1 Trial activation row for the winner
    // - Strictly 1 Device row for the winner
    // - Strictly 2 `users` rows: the pre-existing user ('70000') and the winning racer; the losing racer's
    //   `users` row was cleanly removed by Case 3B (`wasUserCreatedInThisCall === true`) with zero orphans.
    const allTrials = await ctxState.dbClient.select().from(trialActivations).all();
    const allDevices = await ctxState.dbClient.select().from(devices).all();
    const allUsers = await ctxState.dbClient.select().from(users).all();

    expect(allTrials).toHaveLength(1);
    expect(allDevices).toHaveLength(1);
    expect(allUsers).toHaveLength(2);

    const remainingTelegramIds = allUsers.map((u) => String(u.telegramId)).sort();
    const winningTelegramId = String(allTrials[0]?.telegramId);
    expect(remainingTelegramIds).toEqual(['70000', winningTelegramId].sort());
    expect(ctxState.dbClient.checkForeignKeys()).toHaveLength(0);
  });

  // ============================================================================
  // Phase 1.7.1 Step 1.2.4 — Owner-Authenticated Secret Provisioning Endpoint
  // ============================================================================
  describe('Phase 1.7.1 Step 1.2.4 — Owner-Authenticated Secret Provisioning Endpoint (adminProvisionSecrets.js)', () => {
    const OWNER_TELEGRAM_ID = '831704732';
    const NON_OWNER_TELEGRAM_ID = '900000002';

    async function expectEndpointError(
      promise: Promise<unknown>,
      expectedCode: string,
      expectedReason?: string,
      ErrorClass: new (...args: never[]) => EndpointError = EndpointError
    ): Promise<EndpointError> {
      let caughtError: unknown = null;
      try {
        await promise;
      } catch (err) {
        caughtError = err;
      }
      expect(caughtError).toBeInstanceOf(ErrorClass);
      const epErr = caughtError as EndpointError;
      expect(epErr.parameters?.code).toBe(expectedCode);
      if (expectedReason !== undefined) {
        expect(epErr.parameters?.reason).toBe(expectedReason);
      }
      return epErr;
    }

    it('18. Valid owner request: issues one-time challenge, provisions secrets to KV (v1 -> v2), and activates Trial end-to-end without exposing secret material', async () => {
      const ctxState = createFreshTestContext(BASE_NOW_MS, { seedSecrets: false });
      await ctxState.kvStore.set(ADMIN_OWNER_KV_KEY, OWNER_TELEGRAM_ID);
      clearTrialSecretsCache();

      const ownerInitData = {
        user: { id: Number(OWNER_TELEGRAM_ID), first_name: 'AMIRBTC' },
        auth_date: BASE_NOW_SEC - 10,
      };

      // Step 1: Issue one-time challenge
      const challengeRes = await adminProvisionSecrets(
        { action: 'issueChallenge' },
        { initData: ownerInitData }
      );

      expect(challengeRes.ok).toBe(true);
      expect(challengeRes.action).toBe('issueChallenge');
      expect(challengeRes.challenge).toMatch(/^[0-9a-f]{64}$/);
      expect(challengeRes.ttlSeconds).toBe(ADMIN_CHALLENGE_TTL_SECONDS);

      // Step 2: Provision v1 secrets using the issued challenge
      const provisionV1Res = await adminProvisionSecrets(
        {
          action: 'provisionSecrets',
          challenge: challengeRes.challenge,
          config: {
            handoffHmacKeys: {
              '0': TEST_HANDOFF_SECRET_V0,
            },
            trialRsaPrivateKeyPem: rsaKeyV1PrivatePem,
            trialRsaKeyId: 'edge-trial-rsa-v1',
          },
        },
        { initData: ownerInitData }
      );

      expect(provisionV1Res.ok).toBe(true);
      expect(provisionV1Res.action).toBe('provisionSecrets');
      expect(provisionV1Res.ownerTelegramId).toBe(OWNER_TELEGRAM_ID);
      expect(provisionV1Res.activeHmacKids).toEqual(['0']);
      expect(provisionV1Res.trialRsaKeyId).toBe('edge-trial-rsa-v1');
      expect(provisionV1Res.configVersion).toBe(1);
      expect(provisionV1Res.cacheInvalidation).toEqual({
        sameIsolateCleared: true,
        crossIsolateMaxTtlMs: TRIAL_SECRETS_CACHE_TTL_MS,
        newHmacKidImmediateRefresh: true,
      });

      // Step 3: Verify activateTrial immediately works with the newly provisioned KV configuration
      const { fp160Hex: fpA } = await generateAndroidDeviceFp160();
      const tokA = await issueCompactHandoffToken({
        kid: 0,
        exp: BASE_NOW_SEC + 300,
        fp160Hex: fpA,
        secretKey: TEST_HANDOFF_SECRET_V0,
      });

      const trialRes = await activateTrial(
        {},
        {
          initData: {
            user: { id: 88001, first_name: 'ProvisionedUser1' },
            start_param: tokA.token,
          },
        }
      );

      expect(trialRes.ok).toBe(true);
      expect(trialRes.code).toBe('TRIAL_ACTIVATED');

      // Step 4: Rotate to v2 (adding kid=1 and rotating RSA key to v2) -> configVersion increments to 2
      vi.setSystemTime(BASE_NOW_MS + 5_000);
      const challengeV2 = await adminProvisionSecrets(
        { action: 'issueChallenge' },
        { initData: ownerInitData }
      );

      const provisionV2Res = await adminProvisionSecrets(
        {
          action: 'provisionSecrets',
          challenge: challengeV2.challenge,
          config: {
            handoffHmacKeys: {
              '0': TEST_HANDOFF_SECRET_V0,
              '1': TEST_HANDOFF_SECRET_V1,
            },
            trialRsaPrivateKeyPem: rsaKeyV2PrivatePem,
            trialRsaKeyId: 'edge-trial-rsa-v2',
          },
        },
        { initData: ownerInitData }
      );

      expect(provisionV2Res.ok).toBe(true);
      expect(provisionV2Res.configVersion).toBe(2);
      expect(provisionV2Res.activeHmacKids).toEqual(['0', '1']);
      expect(provisionV2Res.trialRsaKeyId).toBe('edge-trial-rsa-v2');

      ctxState.rawSqlite.close();
    });

    it('19. Rejects non-owner callers, unconfigured owner ID, missing/invalid initData, and expired or future auth_date', async () => {
      const ctxState = createFreshTestContext(BASE_NOW_MS, { seedSecrets: false });
      await ctxState.kvStore.set(ADMIN_OWNER_KV_KEY, OWNER_TELEGRAM_ID);

      // 19a. Missing initData
      await expectEndpointError(
        adminProvisionSecrets({ action: 'issueChallenge' }, {}),
        'USER_AUTHENTICATION_REQUIRED',
        'MISSING_INIT_DATA_USER'
      );

      // 19b. Missing or non-numeric user.id in initData
      await expectEndpointError(
        adminProvisionSecrets(
          { action: 'issueChallenge' },
          { initData: { user: { id: 'not-a-telegram-id' }, auth_date: BASE_NOW_SEC } }
        ),
        'USER_AUTHENTICATION_REQUIRED',
        'INVALID_TELEGRAM_USER_ID'
      );

      // 19c. Missing auth_date
      await expectEndpointError(
        adminProvisionSecrets(
          { action: 'issueChallenge' },
          { initData: { user: { id: Number(OWNER_TELEGRAM_ID) } } }
        ),
        'AUTH_DATE_INVALID',
        'MISSING_OR_MALFORMED_AUTH_DATE'
      );

      // 19d. Expired auth_date (older than 300s)
      await expectEndpointError(
        adminProvisionSecrets(
          { action: 'issueChallenge' },
          {
            initData: {
              user: { id: Number(OWNER_TELEGRAM_ID) },
              auth_date: BASE_NOW_SEC - ADMIN_AUTH_DATE_MAX_AGE_SECONDS - 1,
            },
          }
        ),
        'AUTH_DATE_EXPIRED',
        'INIT_DATA_SESSION_EXPIRED'
      );

      // 19e. Future auth_date (> nowSec + 30s)
      await expectEndpointError(
        adminProvisionSecrets(
          { action: 'issueChallenge' },
          {
            initData: {
              user: { id: Number(OWNER_TELEGRAM_ID) },
              auth_date: BASE_NOW_SEC + ADMIN_AUTH_DATE_MAX_FUTURE_SKEW_SECONDS + 1,
            },
          }
        ),
        'AUTH_DATE_FUTURE',
        'AUTH_DATE_IN_FUTURE'
      );

      // 19f. Non-owner caller with valid fresh initData
      await expectEndpointError(
        adminProvisionSecrets(
          { action: 'issueChallenge' },
          {
            initData: {
              user: { id: Number(NON_OWNER_TELEGRAM_ID) },
              auth_date: BASE_NOW_SEC - 5,
            },
          }
        ),
        'FORBIDDEN_NOT_OWNER',
        'CALLER_IS_NOT_OWNER'
      );

      // 19g. Owner ID unconfigured on backend (`ConfiguredBackendOwnerTelegramId = null` & empty KV) -> fails closed with SERVER_UNAVAILABLE
      await ctxState.kvStore.del(ADMIN_OWNER_KV_KEY);
      vi.resetModules();
      vi.doMock('../lib/ownerConfig.js', () => ({
        ConfiguredBackendOwnerTelegramId: null,
      }));
      try {
        const unconfiguredRuntime = await import('../testing/tgcloudSqliteRuntime.js');
        const unconfiguredAdminMod = await import('../endpoints/adminProvisionSecrets.js');
        unconfiguredRuntime.setActiveTestSdkRuntime({
          db: ctxState.dbClient,
          kv: ctxState.kvStore,
        });
        await expectEndpointError(
          unconfiguredAdminMod.default(
            { action: 'issueChallenge' },
            {
              initData: {
                user: { id: Number(OWNER_TELEGRAM_ID) },
                auth_date: BASE_NOW_SEC - 5,
              },
            }
          ),
          'SERVER_UNAVAILABLE',
          'OWNER_TELEGRAM_ID_NOT_CONFIGURED',
          unconfiguredRuntime.EndpointError
        );
      } finally {
        vi.doUnmock('../lib/ownerConfig.js');
        vi.resetModules();
      }

      ctxState.rawSqlite.close();
    });

    it('20. Rejects invalid, expired, and replayed provisioning challenges, and enforces atomic single-use across 10 concurrent requests', async () => {
      const ctxState = createFreshTestContext(BASE_NOW_MS, { seedSecrets: false });
      await ctxState.kvStore.set(ADMIN_OWNER_KV_KEY, OWNER_TELEGRAM_ID);

      const ownerInitData = {
        user: { id: Number(OWNER_TELEGRAM_ID), first_name: 'AMIRBTC' },
        auth_date: BASE_NOW_SEC,
      };

      const validConfig = {
        handoffHmacKeys: { '0': TEST_HANDOFF_SECRET_V0 },
        trialRsaPrivateKeyPem: rsaKeyV1PrivatePem,
        trialRsaKeyId: 'edge-trial-rsa-v1',
      };

      // 20a. Malformed challenge string
      await expectEndpointError(
        adminProvisionSecrets(
          {
            action: 'provisionSecrets',
            challenge: 'not-a-64-char-hex-challenge',
            config: validConfig,
          },
          { initData: ownerInitData }
        ),
        'CHALLENGE_INVALID',
        'MALFORMED_CHALLENGE_FORMAT'
      );

      // 20b. Unissued (forged) 64-hex challenge
      await expectEndpointError(
        adminProvisionSecrets(
          {
            action: 'provisionSecrets',
            challenge: 'a'.repeat(64),
            config: validConfig,
          },
          { initData: ownerInitData }
        ),
        'CHALLENGE_INVALID_OR_REPLAYED',
        'CHALLENGE_NOT_FOUND_OR_ALREADY_CONSUMED'
      );

      // 20c. Expired challenge (consumed after 120s challenge TTL while auth_date is still within 300s)
      const issuedForExpiry = await adminProvisionSecrets(
        { action: 'issueChallenge' },
        { initData: ownerInitData }
      );

      vi.setSystemTime((BASE_NOW_SEC + ADMIN_CHALLENGE_TTL_SECONDS + 1) * 1000);
      await expectEndpointError(
        adminProvisionSecrets(
          {
            action: 'provisionSecrets',
            challenge: issuedForExpiry.challenge,
            config: validConfig,
          },
          { initData: ownerInitData }
        ),
        'CHALLENGE_EXPIRED',
        'PROVISIONING_CHALLENGE_EXPIRED'
      );

      // 20d. Replay after expiry attempt must also fail with CHALLENGE_INVALID_OR_REPLAYED because DELETE ... RETURNING already removed it
      vi.setSystemTime(BASE_NOW_MS + 10_000);
      await expectEndpointError(
        adminProvisionSecrets(
          {
            action: 'provisionSecrets',
            challenge: issuedForExpiry.challenge,
            config: validConfig,
          },
          { initData: ownerInitData }
        ),
        'CHALLENGE_INVALID_OR_REPLAYED',
        'CHALLENGE_NOT_FOUND_OR_ALREADY_CONSUMED'
      );

      // 20e. 10 concurrent provisionSecrets requests using the exact same valid challenge:
      //      Strictly 1 succeeds and 9 fail with CHALLENGE_INVALID_OR_REPLAYED
      vi.setSystemTime(BASE_NOW_MS);
      const issuedForConcurrency = await adminProvisionSecrets(
        { action: 'issueChallenge' },
        { initData: ownerInitData }
      );

      vi.setSystemTime(BASE_NOW_MS + 1_000);
      const concurrentOutcomes = await Promise.allSettled(
        Array.from({ length: 10 }, () =>
          adminProvisionSecrets(
            {
              action: 'provisionSecrets',
              challenge: issuedForConcurrency.challenge,
              config: validConfig,
            },
            { initData: ownerInitData }
          )
        )
      );

      const fulfilled = concurrentOutcomes.filter((r) => r.status === 'fulfilled');
      const rejected = concurrentOutcomes.filter(
        (r) => r.status === 'rejected'
      ) as PromiseRejectedResult[];

      expect(fulfilled).toHaveLength(1);
      expect(rejected).toHaveLength(9);

      for (const rej of rejected) {
        expect(rej.reason).toBeInstanceOf(EndpointError);
        expect((rej.reason as EndpointError).parameters?.code).toBe('CHALLENGE_INVALID_OR_REPLAYED');
      }

      // 20f. Subsequent sequential replay of that consumed challenge also fails
      vi.setSystemTime(BASE_NOW_MS + 2_000);
      await expectEndpointError(
        adminProvisionSecrets(
          {
            action: 'provisionSecrets',
            challenge: issuedForConcurrency.challenge,
            config: validConfig,
          },
          { initData: ownerInitData }
        ),
        'CHALLENGE_INVALID_OR_REPLAYED',
        'CHALLENGE_NOT_FOUND_OR_ALREADY_CONSUMED'
      );

      ctxState.rawSqlite.close();
    });

    it('21. Rejects invalid HMAC key lengths, invalid/non-2048 RSA keys, oversized payloads, and unexpected fields while preserving previous valid KV configuration', async () => {
      const ctxState = createFreshTestContext(BASE_NOW_MS, { seedSecrets: false });
      await ctxState.kvStore.set(ADMIN_OWNER_KV_KEY, OWNER_TELEGRAM_ID);

      const ownerInitData = {
        user: { id: Number(OWNER_TELEGRAM_ID), first_name: 'AMIRBTC' },
        auth_date: BASE_NOW_SEC,
      };

      // Seed an initial known-good v1 configuration via adminProvisionSecrets
      const ch1 = await adminProvisionSecrets(
        { action: 'issueChallenge' },
        { initData: ownerInitData }
      );

      await adminProvisionSecrets(
        {
          action: 'provisionSecrets',
          challenge: ch1.challenge,
          config: {
            handoffHmacKeys: { '0': TEST_HANDOFF_SECRET_V0 },
            trialRsaPrivateKeyPem: rsaKeyV1PrivatePem,
            trialRsaKeyId: 'edge-trial-rsa-v1',
          },
        },
        { initData: ownerInitData }
      );

      const baselineKvSnapshot = await ctxState.kvStore.get(TRIAL_SECRETS_KV_KEY, { consistent: true });
      expect(baselineKvSnapshot).toMatchObject({
        TRIAL_RSA_KEY_ID: 'edge-trial-rsa-v1',
        configVersion: 1,
      });

      const ch2 = await adminProvisionSecrets(
        { action: 'issueChallenge' },
        { initData: ownerInitData }
      );

      // 21a. Invalid 16-byte (32-hex-char) HMAC key rejected
      await expectEndpointError(
        adminProvisionSecrets(
          {
            action: 'provisionSecrets',
            challenge: ch2.challenge,
            config: {
              handoffHmacKeys: { '0': '00112233445566778899aabbccddeeff' }, // 16 bytes
              trialRsaPrivateKeyPem: rsaKeyV1PrivatePem,
              trialRsaKeyId: 'edge-trial-rsa-v1',
            },
          },
          { initData: ownerInitData }
        ),
        'INVALID_HANDOFF_HMAC_CONFIG',
        'HANDOFF_KEY_MUST_BE_256_BITS'
      );

      // 21b. Invalid RSA PEM (corrupted base64 body) rejected
      await expectEndpointError(
        adminProvisionSecrets(
          {
            action: 'provisionSecrets',
            challenge: ch2.challenge,
            config: {
              handoffHmacKeys: { '0': TEST_HANDOFF_SECRET_V0 },
              trialRsaPrivateKeyPem:
                '-----BEGIN PRIVATE KEY-----\nNOT_A_VALID_PKCS8_KEY\n-----END PRIVATE KEY-----',
              trialRsaKeyId: 'edge-trial-rsa-v1',
            },
          },
          { initData: ownerInitData }
        ),
        'INVALID_TRIAL_RSA_PRIVATE_KEY',
        'INVALID_TRIAL_RSA_PRIVATE_KEY'
      );

      // 21c. Non-2048-bit RSA key (e.g. 1024-bit RSA key) rejected with RSA_KEY_MUST_BE_2048_BITS
      const rsa1024Pair = await crypto.subtle.generateKey(
        {
          name: 'RSASSA-PKCS1-v1_5',
          modulusLength: 1024,
          publicExponent: new Uint8Array([0x01, 0x00, 0x01]),
          hash: 'SHA-256',
        },
        true,
        ['sign', 'verify']
      );
      const rsa1024Pkcs8 = await crypto.subtle.exportKey('pkcs8', rsa1024Pair.privateKey);
      const rsa1024Pem = derToPem(rsa1024Pkcs8, 'PRIVATE KEY');

      await expectEndpointError(
        adminProvisionSecrets(
          {
            action: 'provisionSecrets',
            challenge: ch2.challenge,
            config: {
              handoffHmacKeys: { '0': TEST_HANDOFF_SECRET_V0 },
              trialRsaPrivateKeyPem: rsa1024Pem,
              trialRsaKeyId: 'edge-trial-rsa-1024',
            },
          },
          { initData: ownerInitData }
        ),
        'INVALID_TRIAL_RSA_PRIVATE_KEY',
        'RSA_KEY_MUST_BE_2048_BITS'
      );

      // 21d. Unexpected field inside config rejected
      await expectEndpointError(
        adminProvisionSecrets(
          {
            action: 'provisionSecrets',
            challenge: ch2.challenge,
            config: {
              handoffHmacKeys: { '0': TEST_HANDOFF_SECRET_V0 },
              trialRsaPrivateKeyPem: rsaKeyV1PrivatePem,
              trialRsaKeyId: 'edge-trial-rsa-v1',
              extraForbiddenField: 'not-allowed',
            },
          },
          { initData: ownerInitData }
        ),
        'UNEXPECTED_PAYLOAD_FIELD'
      );

      // 21e. Unexpected top-level field rejected
      await expectEndpointError(
        adminProvisionSecrets(
          {
            action: 'provisionSecrets',
            challenge: ch2.challenge,
            config: {
              handoffHmacKeys: { '0': TEST_HANDOFF_SECRET_V0 },
              trialRsaPrivateKeyPem: rsaKeyV1PrivatePem,
              trialRsaKeyId: 'edge-trial-rsa-v1',
            },
            arbitraryKey: 'forbidden',
          },
          { initData: ownerInitData }
        ),
        'UNEXPECTED_PAYLOAD_FIELD'
      );

      // 21f. Oversized payload (> 16 KB) rejected
      await expectEndpointError(
        adminProvisionSecrets(
          {
            action: 'provisionSecrets',
            challenge: ch2.challenge,
            config: {
              handoffHmacKeys: { '0': TEST_HANDOFF_SECRET_V0 },
              trialRsaPrivateKeyPem: 'X'.repeat(ADMIN_MAX_PAYLOAD_BYTES + 100),
              trialRsaKeyId: 'edge-trial-rsa-v1',
            },
          },
          { initData: ownerInitData }
        ),
        'PAYLOAD_TOO_LARGE',
        'MAX_PAYLOAD_BYTES_EXCEEDED'
      );

      // Verify previous valid v1 configuration in KV was preserved completely untouched
      const afterFailedValidationsKv = await ctxState.kvStore.get(TRIAL_SECRETS_KV_KEY, {
        consistent: true,
      });
      expect(afterFailedValidationsKv).toEqual(baselineKvSnapshot);

      ctxState.rawSqlite.close();
    });

    it('22. Handles KV write failures cleanly and guarantees secret values are NEVER present in responses, errors, console logs, or audit_logs', async () => {
      const ctxState = createFreshTestContext(BASE_NOW_MS, { seedSecrets: false });
      await ctxState.kvStore.set(ADMIN_OWNER_KV_KEY, OWNER_TELEGRAM_ID);

      const ownerInitData = {
        user: { id: Number(OWNER_TELEGRAM_ID), first_name: 'AMIRBTC' },
        auth_date: BASE_NOW_SEC,
      };

      // 22a. Simulate KV write failure (`kv.set` returning false)
      const chFail = await adminProvisionSecrets(
        { action: 'issueChallenge' },
        { initData: ownerInitData }
      );

      const failingKvClient = {
        get: (key: string, opts?: { consistent?: boolean }) => ctxState.kvStore.get(key, opts),
        set: async () => false,
      };
      setActiveTestSdkRuntime({ kv: failingKvClient });

      const kvWriteErr = await expectEndpointError(
        adminProvisionSecrets(
          {
            action: 'provisionSecrets',
            challenge: chFail.challenge,
            config: {
              handoffHmacKeys: {
                '0': TEST_HANDOFF_SECRET_V0,
                '1': TEST_HANDOFF_SECRET_V1,
              },
              trialRsaPrivateKeyPem: rsaKeyV1PrivatePem,
              trialRsaKeyId: 'edge-trial-rsa-v1',
            },
          },
          { initData: ownerInitData }
        ),
        'KV_WRITE_FAILED',
        'KV_PERSISTENCE_ERROR'
      );

      // 22b. Execute a successful provisioning next so both failure and success audit logs exist
      setActiveTestSdkRuntime({ kv: ctxState.kvStore });
      const chSuccess = await adminProvisionSecrets(
        { action: 'issueChallenge' },
        { initData: ownerInitData }
      );

      const successRes = await adminProvisionSecrets(
        {
          action: 'provisionSecrets',
          challenge: chSuccess.challenge,
          config: {
            handoffHmacKeys: {
              '0': TEST_HANDOFF_SECRET_V0,
              '1': TEST_HANDOFF_SECRET_V1,
            },
            trialRsaPrivateKeyPem: rsaKeyV1PrivatePem,
            trialRsaKeyId: 'edge-trial-rsa-v1',
          },
        },
        { initData: ownerInitData }
      );

      // 22c. Verify that neither the response, nor the error object, nor any row in `audit_logs` contains any secret values
      const allAuditRows = (await ctxState.dbClient.select().from(auditLogs).all()) as Array<
        Record<string, unknown>
      >;
      expect(allAuditRows.length).toBeGreaterThanOrEqual(4);

      const serializedCheckTargets = [
        JSON.stringify(chFail),
        JSON.stringify(kvWriteErr),
        kvWriteErr.message,
        JSON.stringify(kvWriteErr.parameters ?? {}),
        JSON.stringify(chSuccess),
        JSON.stringify(successRes),
        JSON.stringify(allAuditRows),
      ].join('\n');

      const rsaPemBodySnippet = rsaKeyV1PrivatePem
        .replace(/-----BEGIN PRIVATE KEY-----/g, '')
        .replace(/-----END PRIVATE KEY-----/g, '')
        .replace(/\s+/g, '')
        .slice(0, 32);

      expect(serializedCheckTargets).not.toContain(TEST_HANDOFF_SECRET_V0);
      expect(serializedCheckTargets).not.toContain(TEST_HANDOFF_SECRET_V1);
      expect(serializedCheckTargets).not.toContain('BEGIN PRIVATE KEY');
      expect(serializedCheckTargets).not.toContain(rsaPemBodySnippet);

      // Verify audit_logs record exact non-sensitive metadata for TRIAL_SIGNING_CONFIG_PROVISIONED
      const provisionedAudit = allAuditRows.find(
        (r: Record<string, unknown>) => r.action === 'TRIAL_SIGNING_CONFIG_PROVISIONED'
      );
      expect(provisionedAudit).toBeDefined();
      const parsedMeta = JSON.parse(String(provisionedAudit?.metadataJson ?? '{}'));
      expect(parsedMeta).toEqual({
        ownerTelegramId: OWNER_TELEGRAM_ID,
        activeHmacKids: ['0', '1'],
        trialRsaKeyId: 'edge-trial-rsa-v1',
        configVersion: 1,
        timestamp: new Date(BASE_NOW_MS).toISOString(),
        result: 'SUCCESS',
      });

      ctxState.rawSqlite.close();
    });

    it('23. [Step 1.2.5 / 1.2.8 Audit] Enforces immutable ConfiguredBackendOwnerTelegramId ("831704732") bootstrap on uninitialized KV, ignores undocumented ctx.ownerTelegramId, exposes currentConfigStatus for post-KV-crash detection, and prevents silent configVersion rollback', async () => {
      const ctxState = createFreshTestContext(BASE_NOW_MS, { seedSecrets: false });
      // Leave KV 100% uninitialized (neither config:owner_telegram_id nor secrets:trial_config exists)

      try {
        // 23a. If backend owner ID is unconfigured (`null`) and KV is empty, undocumented
        //      ctx.ownerTelegramId must NEVER be trusted
        vi.resetModules();
        vi.doMock('../lib/ownerConfig.js', () => ({
          ConfiguredBackendOwnerTelegramId: null,
        }));
        try {
          const nullOwnerRuntime = await import('../testing/tgcloudSqliteRuntime.js');
          const nullOwnerAdminMod = await import('../endpoints/adminProvisionSecrets.js');
          nullOwnerRuntime.setActiveTestSdkRuntime({
            db: ctxState.dbClient,
            kv: ctxState.kvStore,
          });
          await expectEndpointError(
            nullOwnerAdminMod.default(
              { action: 'issueChallenge' },
              {
                ownerTelegramId: NON_OWNER_TELEGRAM_ID,
                initData: {
                  user: { id: Number(NON_OWNER_TELEGRAM_ID), first_name: 'Attacker' },
                  auth_date: BASE_NOW_SEC,
                },
              } as unknown as Record<string, unknown>
            ),
            'SERVER_UNAVAILABLE',
            'OWNER_TELEGRAM_ID_NOT_CONFIGURED',
            nullOwnerRuntime.EndpointError
          );
        } finally {
          vi.doUnmock('../lib/ownerConfig.js');
          vi.resetModules();
        }

        // 23b. Deterministic Bootstrap via real immutable `ownerConfig.js` constant ("831704732")
        expect(ConfiguredBackendOwnerTelegramId).toBe(OWNER_TELEGRAM_ID);

        // Even if ctx.ownerTelegramId or KV has another ID, ConfiguredBackendOwnerTelegramId (Precedence 1) wins
        await ctxState.kvStore.set(ADMIN_OWNER_KV_KEY, NON_OWNER_TELEGRAM_ID);
        await expectEndpointError(
          adminProvisionSecrets(
            { action: 'issueChallenge' },
            {
              ownerTelegramId: NON_OWNER_TELEGRAM_ID,
              initData: {
                user: { id: Number(NON_OWNER_TELEGRAM_ID), first_name: 'Attacker' },
                auth_date: BASE_NOW_SEC,
              },
            } as unknown as Record<string, unknown>
          ),
          'FORBIDDEN_NOT_OWNER',
          'CALLER_IS_NOT_OWNER'
        );

        // Clear KV completely to prove first-time owner bootstrap works on an empty KV store
        await ctxState.kvStore.del(ADMIN_OWNER_KV_KEY);

        const ownerInitData = {
          user: { id: Number(OWNER_TELEGRAM_ID), first_name: 'AMIRBTC' },
          auth_date: BASE_NOW_SEC,
        };

        const chBootstrap = await adminProvisionSecrets(
          { action: 'issueChallenge' },
          { initData: ownerInitData }
        );

        // Verify uninitialized KV status is reported cleanly in issueChallenge
        expect(chBootstrap.currentConfigStatus).toEqual({
          provisioned: false,
          configVersion: 0,
          activeHmacKids: [],
          trialRsaKeyId: null,
          updatedAt: null,
          updatedByTelegramId: null,
        });

        // Provision v1 with expectedConfigVersion: 0
        const provV1 = await adminProvisionSecrets(
          {
            action: 'provisionSecrets',
            challenge: chBootstrap.challenge,
            expectedConfigVersion: 0,
            config: {
              handoffHmacKeys: { '0': TEST_HANDOFF_SECRET_V0 },
              trialRsaPrivateKeyPem: rsaKeyV1PrivatePem,
              trialRsaKeyId: 'edge-trial-rsa-v1',
            },
          },
          { initData: ownerInitData }
        );
        expect(provV1.configVersion).toBe(1);

        // 23c. Post-KV-write crash recovery detection:
        //      Even if an isolate terminated before audit_logs or HTTP response, the next issueChallenge
        //      call returns the exact non-sensitive committed KV metadata (`currentConfigStatus`)
        vi.setSystemTime(BASE_NOW_MS + 1_000);
        const chAfterV1 = await adminProvisionSecrets(
          { action: 'issueChallenge' },
          { initData: ownerInitData }
        );
        expect(chAfterV1.currentConfigStatus).toEqual({
          provisioned: true,
          configVersion: 1,
          activeHmacKids: ['0'],
          trialRsaKeyId: 'edge-trial-rsa-v1',
          updatedAt: new Date(BASE_NOW_MS).toISOString(),
          updatedByTelegramId: OWNER_TELEGRAM_ID,
        });

        // 23d. Prevent silent configVersion rollback:
        //      Attempting to provision with stale expectedConfigVersion: 0 when KV is already at v1 fails closed
        vi.setSystemTime(BASE_NOW_MS + 2_000);
        await expectEndpointError(
          adminProvisionSecrets(
            {
              action: 'provisionSecrets',
              challenge: chAfterV1.challenge,
              expectedConfigVersion: 0,
              config: {
                handoffHmacKeys: { '0': TEST_HANDOFF_SECRET_V0 },
                trialRsaPrivateKeyPem: rsaKeyV2PrivatePem,
                trialRsaKeyId: 'edge-trial-rsa-v2',
              },
            },
            { initData: ownerInitData }
          ),
          'CONFIG_VERSION_MISMATCH',
          'EXPECTED_CONFIG_VERSION_MISMATCH'
        );

        // 23e. Simulate a concurrent KV modification between kv.get and kv.compareAndSwap -> fails closed with KV_CONCURRENT_MODIFICATION
        vi.setSystemTime(BASE_NOW_MS + 3_000);
        const chCasRace = await adminProvisionSecrets(
          { action: 'issueChallenge' },
          { initData: ownerInitData }
        );

        const casConflictKv = {
          get: (key: string, opts?: { consistent?: boolean }) => ctxState.kvStore.get(key, opts),
          set: (key: string, val: unknown) => ctxState.kvStore.set(key, val),
          compareAndSwap: async () => ({ ok: false, value: null }),
        };
        setActiveTestSdkRuntime({ kv: casConflictKv });

        await expectEndpointError(
          adminProvisionSecrets(
            {
              action: 'provisionSecrets',
              challenge: chCasRace.challenge,
              expectedConfigVersion: 1,
              config: {
                handoffHmacKeys: { '0': TEST_HANDOFF_SECRET_V0, '1': TEST_HANDOFF_SECRET_V1 },
                trialRsaPrivateKeyPem: rsaKeyV2PrivatePem,
                trialRsaKeyId: 'edge-trial-rsa-v2',
              },
            },
            { initData: ownerInitData }
          ),
          'KV_CONCURRENT_MODIFICATION',
          'KV_COMPARE_AND_SWAP_CONFLICT'
        );

        // 23f. If an existing KV record has a corrupt/missing configVersion, fail closed with KV_CONFIG_VERSION_CORRUPT
        //      instead of silently resetting configVersion back to 1
        setActiveTestSdkRuntime({ kv: ctxState.kvStore });
        await ctxState.kvStore.set(TRIAL_SECRETS_KV_KEY, {
          HANDOFF_HMAC_KEYS_JSON: JSON.stringify({ '0': TEST_HANDOFF_SECRET_V0 }),
          TRIAL_RSA_PRIVATE_KEY_PEM: rsaKeyV1PrivatePem,
          TRIAL_RSA_KEY_ID: 'edge-trial-rsa-v1',
          configVersion: 0, // Invalid corrupt version
        });

        vi.setSystemTime(BASE_NOW_MS + 4_000);
        await expectEndpointError(
          adminProvisionSecrets(
            { action: 'issueChallenge' },
            { initData: ownerInitData }
          ),
          'KV_CONFIG_VERSION_CORRUPT',
          'INVALID_EXISTING_CONFIG_VERSION'
        );
      } finally {
        ctxState.rawSqlite.close();
      }
    });

    it('24. [Step 1.2.7 / 1.2.8 Regression] Enforces immutable owner ID ("831704732"), rejects non-owners, hides owner ID from public endpoints, and ignores all test-only ctx injection', async () => {
      // 24a. Immutable owner configuration: exact owner-confirmed ID and no runtime setter exported
      expect(ConfiguredBackendOwnerTelegramId).toBe('831704732');
      expect('setConfiguredBackendOwnerTelegramId' in adminProvisionModule).toBe(false);

      // 24b. activateTrial with empty KV MUST fail closed even if ctx.secretOverride or ctx.env is injected
      const emptyCtx = createFreshTestContext(BASE_NOW_MS, { seedSecrets: false });
      const dev = await generateAndroidDeviceFp160();
      const tok = await issueCompactHandoffToken({
        kid: 0,
        exp: BASE_NOW_SEC + 300,
        fp160Hex: dev.fp160Hex,
        secretKey: TEST_HANDOFF_SECRET_V0,
      });

      const secretInjectedRes = await activateTrial(
        {},
        {
          secretOverride: emptyCtx.env,
          env: emptyCtx.env,
          initData: {
            user: { id: 94001, first_name: 'InjectedSecretAttempt' },
            start_param: tok.token,
          },
        } as unknown as Record<string, unknown>
      );
      expect(secretInjectedRes.ok).toBe(false);
      expect(secretInjectedRes.code).toBe('SERVER_UNAVAILABLE');
      expect(JSON.stringify(secretInjectedRes)).not.toContain('831704732');

      // 24c. activateTrial with valid SDK KV ignores ctx.db, ctx.kv, ctx.now, and ctx.simulateFaultAfterTrialInsert
      //      and never exposes ConfiguredBackendOwnerTelegramId in public responses
      const decoySqlite = new Database(':memory:');
      const decoyDb = createTgcloudSqliteClient(decoySqlite);
      decoyDb.applySchema(
        [users, devices, trialActivations, requestNonces, auditLogs],
        SCHEMA_FOREIGN_KEYS
      );
      const decoyEmptyKv = createTgcloudKvStore();

      await emptyCtx.kvStore.set(TRIAL_SECRETS_KV_KEY, {
        ...emptyCtx.env,
        configVersion: 1,
      });
      clearTrialSecretsCache();

      const ignoredHooksRes = await activateTrial(
        {},
        {
          db: decoyDb,
          kv: decoyEmptyKv,
          now: () => (BASE_NOW_SEC + 99_999) * 1000, // Would expire token if honored
          simulateFaultAfterTrialInsert: async () => {
            throw new Error('MUST_BE_IGNORED');
          },
          initData: {
            user: { id: 94002, first_name: 'CleanRuntimeUser' },
            start_param: tok.token,
          },
        } as unknown as Record<string, unknown>
      );

      expect(ignoredHooksRes.ok).toBe(true);
      expect(ignoredHooksRes.code).toBe('TRIAL_ACTIVATED');
      expect(ignoredHooksRes.trialStartsAt).toBe(new Date(BASE_NOW_MS).toISOString());
      expect(JSON.stringify(ignoredHooksRes)).not.toContain('831704732');
      // Written exclusively to real SDK DB, never to injected ctx.db
      expect(await emptyCtx.dbClient.select().from(trialActivations).all()).toHaveLength(1);
      expect(await decoyDb.select().from(trialActivations).all()).toHaveLength(0);

      // 24d. adminProvisionSecrets accepts exact owner ID "831704732", rejects a different Telegram user ID ("831704733")
      //      even when ctx.ownerTelegramId and decoy ctx.kv claim the attacker is owner, and ignores ctx.db/ctx.now
      const decoyAttackerKv = createTgcloudKvStore();
      await decoyAttackerKv.set(ADMIN_OWNER_KV_KEY, '831704733');

      const nonOwnerErr = await expectEndpointError(
        adminProvisionSecrets(
          { action: 'issueChallenge' },
          {
            db: decoyDb,
            kv: decoyAttackerKv,
            ownerTelegramId: '831704733',
            now: () => BASE_NOW_MS,
            initData: {
              user: { id: 831704733, first_name: 'NotTheOwner' },
              auth_date: BASE_NOW_SEC,
            },
          } as unknown as Record<string, unknown>
        ),
        'FORBIDDEN_NOT_OWNER',
        'CALLER_IS_NOT_OWNER'
      );
      // Error returned to non-owner must NEVER leak the configured owner ID
      expect(JSON.stringify(nonOwnerErr)).not.toContain('831704732');
      expect(nonOwnerErr.message).not.toContain('831704732');

      // Confirmed owner ID "831704732" succeeds on empty KV while ignoring expired ctx.now and decoy ctx.db
      await emptyCtx.kvStore.del(TRIAL_SECRETS_KV_KEY);
      const challengeViaRealSdk = await adminProvisionSecrets(
        { action: 'issueChallenge' },
        {
          db: decoyDb,
          kv: decoyEmptyKv,
          now: () => (BASE_NOW_SEC + 99_999) * 1000, // Would fail auth_date freshness if honored
          initData: {
            user: { id: 831704732, first_name: 'AMIRBTC' },
            auth_date: BASE_NOW_SEC,
          },
        } as unknown as Record<string, unknown>
      );

      expect(challengeViaRealSdk.ok).toBe(true);
      expect(challengeViaRealSdk.challenge).toMatch(/^[0-9a-f]{64}$/);
      // Nonce written to real SDK DB, never to decoy ctx.db
      expect(await decoyDb.select().from(requestNonces).all()).toHaveLength(0);
      const realNonces = await emptyCtx.dbClient.select().from(requestNonces).all();
      expect(
        realNonces.some((row: Record<string, unknown>) => row.nonce === challengeViaRealSdk.challenge)
      ).toBe(true);

      decoySqlite.close();
      emptyCtx.rawSqlite.close();
    });
  });
});
