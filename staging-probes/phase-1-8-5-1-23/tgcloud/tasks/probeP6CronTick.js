/**
 * EDGE LICENSE CENTER by AMIRBTC — Phase 1.8.5.1.23.2
 * Probe P6D Scheduled Cron Handler (DISABLED BY DEFAULT)
 *
 * Safety:
 * - Strictly scoped to an explicitly authorized synthetic `runId` (provided via
 *   `input.runId` OR active KV marker `stg:p6d:active_run_id`).
 * - If no valid synthetic `runId` is active, exits immediately with ZERO DB writes.
 * - Sweeps ONLY `stg_p6_outbox` rows belonging to that synthetic `runId` and logs
 *   run-scoped jitter rows to `stg_p6_cron_runs`.
 */

import { db, kv } from 'sdk';
import { sql } from 'sdk/db';
import { stgP6CronRuns } from '../schema.js';
import {
  assertSyntheticRunId,
  nowClock,
  serializeSafeError,
} from '../lib/stagingGuard.js';

const P6D_ACTIVE_RUN_KV_KEY = 'stg:p6d:active_run_id';

export default async function probeP6CronTick(input = {}) {
  const clock = nowClock();
  const nowMs = Number.isFinite(input.overrideNowMs) ? input.overrideNowMs : clock.ms;
  const nowSec = Math.floor(nowMs / 1000);
  const nowIso = new Date(nowMs).toISOString();

  // Resolve explicitly authorized synthetic runId — fail closed (no-op) if none active
  let rawRunId = typeof input?.runId === 'string' ? input.runId : null;
  if (!rawRunId && kv && typeof kv.get === 'function') {
    try {
      const activeFromKv = await kv.get(P6D_ACTIVE_RUN_KV_KEY);
      if (typeof activeFromKv === 'string') {
        rawRunId = activeFromKv;
      }
    } catch {
      rawRunId = null;
    }
  }

  if (!rawRunId) {
    return {
      ok: true,
      skipped: true,
      reason: 'NO_ACTIVE_SYNTHETIC_P6D_RUN_ID',
      probe: 'P6D_CRON',
      sweptCount: 0,
    };
  }

  const runId = assertSyntheticRunId(rawRunId);
  const minuteFloorMs = Math.floor(nowMs / 60_000) * 60_000;
  const jitterMs = nowMs - minuteFloorMs;
  const scheduledMinuteUtc = new Date(minuteFloorMs).toISOString().slice(0, 16) + 'Z';

  let sweptCount = 0;
  let sweepError = null;

  try {
    const swept = await db.all(
      sql`UPDATE stg_p6_outbox
          SET status = 'completed',
              lease_owner = 'cron_sweeper',
              attempts = attempts + 1,
              updated_at = ${nowIso}
          WHERE run_id = ${runId}
            AND ((status = 'pending')
              OR (status = 'leased' AND lease_expires_at_sec <= ${nowSec}))
          RETURNING id`
    );
    sweptCount = Array.isArray(swept) ? swept.length : 0;
  } catch (err) {
    sweepError = serializeSafeError(err);
  }

  await db
    .insert(stgP6CronRuns)
    .values({
      runId,
      scheduledMinuteUtc,
      firedAtMs: nowMs,
      jitterMs,
      sweptOutboxCount: sweptCount,
      createdAt: nowIso,
    })
    .run();

  return {
    ok: sweepError === null,
    skipped: false,
    probe: 'P6D_CRON',
    runId,
    scheduledMinuteUtc,
    jitterMs,
    sweptCount,
    sweepError,
  };
}
