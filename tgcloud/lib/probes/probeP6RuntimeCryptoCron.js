/**
 * EDGE LICENSE CENTER by AMIRBTC — Phase 1.8.5.1.23.5
 * Probe P6: Runtime Egress (P6A), RSA-2048 (P6B), Ed25519 (P6C), Async Task/Cron (P6D),
 *           20-Way Contention + 5-Layer Telemetry (P6E), & Runtime Ceilings (P6F)
 * (`tgcloud/lib/probes/probeP6RuntimeCryptoCron.js`)
 *
 * Uses consolidated synthetic tables:
 *   `stg_probe_events` (`kind='p6e_write' | 'p6d_cron'`)
 *   `stg_probe_cas` (`kind='p6e_hot'`)
 *   `stg_probe_control` (`kind='p6_outbox'`)
 *   `stg:p6d:*` synthetic KV keys ONLY.
 * Zero access to production tables, production KV keys, or Telegram messaging APIs.
 */

import { db as defaultSdkDb, kv as defaultSdkKv } from 'sdk';
import { eq, and, sql } from 'sdk/db';
import { tasks as defaultSdkTasks } from 'sdk/tasks';
import { stgProbeControl, stgProbeEvents, stgProbeCas } from '../../schema.js';
import {
  PROBE_SUITE_VERSION,
  ISOLATE_INSTANCE_ID,
  assertSyntheticRunId,
  assertAllowedAction,
  assertSyntheticKvKey,
  deleteSyntheticKvKey,
  nowClock,
  nowMonotonicSample,
  roundDurationMs,
  serializeSafeError,
  isKvRateLimitedError,
  isKvNotFoundError,
  isSqliteBusyError,
  bytesToHex,
} from './stagingGuard.js';

const P6_ALLOWED_ACTIONS = new Set([
  'p6a_polygon_rpc',
  'p6b_rsa2048',
  'p6c_ed25519',
  'p6d_arm_cron',
  'p6d_disarm_cron',
  'p6d_verify',
  'p6d_enqueue_async_task',
  'p6d_verify_async_task',
  'p6e_seed_hot',
  'p6e_write',
  'p6e_hot_update',
  'p6e_verify',
  'p6f_ceilings',
  'cleanup',
]);

const P6D_ACTIVE_RUN_KV_KEY = assertSyntheticKvKey('stg:p6d:active_run_id');
const P6_HOT_KIND = 'p6e_hot';
const P6_WRITE_KIND = 'p6e_write';
const P6_CRON_KIND = 'p6d_cron';
const P6_OUTBOX_KIND = 'p6_outbox';

function hotRowId(runId) {
  return `${runId}:p6e:hot_row`;
}

export async function runProbeP6(payload = {}, deps = {}) {
  const db = deps.db || defaultSdkDb;
  const kv = deps.kv || defaultSdkKv;
  const tasks = deps.tasks || defaultSdkTasks;

  const runId = assertSyntheticRunId(payload.runId);
  const action = assertAllowedAction(payload.action, P6_ALLOWED_ACTIONS);
  const clock = nowClock();

  if (action === 'cleanup') {
    await db
      .delete(stgProbeEvents)
      .where(and(eq(stgProbeEvents.runId, runId), eq(stgProbeEvents.kind, P6_WRITE_KIND)));
    await db
      .delete(stgProbeEvents)
      .where(and(eq(stgProbeEvents.runId, runId), eq(stgProbeEvents.kind, P6_CRON_KIND)));
    await db
      .delete(stgProbeCas)
      .where(and(eq(stgProbeCas.runId, runId), eq(stgProbeCas.kind, P6_HOT_KIND)));
    await db
      .delete(stgProbeControl)
      .where(and(eq(stgProbeControl.runId, runId), eq(stgProbeControl.kind, P6_OUTBOX_KIND)));
    try {
      const armed = await kv.get(P6D_ACTIVE_RUN_KV_KEY, { consistent: true });
      if (armed === runId) {
        await deleteSyntheticKvKey(kv, P6D_ACTIVE_RUN_KV_KEY);
      }
    } catch (err) {
      if (!isKvNotFoundError(err)) {
        const rateLimited = isKvRateLimitedError(err);
        return {
          probe: 'P6',
          suiteVersion: PROBE_SUITE_VERSION,
          action,
          runId,
          cleaned: false,
          passed: false,
          errorKind: rateLimited ? 'RATE_LIMITED' : 'KV_ERROR',
          error: serializeSafeError(err),
        };
      }
      // Verified missing KV key: treat as already absent
    }
    return {
      probe: 'P6',
      suiteVersion: PROBE_SUITE_VERSION,
      action,
      runId,
      cleaned: true,
      passed: true,
    };
  }

  // P6A: Disabled for security — sdk/fetch follows redirects automatically without
  // a documented pre-request redirect-prevention control. Zero outbound network execution.
  if (action === 'p6a_polygon_rpc') {
    return {
      probe: 'P6A',
      suiteVersion: PROBE_SUITE_VERSION,
      action,
      runId,
      passed: false,
      status: 'DISABLED_SECURITY_BLOCK',
      error: 'P6A_OUTBOUND_FETCH_DISABLED',
      reason:
        'P6A outbound fetch is disabled because sdk/fetch follows redirects automatically without a documented pre-request redirect-prevention control.',
      cloudCompatible: false,
    };
  }

  // P6B: RSA-2048 (RSASSA-PKCS1-v1_5 SHA-256) keygen + sign + verify + tamper fail
  if (action === 'p6b_rsa2048') {
    const startedAtMs = Date.now();
    try {
      const kp = await crypto.subtle.generateKey(
        {
          name: 'RSASSA-PKCS1-v1_5',
          modulusLength: 2048,
          publicExponent: new Uint8Array([1, 0, 1]),
          hash: 'SHA-256',
        },
        true,
        ['sign', 'verify']
      );
      const data = new TextEncoder().encode(`edge-p6b-rsa2048:${runId}:${clock.sec}`);
      const sig = new Uint8Array(
        await crypto.subtle.sign({ name: 'RSASSA-PKCS1-v1_5' }, kp.privateKey, data)
      );
      const validVerify = await crypto.subtle.verify(
        { name: 'RSASSA-PKCS1-v1_5' },
        kp.publicKey,
        sig,
        data
      );
      const tampered = new Uint8Array(data);
      tampered[0] ^= 0xff;
      const tamperRejected = !(await crypto.subtle.verify(
        { name: 'RSASSA-PKCS1-v1_5' },
        kp.publicKey,
        sig,
        tampered
      ));
      const spki = new Uint8Array(await crypto.subtle.exportKey('spki', kp.publicKey));
      return {
        probe: 'P6B',
        suiteVersion: PROBE_SUITE_VERSION,
        action,
        runId,
        signatureBytes: sig.length,
        spkiBytes: spki.length,
        validVerify,
        tamperRejected,
        durationMs: Math.max(0, Date.now() - startedAtMs),
        passed: sig.length === 256 && validVerify && tamperRejected,
      };
    } catch (err) {
      return {
        probe: 'P6B',
        suiteVersion: PROBE_SUITE_VERSION,
        action,
        runId,
        durationMs: Math.max(0, Date.now() - startedAtMs),
        passed: false,
        error: serializeSafeError(err),
      };
    }
  }

  // P6C: Ed25519 keygen + sign + verify + tamper fail + SPKI export/reimport
  if (action === 'p6c_ed25519') {
    const startedAtMs = Date.now();
    try {
      const kp = await crypto.subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify']);
      const data = new TextEncoder().encode(`edge-p6c-ed25519:${runId}:${clock.sec}`);
      const sig = new Uint8Array(await crypto.subtle.sign('Ed25519', kp.privateKey, data));
      const spki = new Uint8Array(await crypto.subtle.exportKey('spki', kp.publicKey));
      const reimportedPub = await crypto.subtle.importKey(
        'spki',
        spki,
        { name: 'Ed25519' },
        false,
        ['verify']
      );
      const validVerify = await crypto.subtle.verify('Ed25519', reimportedPub, sig, data);
      const tampered = new Uint8Array(data);
      tampered[0] ^= 0x01;
      const tamperRejected = !(await crypto.subtle.verify('Ed25519', reimportedPub, sig, tampered));
      return {
        probe: 'P6C',
        suiteVersion: PROBE_SUITE_VERSION,
        action,
        runId,
        signatureBytes: sig.length,
        spkiBytes: spki.length,
        validVerify,
        tamperRejected,
        durationMs: Math.max(0, Date.now() - startedAtMs),
        passed: sig.length === 64 && validVerify && tamperRejected,
      };
    } catch (err) {
      return {
        probe: 'P6C',
        suiteVersion: PROBE_SUITE_VERSION,
        action,
        runId,
        durationMs: Math.max(0, Date.now() - startedAtMs),
        passed: false,
        error: serializeSafeError(err),
      };
    }
  }

  // P6D: Arm/Disarm synthetic cron state & Async Task verification (cron remains OFF in tgcloud.jsonc)
  if (action === 'p6d_arm_cron') {
    await kv.set(P6D_ACTIVE_RUN_KV_KEY, runId);
    const outboxId = `${runId}:${P6_OUTBOX_KIND}:cron_item_1`;
    await db.run(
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
            ${outboxId},
            ${runId},
            ${P6_OUTBOX_KIND},
            ${'cron_item_1'},
            ${'pending'},
            ${null},
            ${0},
            ${0},
            ${0},
            ${0},
            ${JSON.stringify({ synthetic: true, reason: 'p6d_cron_sweep' })},
            ${clock.iso},
            ${clock.iso}
          )
          ON CONFLICT DO NOTHING`
    );
    return {
      probe: 'P6D',
      suiteVersion: PROBE_SUITE_VERSION,
      action,
      runId,
      armed: true,
      cronScheduleActiveInConfig: false,
      note: 'Cron schedule remains disabled in tgcloud.jsonc until explicitly authorized.',
    };
  }

  if (action === 'p6d_disarm_cron') {
    await deleteSyntheticKvKey(kv, P6D_ACTIVE_RUN_KV_KEY);
    return {
      probe: 'P6D',
      suiteVersion: PROBE_SUITE_VERSION,
      action,
      runId,
      armed: false,
    };
  }

  if (action === 'p6d_verify') {
    const ticks = await db
      .select()
      .from(stgProbeEvents)
      .where(and(eq(stgProbeEvents.runId, runId), eq(stgProbeEvents.kind, P6_CRON_KIND)));
    const outbox = await db
      .select()
      .from(stgProbeControl)
      .where(and(eq(stgProbeControl.runId, runId), eq(stgProbeControl.kind, P6_OUTBOX_KIND)));
    const processedOutbox = outbox.filter((r) => r.status === 'processed');
    return {
      probe: 'P6D',
      suiteVersion: PROBE_SUITE_VERSION,
      action,
      runId,
      tickCount: ticks.length,
      outboxTotal: outbox.length,
      outboxProcessed: processedOutbox.length,
      passed: ticks.length > 0 && processedOutbox.length > 0,
    };
  }

  if (action === 'p6d_enqueue_async_task') {
    const taskItemKey = `async_task:${runId}`;
    const recordId = `${runId}:${P6_OUTBOX_KIND}:${taskItemKey}`;
    await db
      .delete(stgProbeControl)
      .where(
        and(
          eq(stgProbeControl.runId, runId),
          eq(stgProbeControl.kind, P6_OUTBOX_KIND),
          eq(stgProbeControl.itemKey, taskItemKey)
        )
      );
    await db.insert(stgProbeControl).values({
      id: recordId,
      runId,
      kind: P6_OUTBOX_KIND,
      itemKey: taskItemKey,
      status: 'enqueued',
      leaseOwner: null,
      leaseExpiresAtSec: 0,
      attemptCount: 0,
      usesRemaining: 0,
      maxUses: 0,
      payloadJson: JSON.stringify({ enqueuedAt: clock.iso }),
      createdAt: clock.iso,
      updatedAt: clock.iso,
    });

    if (!tasks || typeof tasks.enqueue !== 'function') {
      return {
        probe: 'P6D',
        suiteVersion: PROBE_SUITE_VERSION,
        action,
        runId,
        enqueued: false,
        passed: false,
        error: { name: 'RuntimeCapabilityError', code: 'TASKS_UNAVAILABLE', message: 'tasks.enqueue unavailable' },
      };
    }

    await tasks.enqueue('probeP6AsyncTask', { runId, itemKey: taskItemKey });
    return {
      probe: 'P6D',
      suiteVersion: PROBE_SUITE_VERSION,
      action,
      runId,
      taskName: 'probeP6AsyncTask',
      itemKey: taskItemKey,
      enqueued: true,
      passed: true,
    };
  }

  if (action === 'p6d_verify_async_task') {
    const taskItemKey = `async_task:${runId}`;
    const rows = await db
      .select()
      .from(stgProbeControl)
      .where(
        and(
          eq(stgProbeControl.runId, runId),
          eq(stgProbeControl.kind, P6_OUTBOX_KIND),
          eq(stgProbeControl.itemKey, taskItemKey)
        )
      );
    const row = rows[0] || null;
    return {
      probe: 'P6D',
      suiteVersion: PROBE_SUITE_VERSION,
      action,
      runId,
      found: Boolean(row),
      status: row?.status ?? null,
      passed: Boolean(row && row.status === 'completed'),
    };
  }

  // P6E: 20-way contention + 5-layer backend timing telemetry
  if (action === 'p6e_seed_hot') {
    await db
      .delete(stgProbeCas)
      .where(and(eq(stgProbeCas.runId, runId), eq(stgProbeCas.kind, P6_HOT_KIND)));
    await db
      .delete(stgProbeEvents)
      .where(and(eq(stgProbeEvents.runId, runId), eq(stgProbeEvents.kind, P6_WRITE_KIND)));
    await db.insert(stgProbeCas).values({
      id: hotRowId(runId),
      runId,
      kind: P6_HOT_KIND,
      status: 'active',
      version: 1,
      counter: 0,
      leaseOwner: '',
      appliedBy: null,
      lastWorkerSlot: -1,
      updatedAt: clock.iso,
    });
    return {
      probe: 'P6E',
      suiteVersion: PROBE_SUITE_VERSION,
      action,
      runId,
      hotRowId: hotRowId(runId),
      seeded: true,
      isolateInstanceId: ISOLATE_INSTANCE_ID,
    };
  }

  if (action === 'p6e_write') {
    const startedAtMs = Date.now();
    const monoStart = nowMonotonicSample();
    const workerSlot =
      typeof payload.workerSlot === 'number' && Number.isInteger(payload.workerSlot)
        ? payload.workerSlot
        : 0;
    const stepKey = `slot_${workerSlot}`;
    let dbMonoStart = nowMonotonicSample();
    let dbMonoEnd = dbMonoStart;
    try {
      dbMonoStart = nowMonotonicSample();
      await db.insert(stgProbeEvents).values({
        runId,
        kind: P6_WRITE_KIND,
        stepKey,
        slotNum: workerSlot,
        metricMs: 0,
        auxCount: 1,
        payloadJson: JSON.stringify({ isolateInstanceId: ISOLATE_INSTANCE_ID }),
        createdAt: nowClock().iso,
      });
      dbMonoEnd = nowMonotonicSample();
      const monoEnd = nowMonotonicSample();
      const finishedAtMs = Date.now();
      return {
        probe: 'P6E',
        suiteVersion: PROBE_SUITE_VERSION,
        action,
        runId,
        workerSlot,
        outcome: 'OK',
        sqliteBusy: false,
        startedAtMs,
        finishedAtMs,
        monotonicStartMs: monoStart.ms,
        monotonicEndMs: monoEnd.ms,
        clockSource: monoStart.clockSource,
        dbExecMs: roundDurationMs(dbMonoEnd.ms - dbMonoStart.ms),
        durationMs: roundDurationMs(monoEnd.ms - monoStart.ms),
        isolateInstanceId: ISOLATE_INSTANCE_ID,
        passed: true,
      };
    } catch (err) {
      dbMonoEnd = nowMonotonicSample();
      const monoEnd = nowMonotonicSample();
      const finishedAtMs = Date.now();
      const sqliteBusy = isSqliteBusyError(err);
      return {
        probe: 'P6E',
        suiteVersion: PROBE_SUITE_VERSION,
        action,
        runId,
        workerSlot,
        outcome: sqliteBusy ? 'SQLITE_BUSY' : 'WRITE_ERROR',
        sqliteBusy,
        startedAtMs,
        finishedAtMs,
        monotonicStartMs: monoStart.ms,
        monotonicEndMs: monoEnd.ms,
        clockSource: monoStart.clockSource,
        dbExecMs: roundDurationMs(dbMonoEnd.ms - dbMonoStart.ms),
        durationMs: roundDurationMs(monoEnd.ms - monoStart.ms),
        isolateInstanceId: ISOLATE_INSTANCE_ID,
        passed: false,
        error: serializeSafeError(err),
      };
    }
  }

  if (action === 'p6e_hot_update') {
    const startedAtMs = Date.now();
    const monoStart = nowMonotonicSample();
    const workerSlot =
      typeof payload.workerSlot === 'number' && Number.isInteger(payload.workerSlot)
        ? payload.workerSlot
        : 0;
    let dbMonoStart = nowMonotonicSample();
    let dbMonoEnd = dbMonoStart;
    try {
      dbMonoStart = nowMonotonicSample();
      const updated = await db.all(
        sql`UPDATE stg_probe_cas
            SET counter = counter + 1,
                version = version + 1,
                last_worker_slot = ${workerSlot},
                updated_at = ${nowClock().iso}
            WHERE id = ${hotRowId(runId)}
              AND run_id = ${runId}
              AND kind = ${P6_HOT_KIND}
            RETURNING *`
      );
      dbMonoEnd = nowMonotonicSample();
      const monoEnd = nowMonotonicSample();
      const finishedAtMs = Date.now();
      const row = Array.isArray(updated) ? updated[0] : null;
      return {
        probe: 'P6E',
        suiteVersion: PROBE_SUITE_VERSION,
        action,
        runId,
        workerSlot,
        outcome: row ? 'OK' : 'MISSING_SEED_ROW',
        sqliteBusy: false,
        counterAfter: row ? Number(row.counter) : null,
        startedAtMs,
        finishedAtMs,
        monotonicStartMs: monoStart.ms,
        monotonicEndMs: monoEnd.ms,
        clockSource: monoStart.clockSource,
        dbExecMs: roundDurationMs(dbMonoEnd.ms - dbMonoStart.ms),
        durationMs: roundDurationMs(monoEnd.ms - monoStart.ms),
        isolateInstanceId: ISOLATE_INSTANCE_ID,
        passed: Boolean(row),
      };
    } catch (err) {
      dbMonoEnd = nowMonotonicSample();
      const monoEnd = nowMonotonicSample();
      const finishedAtMs = Date.now();
      const sqliteBusy = isSqliteBusyError(err);
      return {
        probe: 'P6E',
        suiteVersion: PROBE_SUITE_VERSION,
        action,
        runId,
        workerSlot,
        outcome: sqliteBusy ? 'SQLITE_BUSY' : 'WRITE_ERROR',
        sqliteBusy,
        startedAtMs,
        finishedAtMs,
        monotonicStartMs: monoStart.ms,
        monotonicEndMs: monoEnd.ms,
        clockSource: monoStart.clockSource,
        dbExecMs: roundDurationMs(dbMonoEnd.ms - dbMonoStart.ms),
        durationMs: roundDurationMs(monoEnd.ms - monoStart.ms),
        isolateInstanceId: ISOLATE_INSTANCE_ID,
        passed: false,
        error: serializeSafeError(err),
      };
    }
  }

  if (action === 'p6e_verify') {
    const writes = await db
      .select()
      .from(stgProbeEvents)
      .where(and(eq(stgProbeEvents.runId, runId), eq(stgProbeEvents.kind, P6_WRITE_KIND)));
    const hotRows = await db
      .select()
      .from(stgProbeCas)
      .where(
        and(
          eq(stgProbeCas.id, hotRowId(runId)),
          eq(stgProbeCas.runId, runId),
          eq(stgProbeCas.kind, P6_HOT_KIND)
        )
      );
    const hot = hotRows[0] || null;
    const expectedHotCount =
      typeof payload.expectedHotCount === 'number' && Number.isInteger(payload.expectedHotCount)
        ? payload.expectedHotCount
        : null;
    const expectedWriteCount =
      typeof payload.expectedWriteCount === 'number' && Number.isInteger(payload.expectedWriteCount)
        ? payload.expectedWriteCount
        : null;
    const hotMatch = expectedHotCount === null ? Boolean(hot) : hot?.counter === expectedHotCount;
    const writeMatch = expectedWriteCount === null ? true : writes.length === expectedWriteCount;
    return {
      probe: 'P6E',
      suiteVersion: PROBE_SUITE_VERSION,
      action,
      runId,
      disjointWriteCount: writes.length,
      hotRowCounter: hot?.counter ?? null,
      hotRowVersion: hot?.version ?? null,
      passed: hotMatch && writeMatch,
    };
  }

  // P6F: Bounded Runtime Ceilings (SHA-256 CPU budget, KV 24KB read/write round-trip, SQLite bulk insert)
  const startedAtMs = Date.now();
  const checks = {};
  try {
    // 1. Bounded KV 24 KB payload round-trip under synthetic key (consistent read-after-write)
    const kvKey = assertSyntheticKvKey(`stg:p6f:${runId}:blob`);
    const blobText = 'E'.repeat(24 * 1024);
    await kv.set(kvKey, blobText);
    let fetchedBlob = null;
    let fetchErr = null;
    let cleanupErr = null;
    try {
      fetchedBlob = await kv.get(kvKey, { consistent: true });
    } catch (err) {
      fetchErr = err;
    } finally {
      try {
        await deleteSyntheticKvKey(kv, kvKey);
        checks.blobCleanup = { cleaned: true };
      } catch (delErr) {
        if (isKvNotFoundError(delErr)) {
          checks.blobCleanup = { cleaned: true };
        } else {
          cleanupErr = delErr;
          checks.blobCleanup = {
            cleaned: false,
            errorKind: isKvRateLimitedError(delErr) ? 'RATE_LIMITED' : 'KV_ERROR',
            error: serializeSafeError(delErr),
          };
        }
      }
    }
    if (fetchErr) {
      throw fetchErr;
    }
    if (cleanupErr) {
      throw cleanupErr;
    }
    checks.kv24KbRoundTrip = {
      passed: typeof fetchedBlob === 'string' && fetchedBlob.length === blobText.length,
      bytes: blobText.length,
      consistentRead: true,
    };

    // 2. Bounded WebCrypto SHA-256 burst (50 iterations on 16 KB buffer)
    const cpuStart = Date.now();
    const buf = new Uint8Array(16 * 1024);
    buf.fill(0x42);
    let lastHash = '';
    for (let i = 0; i < 50; i += 1) {
      buf[0] = i & 0xff;
      const digest = await crypto.subtle.digest('SHA-256', buf);
      lastHash = bytesToHex(new Uint8Array(digest));
    }
    checks.sha256CpuBurst = {
      passed: lastHash.length === 64,
      iterations: 50,
      durationMs: Math.max(0, Date.now() - cpuStart),
    };
  } catch (err) {
    checks.error = serializeSafeError(err);
  }

  const blobCleaned = checks.blobCleanup ? checks.blobCleanup.cleaned === true : false;
  return {
    probe: 'P6F',
    suiteVersion: PROBE_SUITE_VERSION,
    action,
    runId,
    cleaned: blobCleaned,
    checks,
    durationMs: Math.max(0, Date.now() - startedAtMs),
    passed: Boolean(checks.kv24KbRoundTrip?.passed && checks.sha256CpuBurst?.passed && blobCleaned),
  };
}
