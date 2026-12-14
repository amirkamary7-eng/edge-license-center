/**
 * EDGE LICENSE CENTER by AMIRBTC — Phase 1.8.5.1.23.2
 * Probe P1 — SQLite Transaction Boundary Probe
 *
 * Explicit actions (no silent mutating default):
 *   - `run`: cleans prior synthetic rows for `runId`, tests:
 *       1. Explicit `BEGIN IMMEDIATE` -> 2 writes -> `ROLLBACK` -> readback (0 rows).
 *       2. Mid-transaction UNIQUE constraint failure -> `ROLLBACK` -> readback (0 rows).
 *       3. Explicit `BEGIN IMMEDIATE` -> 2 writes -> `COMMIT` -> readback (2 rows).
 *       4. If `typeof db.transaction === 'function'`, invokes `db.transaction` on both
 *          rollback-on-throw and commit paths.
 *   - `verify_persistence`: separate invocation verifying rolled-back rows are absent
 *     and committed rows persist across invocations.
 *   - `cleanup`: deletes all synthetic `stg_p1_tx` rows for `runId`.
 */

import { db } from 'sdk';
import { eq, sql } from 'sdk/db';
import { stgP1Tx } from '../schema.js';
import {
  STAGING_SUITE_VERSION,
  assertAllowedAction,
  assertSyntheticRunId,
  isSqliteUniqueConstraintError,
  nowClock,
  serializeSafeError,
} from '../lib/stagingGuard.js';

const ALLOWED_ACTIONS = new Set(['run', 'verify_persistence', 'cleanup']);

export default async function probeP1Transactions(input = {}) {
  const startedAtMs = Date.now();
  const runId = assertSyntheticRunId(input.runId);
  const action = assertAllowedAction(input.action, ALLOWED_ACTIONS);
  const clock = nowClock();

  if (action === 'cleanup') {
    await db.delete(stgP1Tx).where(eq(stgP1Tx.runId, runId)).run();
    return {
      ok: true,
      passed: true,
      probe: 'P1',
      action: 'cleanup',
      runId,
      suiteVersion: STAGING_SUITE_VERSION,
      durationMs: Date.now() - startedAtMs,
    };
  }

  if (action === 'verify_persistence') {
    const rows = await db.select().from(stgP1Tx).where(eq(stgP1Tx.runId, runId)).all();
    const stepKeys = rows.map((r) => r.stepKey).sort();
    const rolledBackAbsent =
      !stepKeys.includes('rollback_write_1') &&
      !stepKeys.includes('rollback_write_2') &&
      !stepKeys.includes('midtx_write_1') &&
      !stepKeys.includes('txapi_rollback_write');
    const committedPresent =
      stepKeys.includes('commit_write_1') && stepKeys.includes('commit_write_2');
    const passed = rolledBackAbsent && committedPresent;

    return {
      ok: passed,
      passed,
      probe: 'P1',
      action: 'verify_persistence',
      runId,
      observedRows: stepKeys,
      rolledBackAbsent,
      committedPresent,
      durationMs: Date.now() - startedAtMs,
    };
  }

  // Idempotent clean start for this synthetic runId
  await db.delete(stgP1Tx).where(eq(stgP1Tx.runId, runId)).run();

  const diagnostics = {
    hasDbTransactionMethod: typeof db.transaction === 'function',
    hasDbRunMethod: typeof db.run === 'function',
    rollbackPhase: {
      beginImmediateAccepted: false,
      writesAttempted: 0,
      rollbackAccepted: false,
      rowsRemainingAfterRollback: null,
      error: null,
    },
    midTxFailurePhase: {
      beginImmediateAccepted: false,
      uniqueConstraintTriggered: false,
      rollbackAccepted: false,
      rowsRemainingAfterFailure: null,
      error: null,
    },
    commitPhase: {
      beginImmediateAccepted: false,
      writesAttempted: 0,
      commitAccepted: false,
      rowsPresentAfterCommit: null,
      error: null,
    },
    dbTransactionApiPhase: {
      tested: false,
      rollbackOnThrowReverted: null,
      commitPersisted: null,
      error: null,
    },
  };

  // Phase A: BEGIN IMMEDIATE -> write 1 -> write 2 -> ROLLBACK -> readback
  try {
    await db.run(sql`BEGIN IMMEDIATE`);
    diagnostics.rollbackPhase.beginImmediateAccepted = true;

    await db
      .insert(stgP1Tx)
      .values({ runId, stepKey: 'rollback_write_1', payload: 'p1-rb-1', createdAt: clock.iso })
      .run();
    diagnostics.rollbackPhase.writesAttempted = 1;

    await db
      .insert(stgP1Tx)
      .values({ runId, stepKey: 'rollback_write_2', payload: 'p1-rb-2', createdAt: clock.iso })
      .run();
    diagnostics.rollbackPhase.writesAttempted = 2;

    await db.run(sql`ROLLBACK`);
    diagnostics.rollbackPhase.rollbackAccepted = true;
  } catch (err) {
    diagnostics.rollbackPhase.error = serializeSafeError(err);
    try {
      await db.run(sql`ROLLBACK`);
    } catch {
      // Ignore secondary rollback error if no active transaction
    }
  }

  const afterRollbackRows = await db.select().from(stgP1Tx).where(eq(stgP1Tx.runId, runId)).all();
  diagnostics.rollbackPhase.rowsRemainingAfterRollback = afterRollbackRows.map((r) => r.stepKey);

  // Phase B: Mid-transaction UNIQUE constraint failure -> ROLLBACK -> verify write 1 reverted
  try {
    await db.run(sql`BEGIN IMMEDIATE`);
    diagnostics.midTxFailurePhase.beginImmediateAccepted = true;

    await db
      .insert(stgP1Tx)
      .values({ runId, stepKey: 'midtx_write_1', payload: 'p1-mid-1', createdAt: clock.iso })
      .run();

    try {
      await db
        .insert(stgP1Tx)
        .values({ runId, stepKey: 'midtx_write_1', payload: 'p1-mid-dup', createdAt: clock.iso })
        .run();
    } catch (constraintErr) {
      diagnostics.midTxFailurePhase.uniqueConstraintTriggered =
        isSqliteUniqueConstraintError(constraintErr);
      await db.run(sql`ROLLBACK`);
      diagnostics.midTxFailurePhase.rollbackAccepted = true;
    }
  } catch (err) {
    diagnostics.midTxFailurePhase.error = serializeSafeError(err);
    try {
      await db.run(sql`ROLLBACK`);
    } catch {
      // Ignore secondary rollback error
    }
  }

  const afterMidTxRows = await db.select().from(stgP1Tx).where(eq(stgP1Tx.runId, runId)).all();
  diagnostics.midTxFailurePhase.rowsRemainingAfterFailure = afterMidTxRows.map((r) => r.stepKey);

  // Phase C: BEGIN IMMEDIATE -> write 3 -> write 4 -> COMMIT -> readback
  try {
    await db.run(sql`BEGIN IMMEDIATE`);
    diagnostics.commitPhase.beginImmediateAccepted = true;

    await db
      .insert(stgP1Tx)
      .values({ runId, stepKey: 'commit_write_1', payload: 'p1-cm-1', createdAt: clock.iso })
      .run();
    diagnostics.commitPhase.writesAttempted = 1;

    await db
      .insert(stgP1Tx)
      .values({ runId, stepKey: 'commit_write_2', payload: 'p1-cm-2', createdAt: clock.iso })
      .run();
    diagnostics.commitPhase.writesAttempted = 2;

    await db.run(sql`COMMIT`);
    diagnostics.commitPhase.commitAccepted = true;
  } catch (err) {
    diagnostics.commitPhase.error = serializeSafeError(err);
    try {
      await db.run(sql`ROLLBACK`);
    } catch {
      // Ignore secondary rollback error
    }
  }

  const afterCommitRows = await db.select().from(stgP1Tx).where(eq(stgP1Tx.runId, runId)).all();
  diagnostics.commitPhase.rowsPresentAfterCommit = afterCommitRows.map((r) => r.stepKey).sort();

  // Phase D: Actually invoke db.transaction(...) if exposed by SDK
  if (typeof db.transaction === 'function') {
    diagnostics.dbTransactionApiPhase.tested = true;
    try {
      try {
        await db.transaction(async (tx) => {
          await tx
            .insert(stgP1Tx)
            .values({
              runId,
              stepKey: 'txapi_rollback_write',
              payload: 'p1-txapi-rb',
              createdAt: clock.iso,
            })
            .run();
          throw new Error('INTENTIONAL_TX_ABORT');
        });
      } catch (abortErr) {
        if (!(abortErr instanceof Error && abortErr.message === 'INTENTIONAL_TX_ABORT')) {
          throw abortErr;
        }
      }

      const postAbort = await db.select().from(stgP1Tx).where(eq(stgP1Tx.runId, runId)).all();
      diagnostics.dbTransactionApiPhase.rollbackOnThrowReverted = !postAbort.some(
        (r) => r.stepKey === 'txapi_rollback_write'
      );

      await db.transaction(async (tx) => {
        await tx
          .insert(stgP1Tx)
          .values({
            runId,
            stepKey: 'txapi_commit_write',
            payload: 'p1-txapi-cm',
            createdAt: clock.iso,
          })
          .run();
      });

      const postTxCommit = await db.select().from(stgP1Tx).where(eq(stgP1Tx.runId, runId)).all();
      diagnostics.dbTransactionApiPhase.commitPersisted = postTxCommit.some(
        (r) => r.stepKey === 'txapi_commit_write'
      );
    } catch (err) {
      diagnostics.dbTransactionApiPhase.error = serializeSafeError(err);
    }
  }

  const rollbackAtomicallyReverted =
    diagnostics.rollbackPhase.beginImmediateAccepted &&
    diagnostics.rollbackPhase.rollbackAccepted &&
    diagnostics.rollbackPhase.rowsRemainingAfterRollback.length === 0;

  const midTxFailureAtomicallyReverted =
    diagnostics.midTxFailurePhase.beginImmediateAccepted &&
    diagnostics.midTxFailurePhase.uniqueConstraintTriggered &&
    diagnostics.midTxFailurePhase.rollbackAccepted &&
    diagnostics.midTxFailurePhase.rowsRemainingAfterFailure.length === 0;

  const commitAtomicallyPersisted =
    diagnostics.commitPhase.beginImmediateAccepted &&
    diagnostics.commitPhase.commitAccepted &&
    diagnostics.commitPhase.rowsPresentAfterCommit.includes('commit_write_1') &&
    diagnostics.commitPhase.rowsPresentAfterCommit.includes('commit_write_2');

  const txApiOk =
    !diagnostics.dbTransactionApiPhase.tested ||
    (diagnostics.dbTransactionApiPhase.rollbackOnThrowReverted === true &&
      diagnostics.dbTransactionApiPhase.commitPersisted === true &&
      diagnostics.dbTransactionApiPhase.error === null);

  const passed =
    rollbackAtomicallyReverted &&
    midTxFailureAtomicallyReverted &&
    commitAtomicallyPersisted &&
    txApiOk;

  return {
    ok: passed,
    passed,
    probe: 'P1',
    action: 'run',
    runId,
    suiteVersion: STAGING_SUITE_VERSION,
    classification: passed
      ? 'MULTI_STATEMENT_TX_SUPPORTED'
      : 'MULTI_STATEMENT_TX_UNSUPPORTED_OR_NONATOMIC',
    rollbackAtomicallyReverted,
    midTxFailureAtomicallyReverted,
    commitAtomicallyPersisted,
    diagnostics,
    durationMs: Date.now() - startedAtMs,
  };
}
