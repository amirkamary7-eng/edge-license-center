/**
 * EDGE LICENSE CENTER by AMIRBTC — Phase 1.8.5.1.23.5
 * Probe P1: SQLite Transaction Atomicity, Mid-Transaction Constraint Rollback & Persistence
 * (`tgcloud/lib/probes/probeP1Transactions.js`)
 *
 * Uses consolidated synthetic table `stg_probe_events` (`kind = 'p1_tx'`).
 * Zero access to production tables or production KV keys.
 */

import { db as defaultSdkDb } from 'sdk';
import { eq, and, sql } from 'sdk/db';
import { stgProbeEvents } from '../../schema.js';
import {
  PROBE_SUITE_VERSION,
  assertSyntheticRunId,
  assertAllowedAction,
  nowClock,
  serializeSafeError,
  isSqliteUniqueConstraintError,
} from './stagingGuard.js';

const P1_ALLOWED_ACTIONS = new Set(['run', 'verify_persistence', 'cleanup']);
const P1_KIND = 'p1_tx';

async function countStepKeys(db, runId, stepKeys) {
  const rows = await db
    .select()
    .from(stgProbeEvents)
    .where(and(eq(stgProbeEvents.runId, runId), eq(stgProbeEvents.kind, P1_KIND)));
  const present = new Set(rows.map((r) => r.stepKey));
  return stepKeys.filter((k) => present.has(k));
}

async function execRawSql(db, statement) {
  if (typeof db.run === 'function') {
    return await db.run(sql.raw(statement));
  }
  if (typeof db.execute === 'function') {
    return await db.execute(sql.raw(statement));
  }
  throw new Error('RAW_SQL_METHOD_UNAVAILABLE');
}

export async function runProbeP1(payload = {}, deps = {}) {
  const db = deps.db || defaultSdkDb;
  const runId = assertSyntheticRunId(payload.runId);
  const action = assertAllowedAction(payload.action, P1_ALLOWED_ACTIONS);
  const clock = nowClock();

  if (action === 'cleanup') {
    await db
      .delete(stgProbeEvents)
      .where(and(eq(stgProbeEvents.runId, runId), eq(stgProbeEvents.kind, P1_KIND)));
    const remaining = await db
      .select()
      .from(stgProbeEvents)
      .where(and(eq(stgProbeEvents.runId, runId), eq(stgProbeEvents.kind, P1_KIND)));
    return {
      probe: 'P1',
      suiteVersion: PROBE_SUITE_VERSION,
      action,
      runId,
      cleaned: remaining.length === 0,
      remainingRows: remaining.length,
    };
  }

  if (action === 'verify_persistence') {
    const rows = await db
      .select()
      .from(stgProbeEvents)
      .where(and(eq(stgProbeEvents.runId, runId), eq(stgProbeEvents.kind, P1_KIND)));
    const keys = rows.map((r) => r.stepKey).sort();
    const expectedCommitted = [
      'commit_1',
      'commit_2',
      'mid_tx_seed',
      'drizzle_commit_1',
      'drizzle_commit_2',
    ];
    const forbiddenRolledBack = [
      'rollback_1',
      'rollback_2',
      'mid_tx_before_fail',
      'drizzle_rollback_1',
    ];
    const committedPresent = expectedCommitted.filter((k) => keys.includes(k));
    const rolledBackLeaked = forbiddenRolledBack.filter((k) => keys.includes(k));
    return {
      probe: 'P1',
      suiteVersion: PROBE_SUITE_VERSION,
      action,
      runId,
      persistedRowCount: rows.length,
      persistedStepKeys: keys,
      committedPresent,
      rolledBackLeaked,
      passed:
        committedPresent.length >= 2 &&
        rolledBackLeaked.length === 0 &&
        keys.includes('commit_1') &&
        keys.includes('commit_2'),
    };
  }

  // Clear previous P1 synthetic rows for this runId before running
  await db
    .delete(stgProbeEvents)
    .where(and(eq(stgProbeEvents.runId, runId), eq(stgProbeEvents.kind, P1_KIND)));

  const results = {
    probe: 'P1',
    suiteVersion: PROBE_SUITE_VERSION,
    action,
    runId,
    executedAt: clock.iso,
    capabilities: {
      hasDbTransaction: typeof db.transaction === 'function',
      hasDbRun: typeof db.run === 'function',
      hasDbExecute: typeof db.execute === 'function',
    },
    tests: {},
  };

  // Test 1A: Raw BEGIN IMMEDIATE ... ROLLBACK atomicity
  try {
    await execRawSql(db, 'BEGIN IMMEDIATE');
    try {
      await db.insert(stgProbeEvents).values({
        runId,
        kind: P1_KIND,
        stepKey: 'rollback_1',
        slotNum: 1,
        metricMs: 0,
        auxCount: 0,
        payloadJson: JSON.stringify({ phase: 'raw_rollback' }),
        createdAt: clock.iso,
      });
      await db.insert(stgProbeEvents).values({
        runId,
        kind: P1_KIND,
        stepKey: 'rollback_2',
        slotNum: 2,
        metricMs: 0,
        auxCount: 0,
        payloadJson: JSON.stringify({ phase: 'raw_rollback' }),
        createdAt: clock.iso,
      });
    } finally {
      await execRawSql(db, 'ROLLBACK');
    }
    const leaked = await countStepKeys(db, runId, ['rollback_1', 'rollback_2']);
    results.tests.rawBeginImmediateRollback = {
      passed: leaked.length === 0,
      leakedKeys: leaked,
    };
  } catch (err) {
    results.tests.rawBeginImmediateRollback = {
      passed: false,
      error: serializeSafeError(err),
    };
  }

  // Test 1B: Raw BEGIN IMMEDIATE ... mid-transaction UNIQUE failure -> explicit ROLLBACK
  try {
    await db.insert(stgProbeEvents).values({
      runId,
      kind: P1_KIND,
      stepKey: 'mid_tx_seed',
      slotNum: 0,
      metricMs: 0,
      auxCount: 0,
      payloadJson: JSON.stringify({ phase: 'seed' }),
      createdAt: clock.iso,
    });

    let caughtConstraint = false;
    await execRawSql(db, 'BEGIN IMMEDIATE');
    try {
      await db.insert(stgProbeEvents).values({
        runId,
        kind: P1_KIND,
        stepKey: 'mid_tx_before_fail',
        slotNum: 1,
        metricMs: 0,
        auxCount: 0,
        payloadJson: JSON.stringify({ phase: 'should_rollback' }),
        createdAt: clock.iso,
      });
      await db.insert(stgProbeEvents).values({
        runId,
        kind: P1_KIND,
        stepKey: 'mid_tx_seed',
        slotNum: 2,
        metricMs: 0,
        auxCount: 0,
        payloadJson: JSON.stringify({ phase: 'dup_failure' }),
        createdAt: clock.iso,
      });
      await execRawSql(db, 'COMMIT');
    } catch (innerErr) {
      caughtConstraint = isSqliteUniqueConstraintError(innerErr, 'step_key');
      await execRawSql(db, 'ROLLBACK');
    }
    const leaked = await countStepKeys(db, runId, ['mid_tx_before_fail']);
    results.tests.midTransactionConstraintRollback = {
      passed: caughtConstraint && leaked.length === 0,
      caughtConstraint,
      leakedKeys: leaked,
    };
  } catch (err) {
    results.tests.midTransactionConstraintRollback = {
      passed: false,
      error: serializeSafeError(err),
    };
  }

  // Test 1C: Raw BEGIN IMMEDIATE ... COMMIT durability
  try {
    await execRawSql(db, 'BEGIN IMMEDIATE');
    try {
      await db.insert(stgProbeEvents).values({
        runId,
        kind: P1_KIND,
        stepKey: 'commit_1',
        slotNum: 1,
        metricMs: 0,
        auxCount: 0,
        payloadJson: JSON.stringify({ phase: 'raw_commit' }),
        createdAt: clock.iso,
      });
      await db.insert(stgProbeEvents).values({
        runId,
        kind: P1_KIND,
        stepKey: 'commit_2',
        slotNum: 2,
        metricMs: 0,
        auxCount: 0,
        payloadJson: JSON.stringify({ phase: 'raw_commit' }),
        createdAt: clock.iso,
      });
      await execRawSql(db, 'COMMIT');
    } catch (innerErr) {
      await execRawSql(db, 'ROLLBACK');
      throw innerErr;
    }
    const persisted = await countStepKeys(db, runId, ['commit_1', 'commit_2']);
    results.tests.rawBeginImmediateCommit = {
      passed: persisted.length === 2,
      persistedKeys: persisted,
    };
  } catch (err) {
    results.tests.rawBeginImmediateCommit = {
      passed: false,
      error: serializeSafeError(err),
    };
  }

  // Test 1D: Drizzle `db.transaction` rollback & commit (if exposed by runtime)
  if (typeof db.transaction === 'function') {
    let rollbackCaught = false;
    try {
      await db.transaction(async (tx) => {
        await tx.insert(stgProbeEvents).values({
          runId,
          kind: P1_KIND,
          stepKey: 'drizzle_rollback_1',
          slotNum: 1,
          metricMs: 0,
          auxCount: 0,
          payloadJson: JSON.stringify({ phase: 'drizzle_rollback' }),
          createdAt: clock.iso,
        });
        throw new Error('INTENTIONAL_TX_ABORT');
      });
    } catch (err) {
      rollbackCaught = err instanceof Error && err.message === 'INTENTIONAL_TX_ABORT';
    }
    const leaked = await countStepKeys(db, runId, ['drizzle_rollback_1']);

    let commitError = null;
    try {
      await db.transaction(async (tx) => {
        await tx.insert(stgProbeEvents).values({
          runId,
          kind: P1_KIND,
          stepKey: 'drizzle_commit_1',
          slotNum: 1,
          metricMs: 0,
          auxCount: 0,
          payloadJson: JSON.stringify({ phase: 'drizzle_commit' }),
          createdAt: clock.iso,
        });
        await tx.insert(stgProbeEvents).values({
          runId,
          kind: P1_KIND,
          stepKey: 'drizzle_commit_2',
          slotNum: 2,
          metricMs: 0,
          auxCount: 0,
          payloadJson: JSON.stringify({ phase: 'drizzle_commit' }),
          createdAt: clock.iso,
        });
      });
    } catch (err) {
      commitError = serializeSafeError(err);
    }
    const persisted = await countStepKeys(db, runId, ['drizzle_commit_1', 'drizzle_commit_2']);

    results.tests.drizzleTransactionApi = {
      supported: true,
      rollbackCaught,
      leakedKeys: leaked,
      persistedKeys: persisted,
      commitError,
      passed: rollbackCaught && leaked.length === 0 && persisted.length === 2 && !commitError,
    };
  } else {
    results.tests.drizzleTransactionApi = {
      supported: false,
      passed: false,
      note: 'db.transaction is not exposed in this runtime',
    };
  }

  const rawPassed =
    Boolean(results.tests.rawBeginImmediateRollback?.passed) &&
    Boolean(results.tests.midTransactionConstraintRollback?.passed) &&
    Boolean(results.tests.rawBeginImmediateCommit?.passed);
  const drizzlePassed = Boolean(results.tests.drizzleTransactionApi?.passed);

  results.passed = rawPassed || drizzlePassed;
  results.transactionModeSupported = drizzlePassed
    ? 'drizzle_and_or_raw'
    : rawPassed
      ? 'raw_begin_immediate_only'
      : 'none';

  return results;
}
