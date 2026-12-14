/**
 * EDGE LICENSE CENTER by AMIRBTC — Phase 1.8.5.1.23.2
 * Probe P2 — Single-Statement Compare-And-Swap (CAS) Concurrency Probe
 *
 * Explicit actions (no silent mutating default):
 *   - `seed`: initializes 1 synthetic `stg_p2_cas` row (`status='pending', version=1`).
 *   - `negative_checks`: verifies wrong `lease_owner`, wrong `version`, and wrong `status`
 *     all return 0 rows and leave the row untouched at `version=1`.
 *   - `attempt`: executes single-statement conditional CAS UPDATE ... RETURNING *.
 *     Distinguishes `CAS_WON`, `CAS_LOST`, and `MISSING_SEED_ROW` accurately and records
 *     start/end timestamps for concurrent overlap verification.
 *   - `verify`: validates final row (`status='applied'`, `version=2`, expected winner identity).
 *   - `cleanup`: deletes all synthetic rows for `runId`.
 */

import { db } from 'sdk';
import { and, eq, sql } from 'sdk/db';
import { stgP2Cas } from '../schema.js';
import {
  STAGING_SUITE_VERSION,
  assertAllowedAction,
  assertSyntheticRunId,
  nowClock,
  serializeSafeError,
} from '../lib/stagingGuard.js';

const ALLOWED_ACTIONS = new Set(['seed', 'negative_checks', 'attempt', 'verify', 'cleanup']);

export default async function probeP2CasConcurrency(input = {}) {
  const startedAtMs = Date.now();
  const runId = assertSyntheticRunId(input.runId);
  const action = assertAllowedAction(input.action, ALLOWED_ACTIONS);
  const rowId = `${runId}:order-001`;
  const expectedLeaseOwner = String(input.expectedLeaseOwner || 'lease_shared_race');
  const clock = nowClock();

  if (action === 'cleanup') {
    await db.delete(stgP2Cas).where(eq(stgP2Cas.runId, runId)).run();
    return {
      ok: true,
      passed: true,
      probe: 'P2',
      action: 'cleanup',
      runId,
      durationMs: Date.now() - startedAtMs,
    };
  }

  if (action === 'seed') {
    await db.delete(stgP2Cas).where(eq(stgP2Cas.runId, runId)).run();
    const inserted = await db
      .insert(stgP2Cas)
      .values({
        id: rowId,
        runId,
        status: 'pending',
        version: 1,
        leaseOwner: expectedLeaseOwner,
        appliedBy: null,
        updatedAt: clock.iso,
      })
      .returning();

    const ok = Array.isArray(inserted) && inserted.length === 1;
    return {
      ok,
      passed: ok,
      probe: 'P2',
      action: 'seed',
      runId,
      row: inserted[0] || null,
      suiteVersion: STAGING_SUITE_VERSION,
      durationMs: Date.now() - startedAtMs,
    };
  }

  if (action === 'negative_checks') {
    const existing = await db.select().from(stgP2Cas).where(eq(stgP2Cas.id, rowId)).get();
    if (!existing || existing.status !== 'pending' || existing.version !== 1) {
      return {
        ok: false,
        passed: false,
        probe: 'P2',
        action: 'negative_checks',
        runId,
        reason: 'MISSING_OR_DIRTY_SEED_ROW',
        durationMs: Date.now() - startedAtMs,
      };
    }

    const wrongOwner = await db
      .update(stgP2Cas)
      .set({ status: 'applied', version: sql`${stgP2Cas.version} + 1`, appliedBy: 'bad_owner', updatedAt: clock.iso })
      .where(
        and(
          eq(stgP2Cas.id, rowId),
          eq(stgP2Cas.status, 'pending'),
          eq(stgP2Cas.version, 1),
          eq(stgP2Cas.leaseOwner, 'lease_wrong_owner')
        )
      )
      .returning();

    const wrongVersion = await db
      .update(stgP2Cas)
      .set({ status: 'applied', version: sql`${stgP2Cas.version} + 1`, appliedBy: 'bad_ver', updatedAt: clock.iso })
      .where(
        and(
          eq(stgP2Cas.id, rowId),
          eq(stgP2Cas.status, 'pending'),
          eq(stgP2Cas.version, 99),
          eq(stgP2Cas.leaseOwner, expectedLeaseOwner)
        )
      )
      .returning();

    const wrongStatus = await db
      .update(stgP2Cas)
      .set({ status: 'applied', version: sql`${stgP2Cas.version} + 1`, appliedBy: 'bad_status', updatedAt: clock.iso })
      .where(
        and(
          eq(stgP2Cas.id, rowId),
          eq(stgP2Cas.status, 'applying'),
          eq(stgP2Cas.version, 1),
          eq(stgP2Cas.leaseOwner, expectedLeaseOwner)
        )
      )
      .returning();

    const after = await db.select().from(stgP2Cas).where(eq(stgP2Cas.id, rowId)).get();
    const checks = {
      wrongOwnerRejected: Array.isArray(wrongOwner) && wrongOwner.length === 0,
      wrongVersionRejected: Array.isArray(wrongVersion) && wrongVersion.length === 0,
      wrongStatusRejected: Array.isArray(wrongStatus) && wrongStatus.length === 0,
      seedRowUntouched: Boolean(after && after.status === 'pending' && after.version === 1 && after.appliedBy === null),
    };
    const passed = Object.values(checks).every(Boolean);

    return {
      ok: passed,
      passed,
      probe: 'P2',
      action: 'negative_checks',
      runId,
      checks,
      durationMs: Date.now() - startedAtMs,
    };
  }

  if (action === 'verify') {
    const row = await db.select().from(stgP2Cas).where(eq(stgP2Cas.id, rowId)).get();
    const expectedWinner = typeof input.expectedWinner === 'string' ? input.expectedWinner : null;
    const winnerMatches = expectedWinner ? row?.appliedBy === expectedWinner : Boolean(row?.appliedBy);
    const invariantSatisfied = Boolean(
      row && row.status === 'applied' && row.version === 2 && winnerMatches
    );
    return {
      ok: invariantSatisfied,
      passed: invariantSatisfied,
      probe: 'P2',
      action: 'verify',
      runId,
      row: row || null,
      invariantSatisfied,
      durationMs: Date.now() - startedAtMs,
    };
  }

  // action === 'attempt'
  const workerId =
    typeof input.workerId === 'string' && input.workerId.trim()
      ? input.workerId.trim()
      : `worker_${Math.random().toString(36).slice(2, 8)}`;
  const expectedStatus = String(input.expectedStatus || 'pending');
  const expectedVersion = Number.isInteger(input.expectedVersion) ? input.expectedVersion : 1;

  try {
    const updated = await db
      .update(stgP2Cas)
      .set({
        status: 'applied',
        version: sql`${stgP2Cas.version} + 1`,
        appliedBy: workerId,
        updatedAt: clock.iso,
      })
      .where(
        and(
          eq(stgP2Cas.id, rowId),
          eq(stgP2Cas.status, expectedStatus),
          eq(stgP2Cas.version, expectedVersion),
          eq(stgP2Cas.leaseOwner, expectedLeaseOwner)
        )
      )
      .returning();

    const returnedRow = Array.isArray(updated) && updated.length === 1 ? updated[0] : null;
    if (returnedRow) {
      const winnerIdentityValid =
        returnedRow.appliedBy === workerId &&
        Number(returnedRow.version) === expectedVersion + 1 &&
        returnedRow.status === 'applied';

      return {
        ok: winnerIdentityValid,
        probe: 'P2',
        action: 'attempt',
        runId,
        workerId,
        outcome: winnerIdentityValid ? 'CAS_WON' : 'CAS_CORRUPT_RETURN',
        won: winnerIdentityValid,
        returnedCount: updated.length,
        returnedRow,
        startedAtMs,
        finishedAtMs: Date.now(),
        durationMs: Date.now() - startedAtMs,
      };
    }

    // Distinguish genuine CAS loss from missing seed row
    const postCheck = await db.select().from(stgP2Cas).where(eq(stgP2Cas.id, rowId)).get();
    if (!postCheck) {
      return {
        ok: false,
        probe: 'P2',
        action: 'attempt',
        runId,
        workerId,
        outcome: 'MISSING_SEED_ROW',
        won: false,
        returnedCount: 0,
        returnedRow: null,
        startedAtMs,
        finishedAtMs: Date.now(),
        durationMs: Date.now() - startedAtMs,
      };
    }

    return {
      ok: true,
      probe: 'P2',
      action: 'attempt',
      runId,
      workerId,
      outcome: 'CAS_LOST',
      won: false,
      returnedCount: 0,
      returnedRow: null,
      startedAtMs,
      finishedAtMs: Date.now(),
      durationMs: Date.now() - startedAtMs,
    };
  } catch (err) {
    return {
      ok: false,
      probe: 'P2',
      action: 'attempt',
      runId,
      workerId,
      outcome: 'CAS_ERROR',
      won: false,
      error: serializeSafeError(err),
      startedAtMs,
      finishedAtMs: Date.now(),
      durationMs: Date.now() - startedAtMs,
    };
  }
}
