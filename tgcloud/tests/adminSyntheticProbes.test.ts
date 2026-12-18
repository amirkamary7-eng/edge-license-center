import Database from 'better-sqlite3';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Worker } from 'node:worker_threads';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  SCHEMA_FOREIGN_KEYS,
  SYNTHETIC_FOREIGN_KEYS,
  SYNTHETIC_PROBE_TABLES,
  SYNTHETIC_PROBE_TABLE_NAMES,
} from '../lib/schemaMetadata.js';
import {
  auditLogs,
  devices,
  requestNonces,
  trialActivations,
  users,
} from '../schema.js';
import { ConfiguredBackendOwnerTelegramId } from '../lib/ownerConfig.js';
import adminSyntheticProbes, {
  BATCH_CHALLENGE_MAX_USES,
  PROBE_AUTH_MAX_AGE_SECONDS,
  PROBE_AUTH_MAX_FUTURE_SKEW_SECONDS,
  createAdminSyntheticProbesHandler,
} from '../endpoints/adminSyntheticProbes.js';
import {
  SDK_COMPATIBILITY_MANIFEST,
  analyzeConcurrencyIntervals,
  assertSafeHttpsExternalUrl,
  isKvNotFoundError,
  isKvRateLimitedError,
  isSqliteUniqueConstraintError,
  nowMonotonicSample,
  roundDurationMs,
  serializeSafeError,
} from '../lib/probes/stagingGuard.js';
import { runProbeP2 } from '../lib/probes/probeP2CasConcurrency.js';
import { runProbeP6 } from '../lib/probes/probeP6RuntimeCryptoCron.js';
import {
  SYNTHETIC_KEY_CUSTODY_MODE,
  assertSyntheticKeyCustodyMetadata,
  runProbeBackup,
} from '../lib/probes/probeBackupExportDesign.js';
import probeP6AsyncTask, { createProbeP6AsyncTaskHandler } from '../tasks/probeP6AsyncTask.js';
import probeP6CronTick, { createProbeP6CronTickHandler } from '../tasks/probeP6CronTick.js';
import {
  EndpointError,
  clearEnqueuedTestTasks,
  createStrictDocumentedKvStore,
  createTgcloudSqliteClient,
  enqueuedTestTasks,
  setActiveTestSdkFetchHandler,
  setActiveTestSdkRuntime,
} from '../testing/tgcloudSqliteRuntime.js';
import {
  AdminSyntheticProbesError,
  aggregateFiveLayerConcurrency,
  analyzeBackendConcurrencyIntervals,
  computeBackendMaxConcurrentInFlight,
  createAdminSyntheticProbesClient,
  type ConcurrentWorkerObservation,
} from '../../src/client/adminSyntheticProbes';

const PRODUCTION_TABLES = [users, devices, trialActivations, requestNonces, auditLogs];
const PRODUCTION_TABLE_NAMES = [
  'users',
  'devices',
  'trial_activations',
  'request_nonces',
  'audit_logs',
];

const OWNER_ID = ConfiguredBackendOwnerTelegramId;
const NON_OWNER_ID = '999999999';

function makeOwnerCtx(nowSec: number, overrides: Record<string, unknown> = {}) {
  return {
    initData: {
      user: { id: Number(OWNER_ID), username: 'owner' },
      auth_date: nowSec,
      ...overrides,
    },
  };
}

function makeNonOwnerCtx(nowSec: number) {
  return {
    initData: {
      user: { id: Number(NON_OWNER_ID), username: 'intruder' },
      auth_date: nowSec,
    },
  };
}

function countAllRows(sqlite: Database.Database, tableNames: readonly string[]) {
  const counts: Record<string, number> = {};
  let total = 0;
  for (const tbl of tableNames) {
    const row = sqlite.prepare(`SELECT COUNT(*) AS cnt FROM "${tbl}"`).get() as { cnt: number };
    counts[tbl] = row.cnt;
    total += row.cnt;
  }
  return { counts, total };
}

describe('Phase 1.8.5.1.23.5 — Owner-Authenticated Synthetic Probe Infrastructure', () => {
  let tmpDir: string;
  let dbPath: string;
  let sqlite: Database.Database;
  let kvStore: ReturnType<typeof createStrictDocumentedKvStore>;
  let nowSec: number;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'edge-synth-probes-'));
    dbPath = path.join(tmpDir, 'synthetic-probes.sqlite');
    sqlite = new Database(dbPath);
    const dbClient = createTgcloudSqliteClient(sqlite);
    dbClient.applySchema(
      [...PRODUCTION_TABLES, ...SYNTHETIC_PROBE_TABLES],
      [...SCHEMA_FOREIGN_KEYS, ...SYNTHETIC_FOREIGN_KEYS]
    );
    kvStore = createStrictDocumentedKvStore();
    setActiveTestSdkRuntime({ db: dbClient, kv: kvStore });
    clearEnqueuedTestTasks();
    setActiveTestSdkFetchHandler(null);
    nowSec = Math.floor(Date.now() / 1000);
  });

  afterEach(() => {
    setActiveTestSdkFetchHandler(null);
    clearEnqueuedTestTasks();
    try {
      sqlite.close();
    } catch {
      // ignore
    }
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {
      // ignore
    }
  });

  async function callProbe(payload: Record<string, unknown>, ctx: unknown): Promise<any> {
    return adminSyntheticProbes(payload, ctx);
  }

  async function runSingle(
    runId: string,
    probe: string,
    action: string,
    extra: Record<string, unknown> = {}
  ): Promise<any> {
    const ctx = makeOwnerCtx(nowSec);
    const targetProbeAction =
      typeof extra.probeAction === 'string' && (action === 'runStep' || action === 'seed')
        ? extra.probeAction
        : action;
    const issued = await callProbe(
      {
        action: 'issueChallenge',
        runId,
        probe,
        targetAction: action,
        targetProbeAction,
      },
      ctx
    );
    return callProbe(
      {
        action,
        runId,
        probe,
        challenge: issued.challenge,
        ...extra,
      },
      ctx
    );
  }

  // ==========================================================================
  // 1-4. Strict Authentication Isolation (Design Correction A)
  // ==========================================================================
  it('1-3. rejects missing/malformed initData, expired/future auth_date, and non-owner with ZERO DB or KV writes', async () => {
    // Wrap db & kv to prove ZERO invocations occur before auth passes
    let dbTouched = 0;
    let kvTouched = 0;
    const spyingHandler = createAdminSyntheticProbesHandler({
      db: new Proxy(
        {},
        {
          get() {
            dbTouched += 1;
            throw new Error('DB_MUST_NOT_BE_TOUCHED_ON_AUTH_FAILURE');
          },
        }
      ),
      kv: new Proxy(
        {},
        {
          get() {
            kvTouched += 1;
            throw new Error('KV_MUST_NOT_BE_TOUCHED_ON_AUTH_FAILURE');
          },
        }
      ),
      nowClock: () => ({ ms: nowSec * 1000, sec: nowSec, iso: new Date(nowSec * 1000).toISOString() }),
    });

    const invalidCases = [
      { label: 'missing ctx', ctx: undefined, expectedCode: 'UNAUTHORIZED_INIT_DATA' },
      { label: 'missing initData', ctx: {}, expectedCode: 'UNAUTHORIZED_INIT_DATA' },
      {
        label: 'missing user.id',
        ctx: { initData: { user: {}, auth_date: nowSec } },
        expectedCode: 'UNAUTHORIZED_USER_IDENTITY',
      },
      {
        label: 'non-numeric user.id',
        ctx: { initData: { user: { id: 'abc' }, auth_date: nowSec } },
        expectedCode: 'UNAUTHORIZED_USER_IDENTITY',
      },
      {
        label: 'expired auth_date (>300s)',
        ctx: makeOwnerCtx(nowSec - PROBE_AUTH_MAX_AGE_SECONDS - 1),
        expectedCode: 'AUTH_DATE_EXPIRED',
      },
      {
        label: 'future auth_date (>30s skew)',
        ctx: makeOwnerCtx(nowSec + PROBE_AUTH_MAX_FUTURE_SKEW_SECONDS + 1),
        expectedCode: 'AUTH_DATE_FUTURE_SKEW',
      },
      {
        label: 'non-owner caller',
        ctx: makeNonOwnerCtx(nowSec),
        expectedCode: 'FORBIDDEN_OWNER_ONLY',
      },
    ];

    for (const testCase of invalidCases) {
      await expect(
        spyingHandler({ action: 'status' }, testCase.ctx)
      ).rejects.toMatchObject({
        message: testCase.expectedCode,
      });
    }

    expect(dbTouched).toBe(0);
    expect(kvTouched).toBe(0);

    // Also verify against live local SQLite + KV store that 0 rows & 0 KV keys were written
    await expect(
      adminSyntheticProbes({ action: 'issueChallenge', runId: 'stg_intruder', probe: 'P1', targetAction: 'runStep' }, makeNonOwnerCtx(nowSec))
    ).rejects.toBeInstanceOf(EndpointError);

    expect(countAllRows(sqlite, PRODUCTION_TABLE_NAMES).total).toBe(0);
    expect(countAllRows(sqlite, SYNTHETIC_PROBE_TABLE_NAMES).total).toBe(0);
    expect(kvStore.__rawStore.size).toBe(0);
  });

  it('4. enforces immutable ConfiguredBackendOwnerTelegramId and ignores KV config:owner_telegram_id override', async () => {
    // Attempt to poison KV with an attacker telegram ID
    await kvStore.set('config:owner_telegram_id', NON_OWNER_ID);

    await expect(
      callProbe({ action: 'status' }, makeNonOwnerCtx(nowSec))
    ).rejects.toMatchObject({ message: 'FORBIDDEN_OWNER_ONLY' });

    // Real immutable owner still succeeds
    const status = await callProbe({ action: 'status' }, makeOwnerCtx(nowSec));
    expect(status.ok).toBe(true);
    expect(status.syntheticTableCount).toBe(11);
    expect(status.cronScheduleActiveInConfig).toBe(false);
  });

  // ==========================================================================
  // 5-8. Owner-Bound Single-Use & Batch Challenges + WorkerSlot Fencing (Correction B)
  // ==========================================================================
  it('5. rejects single-use challenge replay, mismatched probe/action/runId, and expired single-use challenges', async () => {
    const runId = 'stg_chal_single_01';
    const ctx = makeOwnerCtx(nowSec);

    const ch = await callProbe(
      {
        action: 'issueChallenge',
        runId,
        probe: 'P1',
        targetAction: 'runStep',
        targetProbeAction: 'run',
      },
      ctx
    );
    expect(ch.challenge).toMatch(/^[0-9a-f]{64}$/);
    expect(ch.targetProbeAction).toBe('run');
    expect(ch.ttlSeconds).toBeLessThanOrEqual(120);

    // Mismatched probe fails WITHOUT consuming valid challenge
    await expect(
      callProbe(
        { action: 'runStep', runId, probe: 'P3', probeAction: 'run', challenge: ch.challenge },
        ctx
      )
    ).rejects.toMatchObject({ message: 'CHALLENGE_INVALID_OR_REPLAYED' });

    // Mismatched runId fails WITHOUT consuming valid challenge
    await expect(
      callProbe(
        {
          action: 'runStep',
          runId: 'stg_other_run',
          probe: 'P1',
          probeAction: 'run',
          challenge: ch.challenge,
        },
        ctx
      )
    ).rejects.toMatchObject({ message: 'CHALLENGE_INVALID_OR_REPLAYED' });

    // Valid consumption succeeds once
    const first = await callProbe(
      { action: 'runStep', runId, probe: 'P1', probeAction: 'run', challenge: ch.challenge },
      ctx
    );
    expect(first.ok).toBe(true);

    // Immediate replay is rejected
    await expect(
      callProbe(
        { action: 'runStep', runId, probe: 'P1', probeAction: 'run', challenge: ch.challenge },
        ctx
      )
    ).rejects.toMatchObject({ message: 'CHALLENGE_INVALID_OR_REPLAYED' });

    // Expired challenge rejected via deterministic clock injection
    let simulatedSec = nowSec;
    const clockedHandler = createAdminSyntheticProbesHandler({
      nowClock: () => ({
        ms: simulatedSec * 1000,
        sec: simulatedSec,
        iso: new Date(simulatedSec * 1000).toISOString(),
      }),
    }) as (payload: Record<string, unknown>, ctx: unknown) => Promise<any>;
    const shortCh = await clockedHandler(
      {
        action: 'issueChallenge',
        runId,
        probe: 'P1',
        targetAction: 'runStep',
        targetProbeAction: 'run',
        ttlSeconds: 10,
      },
      makeOwnerCtx(simulatedSec)
    );
    simulatedSec += 15;
    await expect(
      clockedHandler(
        { action: 'runStep', runId, probe: 'P1', probeAction: 'run', challenge: shortCh.challenge },
        makeOwnerCtx(simulatedSec)
      )
    ).rejects.toMatchObject({ message: 'CHALLENGE_INVALID_OR_REPLAYED' });

    // Production request_nonces & audit_logs remain strictly untouched
    expect(countAllRows(sqlite, PRODUCTION_TABLE_NAMES).total).toBe(0);
  });

  it('6-8. enforces batch challenge maxUses (<=20), non-burning duplicate/invalid workerSlots, and concurrent consumption', async () => {
    const runId = 'stg_chal_batch_01';
    const ctx = makeOwnerCtx(nowSec);

    // Seed P2 target
    await runSingle(runId, 'P2', 'seed', { probeAction: 'seed' });

    // maxUses > 20 rejected
    await expect(
      callProbe(
        {
          action: 'issueBatchChallenge',
          runId,
          probe: 'P2',
          targetAction: 'runConcurrentStep',
          targetProbeAction: 'attempt',
          maxUses: BATCH_CHALLENGE_MAX_USES + 1,
        },
        ctx
      )
    ).rejects.toMatchObject({ message: 'INVALID_BATCH_MAX_USES' });

    // TTL > 60s rejected
    await expect(
      callProbe(
        {
          action: 'issueBatchChallenge',
          runId,
          probe: 'P2',
          targetAction: 'runConcurrentStep',
          targetProbeAction: 'attempt',
          maxUses: 5,
          ttlSeconds: 61,
        },
        ctx
      )
    ).rejects.toMatchObject({ message: 'INVALID_BATCH_TTL' });

    // Issue batch challenge with maxUses = 3
    const batch = await callProbe(
      {
        action: 'issueBatchChallenge',
        runId,
        probe: 'P2',
        targetAction: 'runConcurrentStep',
        targetProbeAction: 'attempt',
        maxUses: 3,
      },
      ctx
    );
    expect(batch.targetProbeAction).toBe('attempt');

    const r0 = await callProbe(
      {
        action: 'runConcurrentStep',
        runId,
        probe: 'P2',
        probeAction: 'attempt',
        challenge: batch.challenge,
        workerSlot: 0,
      },
      ctx
    );
    expect(r0.ok).toBe(true);
    expect(r0.result.outcome).toBe('CAS_WON');
    expect(r0.batchReceipt.usesRemaining).toBe(2);

    // Duplicate workerSlot 0 rejected atomically WITHOUT decrementing usesRemaining
    await expect(
      callProbe(
        {
          action: 'runConcurrentStep',
          runId,
          probe: 'P2',
          probeAction: 'attempt',
          challenge: batch.challenge,
          workerSlot: 0,
        },
        ctx
      )
    ).rejects.toMatchObject({ message: 'DUPLICATE_WORKER_SLOT' });

    // Out-of-range workerSlot (>= maxUses) rejected WITHOUT decrementing usesRemaining
    await expect(
      callProbe(
        {
          action: 'runConcurrentStep',
          runId,
          probe: 'P2',
          probeAction: 'attempt',
          challenge: batch.challenge,
          workerSlot: 3,
        },
        ctx
      )
    ).rejects.toMatchObject({ message: 'WORKER_SLOT_OUT_OF_RANGE' });

    // Both remaining valid unique slots (1 and 2) MUST still succeed!
    const r1 = await callProbe(
      {
        action: 'runConcurrentStep',
        runId,
        probe: 'P2',
        probeAction: 'attempt',
        challenge: batch.challenge,
        workerSlot: 1,
      },
      ctx
    );
    expect(r1.ok).toBe(true);
    expect(r1.result.outcome).toBe('CAS_LOST');
    expect(r1.batchReceipt.usesRemaining).toBe(1);

    const r2 = await callProbe(
      {
        action: 'runConcurrentStep',
        runId,
        probe: 'P2',
        probeAction: 'attempt',
        challenge: batch.challenge,
        workerSlot: 2,
      },
      ctx
    );
    expect(r2.ok).toBe(true);
    expect(r2.result.outcome).toBe('CAS_LOST');
    expect(r2.batchReceipt.usesRemaining).toBe(0);

    // Subsequent call after all 3 valid slots consumed is exhausted
    await expect(
      callProbe(
        {
          action: 'runConcurrentStep',
          runId,
          probe: 'P2',
          probeAction: 'attempt',
          challenge: batch.challenge,
          workerSlot: 2,
        },
        ctx
      )
    ).rejects.toMatchObject({ message: 'BATCH_CHALLENGE_EXHAUSTED_OR_INVALID' });

    // Concurrent single-use challenge race: 8 parallel callers -> strictly 1 succeeds
    const singleCh = await callProbe(
      {
        action: 'issueChallenge',
        runId,
        probe: 'P2',
        targetAction: 'runStep',
        targetProbeAction: 'negative_checks',
      },
      ctx
    );
    const raceSettled = await Promise.allSettled(
      Array.from({ length: 8 }, () =>
        callProbe(
          {
            action: 'runStep',
            runId,
            probe: 'P2',
            probeAction: 'negative_checks',
            challenge: singleCh.challenge,
          },
          ctx
        )
      )
    );
    const succeededCount = raceSettled.filter((s) => s.status === 'fulfilled').length;
    expect(succeededCount).toBe(1);
  });

  // ==========================================================================
  // 9. Static Source Scan & Production-Isolation Guarantee (Corrections A & C)
  // ==========================================================================
  it('9. proves probe endpoint, tasks, and probe libs have zero references to production tables, production KV keys, or Telegram messaging APIs', () => {
    const filesToScan = [
      path.resolve('tgcloud/endpoints/adminSyntheticProbes.js'),
      path.resolve('tgcloud/tasks/probeP6AsyncTask.js'),
      path.resolve('tgcloud/tasks/probeP6CronTick.js'),
      path.resolve('tgcloud/lib/probes/probeP1Transactions.js'),
      path.resolve('tgcloud/lib/probes/probeP2CasConcurrency.js'),
      path.resolve('tgcloud/lib/probes/probeP3PartialUnique.js'),
      path.resolve('tgcloud/lib/probes/probeP4UpsertReturning.js'),
      path.resolve('tgcloud/lib/probes/probeP5FencingPolicies.js'),
      path.resolve('tgcloud/lib/probes/probeP6RuntimeCryptoCron.js'),
      path.resolve('tgcloud/lib/probes/probeBackupExportDesign.js'),
    ];

    const forbiddenPatterns = [
      /\bimport\b[\s\S]*?\b(users|devices|trialActivations|requestNonces|auditLogs)\b[\s\S]*?schema\.js/,
      /secrets:trial_config/,
      /config:owner_telegram_id/,
      /api\.telegram\.org/,
      /\bsendMessage\b/,
      /\bFROM\s+(users|devices|trial_activations|request_nonces|audit_logs)\b/i,
      /\bINTO\s+(users|devices|trial_activations|request_nonces|audit_logs)\b/i,
      /\bUPDATE\s+(users|devices|trial_activations|request_nonces|audit_logs)\b/i,
      /\bDELETE\s+FROM\s+(users|devices|trial_activations|request_nonces|audit_logs)\b/i,
    ];

    for (const filePath of filesToScan) {
      const source = fs.readFileSync(filePath, 'utf8');
      for (const pattern of forbiddenPatterns) {
        expect(pattern.test(source), `Forbidden pattern ${pattern} matched in ${filePath}`).toBe(false);
      }
    }

    // Confirm tgcloud.jsonc cron schedules remain empty `{}`
    const tgcloudConfig = fs.readFileSync(path.resolve('tgcloud.jsonc'), 'utf8');
    expect(tgcloudConfig).toMatch(/"schedules"\s*:\s*\{\s*\}/);
  });

  // ==========================================================================
  // 10. Probe P1: Rollback, Mid-Tx UNIQUE Rollback, Commit & Persistence
  // ==========================================================================
  it('10. executes P1 transaction atomicity and cross-reopen persistence cleanly', async () => {
    const runId = 'stg_p1_local_01';
    const res = await runSingle(runId, 'P1', 'runStep', { probeAction: 'run' });
    expect(res.ok).toBe(true);
    expect(res.result.passed).toBe(true);
    expect(res.result.tests.rawBeginImmediateRollback.passed).toBe(true);
    expect(res.result.tests.midTransactionConstraintRollback.passed).toBe(true);
    expect(res.result.tests.rawBeginImmediateCommit.passed).toBe(true);
    expect(res.result.tests.drizzleTransactionApi.passed).toBe(true);

    // Reopen SQLite file on a fresh connection to verify real persistence
    sqlite.close();
    sqlite = new Database(dbPath);
    setActiveTestSdkRuntime({ db: createTgcloudSqliteClient(sqlite), kv: kvStore });

    const verified = await callProbe(
      { action: 'verify', runId, probe: 'P1', probeAction: 'verify_persistence' },
      makeOwnerCtx(nowSec)
    );
    expect(verified.result.passed).toBe(true);
    expect(verified.result.rolledBackLeaked).toEqual([]);
  });

  // ==========================================================================
  // 11. Probe P2: 10-Way CAS Concurrency & 5-Layer Telemetry (Correction D)
  // ==========================================================================
  it('11. executes P2 10-way CAS via client runner with 5-layer telemetry and distinguishes RPC throttling from SQLITE_BUSY', async () => {
    const runId = 'stg_p2_local_01';
    const ctx = makeOwnerCtx(nowSec);

    const client = createAdminSyntheticProbesClient(async <T>(_endpoint: string, payload: Record<string, unknown>) => {
      return (await callProbe(payload, ctx)) as T;
    });

    await client.runSingleMutating({ runId, probe: 'P2', action: 'seed', probeAction: 'seed' });
    const neg = await client.runSingleMutating({
      runId,
      probe: 'P2',
      action: 'runStep',
      probeAction: 'negative_checks',
    });
    expect((neg.result as { passed: boolean }).passed).toBe(true);

    const summary = await client.runConcurrentBatch({
      runId,
      probe: 'P2',
      probeAction: 'attempt',
      workerCount: 10,
    });

    expect(summary.totalWorkers).toBe(10);
    expect(summary.casWonCount).toBe(1);
    expect(summary.casLostCount).toBe(9);
    expect(summary.rpcThrottledCount).toBe(0);
    expect(summary.sqliteBusyCount).toBe(0);
    expect(summary.corruptReturnCount).toBe(0);
    expect(summary.maxConcurrentInFlight).toBeGreaterThanOrEqual(1);
    expect(summary.distinctIsolateCount).toBe(1);
    expect(summary.dbExecMsMax).not.toBeNull();

    const verified = await client.verify(runId, 'P2', 'verify');
    expect((verified.result as { passed: boolean }).passed).toBe(true);

    // Explicit unit verification of 5-layer telemetry separation (overlapping backend intervals + RPC 429 vs SQLITE_BUSY)
    const syntheticObs: ConcurrentWorkerObservation[] = [
      {
        workerSlot: 0,
        clientDispatchedAtMs: 1000,
        clientCompletedAtMs: 1060,
        clientRoundTripMs: 60,
        rpcSucceeded: true,
        rpcErrorType: null,
        rpcThrottled: false,
        startedAtMs: 1010,
        finishedAtMs: 1050,
        monotonicStartMs: null,
        monotonicEndMs: null,
        clockSource: null,
        dbExecMs: 12,
        backendDurationMs: 40,
        isolateInstanceId: 'iso_a',
        outcome: 'CAS_WON',
        sqliteBusy: false,
      },
      {
        workerSlot: 1,
        clientDispatchedAtMs: 1001,
        clientCompletedAtMs: 1070,
        clientRoundTripMs: 69,
        rpcSucceeded: true,
        rpcErrorType: null,
        rpcThrottled: false,
        startedAtMs: 1020,
        finishedAtMs: 1055,
        monotonicStartMs: null,
        monotonicEndMs: null,
        clockSource: null,
        dbExecMs: 18,
        backendDurationMs: 35,
        isolateInstanceId: 'iso_b',
        outcome: 'SQLITE_BUSY',
        sqliteBusy: true,
      },
      {
        workerSlot: 2,
        clientDispatchedAtMs: 1002,
        clientCompletedAtMs: 1015,
        clientRoundTripMs: 13,
        rpcSucceeded: false,
        rpcErrorType: 'HTTP_429_TOO_MANY_REQUESTS',
        rpcThrottled: true,
        startedAtMs: null,
        finishedAtMs: null,
        monotonicStartMs: null,
        monotonicEndMs: null,
        clockSource: null,
        dbExecMs: null,
        backendDurationMs: null,
        isolateInstanceId: null,
        outcome: 'RPC_THROTTLED',
        sqliteBusy: false,
      },
    ];
    expect(computeBackendMaxConcurrentInFlight(syntheticObs)).toBe(2);
    const agg = aggregateFiveLayerConcurrency('P2', 'attempt', runId, syntheticObs);
    expect(agg.maxConcurrentInFlight).toBe(2);
    expect(agg.distinctIsolateCount).toBe(2);
    expect(agg.rpcThrottledCount).toBe(1);
    expect(agg.sqliteBusyCount).toBe(1);
    expect(agg.casWonCount).toBe(1);

    // Also prove simulated client throttle via AdminSyntheticProbesError is never misclassified as SQLITE_BUSY
    const throttledClient = createAdminSyntheticProbesClient(async <T>(_endpoint: string, payload: Record<string, unknown>) => {
      if (payload.action === 'runConcurrentStep' && payload.workerSlot === 1) {
        throw new AdminSyntheticProbesError('429 Too Many Requests', {
          code: 'RATE_LIMITED',
          errorType: 'TOO_MANY_REQUESTS',
          rpcThrottled: true,
        });
      }
      return (await callProbe(payload, ctx)) as T;
    });
    const throttledSummary = await throttledClient.runConcurrentBatch({
      runId,
      probe: 'P2',
      probeAction: 'attempt',
      workerCount: 3,
    });
    expect(throttledSummary.rpcThrottledCount).toBe(1);
    expect(throttledSummary.sqliteBusyCount).toBe(0);
  });

  // ==========================================================================
  // 12. Probe P3: Shared Partial Unique Index (`stg_p5_subs_active_user_uq`)
  // ==========================================================================
  it('12. executes P3 partial unique index checks on shared stg_p5_subs and verifies sqlite_master index metadata', async () => {
    const runId = 'stg_p3_local_01';
    const res = await runSingle(runId, 'P3', 'runStep', { probeAction: 'run' });
    expect(res.result.passed).toBe(true);
    expect(res.result.sharedTable).toBe('stg_p5_subs');
    expect(res.result.checks.secondActiveRejected.passed).toBe(true);
    expect(res.result.checks.multipleInactiveAllowed.passed).toBe(true);
    expect(res.result.checks.updateExpiredToActiveWhileActiveExistsRejected.passed).toBe(true);
    expect(res.result.checks.transitionAndReplaceActiveAllowed.passed).toBe(true);

    const idxCheck = await callProbe(
      { action: 'verify', runId, probe: 'P3', probeAction: 'verify_index' },
      makeOwnerCtx(nowSec)
    );
    expect(idxCheck.result.passed).toBe(true);
    expect(idxCheck.result.metadata.hasWhereClause).toBe(true);
  });

  // ==========================================================================
  // 13. Probe P4: Atomic Nonce Burn & Lease Lifecycle
  // ==========================================================================
  it('13. executes P4 atomic nonce burn and lease claim/expiry/release takeover', async () => {
    const runId = 'stg_p4_local_01';
    const res = await runSingle(runId, 'P4', 'runStep', { probeAction: 'run' });
    expect(res.result.passed).toBe(true);
    expect(res.result.checks.atomicNonceBurn.passed).toBe(true);
    expect(res.result.checks.atomicLeaseLifecycle.passed).toBe(true);
    expect(res.result.checks.atomicLeaseLifecycle.attemptCountFinal).toBe(3);
  });

  // ==========================================================================
  // 14. Probe P5: All 17 Frozen Commercial Policies & 3-Entity Fencing
  // ==========================================================================
  it('14. executes P5 verifying all 17 commercial policy & 3-entity lock/mutation invariants plus race actions', async () => {
    const runId = 'stg_p5_local_01';
    const res = await runSingle(runId, 'P5', 'runStep', { probeAction: 'run' });
    expect(res.result.passed).toBe(true);
    expect(res.result.checks.errors).toEqual([]);
    for (const [k, v] of Object.entries(res.result.checks)) {
      if (k !== 'errors') {
        expect(v, `P5 check ${k} failed`).toBe(true);
      }
    }

    // Verify race actions with batch challenge
    await runSingle(runId, 'P5', 'seed', { probeAction: 'race_seed' });
    const ctx = makeOwnerCtx(nowSec);
    const batch = await callProbe(
      {
        action: 'issueBatchChallenge',
        runId,
        probe: 'P5',
        targetAction: 'runConcurrentStep',
        targetProbeAction: 'race_worker_claim',
        maxUses: 4,
      },
      ctx
    );
    const claims = await Promise.all(
      [0, 1, 2, 3].map((slot) =>
        callProbe(
          {
            action: 'runConcurrentStep',
            runId,
            probe: 'P5',
            probeAction: 'race_worker_claim',
            challenge: batch.challenge,
            workerSlot: slot,
            workerId: `worker_${slot}`,
          },
          ctx
        )
      )
    );
    const winners = claims.filter((c) => c.result.won === true);
    expect(winners.length).toBe(1);
  });

  // ==========================================================================
  // 15. Probe P6: P6A disabled (security block) + P6B–P6F (RSA-2048, Ed25519, Async Task/Cron, 20-way P6E, Ceilings)
  // ==========================================================================
  it('15. enforces P6A security block with zero fetch calls while executing P6B-P6F cleanly', async () => {
    const runId = 'stg_p6_local_01';
    const ctx = makeOwnerCtx(nowSec);

    // P6A MUST be blocked at endpoint with zero outbound sdk/fetch calls
    let fetchCalls = 0;
    setActiveTestSdkFetchHandler(async () => {
      fetchCalls += 1;
      return { ok: true, status: 200, text: async () => '{}' };
    });
    await expect(
      runSingle(runId, 'P6', 'runStep', {
        probeAction: 'p6a_polygon_rpc',
        params: { rpcUrl: 'https://polygon-rpc.com' },
      })
    ).rejects.toMatchObject({
      message: 'P6A_OUTBOUND_FETCH_DISABLED',
      parameters: {
        passed: false,
        status: 'DISABLED_SECURITY_BLOCK',
        error: 'P6A_OUTBOUND_FETCH_DISABLED',
        cloudCompatible: false,
      },
    });
    expect(fetchCalls).toBe(0);

    // P6B RSA-2048 & P6C Ed25519
    const p6b = await runSingle(runId, 'P6', 'runStep', { probeAction: 'p6b_rsa2048' });
    expect(p6b.result.passed).toBe(true);
    const p6c = await runSingle(runId, 'P6', 'runStep', { probeAction: 'p6c_ed25519' });
    expect(p6c.result.passed).toBe(true);

    // P6D Async Task enqueue -> run task -> verify
    const enq = await runSingle(runId, 'P6', 'runStep', { probeAction: 'p6d_enqueue_async_task' });
    expect(enq.result.enqueued).toBe(true);
    expect(enqueuedTestTasks.length).toBe(1);
    expect(enqueuedTestTasks[0].taskName).toBe('probeP6AsyncTask');

    await probeP6AsyncTask(enqueuedTestTasks[0].payload as Record<string, unknown>);
    const asyncVerified = await callProbe(
      { action: 'verify', runId, probe: 'P6', probeAction: 'p6d_verify_async_task' },
      ctx
    );
    expect(asyncVerified.result.passed).toBe(true);

    // P6D Fail-closed cron tick (disarmed -> skipped; armed -> sweeps synthetic outbox)
    const disarmedTick = await probeP6CronTick();
    expect(disarmedTick.skipped).toBe(true);

    await runSingle(runId, 'P6', 'runStep', { probeAction: 'p6d_arm_cron' });
    const armedTick = await probeP6CronTick();
    expect(armedTick.skipped).toBe(false);
    expect(armedTick.sweptCount).toBe(1);
    const cronVerified = await callProbe(
      { action: 'verify', runId, probe: 'P6', probeAction: 'p6d_verify' },
      ctx
    );
    expect(cronVerified.result.passed).toBe(true);
    await runSingle(runId, 'P6', 'runStep', { probeAction: 'p6d_disarm_cron' });

    // P6E 20-way hot-row contention via client runner
    const client = createAdminSyntheticProbesClient(async <T>(_endpoint: string, payload: Record<string, unknown>) =>
      (await callProbe(payload, ctx)) as T
    );
    await client.runSingleMutating({
      runId,
      probe: 'P6',
      action: 'seed',
      probeAction: 'p6e_seed_hot',
    });
    const p6eSummary = await client.runConcurrentBatch({
      runId,
      probe: 'P6',
      probeAction: 'p6e_hot_update',
      workerCount: 20,
    });
    expect(p6eSummary.totalWorkers).toBe(20);
    expect(p6eSummary.okOutcomeCount).toBe(20);
    expect(p6eSummary.sqliteBusyCount).toBe(0);
    expect(p6eSummary.rpcThrottledCount).toBe(0);

    const p6eVerified = await client.verify(runId, 'P6', 'p6e_verify', { expectedHotCount: 20 });
    expect((p6eVerified.result as { passed: boolean }).passed).toBe(true);

    // P6F ceilings
    const p6f = await runSingle(runId, 'P6', 'runStep', { probeAction: 'p6f_ceilings' });
    expect(p6f.result.passed).toBe(true);
  });

  // ==========================================================================
  // 16-17. Backup/Restore Cross-Invocation Recovery & Tamper Hardening (Correction E)
  // ==========================================================================
  it('16-17. verifies cross-invocation resumable backup/restore, tamper rejection preserving data, <=25KB chunks, guarded PRAGMA, and monotonic seq_id', async () => {
    const runId = 'stg_backup_local_01';

    // Step 1: Seed synthetic backup tables
    const seeded = await runSingle(runId, 'BACKUP', 'backup_seed', {
      params: { parentCount: 4, childrenPerParent: 2, rowsPerChunk: 2 },
    });
    expect(seeded.result.passed).toBe(true);
    const originalDigest = seeded.result.summary.snapshotSha256;

    // Step 2: Resumable multi-invocation export_step (2 chunks per invocation until done)
    let exportSteps = 0;
    let exportDone = false;
    while (!exportDone && exportSteps < 15) {
      const stepRes = await runSingle(runId, 'BACKUP', 'export_step', {
        params: { maxChunksPerStep: 2 },
      });
      exportSteps += 1;
      expect(stepRes.result.passed).toBe(true);
      expect(stepRes.result.allChunksWithin25Kb).toBe(true);
      exportDone = Boolean(stepRes.result.done);
    }
    expect(exportDone).toBe(true);
    expect(exportSteps).toBeGreaterThan(1); // Proves multi-invocation resumability!

    // Step 3: Tamper tests + key rotation + unknown table rejection (live data untouched)
    const tamperRes = await runSingle(runId, 'BACKUP', 'runStep', { probeAction: 'tamper_tests' });
    expect(tamperRes.result.passed).toBe(true);
    expect(tamperRes.result.checks.oversizedChunkRejected).toBe(true);
    expect(tamperRes.result.checks.liveSyntheticDataUntouched).toBe(true);

    const rotRes = await runSingle(runId, 'BACKUP', 'runStep', { probeAction: 'key_rotation_test' });
    expect(rotRes.result.passed).toBe(true);

    const unknownRes = await runSingle(runId, 'BACKUP', 'runStep', {
      probeAction: 'unknown_table_check',
    });
    expect(unknownRes.result.passed).toBe(true);

    // Step 4: Restore MUST refuse if verify_archive hasn't run yet (preserves data)
    const unverifiedRestore = await runSingle(runId, 'BACKUP', 'restore_step');
    expect(unverifiedRestore.result.passed).toBe(false);
    expect(unverifiedRestore.result.existingDataPreserved).toBe(true);

    // Step 5: Tamper chunk 0 in KV -> verify_archive & restore_step MUST fail AND preserve existing DB rows
    const chunk0Key = `stg:backup:${runId}:chunk:0`;
    const validChunk0 = await kvStore.get(chunk0Key);
    await kvStore.set(chunk0Key, `${String(validChunk0)}TAMPERED`);

    const badVerify = await runSingle(runId, 'BACKUP', 'verify_archive');
    expect(badVerify.result.passed).toBe(false);

    const badRestore = await runSingle(runId, 'BACKUP', 'restore_step');
    expect(badRestore.result.passed).toBe(false);
    expect(badRestore.result.existingDataPreserved).toBe(true);

    // Restore valid chunk 0 and run full verify_archive -> resumable restore_step -> verify_integrity
    await kvStore.set(chunk0Key, validChunk0);
    const goodVerify = await runSingle(runId, 'BACKUP', 'verify_archive');
    expect(goodVerify.result.passed).toBe(true);
    expect(goodVerify.result.allChunksWithin25Kb).toBe(true);

    // Resumable restore_step across multiple invocations (reopening DB mid-restore to prove cross-invocation durability!)
    let restoreSteps = 0;
    let restoreDone = false;
    while (!restoreDone && restoreSteps < 15) {
      if (restoreSteps === 1) {
        sqlite.close();
        sqlite = new Database(dbPath);
        setActiveTestSdkRuntime({ db: createTgcloudSqliteClient(sqlite), kv: kvStore });
      }
      const stepRes = await runSingle(runId, 'BACKUP', 'restore_step', {
        params: { maxChunksPerStep: 2 },
      });
      restoreSteps += 1;
      expect(stepRes.result.passed).toBe(true);
      restoreDone = Boolean(stepRes.result.done);
    }
    expect(restoreDone).toBe(true);
    expect(restoreSteps).toBeGreaterThan(1);

    // Final verify_integrity: exact digest match, guarded PRAGMA ok, monotonic AUTOINCREMENT verified
    const integrity = await runSingle(runId, 'BACKUP', 'verify_integrity');
    expect(integrity.result.passed).toBe(true);
    expect(integrity.result.digestMatched).toBe(true);
    expect(integrity.result.countsMatched).toBe(true);
    expect(integrity.result.referentialOk).toBe(true);
    expect(integrity.result.pragmaCheck.passed).toBe(true);
    expect(integrity.result.monotonicCheck.monotonic).toBe(true);
    expect(integrity.result.monotonicCheck.canaryCleaned).toBe(true);

    // Read compact run summary via readRun
    const readRun = await callProbe({ action: 'readRun', runId }, makeOwnerCtx(nowSec));
    expect(readRun.ok).toBe(true);
    expect(readRun.summaries.length).toBeGreaterThan(0);
    expect(originalDigest).toMatch(/^[0-9a-f]{64}$/);
  });

  // ==========================================================================
  // 18. Idempotent Full Cleanup Across All 11 Synthetic Tables & stg:* KV Keys
  // ==========================================================================
  it('18. performs idempotent full cleanup leaving 0 synthetic rows and 0 production mutations', async () => {
    const runId = 'stg_cleanup_all_01';
    await runSingle(runId, 'P1', 'runStep', { probeAction: 'run' });
    await runSingle(runId, 'P2', 'seed', { probeAction: 'seed' });
    await runSingle(runId, 'P3', 'runStep', { probeAction: 'run' });
    await runSingle(runId, 'P4', 'runStep', { probeAction: 'run' });
    await runSingle(runId, 'P5', 'runStep', { probeAction: 'run' });
    await runSingle(runId, 'BACKUP', 'backup_seed');

    const beforeStatus = await callProbe({ action: 'status', runId }, makeOwnerCtx(nowSec));
    expect(beforeStatus.totalSyntheticRows).toBeGreaterThan(0);

    // First cleanup
    const clean1 = await runSingle(runId, 'ALL', 'cleanup');
    expect(clean1.ok).toBe(true);
    expect(clean1.remainingSyntheticRows).toBe(0);

    // Second cleanup is idempotent
    const clean2 = await runSingle(runId, 'ALL', 'cleanup');
    expect(clean2.ok).toBe(true);
    expect(clean2.remainingSyntheticRows).toBe(0);

    const afterStatus = await callProbe({ action: 'status', runId }, makeOwnerCtx(nowSec));
    expect(afterStatus.totalSyntheticRows).toBe(0);
    expect(countAllRows(sqlite, PRODUCTION_TABLE_NAMES).total).toBe(0);

    // Ensure no stg:* backup keys remain for runId
    const remainingStgKeys = Array.from(kvStore.__rawStore.keys()).filter((k) =>
      k.includes(runId)
    );
    expect(remainingStgKeys).toEqual([]);
  });

  // ==========================================================================
  // Phase 1.8.5.1.23.7 — Security Corrections & Reliability Hardening Tests
  // ==========================================================================

  it('19. P0-1: concurrent batch challenge with duplicate & invalid slots still lets strictly maxUses valid unique slots succeed', async () => {
    const runId = 'stg_p01_batch_cap';
    const ctx = makeOwnerCtx(nowSec);
    await runSingle(runId, 'P2', 'seed', { probeAction: 'seed' });

    const maxUses = 5;
    const batch = await callProbe(
      {
        action: 'issueBatchChallenge',
        runId,
        probe: 'P2',
        targetAction: 'runConcurrentStep',
        targetProbeAction: 'attempt',
        maxUses,
      },
      ctx
    );

    // Fire duplicate slots (0, 0, 1, 1), out-of-range slots (-1, 5, 19), plus all 5 valid unique slots [0..4] concurrently
    const attemptedSlots = [0, 0, -1, 1, 1, 5, 2, 19, 3, 4, 2];
    const settled = await Promise.allSettled(
      attemptedSlots.map((slot) =>
        callProbe(
          {
            action: 'runConcurrentStep',
            runId,
            probe: 'P2',
            probeAction: 'attempt',
            challenge: batch.challenge,
            workerSlot: slot,
          },
          ctx
        )
      )
    );

    const fulfilled = settled.filter(
      (s): s is PromiseFulfilledResult<any> => s.status === 'fulfilled'
    );
    const rejected = settled.filter((s): s is PromiseRejectedResult => s.status === 'rejected');

    expect(fulfilled.length).toBe(maxUses);
    const succeededSlots = fulfilled.map((f) => f.value.workerSlot).sort((a, b) => a - b);
    expect(succeededSlots).toEqual([0, 1, 2, 3, 4]);
    expect(rejected.length).toBe(attemptedSlots.length - maxUses);
    // Exactly 1 CAS winner across the 5 valid slots
    expect(fulfilled.filter((f) => f.value.result.outcome === 'CAS_WON').length).toBe(1);
  });

  it('20. P0-2: exact targetProbeAction binding rejects cross-probeAction & cross-probe reuse WITHOUT consuming valid challenge', async () => {
    const runId = 'stg_p02_action_bind';
    const ctx = makeOwnerCtx(nowSec);

    // Single-use challenge bound strictly to P6:p6b_rsa2048
    const single = await callProbe(
      {
        action: 'issueChallenge',
        runId,
        probe: 'P6',
        targetAction: 'runStep',
        targetProbeAction: 'p6b_rsa2048',
      },
      ctx
    );
    expect(single.targetProbeAction).toBe('p6b_rsa2048');

    // Cross-probeAction reuse (P6:p6c_ed25519 and P6:p6d_arm_cron) MUST fail
    await expect(
      callProbe(
        {
          action: 'runStep',
          runId,
          probe: 'P6',
          probeAction: 'p6c_ed25519',
          challenge: single.challenge,
        },
        ctx
      )
    ).rejects.toMatchObject({ message: 'CHALLENGE_INVALID_OR_REPLAYED' });

    await expect(
      callProbe(
        {
          action: 'runStep',
          runId,
          probe: 'P6',
          probeAction: 'p6d_arm_cron',
          challenge: single.challenge,
        },
        ctx
      )
    ).rejects.toMatchObject({ message: 'CHALLENGE_INVALID_OR_REPLAYED' });

    // Cross-probe reuse MUST fail
    await expect(
      callProbe(
        {
          action: 'runStep',
          runId,
          probe: 'P1',
          probeAction: 'run',
          challenge: single.challenge,
        },
        ctx
      )
    ).rejects.toMatchObject({ message: 'CHALLENGE_INVALID_OR_REPLAYED' });

    // Original bound action MUST STILL SUCCEED (rejected calls did not consume the challenge)
    const okSingle = await callProbe(
      {
        action: 'runStep',
        runId,
        probe: 'P6',
        probeAction: 'p6b_rsa2048',
        challenge: single.challenge,
      },
      ctx
    );
    expect(okSingle.ok).toBe(true);
    expect(okSingle.result.passed).toBe(true);

    // Batch challenge bound strictly to P6:p6e_write rejects P6:p6e_hot_update WITHOUT burning capacity
    await runSingle(runId, 'P6', 'seed', { probeAction: 'p6e_seed_hot' });
    const batch = await callProbe(
      {
        action: 'issueBatchChallenge',
        runId,
        probe: 'P6',
        targetAction: 'runConcurrentStep',
        targetProbeAction: 'p6e_write',
        maxUses: 2,
      },
      ctx
    );

    await expect(
      callProbe(
        {
          action: 'runConcurrentStep',
          runId,
          probe: 'P6',
          probeAction: 'p6e_hot_update',
          challenge: batch.challenge,
          workerSlot: 0,
        },
        ctx
      )
    ).rejects.toMatchObject({ message: 'BATCH_CHALLENGE_EXHAUSTED_OR_INVALID' });

    // Both valid slots for bound p6e_write still succeed
    const w0 = await callProbe(
      {
        action: 'runConcurrentStep',
        runId,
        probe: 'P6',
        probeAction: 'p6e_write',
        challenge: batch.challenge,
        workerSlot: 0,
      },
      ctx
    );
    const w1 = await callProbe(
      {
        action: 'runConcurrentStep',
        runId,
        probe: 'P6',
        probeAction: 'p6e_write',
        challenge: batch.challenge,
        workerSlot: 1,
      },
      ctx
    );
    expect(w0.ok).toBe(true);
    expect(w1.ok).toBe(true);
    expect(w1.batchReceipt.usesRemaining).toBe(0);
  });

  it('21. P0-3a: concurrency telemetry never inflates zero-ms or touching serial intervals and keeps clock domains separate', () => {
    // 10 serial zero-ms calls at same timestamp -> NOT concurrent
    const zeroSerial = Array.from({ length: 10 }, () => ({
      startedAtMs: 1700000000000,
      finishedAtMs: 1700000000000,
      isolateInstanceId: 'iso_1',
    }));
    const guardZero = analyzeConcurrencyIntervals(zeroSerial);
    expect(guardZero.zeroDurationIntervalCount).toBe(10);
    expect(guardZero.maxConcurrentInFlight).toBe(1);
    expect(guardZero.strictOverlapPairCount).toBe(0);
    expect(guardZero.provenConcurrent).toBe(false);

    // Back-to-back touching serial intervals [10, 15) and [15, 20) -> NOT concurrent
    const touching = [
      { startedAtMs: 10, finishedAtMs: 15, isolateInstanceId: 'iso_1' },
      { startedAtMs: 15, finishedAtMs: 20, isolateInstanceId: 'iso_1' },
    ];
    const guardTouching = analyzeConcurrencyIntervals(touching);
    expect(guardTouching.maxConcurrentInFlight).toBe(1);
    expect(guardTouching.strictOverlapPairCount).toBe(0);
    expect(guardTouching.provenConcurrent).toBe(false);

    // Real overlapping intervals [10, 25) and [15, 30) -> concurrent
    const realOverlap = [
      { startedAtMs: 10, finishedAtMs: 25, isolateInstanceId: 'iso_a' },
      { startedAtMs: 15, finishedAtMs: 30, isolateInstanceId: 'iso_b' },
    ];
    const guardOverlap = analyzeConcurrencyIntervals(realOverlap);
    expect(guardOverlap.maxConcurrentInFlight).toBe(2);
    expect(guardOverlap.strictOverlapPairCount).toBe(1);
    expect(guardOverlap.provenConcurrent).toBe(true);
    expect(guardOverlap.clockDomainsSeparated).toBe(true);
  });

  it('22. P0-3b: real OS worker_threads execute actual production runProbeP2, runProbeP6, and adminSyntheticProbes handler over WAL SQLite (local-only, NOT cloud concurrency proof)', async () => {
    const workerScript = path.resolve('tgcloud/tests/workers/probeConcurrencyWorker.mjs');
    sqlite.pragma('journal_mode = WAL');
    sqlite.pragma('busy_timeout = 5000');

    async function spawnConcurrentWorkers(configs: Array<Record<string, unknown>>) {
      const barrierBuf = new SharedArrayBuffer(8);
      const workerCount = configs.length;
      return Promise.all(
        configs.map(
          (cfg) =>
            new Promise<any>((resolve, reject) => {
              const w = new Worker(workerScript, {
                execArgv: ['--experimental-transform-types', '--no-warnings'],
                workerData: { ...cfg, dbPath, barrierBuf, workerCount },
              });
              w.once('message', resolve);
              w.once('error', reject);
            })
        )
      );
    }

    // 22a. 8 real OS threads executing ACTUAL runProbeP2() on the shared WAL SQLite file
    const p2RunId = 'stg_os_threads_p2';
    await runSingle(p2RunId, 'P2', 'seed', { probeAction: 'seed' });
    const p2Results = await spawnConcurrentWorkers(
      Array.from({ length: 8 }, (_, workerSlot) => ({
        mode: 'p2_cas',
        runId: p2RunId,
        workerSlot,
        holdMs: 30,
      }))
    );
    expect(p2Results.filter((r) => r.outcome === 'CAS_WON').length).toBe(1);
    expect(p2Results.filter((r) => r.outcome === 'CAS_LOST').length).toBe(7);
    for (const r of p2Results) {
      expect(Number.isFinite(r.monotonicStartMs)).toBe(true);
      expect(Number.isFinite(r.monotonicEndMs)).toBe(true);
      expect(r.clockSource).toBe('performance.now');
      expect(Number.isFinite(r.dbExecMs) && r.dbExecMs >= 0).toBe(true);
      expect(Number.isFinite(r.durationMs) && r.durationMs >= 0).toBe(true);
    }
    const p2Overlap = analyzeBackendConcurrencyIntervals(p2Results);
    expect(p2Overlap.provenConcurrent).toBe(true);
    expect(p2Overlap.maxConcurrentInFlight).toBeGreaterThanOrEqual(2);
    expect(p2Overlap.strictOverlapPairCount).toBeGreaterThan(0);

    // 22b. 12 real OS threads executing ACTUAL runProbeP6(p6e_hot_update) on the shared WAL SQLite file
    const p6eRunId = 'stg_os_threads_p6e';
    await runSingle(p6eRunId, 'P6', 'seed', { probeAction: 'p6e_seed_hot' });
    const p6eResults = await spawnConcurrentWorkers(
      Array.from({ length: 12 }, (_, workerSlot) => ({
        mode: 'p6e_hot',
        runId: p6eRunId,
        workerSlot,
        holdMs: 30,
      }))
    );
    expect(p6eResults.filter((r) => r.outcome === 'OK').length).toBe(12);
    for (const r of p6eResults) {
      expect(Number.isFinite(r.monotonicStartMs)).toBe(true);
      expect(Number.isFinite(r.monotonicEndMs)).toBe(true);
      expect(r.clockSource).toBe('performance.now');
      expect(Number.isFinite(r.dbExecMs) && r.dbExecMs >= 0).toBe(true);
      expect(Number.isFinite(r.durationMs) && r.durationMs >= 0).toBe(true);
    }
    const hotRow = sqlite
      .prepare(`SELECT counter, version FROM stg_probe_cas WHERE id = ?`)
      .get(`${p6eRunId}:p6e:hot_row`) as { counter: number; version: number };
    expect(hotRow.counter).toBe(12);
    expect(hotRow.version).toBe(13);
    const p6eOverlap = analyzeBackendConcurrencyIntervals(p6eResults);
    expect(p6eOverlap.provenConcurrent).toBe(true);
    expect(p6eOverlap.maxConcurrentInFlight).toBeGreaterThanOrEqual(2);

    // 22c. 10 real OS threads executing ACTUAL createAdminSyntheticProbesHandler() for batch P2 CAS
    // (maxUses = 6, with duplicate slots [0, 2] and out-of-range slots [6, -1])
    const batchRunId = 'stg_os_threads_batch';
    const ctx = makeOwnerCtx(nowSec);
    await runSingle(batchRunId, 'P2', 'seed', { probeAction: 'seed' });
    const batch = await callProbe(
      {
        action: 'issueBatchChallenge',
        runId: batchRunId,
        probe: 'P2',
        targetAction: 'runConcurrentStep',
        targetProbeAction: 'attempt',
        maxUses: 6,
      },
      ctx
    );
    const threadSlots = [0, 0, 1, 2, 2, 3, 4, 5, 6, -1];
    const batchResults = await spawnConcurrentWorkers(
      threadSlots.map((workerSlot) => ({
        mode: 'handler_batch_p2',
        runId: batchRunId,
        workerSlot,
        probe: 'P2',
        probeAction: 'attempt',
        ownerTelegramId: OWNER_ID,
        batchChallenge: batch.challenge,
        nowSec,
        holdMs: 25,
      }))
    );
    const claimed = batchResults.filter((r) => r.claimed);
    const claimedSlots = claimed.map((r) => r.workerSlot).sort((a, b) => a - b);
    expect(claimedSlots).toEqual([0, 1, 2, 3, 4, 5]);
    expect(claimed.filter((r) => r.outcome === 'CAS_WON').length).toBe(1);
    expect(claimed.filter((r) => r.outcome === 'CAS_LOST').length).toBe(5);
    const remainingRow = sqlite
      .prepare(`SELECT uses_remaining FROM stg_probe_control WHERE kind = 'batch_challenge' AND item_key = ?`)
      .get(`P2:runConcurrentStep:attempt:${batch.challenge}`) as { uses_remaining: number };
    expect(remainingRow.uses_remaining).toBe(0);
    expect(analyzeBackendConcurrencyIntervals(batchResults).provenConcurrent).toBe(true);
  });

  it('23. P1-4: SDK compatibility static checks verify strict subpaths, no query-builder sql expressions, no kv.del alias on kvStore, and cloud execution disabled', () => {
    // 1. Manifest explicitly disables cloud execution & records official @tgcloud/cli@0.3.0 classifications
    expect(SDK_COMPATIBILITY_MANIFEST.cloudExecutionEnabled).toBe(false);
    expect(SDK_COMPATIBILITY_MANIFEST.localTgcloudCliInstalled).toBe(false);
    expect(SDK_COMPATIBILITY_MANIFEST.cloudRuntimeVerified).toBe(false);
    expect(SDK_COMPATIBILITY_MANIFEST.officialReferencePackage).toBe('@tgcloud/cli@0.3.0');
    expect(SDK_COMPATIBILITY_MANIFEST.surfaces['sdk:kv.delete']).toBe('DOCUMENTED_OFFICIAL');
    expect(SDK_COMPATIBILITY_MANIFEST.surfaces['sdk:kv.del']).toBe('NOT_SUPPORTED');
    expect(SDK_COMPATIBILITY_MANIFEST.surfaces['sdk/db:sql.raw']).toBe('DOCUMENTED_OFFICIAL');
    expect(SDK_COMPATIBILITY_MANIFEST.surfaces['sdk/tasks:tasks.enqueue']).toBe('DOCUMENTED_OFFICIAL');
    expect(SDK_COMPATIBILITY_MANIFEST.surfaces['sdk/fetch:fetch']).toBe('DOCUMENTED_OFFICIAL');
    expect(SDK_COMPATIBILITY_MANIFEST.surfaces['sdk/fetch:redirect_option']).toBe('UNVERIFIED_CLOUD');
    expect(SDK_COMPATIBILITY_MANIFEST.surfaces['sdk/db:db.execute']).toBe('UNVERIFIED_CLOUD');

    // 2. createStrictDocumentedKvStore exposes ONLY kv.delete (no concealing kv.del alias)
    expect(typeof kvStore.delete).toBe('function');
    expect((kvStore as unknown as Record<string, unknown>).del).toBeUndefined();

    // 3. Static scan of probe/endpoint/task files: zero `tasks` imported from bare `'sdk'`, zero `sql` inside `.set()` or `.where(and(...))`
    const probeFiles = [
      path.resolve('tgcloud/endpoints/adminSyntheticProbes.js'),
      path.resolve('tgcloud/tasks/probeP6AsyncTask.js'),
      path.resolve('tgcloud/tasks/probeP6CronTick.js'),
      path.resolve('tgcloud/lib/probes/probeP1Transactions.js'),
      path.resolve('tgcloud/lib/probes/probeP2CasConcurrency.js'),
      path.resolve('tgcloud/lib/probes/probeP3PartialUnique.js'),
      path.resolve('tgcloud/lib/probes/probeP4UpsertReturning.js'),
      path.resolve('tgcloud/lib/probes/probeP5FencingPolicies.js'),
      path.resolve('tgcloud/lib/probes/probeP6RuntimeCryptoCron.js'),
      path.resolve('tgcloud/lib/probes/probeBackupExportDesign.js'),
    ];
    for (const filePath of probeFiles) {
      const src = fs.readFileSync(filePath, 'utf8');
      expect(src, `tasks must not be imported from bare 'sdk' in ${filePath}`).not.toMatch(
        /import\s*\{[^}]*\btasks\b[^}]*\}\s*from\s*['"]sdk['"]/
      );
      expect(src, `sql expression inside .set({...}) forbidden in ${filePath}`).not.toMatch(
        /\.set\(\s*\{[\s\S]{0,400}\bsql`/
      );
    }

    // 4. Separate strict subpath stub files exist
    for (const stubFile of ['sdk.ts', 'sdkDb.ts', 'sdkTasks.ts', 'sdkFetch.ts']) {
      expect(fs.existsSync(path.resolve('tgcloud/testing/sdkStubs', stubFile))).toBe(true);
    }
  });

  it('24. P1-5: simulated crash after partial chunk insert BEFORE checkpoint persistence recovers idempotently with zero duplicate-key error or data loss', async () => {
    const runId = 'stg_p15_crash_recovery';
    const ctx = makeOwnerCtx(nowSec);

    // Seed, export all chunks, and verify_archive
    const seeded = await runSingle(runId, 'BACKUP', 'backup_seed', {
      params: { parentCount: 4, childrenPerParent: 2, rowsPerChunk: 2 },
    });
    const originalDigest = seeded.result.summary.snapshotSha256;

    let done = false;
    while (!done) {
      const exp = await runSingle(runId, 'BACKUP', 'export_step', {
        params: { maxChunksPerStep: 2 },
      });
      done = Boolean(exp.result.done);
    }
    const verified = await runSingle(runId, 'BACKUP', 'verify_archive');
    expect(verified.result.passed).toBe(true);

    // Build a crashing DB proxy that fails right AFTER the first restored chunk insert into stg_backup_parents
    // and BEFORE writeCheckpoint persists the advanced restore cursor.
    const realDb = createTgcloudSqliteClient(sqlite);
    let parentChunkInserted = false;
    let simulatedCrashThrown = false;
    const crashingDb = new Proxy(realDb, {
      get(target, prop, receiver) {
        if (prop === 'insert') {
          return (table: any) => {
            const builder = target.insert(table);
            if (table?.__tableName === 'stg_backup_parents') {
              parentChunkInserted = true;
            }
            if (
              table?.__tableName === 'stg_probe_control' &&
              parentChunkInserted &&
              !simulatedCrashThrown
            ) {
              return {
                values(vals: any) {
                  if (vals && vals.kind === 'backup_checkpoint' && vals.itemKey === 'restore') {
                    simulatedCrashThrown = true;
                    throw new Error('SIMULATED_CRASH_BEFORE_RESTORE_CHECKPOINT');
                  }
                  return builder.values(vals);
                },
              };
            }
            return builder;
          };
        }
        return Reflect.get(target, prop, receiver);
      },
    });

    const crashingHandler = createAdminSyntheticProbesHandler({
      db: crashingDb,
      kv: kvStore,
      nowClock: () => ({ ms: nowSec * 1000, sec: nowSec, iso: new Date(nowSec * 1000).toISOString() }),
    }) as (payload: Record<string, unknown>, ctx: unknown) => Promise<any>;

    const crashCh = await callProbe(
      {
        action: 'issueChallenge',
        runId,
        probe: 'BACKUP',
        targetAction: 'restore_step',
        targetProbeAction: 'restore_step',
      },
      ctx
    );

    await expect(
      crashingHandler(
        {
          action: 'restore_step',
          runId,
          probe: 'BACKUP',
          challenge: crashCh.challenge,
          params: { maxChunksPerStep: 2 },
        },
        ctx
      )
    ).rejects.toThrow(/SIMULATED_CRASH_BEFORE_RESTORE_CHECKPOINT/);

    expect(parentChunkInserted).toBe(true);
    expect(simulatedCrashThrown).toBe(true);

    // Verify partial rows from chunk 0 ARE already in stg_backup_parents while checkpoint cursor is still 0
    const parentsMidCrash = sqlite
      .prepare(`SELECT COUNT(*) AS cnt FROM stg_backup_parents WHERE run_id = ?`)
      .get(runId) as { cnt: number };
    expect(parentsMidCrash.cnt).toBeGreaterThan(0);

    // Resume restore_step normally: MUST NOT throw UNIQUE/PK collision and MUST NOT re-wipe data!
    let restoreDone = false;
    let steps = 0;
    while (!restoreDone && steps < 20) {
      const res = await runSingle(runId, 'BACKUP', 'restore_step', {
        params: { maxChunksPerStep: 2 },
      });
      expect(res.result.passed).toBe(true);
      restoreDone = Boolean(res.result.done);
      steps += 1;
    }
    expect(restoreDone).toBe(true);

    // Verify 100% data integrity and exact snapshot digest match
    const integrity = await runSingle(runId, 'BACKUP', 'verify_integrity');
    expect(integrity.result.passed).toBe(true);
    expect(integrity.result.digestMatched).toBe(true);
    expect(integrity.result.countsMatched).toBe(true);
    expect(originalDigest).toMatch(/^[0-9a-f]{64}$/);
  });

  it('25. P1-6 & P1-7: tamper_tests proves real AES-GCM AAD cryptographic rejection path and explicit synthetic-only key custody labeling', async () => {
    const runId = 'stg_p16_aad_custody';
    const seeded = await runSingle(runId, 'BACKUP', 'backup_seed', {
      params: { parentCount: 2, childrenPerParent: 1, rowsPerChunk: 2 },
    });
    expect(seeded.result.keyCustodyMode).toBe(SYNTHETIC_KEY_CUSTODY_MODE);

    const rawKeys = JSON.parse(String(await kvStore.get(`stg:backup:${runId}:ephemeral_keys`)));
    expect(rawKeys.keyCustodyMode).toBe('SYNTHETIC_ONLY_NOT_FOR_COMMERCIAL_BACKUP');
    expect(rawKeys.commercialBackupProhibited).toBe(true);

    let done = false;
    while (!done) {
      const exp = await runSingle(runId, 'BACKUP', 'export_step', {
        params: { maxChunksPerStep: 4 },
      });
      expect(exp.result.keyCustodyMode).toBe('SYNTHETIC_ONLY_NOT_FOR_COMMERCIAL_BACKUP');
      done = Boolean(exp.result.done);
    }

    const ver = await runSingle(runId, 'BACKUP', 'verify_archive');
    expect(ver.result.passed).toBe(true);
    expect(ver.result.keyCustodyMode).toBe('SYNTHETIC_ONLY_NOT_FOR_COMMERCIAL_BACKUP');

    const tamper = await runSingle(runId, 'BACKUP', 'runStep', { probeAction: 'tamper_tests' });
    expect(tamper.result.passed).toBe(true);
    expect(tamper.result.checks.aadSwapRejected).toBe(true);
    expect(tamper.result.aadCryptographicFailurePath).toBe('AES_GCM_TAG_REJECTED');
  });

  it('26. P2-8: injected db/kv/tasks/fetch dependencies propagate into all probes without touching active global runtime', async () => {
    const isolatedDbPath = path.join(tmpDir, 'isolated-injected.sqlite');
    const isolatedSqlite = new Database(isolatedDbPath);
    try {
      const isolatedDb = createTgcloudSqliteClient(isolatedSqlite);
      isolatedDb.applySchema(
        [...PRODUCTION_TABLES, ...SYNTHETIC_PROBE_TABLES],
        [...SCHEMA_FOREIGN_KEYS, ...SYNTHETIC_FOREIGN_KEYS]
      );
      const isolatedKv = createStrictDocumentedKvStore();
      const isolatedTasks: Array<{ taskName: string; payload: unknown }> = [];
      const isolatedHandler = createAdminSyntheticProbesHandler({
        db: isolatedDb,
        kv: isolatedKv,
        tasks: {
          enqueue: async (taskName: string, payload: unknown) => {
            isolatedTasks.push({ taskName, payload });
            return { ok: true };
          },
        },
        nowClock: () => ({ ms: nowSec * 1000, sec: nowSec, iso: new Date(nowSec * 1000).toISOString() }),
      }) as (payload: Record<string, unknown>, ctx: unknown) => Promise<any>;

      const ctx = makeOwnerCtx(nowSec);
      const runId = 'stg_p28_injected_only';
      const runInjected = async (probe: string, action: string, probeAction: string) => {
        const ch = await isolatedHandler(
          { action: 'issueChallenge', runId, probe, targetAction: action, targetProbeAction: probeAction },
          ctx
        );
        return isolatedHandler(
          { action, runId, probe, probeAction, challenge: ch.challenge },
          ctx
        );
      };

      const p1 = await runInjected('P1', 'runStep', 'run');
      expect(p1.result.passed).toBe(true);
      const p6d = await runInjected('P6', 'runStep', 'p6d_enqueue_async_task');
      expect(p6d.result.enqueued).toBe(true);
      expect(isolatedTasks.length).toBe(1);

      // Run async task with injected db via handler factory
      const isolatedAsyncTask = createProbeP6AsyncTaskHandler({ db: isolatedDb });
      await isolatedAsyncTask(isolatedTasks[0].payload as Record<string, unknown>);
      const asyncVerify = await isolatedHandler(
        { action: 'verify', runId, probe: 'P6', probeAction: 'p6d_verify_async_task' },
        ctx
      );
      expect(asyncVerify.result.passed).toBe(true);

      // Global runtime DB, KV, and task queue MUST remain completely untouched!
      expect(countAllRows(sqlite, SYNTHETIC_PROBE_TABLE_NAMES).total).toBe(0);
      expect(kvStore.__rawStore.size).toBe(0);
      expect(enqueuedTestTasks.length).toBe(0);
    } finally {
      isolatedSqlite.close();
    }
  });

  it('27. P2-9 & P2-10: purges expired worker_slot rows, cleans single-probe control rows, and deletes >32 backup chunks even with missing meta', async () => {
    // 27a. Expired worker_slot purge
    let simSec = nowSec;
    const clocked = createAdminSyntheticProbesHandler({
      nowClock: () => ({ ms: simSec * 1000, sec: simSec, iso: new Date(simSec * 1000).toISOString() }),
    }) as (payload: Record<string, unknown>, ctx: unknown) => Promise<any>;

    const runA = 'stg_p29_slot_purge';
    await runSingle(runA, 'P2', 'seed', { probeAction: 'seed' });
    const batch = await clocked(
      {
        action: 'issueBatchChallenge',
        runId: runA,
        probe: 'P2',
        targetAction: 'runConcurrentStep',
        targetProbeAction: 'attempt',
        maxUses: 2,
        ttlSeconds: 10,
      },
      makeOwnerCtx(simSec)
    );
    await clocked(
      {
        action: 'runConcurrentStep',
        runId: runA,
        probe: 'P2',
        probeAction: 'attempt',
        challenge: batch.challenge,
        workerSlot: 0,
      },
      makeOwnerCtx(simSec)
    );
    const beforeSlots = sqlite
      .prepare(`SELECT COUNT(*) AS cnt FROM stg_probe_control WHERE run_id = ? AND kind = 'worker_slot'`)
      .get(runA) as { cnt: number };
    expect(beforeSlots.cnt).toBe(1);

    // Advance past TTL and issue another challenge to trigger purgeExpiredChallenges
    simSec += 20;
    await clocked(
      {
        action: 'issueChallenge',
        runId: 'stg_trigger_purge',
        probe: 'P1',
        targetAction: 'runStep',
        targetProbeAction: 'run',
      },
      makeOwnerCtx(simSec)
    );
    const afterSlots = sqlite
      .prepare(`SELECT COUNT(*) AS cnt FROM stg_probe_control WHERE run_id = ? AND kind IN ('batch_challenge', 'worker_slot')`)
      .get(runA) as { cnt: number };
    expect(afterSlots.cnt).toBe(0);

    // 27b. Single-probe cleanup removes stg_probe_control rows scoped strictly to (run_id, probe = 'P1')
    const runB = 'stg_p210_single_clean';
    await runSingle(runB, 'P1', 'runStep', { probeAction: 'run' });
    await runSingle(runB, 'P2', 'seed', { probeAction: 'seed' });
    // Issue an extra unused challenge for P1 to confirm single-probe cleanup clears it
    await callProbe(
      {
        action: 'issueChallenge',
        runId: runB,
        probe: 'P1',
        targetAction: 'runStep',
        targetProbeAction: 'run',
      },
      makeOwnerCtx(nowSec)
    );
    // MUST prove matching P1 control rows EXIST before cleanup (prevents false-green queries)
    const beforeP1Control = sqlite
      .prepare(
        `SELECT COUNT(*) AS cnt FROM stg_probe_control WHERE run_id = ? AND probe = 'P1' AND kind IN ('run_summary', 'challenge', 'batch_challenge', 'worker_slot')`
      )
      .get(runB) as { cnt: number };
    expect(beforeP1Control.cnt).toBeGreaterThanOrEqual(2);
    const beforeP1Challenges = sqlite
      .prepare(
        `SELECT COUNT(*) AS cnt FROM stg_probe_control WHERE run_id = ? AND probe = 'P1' AND kind = 'challenge'`
      )
      .get(runB) as { cnt: number };
    expect(beforeP1Challenges.cnt).toBe(1);

    const cleanP1 = await runSingle(runB, 'P1', 'cleanup');
    expect(cleanP1.ok).toBe(true);

    const remainingP1Control = sqlite
      .prepare(
        `SELECT COUNT(*) AS cnt FROM stg_probe_control WHERE run_id = ? AND probe = 'P1'`
      )
      .get(runB) as { cnt: number };
    expect(remainingP1Control.cnt).toBe(0);

    // P2 rows (both cas table AND stg_probe_control summary) for same runId remain untouched
    const remainingP2 = sqlite
      .prepare(`SELECT COUNT(*) AS cnt FROM stg_probe_cas WHERE run_id = ?`)
      .get(runB) as { cnt: number };
    expect(remainingP2.cnt).toBe(1);
    const remainingP2Control = sqlite
      .prepare(`SELECT COUNT(*) AS cnt FROM stg_probe_control WHERE run_id = ? AND probe = 'P2'`)
      .get(runB) as { cnt: number };
    expect(remainingP2Control.cnt).toBeGreaterThanOrEqual(1);

    // 27c. >32 backup chunks cleaned completely even when meta & manifest are missing
    const runC = 'stg_p210_many_chunks';
    for (let i = 0; i < 42; i += 1) {
      await kvStore.set(`stg:backup:${runC}:chunk:${i}`, `{"chunk":${i}}`);
    }
    await kvStore.set(`stg:backup:${runC}:ephemeral_keys`, '{}');
    const cleanBackup = await runSingle(runC, 'BACKUP', 'cleanup');
    expect(cleanBackup.ok).toBe(true);
    expect(cleanBackup.cleanedProbes.BACKUP.deletedChunks).toBe(42);
    const leftover = Array.from(kvStore.__rawStore.keys()).filter((k) => k.includes(runC));
    expect(leftover).toEqual([]);
  });

  it('28. P2-11: SSRF guard rejects IPv4/IPv6 private/mapped/ULA/link-local/reserved/credentials/local hosts and P6A rejects redirects', async () => {
    const blockedUrls = [
      'http://polygon-rpc.com',
      'https://127.0.0.1',
      'https://127.0.0.2',
      'https://0.0.0.0',
      'https://10.0.0.1',
      'https://100.64.0.1',
      'https://169.254.169.254/latest/meta-data',
      'https://172.16.0.1',
      'https://192.168.1.1',
      'https://192.0.2.1',
      'https://198.18.0.1',
      'https://224.0.0.1',
      'https://[::1]',
      'https://[::ffff:127.0.0.1]',
      'https://[::ffff:10.0.0.1]',
      'https://[::ffff:7f00:1]',
      // IPv4-translated IPv6 (::ffff:0:0:0/96, RFC 2765)
      'https://[::ffff:0:127.0.0.1]',
      'https://[::ffff:0:10.0.0.1]',
      'https://[::ffff:0:7f00:1]',
      'https://[::ffff:0:169.254.169.254]',
      'https://[::ffff:0:1.1.1.1]',
      'https://[fc00::1]',
      'https://[fd12:3456::1]',
      'https://[fe80::1]',
      // Well-known NAT64 with private IPv4 (64:ff9b::/96)
      'https://[64:ff9b::127.0.0.1]',
      'https://[64:ff9b::10.0.0.1]',
      // RFC 8215 local-use NAT64 (64:ff9b:1::/48) rejected unconditionally even with public IPv4
      'https://[64:ff9b:1::1]',
      'https://[64:ff9b:1::1.1.1.1]',
      'https://[64:ff9b:1:2::8.8.8.8]',
      'https://user:pass@polygon-rpc.com',
      'https://intranet',
      'https://metadata.local',
      'https://db.internal',
    ];
    for (const url of blockedUrls) {
      expect(() => assertSafeHttpsExternalUrl(url), `must block ${url}`).toThrow(
        /STAGING_GUARD_REJECTED/
      );
    }

    // Valid public HTTPS host & neighboring valid IPv6 ranges pass
    expect(assertSafeHttpsExternalUrl('https://polygon-rpc.com')).toBe('https://polygon-rpc.com/');
    const allowedIpv6Urls = [
      'https://[2606:4700:4700::1111]/',
      'https://[2001:4860:4860::8888]/',
      'https://[2001:db9::1]/', // neighbors 2001:db8::/32 documentation
      'https://[2001:1::1]/', // neighbors 2001:0000::/32 Teredo
      'https://[2003::1]/', // neighbors 2002::/16 6to4
      'https://[fbff::1]/', // neighbors fc00::/7 ULA
      'https://[fe7f::1]/', // neighbors fe80::/10 link-local
      'https://[64:ff9b::1.1.1.1]/', // RFC 6052 well-known NAT64 with public IPv4
      'https://[64:ff9b:2::1]/', // neighbors 64:ff9b:1::/48 local-use NAT64
      'https://[::ffff:1.1.1.1]/', // IPv4-mapped with public IPv4
    ];
    for (const url of allowedIpv6Urls) {
      expect(() => assertSafeHttpsExternalUrl(url), `must allow neighboring valid ${url}`).not.toThrow();
    }

    // P6A itself is hard-disabled for security (zero outbound fetch calls possible)
    let p6aFetchCalls = 0;
    setActiveTestSdkFetchHandler(async () => {
      p6aFetchCalls += 1;
      return { ok: false, status: 302, text: async () => '' };
    });
    await expect(
      runSingle('stg_p211_redir', 'P6', 'runStep', {
        probeAction: 'p6a_polygon_rpc',
        params: { rpcUrl: 'https://polygon-rpc.com' },
      })
    ).rejects.toMatchObject({
      message: 'P6A_OUTBOUND_FETCH_DISABLED',
      parameters: {
        passed: false,
        status: 'DISABLED_SECURITY_BLOCK',
        error: 'P6A_OUTBOUND_FETCH_DISABLED',
      },
    });
    expect(p6aFetchCalls).toBe(0);
  });

  it('29. P2-12, P2-13 & P2-14: armed-only cron tick, strict UNIQUE identifier match, and bounded SQL COUNT(*) in status', async () => {
    // P2-12: Disarmed cron MUST fail closed even when payload.runId is supplied
    const disarmedBypass = await probeP6CronTick({ runId: 'stg_bypass_attempt' });
    expect(disarmedBypass.skipped).toBe(true);
    expect(disarmedBypass.reason).toBe('CRON_DISARMED_NO_ACTIVE_SYNTHETIC_RUN');
    expect(countAllRows(sqlite, SYNTHETIC_PROBE_TABLE_NAMES).total).toBe(0);

    // Armed for runA -> calling with mismatched runB MUST fail closed with zero DB writes
    const runA = 'stg_p212_armed_a';
    await runSingle(runA, 'P6', 'runStep', { probeAction: 'p6d_arm_cron' });
    const mismatched = await probeP6CronTick({ runId: 'stg_p212_armed_b' });
    expect(mismatched.skipped).toBe(true);
    expect(mismatched.reason).toBe('CRON_RUN_ID_MISMATCH');

    // Matching armed runId succeeds
    const matched = await probeP6CronTick({ runId: runA });
    expect(matched.skipped).toBe(false);
    expect(matched.runId).toBe(runA);
    await runSingle(runA, 'P6', 'runStep', { probeAction: 'p6d_disarm_cron' });

    // P2-13: isSqliteUniqueConstraintError strictly checks expectedIdentifier
    const uniqueErr = new Error('UNIQUE constraint failed: stg_probe_events.run_id, stg_probe_events.step_key');
    expect(isSqliteUniqueConstraintError(uniqueErr)).toBe(true);
    expect(isSqliteUniqueConstraintError(uniqueErr, 'step_key')).toBe(true);
    expect(isSqliteUniqueConstraintError(uniqueErr, 'unrelated_column')).toBe(false);

    // P2-14: status uses bounded SQL COUNT(*) via db.all, never full-table db.select() scans
    const realDb = createTgcloudSqliteClient(sqlite);
    let selectCallsDuringStatus = 0;
    let countSqlCallsDuringStatus = 0;
    const countingDb = new Proxy(realDb, {
      get(target, prop, receiver) {
        if (prop === 'select') {
          return (...args: any[]) => {
            selectCallsDuringStatus += 1;
            return (target.select as any)(...args);
          };
        }
        if (prop === 'all') {
          return (query: any) => {
            countSqlCallsDuringStatus += 1;
            return target.all(query);
          };
        }
        return Reflect.get(target, prop, receiver);
      },
    });
    const statusHandler = createAdminSyntheticProbesHandler({
      db: countingDb,
      kv: kvStore,
      nowClock: () => ({ ms: nowSec * 1000, sec: nowSec, iso: new Date(nowSec * 1000).toISOString() }),
    }) as (payload: Record<string, unknown>, ctx: unknown) => Promise<any>;

    const status = await statusHandler({ action: 'status', runId: runA }, makeOwnerCtx(nowSec));
    expect(status.ok).toBe(true);
    expect(selectCallsDuringStatus).toBe(0);
    expect(countSqlCallsDuringStatus).toBe(SYNTHETIC_PROBE_TABLE_NAMES.length);
  });

  it('30. Phase 1.8.5.1.23.9 P0: real runProbeP2() and runProbeP6() outputs emit finite monotonic telemetry, reject NaN/undefined durations, and label fallback clocks explicitly', async () => {
    // 30a. Canonical nowMonotonicSample() shape and strict roundDurationMs() rejection of NaN/undefined
    const sample = nowMonotonicSample();
    expect(typeof sample.ms).toBe('number');
    expect(Number.isFinite(sample.ms)).toBe(true);
    expect(sample.clockSource).toBe('performance.now');
    expect(() => roundDurationMs(undefined as unknown as number)).toThrow(RangeError);
    expect(() => roundDurationMs(Number.NaN)).toThrow(RangeError);
    expect(() => roundDurationMs(Number.POSITIVE_INFINITY)).toThrow(RangeError);
    expect(roundDurationMs(0)).toBe(0);
    expect(roundDurationMs(-0.5)).toBe(0);
    expect(roundDurationMs(12.3456)).toBe(12.346);

    const db = createTgcloudSqliteClient(sqlite);
    const runId = 'stg_p0_mono_real_01';

    // 30b. Real runProbeP2() win, loss, and error paths
    await runProbeP2({ runId, action: 'seed' }, { db });
    const p2Win = await runProbeP2({ runId, action: 'attempt', workerSlot: 0 }, { db });
    const p2Loss = await runProbeP2({ runId, action: 'attempt', workerSlot: 1 }, { db });
    for (const res of [p2Win, p2Loss]) {
      expect(typeof res.monotonicStartMs).toBe('number');
      expect(Number.isFinite(res.monotonicStartMs)).toBe(true);
      expect(typeof res.monotonicEndMs).toBe('number');
      expect(Number.isFinite(res.monotonicEndMs)).toBe(true);
      expect(res.monotonicEndMs).toBeGreaterThanOrEqual(res.monotonicStartMs as number);
      expect(res.clockSource).toBe('performance.now');
      expect(typeof res.dbExecMs).toBe('number');
      expect(Number.isFinite(res.dbExecMs) && (res.dbExecMs as number) >= 0).toBe(true);
      expect(typeof res.durationMs).toBe('number');
      expect(Number.isFinite(res.durationMs) && (res.durationMs as number) >= 0).toBe(true);
    }

    // Error path of runProbeP2()
    const failingDb = {
      update: () => {
        throw new Error('SQLITE_BUSY: simulated lock');
      },
    };
    const p2Err = await runProbeP2({ runId, action: 'attempt', workerSlot: 2 }, { db: failingDb });
    expect(p2Err.outcome).toBe('SQLITE_BUSY');
    expect(Number.isFinite(p2Err.monotonicStartMs)).toBe(true);
    expect(Number.isFinite(p2Err.monotonicEndMs)).toBe(true);
    expect(p2Err.clockSource).toBe('performance.now');
    expect(Number.isFinite(p2Err.dbExecMs) && (p2Err.dbExecMs as number) >= 0).toBe(true);
    expect(Number.isFinite(p2Err.durationMs) && (p2Err.durationMs as number) >= 0).toBe(true);

    // 30c. Real runProbeP6() outputs: P6A remains disabled with 0 fetch calls; p6e_write & p6e_hot_update emit finite monotonic telemetry
    let spyFetchCalls = 0;
    const p6aBlocked = await runProbeP6(
      { runId, action: 'p6a_polygon_rpc', rpcUrl: 'https://polygon-rpc.com' },
      {
        db,
        kv: kvStore,
        fetch: async () => {
          spyFetchCalls += 1;
          return { ok: true, status: 200, json: async () => ({ result: '0x89' }) };
        },
      }
    );
    expect(p6aBlocked.passed).toBe(false);
    expect(p6aBlocked.status).toBe('DISABLED_SECURITY_BLOCK');
    expect(p6aBlocked.error).toBe('P6A_OUTBOUND_FETCH_DISABLED');
    expect(spyFetchCalls).toBe(0);

    await runProbeP6({ runId, action: 'p6e_seed_hot' }, { db, kv: kvStore });
    const p6eWrite = await runProbeP6({ runId, action: 'p6e_write', workerSlot: 0 }, { db, kv: kvStore });
    const p6eHot = await runProbeP6({ runId, action: 'p6e_hot_update', workerSlot: 0 }, { db, kv: kvStore });
    for (const res of [p6eWrite, p6eHot]) {
      expect(res.passed).toBe(true);
      expect(Number.isFinite(res.monotonicStartMs)).toBe(true);
      expect(Number.isFinite(res.monotonicEndMs)).toBe(true);
      expect(res.monotonicEndMs).toBeGreaterThanOrEqual(res.monotonicStartMs as number);
      expect(res.clockSource).toBe('performance.now');
      expect(Number.isFinite(res.dbExecMs) && (res.dbExecMs as number) >= 0).toBe(true);
      expect(Number.isFinite(res.durationMs) && (res.durationMs as number) >= 0).toBe(true);
    }

    // Same-isolate real probe outputs now qualify for backend_monotonic_single_isolate domain
    const monoAnalysis = analyzeBackendConcurrencyIntervals([
      {
        startedAtMs: p2Win.startedAtMs as number,
        finishedAtMs: p2Win.finishedAtMs as number,
        monotonicStartMs: p2Win.monotonicStartMs as number,
        monotonicEndMs: p2Win.monotonicEndMs as number,
        clockSource: p2Win.clockSource as string,
        isolateInstanceId: p2Win.isolateInstanceId as string,
      },
      {
        startedAtMs: p2Loss.startedAtMs as number,
        finishedAtMs: p2Loss.finishedAtMs as number,
        monotonicStartMs: p2Loss.monotonicStartMs as number,
        monotonicEndMs: p2Loss.monotonicEndMs as number,
        clockSource: p2Loss.clockSource as string,
        isolateInstanceId: p2Loss.isolateInstanceId as string,
      },
    ]);
    expect(monoAnalysis.clockDomain).toBe('backend_monotonic_single_isolate');
    // Serial calls in same isolate MUST NOT claim concurrency
    expect(monoAnalysis.provenConcurrent).toBe(false);

    // 30d. Explicit fallback clock behavior when globalThis.performance is unavailable
    const origPerfDesc = Object.getOwnPropertyDescriptor(globalThis, 'performance');
    Object.defineProperty(globalThis, 'performance', {
      value: undefined,
      configurable: true,
      writable: true,
    });
    try {
      const fallbackSample = nowMonotonicSample();
      expect(fallbackSample.clockSource).toBe('Date.now');
      expect(Number.isFinite(fallbackSample.ms)).toBe(true);

      const p2Fallback = await runProbeP2({ runId, action: 'attempt', workerSlot: 3 }, { db });
      expect(p2Fallback.clockSource).toBe('Date.now');
      expect(Number.isFinite(p2Fallback.monotonicStartMs)).toBe(true);
      expect(Number.isFinite(p2Fallback.monotonicEndMs)).toBe(true);
      expect(Number.isFinite(p2Fallback.dbExecMs) && (p2Fallback.dbExecMs as number) >= 0).toBe(true);
      expect(Number.isFinite(p2Fallback.durationMs) && (p2Fallback.durationMs as number) >= 0).toBe(true);

      const p6eFallback = await runProbeP6({ runId, action: 'p6e_write', workerSlot: 1 }, { db, kv: kvStore });
      expect(p6eFallback.clockSource).toBe('Date.now');
      expect(Number.isFinite(p6eFallback.monotonicStartMs)).toBe(true);
      expect(Number.isFinite(p6eFallback.monotonicEndMs)).toBe(true);
      expect(Number.isFinite(p6eFallback.dbExecMs) && (p6eFallback.dbExecMs as number) >= 0).toBe(true);
      expect(Number.isFinite(p6eFallback.durationMs) && (p6eFallback.durationMs as number) >= 0).toBe(true);
    } finally {
      if (origPerfDesc) {
        Object.defineProperty(globalThis, 'performance', origPerfDesc);
      }
    }
  });

  it('31. Phase 1.8.5.1.23.9 E: backup export_step, verify_archive, and restore_step fail closed on missing/invalid keyCustodyMode or commercialBackupProhibited', async () => {
    const db = createTgcloudSqliteClient(sqlite);

    // Direct unit check on validator
    expect(() =>
      assertSyntheticKeyCustodyMetadata({
        keyCustodyMode: SYNTHETIC_KEY_CUSTODY_MODE,
        commercialBackupProhibited: true,
      })
    ).not.toThrow();
    expect(() => assertSyntheticKeyCustodyMetadata({})).toThrow(/KEY_CUSTODY_MODE_INVALID/);
    expect(() =>
      assertSyntheticKeyCustodyMetadata({
        keyCustodyMode: 'COMMERCIAL_BACKUP',
        commercialBackupProhibited: true,
      })
    ).toThrow(/KEY_CUSTODY_MODE_INVALID/);
    expect(() =>
      assertSyntheticKeyCustodyMetadata({ keyCustodyMode: SYNTHETIC_KEY_CUSTODY_MODE })
    ).toThrow(/COMMERCIAL_BACKUP_PROHIBITION_REQUIRED/);
    expect(() =>
      assertSyntheticKeyCustodyMetadata({
        keyCustodyMode: SYNTHETIC_KEY_CUSTODY_MODE,
        commercialBackupProhibited: false,
      })
    ).toThrow(/COMMERCIAL_BACKUP_PROHIBITION_REQUIRED/);

    const invalidCases: Array<{
      name: string;
      mutate: (obj: Record<string, unknown>) => void;
      expectedErr: RegExp;
    }> = [
      {
        name: 'missing_keyCustodyMode',
        mutate: (obj) => {
          delete obj.keyCustodyMode;
        },
        expectedErr: /KEY_CUSTODY_MODE_INVALID/,
      },
      {
        name: 'incorrect_keyCustodyMode',
        mutate: (obj) => {
          obj.keyCustodyMode = 'COMMERCIAL_PRODUCTION_BACKUP';
        },
        expectedErr: /KEY_CUSTODY_MODE_INVALID/,
      },
      {
        name: 'missing_commercialBackupProhibited',
        mutate: (obj) => {
          delete obj.commercialBackupProhibited;
        },
        expectedErr: /COMMERCIAL_BACKUP_PROHIBITION_REQUIRED/,
      },
      {
        name: 'commercialBackupProhibited_false',
        mutate: (obj) => {
          obj.commercialBackupProhibited = false;
        },
        expectedErr: /COMMERCIAL_BACKUP_PROHIBITION_REQUIRED/,
      },
    ];

    // 31a. All 4 invalid cases MUST fail closed BEFORE export_step exports any chunk
    for (const tc of invalidCases) {
      const runId = `stg_custody_exp_${tc.name.toLowerCase().slice(0, 14)}`;
      await runProbeBackup(
        { runId, action: 'backup_seed', parentCount: 2, childrenPerParent: 1, rowsPerChunk: 2 },
        { db, kv: kvStore }
      );
      const keysKey = `stg:backup:${runId}:ephemeral_keys`;
      const bundle = JSON.parse(String(await kvStore.get(keysKey)));
      tc.mutate(bundle);
      await kvStore.set(keysKey, JSON.stringify(bundle));

      const expRes = await runProbeBackup(
        { runId, action: 'export_step', maxChunksPerStep: 4 },
        { db, kv: kvStore }
      );
      expect(expRes.passed, `export_step must reject ${tc.name}`).toBe(false);
      expect(expRes.exportedThisStep).toBe(0);
      expect(expRes.error?.message).toMatch(tc.expectedErr);
      // Zero chunks written
      expect(await kvStore.get(`stg:backup:${runId}:chunk:0`)).toBeNull();
    }

    // 31b. All 4 invalid cases MUST fail closed in verify_archive AND restore_step (preserving existing data)
    for (const tc of invalidCases) {
      const runId = `stg_custody_res_${tc.name.toLowerCase().slice(0, 14)}`;
      await runProbeBackup(
        { runId, action: 'backup_seed', parentCount: 2, childrenPerParent: 1, rowsPerChunk: 2 },
        { db, kv: kvStore }
      );
      let done = false;
      while (!done) {
        const exp = await runProbeBackup(
          { runId, action: 'export_step', maxChunksPerStep: 4 },
          { db, kv: kvStore }
        );
        expect(exp.passed).toBe(true);
        done = Boolean(exp.done);
      }
      const validVerify = await runProbeBackup({ runId, action: 'verify_archive' }, { db, kv: kvStore });
      expect(validVerify.passed).toBe(true);

      // Corrupt key bundle custody metadata after valid export/verify
      const keysKey = `stg:backup:${runId}:ephemeral_keys`;
      const bundle = JSON.parse(String(await kvStore.get(keysKey)));
      tc.mutate(bundle);
      await kvStore.set(keysKey, JSON.stringify(bundle));

      const verFail = await runProbeBackup({ runId, action: 'verify_archive' }, { db, kv: kvStore });
      expect(verFail.passed, `verify_archive must reject ${tc.name}`).toBe(false);
      expect(verFail.error?.message).toMatch(tc.expectedErr);

      const restoreFail = await runProbeBackup(
        { runId, action: 'restore_step', maxChunksPerStep: 2 },
        { db, kv: kvStore }
      );
      expect(restoreFail.passed, `restore_step must reject ${tc.name}`).toBe(false);
      expect(restoreFail.restored).toBe(false);
      expect(restoreFail.existingDataPreserved).toBe(true);
      expect(restoreFail.error?.message).toMatch(tc.expectedErr);
    }

    // 31c. Valid key bundle + validly re-signed manifest missing/invalid custody fields MUST still fail closed
    const manifestRunId = 'stg_custody_manifest_01';
    await runProbeBackup(
      { runId: manifestRunId, action: 'backup_seed', parentCount: 2, childrenPerParent: 1, rowsPerChunk: 2 },
      { db, kv: kvStore }
    );
    let mDone = false;
    while (!mDone) {
      const exp = await runProbeBackup(
        { runId: manifestRunId, action: 'export_step', maxChunksPerStep: 4 },
        { db, kv: kvStore }
      );
      mDone = Boolean(exp.done);
    }
    const validBundle = JSON.parse(String(await kvStore.get(`stg:backup:${manifestRunId}:ephemeral_keys`)));
    const origManifest = JSON.parse(String(await kvStore.get(`stg:backup:${manifestRunId}:manifest`)));
    const pkcs8Bytes = Uint8Array.from(
      atob(validBundle.edPrivatePkcs8B64.replace(/-/g, '+').replace(/_/g, '/')),
      (c) => c.charCodeAt(0)
    );
    const signingKey = await crypto.subtle.importKey('pkcs8', pkcs8Bytes, { name: 'Ed25519' }, false, ['sign']);
    const canonicalize = (v: unknown): string => {
      if (v === null || typeof v !== 'object') return JSON.stringify(v);
      if (Array.isArray(v)) return `[${v.map(canonicalize).join(',')}]`;
      return `{${Object.keys(v as Record<string, unknown>)
        .sort()
        .filter((k) => (v as Record<string, unknown>)[k] !== undefined)
        .map((k) => `${JSON.stringify(k)}:${canonicalize((v as Record<string, unknown>)[k])}`)
        .join(',')}}`;
    };
    const toB64Url = (bytes: Uint8Array) =>
      btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');

    for (const tc of invalidCases) {
      const forgedBody = structuredClone(origManifest.body) as Record<string, unknown>;
      tc.mutate(forgedBody);
      const canonBytes = new TextEncoder().encode(canonicalize(forgedBody));
      const digestBuf = new Uint8Array(await crypto.subtle.digest('SHA-256', canonBytes));
      const digestHex = Array.from(digestBuf, (b) => b.toString(16).padStart(2, '0')).join('');
      const sigBytes = new Uint8Array(await crypto.subtle.sign('Ed25519', signingKey, canonBytes));
      await kvStore.set(
        `stg:backup:${manifestRunId}:manifest`,
        canonicalize({
          body: forgedBody,
          manifestSha256: digestHex,
          signatureB64: toB64Url(sigBytes),
        })
      );

      const verFail = await runProbeBackup(
        { runId: manifestRunId, action: 'verify_archive' },
        { db, kv: kvStore }
      );
      expect(verFail.passed, `manifest verify_archive must reject ${tc.name}`).toBe(false);
      expect(verFail.error?.message).toMatch(tc.expectedErr);

      const resFail = await runProbeBackup(
        { runId: manifestRunId, action: 'restore_step', maxChunksPerStep: 2 },
        { db, kv: kvStore }
      );
      expect(resFail.passed, `manifest restore_step must reject ${tc.name}`).toBe(false);
      expect(resFail.existingDataPreserved).toBe(true);
      expect(resFail.error?.message).toMatch(tc.expectedErr);
    }
  });

  // ==========================================================================
  // Phase 1.8.5.1.24.2 — Targeted Local Compatibility Hardening Patch Tests
  // ==========================================================================

  it('32. Phase 1.8.5.1.24.2 #1: immediate read-after-write KV paths pass { consistent: true } and fail closed on RATE_LIMITED', async () => {
    const db = createTgcloudSqliteClient(sqlite);
    const recordedGets: Array<{ key: string; options: { consistent?: boolean } | undefined }> = [];
    const spyingKv = {
      ...kvStore,
      async get(key: string, options?: { consistent?: boolean }) {
        recordedGets.push({ key, options });
        return kvStore.get(key, options);
      },
      async set(key: string, value: unknown) {
        return kvStore.set(key, value);
      },
      async delete(key: string) {
        return kvStore.delete(key);
      },
    };

    // 32a. P6F ceilings + P6D arm -> cron tick -> cleanup
    const p6RunId = 'stg_p242_kv_p6';
    const p6fRes = await runProbeP6({ runId: p6RunId, action: 'p6f_ceilings' }, { db, kv: spyingKv });
    expect(p6fRes.passed).toBe(true);
    expect(p6fRes.checks?.kv24KbRoundTrip?.consistentRead).toBe(true);

    await runProbeP6({ runId: p6RunId, action: 'p6d_arm_cron' }, { db, kv: spyingKv });
    const cronHandler = createProbeP6CronTickHandler({ db, kv: spyingKv });
    const cronRes = await cronHandler({ runId: p6RunId }, { task: { name: 'probeP6CronTick' } });
    expect(cronRes.ok).toBe(true);
    expect(cronRes.skipped).toBe(false);

    await runProbeP6({ runId: p6RunId, action: 'cleanup' }, { db, kv: spyingKv });

    // 32b. Backup seed -> export_step -> verify_archive -> restore_step -> tamper_tests -> cleanup
    const bkpRunId = 'stg_p242_kv_bkp';
    await runProbeBackup(
      { runId: bkpRunId, action: 'backup_seed', parentCount: 2, childrenPerParent: 1, rowsPerChunk: 2 },
      { db, kv: spyingKv }
    );
    let expDone = false;
    while (!expDone) {
      const exp = await runProbeBackup(
        { runId: bkpRunId, action: 'export_step', maxChunksPerStep: 4 },
        { db, kv: spyingKv }
      );
      expect(exp.passed).toBe(true);
      expDone = Boolean(exp.done);
    }
    const verRes = await runProbeBackup({ runId: bkpRunId, action: 'verify_archive' }, { db, kv: spyingKv });
    expect(verRes.passed).toBe(true);

    let resDone = false;
    while (!resDone) {
      const res = await runProbeBackup(
        { runId: bkpRunId, action: 'restore_step', maxChunksPerStep: 4 },
        { db, kv: spyingKv }
      );
      expect(res.passed).toBe(true);
      resDone = Boolean(res.done);
    }
    const tamperRes = await runProbeBackup({ runId: bkpRunId, action: 'tamper_tests' }, { db, kv: spyingKv });
    expect(tamperRes.passed).toBe(true);
    await runProbeBackup({ runId: bkpRunId, action: 'cleanup' }, { db, kv: spyingKv });

    // Assert every single read-after-write KV read across P6, cron tick, and Backup passed { consistent: true }
    expect(recordedGets.length).toBeGreaterThan(10);
    for (const call of recordedGets) {
      expect(call.options?.consistent, `kv.get(${call.key}) must pass { consistent: true }`).toBe(true);
    }
    expect(recordedGets.some((c) => c.key === `stg:p6f:${p6RunId}:blob`)).toBe(true);
    expect(recordedGets.some((c) => c.key === 'stg:p6d:active_run_id')).toBe(true);
    expect(recordedGets.some((c) => c.key === `stg:backup:${bkpRunId}:ephemeral_keys`)).toBe(true);
    expect(recordedGets.some((c) => c.key === `stg:backup:${bkpRunId}:manifest`)).toBe(true);
    expect(recordedGets.some((c) => c.key === `stg:backup:${bkpRunId}:meta`)).toBe(true);
    expect(recordedGets.some((c) => c.key === `stg:backup:${bkpRunId}:chunk:0`)).toBe(true);

    // 32c. Simulated KvError RATE_LIMITED fails closed across cron tick, P6F, and Backup
    const rateLimitedErr = Object.assign(new Error('Too many consistent reads'), {
      name: 'KvError',
      type: 'RATE_LIMITED',
      description: 'Too many consistent reads',
      parameters: { retry_after: 2 },
    });
    const rateLimitedKv = {
      async get() {
        throw rateLimitedErr;
      },
      async set(key: string, value: unknown) {
        return kvStore.set(key, value);
      },
      async delete(key: string) {
        return kvStore.delete(key);
      },
    };

    const rlCronHandler = createProbeP6CronTickHandler({ db, kv: rateLimitedKv });
    const eventsBefore = countAllRows(sqlite, ['stg_probe_events']).total;
    const rlCron = await rlCronHandler({}, { task: { name: 'probeP6CronTick' } });
    expect(rlCron.ok).toBe(false);
    expect(rlCron.skipped).toBe(true);
    expect(rlCron.reason).toBe('KV_RATE_LIMITED');
    expect(rlCron.error?.code).toBe('RATE_LIMITED');
    expect(countAllRows(sqlite, ['stg_probe_events']).total).toBe(eventsBefore);

    const rlP6fRunId = 'stg_p242_rl_p6f';
    const rlP6f = await runProbeP6({ runId: rlP6fRunId, action: 'p6f_ceilings' }, { db, kv: rateLimitedKv });
    expect(rlP6f.passed).toBe(false);
    expect(rlP6f.checks?.error?.code).toBe('RATE_LIMITED');
    // Synthetic blob key MUST still have been cleaned up in finally
    expect(await kvStore.get(`stg:p6f:${rlP6fRunId}:blob`)).toBeNull();

    // Backup export_step, verify_archive, restore_step all fail closed on RATE_LIMITED
    const rlBkpRunId = 'stg_p242_rl_bkp';
    await runProbeBackup(
      { runId: rlBkpRunId, action: 'backup_seed', parentCount: 2, childrenPerParent: 1, rowsPerChunk: 2 },
      { db, kv: kvStore }
    );
    const rlExp = await runProbeBackup(
      { runId: rlBkpRunId, action: 'export_step', maxChunksPerStep: 2 },
      { db, kv: rateLimitedKv }
    );
    expect(rlExp.passed).toBe(false);
    expect(rlExp.exportedThisStep).toBe(0);
    expect(rlExp.error?.code).toBe('RATE_LIMITED');

    const rlVer = await runProbeBackup(
      { runId: rlBkpRunId, action: 'verify_archive' },
      { db, kv: rateLimitedKv }
    );
    expect(rlVer.passed).toBe(false);
    expect(rlVer.error?.code).toBe('RATE_LIMITED');

    const rlRestore = await runProbeBackup(
      { runId: rlBkpRunId, action: 'restore_step' },
      { db, kv: rateLimitedKv }
    );
    expect(rlRestore.passed).toBe(false);
    expect(rlRestore.existingDataPreserved).toBe(true);
    expect(rlRestore.error?.code).toBe('RATE_LIMITED');
  });

  it('33. Phase 1.8.5.1.24.4 P0: P6A outbound network execution is completely disabled across endpoint, direct call, and source with zero sdk/fetch calls', async () => {
    const db = createTgcloudSqliteClient(sqlite);
    const runId = 'stg_p244_p6a_disabled';
    const ctx = makeOwnerCtx(nowSec);

    let globalFetchCalls = 0;
    let injectedFetchCalls = 0;
    setActiveTestSdkFetchHandler(async () => {
      globalFetchCalls += 1;
      return { ok: true, status: 200, text: async () => '{"result":"0x89"}' };
    });
    const spyingFetch = async () => {
      injectedFetchCalls += 1;
      return { ok: true, status: 200, json: async () => ({ result: '0x89' }) };
    };

    const endpointWithSpyFetch = createAdminSyntheticProbesHandler({
      db,
      kv: kvStore,
      fetch: spyingFetch,
      nowClock: () => ({ ms: nowSec * 1000, sec: nowSec, iso: new Date(nowSec * 1000).toISOString() }),
    }) as (payload: Record<string, unknown>, ctx: unknown) => Promise<any>;

    // 33a. Endpoint issueChallenge for p6a_polygon_rpc is blocked and writes ZERO challenge rows
    await expect(
      endpointWithSpyFetch(
        {
          action: 'issueChallenge',
          runId,
          probe: 'P6',
          targetAction: 'runStep',
          targetProbeAction: 'p6a_polygon_rpc',
        },
        ctx
      )
    ).rejects.toMatchObject({
      message: 'P6A_OUTBOUND_FETCH_DISABLED',
      parameters: {
        passed: false,
        status: 'DISABLED_SECURITY_BLOCK',
        error: 'P6A_OUTBOUND_FETCH_DISABLED',
        cloudCompatible: false,
      },
    });
    expect(countAllRows(sqlite, ['stg_probe_control']).total).toBe(0);

    // 33b. Endpoint runStep, verify, issueBatchChallenge, and runConcurrentStep all block p6a_polygon_rpc
    const dummyToken = 'a'.repeat(64);
    await expect(
      endpointWithSpyFetch(
        {
          action: 'runStep',
          runId,
          probe: 'P6',
          probeAction: 'p6a_polygon_rpc',
          challenge: dummyToken,
          params: { rpcUrl: 'https://polygon-rpc.com' },
        },
        ctx
      )
    ).rejects.toMatchObject({
      message: 'P6A_OUTBOUND_FETCH_DISABLED',
      parameters: {
        passed: false,
        status: 'DISABLED_SECURITY_BLOCK',
        error: 'P6A_OUTBOUND_FETCH_DISABLED',
      },
    });

    await expect(
      endpointWithSpyFetch(
        { action: 'verify', runId, probe: 'P6', probeAction: 'p6a_polygon_rpc' },
        ctx
      )
    ).rejects.toMatchObject({ message: 'P6A_OUTBOUND_FETCH_DISABLED' });

    await expect(
      endpointWithSpyFetch(
        {
          action: 'issueBatchChallenge',
          runId,
          probe: 'P6',
          targetAction: 'runConcurrentStep',
          targetProbeAction: 'p6a_polygon_rpc',
          maxUses: 2,
        },
        ctx
      )
    ).rejects.toMatchObject({ message: 'P6A_OUTBOUND_FETCH_DISABLED' });

    await expect(
      endpointWithSpyFetch(
        {
          action: 'runConcurrentStep',
          runId,
          probe: 'P6',
          probeAction: 'p6a_polygon_rpc',
          challenge: dummyToken,
          workerSlot: 0,
        },
        ctx
      )
    ).rejects.toMatchObject({ message: 'P6A_OUTBOUND_FETCH_DISABLED' });

    // 33c. Direct invocation of runProbeP6 cannot execute network code even with injected fetch
    const directRes = await runProbeP6(
      { runId, action: 'p6a_polygon_rpc', rpcUrl: 'https://polygon-rpc.com' },
      { db, kv: kvStore, fetch: spyingFetch }
    );
    expect(directRes.probe).toBe('P6A');
    expect(directRes.action).toBe('p6a_polygon_rpc');
    expect(directRes.passed).toBe(false);
    expect(directRes.status).toBe('DISABLED_SECURITY_BLOCK');
    expect(directRes.error).toBe('P6A_OUTBOUND_FETCH_DISABLED');
    expect(directRes.cloudCompatible).toBe(false);
    expect(typeof directRes.reason).toBe('string');

    // Zero calls to both injected fetch and global sdk/fetch across every path
    expect(globalFetchCalls).toBe(0);
    expect(injectedFetchCalls).toBe(0);

    // 33d. Static check: probeP6RuntimeCryptoCron.js does not import sdk/fetch or invoke fetch
    const p6Source = fs.readFileSync(
      path.resolve(process.cwd(), 'tgcloud/lib/probes/probeP6RuntimeCryptoCron.js'),
      'utf8'
    );
    expect(p6Source).not.toMatch(/from\s+['"]sdk\/fetch['"]/);
    expect(p6Source).not.toMatch(/\bfetchSafeJsonRpc\b/);
    expect(p6Source).not.toMatch(/\bfetchFn\s*\(/);
  });

  it('34. Phase 1.8.5.1.24.2 #3: task handler factories isolate injected deps while exported (input, ctx) entry points never confuse platform ctx with deps', async () => {
    const isolatedDbPath = path.join(tmpDir, 'task-factory-isolated.sqlite');
    const isolatedSqlite = new Database(isolatedDbPath);
    try {
      const isolatedDb = createTgcloudSqliteClient(isolatedSqlite);
      isolatedDb.applySchema(
        [...PRODUCTION_TABLES, ...SYNTHETIC_PROBE_TABLES],
        [...SCHEMA_FOREIGN_KEYS, ...SYNTHETIC_FOREIGN_KEYS]
      );
      const isolatedKv = createStrictDocumentedKvStore();

      // 34a. Injected handler factories operate exclusively on injected deps
      const runInjected = 'stg_p242_task_inj';
      const asyncFactory = createProbeP6AsyncTaskHandler({ db: isolatedDb });
      const asyncRes = await asyncFactory(
        { runId: runInjected, itemKey: `async_task:${runInjected}` },
        { task: { id: 'tsk_inj_1', name: 'probeP6AsyncTask' } }
      );
      expect(asyncRes.ok).toBe(true);
      expect(asyncRes.runId).toBe(runInjected);

      await isolatedKv.set('stg:p6d:active_run_id', runInjected);
      const cronFactory = createProbeP6CronTickHandler({ db: isolatedDb, kv: isolatedKv });
      const cronRes = await cronFactory(
        { runId: runInjected },
        { task: { id: 'tsk_inj_2', name: 'probeP6CronTick' } }
      );
      expect(cronRes.ok).toBe(true);
      expect(cronRes.skipped).toBe(false);
      expect(cronRes.runId).toBe(runInjected);

      // Active global runtime DB & KV remain strictly untouched
      expect(countAllRows(sqlite, SYNTHETIC_PROBE_TABLE_NAMES).total).toBe(0);
      expect(kvStore.__rawStore.size).toBe(0);

      // 34b. Exported default entry points follow platform (input, ctx) contract and NEVER treat ctx as deps
      let poisonedCtxTouched = 0;
      const poisonedCtx = {
        task: { id: 'tsk_plat_1', name: 'probeP6AsyncTask', attempt: 1 },
        db: new Proxy(
          {},
          {
            get() {
              poisonedCtxTouched += 1;
              throw new Error('CTX_DB_MUST_NEVER_BE_TREATED_AS_DEPS');
            },
          }
        ),
        kv: new Proxy(
          {},
          {
            get() {
              poisonedCtxTouched += 1;
              throw new Error('CTX_KV_MUST_NEVER_BE_TREATED_AS_DEPS');
            },
          }
        ),
      };

      const runPlatform = 'stg_p242_task_plat';
      const defaultAsyncRes = await probeP6AsyncTask(
        { runId: runPlatform, itemKey: `async_task:${runPlatform}` },
        poisonedCtx
      );
      expect(defaultAsyncRes.ok).toBe(true);
      expect(defaultAsyncRes.runId).toBe(runPlatform);

      await kvStore.set('stg:p6d:active_run_id', runPlatform);
      const defaultCronRes = await probeP6CronTick({ runId: runPlatform }, poisonedCtx);
      expect(defaultCronRes.ok).toBe(true);
      expect(defaultCronRes.skipped).toBe(false);
      expect(defaultCronRes.runId).toBe(runPlatform);

      expect(poisonedCtxTouched).toBe(0);
    } finally {
      isolatedSqlite.close();
    }
  });

  it('35. Phase 1.8.5.1.24.2 #4: SDK_COMPATIBILITY_MANIFEST accurately classifies all surfaces without promoting docs to verified cloud runtime', () => {
    expect(SDK_COMPATIBILITY_MANIFEST.cloudExecutionEnabled).toBe(false);
    expect(SDK_COMPATIBILITY_MANIFEST.cloudRuntimeVerified).toBe(false);
    expect(SDK_COMPATIBILITY_MANIFEST.localTgcloudCliInstalled).toBe(false);
    expect(SDK_COMPATIBILITY_MANIFEST.officialReferencePackage).toBe('@tgcloud/cli@0.3.0');

    const allowedStatuses = new Set(['DOCUMENTED_OFFICIAL', 'UNVERIFIED_CLOUD', 'NOT_SUPPORTED']);
    const surfaces = SDK_COMPATIBILITY_MANIFEST.surfaces as Record<string, string>;
    for (const [surfaceName, status] of Object.entries(surfaces)) {
      expect(
        allowedStatuses.has(status),
        `Surface "${surfaceName}" has invalid status "${status}"`
      ).toBe(true);
    }

    // Required explicit classifications from Phase 1.8.5.1.24.2
    expect(surfaces['sdk:kv.delete']).toBe('DOCUMENTED_OFFICIAL');
    expect(surfaces['sdk:kv.get({consistent:true})']).toBe('DOCUMENTED_OFFICIAL');
    expect(surfaces['sdk:kv.del']).toBe('NOT_SUPPORTED');
    expect(surfaces['sdk/db:references/foreignKey']).toBe('NOT_SUPPORTED');
    expect(surfaces['runtime:setTimeout/setInterval']).toBe('NOT_SUPPORTED');

    expect(surfaces['sdk/db:db.execute']).toBe('UNVERIFIED_CLOUD');
    expect(surfaces['sdk/db:uniqueIndex().where(sql`...`)_column_interpolation']).toBe('UNVERIFIED_CLOUD');
    expect(surfaces['sdk/fetch:redirect_option']).toBe('UNVERIFIED_CLOUD');
    expect(surfaces['tgcloud/schema.js:non_table_exports']).toBe('UNVERIFIED_CLOUD');
    expect(surfaces['webcrypto:RSASSA-PKCS1-v1_5_RSA2048']).toBe('UNVERIFIED_CLOUD');
    expect(surfaces['webcrypto:Ed25519_keygen_pkcs8_spki']).toBe('UNVERIFIED_CLOUD');
    expect(surfaces['webcrypto:AES-256-GCM']).toBe('UNVERIFIED_CLOUD');
    expect(surfaces['webcrypto:SHA-256_and_getRandomValues']).toBe('UNVERIFIED_CLOUD');

    // Previously missing surfaces now explicitly covered (including Phase 1.8.5.1.24.4 M-2)
    expect(SDK_COMPATIBILITY_MANIFEST.p6aOutboundFetchEnabled).toBe(false);
    expect(SDK_COMPATIBILITY_MANIFEST.p6aStatus).toBe('DISABLED_SECURITY_BLOCK');
    expect(surfaces['sdk/db:asc/desc+orderBy']).toBe('DOCUMENTED_OFFICIAL');
    expect(surfaces['sdk/db:db.insert().values([...])_batch']).toBe('DOCUMENTED_OFFICIAL');
    expect(surfaces['sdk/db:db.all_column_name_row_objects']).toBe('DOCUMENTED_OFFICIAL');
    expect(surfaces['sdk/fetch:response.url']).toBe('DOCUMENTED_OFFICIAL');
    expect(surfaces['sdk/fetch:response.redirected']).toBe('UNVERIFIED_CLOUD');
    expect(surfaces['sdk/tasks:handler(input,ctx)']).toBe('DOCUMENTED_OFFICIAL');
    expect(surfaces['sdk/db:sqlite_master']).toBe('UNVERIFIED_CLOUD');
    expect(surfaces['runtime:performance.now']).toBe('UNVERIFIED_CLOUD');
    expect(surfaces['client:Telegram.WebApp.Serverless.call_concurrency']).toBe('UNVERIFIED_CLOUD');
  });

  // ==========================================================================
  // Phase 1.8.5.1.24.4 — H-2 & M-1 Regression Tests
  // ==========================================================================

  it('36. Phase 1.8.5.1.24.4 H-2: backup cleanup fails closed on RATE_LIMITED across chunk, forward-scan, meta, manifest, and ephemeral key deletions without inflating deletedChunks or reporting cleaned: true', async () => {
    const db = createTgcloudSqliteClient(sqlite);
    const makeRateLimitErr = (key: string) =>
      Object.assign(new Error(`RATE_LIMITED deleting ${key}`), {
        name: 'KvError',
        type: 'RATE_LIMITED',
        description: `Too many KV delete operations on ${key}`,
      });

    const makeSelectiveDeleteRateLimitKv = (failKey: string) => ({
      async get(key: string, opts?: { consistent?: boolean }) {
        return kvStore.get(key, opts);
      },
      async set(key: string, value: unknown) {
        return kvStore.set(key, value);
      },
      async delete(key: string) {
        if (key === failKey) {
          throw makeRateLimitErr(key);
        }
        return kvStore.delete(key);
      },
    });

    // Helper to seed & export a multi-chunk synthetic backup run
    const seedAndExport = async (runId: string) => {
      await runProbeBackup(
        { runId, action: 'backup_seed', parentCount: 3, childrenPerParent: 2, rowsPerChunk: 2 },
        { db, kv: kvStore }
      );
      let done = false;
      while (!done) {
        const exp = await runProbeBackup(
          { runId, action: 'export_step', maxChunksPerStep: 5 },
          { db, kv: kvStore }
        );
        expect(exp.passed).toBe(true);
        done = Boolean(exp.done);
      }
    };

    // 36a. RATE_LIMITED on chunk deletion (<32 scan) -> cleaned: false, deletedChunks only counts confirmed deletes
    const runChunk = 'stg_p244_rl_chunk';
    await seedAndExport(runChunk);
    const failChunkRes = await runProbeBackup(
      { runId: runChunk, action: 'cleanup' },
      { db, kv: makeSelectiveDeleteRateLimitKv(`stg:backup:${runChunk}:chunk:1`) }
    );
    expect(failChunkRes.cleaned).toBe(false);
    expect(failChunkRes.passed).toBe(false);
    expect(failChunkRes.deletedChunks).toBe(1); // Only chunk:0 succeeded; failed chunk:1 NOT counted
    expect(failChunkRes.error?.code).toBe('RATE_LIMITED');
    // Retry once transient rate limit clears succeeds idempotently
    const retryChunkRes = await runProbeBackup({ runId: runChunk, action: 'cleanup' }, { db, kv: kvStore });
    expect(retryChunkRes.cleaned).toBe(true);
    expect(retryChunkRes.passed).toBe(true);

    // 36b. RATE_LIMITED on forward-scan chunk deletion (>= 32) -> cleaned: false, failed chunk NOT counted
    const runFwd = 'stg_p244_rl_fwd33';
    await kvStore.set(`stg:backup:${runFwd}:chunk:32`, '{"chunk":32}');
    await kvStore.set(`stg:backup:${runFwd}:chunk:33`, '{"chunk":33}');
    const failFwdRes = await runProbeBackup(
      { runId: runFwd, action: 'cleanup' },
      { db, kv: makeSelectiveDeleteRateLimitKv(`stg:backup:${runFwd}:chunk:33`) }
    );
    expect(failFwdRes.cleaned).toBe(false);
    expect(failFwdRes.passed).toBe(false);
    expect(failFwdRes.deletedChunks).toBe(1); // Only chunk:32 succeeded; failed chunk:33 NOT counted
    expect(failFwdRes.error?.code).toBe('RATE_LIMITED');
    expect(await kvStore.get(`stg:backup:${runFwd}:chunk:33`, { consistent: true })).not.toBeNull();
    const retryFwdRes = await runProbeBackup({ runId: runFwd, action: 'cleanup' }, { db, kv: kvStore });
    expect(retryFwdRes.cleaned).toBe(true);
    expect(retryFwdRes.deletedChunks).toBe(1); // chunk:33 now deleted on retry

    // 36c. RATE_LIMITED on metadata, manifest, and ephemeral_keys deletions
    const keyTargets = ['meta', 'manifest', 'ephemeral_keys'] as const;
    for (const suffix of keyTargets) {
      const runId = `stg_p244_rl_${suffix.slice(0, 8)}`;
      await seedAndExport(runId);
      const targetKey = `stg:backup:${runId}:${suffix}`;
      const res = await runProbeBackup(
        { runId, action: 'cleanup' },
        { db, kv: makeSelectiveDeleteRateLimitKv(targetKey) }
      );
      expect(res.cleaned, `cleanup must fail closed on ${suffix} RATE_LIMITED`).toBe(false);
      expect(res.passed, `cleanup passed must be false on ${suffix} RATE_LIMITED`).toBe(false);
      expect(res.error?.code).toBe('RATE_LIMITED');
      // Key remains in KV until retry
      expect(await kvStore.get(targetKey, { consistent: true })).not.toBeNull();

      // Retry after transient rate limit clears succeeds idempotently
      const retry = await runProbeBackup({ runId, action: 'cleanup' }, { db, kv: kvStore });
      expect(retry.cleaned).toBe(true);
      expect(retry.passed).toBe(true);
      expect(await kvStore.get(targetKey, { consistent: true })).toBeNull();
    }

    // 36d. Endpoint cleanup (probe: 'BACKUP' AND probe: 'ALL') fails closed with sanitized HTTP 429 on secret-bearing RATE_LIMITED
    const secretLeak = 'super_secret_kv_leak_999';
    const makeSecretRateLimitErr = (op: string) =>
      Object.assign(new Error(`RATE_LIMITED Bearer ${secretLeak} on ${op}`), {
        name: 'KvError',
        type: 'RATE_LIMITED',
        description: `Too many KV operations with Bearer ${secretLeak} on ${op}`,
      });

    const runEndpointBackup = 'stg_p244_rl_ep_bkp';
    await seedAndExport(runEndpointBackup);
    const rlBackupEndpoint = createAdminSyntheticProbesHandler({
      db,
      kv: {
        async get(key: string, opts?: { consistent?: boolean }) {
          return kvStore.get(key, opts);
        },
        async set(key: string, value: unknown) {
          return kvStore.set(key, value);
        },
        async delete(key: string) {
          if (key === `stg:backup:${runEndpointBackup}:ephemeral_keys`) {
            throw makeSecretRateLimitErr('delete');
          }
          return kvStore.delete(key);
        },
      },
      nowClock: () => ({ ms: nowSec * 1000, sec: nowSec, iso: new Date(nowSec * 1000).toISOString() }),
    }) as (payload: Record<string, unknown>, ctx: unknown) => Promise<any>;
    const ctx = makeOwnerCtx(nowSec);
    const chBackup = await rlBackupEndpoint(
      { action: 'issueChallenge', runId: runEndpointBackup, probe: 'BACKUP', targetAction: 'cleanup' },
      ctx
    );
    let backupErr: any = null;
    try {
      await rlBackupEndpoint(
        { action: 'cleanup', runId: runEndpointBackup, probe: 'BACKUP', challenge: chBackup.challenge },
        ctx
      );
    } catch (e) {
      backupErr = e;
    }
    expect(backupErr).toBeInstanceOf(EndpointError);
    expect(backupErr.message).toBe('CLEANUP_INCOMPLETE_RATE_LIMITED');
    expect(backupErr.parameters?.status).toBe(429);
    expect(backupErr.parameters?.cleaned).toBe(false);
    expect(backupErr.parameters?.cleanedProbes?.BACKUP?.cleaned).toBe(false);
    expect(JSON.stringify(backupErr.parameters)).not.toContain(secretLeak);
    expect(String(backupErr.message)).not.toContain(secretLeak);

    // Real endpoint execution for probe: 'ALL' when BACKUP cleanup is rate-limited
    const runEndpointAllBackup = 'stg_p246_rl_ep_allb';
    await seedAndExport(runEndpointAllBackup);
    const rlAllBackupEndpoint = createAdminSyntheticProbesHandler({
      db,
      kv: {
        async get(key: string, opts?: { consistent?: boolean }) {
          return kvStore.get(key, opts);
        },
        async set(key: string, value: unknown) {
          return kvStore.set(key, value);
        },
        async delete(key: string) {
          if (key === `stg:backup:${runEndpointAllBackup}:manifest`) {
            throw makeSecretRateLimitErr('delete');
          }
          return kvStore.delete(key);
        },
      },
      nowClock: () => ({ ms: nowSec * 1000, sec: nowSec, iso: new Date(nowSec * 1000).toISOString() }),
    }) as (payload: Record<string, unknown>, ctx: unknown) => Promise<any>;
    const chAllBackup = await rlAllBackupEndpoint(
      { action: 'issueChallenge', runId: runEndpointAllBackup, probe: 'ALL', targetAction: 'cleanup' },
      ctx
    );
    let allBackupErr: any = null;
    try {
      await rlAllBackupEndpoint(
        { action: 'cleanup', runId: runEndpointAllBackup, probe: 'ALL', challenge: chAllBackup.challenge },
        ctx
      );
    } catch (e) {
      allBackupErr = e;
    }
    expect(allBackupErr).toBeInstanceOf(EndpointError);
    expect(allBackupErr.message).toBe('CLEANUP_INCOMPLETE_RATE_LIMITED');
    expect(allBackupErr.parameters?.status).toBe(429);
    expect(allBackupErr.parameters?.cleaned).toBe(false);
    expect(allBackupErr.parameters?.probe).toBe('ALL');
    expect(allBackupErr.parameters?.cleanedProbes?.P6?.cleaned).toBe(true);
    expect(allBackupErr.parameters?.cleanedProbes?.BACKUP?.cleaned).toBe(false);
    expect(allBackupErr.parameters?.cleanedProbes?.BACKUP?.error?.code).toBe('RATE_LIMITED');
    expect(JSON.stringify(allBackupErr.parameters)).not.toContain(secretLeak);
    expect(String(allBackupErr.message)).not.toContain(secretLeak);

    // Real endpoint execution for probe: 'ALL' when P6 cleanup is rate-limited
    const runEndpointAllP6 = 'stg_p246_rl_ep_allp6';
    await kvStore.set('stg:p6d:active_run_id', runEndpointAllP6);
    const rlAllP6Endpoint = createAdminSyntheticProbesHandler({
      db,
      kv: {
        async get(key: string, opts?: { consistent?: boolean }) {
          return kvStore.get(key, opts);
        },
        async set(key: string, value: unknown) {
          return kvStore.set(key, value);
        },
        async delete(key: string) {
          if (key === 'stg:p6d:active_run_id') {
            throw makeSecretRateLimitErr('delete');
          }
          return kvStore.delete(key);
        },
      },
      nowClock: () => ({ ms: nowSec * 1000, sec: nowSec, iso: new Date(nowSec * 1000).toISOString() }),
    }) as (payload: Record<string, unknown>, ctx: unknown) => Promise<any>;
    const chAllP6 = await rlAllP6Endpoint(
      { action: 'issueChallenge', runId: runEndpointAllP6, probe: 'ALL', targetAction: 'cleanup' },
      ctx
    );
    let allP6Err: any = null;
    try {
      await rlAllP6Endpoint(
        { action: 'cleanup', runId: runEndpointAllP6, probe: 'ALL', challenge: chAllP6.challenge },
        ctx
      );
    } catch (e) {
      allP6Err = e;
    }
    expect(allP6Err).toBeInstanceOf(EndpointError);
    expect(allP6Err.message).toBe('CLEANUP_INCOMPLETE_RATE_LIMITED');
    expect(allP6Err.parameters?.status).toBe(429);
    expect(allP6Err.parameters?.cleaned).toBe(false);
    expect(allP6Err.parameters?.probe).toBe('ALL');
    expect(allP6Err.parameters?.cleanedProbes?.P6?.cleaned).toBe(false);
    expect(allP6Err.parameters?.cleanedProbes?.P6?.passed).toBe(false);
    expect(allP6Err.parameters?.cleanedProbes?.P6?.error?.code).toBe('RATE_LIMITED');
    expect(allP6Err.parameters?.cleanedProbes?.BACKUP?.cleaned).toBe(true);
    expect(JSON.stringify(allP6Err.parameters)).not.toContain(secretLeak);
    expect(String(allP6Err.message)).not.toContain(secretLeak);
    // Clean up test arming key
    await kvStore.delete('stg:p6d:active_run_id');
  });

  it('37. Phase 1.8.5.1.24.4 M-1: verify_archive performs ZERO SQLite writes when consistent KV read fails with RATE_LIMITED', async () => {
    const db = createTgcloudSqliteClient(sqlite);
    const runId = 'stg_p244_m1_verify_rl';

    // Seed, export, and perform an initial valid verify_archive so a verified checkpoint exists
    await runProbeBackup(
      { runId, action: 'backup_seed', parentCount: 2, childrenPerParent: 2, rowsPerChunk: 2 },
      { db, kv: kvStore }
    );
    let done = false;
    while (!done) {
      const exp = await runProbeBackup(
        { runId, action: 'export_step', maxChunksPerStep: 5 },
        { db, kv: kvStore }
      );
      expect(exp.passed).toBe(true);
      done = Boolean(exp.done);
    }
    const initialVerify = await runProbeBackup({ runId, action: 'verify_archive' }, { db, kv: kvStore });
    expect(initialVerify.verified).toBe(true);
    expect(initialVerify.passed).toBe(true);

    const snapshotAllSyntheticTables = () => {
      const snap: Record<string, unknown[]> = {};
      for (const tbl of SYNTHETIC_PROBE_TABLE_NAMES) {
        snap[tbl] = sqlite.prepare(`SELECT * FROM "${tbl}"`).all();
      }
      return JSON.stringify(snap);
    };

    const beforeSnapshot = snapshotAllSyntheticTables();
    let dbWriteCalls = 0;
    const writeSpyDb = new Proxy(db, {
      get(target, prop, receiver) {
        if (prop === 'insert' || prop === 'update' || prop === 'delete' || prop === 'run') {
          return (...args: any[]) => {
            dbWriteCalls += 1;
            return (target as any)[prop](...args);
          };
        }
        return Reflect.get(target, prop, receiver);
      },
    });

    const rateLimitErr = Object.assign(new Error('Too many consistent reads'), {
      name: 'KvError',
      type: 'RATE_LIMITED',
      description: 'KV consistent read throttled',
    });

    // 37a. RATE_LIMITED on manifest/keys consistent read -> 0 SQLite writes
    const manifestRlKv = {
      async get() {
        throw rateLimitErr;
      },
      async set(k: string, v: unknown) {
        return kvStore.set(k, v);
      },
      async delete(k: string) {
        return kvStore.delete(k);
      },
    };
    const resManifestRl = await runProbeBackup(
      { runId, action: 'verify_archive' },
      { db: writeSpyDb, kv: manifestRlKv }
    );
    expect(resManifestRl.verified).toBe(false);
    expect(resManifestRl.passed).toBe(false);
    expect(resManifestRl.error?.code).toBe('RATE_LIMITED');
    expect(dbWriteCalls).toBe(0);
    expect(snapshotAllSyntheticTables()).toBe(beforeSnapshot);

    // 37b. RATE_LIMITED mid-verification on a chunk consistent read -> 0 SQLite writes
    const chunkRlKv = {
      async get(key: string, opts?: { consistent?: boolean }) {
        if (key.includes(':chunk:')) {
          throw rateLimitErr;
        }
        return kvStore.get(key, opts);
      },
      async set(k: string, v: unknown) {
        return kvStore.set(k, v);
      },
      async delete(k: string) {
        return kvStore.delete(k);
      },
    };
    const resChunkRl = await runProbeBackup(
      { runId, action: 'verify_archive' },
      { db: writeSpyDb, kv: chunkRlKv }
    );
    expect(resChunkRl.verified).toBe(false);
    expect(resChunkRl.passed).toBe(false);
    expect(resChunkRl.error?.code).toBe('RATE_LIMITED');
    expect(dbWriteCalls).toBe(0);
    expect(snapshotAllSyntheticTables()).toBe(beforeSnapshot);
  });

  // ==========================================================================
  // Phase 1.8.5.1.24.6 — Residual Error Sanitization & Fail-Closed Regression Suite
  // ==========================================================================

  it('38. Phase 1.8.5.1.24.6 A1-A4: sanitizes secret-bearing RATE_LIMITED across P6 cleanup, P6D arming-key cleanup, probe ALL, and backup_seed pre-cleanup', async () => {
    const db = createTgcloudSqliteClient(sqlite);
    const ctx = makeOwnerCtx(nowSec);
    const secretLeak = 'super_secret_kv_leak_999';
    const makeSecretRl = (op: string) =>
      Object.assign(new Error(`RATE_LIMITED Bearer ${secretLeak} on ${op}`), {
        name: 'KvError',
        type: 'RATE_LIMITED',
        description: `Throttled Bearer ${secretLeak} on ${op}`,
      });

    const assertSanitized429EndpointError = (err: any) => {
      expect(err).toBeInstanceOf(EndpointError);
      expect(err.name).toBe('EndpointError');
      expect(err.message).toBe('CLEANUP_INCOMPLETE_RATE_LIMITED');
      expect(err.parameters?.status).toBe(429);
      expect(err.parameters?.cleaned).toBe(false);
      const serialized = JSON.stringify(err.parameters ?? {});
      expect(serialized).not.toContain(secretLeak);
      expect(String(err.message)).not.toContain(secretLeak);
      expect(serialized).toContain('Bearer [REDACTED]');
    };

    // 38a. P6 cleanup KV read failure (direct + production endpoint)
    const runP6Read = 'stg_p246_p6_read';
    const p6ReadRlKv = {
      async get(key: string, opts?: { consistent?: boolean }) {
        if (key === 'stg:p6d:active_run_id') {
          throw makeSecretRl('get');
        }
        return kvStore.get(key, opts);
      },
      async set(k: string, v: unknown) {
        return kvStore.set(k, v);
      },
      async delete(k: string) {
        return kvStore.delete(k);
      },
    };
    const directP6Read = await runProbeP6({ runId: runP6Read, action: 'cleanup' }, { db, kv: p6ReadRlKv });
    expect(directP6Read.probe).toBe('P6');
    expect(directP6Read.cleaned).toBe(false);
    expect(directP6Read.passed).toBe(false);
    const directP6ReadErr = directP6Read.error as { code?: string; message?: string } | undefined;
    expect(directP6ReadErr?.code).toBe('RATE_LIMITED');
    expect(JSON.stringify(directP6Read)).not.toContain(secretLeak);
    expect(directP6ReadErr?.message).toContain('Bearer [REDACTED]');

    const epP6Read = createAdminSyntheticProbesHandler({
      db,
      kv: p6ReadRlKv,
      nowClock: () => ({ ms: nowSec * 1000, sec: nowSec, iso: new Date(nowSec * 1000).toISOString() }),
    }) as (payload: Record<string, unknown>, ctx: unknown) => Promise<any>;
    const chP6Read = await epP6Read(
      { action: 'issueChallenge', runId: runP6Read, probe: 'P6', targetAction: 'cleanup' },
      ctx
    );
    let p6ReadEpErr: any = null;
    try {
      await epP6Read({ action: 'cleanup', runId: runP6Read, probe: 'P6', challenge: chP6Read.challenge }, ctx);
    } catch (e) {
      p6ReadEpErr = e;
    }
    assertSanitized429EndpointError(p6ReadEpErr);
    expect(p6ReadEpErr.parameters?.cleanedProbes?.P6?.cleaned).toBe(false);

    // 38b. P6 cleanup KV delete failure (direct + production endpoint + idempotent retry)
    const runP6Del = 'stg_p246_p6_del';
    await kvStore.set('stg:p6d:active_run_id', runP6Del);
    const p6DelRlKv = {
      async get(key: string, opts?: { consistent?: boolean }) {
        return kvStore.get(key, opts);
      },
      async set(k: string, v: unknown) {
        return kvStore.set(k, v);
      },
      async delete(key: string) {
        if (key === 'stg:p6d:active_run_id') {
          throw makeSecretRl('delete');
        }
        return kvStore.delete(key);
      },
    };
    const directP6Del = await runProbeP6({ runId: runP6Del, action: 'cleanup' }, { db, kv: p6DelRlKv });
    expect(directP6Del.probe).toBe('P6');
    expect(directP6Del.cleaned).toBe(false);
    expect(directP6Del.passed).toBe(false);
    const directP6DelErr = directP6Del.error as { code?: string; message?: string } | undefined;
    expect(directP6DelErr?.code).toBe('RATE_LIMITED');
    expect(JSON.stringify(directP6Del)).not.toContain(secretLeak);
    expect(await kvStore.get('stg:p6d:active_run_id', { consistent: true })).toBe(runP6Del);

    const epP6Del = createAdminSyntheticProbesHandler({
      db,
      kv: p6DelRlKv,
      nowClock: () => ({ ms: nowSec * 1000, sec: nowSec, iso: new Date(nowSec * 1000).toISOString() }),
    }) as (payload: Record<string, unknown>, ctx: unknown) => Promise<any>;
    const chP6Del = await epP6Del(
      { action: 'issueChallenge', runId: runP6Del, probe: 'P6', targetAction: 'cleanup' },
      ctx
    );
    let p6DelEpErr: any = null;
    try {
      await epP6Del({ action: 'cleanup', runId: runP6Del, probe: 'P6', challenge: chP6Del.challenge }, ctx);
    } catch (e) {
      p6DelEpErr = e;
    }
    assertSanitized429EndpointError(p6DelEpErr);
    expect(p6DelEpErr.parameters?.cleanedProbes?.P6?.cleaned).toBe(false);
    await kvStore.delete('stg:p6d:active_run_id');

    // 38c. Endpoint P6D arming-key consistent read failure during probe: 'ALL' cleanup
    // (1st consistent read in runProbeP6 succeeds, 2nd consistent read in endpoint P6D block hits RATE_LIMITED)
    const runP6dRead = 'stg_p246_p6d_read';
    let p6dReadAttempts = 0;
    const epP6dRead = createAdminSyntheticProbesHandler({
      db,
      kv: {
        async get(key: string, opts?: { consistent?: boolean }) {
          if (key === 'stg:p6d:active_run_id') {
            p6dReadAttempts += 1;
            if (p6dReadAttempts >= 2) {
              throw makeSecretRl('p6d_get');
            }
          }
          return kvStore.get(key, opts);
        },
        async set(k: string, v: unknown) {
          return kvStore.set(k, v);
        },
        async delete(k: string) {
          return kvStore.delete(k);
        },
      },
      nowClock: () => ({ ms: nowSec * 1000, sec: nowSec, iso: new Date(nowSec * 1000).toISOString() }),
    }) as (payload: Record<string, unknown>, ctx: unknown) => Promise<any>;
    const chP6dRead = await epP6dRead(
      { action: 'issueChallenge', runId: runP6dRead, probe: 'ALL', targetAction: 'cleanup' },
      ctx
    );
    let p6dReadErr: any = null;
    try {
      await epP6dRead({ action: 'cleanup', runId: runP6dRead, probe: 'ALL', challenge: chP6dRead.challenge }, ctx);
    } catch (e) {
      p6dReadErr = e;
    }
    assertSanitized429EndpointError(p6dReadErr);
    expect(p6dReadErr.parameters?.cleanedProbes?.P6?.cleaned).toBe(true);
    expect(p6dReadErr.parameters?.cleanedProbes?.BACKUP?.cleaned).toBe(true);
    expect(p6dReadErr.parameters?.cleanedProbes?.P6D_ARMING_KEY?.cleaned).toBe(false);
    expect(p6dReadErr.parameters?.cleanedProbes?.P6D_ARMING_KEY?.passed).toBe(false);

    // 38d. Endpoint P6D arming-key KV delete failure during probe: 'ALL' cleanup
    // (1st read in runProbeP6 sees null; 2nd read in endpoint P6D block sees armed runId, then delete throws RATE_LIMITED)
    const runP6dDel = 'stg_p246_p6d_del';
    let p6dDelReadCount = 0;
    const epP6dDel = createAdminSyntheticProbesHandler({
      db,
      kv: {
        async get(key: string, opts?: { consistent?: boolean }) {
          if (key === 'stg:p6d:active_run_id') {
            p6dDelReadCount += 1;
            if (p6dDelReadCount >= 2) {
              return runP6dDel;
            }
            return null;
          }
          return kvStore.get(key, opts);
        },
        async set(k: string, v: unknown) {
          return kvStore.set(k, v);
        },
        async delete(key: string) {
          if (key === 'stg:p6d:active_run_id') {
            throw makeSecretRl('p6d_delete');
          }
          return kvStore.delete(key);
        },
      },
      nowClock: () => ({ ms: nowSec * 1000, sec: nowSec, iso: new Date(nowSec * 1000).toISOString() }),
    }) as (payload: Record<string, unknown>, ctx: unknown) => Promise<any>;
    const chP6dDel = await epP6dDel(
      { action: 'issueChallenge', runId: runP6dDel, probe: 'ALL', targetAction: 'cleanup' },
      ctx
    );
    let p6dDelErr: any = null;
    try {
      await epP6dDel({ action: 'cleanup', runId: runP6dDel, probe: 'ALL', challenge: chP6dDel.challenge }, ctx);
    } catch (e) {
      p6dDelErr = e;
    }
    assertSanitized429EndpointError(p6dDelErr);
    expect(p6dDelErr.parameters?.cleanedProbes?.P6?.cleaned).toBe(true);
    expect(p6dDelErr.parameters?.cleanedProbes?.BACKUP?.cleaned).toBe(true);
    expect(p6dDelErr.parameters?.cleanedProbes?.P6D_ARMING_KEY?.cleaned).toBe(false);
    expect(p6dDelErr.parameters?.cleanedProbes?.P6D_ARMING_KEY?.error?.code).toBe('RATE_LIMITED');

    // 38e. probe: 'ALL' cleanup with P6 KV read failure preserves completed probes and halts full DB wipe
    const runAllP6Fail = 'stg_p246_all_p6fail';
    // Pre-seed synthetic control & event rows that ONLY the full DB wipe loop would delete
    const canaryIso = new Date(nowSec * 1000).toISOString();
    sqlite
      .prepare(
        `INSERT INTO stg_probe_control (id, run_id, kind, item_key, owner_telegram_id, probe, status, payload_json, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        `${runAllP6Fail}:run_summary:audit_canary`,
        runAllP6Fail,
        'run_summary',
        'audit_canary',
        String(ConfiguredBackendOwnerTelegramId),
        'P1',
        'passed',
        '{"canary":true}',
        canaryIso,
        canaryIso
      );
    sqlite
      .prepare(
        `INSERT INTO stg_probe_events (run_id, kind, step_key, payload_json, created_at)
         VALUES (?, ?, ?, ?, ?)`
      )
      .run(runAllP6Fail, 'audit_canary', 'step_canary_1', '{"canary":true}', canaryIso);
    const epAllP6Fail = createAdminSyntheticProbesHandler({
      db,
      kv: p6ReadRlKv,
      nowClock: () => ({ ms: nowSec * 1000, sec: nowSec, iso: new Date(nowSec * 1000).toISOString() }),
    }) as (payload: Record<string, unknown>, ctx: unknown) => Promise<any>;
    const chAllP6Fail = await epAllP6Fail(
      { action: 'issueChallenge', runId: runAllP6Fail, probe: 'ALL', targetAction: 'cleanup' },
      ctx
    );
    let allP6FailErr: any = null;
    try {
      await epAllP6Fail(
        { action: 'cleanup', runId: runAllP6Fail, probe: 'ALL', challenge: chAllP6Fail.challenge },
        ctx
      );
    } catch (e) {
      allP6FailErr = e;
    }
    assertSanitized429EndpointError(allP6FailErr);
    expect(allP6FailErr.parameters?.cleanedProbes?.P1?.cleaned).toBe(true);
    expect(allP6FailErr.parameters?.cleanedProbes?.P6?.cleaned).toBe(false);
    expect(allP6FailErr.parameters?.cleanedProbes?.P6?.passed).toBe(false);
    expect(allP6FailErr.parameters?.cleanedProbes?.BACKUP?.cleaned).toBe(true);
    // Prove the full DB wipe loop did NOT execute after P6 cleanup failed closed
    const survivingSummaryRows = sqlite
      .prepare('SELECT id FROM stg_probe_control WHERE run_id = ? AND kind = ?')
      .all(runAllP6Fail, 'run_summary');
    const survivingEventRows = sqlite
      .prepare('SELECT id FROM stg_probe_events WHERE run_id = ? AND kind = ?')
      .all(runAllP6Fail, 'audit_canary');
    expect(survivingSummaryRows.length).toBe(1);
    expect(survivingEventRows.length).toBe(1);

    // 38f. backup_seed pre-cleanup RATE_LIMITED returns sanitized fail-closed result and does NOT seed;
    // unrelated errors are NOT swallowed or misclassified as RATE_LIMITED
    const runSeedRl = 'stg_p246_seed_rl';
    await runProbeBackup(
      { runId: runSeedRl, action: 'backup_seed', parentCount: 2, childrenPerParent: 2, rowsPerChunk: 2 },
      { db, kv: kvStore }
    );
    let expDone = false;
    while (!expDone) {
      const exp = await runProbeBackup({ runId: runSeedRl, action: 'export_step', maxChunksPerStep: 5 }, { db, kv: kvStore });
      expDone = Boolean(exp.done);
    }

    const seedRlKv = {
      async get(key: string, opts?: { consistent?: boolean }) {
        return kvStore.get(key, opts);
      },
      async set(k: string, v: unknown) {
        return kvStore.set(k, v);
      },
      async delete(key: string) {
        if (key === `stg:backup:${runSeedRl}:manifest`) {
          throw makeSecretRl('delete');
        }
        return kvStore.delete(key);
      },
    };
    const seedRlRes = await runProbeBackup(
      { runId: runSeedRl, action: 'backup_seed', parentCount: 3, childrenPerParent: 2 },
      { db, kv: seedRlKv }
    );
    expect(seedRlRes.probe).toBe('BACKUP');
    expect(seedRlRes.action).toBe('backup_seed');
    expect(seedRlRes.seeded).toBe(false);
    expect(seedRlRes.cleaned).toBe(false);
    expect(seedRlRes.passed).toBe(false);
    expect(seedRlRes.error?.code).toBe('RATE_LIMITED');
    expect(JSON.stringify(seedRlRes)).not.toContain(secretLeak);
    expect(seedRlRes.error?.message).toContain('Bearer [REDACTED]');

    // Seeding did NOT proceed after incomplete pre-cleanup (KV fail-closed aborted before DB wipe/re-seed; original 2 parent rows remain intact, 3-parent seed did not run)
    const parentRowsAfterRl = sqlite
      .prepare('SELECT * FROM stg_backup_parents WHERE run_id = ?')
      .all(runSeedRl);
    expect(parentRowsAfterRl.length).toBe(2);
    // Manifest remains in KV until retry
    expect(await kvStore.get(`stg:backup:${runSeedRl}:manifest`, { consistent: true })).not.toBeNull();

    // Retry after rate limit clears succeeds idempotently
    const seedRetryRes = await runProbeBackup(
      { runId: runSeedRl, action: 'backup_seed', parentCount: 3, childrenPerParent: 2 },
      { db, kv: kvStore }
    );
    expect(seedRetryRes.passed).toBe(true);
    const parentRowsAfterRetry = sqlite
      .prepare('SELECT * FROM stg_backup_parents WHERE run_id = ?')
      .all(runSeedRl);
    expect(parentRowsAfterRetry.length).toBe(3);

    // Unrelated DB error during backup_seed pre-cleanup is NOT swallowed or misclassified as RATE_LIMITED
    const failingDb = new Proxy(db, {
      get(target, prop, receiver) {
        if (prop === 'delete') {
          return () => {
            throw new Error('SQLITE_IOERR_SIMULATED');
          };
        }
        return Reflect.get(target, prop, receiver);
      },
    });
    await expect(
      runProbeBackup({ runId: runSeedRl, action: 'backup_seed' }, { db: failingDb, kv: kvStore })
    ).rejects.toThrow('SQLITE_IOERR_SIMULATED');
  });

  // ==========================================================================
  // Phase 1.8.5.1.24.8 — KV Error Classification & False-Success Elimination
  // ==========================================================================

  it('39. Phase 1.8.5.1.24.8: classifies NOT_FOUND strictly, fails closed with HTTP 503 on unrelated KV errors across P6/P6D/BACKUP, and enforces HTTP 429 on endpoint backup_seed', async () => {
    const db = createTgcloudSqliteClient(sqlite);
    const ctx = makeOwnerCtx(nowSec);
    const secretLeak = 'super_secret_internal_kv_777';
    const makeSecretKvError = (type: string, op: string) =>
      Object.assign(new Error(`${type} Bearer ${secretLeak} on ${op}`), {
        name: 'KvError',
        type,
        description: `KV ${type} with Bearer ${secretLeak} on ${op}`,
      });

    const assertSanitized503EndpointError = (err: any) => {
      expect(err).toBeInstanceOf(EndpointError);
      expect(err.name).toBe('EndpointError');
      expect(err.message).toBe('CLEANUP_INCOMPLETE_KV_ERROR');
      expect(err.parameters?.status).toBe(503);
      expect(err.parameters?.cleaned).toBe(false);
      const serialized = JSON.stringify(err.parameters ?? {});
      expect(serialized).not.toContain(secretLeak);
      expect(String(err.message)).not.toContain(secretLeak);
      expect(serialized).toContain('Bearer [REDACTED]');
    };

    // 39.0 Explicit isKvNotFoundError classification matrix (strict allowlist; fail-closed)
    expect(isKvNotFoundError({ name: 'KvError', type: 'NOT_FOUND' })).toBe(true);
    expect(isKvNotFoundError({ name: 'KvError', code: 'KEY_NOT_FOUND' })).toBe(true);
    expect(isKvNotFoundError({ status: 404 })).toBe(true);
    expect(isKvNotFoundError({ statusCode: 404 })).toBe(true);
    expect(isKvNotFoundError(new Error('KV key not found'))).toBe(true);
    expect(isKvNotFoundError(makeSecretKvError('INTERNAL_ERROR', 'delete'))).toBe(false);
    expect(isKvNotFoundError(makeSecretKvError('FORBIDDEN', 'delete'))).toBe(false);
    expect(isKvNotFoundError(makeSecretKvError('UNAVAILABLE', 'get'))).toBe(false);
    expect(isKvNotFoundError(makeSecretKvError('RATE_LIMITED', 'delete'))).toBe(false);
    expect(
      isKvNotFoundError(
        Object.assign(new Error('key not found'), { name: 'KvError', type: 'INTERNAL_ERROR' })
      )
    ).toBe(false);
    expect(isKvNotFoundError(new Error('unexpected backend failure'))).toBe(false);
    expect(isKvNotFoundError(null)).toBe(false);

    // 39A. P6 cleanup fails closed on secret-bearing INTERNAL_ERROR in kv.get AND kv.delete
    const runP6IntGet = 'stg_p248_p6_intget';
    const p6IntGetKv = {
      async get(key: string, opts?: { consistent?: boolean }) {
        if (key === 'stg:p6d:active_run_id') {
          throw makeSecretKvError('INTERNAL_ERROR', 'get');
        }
        return kvStore.get(key, opts);
      },
      async set(k: string, v: unknown) {
        return kvStore.set(k, v);
      },
      async delete(k: string) {
        return kvStore.delete(k);
      },
    };
    const directP6IntGet = await runProbeP6(
      { runId: runP6IntGet, action: 'cleanup' },
      { db, kv: p6IntGetKv }
    );
    expect(directP6IntGet.probe).toBe('P6');
    expect(directP6IntGet.cleaned).toBe(false);
    expect(directP6IntGet.passed).toBe(false);
    expect(JSON.stringify(directP6IntGet)).not.toContain(secretLeak);
    expect(JSON.stringify(directP6IntGet)).toContain('Bearer [REDACTED]');

    const epP6IntGet = createAdminSyntheticProbesHandler({
      db,
      kv: p6IntGetKv,
      nowClock: () => ({ ms: nowSec * 1000, sec: nowSec, iso: new Date(nowSec * 1000).toISOString() }),
    }) as (payload: Record<string, unknown>, ctx: unknown) => Promise<any>;
    const chP6IntGet = await epP6IntGet(
      { action: 'issueChallenge', runId: runP6IntGet, probe: 'P6', targetAction: 'cleanup' },
      ctx
    );
    let p6IntGetErr: any = null;
    try {
      await epP6IntGet(
        { action: 'cleanup', runId: runP6IntGet, probe: 'P6', challenge: chP6IntGet.challenge },
        ctx
      );
    } catch (e) {
      p6IntGetErr = e;
    }
    assertSanitized503EndpointError(p6IntGetErr);
    expect(p6IntGetErr.parameters?.cleanedProbes?.P6?.cleaned).toBe(false);
    expect(p6IntGetErr.parameters?.cleanedProbes?.P6?.passed).toBe(false);

    // P6 cleanup kv.delete INTERNAL_ERROR -> arming key stays armed; verified NOT_FOUND succeeds
    const runP6IntDel = 'stg_p248_p6_intdel';
    await kvStore.set('stg:p6d:active_run_id', runP6IntDel);
    const p6IntDelKv = {
      async get(key: string, opts?: { consistent?: boolean }) {
        return kvStore.get(key, opts);
      },
      async set(k: string, v: unknown) {
        return kvStore.set(k, v);
      },
      async delete(key: string) {
        if (key === 'stg:p6d:active_run_id') {
          throw makeSecretKvError('INTERNAL_ERROR', 'delete');
        }
        return kvStore.delete(key);
      },
    };
    const directP6IntDel = await runProbeP6(
      { runId: runP6IntDel, action: 'cleanup' },
      { db, kv: p6IntDelKv }
    );
    expect(directP6IntDel.cleaned).toBe(false);
    expect(directP6IntDel.passed).toBe(false);
    expect(JSON.stringify(directP6IntDel)).not.toContain(secretLeak);
    expect(await kvStore.get('stg:p6d:active_run_id', { consistent: true })).toBe(runP6IntDel);

    const epP6IntDel = createAdminSyntheticProbesHandler({
      db,
      kv: p6IntDelKv,
      nowClock: () => ({ ms: nowSec * 1000, sec: nowSec, iso: new Date(nowSec * 1000).toISOString() }),
    }) as (payload: Record<string, unknown>, ctx: unknown) => Promise<any>;
    const chP6IntDel = await epP6IntDel(
      { action: 'issueChallenge', runId: runP6IntDel, probe: 'P6', targetAction: 'cleanup' },
      ctx
    );
    let p6IntDelErr: any = null;
    try {
      await epP6IntDel(
        { action: 'cleanup', runId: runP6IntDel, probe: 'P6', challenge: chP6IntDel.challenge },
        ctx
      );
    } catch (e) {
      p6IntDelErr = e;
    }
    assertSanitized503EndpointError(p6IntDelErr);
    expect(await kvStore.get('stg:p6d:active_run_id', { consistent: true })).toBe(runP6IntDel);

    // Verified NOT_FOUND on kv.delete is treated as already absent
    const p6NotFoundRes = await runProbeP6(
      { runId: runP6IntDel, action: 'cleanup' },
      {
        db,
        kv: {
          async get(key: string, opts?: { consistent?: boolean }) {
            return kvStore.get(key, opts);
          },
          async set(k: string, v: unknown) {
            return kvStore.set(k, v);
          },
          async delete() {
            throw Object.assign(new Error('key missing'), { name: 'KvError', type: 'NOT_FOUND' });
          },
        },
      }
    );
    expect(p6NotFoundRes.cleaned).toBe(true);
    expect(p6NotFoundRes.passed).toBe(true);
    await kvStore.delete('stg:p6d:active_run_id');

    // 39B. Endpoint P6D arming-key cleanup INTERNAL_ERROR on consistent read AND on delete -> HTTP 503, never ok: true
    const runP6dIntRead = 'stg_p248_p6d_intrd';
    let p6dIntReadAttempts = 0;
    const epP6dIntRead = createAdminSyntheticProbesHandler({
      db,
      kv: {
        async get(key: string, opts?: { consistent?: boolean }) {
          if (key === 'stg:p6d:active_run_id') {
            p6dIntReadAttempts += 1;
            if (p6dIntReadAttempts >= 2) {
              throw makeSecretKvError('INTERNAL_ERROR', 'p6d_get');
            }
          }
          return kvStore.get(key, opts);
        },
        async set(k: string, v: unknown) {
          return kvStore.set(k, v);
        },
        async delete(k: string) {
          return kvStore.delete(k);
        },
      },
      nowClock: () => ({ ms: nowSec * 1000, sec: nowSec, iso: new Date(nowSec * 1000).toISOString() }),
    }) as (payload: Record<string, unknown>, ctx: unknown) => Promise<any>;
    const chP6dIntRead = await epP6dIntRead(
      { action: 'issueChallenge', runId: runP6dIntRead, probe: 'ALL', targetAction: 'cleanup' },
      ctx
    );
    let p6dIntReadErr: any = null;
    try {
      await epP6dIntRead(
        { action: 'cleanup', runId: runP6dIntRead, probe: 'ALL', challenge: chP6dIntRead.challenge },
        ctx
      );
    } catch (e) {
      p6dIntReadErr = e;
    }
    assertSanitized503EndpointError(p6dIntReadErr);
    expect(p6dIntReadErr.parameters?.cleanedProbes?.P6D_ARMING_KEY?.cleaned).toBe(false);
    expect(p6dIntReadErr.parameters?.cleanedProbes?.P6D_ARMING_KEY?.passed).toBe(false);

    // P6D arming-key delete INTERNAL_ERROR -> arming key remains present in KV
    const runP6dIntDel = 'stg_p248_p6d_intdl';
    await kvStore.set('stg:p6d:active_run_id', runP6dIntDel);
    let p6dIntDelReads = 0;
    const epP6dIntDel = createAdminSyntheticProbesHandler({
      db,
      kv: {
        async get(key: string, opts?: { consistent?: boolean }) {
          if (key === 'stg:p6d:active_run_id') {
            p6dIntDelReads += 1;
            if (p6dIntDelReads === 1) {
              return null; // Let runProbeP6 succeed so endpoint P6D block runs
            }
          }
          return kvStore.get(key, opts);
        },
        async set(k: string, v: unknown) {
          return kvStore.set(k, v);
        },
        async delete(key: string) {
          if (key === 'stg:p6d:active_run_id') {
            throw makeSecretKvError('INTERNAL_ERROR', 'p6d_delete');
          }
          return kvStore.delete(key);
        },
      },
      nowClock: () => ({ ms: nowSec * 1000, sec: nowSec, iso: new Date(nowSec * 1000).toISOString() }),
    }) as (payload: Record<string, unknown>, ctx: unknown) => Promise<any>;
    const chP6dIntDel = await epP6dIntDel(
      { action: 'issueChallenge', runId: runP6dIntDel, probe: 'ALL', targetAction: 'cleanup' },
      ctx
    );
    let p6dIntDelErr: any = null;
    try {
      await epP6dIntDel(
        { action: 'cleanup', runId: runP6dIntDel, probe: 'ALL', challenge: chP6dIntDel.challenge },
        ctx
      );
    } catch (e) {
      p6dIntDelErr = e;
    }
    assertSanitized503EndpointError(p6dIntDelErr);
    expect(p6dIntDelErr.parameters?.cleanedProbes?.P6D_ARMING_KEY?.cleaned).toBe(false);
    expect(await kvStore.get('stg:p6d:active_run_id', { consistent: true })).toBe(runP6dIntDel);
    await kvStore.delete('stg:p6d:active_run_id');

    // 39C. BACKUP cleanup INTERNAL_ERROR on chunk deletion AND manifest deletion -> fails closed, preserves KV state, retries cleanly
    const runBkpInt = 'stg_p248_bkp_int';
    await runProbeBackup(
      { runId: runBkpInt, action: 'backup_seed', parentCount: 3, childrenPerParent: 2, rowsPerChunk: 2 },
      { db, kv: kvStore }
    );
    let bkpExpDone = false;
    while (!bkpExpDone) {
      const exp = await runProbeBackup(
        { runId: runBkpInt, action: 'export_step', maxChunksPerStep: 5 },
        { db, kv: kvStore }
      );
      bkpExpDone = Boolean(exp.done);
    }

    // Fail on chunk:1 with INTERNAL_ERROR
    const bkpChunkIntRes = await runProbeBackup(
      { runId: runBkpInt, action: 'cleanup' },
      {
        db,
        kv: {
          async get(key: string, opts?: { consistent?: boolean }) {
            return kvStore.get(key, opts);
          },
          async set(k: string, v: unknown) {
            return kvStore.set(k, v);
          },
          async delete(key: string) {
            if (key === `stg:backup:${runBkpInt}:chunk:1`) {
              throw makeSecretKvError('INTERNAL_ERROR', 'chunk_delete');
            }
            return kvStore.delete(key);
          },
        },
      }
    );
    expect(bkpChunkIntRes.cleaned).toBe(false);
    expect(bkpChunkIntRes.passed).toBe(false);
    expect(bkpChunkIntRes.deletedChunks).toBe(1); // Only chunk:0 confirmed deleted
    expect(JSON.stringify(bkpChunkIntRes)).not.toContain(secretLeak);
    expect(await kvStore.get(`stg:backup:${runBkpInt}:chunk:1`, { consistent: true })).not.toBeNull();
    expect(await kvStore.get(`stg:backup:${runBkpInt}:manifest`, { consistent: true })).not.toBeNull();

    // Fail on manifest with INTERNAL_ERROR through production endpoint (HTTP 503)
    const epBkpInt = createAdminSyntheticProbesHandler({
      db,
      kv: {
        async get(key: string, opts?: { consistent?: boolean }) {
          return kvStore.get(key, opts);
        },
        async set(k: string, v: unknown) {
          return kvStore.set(k, v);
        },
        async delete(key: string) {
          if (key === `stg:backup:${runBkpInt}:manifest`) {
            throw makeSecretKvError('INTERNAL_ERROR', 'manifest_delete');
          }
          return kvStore.delete(key);
        },
      },
      nowClock: () => ({ ms: nowSec * 1000, sec: nowSec, iso: new Date(nowSec * 1000).toISOString() }),
    }) as (payload: Record<string, unknown>, ctx: unknown) => Promise<any>;
    const chBkpInt = await epBkpInt(
      { action: 'issueChallenge', runId: runBkpInt, probe: 'BACKUP', targetAction: 'cleanup' },
      ctx
    );
    let bkpManifestIntErr: any = null;
    try {
      await epBkpInt(
        { action: 'cleanup', runId: runBkpInt, probe: 'BACKUP', challenge: chBkpInt.challenge },
        ctx
      );
    } catch (e) {
      bkpManifestIntErr = e;
    }
    assertSanitized503EndpointError(bkpManifestIntErr);
    expect(bkpManifestIntErr.parameters?.cleanedProbes?.BACKUP?.cleaned).toBe(false);
    expect(await kvStore.get(`stg:backup:${runBkpInt}:manifest`, { consistent: true })).not.toBeNull();

    // Retry cleanup after fault clears succeeds completely
    const bkpRetryRes = await runProbeBackup(
      { runId: runBkpInt, action: 'cleanup' },
      { db, kv: kvStore }
    );
    expect(bkpRetryRes.cleaned).toBe(true);
    expect(bkpRetryRes.passed).toBe(true);
    expect(await kvStore.get(`stg:backup:${runBkpInt}:manifest`, { consistent: true })).toBeNull();
    expect(
      sqlite.prepare('SELECT id FROM stg_backup_parents WHERE run_id = ?').all(runBkpInt).length
    ).toBe(0);

    // 39E. Endpoint-level backup_seed via createAdminSyntheticProbesHandler:
    // Inject secret-bearing RATE_LIMITED during pre-cleanup -> sanitized HTTP 429, zero DB mutation, retryable
    const runEpSeed = 'stg_p248_ep_seed';
    await runProbeBackup(
      { runId: runEpSeed, action: 'backup_seed', parentCount: 2, childrenPerParent: 2, rowsPerChunk: 2 },
      { db, kv: kvStore }
    );
    let epSeedExpDone = false;
    while (!epSeedExpDone) {
      const exp = await runProbeBackup(
        { runId: runEpSeed, action: 'export_step', maxChunksPerStep: 5 },
        { db, kv: kvStore }
      );
      epSeedExpDone = Boolean(exp.done);
    }
    const parentsBefore = sqlite
      .prepare('SELECT id, label FROM stg_backup_parents WHERE run_id = ? ORDER BY id')
      .all(runEpSeed);
    const childrenBefore = sqlite
      .prepare('SELECT id FROM stg_backup_children WHERE run_id = ? ORDER BY id')
      .all(runEpSeed);
    expect(parentsBefore.length).toBe(2);
    expect(childrenBefore.length).toBe(4);

    const epSeedRl = createAdminSyntheticProbesHandler({
      db,
      kv: {
        async get(key: string, opts?: { consistent?: boolean }) {
          return kvStore.get(key, opts);
        },
        async set(k: string, v: unknown) {
          return kvStore.set(k, v);
        },
        async delete(key: string) {
          if (key === `stg:backup:${runEpSeed}:manifest`) {
            throw makeSecretKvError('RATE_LIMITED', 'seed_precleanup_delete');
          }
          return kvStore.delete(key);
        },
      },
      nowClock: () => ({ ms: nowSec * 1000, sec: nowSec, iso: new Date(nowSec * 1000).toISOString() }),
    }) as (payload: Record<string, unknown>, ctx: unknown) => Promise<any>;

    const chEpSeed = await epSeedRl(
      { action: 'issueChallenge', runId: runEpSeed, probe: 'BACKUP', targetAction: 'backup_seed' },
      ctx
    );
    let epSeedErr: any = null;
    try {
      await epSeedRl(
        {
          action: 'backup_seed',
          runId: runEpSeed,
          probe: 'BACKUP',
          challenge: chEpSeed.challenge,
          params: { parentCount: 4, childrenPerParent: 2 },
        },
        ctx
      );
    } catch (e) {
      epSeedErr = e;
    }
    expect(epSeedErr).toBeInstanceOf(EndpointError);
    expect(epSeedErr.message).toBe('CLEANUP_INCOMPLETE_RATE_LIMITED');
    expect(epSeedErr.parameters?.status).toBe(429);
    expect(epSeedErr.parameters?.seeded).toBe(false);
    expect(epSeedErr.parameters?.cleaned).toBe(false);
    expect(JSON.stringify(epSeedErr.parameters ?? {})).not.toContain(secretLeak);
    expect(String(epSeedErr.message)).not.toContain(secretLeak);
    expect(JSON.stringify(epSeedErr.parameters ?? {})).toContain('Bearer [REDACTED]');

    // Verify ZERO SQLite deletion and ZERO seed insertion occurred; existing rows & KV manifest preserved
    const parentsAfterFail = sqlite
      .prepare('SELECT id, label FROM stg_backup_parents WHERE run_id = ? ORDER BY id')
      .all(runEpSeed);
    const childrenAfterFail = sqlite
      .prepare('SELECT id FROM stg_backup_children WHERE run_id = ? ORDER BY id')
      .all(runEpSeed);
    expect(parentsAfterFail).toEqual(parentsBefore);
    expect(childrenAfterFail).toEqual(childrenBefore);
    expect(await kvStore.get(`stg:backup:${runEpSeed}:manifest`, { consistent: true })).not.toBeNull();

    // Retry endpoint backup_seed after rate limit clears succeeds idempotently
    const epSeedClean = createAdminSyntheticProbesHandler({
      db,
      kv: kvStore,
      nowClock: () => ({ ms: nowSec * 1000, sec: nowSec, iso: new Date(nowSec * 1000).toISOString() }),
    }) as (payload: Record<string, unknown>, ctx: unknown) => Promise<any>;
    const chEpSeedRetry = await epSeedClean(
      { action: 'issueChallenge', runId: runEpSeed, probe: 'BACKUP', targetAction: 'backup_seed' },
      ctx
    );
    const epSeedRetryRes = await epSeedClean(
      {
        action: 'backup_seed',
        runId: runEpSeed,
        probe: 'BACKUP',
        challenge: chEpSeedRetry.challenge,
        params: { parentCount: 4, childrenPerParent: 2 },
      },
      ctx
    );
    expect(epSeedRetryRes.ok).toBe(true);
    expect(epSeedRetryRes.result?.passed).toBe(true);
    expect(
      sqlite.prepare('SELECT id FROM stg_backup_parents WHERE run_id = ?').all(runEpSeed).length
    ).toBe(4);
  });

  // ==========================================================================
  // Phase 1.8.5.1.24.10 — F-01 P6D Cleanup Ordering, F-02 Adversarial KV
  // Classifiers, F-03 Checkpoint & P6F Cleanup, Endpoint backup_seed HTTP 503
  // ==========================================================================

  it('40. Phase 1.8.5.1.24.10: enforces P6D-before-SQLite-wipe ordering, adversarial KV classifier safety, checkpoint DB error propagation, P6F blob cleanup, and endpoint backup_seed HTTP 503', async () => {
    const db = createTgcloudSqliteClient(sqlite);
    const ctx = makeOwnerCtx(nowSec);
    const iso = new Date(nowSec * 1000).toISOString();
    const secretLeak = 'super_secret_p2410_tok_999';
    const makeSecretKvError = (type: string, op: string) =>
      Object.assign(new Error(`${type} Bearer ${secretLeak} on ${op}`), {
        name: 'KvError',
        type,
        description: `KV ${type} Bearer ${secretLeak} on ${op}`,
      });

    // ------------------------------------------------------------------------
    // 40A. F-01: P6D ordering in ALL cleanup — NO SQLite wipe before P6D KV
    // read/delete succeeds; canary rows survive all 4 failure cases and are
    // wiped ONLY after P6D succeeds.
    // ------------------------------------------------------------------------
    const p6dCases: Array<{
      label: string;
      runId: string;
      phase: 'read' | 'delete';
      errType: 'RATE_LIMITED' | 'INTERNAL_ERROR';
      expectedCode: string;
      expectedStatus: number;
    }> = [
      {
        label: 'read_RL',
        runId: 'stg_p2410_p6d_rdrl',
        phase: 'read',
        errType: 'RATE_LIMITED',
        expectedCode: 'CLEANUP_INCOMPLETE_RATE_LIMITED',
        expectedStatus: 429,
      },
      {
        label: 'read_INT',
        runId: 'stg_p2410_p6d_rdint',
        phase: 'read',
        errType: 'INTERNAL_ERROR',
        expectedCode: 'CLEANUP_INCOMPLETE_KV_ERROR',
        expectedStatus: 503,
      },
      {
        label: 'del_RL',
        runId: 'stg_p2410_p6d_dlrl',
        phase: 'delete',
        errType: 'RATE_LIMITED',
        expectedCode: 'CLEANUP_INCOMPLETE_RATE_LIMITED',
        expectedStatus: 429,
      },
      {
        label: 'del_INT',
        runId: 'stg_p2410_p6d_dlint',
        phase: 'delete',
        errType: 'INTERNAL_ERROR',
        expectedCode: 'CLEANUP_INCOMPLETE_KV_ERROR',
        expectedStatus: 503,
      },
    ];

    for (const tc of p6dCases) {
      await kvStore.set('stg:p6d:active_run_id', tc.runId);
      // Pre-seed SQLite canary rows in stg_probe_control and stg_probe_events
      sqlite
        .prepare(
          `INSERT INTO stg_probe_control (id, run_id, kind, item_key, owner_telegram_id, probe, status, payload_json, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          `${tc.runId}:run_summary:p6d_order_canary`,
          tc.runId,
          'run_summary',
          'p6d_order_canary',
          String(OWNER_ID),
          'P1',
          'completed',
          '{"canary":"p6d_ordering"}',
          iso,
          iso
        );
      sqlite
        .prepare(
          `INSERT INTO stg_probe_events (run_id, kind, step_key, payload_json, created_at)
           VALUES (?, ?, ?, ?, ?)`
        )
        .run(tc.runId, 'p6d_order_canary', 'step_canary', '{"canary":true}', iso);

      let readCount = 0;
      const epFail = createAdminSyntheticProbesHandler({
        db,
        kv: {
          async get(key: string, opts?: { consistent?: boolean }) {
            if (key === 'stg:p6d:active_run_id') {
              readCount += 1;
              // 1st read is inside runProbeP6 -> return null so endpoint's P6D block executes
              if (readCount === 1) return null;
              if (tc.phase === 'read') {
                throw makeSecretKvError(tc.errType, `p6d_${tc.label}`);
              }
              return tc.runId;
            }
            return kvStore.get(key, opts);
          },
          async set(k: string, v: unknown) {
            return kvStore.set(k, v);
          },
          async delete(key: string) {
            if (key === 'stg:p6d:active_run_id' && tc.phase === 'delete') {
              throw makeSecretKvError(tc.errType, `p6d_${tc.label}`);
            }
            return kvStore.delete(key);
          },
        },
        nowClock: () => ({ ms: nowSec * 1000, sec: nowSec, iso }),
      }) as (payload: Record<string, unknown>, ctx: unknown) => Promise<any>;

      const chFail = await epFail(
        { action: 'issueChallenge', runId: tc.runId, probe: 'ALL', targetAction: 'cleanup' },
        ctx
      );
      let caught: any = null;
      try {
        await epFail(
          { action: 'cleanup', runId: tc.runId, probe: 'ALL', challenge: chFail.challenge },
          ctx
        );
      } catch (e) {
        caught = e;
      }

      expect(caught, `${tc.label}: must throw EndpointError`).toBeInstanceOf(EndpointError);
      expect(caught.message, `${tc.label}: error code`).toBe(tc.expectedCode);
      expect(caught.parameters?.status, `${tc.label}: HTTP status`).toBe(tc.expectedStatus);
      expect(caught.parameters?.cleaned, `${tc.label}: cleaned must be false`).toBe(false);
      expect(caught.parameters?.cleanedProbes?.P6D_ARMING_KEY?.cleaned).toBe(false);
      expect(caught.parameters?.cleanedProbes?.P6D_ARMING_KEY?.passed).toBe(false);
      expect(JSON.stringify(caught.parameters ?? {})).not.toContain(secretLeak);
      expect(JSON.stringify(caught.parameters ?? {})).toContain('Bearer [REDACTED]');

      // CRITICAL F-01 PROOF: Both SQLite canary rows MUST survive every failed P6D cleanup
      const ctrlRows = sqlite
        .prepare('SELECT id FROM stg_probe_control WHERE run_id = ? AND kind = ?')
        .all(tc.runId, 'run_summary');
      const evtRows = sqlite
        .prepare('SELECT id FROM stg_probe_events WHERE run_id = ? AND kind = ?')
        .all(tc.runId, 'p6d_order_canary');
      expect(ctrlRows.length, `${tc.label}: stg_probe_control canary must survive`).toBe(1);
      expect(evtRows.length, `${tc.label}: stg_probe_events canary must survive`).toBe(1);
      expect(await kvStore.get('stg:p6d:active_run_id', { consistent: true })).toBe(tc.runId);

      // Now clear the fault: cleanup succeeds and removes BOTH canary rows and arming key
      const epClean = createAdminSyntheticProbesHandler({
        db,
        kv: kvStore,
        nowClock: () => ({ ms: nowSec * 1000, sec: nowSec, iso }),
      }) as (payload: Record<string, unknown>, ctx: unknown) => Promise<any>;
      const chClean = await epClean(
        { action: 'issueChallenge', runId: tc.runId, probe: 'ALL', targetAction: 'cleanup' },
        ctx
      );
      const cleanRes = await epClean(
        { action: 'cleanup', runId: tc.runId, probe: 'ALL', challenge: chClean.challenge },
        ctx
      );
      expect(cleanRes.ok, `${tc.label}: retry cleanup succeeds`).toBe(true);
      expect(await kvStore.get('stg:p6d:active_run_id', { consistent: true })).toBeNull();
      expect(
        sqlite
          .prepare('SELECT id FROM stg_probe_control WHERE run_id = ? AND kind = ?')
          .all(tc.runId, 'run_summary').length
      ).toBe(0);
      expect(
        sqlite
          .prepare('SELECT id FROM stg_probe_events WHERE run_id = ? AND kind = ?')
          .all(tc.runId, 'p6d_order_canary').length
      ).toBe(0);
    }

    // ------------------------------------------------------------------------
    // 40B. F-02: Adversarial KV classifier matrix (isKvNotFoundError &
    // isKvRateLimitedError + serializeSafeError null-prototype safety)
    // ------------------------------------------------------------------------
    const throwingTypeGetter = {};
    Object.defineProperty(throwingTypeGetter, 'type', {
      enumerable: true,
      get() {
        throw new Error('throwing type getter');
      },
    });
    const throwingConflictStatusGetter: Record<string, unknown> = { type: 'NOT_FOUND' };
    Object.defineProperty(throwingConflictStatusGetter, 'status', {
      enumerable: true,
      get() {
        throw new Error('throwing status getter');
      },
    });
    const throwingRlCodeGetter: Record<string, unknown> = { type: 'RATE_LIMITED' };
    Object.defineProperty(throwingRlCodeGetter, 'code', {
      enumerable: true,
      get() {
        throw new Error('throwing code getter');
      },
    });
    const hostileProxy = new Proxy(
      {},
      {
        getOwnPropertyDescriptor() {
          throw new Error('hostile proxy trap');
        },
      }
    );

    const mustRejectBoth: Array<[string, unknown]> = [
      // Conflicting NOT_FOUND combinations
      ['type_NOT_FOUND_code_INTERNAL', { type: 'NOT_FOUND', code: 'INTERNAL_ERROR' }],
      ['type_NOT_FOUND_status_500', { type: 'NOT_FOUND', status: 500 }],
      ['code_NOT_FOUND_status_503', { code: 'NOT_FOUND', status: 503 }],
      ['status_404_statusCode_500', { status: 404, statusCode: 500 }],
      ['type_NOT_FOUND_status_429', { type: 'NOT_FOUND', status: 429 }],
      ['msg_INTERNAL_and_not_found', new Error('INTERNAL_ERROR: key not found in shard')],
      ['msg_FORBIDDEN_and_NOT_FOUND', new Error('FORBIDDEN: NOT_FOUND in ACL')],
      // Conflicting RATE_LIMITED combinations
      ['type_RL_code_INTERNAL', { type: 'RATE_LIMITED', code: 'INTERNAL_ERROR' }],
      ['type_RL_status_500', { type: 'RATE_LIMITED', status: 500 }],
      ['code_RL_status_503', { code: 'RATE_LIMITED', status: 503 }],
      ['status_429_statusCode_500', { status: 429, statusCode: 500 }],
      ['type_INTERNAL_status_429', { type: 'INTERNAL_ERROR', status: 429 }],
      ['msg_INTERNAL_and_RL', new Error('INTERNAL_ERROR: RATE_LIMITED upstream')],
      // Non-primitive / coercion values
      ['array_type_NOT_FOUND', { type: ['NOT_FOUND'] }],
      ['array_type_RL', { type: ['RATE_LIMITED'] }],
      ['array_status_404', { status: [404] }],
      ['array_status_429', { status: [429] }],
      ['valueOf_status_404', { status: { valueOf: () => 404 } }],
      ['valueOf_status_429', { status: { valueOf: () => 429 } }],
      ['fn_type_NOT_FOUND', { type: () => 'NOT_FOUND' }],
      ['fn_code_RL', { code: () => 'RATE_LIMITED' }],
      ['symbol_type', { type: Symbol('NOT_FOUND') }],
      ['status_NaN', { status: Number.NaN }],
      ['status_Infinity', { status: Number.POSITIVE_INFINITY }],
      // Inherited properties
      ['inherited_type_NOT_FOUND', Object.create({ type: 'NOT_FOUND' })],
      ['inherited_status_404', Object.create({ status: 404 })],
      ['inherited_type_RL', Object.create({ type: 'RATE_LIMITED' })],
      ['inherited_status_429', Object.create({ status: 429 })],
      ['inherited_err_msg_NOT_FOUND', Object.create(new Error('KV key not found'))],
      ['inherited_err_msg_RL', Object.create(new Error('RATE_LIMITED'))],
      // Null-prototype objects & values
      ['null_proto_obj', Object.create(null)],
      ['null_proto_type', { type: Object.create(null) }],
      ['null_proto_code', { code: Object.create(null) }],
      ['null_proto_status', { status: Object.create(null) }],
      ['null_proto_desc', { description: Object.create(null) }],
      // Throwing getters & hostile proxies
      ['throwing_type_getter', throwingTypeGetter],
      ['throwing_conflict_status_getter', throwingConflictStatusGetter],
      ['throwing_rl_code_getter', throwingRlCodeGetter],
      ['hostile_proxy', hostileProxy],
      // Generic errors & unknown KvError
      ['generic_error', new Error('unexpected backend failure')],
      ['unknown_kv_error', { name: 'KvError', type: 'UNKNOWN_BACKEND_FAULT' }],
      ['null', null],
      ['undefined', undefined],
      ['empty_obj', {}],
      ['plain_obj_msg_404', { message: 'key not found' }],
    ];

    for (const [label, input] of mustRejectBoth) {
      expect(() => isKvNotFoundError(input), `isKvNotFoundError must not throw on ${label}`).not.toThrow();
      expect(() => isKvRateLimitedError(input), `isKvRateLimitedError must not throw on ${label}`).not.toThrow();
      expect(() => serializeSafeError(input), `serializeSafeError must not throw on ${label}`).not.toThrow();
      expect(isKvNotFoundError(input), `isKvNotFoundError must reject ${label}`).toBe(false);
      expect(isKvRateLimitedError(input), `isKvRateLimitedError must reject ${label}`).toBe(false);
    }

    // Valid NOT_FOUND representations
    const validNotFound: unknown[] = [
      { name: 'KvError', type: 'NOT_FOUND' },
      { name: 'KvError', code: 'KEY_NOT_FOUND' },
      { type: 'NOT_FOUND', code: 'KEY_NOT_FOUND', status: 404, statusCode: 404 },
      { status: 404 },
      { statusCode: '404' },
      new Error('KV key not found'),
      { description: 'NOT_FOUND' },
    ];
    for (const input of validNotFound) {
      expect(isKvNotFoundError(input)).toBe(true);
      expect(isKvRateLimitedError(input)).toBe(false);
    }

    // Valid RATE_LIMITED representations
    const validRateLimited: unknown[] = [
      { name: 'KvError', type: 'RATE_LIMITED' },
      { name: 'KvError', code: 'TOO_MANY_REQUESTS' },
      { type: 'RATE_LIMITED', status: 429, statusCode: 429 },
      { status: 429 },
      { statusCode: '429' },
      new Error('RATE_LIMITED exceeded'),
      { description: 'HTTP 429' },
    ];
    for (const input of validRateLimited) {
      expect(isKvRateLimitedError(input)).toBe(true);
      expect(isKvNotFoundError(input)).toBe(false);
    }

    // ------------------------------------------------------------------------
    // 40C. F-03A: Backup checkpoint read propagates SQLite SELECT errors
    // instead of swallowing them; corrupt JSON remains isolated.
    // ------------------------------------------------------------------------
    const runCpErr = 'stg_p2410_cp_sel';
    await runProbeBackup(
      { runId: runCpErr, action: 'backup_seed', parentCount: 2, childrenPerParent: 1, rowsPerChunk: 2 },
      { db, kv: kvStore }
    );
    const selectFailingDb = new Proxy(db, {
      get(target, prop, receiver) {
        if (prop === 'select') {
          return () => ({
            from() {
              return {
                where() {
                  return Promise.reject(new Error('SQLITE_CORRUPT_CHECKPOINT_SELECT'));
                },
              };
            },
          });
        }
        return Reflect.get(target, prop, receiver);
      },
    });
    await expect(
      runProbeBackup({ runId: runCpErr, action: 'cleanup' }, { db: selectFailingDb, kv: kvStore })
    ).rejects.toThrow('SQLITE_CORRUPT_CHECKPOINT_SELECT');

    // Corrupt checkpoint JSON (without DB failure) is still safely isolated by readCheckpoint
    sqlite
      .prepare(
        `UPDATE stg_probe_control SET payload_json = '{not-valid-json'
         WHERE run_id = ? AND kind = 'backup_checkpoint' AND item_key = 'export'`
      )
      .run(runCpErr);
    const cpCorruptCleanup = await runProbeBackup(
      { runId: runCpErr, action: 'cleanup' },
      { db, kv: kvStore }
    );
    expect(cpCorruptCleanup.cleaned).toBe(true);
    expect(cpCorruptCleanup.passed).toBe(true);

    // ------------------------------------------------------------------------
    // 40D. F-03B: P6F blob cleanup reports RATE_LIMITED and INTERNAL_ERROR
    // without false success and preserves primary get error when both fail.
    // ------------------------------------------------------------------------
    for (const delErrType of ['RATE_LIMITED', 'INTERNAL_ERROR'] as const) {
      const runP6fDel = `stg_p2410_p6f_${delErrType === 'RATE_LIMITED' ? 'rl' : 'int'}`;
      const p6fRes = await runProbeP6(
        { runId: runP6fDel, action: 'p6f_ceilings' },
        {
          db,
          kv: {
            async get(k: string, opts?: { consistent?: boolean }) {
              return kvStore.get(k, opts);
            },
            async set(k: string, v: unknown) {
              return kvStore.set(k, v);
            },
            async delete(k: string) {
              if (k === `stg:p6f:${runP6fDel}:blob`) {
                throw makeSecretKvError(delErrType, 'p6f_blob_delete');
              }
              return kvStore.delete(k);
            },
          },
        }
      );
      expect(p6fRes.passed, `P6F must NOT report passed on ${delErrType} blob delete`).toBe(false);
      expect(p6fRes.cleaned, `P6F must report cleaned=false on ${delErrType}`).toBe(false);
      expect(p6fRes.checks?.blobCleanup?.cleaned).toBe(false);
      expect(p6fRes.checks?.blobCleanup?.errorKind).toBe(
        delErrType === 'RATE_LIMITED' ? 'RATE_LIMITED' : 'KV_ERROR'
      );
      expect(JSON.stringify(p6fRes)).not.toContain(secretLeak);
      expect(JSON.stringify(p6fRes)).toContain('Bearer [REDACTED]');
      expect(await kvStore.get(`stg:p6f:${runP6fDel}:blob`, { consistent: true })).not.toBeNull();
      await kvStore.delete(`stg:p6f:${runP6fDel}:blob`);
    }

    // Both primary get AND blob delete fail -> primary error preserved AND incomplete cleanup reported
    const runP6fBoth = 'stg_p2410_p6f_both';
    const p6fBothRes = await runProbeP6(
      { runId: runP6fBoth, action: 'p6f_ceilings' },
      {
        db,
        kv: {
          async get(k: string) {
            if (k === `stg:p6f:${runP6fBoth}:blob`) {
              throw Object.assign(new Error(`PRIMARY_GET_FAULT Bearer ${secretLeak}`), {
                name: 'KvError',
                type: 'UNAVAILABLE',
              });
            }
            return kvStore.get(k);
          },
          async set(k: string, v: unknown) {
            return kvStore.set(k, v);
          },
          async delete(k: string) {
            if (k === `stg:p6f:${runP6fBoth}:blob`) {
              throw makeSecretKvError('INTERNAL_ERROR', 'p6f_both_delete');
            }
            return kvStore.delete(k);
          },
        },
      }
    );
    expect(p6fBothRes.passed).toBe(false);
    expect(p6fBothRes.cleaned).toBe(false);
    expect(p6fBothRes.checks?.error?.code).toBe('UNAVAILABLE');
    expect(p6fBothRes.checks?.error?.message).toContain('PRIMARY_GET_FAULT');
    expect(p6fBothRes.checks?.blobCleanup?.cleaned).toBe(false);
    expect(p6fBothRes.checks?.blobCleanup?.errorKind).toBe('KV_ERROR');
    expect(JSON.stringify(p6fBothRes)).not.toContain(secretLeak);
    await kvStore.delete(`stg:p6f:${runP6fBoth}:blob`);

    // ------------------------------------------------------------------------
    // 40E. Endpoint backup_seed non-rate-limited KV failure -> HTTP 503,
    // seeded: false, cleaned: false, zero run_summary persisted, intact SQLite
    // & KV, and clean idempotent retry.
    // ------------------------------------------------------------------------
    const runSeed503 = 'stg_p2410_seed503';
    await runProbeBackup(
      { runId: runSeed503, action: 'backup_seed', parentCount: 2, childrenPerParent: 2, rowsPerChunk: 2 },
      { db, kv: kvStore }
    );
    let seed503ExpDone = false;
    while (!seed503ExpDone) {
      const exp = await runProbeBackup(
        { runId: runSeed503, action: 'export_step', maxChunksPerStep: 5 },
        { db, kv: kvStore }
      );
      seed503ExpDone = Boolean(exp.done);
    }
    const seed503ParentsBefore = sqlite
      .prepare('SELECT id, label FROM stg_backup_parents WHERE run_id = ? ORDER BY id')
      .all(runSeed503);
    const seed503ChildrenBefore = sqlite
      .prepare('SELECT id FROM stg_backup_children WHERE run_id = ? ORDER BY id')
      .all(runSeed503);
    const seed503SummariesBefore = sqlite
      .prepare('SELECT id FROM stg_probe_control WHERE run_id = ? AND kind = ?')
      .all(runSeed503, 'run_summary');
    expect(seed503SummariesBefore.length).toBe(0);

    const epSeed503 = createAdminSyntheticProbesHandler({
      db,
      kv: {
        async get(k: string, opts?: { consistent?: boolean }) {
          return kvStore.get(k, opts);
        },
        async set(k: string, v: unknown) {
          return kvStore.set(k, v);
        },
        async delete(k: string) {
          if (k === `stg:backup:${runSeed503}:manifest`) {
            throw makeSecretKvError('INTERNAL_ERROR', 'seed503_manifest_delete');
          }
          return kvStore.delete(k);
        },
      },
      nowClock: () => ({ ms: nowSec * 1000, sec: nowSec, iso }),
    }) as (payload: Record<string, unknown>, ctx: unknown) => Promise<any>;

    const chSeed503 = await epSeed503(
      { action: 'issueChallenge', runId: runSeed503, probe: 'BACKUP', targetAction: 'backup_seed' },
      ctx
    );
    let seed503Err: any = null;
    try {
      await epSeed503(
        {
          action: 'backup_seed',
          runId: runSeed503,
          probe: 'BACKUP',
          challenge: chSeed503.challenge,
          params: { parentCount: 4, childrenPerParent: 2 },
        },
        ctx
      );
    } catch (e) {
      seed503Err = e;
    }

    expect(seed503Err).toBeInstanceOf(EndpointError);
    expect(seed503Err.message).toBe('CLEANUP_INCOMPLETE_KV_ERROR');
    expect(seed503Err.parameters?.status).toBe(503);
    expect(seed503Err.parameters?.seeded).toBe(false);
    expect(seed503Err.parameters?.cleaned).toBe(false);
    expect(JSON.stringify(seed503Err.parameters ?? {})).not.toContain(secretLeak);
    expect(JSON.stringify(seed503Err.parameters ?? {})).toContain('Bearer [REDACTED]');

    // Zero run_summary persisted, SQLite rows & KV manifest completely untouched
    expect(
      sqlite
        .prepare('SELECT id FROM stg_probe_control WHERE run_id = ? AND kind = ?')
        .all(runSeed503, 'run_summary').length
    ).toBe(0);
    expect(
      sqlite
        .prepare('SELECT id, label FROM stg_backup_parents WHERE run_id = ? ORDER BY id')
        .all(runSeed503)
    ).toEqual(seed503ParentsBefore);
    expect(
      sqlite
        .prepare('SELECT id FROM stg_backup_children WHERE run_id = ? ORDER BY id')
        .all(runSeed503)
    ).toEqual(seed503ChildrenBefore);
    expect(await kvStore.get(`stg:backup:${runSeed503}:manifest`, { consistent: true })).not.toBeNull();

    // Retry after clearing fault succeeds idempotently and persists summary
    const epSeed503Ok = createAdminSyntheticProbesHandler({
      db,
      kv: kvStore,
      nowClock: () => ({ ms: nowSec * 1000, sec: nowSec, iso }),
    }) as (payload: Record<string, unknown>, ctx: unknown) => Promise<any>;
    const chSeed503Retry = await epSeed503Ok(
      { action: 'issueChallenge', runId: runSeed503, probe: 'BACKUP', targetAction: 'backup_seed' },
      ctx
    );
    const seed503RetryRes = await epSeed503Ok(
      {
        action: 'backup_seed',
        runId: runSeed503,
        probe: 'BACKUP',
        challenge: chSeed503Retry.challenge,
        params: { parentCount: 4, childrenPerParent: 2 },
      },
      ctx
    );
    expect(seed503RetryRes.ok).toBe(true);
    expect(seed503RetryRes.result?.passed).toBe(true);
    expect(
      sqlite.prepare('SELECT id FROM stg_backup_parents WHERE run_id = ?').all(runSeed503).length
    ).toBe(4);
    expect(
      sqlite
        .prepare('SELECT id FROM stg_probe_control WHERE run_id = ? AND kind = ?')
        .all(runSeed503, 'run_summary').length
    ).toBe(1);
  });
});
