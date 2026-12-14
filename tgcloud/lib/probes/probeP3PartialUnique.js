/**
 * EDGE LICENSE CENTER by AMIRBTC — Phase 1.8.5.1.23.5
 * Probe P3: SQLite Partial Unique Index (`WHERE status = 'active'`)
 * (`tgcloud/lib/probes/probeP3PartialUnique.js`)
 *
 * Design Correction C compliance:
 * - Reuses consolidated synthetic table `stg_p5_subs` and its shared partial unique
 *   index `stg_p5_subs_active_user_uq` (`WHERE status = 'active'`) instead of
 *   duplicating a separate P3-only table.
 * - Zero access to production tables or production KV keys.
 */

import { db as defaultSdkDb } from 'sdk';
import { eq, and, sql } from 'sdk/db';
import { stgP5Subs, stgP5Users } from '../../schema.js';
import {
  PROBE_SUITE_VERSION,
  assertSyntheticRunId,
  assertAllowedAction,
  nowClock,
  serializeSafeError,
  isSqliteUniqueConstraintError,
} from './stagingGuard.js';

const P3_ALLOWED_ACTIONS = new Set(['run', 'verify_index', 'cleanup']);
const P3_INDEX_NAME = 'stg_p5_subs_active_user_uq';

async function inspectPartialIndexMetadata(db) {
  if (typeof db.all !== 'function') {
    return {
      inspected: false,
      indexPresent: null,
      hasWhereClause: null,
      sql: null,
      note: 'db.all unavailable to inspect sqlite_master',
    };
  }
  try {
    const rows = await db.all(
      sql`SELECT name, tbl_name, sql FROM sqlite_master WHERE type = 'index' AND name = ${P3_INDEX_NAME}`
    );
    const match = Array.isArray(rows) && rows.length > 0 ? rows[0] : null;
    const ddl = match && typeof match.sql === 'string' ? match.sql : '';
    const hasWhereClause = /WHERE\s+.*status\s*=\s*'active'/i.test(ddl);
    return {
      inspected: true,
      indexPresent: Boolean(match),
      tableName: match?.tbl_name ?? null,
      hasWhereClause,
      sql: ddl || null,
    };
  } catch (err) {
    return {
      inspected: false,
      indexPresent: null,
      hasWhereClause: null,
      error: serializeSafeError(err),
    };
  }
}

export async function runProbeP3(payload = {}, deps = {}) {
  const db = deps.db || defaultSdkDb;
  const runId = assertSyntheticRunId(payload.runId);
  const action = assertAllowedAction(payload.action, P3_ALLOWED_ACTIONS);
  const clock = nowClock();
  const userA = `${runId}:p3_user_a`;

  if (action === 'cleanup') {
    await db
      .delete(stgP5Subs)
      .where(and(eq(stgP5Subs.runId, runId), eq(stgP5Subs.userId, userA)));
    await db
      .delete(stgP5Users)
      .where(and(eq(stgP5Users.runId, runId), eq(stgP5Users.id, userA)));
    const remaining = await db
      .select()
      .from(stgP5Subs)
      .where(and(eq(stgP5Subs.runId, runId), eq(stgP5Subs.userId, userA)));
    return {
      probe: 'P3',
      suiteVersion: PROBE_SUITE_VERSION,
      action,
      runId,
      cleaned: remaining.length === 0,
      remainingRows: remaining.length,
    };
  }

  if (action === 'verify_index') {
    const metadata = await inspectPartialIndexMetadata(db);
    return {
      probe: 'P3',
      suiteVersion: PROBE_SUITE_VERSION,
      action,
      runId,
      indexName: P3_INDEX_NAME,
      metadata,
      passed: metadata.inspected
        ? Boolean(metadata.indexPresent && metadata.hasWhereClause)
        : false,
    };
  }

  await db
    .delete(stgP5Subs)
    .where(and(eq(stgP5Subs.runId, runId), eq(stgP5Subs.userId, userA)));
  await db
    .delete(stgP5Users)
    .where(and(eq(stgP5Users.runId, runId), eq(stgP5Users.id, userA)));
  await db.insert(stgP5Users).values({
    id: userA,
    runId,
    status: 'active',
    restrictionEpoch: 0,
    updatedAt: clock.iso,
  });

  const results = {
    probe: 'P3',
    suiteVersion: PROBE_SUITE_VERSION,
    action,
    runId,
    executedAt: clock.iso,
    sharedTable: 'stg_p5_subs',
    indexName: P3_INDEX_NAME,
    indexMetadata: await inspectPartialIndexMetadata(db),
    checks: {},
  };

  // 1. Insert first active subscription -> MUST SUCCEED
  try {
    await db.insert(stgP5Subs).values({
      id: `${runId}:p3:sub1`,
      runId,
      userId: userA,
      planCode: 'EDGE_1M',
      status: 'active',
      commercialVersion: 1,
      clearedRestrictionEpoch: 0,
      expiresAtSec: clock.sec + 86_400,
      updatedAt: clock.iso,
    });
    results.checks.firstActiveInsert = { passed: true };
  } catch (err) {
    results.checks.firstActiveInsert = { passed: false, error: serializeSafeError(err) };
  }

  // 2. Insert second active subscription for same (runId, userA) -> MUST FAIL UNIQUE
  try {
    await db.insert(stgP5Subs).values({
      id: `${runId}:p3:sub2_dup_active`,
      runId,
      userId: userA,
      planCode: 'EDGE_3M',
      status: 'active',
      commercialVersion: 1,
      clearedRestrictionEpoch: 0,
      expiresAtSec: clock.sec + 172_800,
      updatedAt: clock.iso,
    });
    results.checks.secondActiveRejected = {
      passed: false,
      note: 'CRITICAL: duplicate active row was allowed — partial unique index NOT enforced',
    };
  } catch (err) {
    const isUnique = isSqliteUniqueConstraintError(err);
    results.checks.secondActiveRejected = {
      passed: isUnique,
      isUniqueError: isUnique,
      error: serializeSafeError(err),
    };
  }

  // 3. Insert multiple non-active rows (expired + revoked + expired #2) -> MUST SUCCEED
  try {
    await db.insert(stgP5Subs).values({
      id: `${runId}:p3:sub3_expired_1`,
      runId,
      userId: userA,
      planCode: 'EDGE_1M',
      status: 'expired',
      commercialVersion: 1,
      clearedRestrictionEpoch: 0,
      expiresAtSec: clock.sec - 1000,
      updatedAt: clock.iso,
    });
    await db.insert(stgP5Subs).values({
      id: `${runId}:p3:sub4_revoked`,
      runId,
      userId: userA,
      planCode: 'EDGE_1M',
      status: 'revoked',
      commercialVersion: 1,
      clearedRestrictionEpoch: 0,
      expiresAtSec: clock.sec - 500,
      updatedAt: clock.iso,
    });
    await db.insert(stgP5Subs).values({
      id: `${runId}:p3:sub5_expired_2`,
      runId,
      userId: userA,
      planCode: 'EDGE_1M',
      status: 'expired',
      commercialVersion: 1,
      clearedRestrictionEpoch: 0,
      expiresAtSec: clock.sec - 100,
      updatedAt: clock.iso,
    });
    results.checks.multipleInactiveAllowed = { passed: true };
  } catch (err) {
    results.checks.multipleInactiveAllowed = { passed: false, error: serializeSafeError(err) };
  }

  // 4. UPDATE expired row to 'active' while sub1 is active -> MUST FAIL UNIQUE
  try {
    await db
      .update(stgP5Subs)
      .set({ status: 'active', updatedAt: clock.iso })
      .where(eq(stgP5Subs.id, `${runId}:p3:sub3_expired_1`));
    results.checks.updateExpiredToActiveWhileActiveExistsRejected = {
      passed: false,
      note: 'CRITICAL: UPDATE to second active row succeeded',
    };
  } catch (err) {
    const isUnique = isSqliteUniqueConstraintError(err);
    results.checks.updateExpiredToActiveWhileActiveExistsRejected = {
      passed: isUnique,
      isUniqueError: isUnique,
      error: serializeSafeError(err),
    };
  }

  // 5. Transition sub1 active -> expired, then insert new active sub6 -> MUST SUCCEED
  try {
    await db
      .update(stgP5Subs)
      .set({ status: 'expired', updatedAt: clock.iso })
      .where(eq(stgP5Subs.id, `${runId}:p3:sub1`));
    await db.insert(stgP5Subs).values({
      id: `${runId}:p3:sub6_replacement_active`,
      runId,
      userId: userA,
      planCode: 'EDGE_6M',
      status: 'active',
      commercialVersion: 2,
      clearedRestrictionEpoch: 0,
      expiresAtSec: clock.sec + 259_200,
      updatedAt: clock.iso,
    });
    results.checks.transitionAndReplaceActiveAllowed = { passed: true };
  } catch (err) {
    results.checks.transitionAndReplaceActiveAllowed = {
      passed: false,
      error: serializeSafeError(err),
    };
  }

  const allChecks = Object.values(results.checks);
  const metadataOk = results.indexMetadata.inspected
    ? Boolean(results.indexMetadata.indexPresent && results.indexMetadata.hasWhereClause)
    : true;
  results.passed = allChecks.every((c) => c.passed === true) && metadataOk;

  return results;
}
