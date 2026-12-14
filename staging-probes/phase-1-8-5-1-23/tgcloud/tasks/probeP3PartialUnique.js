/**
 * EDGE LICENSE CENTER by AMIRBTC — Phase 1.8.5.1.23.2
 * Probe P3 — Partial Unique Index Enforcement Probe (E2 Single-Active-Subscription Invariant)
 *
 * Explicit actions (no silent mutating default):
 *   - `run`:
 *       1. Verifies `stg_p3_uq_active_user` exists in `sqlite_master` with `UNIQUE INDEX`
 *          and `WHERE status = 'active'`.
 *       2. Inserts first active subscription (must succeed).
 *       3. Attempts second active INSERT (must fail with genuine SQLite UNIQUE error).
 *       4. Inserts multiple historical statuses (`expired`, `expired`, `revoked`, `suspended`).
 *       5. Attempts UPDATE of an `expired` row to `status = 'active'` while an active row
 *          exists (must fail with genuine SQLite UNIQUE error — E1 collision guard).
 *       6. Transitions active row -> `expired`, then re-activates an expired row -> `active`
 *          (must succeed, proving partial index releases slot when prior active expires).
 *   - `verify_index`: verifies `stg_p3_uq_active_user` persists in `sqlite_master` post-migration.
 *   - `cleanup`: deletes all synthetic rows for `runId`.
 */

import { db } from 'sdk';
import { eq, sql } from 'sdk/db';
import { stgP3Subs } from '../schema.js';
import {
  STAGING_SUITE_VERSION,
  assertAllowedAction,
  assertSyntheticRunId,
  isSqliteUniqueConstraintError,
  nowClock,
  serializeSafeError,
} from '../lib/stagingGuard.js';

const ALLOWED_ACTIONS = new Set(['run', 'verify_index', 'cleanup']);

function checkPartialIndexSql(indexMetadata) {
  return Boolean(
    indexMetadata &&
      typeof indexMetadata.sql === 'string' &&
      /UNIQUE\s+INDEX/i.test(indexMetadata.sql) &&
      /WHERE\s+.*status\s*=\s*'active'/i.test(indexMetadata.sql)
  );
}

export default async function probeP3PartialUnique(input = {}) {
  const startedAtMs = Date.now();
  const runId = assertSyntheticRunId(input.runId);
  const action = assertAllowedAction(input.action, ALLOWED_ACTIONS);
  const userId = `${runId}:user_e2`;
  const clock = nowClock();

  if (action === 'cleanup') {
    await db.delete(stgP3Subs).where(eq(stgP3Subs.runId, runId)).run();
    return {
      ok: true,
      passed: true,
      probe: 'P3',
      action: 'cleanup',
      runId,
      durationMs: Date.now() - startedAtMs,
    };
  }

  let indexMetadata = null;
  let indexLookupError = null;
  try {
    const idxRows = await db.all(
      sql`SELECT name, tbl_name, sql FROM sqlite_master WHERE type = 'index' AND name = 'stg_p3_uq_active_user'`
    );
    indexMetadata = Array.isArray(idxRows) ? idxRows[0] || null : null;
  } catch (err) {
    indexLookupError = serializeSafeError(err);
  }

  const hasPartialWhereClause = checkPartialIndexSql(indexMetadata);

  if (action === 'verify_index') {
    const passed = hasPartialWhereClause && indexLookupError === null;
    return {
      ok: passed,
      passed,
      probe: 'P3',
      action: 'verify_index',
      runId,
      indexMetadata,
      indexLookupError,
      hasPartialWhereClause,
      durationMs: Date.now() - startedAtMs,
    };
  }

  // Clean synthetic rows for idempotent reruns
  await db.delete(stgP3Subs).where(eq(stgP3Subs.runId, runId)).run();

  const results = {
    indexMetadata,
    indexLookupError,
    hasPartialWhereClause,
    firstActiveInserted: false,
    secondActiveRejectedWithUniqueError: false,
    secondActiveError: null,
    historicalStatusesInserted: [],
    historicalInsertError: null,
    updateToActiveCollisionRejectedWithUniqueError: false,
    updateCollisionError: null,
    reactivationAfterExpirySucceeded: false,
    reactivationError: null,
  };

  // Step 1: Insert first active subscription
  const activeId1 = `${runId}:sub_active_1`;
  await db
    .insert(stgP3Subs)
    .values({ id: activeId1, runId, userId, status: 'active', createdAt: clock.iso })
    .run();
  results.firstActiveInserted = true;

  // Step 2: Attempt second active INSERT — MUST fail with genuine SQLite UNIQUE error
  try {
    await db
      .insert(stgP3Subs)
      .values({ id: `${runId}:sub_active_2`, runId, userId, status: 'active', createdAt: clock.iso })
      .run();
  } catch (err) {
    results.secondActiveError = serializeSafeError(err);
    results.secondActiveRejectedWithUniqueError = isSqliteUniqueConstraintError(err);
  }

  // Step 3: Insert multiple historical statuses — MUST succeed
  const historicalStatuses = ['expired', 'expired', 'revoked', 'suspended'];
  const firstExpiredId = `${runId}:sub_hist_0_expired`;
  try {
    for (let i = 0; i < historicalStatuses.length; i += 1) {
      const status = historicalStatuses[i];
      await db
        .insert(stgP3Subs)
        .values({
          id: `${runId}:sub_hist_${i}_${status}`,
          runId,
          userId,
          status,
          createdAt: clock.iso,
        })
        .run();
      results.historicalStatusesInserted.push(status);
    }
  } catch (err) {
    results.historicalInsertError = serializeSafeError(err);
  }

  // Step 4: UPDATE an expired row to 'active' while activeId1 is still 'active' — MUST fail with UNIQUE error
  try {
    await db
      .update(stgP3Subs)
      .set({ status: 'active' })
      .where(eq(stgP3Subs.id, firstExpiredId))
      .run();
  } catch (err) {
    results.updateCollisionError = serializeSafeError(err);
    results.updateToActiveCollisionRejectedWithUniqueError = isSqliteUniqueConstraintError(err);
  }

  // Step 5: Transition activeId1 -> 'expired', then reactivate firstExpiredId -> 'active' — MUST succeed
  try {
    await db
      .update(stgP3Subs)
      .set({ status: 'expired' })
      .where(eq(stgP3Subs.id, activeId1))
      .run();

    const reactivated = await db
      .update(stgP3Subs)
      .set({ status: 'active' })
      .where(eq(stgP3Subs.id, firstExpiredId))
      .returning();

    results.reactivationAfterExpirySucceeded =
      Array.isArray(reactivated) && reactivated.length === 1 && reactivated[0].status === 'active';
  } catch (err) {
    results.reactivationError = serializeSafeError(err);
  }

  const allRows = await db.select().from(stgP3Subs).where(eq(stgP3Subs.runId, runId)).all();
  const activeRows = allRows.filter((r) => r.status === 'active');

  const passed =
    results.hasPartialWhereClause &&
    results.indexLookupError === null &&
    results.firstActiveInserted &&
    results.secondActiveRejectedWithUniqueError &&
    results.historicalStatusesInserted.length === historicalStatuses.length &&
    results.updateToActiveCollisionRejectedWithUniqueError &&
    results.reactivationAfterExpirySucceeded &&
    activeRows.length === 1 &&
    activeRows[0].id === firstExpiredId;

  return {
    ok: passed,
    passed,
    probe: 'P3',
    action: 'run',
    runId,
    suiteVersion: STAGING_SUITE_VERSION,
    activeCount: activeRows.length,
    totalRowCount: allRows.length,
    results,
    durationMs: Date.now() - startedAtMs,
  };
}
