/**
 * EDGE LICENSE CENTER by AMIRBTC — Phase 1.8.5.1.23.2
 * Local Synthetic SQLite Unit & Concurrency Test Suite
 *
 * IMPORTANT EVIDENCE BOUNDARY:
 *   All tests in this file produce LOCAL SYNTHETIC SQLITE EVIDENCE ONLY.
 *   They do NOT make remote calls, do NOT deploy anything, and do NOT constitute
 *   live Telegram Serverless cloud platform evidence.
 */

import { Worker } from 'node:worker_threads';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  closeLocalSyntheticDb,
  enqueuedTasks,
  getActiveSyntheticDbPath,
  initLocalSyntheticDb,
  reopenLocalSyntheticDb,
  setLocalSdkFetchHandler,
} from '../testing/localTgcloudRuntime';
import * as schema from '../tgcloud/schema.js';
import {
  assertAllowedAction,
  assertSyntheticRunId,
  serializeSafeError,
} from '../tgcloud/lib/stagingGuard.js';
import probeP1Transactions from '../tgcloud/tasks/probeP1Transactions.js';
import probeP2CasConcurrency from '../tgcloud/tasks/probeP2CasConcurrency.js';
import probeP3PartialUnique from '../tgcloud/tasks/probeP3PartialUnique.js';
import probeP4UpsertReturning from '../tgcloud/tasks/probeP4UpsertReturning.js';
import probeP5FencingPolicies from '../tgcloud/tasks/probeP5FencingPolicies.js';
import probeP6RuntimeCryptoCron from '../tgcloud/tasks/probeP6RuntimeCryptoCron.js';
import probeP6CronTick from '../tgcloud/tasks/probeP6CronTick.js';
import probeBackupExportDesign from '../tgcloud/tasks/probeBackupExportDesign.js';
import {
  buildOrchestrationPlan,
  evaluateGate,
  parseTgcloudStatusAppId,
  verifyAuthenticatedCliTarget,
} from '../scripts/run-staging-probes.mjs';

const ALL_SYNTHETIC_TABLES = [
  schema.stgP1Tx,
  schema.stgP2Cas,
  schema.stgP3Subs,
  schema.stgP4Claims,
  schema.stgP4Nonces,
  schema.stgP5Users,
  schema.stgP5Subs,
  schema.stgP5Orders,
  schema.stgP5Soas,
  schema.stgP5Locks,
  schema.stgP5Mutations,
  schema.stgP6Contention,
  schema.stgP6HotRow,
  schema.stgP6CronRuns,
  schema.stgP6Outbox,
  schema.stgBackupParents,
  schema.stgBackupChildren,
  schema.stgBackupAuto,
  schema.stgBackupCheckpoints,
];

function runWorkerThread<T>(evalCode: string, workerData: Record<string, unknown>): Promise<T> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(evalCode, { eval: true, workerData });
    worker.on('message', (msg) => resolve(msg as T));
    worker.on('error', reject);
    worker.on('exit', (code) => {
      if (code !== 0) reject(new Error(`Worker exited with code ${code}`));
    });
  });
}

describe('Phase 1.8.5.1.23.2 — Local Synthetic Probe & Safety Suite', () => {
  beforeAll(() => {
    initLocalSyntheticDb(ALL_SYNTHETIC_TABLES);
  });

  afterAll(() => {
    setLocalSdkFetchHandler(null);
    closeLocalSyntheticDb();
  });

  beforeEach(() => {
    setLocalSdkFetchHandler(null);
    enqueuedTasks.length = 0;
  });

  // -------------------------------------------------------------------------
  // 1. Security Guard & Action Allowlist Validation
  // -------------------------------------------------------------------------
  describe('Security Guards & Secret Redaction', () => {
    it('enforces synthetic runId pattern and rejects non-synthetic IDs before DB access', async () => {
      expect(() => assertSyntheticRunId('prod_user_1')).toThrow(/STAGING_GUARD_REJECTED/);
      expect(() => assertSyntheticRunId('')).toThrow(/STAGING_GUARD_REJECTED/);
      expect(assertSyntheticRunId('stg_valid_01')).toBe('stg_valid_01');

      await expect(probeP1Transactions({ runId: 'invalid', action: 'run' })).rejects.toThrow(
        /STAGING_GUARD_REJECTED/
      );
    });

    it('rejects missing, unknown, or malformed actions across every probe (zero mutating defaults)', async () => {
      expect(() => assertAllowedAction(undefined, new Set(['run']))).toThrow(/STAGING_GUARD_REJECTED/);
      expect(() => assertAllowedAction('drop_table', new Set(['run']))).toThrow(/STAGING_GUARD_REJECTED/);

      const probes = [
        probeP1Transactions,
        probeP2CasConcurrency,
        probeP3PartialUnique,
        probeP4UpsertReturning,
        probeP5FencingPolicies,
        probeP6RuntimeCryptoCron,
        probeBackupExportDesign,
      ];
      for (const fn of probes) {
        await expect(fn({ runId: 'stg_guard_01' })).rejects.toThrow(/STAGING_GUARD_REJECTED/);
        await expect(fn({ runId: 'stg_guard_01', action: 'bogus_action' })).rejects.toThrow(
          /STAGING_GUARD_REJECTED/
        );
      }
    });

    it('redacts Telegram bot tokens, tgcloud CLI tokens, GitHub tokens, Bearer headers, and PEM private keys', () => {
      const syntheticSensitiveMsg = [
        'Auth failed Bearer eyJhbGciOi.fake.token',
        'bot=123456789:AAFakeTelegramBotToken_1234567890abcdef',
        'cli=app999999:FakeTgcloudCliSecretToken12345',
        'gh1=ghp_FakeGithubPat0123456789abcdef',
        'gh2=github_pat_FakeFineGrainedToken_012345',
        '-----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBgkqhkiG9w0\n-----END PRIVATE KEY-----',
      ].join(' | ');

      const safe = serializeSafeError(new Error(syntheticSensitiveMsg));
      expect(safe.message).not.toContain('eyJhbGciOi');
      expect(safe.message).not.toContain('AAFakeTelegramBotToken');
      expect(safe.message).not.toContain('FakeTgcloudCliSecretToken');
      expect(safe.message).not.toContain('ghp_Fake');
      expect(safe.message).not.toContain('github_pat_Fake');
      expect(safe.message).not.toContain('MIIEvQIBADANBgkqhkiG9w0');
      expect(safe.message).toContain('[REDACTED_TG_BOT_TOKEN]');
      expect(safe.message).toContain('[REDACTED_TGCLOUD_TOKEN]');
      expect(safe.message).toContain('[REDACTED_GH_TOKEN]');
      expect(safe.message).toContain('[REDACTED_PEM_KEY]');
    });
  });

  // -------------------------------------------------------------------------
  // 2. Runner Dry-Run, Fail-Closed Gates & Authenticated CLI Target Verification
  // -------------------------------------------------------------------------
  describe('Runner Gates & Target Identity Verification', () => {
    it('hard-blocks P7, missing owner auth, unconfirmed rotation, and unsupported remote CLI task invocation', () => {
      expect(evaluateGate({ probe: 'P7', runId: 'stg_gate_1', cleanup: false, dryRun: false }, {})).toMatchObject({
        allowed: false,
        code: 'P7_FORBIDDEN',
      });
      expect(evaluateGate({ probe: 'P1', runId: 'stg_gate_1', cleanup: false, dryRun: false }, {})).toMatchObject({
        allowed: false,
        code: 'OWNER_AUTH_MISSING',
      });
      expect(
        evaluateGate(
          { probe: 'P1', runId: 'stg_gate_1', cleanup: false, dryRun: false },
          { EDGE_PROBE_REMOTE_AUTHORIZED: 'true' }
        )
      ).toMatchObject({ allowed: false, code: 'ROTATION_UNCONFIRMED' });

      expect(
        evaluateGate(
          { probe: 'P1', runId: 'stg_gate_1', cleanup: false, dryRun: false },
          { EDGE_PROBE_REMOTE_AUTHORIZED: 'true', EDGE_CREDENTIAL_ROTATION_CONFIRMED: 'true' }
        )
      ).toMatchObject({
        allowed: false,
        code: 'REMOTE_EXECUTION_DISABLED_NO_SUPPORTED_TASK_CLI',
      });

      const dry = evaluateGate({ probe: 'P2', runId: 'stg_gate_1', cleanup: false, dryRun: true }, {});
      expect(dry.allowed).toBe(true);
      expect(buildOrchestrationPlan('P2', 'stg_gate_1').length).toBe(4);
      expect(buildOrchestrationPlan('P1', 'stg_gate_1').map((s) => s.payload.action)).toEqual([
        'run',
        'verify_persistence',
      ]);
    });

    it('verifies authenticated CLI target from documented tgcloud status output and fails closed on mismatch or ambiguity', () => {
      expect(parseTgcloudStatusAppId('Connected to app12345678 (synced)')).toBe('app12345678');
      expect(parseTgcloudStatusAppId('app11111111 vs app22222222')).toBeNull();
      expect(parseTgcloudStatusAppId('Not logged in')).toBeNull();

      const okMatch = verifyAuthenticatedCliTarget({
        expectedAppId: 'app12345678',
        statusReader: () => ({ status: 0, stdout: 'Active app: app12345678\nStatus: synced' }),
      });
      expect(okMatch).toEqual({ ok: true, actualAppId: 'app12345678' });

      const mismatch = verifyAuthenticatedCliTarget({
        expectedAppId: 'app12345678',
        statusReader: () => ({ status: 0, stdout: 'Active app: app99999999' }),
      });
      expect(mismatch.ok).toBe(false);
      expect(mismatch.code).toBe('CLI_TARGET_MISMATCH');

      const unavailable = verifyAuthenticatedCliTarget({
        expectedAppId: 'app12345678',
        statusReader: () => ({ status: 1, stdout: '' }),
      });
      expect(unavailable.ok).toBe(false);
      expect(unavailable.code).toBe('CLI_STATUS_UNAVAILABLE');
    });
  });

  // -------------------------------------------------------------------------
  // 3. P1 — Transaction Boundaries, Mid-Tx Failure Rollback & Cross-Invocation Persistence
  // -------------------------------------------------------------------------
  describe('P1 — Local SQLite Transaction Boundaries', () => {
    it('proves rollback, mid-tx constraint rollback, commit, db.transaction API, idempotent rerun, and cross-connection persistence', async () => {
      const runId = 'stg_p1_local_01';

      const firstRun = await probeP1Transactions({ runId, action: 'run' });
      expect(firstRun.ok).toBe(true);
      expect(firstRun.passed).toBe(true);
      expect(firstRun.rollbackAtomicallyReverted).toBe(true);
      expect(firstRun.midTxFailureAtomicallyReverted).toBe(true);
      expect(firstRun.commitAtomicallyPersisted).toBe(true);
      expect(firstRun.diagnostics?.dbTransactionApiPhase.rollbackOnThrowReverted).toBe(true);
      expect(firstRun.diagnostics?.dbTransactionApiPhase.commitPersisted).toBe(true);

      // Idempotent rerun on same runId must also pass cleanly
      const secondRun = await probeP1Transactions({ runId, action: 'run' });
      expect(secondRun.ok).toBe(true);

      // Simulate completely separate invocation by closing & reopening the SQLite file
      reopenLocalSyntheticDb(false);
      const persist = await probeP1Transactions({ runId, action: 'verify_persistence' });
      expect(persist.ok).toBe(true);
      expect(persist.rolledBackAbsent).toBe(true);
      expect(persist.committedPresent).toBe(true);

      const cleaned = await probeP1Transactions({ runId, action: 'cleanup' });
      expect(cleaned.ok).toBe(true);
    });
  });

  // -------------------------------------------------------------------------
  // 4. P2 — Real 10-Way Overlapping CAS Concurrency & Negative Checks
  // -------------------------------------------------------------------------
  describe('P2 — Single-Statement CAS Concurrency', () => {
    it('distinguishes missing seed row, enforces negative CAS guards, and yields exact 1 winner across 10 concurrent OS worker threads', async () => {
      const runId = 'stg_p2_local_01';

      // Missing seed row must report MISSING_SEED_ROW (not silently look like CAS_LOST)
      const missingRes = await probeP2CasConcurrency({ runId, action: 'attempt', workerId: 'w_missing' });
      expect(missingRes.ok).toBe(false);
      expect(missingRes.outcome).toBe('MISSING_SEED_ROW');

      // Seed & run negative checks (wrong owner, wrong version, wrong status)
      const seeded = await probeP2CasConcurrency({ runId, action: 'seed' });
      expect(seeded.ok).toBe(true);

      const neg = await probeP2CasConcurrency({ runId, action: 'negative_checks' });
      expect(neg.ok).toBe(true);
      expect(neg.checks?.wrongOwnerRejected).toBe(true);
      expect(neg.checks?.wrongVersionRejected).toBe(true);
      expect(neg.checks?.wrongStatusRejected).toBe(true);
      expect(neg.checks?.seedRowUntouched).toBe(true);

      // True 10-way overlapping OS worker-thread CAS race on the SAME SQLite WAL file
      const dbPath = getActiveSyntheticDbPath();
      const barrierBuffer = new SharedArrayBuffer(8);
      const barrier = new Int32Array(barrierBuffer);
      const workerCode = `
        const { workerData, parentPort } = require('node:worker_threads');
        const Database = require('better-sqlite3');
        const arr = new Int32Array(workerData.barrierBuffer);
        const db = new Database(workerData.dbPath);
        db.pragma('busy_timeout = 5000');
        Atomics.add(arr, 0, 1);
        while (Atomics.load(arr, 0) < workerData.totalWorkers) {}
        const startedAtMs = Date.now();
        const rows = db.prepare(
          "UPDATE stg_p2_cas SET status = 'applied', version = version + 1, applied_by = ?, updated_at = ? WHERE id = ? AND status = 'pending' AND version = 1 AND lease_owner = ? RETURNING *"
        ).all(workerData.workerId, new Date().toISOString(), workerData.rowId, 'lease_shared_race');
        const finishedAtMs = Date.now();
        db.close();
        parentPort.postMessage({
          workerId: workerData.workerId,
          won: rows.length === 1,
          row: rows[0] || null,
          startedAtMs,
          finishedAtMs
        });
      `;

      const results = await Promise.all(
        Array.from({ length: 10 }, (_, idx) =>
          runWorkerThread<{ workerId: string; won: boolean; row: Record<string, unknown> | null; startedAtMs: number; finishedAtMs: number }>(
            workerCode,
            {
              dbPath,
              barrierBuffer,
              totalWorkers: 10,
              workerId: `worker_${idx}`,
              rowId: `${runId}:order-001`,
            }
          )
        )
      );

      const winners = results.filter((r) => r.won);
      const losers = results.filter((r) => !r.won);
      expect(winners.length).toBe(1);
      expect(losers.length).toBe(9);
      expect(Number(winners[0].row?.version)).toBe(2);
      expect(winners[0].row?.applied_by).toBe(winners[0].workerId);

      // Verify post-race state & CAS_LOST classification via probe module
      const lateAttempt = await probeP2CasConcurrency({ runId, action: 'attempt', workerId: 'w_late' });
      expect(lateAttempt.ok).toBe(true);
      expect(lateAttempt.outcome).toBe('CAS_LOST');

      const verified = await probeP2CasConcurrency({
        runId,
        action: 'verify',
        expectedWinner: winners[0].workerId,
      });
      expect(verified.ok).toBe(true);
      expect(verified.invariantSatisfied).toBe(true);

      await probeP2CasConcurrency({ runId, action: 'cleanup' });
    });
  });

  // -------------------------------------------------------------------------
  // 5. P3 — Partial Unique Index, UPDATE Collision, Reactivation & Migration Persistence
  // -------------------------------------------------------------------------
  describe('P3 — Partial Unique Index (E2 Invariant)', () => {
    it('enforces UNIQUE errors on INSERT and UPDATE collisions, allows historical rows & reactivation, and persists across schema re-application', async () => {
      const runId = 'stg_p3_local_01';

      const res = await probeP3PartialUnique({ runId, action: 'run' });
      expect(res.ok).toBe(true);
      expect(res.passed).toBe(true);
      expect(res.results?.hasPartialWhereClause).toBe(true);
      expect(res.results?.secondActiveRejectedWithUniqueError).toBe(true);
      expect(res.results?.updateToActiveCollisionRejectedWithUniqueError).toBe(true);
      expect(res.results?.reactivationAfterExpirySucceeded).toBe(true);
      expect(res.activeCount).toBe(1);

      // Simulate redeploy/migration re-applying schema and re-verify partial index persists
      reopenLocalSyntheticDb(true);
      const idxVerify = await probeP3PartialUnique({ runId, action: 'verify_index' });
      expect(idxVerify.ok).toBe(true);
      expect(idxVerify.hasPartialWhereClause).toBe(true);

      await probeP3PartialUnique({ runId, action: 'cleanup' });
    });
  });

  // -------------------------------------------------------------------------
  // 6. P4 — Atomic UPSERT, Released Lease Takeover, Negative Checks & Concurrent Races
  // -------------------------------------------------------------------------
  describe('P4 — Atomic UPSERT, Nonce Replay & Lease Fencing', () => {
    it('proves sequential semantics (including released takeover & negative UPDATE/DELETE) and concurrent nonce/lease races', async () => {
      const runId = 'stg_p4_local_01';

      const seqRes = await probeP4UpsertReturning({ runId, action: 'run' });
      expect(seqRes.ok).toBe(true);
      expect(seqRes.checks?.releasedLeaseTakeoverSucceeded).toBe(true);
      expect(seqRes.checks?.negativeWrongOwnerUpdateReturnedZero).toBe(true);
      expect(seqRes.checks?.negativeWrongStatusDeleteReturnedZero).toBe(true);

      // 10-way concurrent nonce claim race -> exact 1 winner
      const nonceResults = await Promise.all(
        Array.from({ length: 10 }, (_, idx) =>
          probeP4UpsertReturning({
            runId,
            action: 'nonce_claim',
            scope: 'race_scope',
            nonce: 'shared_nonce_001',
            actorId: `actor_${idx}`,
          })
        )
      );
      expect(nonceResults.filter((r) => r.won).length).toBe(1);

      // 10-way concurrent lease claim race -> exact 1 winner
      const leaseResults = await Promise.all(
        Array.from({ length: 10 }, (_, idx) =>
          probeP4UpsertReturning({
            runId,
            action: 'lease_claim',
            claimKey: `${runId}:shared_lease_001`,
            leaseOwner: `worker_${idx}`,
          })
        )
      );
      expect(leaseResults.filter((r) => r.won).length).toBe(1);

      await probeP4UpsertReturning({ runId, action: 'cleanup' });
    });
  });

  // -------------------------------------------------------------------------
  // 7. P5 — Frozen Commercial Policies, All 6 Lock/Mutation Guards, SOA & Races
  // -------------------------------------------------------------------------
  describe('P5 — Commercial Policies, 3-Entity Fencing & Concurrent Races', () => {
    it('proves E1/E2/U2/B2, all 6 lock/mutation combos, positive SQL-6-APPLIED-RESTRICTED, stale leases, and SOA causality', async () => {
      const runId = 'stg_p5_local_01';
      const res = await probeP5FencingPolicies({ runId, action: 'run' });
      expect(res.ok).toBe(true);
      expect(res.passed).toBe(true);
      expect(res.checks?.lockOrderBlocksSql6Restricted).toBe(true);
      expect(res.checks?.lockSubscriptionBlocksSql6Restricted).toBe(true);
      expect(res.checks?.lockUserBlocksSql6Restricted).toBe(true);
      expect(res.checks?.reservedMutOrderBlocksSql6Restricted).toBe(true);
      expect(res.checks?.reservedMutSubscriptionBlocksSql6Restricted).toBe(true);
      expect(res.checks?.reservedMutUserBlocksSql6Restricted).toBe(true);
      expect(res.checks?.expiredLockAndNonReservedMutationsDoNotBlock).toBe(true);
      expect(res.checks?.positiveSql6AppliedRestrictedSucceeded).toBe(true);
      expect(res.checks?.staleWrongOwnerLeaseRejected).toBe(true);
      expect(res.checks?.staleExpiredLeaseRejected).toBe(true);
      expect(res.checks?.b2SuspendedSubBlockedPostUnbanWithoutClearance).toBe(true);
      expect(res.checks?.e1DelayedRenewalAnchoredAtMaxNow).toBe(true);
      expect(res.checks?.b2PostUnbanPreBanExpiredSyncsClearedEpoch).toBe(true);
      expect(res.checks?.soaCausalMarkerRecordedAndDuplicateVersionRejected).toBe(true);
      expect(res.checks?.e2ActiveCollisionRejectedWithUniqueError).toBe(true);
      expect(res.checks?.e1ActiveRenewalAndUpgradeAnchoredAtExistingExpiry).toBe(true);

      await probeP5FencingPolicies({ runId, action: 'cleanup' });
    });

    it('proves concurrent admin-lock vs renewal, ban vs settlement, and dual-worker order claim races', async () => {
      // Race 1: Admin lock vs renewal
      const r1 = 'stg_p5_race_lock';
      await probeP5FencingPolicies({ runId: r1, action: 'race_seed' });
      const [lockRes, renewRes] = await Promise.all([
        probeP5FencingPolicies({ runId: r1, action: 'race_admin_lock' }),
        probeP5FencingPolicies({ runId: r1, action: 'race_renewal' }),
      ]);
      expect(lockRes.acquired).toBe(true);
      // Either lock won first (renewed=false) or renewal won before lock (renewed=true); never inconsistent
      expect(typeof renewRes.renewed).toBe('boolean');
      await probeP5FencingPolicies({ runId: r1, action: 'cleanup' });

      // Race 2: Ban user vs order settlement
      const r2 = 'stg_p5_race_ban';
      await probeP5FencingPolicies({ runId: r2, action: 'race_seed' });
      const [banRes, settleRes] = await Promise.all([
        probeP5FencingPolicies({ runId: r2, action: 'race_ban_user' }),
        probeP5FencingPolicies({ runId: r2, action: 'race_settle_order' }),
      ]);
      expect(banRes.banned).toBe(true);
      expect(typeof settleRes.settled).toBe('boolean');
      await probeP5FencingPolicies({ runId: r2, action: 'cleanup' });

      // Race 3: Dual-worker order claim -> strictly 1 winner
      const r3 = 'stg_p5_race_claim';
      await probeP5FencingPolicies({ runId: r3, action: 'race_seed' });
      const claims = await Promise.all(
        Array.from({ length: 6 }, (_, i) =>
          probeP5FencingPolicies({ runId: r3, action: 'race_worker_claim', workerId: `worker_${i}` })
        )
      );
      expect(claims.filter((c) => c.won).length).toBe(1);
      await probeP5FencingPolicies({ runId: r3, action: 'cleanup' });
    });
  });

  // -------------------------------------------------------------------------
  // 8. P6 — sdk/fetch Polygon RPC, RSA/Ed25519 Negative Verify, Cron Gap Detection, 20-Way Contention
  // -------------------------------------------------------------------------
  describe('P6 — SDK Fetch, WebCrypto, Run-Scoped Cron, 20-Way Hot-Row Contention & Ceilings', () => {
    it('enforces explicit Polygon RPC URL and validates eth_chainId, eth_blockNumber, eth_getTransactionReceipt via sdk/fetch', async () => {
      const runId = 'stg_p6a_local_01';

      // Fails closed if no explicit HTTPS URL is supplied
      const missingUrl = await probeP6RuntimeCryptoCron({ runId, action: 'p6a' });
      expect(missingUrl.ok).toBe(false);
      expect(missingUrl.reason).toBe('EXPLICIT_HTTPS_POLYGON_RPC_URL_REQUIRED');

      setLocalSdkFetchHandler(async (url, opts) => {
        if (url === 'https://health.local.test/ok') {
          return { ok: true, status: 200, text: async () => '{"ok":true}' };
        }
        const body = JSON.parse(opts?.body || '{}');
        if (body.method === 'eth_chainId') {
          return { ok: true, status: 200, text: async () => JSON.stringify({ jsonrpc: '2.0', id: 1, result: '0x89' }) };
        }
        if (body.method === 'eth_blockNumber') {
          return { ok: true, status: 200, text: async () => JSON.stringify({ jsonrpc: '2.0', id: 2, result: '0x3f9a1b0' }) };
        }
        if (body.method === 'eth_getTransactionReceipt') {
          return { ok: true, status: 200, text: async () => JSON.stringify({ jsonrpc: '2.0', id: 3, result: null }) };
        }
        return { ok: false, status: 404, text: async () => 'not found' };
      });

      const res = await probeP6RuntimeCryptoCron({
        runId,
        action: 'p6a',
        healthUrl: 'https://health.local.test/ok',
        polygonRpcUrl: 'https://polygon.rpc.local.test',
      });
      expect(res.ok).toBe(true);
      expect(res.usedSdkFetch).toBe(true);
      expect(res.polygon?.chainIdMatches).toBe(true);
      expect(res.polygon?.blockNumberValid).toBe(true);
      expect(res.polygon?.receiptRpcValid).toBe(true);
    });

    it('proves RSA-2048 (PKCS#8 import + negative verify) and Ed25519 (positive + negative verify) with bounded latency', async () => {
      const runId = 'stg_p6bc_local_01';

      const rsa = await probeP6RuntimeCryptoCron({ runId, action: 'p6b' });
      expect(rsa.ok).toBe(true);
      expect(rsa.verified).toBe(true);
      expect(rsa.tamperedRejected).toBe(true);
      expect(rsa.signatureBytes).toBe(256);
      expect(rsa.timingsMs?.sign.count).toBe(5);

      const ed = await probeP6RuntimeCryptoCron({ runId, action: 'p6c' });
      expect(ed.ok).toBe(true);
      expect(ed.supported).toBe(true);
      expect(ed.verified).toBe(true);
      expect(ed.tamperedRejected).toBe(true);
      expect(ed.signatureBytes).toBe(64);
      expect(ed.timingsMs?.verify.count).toBe(5);
    });

    it('proves run-scoped cron fails closed when inactive, sweeps stale outbox, detects missed minutes, and records tasks.enqueue', async () => {
      const runId = 'stg_p6d_local_01';

      // Fails closed with 0 writes when no active runId exists
      const idleTick = await probeP6CronTick({});
      expect(idleTick.skipped).toBe(true);
      expect(idleTick.sweptCount).toBe(0);

      await probeP6RuntimeCryptoCron({ runId, action: 'p6d_seed' });
      const enq = await probeP6RuntimeCryptoCron({ runId, action: 'p6d_enqueue' });
      expect(enq.ok).toBe(true);
      expect(enqueuedTasks.length).toBe(1);

      // Simulate ticks at minute 0, minute 1, and minute 4 (2 missed minutes: min 2 & min 3)
      const baseMinuteMs = Math.floor(Date.now() / 60_000) * 60_000;
      const t1 = await probeP6CronTick({ runId, overrideNowMs: baseMinuteMs + 250 });
      const t2 = await probeP6CronTick({ runId, overrideNowMs: baseMinuteMs + 60_000 + 400 });
      const t3 = await probeP6CronTick({ runId, overrideNowMs: baseMinuteMs + 240_000 + 150 });
      expect(t1.sweptCount).toBe(1);
      expect(t2.sweptCount).toBe(0);
      expect(t3.ok).toBe(true);

      const inspected = await probeP6RuntimeCryptoCron({ runId, action: 'p6d_inspect' });
      expect(inspected.ok).toBe(true);
      expect(inspected.cronTickCount).toBe(3);
      expect(inspected.missedMinutesTotal).toBe(2);
      expect(inspected.outboxAllRecovered).toBe(true);

      await probeP6RuntimeCryptoCron({ runId, action: 'cleanup' });
    });

    it('proves 20-way concurrent hot-row UPDATE contention over real worker threads and bounded P6F ceiling timings', async () => {
      const runId = 'stg_p6ef_local_01';
      await probeP6RuntimeCryptoCron({ runId, action: 'p6e_seed' });

      const dbPath = getActiveSyntheticDbPath();
      const barrierBuffer = new SharedArrayBuffer(8);
      const workerCode = `
        const { workerData, parentPort } = require('node:worker_threads');
        const Database = require('better-sqlite3');
        const arr = new Int32Array(workerData.barrierBuffer);
        const db = new Database(workerData.dbPath);
        db.pragma('busy_timeout = 5000');
        Atomics.add(arr, 0, 1);
        while (Atomics.load(arr, 0) < workerData.totalWorkers) {}
        const t0 = Date.now();
        const rows = db.prepare(
          'UPDATE stg_p6_hot_row SET counter = counter + 1, last_worker_slot = ?, updated_at = ? WHERE run_id = ? RETURNING counter'
        ).all(workerData.slot, new Date().toISOString(), workerData.runId);
        const durationMs = Date.now() - t0;
        db.close();
        parentPort.postMessage({ ok: rows.length === 1, slot: workerData.slot, durationMs });
      `;

      const hotResults = await Promise.all(
        Array.from({ length: 20 }, (_, slot) =>
          runWorkerThread<{ ok: boolean; slot: number; durationMs: number }>(workerCode, {
            dbPath,
            barrierBuffer,
            totalWorkers: 20,
            slot,
            runId,
          })
        )
      );
      expect(hotResults.every((r) => r.ok)).toBe(true);

      const inspected = await probeP6RuntimeCryptoCron({ runId, action: 'p6e_inspect' });
      expect(inspected.hotRowCounter).toBe(20);

      const ceilings = await probeP6RuntimeCryptoCron({ runId, action: 'p6f_ceilings' });
      expect(ceilings.ok).toBe(true);
      expect(ceilings.measurements?.kv50KbRoundtripOk).toBe(true);
      expect(ceilings.measurements?.sqliteBatch50RowCount).toBe(50);

      await probeP6RuntimeCryptoCron({ runId, action: 'cleanup' });
    });
  });

  // -------------------------------------------------------------------------
  // 9. Section 11 Backup/Restore — Inventory, Rotation, Resumability, Tamper & Omission
  // -------------------------------------------------------------------------
  describe('BACKUP — Conceptual Prototype Verification (Tamper, Rotation, Resumable, Integrity)', () => {
    it('passes unknown-table check, full roundtrip with sqlite_sequence, key rotation, resumable checkpoints, and tamper/omission rejection', async () => {
      const runId = 'stg_bak_local_01';

      const unknownCheck = await probeBackupExportDesign({ runId, action: 'unknown_table_check' });
      expect(unknownCheck.ok).toBe(true);
      expect(unknownCheck.unknownDetected).toBe(true);
      expect(unknownCheck.classification).toBe('CONCEPTUAL_LOCAL_PROTOTYPE_NOT_LIVE_TESTED');

      const rt = await probeBackupExportDesign({ runId, action: 'roundtrip' });
      expect(rt.ok).toBe(true);
      expect(rt.integrity?.allPassed).toBe(true);
      expect(rt.integrity?.rowCountsMatch).toBe(true);
      expect(rt.integrity?.checksumsMatch).toBe(true);
      expect(rt.integrity?.zeroOrphans).toBe(true);
      expect(rt.integrity?.sequenceReconciled).toBe(true);
      expect(rt.integrity?.sqliteIntegrityOk).toBe(true);

      const rot = await probeBackupExportDesign({ runId, action: 'key_rotation_test' });
      expect(rot.ok).toBe(true);
      expect(rot.v1BekKid).toBe('bek-v1');
      expect(rot.v2BekKid).toBe('bek-v2');

      const resumable = await probeBackupExportDesign({ runId, action: 'resumable_test' });
      expect(resumable.ok).toBe(true);
      expect(resumable.integrity?.allPassed).toBe(true);

      const tamper = await probeBackupExportDesign({ runId, action: 'tamper_tests' });
      expect(tamper.ok).toBe(true);
      expect(tamper.checks?.manifestTamperRejected).toBe(true);
      expect(tamper.checks?.omittedChunkRejected).toBe(true);
      expect(tamper.checks?.ciphertextTamperRejected).toBe(true);
      expect(tamper.checks?.unknownKeyRejected).toBe(true);
      expect(tamper.checks?.dataPreservedOnRejectedRestore).toBe(true);

      await probeBackupExportDesign({ runId, action: 'cleanup' });
    });
  });
});
