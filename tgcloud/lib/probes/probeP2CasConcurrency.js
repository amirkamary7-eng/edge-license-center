/**
 * EDGE LICENSE CENTER by AMIRBTC — Phase 1.8.5.1.23.5
 * Probe P2: Atomic Conditional UPDATE ... RETURNING * (CAS) & 5-Layer Concurrency Telemetry
 * (`tgcloud/lib/probes/probeP2CasConcurrency.js`)
 *
 * Uses consolidated synthetic table `stg_probe_cas` (`kind = 'p2_cas'`).
 * Zero access to production tables or production KV keys.
 *
 * Design Correction D compliance:
 * - Every `attempt` returns `startedAtMs`, `finishedAtMs`, `dbExecMs`, `durationMs`,
 *   `isolateInstanceId`, and exact outcome classification:
 *   `CAS_WON` | `CAS_LOST` | `MISSING_SEED_ROW` | `SQLITE_BUSY` | `CAS_CORRUPT_RETURN` | `CAS_ERROR`.
 */

import { db as defaultSdkDb } from 'sdk';
import { eq, and } from 'sdk/db';
import { stgProbeCas } from '../../schema.js';
import {
  PROBE_SUITE_VERSION,
  ISOLATE_INSTANCE_ID,
  assertSyntheticRunId,
  assertAllowedAction,
  nowClock,
  nowMonotonicSample,
  roundDurationMs,
  serializeSafeError,
  isSqliteBusyError,
} from './stagingGuard.js';

const P2_ALLOWED_ACTIONS = new Set(['seed', 'negative_checks', 'attempt', 'verify', 'cleanup']);
const P2_KIND = 'p2_cas';

function buildTargetId(runId) {
  return `${runId}:p2:target`;
}

export async function runProbeP2(payload = {}, deps = {}) {
  const db = deps.db || defaultSdkDb;
  const runId = assertSyntheticRunId(payload.runId);
  const action = assertAllowedAction(payload.action, P2_ALLOWED_ACTIONS);
  const targetId = buildTargetId(runId);
  const clock = nowClock();

  if (action === 'cleanup') {
    await db
      .delete(stgProbeCas)
      .where(and(eq(stgProbeCas.runId, runId), eq(stgProbeCas.kind, P2_KIND)));
    const remaining = await db
      .select()
      .from(stgProbeCas)
      .where(and(eq(stgProbeCas.runId, runId), eq(stgProbeCas.kind, P2_KIND)));
    return {
      probe: 'P2',
      suiteVersion: PROBE_SUITE_VERSION,
      action,
      runId,
      cleaned: remaining.length === 0,
      remainingRows: remaining.length,
    };
  }

  if (action === 'seed') {
    await db
      .delete(stgProbeCas)
      .where(and(eq(stgProbeCas.runId, runId), eq(stgProbeCas.kind, P2_KIND)));
    await db.insert(stgProbeCas).values({
      id: targetId,
      runId,
      kind: P2_KIND,
      status: 'pending',
      version: 1,
      counter: 0,
      leaseOwner: '',
      appliedBy: null,
      lastWorkerSlot: -1,
      updatedAt: clock.iso,
    });
    return {
      probe: 'P2',
      suiteVersion: PROBE_SUITE_VERSION,
      action,
      runId,
      targetId,
      seeded: true,
      initialState: { status: 'pending', version: 1, appliedBy: null },
      isolateInstanceId: ISOLATE_INSTANCE_ID,
    };
  }

  if (action === 'negative_checks') {
    const existing = await db
      .select()
      .from(stgProbeCas)
      .where(and(eq(stgProbeCas.id, targetId), eq(stgProbeCas.runId, runId)));
    if (existing.length === 0) {
      return {
        probe: 'P2',
        suiteVersion: PROBE_SUITE_VERSION,
        action,
        runId,
        passed: false,
        error: 'SEED_ROW_MISSING',
      };
    }

    const wrongVersion = await db
      .update(stgProbeCas)
      .set({ status: 'applied', version: 99, appliedBy: 'wrong_ver', updatedAt: clock.iso })
      .where(
        and(
          eq(stgProbeCas.id, targetId),
          eq(stgProbeCas.runId, runId),
          eq(stgProbeCas.kind, P2_KIND),
          eq(stgProbeCas.status, 'pending'),
          eq(stgProbeCas.version, 999)
        )
      )
      .returning();

    const wrongStatus = await db
      .update(stgProbeCas)
      .set({ status: 'applied', version: 2, appliedBy: 'wrong_status', updatedAt: clock.iso })
      .where(
        and(
          eq(stgProbeCas.id, targetId),
          eq(stgProbeCas.runId, runId),
          eq(stgProbeCas.kind, P2_KIND),
          eq(stgProbeCas.status, 'revoked'),
          eq(stgProbeCas.version, 1)
        )
      )
      .returning();

    const after = await db
      .select()
      .from(stgProbeCas)
      .where(and(eq(stgProbeCas.id, targetId), eq(stgProbeCas.runId, runId)));

    const unchanged =
      after.length === 1 &&
      after[0].status === 'pending' &&
      after[0].version === 1 &&
      after[0].appliedBy === null;

    return {
      probe: 'P2',
      suiteVersion: PROBE_SUITE_VERSION,
      action,
      runId,
      wrongVersionRowsReturned: Array.isArray(wrongVersion) ? wrongVersion.length : -1,
      wrongStatusRowsReturned: Array.isArray(wrongStatus) ? wrongStatus.length : -1,
      unchanged,
      passed:
        Array.isArray(wrongVersion) &&
        wrongVersion.length === 0 &&
        Array.isArray(wrongStatus) &&
        wrongStatus.length === 0 &&
        unchanged,
    };
  }

  if (action === 'attempt') {
    // Wall-clock timestamps and monotonic clock samples are recorded in strictly separate fields.
    const startedAtMs = Date.now();
    const monoStart = nowMonotonicSample();
    const workerSlot =
      typeof payload.workerSlot === 'number' && Number.isInteger(payload.workerSlot)
        ? payload.workerSlot
        : null;
    const workerId =
      typeof payload.workerId === 'string' && /^[a-zA-Z0-9_.:-]{1,64}$/.test(payload.workerId)
        ? payload.workerId
        : workerSlot !== null
          ? `worker_slot_${workerSlot}`
          : `worker_${startedAtMs}`;

    let dbMonoStart = nowMonotonicSample();
    let dbMonoEnd = dbMonoStart;
    try {
      dbMonoStart = nowMonotonicSample();
      const updated = await db
        .update(stgProbeCas)
        .set({
          status: 'applied',
          version: 2,
          counter: 1,
          appliedBy: workerId,
          lastWorkerSlot: workerSlot ?? -1,
          updatedAt: nowClock().iso,
        })
        .where(
          and(
            eq(stgProbeCas.id, targetId),
            eq(stgProbeCas.runId, runId),
            eq(stgProbeCas.kind, P2_KIND),
            eq(stgProbeCas.status, 'pending'),
            eq(stgProbeCas.version, 1)
          )
        )
        .returning();
      dbMonoEnd = nowMonotonicSample();

      const buildTiming = () => {
        const monoEnd = nowMonotonicSample();
        const finishedAtMs = Date.now();
        return {
          startedAtMs,
          finishedAtMs,
          monotonicStartMs: monoStart.ms,
          monotonicEndMs: monoEnd.ms,
          clockSource: monoStart.clockSource,
          dbExecMs: roundDurationMs(dbMonoEnd.ms - dbMonoStart.ms),
          durationMs: roundDurationMs(monoEnd.ms - monoStart.ms),
          isolateInstanceId: ISOLATE_INSTANCE_ID,
        };
      };

      if (!Array.isArray(updated)) {
        return {
          probe: 'P2',
          suiteVersion: PROBE_SUITE_VERSION,
          action,
          runId,
          workerId,
          workerSlot,
          won: false,
          outcome: 'CAS_CORRUPT_RETURN',
          ...buildTiming(),
          returningCount: -1,
        };
      }

      if (updated.length === 1) {
        const row = updated[0];
        const validRow =
          row &&
          row.id === targetId &&
          row.status === 'applied' &&
          row.version === 2 &&
          row.appliedBy === workerId;
        return {
          probe: 'P2',
          suiteVersion: PROBE_SUITE_VERSION,
          action,
          runId,
          workerId,
          workerSlot,
          won: validRow,
          outcome: validRow ? 'CAS_WON' : 'CAS_CORRUPT_RETURN',
          ...buildTiming(),
          returningCount: 1,
          returnedRow: {
            id: row.id,
            status: row.status,
            version: row.version,
            appliedBy: row.appliedBy,
          },
        };
      }

      if (updated.length > 1) {
        return {
          probe: 'P2',
          suiteVersion: PROBE_SUITE_VERSION,
          action,
          runId,
          workerId,
          workerSlot,
          won: false,
          outcome: 'CAS_CORRUPT_RETURN',
          ...buildTiming(),
          returningCount: updated.length,
        };
      }

      // updated.length === 0 -> distinguish CAS_LOST from MISSING_SEED_ROW
      const checkRows = await db
        .select()
        .from(stgProbeCas)
        .where(and(eq(stgProbeCas.id, targetId), eq(stgProbeCas.runId, runId)));
      return {
        probe: 'P2',
        suiteVersion: PROBE_SUITE_VERSION,
        action,
        runId,
        workerId,
        workerSlot,
        won: false,
        outcome: checkRows.length === 0 ? 'MISSING_SEED_ROW' : 'CAS_LOST',
        ...buildTiming(),
        returningCount: 0,
      };
    } catch (err) {
      dbMonoEnd = nowMonotonicSample();
      const monoEnd = nowMonotonicSample();
      const finishedAtMs = Date.now();
      const sqliteBusy = isSqliteBusyError(err);
      return {
        probe: 'P2',
        suiteVersion: PROBE_SUITE_VERSION,
        action,
        runId,
        workerId,
        workerSlot,
        won: false,
        outcome: sqliteBusy ? 'SQLITE_BUSY' : 'CAS_ERROR',
        sqliteBusy,
        startedAtMs,
        finishedAtMs,
        monotonicStartMs: monoStart.ms,
        monotonicEndMs: monoEnd.ms,
        clockSource: monoStart.clockSource,
        dbExecMs: roundDurationMs(dbMonoEnd.ms - dbMonoStart.ms),
        durationMs: roundDurationMs(monoEnd.ms - monoStart.ms),
        isolateInstanceId: ISOLATE_INSTANCE_ID,
        error: serializeSafeError(err),
      };
    }
  }

  // verify
  const rows = await db
    .select()
    .from(stgProbeCas)
    .where(and(eq(stgProbeCas.id, targetId), eq(stgProbeCas.runId, runId)));
  const row = rows[0] || null;
  const passed =
    rows.length === 1 &&
    row.status === 'applied' &&
    row.version === 2 &&
    typeof row.appliedBy === 'string' &&
    row.appliedBy.length > 0;
  return {
    probe: 'P2',
    suiteVersion: PROBE_SUITE_VERSION,
    action,
    runId,
    rowCount: rows.length,
    row: row
      ? {
          id: row.id,
          status: row.status,
          version: row.version,
          counter: row.counter,
          appliedBy: row.appliedBy,
          lastWorkerSlot: row.lastWorkerSlot,
        }
      : null,
    passed,
  };
}
