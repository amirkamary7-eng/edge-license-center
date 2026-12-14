/**
 * EDGE LICENSE CENTER by AMIRBTC — Phase 1.8.5.1.23.5
 * Synthetic Async Task Target (`tgcloud/tasks/probeP6AsyncTask.js`)
 *
 * Triggered exclusively by Probe P6D (`tasks.enqueue('probeP6AsyncTask', { runId, itemKey })`).
 * Writes ONLY to synthetic table `stg_probe_control` (`kind = 'p6_outbox'`).
 * Zero access to production tables or production KV keys.
 */

import { db as defaultSdkDb } from 'sdk';
import { eq, and } from 'sdk/db';
import { stgProbeControl } from '../schema.js';
import {
  PROBE_SUITE_VERSION,
  ISOLATE_INSTANCE_ID,
  assertSyntheticRunId,
  nowClock,
} from '../lib/probes/stagingGuard.js';

export function createProbeP6AsyncTaskHandler(deps = {}) {
  const db = deps.db || defaultSdkDb;
  const clockFn = deps.nowClock || nowClock;

  return async function handleProbeP6AsyncTask(input = {}, _ctx) {
    const payload = input && typeof input === 'object' ? input : {};
    const runId = assertSyntheticRunId(payload.runId);
    const itemKey =
      typeof payload.itemKey === 'string' && /^async_task:stg_[a-z0-9_-]{4,48}$/.test(payload.itemKey)
        ? payload.itemKey
        : `async_task:${runId}`;
    const clock = clockFn();

    const updated = await db
      .update(stgProbeControl)
      .set({
        status: 'completed',
        attemptCount: 1,
        payloadJson: JSON.stringify({
          completedAt: clock.iso,
          isolateInstanceId: ISOLATE_INSTANCE_ID,
        }),
        updatedAt: clock.iso,
      })
      .where(
        and(
          eq(stgProbeControl.runId, runId),
          eq(stgProbeControl.kind, 'p6_outbox'),
          eq(stgProbeControl.itemKey, itemKey)
        )
      )
      .returning();

    if (!Array.isArray(updated) || updated.length === 0) {
      await db
        .insert(stgProbeControl)
        .values({
          id: `${runId}:p6_outbox:${itemKey}`,
          runId,
          kind: 'p6_outbox',
          itemKey,
          status: 'completed',
          leaseOwner: 'probeP6AsyncTask',
          leaseExpiresAtSec: 0,
          attemptCount: 1,
          usesRemaining: 0,
          maxUses: 0,
          payloadJson: JSON.stringify({
            completedAt: clock.iso,
            isolateInstanceId: ISOLATE_INSTANCE_ID,
          }),
          createdAt: clock.iso,
          updatedAt: clock.iso,
        })
        .onConflictDoNothing();
    }

    return {
      ok: true,
      task: 'probeP6AsyncTask',
      suiteVersion: PROBE_SUITE_VERSION,
      runId,
      itemKey,
      completedAt: clock.iso,
    };
  };
}

const defaultHandler = createProbeP6AsyncTaskHandler();

export default async function probeP6AsyncTask(input = {}, ctx) {
  return defaultHandler(input, ctx);
}
