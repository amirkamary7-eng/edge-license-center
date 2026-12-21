import Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  COMMERCIAL_TABLE_NAMES,
  SYNTHETIC_FOREIGN_KEYS,
  SYNTHETIC_PROBE_TABLES,
  SYNTHETIC_PROBE_TABLE_NAMES,
} from '../lib/schemaMetadata.js';
import {
  FORBIDDEN_PRODUCTION_KV_PREFIXES,
  FORBIDDEN_PRODUCTION_TABLES,
  SDK_COMPATIBILITY_MANIFEST,
  analyzeConcurrencyIntervals,
  assertAllowedAction,
  assertSafeHttpsExternalUrl,
  assertSyntheticKvKey,
  assertSyntheticRunId,
  assertSyntheticTableName,
  isKvNotFoundError,
  isKvRateLimitedError,
  isSqliteUniqueConstraintError,
  serializeSafeError,
} from '../lib/probes/stagingGuard.js';
import { runProbeP1 } from '../lib/probes/probeP1Transactions.js';
import { runProbeP2 } from '../lib/probes/probeP2CasConcurrency.js';
import { runProbeP5 } from '../lib/probes/probeP5FencingPolicies.js';
import { createTgcloudSqliteClient } from '../testing/tgcloudSqliteRuntime.js';

const NEW_COMMERCIAL_TABLES = [
  'license_history',
  'commercial_idempotency',
  'subscription_order_applications',
  'entity_fences',
  'refunds',
] as const;

const TRIAL_TABLES = [
  'users',
  'devices',
  'trial_activations',
  'request_nonces',
  'audit_logs',
] as const;

const PROBE_FILES = {
  P1: path.resolve(import.meta.dirname, '../lib/probes/probeP1Transactions.js'),
  P2: path.resolve(import.meta.dirname, '../lib/probes/probeP2CasConcurrency.js'),
  P5: path.resolve(import.meta.dirname, '../lib/probes/probeP5FencingPolicies.js'),
} as const;

const SYNTHETIC_SECRETS = {
  pem: '-----BEGIN RSA PRIVATE KEY-----\nMIIEpAIBAAKCAQEAtestersecretkeyvalue\n-----END RSA PRIVATE KEY-----',
  bearer: 'Bearer super_secret_bearer_token_9876543210',
  tgBotToken: '123456789:AABBCCDDEEFFGGHHIIJJKKLLMMNNOOPPQQR',
  tgCloudToken: 'app98765:secret_cli_token_xyz123',
  ghPat: 'github_pat_11ABCDEFG_0123456789secretvalue',
  ghClassic: 'ghp_0123456789abcdefghijklmnopQRSTUVWX',
  tgcToken: 'tgc_0123456789abcdef_secret',
  hex64: 'a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90',
} as const;

function createSpyKv() {
  const throwUnexpected = (name: string) => () => {
    throw new Error(`UNEXPECTED_KV_ACCESS:${name}`);
  };
  return {
    get: vi.fn(throwUnexpected('get')),
    set: vi.fn(throwUnexpected('set')),
    delete: vi.fn(throwUnexpected('delete')),
    compareAndSwap: vi.fn(throwUnexpected('compareAndSwap')),
    list: vi.fn(throwUnexpected('list')),
  };
}

function createSpyTasks() {
  return {
    enqueue: vi.fn(() => {
      throw new Error('UNEXPECTED_TASKS_ACCESS:enqueue');
    }),
  };
}

function wrapDbWithSpy(innerDb: ReturnType<typeof createTgcloudSqliteClient>) {
  const calls: string[] = [];
  const track =
    <T extends (...args: any[]) => any>(method: string, fn: T) =>
    (...args: Parameters<T>): ReturnType<T> => {
      calls.push(method);
      return fn(...args);
    };
  return {
    calls,
    db: {
      select: vi.fn(track('select', innerDb.select.bind(innerDb))),
      insert: vi.fn(track('insert', innerDb.insert.bind(innerDb))),
      update: vi.fn(track('update', innerDb.update.bind(innerDb))),
      delete: vi.fn(track('delete', innerDb.delete.bind(innerDb))),
      run: vi.fn(track('run', innerDb.run.bind(innerDb))),
      all: vi.fn(track('all', innerDb.all.bind(innerDb))),
      transaction: vi.fn(track('transaction', innerDb.transaction.bind(innerDb))),
    },
  };
}

describe('Phase 57.2.7B.3 — Staging Guard Hardening & P1/P2/P5 Safety Audit', () => {
  let sqlite: Database.Database;
  let dbClient: ReturnType<typeof createTgcloudSqliteClient>;
  let fetchSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    sqlite = new Database(':memory:');
    dbClient = createTgcloudSqliteClient(sqlite);
    dbClient.applySchema([...SYNTHETIC_PROBE_TABLES], [...SYNTHETIC_FOREIGN_KEYS]);
    fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      throw new Error('UNEXPECTED_NETWORK_FETCH');
    });
  });

  afterEach(() => {
    fetchSpy.mockRestore();
    sqlite.close();
  });

  describe('1. Forbidden production & Phase 57.2.2 commercial tables', () => {
    it('blocks all 5 newly added Phase 57.2.2 commercial tables explicitly', () => {
      for (const tbl of NEW_COMMERCIAL_TABLES) {
        expect(FORBIDDEN_PRODUCTION_TABLES.has(tbl)).toBe(true);
        expect(() => assertSyntheticTableName(tbl)).toThrow(/STAGING_GUARD_REJECTED/);
      }
      expect(Object.isFrozen(FORBIDDEN_PRODUCTION_TABLES)).toBe(true);
    });

    it('blocks every canonical commercial table and every trial table', () => {
      const allProtected = [...new Set([...COMMERCIAL_TABLE_NAMES, ...TRIAL_TABLES])];
      for (const tbl of allProtected) {
        expect(FORBIDDEN_PRODUCTION_TABLES.has(tbl)).toBe(true);
        expect(() => assertSyntheticTableName(tbl)).toThrow(/STAGING_GUARD_REJECTED/);
      }
      expect(FORBIDDEN_PRODUCTION_TABLES.size).toBe(19);
    });
  });

  describe('2. Preserved stg_* allowlist', () => {
    it('accepts all 11 consolidated synthetic probe tables and valid stg_* names', () => {
      for (const tbl of SYNTHETIC_PROBE_TABLE_NAMES) {
        expect(assertSyntheticTableName(tbl)).toBe(tbl);
        expect(FORBIDDEN_PRODUCTION_TABLES.has(tbl)).toBe(false);
      }
      expect(assertSyntheticTableName('stg_ok')).toBe('stg_ok');
      expect(assertSyntheticTableName('stg_probe_57_2_7b3')).toBe('stg_probe_57_2_7b3');
      expect(assertSyntheticTableName(`stg_${'a'.repeat(60)}`)).toBe(`stg_${'a'.repeat(60)}`);
    });
  });

  describe('3. Out-of-allowlist rejection', () => {
    it('rejects malformed, prefixed, uppercase, non-string, and SQL-like table names', () => {
      const invalidNames: unknown[] = [
        '',
        '   ',
        'stg',
        'stg_',
        'stg_a',
        `stg_${'a'.repeat(61)}`,
        'stgfoo',
        'STG_probe_events',
        'stg_UPPER',
        'stg_with-dash',
        'stg_with.dot',
        ' stg_probe_events',
        'stg_probe_events ',
        'stg_foo; DROP TABLE users',
        'prod_orders',
        'legacy_refunds',
        'stg_probe_events\n',
        null,
        undefined,
        123,
        {},
        ['stg_probe_events'],
      ];
      for (const name of invalidNames) {
        expect(() => assertSyntheticTableName(name as string)).toThrow(/STAGING_GUARD_REJECTED/);
      }
    });
  });

  describe('4. P1, P2, P5 isolation audit — zero KV, zero Network, zero Tasks (and honest DB usage)', () => {
    it('static source audit confirms zero KV/fetch/tasks/commercial imports in P1, P2, P5', () => {
      const forbiddenSourcePatterns = [
        /from\s+['"]sdk\/fetch['"]/,
        /from\s+['"]sdk\/tasks['"]/,
        /\bkv\b/,
        /\bfetch\s*\(/,
        /\btasks\.enqueue\b/,
        /\bownerConfig\b/,
        /\bcommercialConfig\b/,
        /\btrialCrypto\b/,
        /\bwalletOwnershipGate\b/,
        /\bsecrets:/,
        /\bconfig:/,
        /\bschedules\b/,
      ];

      for (const [label, filePath] of Object.entries(PROBE_FILES)) {
        const src = fs.readFileSync(filePath, 'utf8');
        // Strip block and line comments to avoid matching doc notes like "Zero access to production tables or production KV keys"
        const codeOnly = src
          .replace(/\/\*[\s\S]*?\*\//g, '')
          .replace(/\/\/[^\n]*/g, '');

        for (const pattern of forbiddenSourcePatterns) {
          expect(codeOnly, `${label} matched forbidden pattern ${pattern}`).not.toMatch(pattern);
        }

        // Ensure no forbidden production table name appears in executable SQL/code identifiers
        for (const tbl of FORBIDDEN_PRODUCTION_TABLES) {
          const sqlIdentRe = new RegExp(`\\b(?:FROM|INTO|UPDATE|JOIN|TABLE)\\s+["\`]?${tbl}["\`]?\\b`, 'i');
          expect(codeOnly, `${label} SQL referenced forbidden table ${tbl}`).not.toMatch(sqlIdentRe);
        }
      }
    });

    it('rejects invalid runId and action BEFORE touching DB, KV, Network, or Tasks', async () => {
      const spyKv = createSpyKv();
      const spyTasks = createSpyTasks();
      const { db: spyDb, calls } = wrapDbWithSpy(dbClient);
      const deps = { db: spyDb, kv: spyKv, tasks: spyTasks };

      await expect(runProbeP1({ runId: 'users', action: 'run' }, deps)).rejects.toThrow(
        /STAGING_GUARD_REJECTED/
      );
      await expect(
        runProbeP1({ runId: 'stg_guard_01', action: 'drop_all' }, deps)
      ).rejects.toThrow(/STAGING_GUARD_REJECTED/);

      await expect(runProbeP2({ runId: 'bad_id', action: 'seed' }, deps)).rejects.toThrow(
        /STAGING_GUARD_REJECTED/
      );
      await expect(
        runProbeP2({ runId: 'stg_guard_01', action: 'mutate_prod' }, deps)
      ).rejects.toThrow(/STAGING_GUARD_REJECTED/);

      await expect(runProbeP5({ runId: 'prod_1', action: 'run' }, deps)).rejects.toThrow(
        /STAGING_GUARD_REJECTED/
      );
      await expect(
        runProbeP5({ runId: 'stg_guard_01', action: 'delete_users' }, deps)
      ).rejects.toThrow(/STAGING_GUARD_REJECTED/);

      expect(calls).toHaveLength(0);
      expect(spyKv.get).not.toHaveBeenCalled();
      expect(spyKv.set).not.toHaveBeenCalled();
      expect(spyKv.delete).not.toHaveBeenCalled();
      expect(spyKv.compareAndSwap).not.toHaveBeenCalled();
      expect(spyKv.list).not.toHaveBeenCalled();
      expect(spyTasks.enqueue).not.toHaveBeenCalled();
      expect(fetchSpy).not.toHaveBeenCalled();
    });

    it('executes P1, P2, and P5 against isolated SQLite with ZERO KV, ZERO Network, ZERO Tasks calls (while documenting stg_* DB usage)', async () => {
      const spyKv = createSpyKv();
      const spyTasks = createSpyTasks();
      const { db: spyDb, calls } = wrapDbWithSpy(dbClient);
      const deps = { db: spyDb, kv: spyKv, tasks: spyTasks };
      const runId = 'stg_audit_5727b3';

      // P1 — SQLite transaction atomicity probe (uses stg_probe_events ONLY)
      const p1Run = (await runProbeP1({ runId, action: 'run' }, deps)) as Record<string, unknown>;
      const p1Verify = (await runProbeP1(
        { runId, action: 'verify_persistence' },
        deps
      )) as Record<string, unknown>;
      const p1Clean = (await runProbeP1({ runId, action: 'cleanup' }, deps)) as Record<
        string,
        unknown
      >;
      expect(p1Run.passed).toBe(true);
      expect(p1Verify.passed).toBe(true);
      expect(p1Clean.cleaned).toBe(true);

      // P2 — CAS concurrency probe (uses stg_probe_cas ONLY)
      const p2Seed = await runProbeP2({ runId, action: 'seed' }, deps);
      const p2Neg = await runProbeP2({ runId, action: 'negative_checks' }, deps);
      const p2Win = await runProbeP2(
        { runId, action: 'attempt', workerSlot: 0, workerId: 'w_0' },
        deps
      );
      const p2Verify = await runProbeP2({ runId, action: 'verify' }, deps);
      const p2Clean = await runProbeP2({ runId, action: 'cleanup' }, deps);
      expect(p2Seed.seeded).toBe(true);
      expect(p2Neg.passed).toBe(true);
      expect(p2Win.outcome).toBe('CAS_WON');
      expect(p2Verify.passed).toBe(true);
      expect(p2Clean.cleaned).toBe(true);

      // P5 — Fencing policies probe (uses stg_p5_* ONLY)
      const p5Run = await runProbeP5({ runId, action: 'run' }, deps);
      const p5Clean = await runProbeP5({ runId, action: 'cleanup' }, deps);
      expect(p5Run.passed).toBe(true);
      expect(p5Clean.cleaned).toBe(true);

      // Honest proof: actual P1/P2/P5 DO use DB (strictly stg_* tables)
      expect(calls.length).toBeGreaterThan(0);

      // Zero KV, zero tasks, zero outbound fetch
      expect(spyKv.get).not.toHaveBeenCalled();
      expect(spyKv.set).not.toHaveBeenCalled();
      expect(spyKv.delete).not.toHaveBeenCalled();
      expect(spyKv.compareAndSwap).not.toHaveBeenCalled();
      expect(spyKv.list).not.toHaveBeenCalled();
      expect(spyTasks.enqueue).not.toHaveBeenCalled();
      expect(fetchSpy).not.toHaveBeenCalled();
    });
  });

  describe('5. Secret redaction & zero leakage in probe outputs', () => {
    it('redacts all secret patterns in serialized error outputs from P1, P2, and P5', async () => {
      const secretPayload = Object.values(SYNTHETIC_SECRETS).join(' | ');
      const leakingDb = {
        delete: () => ({
          where: async () => {
            throw new Error(`db failure: ${secretPayload}`);
          },
        }),
        select: () => ({
          from: () => ({
            where: async () => [],
          }),
        }),
        insert: () => ({
          values: async () => {
            throw new Error(`insert failure: ${secretPayload}`);
          },
        }),
        update: () => ({
          set: () => ({
            where: () => ({
              returning: async () => {
                throw new Error(`update failure: ${secretPayload}`);
              },
            }),
          }),
        }),
        run: async () => {
          throw new Error(`run failure: ${secretPayload}`);
        },
        all: async () => {
          throw new Error(`all failure: ${secretPayload}`);
        },
      };

      const assertNoSecrets = (obj: unknown) => {
        const raw = JSON.stringify(obj);
        for (const [key, secretVal] of Object.entries(SYNTHETIC_SECRETS)) {
          // Check representative unredacted fragment (serializeSafeError truncates at 400 chars)
          const fragment = secretVal.slice(0, 28);
          expect(raw, `leaked ${key}`).not.toContain(fragment);
        }
      };

      const safeErr = serializeSafeError(new Error(secretPayload));
      assertNoSecrets(safeErr);
      expect(safeErr.message).toContain('[REDACTED_PEM_KEY]');

      // Individual targeted checks so none are dropped by the 400-char cap
      for (const [kind, value] of Object.entries(SYNTHETIC_SECRETS)) {
        const redacted = serializeSafeError(new Error(`err=${value}`));
        expect(redacted.message, `raw ${kind} leaked`).not.toContain(value);
        expect(redacted.message, `missing redaction marker for ${kind}`).toContain('[REDACTED');
      }

      // P2 attempt error path sanitizes errors
      const p2Err = await runProbeP2(
        { runId: 'stg_secret_p2', action: 'attempt', workerId: 'w_sec' },
        { db: leakingDb }
      );
      expect(p2Err.outcome).toBe('CAS_ERROR');
      assertNoSecrets(p2Err);

      // P1 run error path sanitizes errors when insert fails inside tests
      const p1PartialDb = {
        ...leakingDb,
        delete: () => ({ where: async () => undefined }),
        run: async () => {
          throw new Error(`sql=${SYNTHETIC_SECRETS.tgCloudToken} ${SYNTHETIC_SECRETS.tgBotToken}`);
        },
      };
      const p1Err = (await runProbeP1(
        { runId: 'stg_secret_p1', action: 'run' },
        { db: p1PartialDb }
      )) as Record<string, unknown>;
      expect(p1Err.passed).toBe(false);
      expect(JSON.stringify(p1Err)).not.toContain(SYNTHETIC_SECRETS.tgCloudToken);
      expect(JSON.stringify(p1Err)).not.toContain(SYNTHETIC_SECRETS.tgBotToken);

      // P5 run error path sanitizes errors
      const p5PartialDb = {
        ...leakingDb,
        delete: () => ({ where: async () => undefined }),
        insert: () => ({
          values: async () => {
            throw new Error(`p5=${SYNTHETIC_SECRETS.ghPat} ${SYNTHETIC_SECRETS.bearer}`);
          },
        }),
      };
      const p5Err = await runProbeP5({ runId: 'stg_secret_p5', action: 'run' }, { db: p5PartialDb });
      expect(p5Err.passed).toBe(false);
      expect(JSON.stringify(p5Err)).not.toContain(SYNTHETIC_SECRETS.ghPat);
      expect(JSON.stringify(p5Err)).not.toContain(SYNTHETIC_SECRETS.bearer);
    });
  });

  describe('6. Existing guard behaviors remain unchanged', () => {
    it('keeps KV prefixes, runId, action, SSRF, error classifiers, concurrency, and manifest locks intact', () => {
      // KV prefixes
      expect(FORBIDDEN_PRODUCTION_KV_PREFIXES).toEqual(['secrets:', 'config:']);
      expect(assertSyntheticKvKey('stg:probe:key_1')).toBe('stg:probe:key_1');
      expect(() => assertSyntheticKvKey('secrets:rsa_key')).toThrow(/STAGING_GUARD_REJECTED/);
      expect(() => assertSyntheticKvKey('config:commercial')).toThrow(/STAGING_GUARD_REJECTED/);

      // runId & action
      expect(assertSyntheticRunId('stg_valid-01')).toBe('stg_valid-01');
      expect(() => assertSyntheticRunId('stg_1')).toThrow(/STAGING_GUARD_REJECTED/);
      expect(assertAllowedAction('run', new Set(['run', 'cleanup']))).toBe('run');
      expect(() => assertAllowedAction('bad', new Set(['run']))).toThrow(/STAGING_GUARD_REJECTED/);

      // SSRF guard
      expect(assertSafeHttpsExternalUrl('https://example.com/rpc')).toBe('https://example.com/rpc');
      expect(() => assertSafeHttpsExternalUrl('http://example.com/rpc')).toThrow();
      expect(() => assertSafeHttpsExternalUrl('https://127.0.0.1/')).toThrow();
      expect(() => assertSafeHttpsExternalUrl('https://169.254.169.254/latest')).toThrow();
      expect(() => assertSafeHttpsExternalUrl('https://[::ffff:7f00:1]/')).toThrow();
      expect(() => assertSafeHttpsExternalUrl('https://[2002::1]/')).toThrow();
      expect(() => assertSafeHttpsExternalUrl('https://[2001:0000::1]/')).toThrow();
      expect(() => assertSafeHttpsExternalUrl('https://user:pass@example.com/')).toThrow();

      // Error classifiers
      expect(isKvRateLimitedError({ status: 429 })).toBe(true);
      expect(isKvRateLimitedError({ status: 429, code: 'INTERNAL_ERROR' })).toBe(false);
      expect(isKvNotFoundError({ code: 'KEY_NOT_FOUND' })).toBe(true);
      expect(isKvNotFoundError({ code: 'KEY_NOT_FOUND', status: 500 })).toBe(false);
      expect(isSqliteUniqueConstraintError(new Error('UNIQUE constraint failed: t.step_key'), 'step_key')).toBe(true);

      // Concurrency interval analyzer
      const serial = analyzeConcurrencyIntervals([
        { startedAtMs: 10, finishedAtMs: 15 },
        { startedAtMs: 15, finishedAtMs: 20 },
      ]);
      expect(serial.maxConcurrentInFlight).toBe(1);
      expect(serial.provenConcurrent).toBe(false);

      // Manifest safety locks
      expect(SDK_COMPATIBILITY_MANIFEST.cloudExecutionEnabled).toBe(false);
      expect(SDK_COMPATIBILITY_MANIFEST.cloudRuntimeVerified).toBe(false);
      expect(SDK_COMPATIBILITY_MANIFEST.p6aOutboundFetchEnabled).toBe(false);
      expect(SDK_COMPATIBILITY_MANIFEST.p6aStatus).toBe('DISABLED_SECURITY_BLOCK');
    });
  });
});
