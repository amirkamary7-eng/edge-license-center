/**
 * EDGE LICENSE CENTER by AMIRBTC — Phase 1.8.5.1.23.5
 * Probe P4: Atomic Nonce Burn & Lease Takeover (`ON CONFLICT ... DO UPDATE ... WHERE ... RETURNING *`)
 * (`tgcloud/lib/probes/probeP4UpsertReturning.js`)
 *
 * Uses consolidated synthetic table `stg_probe_control` (`kind = 'p4_nonce'` and `kind = 'p4_claim'`).
 * Zero access to production tables (`request_nonces`, etc.) or production KV keys.
 */

import { db as defaultSdkDb } from 'sdk';
import { eq, and, sql } from 'sdk/db';
import { stgProbeControl } from '../../schema.js';
import {
  PROBE_SUITE_VERSION,
  assertSyntheticRunId,
  assertAllowedAction,
  nowClock,
  serializeSafeError,
} from './stagingGuard.js';

const P4_ALLOWED_ACTIONS = new Set(['run', 'nonce_claim', 'lease_claim', 'cleanup']);
const KIND_NONCE = 'p4_nonce';
const KIND_CLAIM = 'p4_claim';

function normalizeControlRow(row) {
  if (!row || typeof row !== 'object') return null;
  return {
    id: row.id,
    runId: row.runId ?? row.run_id,
    kind: row.kind,
    itemKey: row.itemKey ?? row.item_key,
    status: row.status,
    leaseOwner: row.leaseOwner ?? row.lease_owner ?? null,
    leaseExpiresAtSec: Number(row.leaseExpiresAtSec ?? row.lease_expires_at_sec ?? 0),
    attemptCount: Number(row.attemptCount ?? row.attempt_count ?? 0),
    usesRemaining: Number(row.usesRemaining ?? row.uses_remaining ?? 0),
    maxUses: Number(row.maxUses ?? row.max_uses ?? 0),
    payloadJson: row.payloadJson ?? row.payload_json ?? '{}',
    createdAt: row.createdAt ?? row.created_at,
    updatedAt: row.updatedAt ?? row.updated_at,
  };
}

async function atomicNonceBurn(db, { runId, scope, nonce, nowSec, expiresAtSec, iso }) {
  const itemKey = `${scope}:${nonce}`;
  const id = `${runId}:${KIND_NONCE}:${itemKey}`;
  const inserted = await db.all(
    sql`INSERT INTO stg_probe_control (
          id,
          run_id,
          kind,
          item_key,
          status,
          lease_owner,
          lease_expires_at_sec,
          attempt_count,
          uses_remaining,
          max_uses,
          payload_json,
          created_at,
          updated_at
        ) VALUES (
          ${id},
          ${runId},
          ${KIND_NONCE},
          ${itemKey},
          ${'burned'},
          ${scope},
          ${expiresAtSec},
          ${1},
          ${0},
          ${1},
          ${JSON.stringify({ scope, nonce })},
          ${iso},
          ${iso}
        )
        ON CONFLICT DO NOTHING
        RETURNING *`
  );

  if (Array.isArray(inserted) && inserted.length === 1) {
    return { acquired: true, reason: 'FIRST_INSERT', row: normalizeControlRow(inserted[0]) };
  }

  // Allow reclaiming only if previously expired (explicit parameterized SQL without query-builder sql expressions)
  const reclaimed = await db.all(
    sql`UPDATE stg_probe_control
        SET lease_expires_at_sec = ${expiresAtSec},
            attempt_count = attempt_count + 1,
            updated_at = ${iso}
        WHERE run_id = ${runId}
          AND kind = ${KIND_NONCE}
          AND item_key = ${itemKey}
          AND lease_expires_at_sec <= ${nowSec}
        RETURNING *`
  );

  if (Array.isArray(reclaimed) && reclaimed.length === 1) {
    return { acquired: true, reason: 'RECLAIMED_EXPIRED', row: normalizeControlRow(reclaimed[0]) };
  }
  return { acquired: false, reason: 'REPLAY_REJECTED', row: null };
}

async function atomicLeaseClaim(db, { runId, claimKey, workerId, nowSec, leaseTtlSec, iso }) {
  const id = `${runId}:${KIND_CLAIM}:${claimKey}`;
  const leaseExpiresAtSec = nowSec + leaseTtlSec;

  // Step 1: Attempt fresh insert (wins if claim does not exist yet)
  const inserted = await db.all(
    sql`INSERT INTO stg_probe_control (
          id,
          run_id,
          kind,
          item_key,
          status,
          lease_owner,
          lease_expires_at_sec,
          attempt_count,
          uses_remaining,
          max_uses,
          payload_json,
          created_at,
          updated_at
        ) VALUES (
          ${id},
          ${runId},
          ${KIND_CLAIM},
          ${claimKey},
          ${'claimed'},
          ${workerId},
          ${leaseExpiresAtSec},
          ${1},
          ${0},
          ${0},
          ${JSON.stringify({ claimKey })},
          ${iso},
          ${iso}
        )
        ON CONFLICT DO NOTHING
        RETURNING *`
  );

  if (Array.isArray(inserted) && inserted.length === 1) {
    return { acquired: true, mode: 'FRESH_INSERT', row: normalizeControlRow(inserted[0]) };
  }

  // Step 2: Atomic conditional takeover if lease expired OR released
  const taken = await db.all(
    sql`UPDATE stg_probe_control
        SET status = 'claimed',
            lease_owner = ${workerId},
            lease_expires_at_sec = ${leaseExpiresAtSec},
            attempt_count = attempt_count + 1,
            updated_at = ${iso}
        WHERE run_id = ${runId}
          AND kind = ${KIND_CLAIM}
          AND item_key = ${claimKey}
          AND (status = 'released' OR lease_expires_at_sec <= ${nowSec})
        RETURNING *`
  );

  if (Array.isArray(taken) && taken.length === 1) {
    return { acquired: true, mode: 'TAKEOVER', row: normalizeControlRow(taken[0]) };
  }

  return { acquired: false, mode: 'HELD_BY_ACTIVE_OWNER', row: null };
}

export async function runProbeP4(payload = {}, deps = {}) {
  const db = deps.db || defaultSdkDb;
  const runId = assertSyntheticRunId(payload.runId);
  const action = assertAllowedAction(payload.action, P4_ALLOWED_ACTIONS);
  const clock = nowClock();

  if (action === 'cleanup') {
    await db
      .delete(stgProbeControl)
      .where(and(eq(stgProbeControl.runId, runId), eq(stgProbeControl.kind, KIND_NONCE)));
    await db
      .delete(stgProbeControl)
      .where(and(eq(stgProbeControl.runId, runId), eq(stgProbeControl.kind, KIND_CLAIM)));
    const remainingNonce = await db
      .select()
      .from(stgProbeControl)
      .where(and(eq(stgProbeControl.runId, runId), eq(stgProbeControl.kind, KIND_NONCE)));
    const remainingClaim = await db
      .select()
      .from(stgProbeControl)
      .where(and(eq(stgProbeControl.runId, runId), eq(stgProbeControl.kind, KIND_CLAIM)));
    return {
      probe: 'P4',
      suiteVersion: PROBE_SUITE_VERSION,
      action,
      runId,
      cleaned: remainingNonce.length === 0 && remainingClaim.length === 0,
      remainingRows: remainingNonce.length + remainingClaim.length,
    };
  }

  if (action === 'nonce_claim') {
    const scope =
      typeof payload.scope === 'string' && /^[a-z0-9_:-]{1,48}$/i.test(payload.scope)
        ? payload.scope
        : 'p4_manual';
    const nonce =
      typeof payload.nonce === 'string' && /^[a-z0-9_:-]{1,64}$/i.test(payload.nonce)
        ? payload.nonce
        : 'nonce_1';
    const res = await atomicNonceBurn(db, {
      runId,
      scope,
      nonce,
      nowSec: clock.sec,
      expiresAtSec: clock.sec + 120,
      iso: clock.iso,
    });
    return { probe: 'P4', suiteVersion: PROBE_SUITE_VERSION, action, runId, ...res };
  }

  if (action === 'lease_claim') {
    const claimKey =
      typeof payload.claimKey === 'string' && /^[a-z0-9_:-]{1,64}$/i.test(payload.claimKey)
        ? payload.claimKey
        : 'claim_1';
    const workerId =
      typeof payload.workerId === 'string' && /^[a-z0-9_.:-]{1,64}$/i.test(payload.workerId)
        ? payload.workerId
        : 'worker_1';
    const leaseTtlSec =
      typeof payload.leaseTtlSec === 'number' && payload.leaseTtlSec >= 1 && payload.leaseTtlSec <= 300
        ? Math.floor(payload.leaseTtlSec)
        : 30;
    const res = await atomicLeaseClaim(db, {
      runId,
      claimKey,
      workerId,
      nowSec: clock.sec,
      leaseTtlSec,
      iso: clock.iso,
    });
    return { probe: 'P4', suiteVersion: PROBE_SUITE_VERSION, action, runId, ...res };
  }

  // Full deterministic P4 verification suite
  await db
    .delete(stgProbeControl)
    .where(and(eq(stgProbeControl.runId, runId), eq(stgProbeControl.kind, KIND_NONCE)));
  await db
    .delete(stgProbeControl)
    .where(and(eq(stgProbeControl.runId, runId), eq(stgProbeControl.kind, KIND_CLAIM)));

  const checks = {};

  // 1. Atomic nonce burn: first succeeds, replay fails, expired nonce reclaims
  try {
    const first = await atomicNonceBurn(db, {
      runId,
      scope: 'auth',
      nonce: 'n_1',
      nowSec: clock.sec,
      expiresAtSec: clock.sec + 120,
      iso: clock.iso,
    });
    const replay = await atomicNonceBurn(db, {
      runId,
      scope: 'auth',
      nonce: 'n_1',
      nowSec: clock.sec + 5,
      expiresAtSec: clock.sec + 125,
      iso: clock.iso,
    });
    const expiredReclaim = await atomicNonceBurn(db, {
      runId,
      scope: 'auth',
      nonce: 'n_1',
      nowSec: clock.sec + 130,
      expiresAtSec: clock.sec + 250,
      iso: clock.iso,
    });
    checks.atomicNonceBurn = {
      passed:
        first.acquired === true &&
        replay.acquired === false &&
        replay.reason === 'REPLAY_REJECTED' &&
        expiredReclaim.acquired === true &&
        expiredReclaim.reason === 'RECLAIMED_EXPIRED',
      firstAcquired: first.acquired,
      replayRejected: !replay.acquired,
      expiredReclaimed: expiredReclaim.acquired,
    };
  } catch (err) {
    checks.atomicNonceBurn = { passed: false, error: serializeSafeError(err) };
  }

  // 2. Lease fresh claim -> active contention rejected -> expired takeover -> released takeover
  try {
    const claimA = await atomicLeaseClaim(db, {
      runId,
      claimKey: 'order_lease_1',
      workerId: 'worker_A',
      nowSec: clock.sec,
      leaseTtlSec: 60,
      iso: clock.iso,
    });
    const blockedB = await atomicLeaseClaim(db, {
      runId,
      claimKey: 'order_lease_1',
      workerId: 'worker_B',
      nowSec: clock.sec + 10,
      leaseTtlSec: 60,
      iso: clock.iso,
    });
    const expiredTakeoverB = await atomicLeaseClaim(db, {
      runId,
      claimKey: 'order_lease_1',
      workerId: 'worker_B',
      nowSec: clock.sec + 65,
      leaseTtlSec: 60,
      iso: clock.iso,
    });

    // Release explicitly by worker_B and verify worker_C takes over immediately
    await db
      .update(stgProbeControl)
      .set({ status: 'released', updatedAt: clock.iso })
      .where(
        and(
          eq(stgProbeControl.runId, runId),
          eq(stgProbeControl.kind, KIND_CLAIM),
          eq(stgProbeControl.itemKey, 'order_lease_1'),
          eq(stgProbeControl.leaseOwner, 'worker_B')
        )
      );

    const releasedTakeoverC = await atomicLeaseClaim(db, {
      runId,
      claimKey: 'order_lease_1',
      workerId: 'worker_C',
      nowSec: clock.sec + 70,
      leaseTtlSec: 60,
      iso: clock.iso,
    });

    checks.atomicLeaseLifecycle = {
      passed:
        claimA.acquired === true &&
        claimA.mode === 'FRESH_INSERT' &&
        blockedB.acquired === false &&
        blockedB.mode === 'HELD_BY_ACTIVE_OWNER' &&
        expiredTakeoverB.acquired === true &&
        expiredTakeoverB.mode === 'TAKEOVER' &&
        expiredTakeoverB.row?.leaseOwner === 'worker_B' &&
        releasedTakeoverC.acquired === true &&
        releasedTakeoverC.row?.leaseOwner === 'worker_C' &&
        releasedTakeoverC.row?.attemptCount === 3,
      attemptCountFinal: releasedTakeoverC.row?.attemptCount ?? null,
    };
  } catch (err) {
    checks.atomicLeaseLifecycle = { passed: false, error: serializeSafeError(err) };
  }

  return {
    probe: 'P4',
    suiteVersion: PROBE_SUITE_VERSION,
    action,
    runId,
    executedAt: clock.iso,
    checks,
    passed: Object.values(checks).every((c) => c.passed === true),
  };
}
