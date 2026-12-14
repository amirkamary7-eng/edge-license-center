/**
 * EDGE LICENSE CENTER by AMIRBTC — Phase 1.8.5.1.23.2
 * Probe P4 — Atomic UPSERT, Conflict Resolution, Lease Fencing & RETURNING Probe
 *
 * Explicit actions (no silent mutating default):
 *   - `run`: verifies all sequential semantics:
 *       1. Nonce `INSERT ... ON CONFLICT DO NOTHING RETURNING *` (1st wins, replay returns 0).
 *       2. Lease claim + live lease takeover blocked (0 rows).
 *       3. Expired lease takeover succeeds (1 row, `attempt_count` incremented).
 *       4. Released lease (`status='released'`) takeover succeeds (`attempt_count` incremented).
 *       5. Negative conditional UPDATE (wrong `lease_owner` returns 0 rows) + positive UPDATE.
 *       6. Negative conditional DELETE (wrong `status` returns 0 rows) + positive DELETE.
 *   - `nonce_claim`: single atomic nonce consumption action for concurrent race harnesses.
 *   - `lease_claim`: single atomic lease claim/takeover action for concurrent race harnesses.
 *   - `cleanup`: deletes all synthetic P4 rows for `runId`.
 */

import { db } from 'sdk';
import { and, eq, sql } from 'sdk/db';
import { stgP4Claims, stgP4Nonces } from '../schema.js';
import {
  STAGING_SUITE_VERSION,
  assertAllowedAction,
  assertSyntheticRunId,
  nowClock,
  serializeSafeError,
} from '../lib/stagingGuard.js';

const ALLOWED_ACTIONS = new Set(['run', 'nonce_claim', 'lease_claim', 'cleanup']);

export default async function probeP4UpsertReturning(input = {}) {
  const startedAtMs = Date.now();
  const runId = assertSyntheticRunId(input.runId);
  const action = assertAllowedAction(input.action, ALLOWED_ACTIONS);
  const clock = nowClock();

  if (action === 'cleanup') {
    await db.delete(stgP4Claims).where(eq(stgP4Claims.runId, runId)).run();
    await db.delete(stgP4Nonces).where(eq(stgP4Nonces.runId, runId)).run();
    return {
      ok: true,
      passed: true,
      probe: 'P4',
      action: 'cleanup',
      runId,
      durationMs: Date.now() - startedAtMs,
    };
  }

  // Concurrent-harness action: atomic single-use nonce consumption
  if (action === 'nonce_claim') {
    const scope = String(input.scope || 'stg_handoff_race');
    const nonce = String(input.nonce || 'nonce_race_001');
    const actorId = String(input.actorId || 'worker_unknown');
    try {
      const inserted = await db
        .insert(stgP4Nonces)
        .values({ runId, scope, nonce, actorId, createdAt: clock.iso })
        .onConflictDoNothing()
        .returning();
      const won = Array.isArray(inserted) && inserted.length === 1;
      return {
        ok: true,
        probe: 'P4',
        action: 'nonce_claim',
        runId,
        actorId,
        won,
        returnedCount: Array.isArray(inserted) ? inserted.length : 0,
        durationMs: Date.now() - startedAtMs,
      };
    } catch (err) {
      return {
        ok: false,
        probe: 'P4',
        action: 'nonce_claim',
        runId,
        actorId,
        won: false,
        error: serializeSafeError(err),
        durationMs: Date.now() - startedAtMs,
      };
    }
  }

  // Concurrent-harness action: atomic lease claim / expired-or-released takeover
  if (action === 'lease_claim') {
    const claimKey = String(input.claimKey || `${runId}:race_claim_1`);
    const leaseOwner = String(input.leaseOwner || 'worker_unknown');
    const nowSec = Number.isInteger(input.nowSec) ? input.nowSec : clock.sec;
    const ttlSec = Number.isInteger(input.ttlSec) ? input.ttlSec : 60;
    try {
      const claimed = await db.all(
        sql`INSERT INTO stg_p4_claims (claim_key, run_id, status, lease_owner, lease_expires_at_sec, attempt_count, updated_at)
            VALUES (${claimKey}, ${runId}, 'processing', ${leaseOwner}, ${nowSec + ttlSec}, 1, ${clock.iso})
            ON CONFLICT(claim_key) DO UPDATE SET
              status = 'processing',
              lease_owner = excluded.lease_owner,
              lease_expires_at_sec = excluded.lease_expires_at_sec,
              attempt_count = stg_p4_claims.attempt_count + 1,
              updated_at = excluded.updated_at
            WHERE stg_p4_claims.status = 'released'
               OR (stg_p4_claims.status = 'processing' AND stg_p4_claims.lease_expires_at_sec <= ${nowSec})
            RETURNING *`
      );
      const won = Array.isArray(claimed) && claimed.length === 1;
      return {
        ok: true,
        probe: 'P4',
        action: 'lease_claim',
        runId,
        claimKey,
        leaseOwner,
        won,
        row: won ? claimed[0] : null,
        durationMs: Date.now() - startedAtMs,
      };
    } catch (err) {
      return {
        ok: false,
        probe: 'P4',
        action: 'lease_claim',
        runId,
        claimKey,
        leaseOwner,
        won: false,
        error: serializeSafeError(err),
        durationMs: Date.now() - startedAtMs,
      };
    }
  }

  // action === 'run'
  await db.delete(stgP4Claims).where(eq(stgP4Claims.runId, runId)).run();
  await db.delete(stgP4Nonces).where(eq(stgP4Nonces.runId, runId)).run();

  const checks = {
    nonceFirstInsertReturnedOne: false,
    nonceReplayReturnedZero: false,
    claimInitialInsertReturnedOne: false,
    liveLeaseTakeoverBlocked: false,
    expiredLeaseTakeoverSucceeded: false,
    releasedLeaseTakeoverSucceeded: false,
    negativeWrongOwnerUpdateReturnedZero: false,
    conditionalUpdateReturningSucceeded: false,
    negativeWrongStatusDeleteReturnedZero: false,
    conditionalDeleteReturningSucceeded: false,
    errors: [],
  };

  // 1. Nonce replay prevention
  try {
    const first = await db
      .insert(stgP4Nonces)
      .values({ runId, scope: 'stg_handoff', nonce: 'nonce_abc_001', actorId: 'actor_1', createdAt: clock.iso })
      .onConflictDoNothing()
      .returning();
    checks.nonceFirstInsertReturnedOne = Array.isArray(first) && first.length === 1;

    const replay = await db
      .insert(stgP4Nonces)
      .values({ runId, scope: 'stg_handoff', nonce: 'nonce_abc_001', actorId: 'actor_1', createdAt: clock.iso })
      .onConflictDoNothing()
      .returning();
    checks.nonceReplayReturnedZero = Array.isArray(replay) && replay.length === 0;
  } catch (err) {
    checks.errors.push({ step: 'nonce_on_conflict_do_nothing', error: serializeSafeError(err) });
  }

  // 2. Lease claim, live block, expired takeover, and released takeover
  const claimKey = `${runId}:upd_10001`;
  const liveExpiry = clock.sec + 120;
  try {
    const initialClaim = await db
      .insert(stgP4Claims)
      .values({
        claimKey,
        runId,
        status: 'processing',
        leaseOwner: 'worker_A',
        leaseExpiresAtSec: liveExpiry,
        attemptCount: 1,
        updatedAt: clock.iso,
      })
      .onConflictDoNothing()
      .returning();
    checks.claimInitialInsertReturnedOne = Array.isArray(initialClaim) && initialClaim.length === 1;

    // Live lease takeover MUST return 0 rows
    const blockedTakeover = await db.all(
      sql`INSERT INTO stg_p4_claims (claim_key, run_id, status, lease_owner, lease_expires_at_sec, attempt_count, updated_at)
          VALUES (${claimKey}, ${runId}, 'processing', 'worker_B', ${liveExpiry + 60}, 1, ${clock.iso})
          ON CONFLICT(claim_key) DO UPDATE SET
            status = 'processing',
            lease_owner = excluded.lease_owner,
            lease_expires_at_sec = excluded.lease_expires_at_sec,
            attempt_count = stg_p4_claims.attempt_count + 1,
            updated_at = excluded.updated_at
          WHERE stg_p4_claims.status = 'released'
             OR (stg_p4_claims.status = 'processing' AND stg_p4_claims.lease_expires_at_sec <= ${clock.sec})
          RETURNING *`
    );
    checks.liveLeaseTakeoverBlocked = Array.isArray(blockedTakeover) && blockedTakeover.length === 0;

    // Expired lease takeover MUST return 1 row owned by worker_C, attempt_count = 2
    const afterExpirySec = liveExpiry + 5;
    const validTakeover = await db.all(
      sql`INSERT INTO stg_p4_claims (claim_key, run_id, status, lease_owner, lease_expires_at_sec, attempt_count, updated_at)
          VALUES (${claimKey}, ${runId}, 'processing', 'worker_C', ${afterExpirySec + 60}, 1, ${clock.iso})
          ON CONFLICT(claim_key) DO UPDATE SET
            status = 'processing',
            lease_owner = excluded.lease_owner,
            lease_expires_at_sec = excluded.lease_expires_at_sec,
            attempt_count = stg_p4_claims.attempt_count + 1,
            updated_at = excluded.updated_at
          WHERE stg_p4_claims.status = 'released'
             OR (stg_p4_claims.status = 'processing' AND stg_p4_claims.lease_expires_at_sec <= ${afterExpirySec})
          RETURNING *`
    );
    checks.expiredLeaseTakeoverSucceeded =
      Array.isArray(validTakeover) &&
      validTakeover.length === 1 &&
      validTakeover[0].lease_owner === 'worker_C' &&
      Number(validTakeover[0].attempt_count) === 2;

    // Explicitly mark status = 'released' with future expiry and prove takeover works via 'released' branch
    await db
      .update(stgP4Claims)
      .set({ status: 'released', updatedAt: clock.iso })
      .where(and(eq(stgP4Claims.claimKey, claimKey), eq(stgP4Claims.leaseOwner, 'worker_C')))
      .run();

    const releasedTakeover = await db.all(
      sql`INSERT INTO stg_p4_claims (claim_key, run_id, status, lease_owner, lease_expires_at_sec, attempt_count, updated_at)
          VALUES (${claimKey}, ${runId}, 'processing', 'worker_D', ${afterExpirySec + 120}, 1, ${clock.iso})
          ON CONFLICT(claim_key) DO UPDATE SET
            status = 'processing',
            lease_owner = excluded.lease_owner,
            lease_expires_at_sec = excluded.lease_expires_at_sec,
            attempt_count = stg_p4_claims.attempt_count + 1,
            updated_at = excluded.updated_at
          WHERE stg_p4_claims.status = 'released'
             OR (stg_p4_claims.status = 'processing' AND stg_p4_claims.lease_expires_at_sec <= ${afterExpirySec})
          RETURNING *`
    );
    checks.releasedLeaseTakeoverSucceeded =
      Array.isArray(releasedTakeover) &&
      releasedTakeover.length === 1 &&
      releasedTakeover[0].lease_owner === 'worker_D' &&
      Number(releasedTakeover[0].attempt_count) === 3;
  } catch (err) {
    checks.errors.push({ step: 'claim_on_conflict_do_update_where', error: serializeSafeError(err) });
  }

  // 3. Negative + Positive conditional UPDATE ... WHERE ... RETURNING *
  try {
    const wrongOwnerUpdate = await db
      .update(stgP4Claims)
      .set({ status: 'completed', updatedAt: clock.iso })
      .where(
        and(
          eq(stgP4Claims.claimKey, claimKey),
          eq(stgP4Claims.status, 'processing'),
          eq(stgP4Claims.leaseOwner, 'worker_WRONG')
        )
      )
      .returning();
    checks.negativeWrongOwnerUpdateReturnedZero =
      Array.isArray(wrongOwnerUpdate) && wrongOwnerUpdate.length === 0;

    const completed = await db
      .update(stgP4Claims)
      .set({ status: 'completed', updatedAt: clock.iso })
      .where(
        and(
          eq(stgP4Claims.claimKey, claimKey),
          eq(stgP4Claims.status, 'processing'),
          eq(stgP4Claims.leaseOwner, 'worker_D')
        )
      )
      .returning();
    checks.conditionalUpdateReturningSucceeded =
      Array.isArray(completed) && completed.length === 1 && completed[0].status === 'completed';
  } catch (err) {
    checks.errors.push({ step: 'conditional_update_returning', error: serializeSafeError(err) });
  }

  // 4. Negative + Positive conditional DELETE ... WHERE ... RETURNING *
  try {
    const wrongStatusDelete = await db
      .delete(stgP4Claims)
      .where(and(eq(stgP4Claims.claimKey, claimKey), eq(stgP4Claims.status, 'processing')))
      .returning();
    checks.negativeWrongStatusDeleteReturnedZero =
      Array.isArray(wrongStatusDelete) && wrongStatusDelete.length === 0;

    const deleted = await db
      .delete(stgP4Claims)
      .where(and(eq(stgP4Claims.claimKey, claimKey), eq(stgP4Claims.status, 'completed')))
      .returning();
    checks.conditionalDeleteReturningSucceeded =
      Array.isArray(deleted) && deleted.length === 1 && deleted[0].claimKey === claimKey;
  } catch (err) {
    checks.errors.push({ step: 'conditional_delete_returning', error: serializeSafeError(err) });
  }

  const passed =
    checks.nonceFirstInsertReturnedOne &&
    checks.nonceReplayReturnedZero &&
    checks.claimInitialInsertReturnedOne &&
    checks.liveLeaseTakeoverBlocked &&
    checks.expiredLeaseTakeoverSucceeded &&
    checks.releasedLeaseTakeoverSucceeded &&
    checks.negativeWrongOwnerUpdateReturnedZero &&
    checks.conditionalUpdateReturningSucceeded &&
    checks.negativeWrongStatusDeleteReturnedZero &&
    checks.conditionalDeleteReturningSucceeded &&
    checks.errors.length === 0;

  return {
    ok: passed,
    passed,
    probe: 'P4',
    action: 'run',
    runId,
    suiteVersion: STAGING_SUITE_VERSION,
    checks,
    durationMs: Date.now() - startedAtMs,
  };
}
