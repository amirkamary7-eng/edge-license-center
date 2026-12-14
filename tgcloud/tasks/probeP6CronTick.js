/**
 * EDGE LICENSE CENTER by AMIRBTC — Phase 1.8.5.1.23.5
 * Synthetic Fail-Closed Cron Tick Task (`tgcloud/tasks/probeP6CronTick.js`)
 *
 * SAFETY POLICY:
 * - Cron schedules remain DISABLED in `tgcloud.jsonc` (`"schedules": {}`).
 * - Even if invoked manually in tests or future authorized staging windows, this task
 *   fails closed (no-op) unless synthetic KV key `stg:p6d:active_run_id` holds a valid
 *   synthetic `stg_*` runId. Supplying `payload.runId` never bypasses KV arming and,
 *   when present, must match the armed KV runId.
 * - Touches ONLY synthetic tables `stg_probe_control` (`kind='p6_outbox'`) and
 *   `stg_probe_events` (`kind='p6d_cron'`). Zero access to production tables/KV.
 */

import { db as defaultSdkDb, kv as defaultSdkKv } from 'sdk';
import { eq, and } from 'sdk/db';
import { stgProbeControl, stgProbeEvents } from '../schema.js';
import {
  PROBE_SUITE_VERSION,
  ISOLATE_INSTANCE_ID,
  assertSyntheticRunId,
  assertSyntheticKvKey,
  isKvRateLimitedError,
  nowClock,
  serializeSafeError,
} from '../lib/probes/stagingGuard.js';

const P6D_ACTIVE_RUN_KV_KEY = assertSyntheticKvKey('stg:p6d:active_run_id');

export function createProbeP6CronTickHandler(deps = {}) {
  const db = deps.db || defaultSdkDb;
  const kv = deps.kv || defaultSdkKv;
  const clockFn = deps.nowClock || nowClock;

  return async function handleProbeP6CronTick(input = {}, _ctx) {
    const payload = input && typeof input === 'object' ? input : {};
    const clock = clockFn();

    // Fail closed unless the explicit synthetic armed KV flag is present.
    // Uses `{ consistent: true }` so recent arm/disarm mutations are observed immediately.
    // Supplying payload.runId alone NEVER bypasses the armed-state check.
    let kvRunId;
    try {
      kvRunId = await kv.get(P6D_ACTIVE_RUN_KV_KEY, { consistent: true });
    } catch (err) {
      if (isKvRateLimitedError(err)) {
        return {
          ok: false,
          skipped: true,
          reason: 'KV_RATE_LIMITED',
          suiteVersion: PROBE_SUITE_VERSION,
          checkedAt: clock.iso,
          error: serializeSafeError(err),
        };
      }
      throw err;
    }

    const armedRaw = typeof kvRunId === 'string' && kvRunId.trim().length > 0 ? kvRunId.trim() : null;
    if (!armedRaw) {
      return {
        ok: true,
        skipped: true,
        reason: 'CRON_DISARMED_NO_ACTIVE_SYNTHETIC_RUN',
        suiteVersion: PROBE_SUITE_VERSION,
        checkedAt: clock.iso,
      };
    }

    const armedRunId = assertSyntheticRunId(armedRaw);
    if (payload && payload.runId !== undefined && payload.runId !== null) {
      const requestedRunId = assertSyntheticRunId(payload.runId);
      if (requestedRunId !== armedRunId) {
        return {
          ok: true,
          skipped: true,
          reason: 'CRON_RUN_ID_MISMATCH',
          suiteVersion: PROBE_SUITE_VERSION,
          checkedAt: clock.iso,
        };
      }
    }

    const runId = armedRunId;

    const pendingOutbox = await db
      .select()
      .from(stgProbeControl)
      .where(
        and(
          eq(stgProbeControl.runId, runId),
          eq(stgProbeControl.kind, 'p6_outbox'),
          eq(stgProbeControl.status, 'pending')
        )
      );

    let sweptCount = 0;
    for (const row of pendingOutbox) {
      const updated = await db
        .update(stgProbeControl)
        .set({
          status: 'processed',
          leaseOwner: 'probeP6CronTick',
          attemptCount: (row.attemptCount || 0) + 1,
          updatedAt: clock.iso,
        })
        .where(
          and(
            eq(stgProbeControl.id, row.id),
            eq(stgProbeControl.runId, runId),
            eq(stgProbeControl.kind, 'p6_outbox'),
            eq(stgProbeControl.status, 'pending')
          )
        )
        .returning();
      if (Array.isArray(updated) && updated.length === 1) {
        sweptCount += 1;
      }
    }

    const stepKey = `tick_${clock.ms}_${Math.floor(Math.random() * 10000)}`;
    await db.insert(stgProbeEvents).values({
      runId,
      kind: 'p6d_cron',
      stepKey,
      slotNum: 0,
      metricMs: 0,
      auxCount: sweptCount,
      payloadJson: JSON.stringify({
        sweptCount,
        isolateInstanceId: ISOLATE_INSTANCE_ID,
      }),
      createdAt: clock.iso,
    });

    return {
      ok: true,
      skipped: false,
      task: 'probeP6CronTick',
      suiteVersion: PROBE_SUITE_VERSION,
      runId,
      sweptCount,
      tickStepKey: stepKey,
      executedAt: clock.iso,
    };
  };
}

const defaultHandler = createProbeP6CronTickHandler();

export default async function probeP6CronTick(input = {}, ctx) {
  return defaultHandler(input, ctx);
}
