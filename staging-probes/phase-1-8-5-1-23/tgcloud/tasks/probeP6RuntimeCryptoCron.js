/**
 * EDGE LICENSE CENTER by AMIRBTC — Phase 1.8.5.1.23.2
 * Probe P6 — Documented SDK Fetch, Polygon Read-Only RPC, WebCrypto, Cron/Tasks & Contention Probe
 *
 * Uses documented Telegram Serverless SDK modules (`sdk`, `sdk/db`, `sdk/fetch`).
 * Zero uncontrolled third-party defaults (e.g. `httpbin.org` removed).
 *
 * Explicit actions (no silent mutating default):
 *   - `p6a`: Outbound HTTPS via `sdk/fetch`: optional explicit `healthUrl` + Polygon PoS read-only
 *            RPC checks (`eth_chainId === '0x89'`, `eth_blockNumber`, `eth_getTransactionReceipt`).
 *   - `p6b`: Ephemeral RSA-2048 RSASSA-PKCS1-v1_5 SHA-256: `generateKey`, PKCS#8 `importKey`,
 *            5-iteration latency (p50/max), positive verify, and negative tampered-payload verify.
 *   - `p6c`: Ephemeral Ed25519: `generateKey`, canonical envelope, 5-iteration latency (p50/max),
 *            positive verify, and negative tampered-payload verify.
 *   - `p6d_seed` / `p6d_enqueue` / `p6d_inspect`: Run-scoped stale outbox seeding, documented
 *            `tasks.enqueue` feasibility check, ordered cron inspection with missed-minute gap detection.
 *   - `p6e_seed` / `p6e_write` / `p6e_hot_update` / `p6e_inspect`: Real write durations + 20-way
 *            hot-row UPDATE contention on `stg_p6_hot_row`.
 *   - `p6f_ceilings`: Bounded non-abusive runtime ceiling measurements (50 KB KV write/read,
 *            50-row SQLite batch insert/read timing, WebCrypto & SDK surface check).
 *   - `cleanup`: Run-scoped cleanup of `stg_p6_contention`, `stg_p6_hot_row`, `stg_p6_outbox`,
 *            and `stg_p6_cron_runs` for `runId` (plus optional active P6D marker cleanup).
 */

import { db, kv, tasks } from 'sdk';
import { asc, eq, sql } from 'sdk/db';
import { fetch as sdkFetch } from 'sdk/fetch';
import {
  stgP6Contention,
  stgP6CronRuns,
  stgP6HotRow,
  stgP6Outbox,
} from '../schema.js';
import {
  STAGING_SUITE_VERSION,
  assertAllowedAction,
  assertSyntheticRunId,
  bytesToBase64Url,
  canonicalJsonStringify,
  nowClock,
  serializeSafeError,
} from '../lib/stagingGuard.js';

const POLYGON_MAINNET_CHAIN_ID_HEX = '0x89';
const P6D_ACTIVE_RUN_KV_KEY = 'stg:p6d:active_run_id';

const ALLOWED_ACTIONS = new Set([
  'p6a',
  'p6b',
  'p6c',
  'p6d_seed',
  'p6d_enqueue',
  'p6d_inspect',
  'p6e_seed',
  'p6e_write',
  'p6e_hot_update',
  'p6e_inspect',
  'p6f_ceilings',
  'cleanup',
]);

function summarizeLatencies(samples) {
  if (!samples.length) return { count: 0, minMs: null, p50Ms: null, maxMs: null };
  const sorted = [...samples].sort((a, b) => a - b);
  return {
    count: sorted.length,
    minMs: sorted[0],
    p50Ms: sorted[Math.floor(sorted.length / 2)],
    maxMs: sorted[sorted.length - 1],
  };
}

async function timedSdkFetch(url, options) {
  const start = Date.now();
  try {
    const res = await sdkFetch(url, options);
    const bodyText = await res.text();
    return {
      ok: res.ok,
      status: res.status,
      durationMs: Date.now() - start,
      bodyText,
      bodyPreview: bodyText.slice(0, 200),
      error: null,
    };
  } catch (err) {
    return {
      ok: false,
      status: null,
      durationMs: Date.now() - start,
      bodyText: null,
      bodyPreview: null,
      error: serializeSafeError(err),
    };
  }
}

export default async function probeP6RuntimeCryptoCron(input = {}) {
  const startedAtMs = Date.now();
  const runId = assertSyntheticRunId(input.runId);
  const action = assertAllowedAction(input.action, ALLOWED_ACTIONS);
  const clock = nowClock();

  if (action === 'cleanup') {
    await db.delete(stgP6Contention).where(eq(stgP6Contention.runId, runId)).run();
    await db.delete(stgP6HotRow).where(eq(stgP6HotRow.runId, runId)).run();
    await db.delete(stgP6Outbox).where(eq(stgP6Outbox.runId, runId)).run();
    await db.delete(stgP6CronRuns).where(eq(stgP6CronRuns.runId, runId)).run();
    if (kv && typeof kv.get === 'function' && typeof kv.delete === 'function') {
      try {
        const activeRun = await kv.get(P6D_ACTIVE_RUN_KV_KEY);
        if (activeRun === runId) {
          await kv.delete(P6D_ACTIVE_RUN_KV_KEY);
        }
        await kv.delete(`stg:p6f:${runId}`);
      } catch {
        // Ignore if KV unavailable in local subset
      }
    }
    return {
      ok: true,
      passed: true,
      probe: 'P6',
      action: 'cleanup',
      runId,
      durationMs: Date.now() - startedAtMs,
    };
  }

  if (action === 'p6a') {
    const healthUrl =
      typeof input.healthUrl === 'string' && input.healthUrl.startsWith('https://')
        ? input.healthUrl
        : null;
    const polygonRpcUrl =
      typeof input.polygonRpcUrl === 'string' && input.polygonRpcUrl.startsWith('https://')
        ? input.polygonRpcUrl
        : null;
    const sampleTxHash =
      typeof input.sampleTxHash === 'string' && /^0x[0-9a-fA-F]{64}$/.test(input.sampleTxHash)
        ? input.sampleTxHash
        : '0x0000000000000000000000000000000000000000000000000000000000000000';

    if (!polygonRpcUrl) {
      return {
        ok: false,
        passed: false,
        probe: 'P6A',
        runId,
        reason: 'EXPLICIT_HTTPS_POLYGON_RPC_URL_REQUIRED',
        message: 'Provide an explicit https:// polygonRpcUrl (uncontrolled third-party defaults are forbidden).',
        durationMs: Date.now() - startedAtMs,
      };
    }

    const healthResult = healthUrl
      ? await timedSdkFetch(healthUrl, { method: 'GET' })
      : { skipped: true, ok: true, reason: 'No optional healthUrl provided' };

    const chainIdRes = await timedSdkFetch(polygonRpcUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_chainId', params: [] }),
    });
    const blockNumRes = await timedSdkFetch(polygonRpcUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'eth_blockNumber', params: [] }),
    });
    const receiptRes = await timedSdkFetch(polygonRpcUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 3,
        method: 'eth_getTransactionReceipt',
        params: [sampleTxHash],
      }),
    });

    let chainIdMatches = false;
    let blockNumberValid = false;
    let receiptRpcValid = false;

    try {
      if (chainIdRes.ok && chainIdRes.bodyText) {
        const parsed = JSON.parse(chainIdRes.bodyText);
        chainIdMatches = String(parsed.result || '').toLowerCase() === POLYGON_MAINNET_CHAIN_ID_HEX;
      }
      if (blockNumRes.ok && blockNumRes.bodyText) {
        const parsed = JSON.parse(blockNumRes.bodyText);
        blockNumberValid = /^0x[0-9a-f]+$/i.test(String(parsed.result || '')) && parseInt(parsed.result, 16) > 0;
      }
      if (receiptRes.ok && receiptRes.bodyText) {
        const parsed = JSON.parse(receiptRes.bodyText);
        receiptRpcValid = parsed.jsonrpc === '2.0' && !parsed.error && ('result' in parsed);
      }
    } catch {
      // Handled via boolean flags below
    }

    const passed = Boolean(
      healthResult.ok && chainIdMatches && blockNumberValid && receiptRpcValid
    );

    return {
      ok: passed,
      passed,
      probe: 'P6A',
      runId,
      suiteVersion: STAGING_SUITE_VERSION,
      usedSdkFetch: true,
      healthResult: { ok: healthResult.ok, status: healthResult.status ?? null, durationMs: healthResult.durationMs ?? 0, skipped: Boolean(healthResult.skipped) },
      polygon: {
        chainIdMatches,
        chainIdDurationMs: chainIdRes.durationMs,
        blockNumberValid,
        blockNumberDurationMs: blockNumRes.durationMs,
        receiptRpcValid,
        receiptDurationMs: receiptRes.durationMs,
      },
      durationMs: Date.now() - startedAtMs,
    };
  }

  if (action === 'p6b') {
    const encoder = new TextEncoder();
    const payload = encoder.encode(
      canonicalJsonStringify({ v: 1, typ: 'stg_trial', kid: 'stg-rsa-ephemeral', runId, iat: clock.sec })
    );
    const tamperedPayload = encoder.encode(
      canonicalJsonStringify({ v: 1, typ: 'stg_trial', kid: 'stg-rsa-ephemeral', runId, iat: clock.sec + 1 })
    );

    try {
      const genStart = Date.now();
      const ephemeralPair = await crypto.subtle.generateKey(
        {
          name: 'RSASSA-PKCS1-v1_5',
          modulusLength: 2048,
          publicExponent: new Uint8Array([1, 0, 1]),
          hash: 'SHA-256',
        },
        true, // extractable ONLY inside this ephemeral test to benchmark PKCS#8 importKey; never returned/logged
        ['sign', 'verify']
      );
      const keyGenMs = Date.now() - genStart;

      const pkcs8 = await crypto.subtle.exportKey('pkcs8', ephemeralPair.privateKey);
      const importStart = Date.now();
      const importedPriv = await crypto.subtle.importKey(
        'pkcs8',
        pkcs8,
        { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
        false,
        ['sign']
      );
      const importKeyMs = Date.now() - importStart;

      const signSamples = [];
      const verifySamples = [];
      let lastSig = null;
      let allVerified = true;

      for (let i = 0; i < 5; i += 1) {
        const s0 = Date.now();
        lastSig = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', importedPriv, payload);
        signSamples.push(Date.now() - s0);

        const v0 = Date.now();
        const ok = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', ephemeralPair.publicKey, lastSig, payload);
        verifySamples.push(Date.now() - v0);
        if (!ok) allVerified = false;
      }

      const tamperedVerified = await crypto.subtle.verify(
        'RSASSA-PKCS1-v1_5',
        ephemeralPair.publicKey,
        lastSig,
        tamperedPayload
      );

      const passed = allVerified && tamperedVerified === false && lastSig.byteLength === 256;
      return {
        ok: passed,
        passed,
        probe: 'P6B',
        runId,
        algorithm: 'RSASSA-PKCS1-v1_5-2048-SHA256',
        verified: allVerified,
        tamperedRejected: tamperedVerified === false,
        signatureBytes: lastSig.byteLength,
        timingsMs: {
          keyGenMs,
          importKeyMs,
          sign: summarizeLatencies(signSamples),
          verify: summarizeLatencies(verifySamples),
          totalMs: Date.now() - startedAtMs,
        },
      };
    } catch (err) {
      return {
        ok: false,
        passed: false,
        probe: 'P6B',
        runId,
        algorithm: 'RSASSA-PKCS1-v1_5-2048-SHA256',
        error: serializeSafeError(err),
        durationMs: Date.now() - startedAtMs,
      };
    }
  }

  if (action === 'p6c') {
    const encoder = new TextEncoder();
    const payload = encoder.encode(
      canonicalJsonStringify({ kid: 'stg-ed25519-ephemeral-1', runId, seq: 1, ts: clock.sec })
    );
    const tamperedPayload = encoder.encode(
      canonicalJsonStringify({ kid: 'stg-ed25519-ephemeral-1', runId, seq: 2, ts: clock.sec })
    );

    try {
      const genStart = Date.now();
      const keyPair = await crypto.subtle.generateKey({ name: 'Ed25519' }, false, ['sign', 'verify']);
      const keyGenMs = Date.now() - genStart;

      const signSamples = [];
      const verifySamples = [];
      let lastSig = null;
      let allVerified = true;

      for (let i = 0; i < 5; i += 1) {
        const s0 = Date.now();
        lastSig = await crypto.subtle.sign('Ed25519', keyPair.privateKey, payload);
        signSamples.push(Date.now() - s0);

        const v0 = Date.now();
        const ok = await crypto.subtle.verify('Ed25519', keyPair.publicKey, lastSig, payload);
        verifySamples.push(Date.now() - v0);
        if (!ok) allVerified = false;
      }

      const tamperedVerified = await crypto.subtle.verify('Ed25519', keyPair.publicKey, lastSig, tamperedPayload);
      const passed = allVerified && tamperedVerified === false && lastSig.byteLength === 64;

      return {
        ok: passed,
        passed,
        probe: 'P6C',
        runId,
        algorithm: 'Ed25519',
        supported: true,
        verified: allVerified,
        tamperedRejected: tamperedVerified === false,
        signatureBytes: lastSig.byteLength,
        signaturePreview: bytesToBase64Url(new Uint8Array(lastSig)).slice(0, 24),
        timingsMs: {
          keyGenMs,
          sign: summarizeLatencies(signSamples),
          verify: summarizeLatencies(verifySamples),
          totalMs: Date.now() - startedAtMs,
        },
      };
    } catch (err) {
      return {
        ok: false,
        passed: false,
        probe: 'P6C',
        runId,
        algorithm: 'Ed25519',
        supported: false,
        error: serializeSafeError(err),
        durationMs: Date.now() - startedAtMs,
      };
    }
  }

  if (action === 'p6d_seed') {
    const itemId = `${runId}:outbox_stale_1`;
    await db
      .insert(stgP6Outbox)
      .values({
        id: itemId,
        runId,
        status: 'leased',
        leaseOwner: 'crashed_worker_0',
        leaseExpiresAtSec: clock.sec - 60,
        attempts: 1,
        payloadJson: JSON.stringify({ runId, kind: 'synthetic_outbox_recovery' }),
        updatedAt: clock.iso,
      })
      .onConflictDoNothing()
      .run();

    if (kv && typeof kv.set === 'function') {
      await kv.set(P6D_ACTIVE_RUN_KV_KEY, runId, { ttl: 1800 });
    }

    return {
      ok: true,
      passed: true,
      probe: 'P6D',
      action: 'p6d_seed',
      runId,
      itemId,
      durationMs: Date.now() - startedAtMs,
    };
  }

  if (action === 'p6d_enqueue') {
    if (!tasks || typeof tasks.enqueue !== 'function') {
      return {
        ok: false,
        passed: false,
        probe: 'P6D',
        action: 'p6d_enqueue',
        runId,
        supported: false,
        reason: 'TASKS_ENQUEUE_UNAVAILABLE',
        durationMs: Date.now() - startedAtMs,
      };
    }
    try {
      await tasks.enqueue('probeP6CronTick', { runId }, { delay: 1 });
      return {
        ok: true,
        passed: true,
        probe: 'P6D',
        action: 'p6d_enqueue',
        runId,
        supported: true,
        durationMs: Date.now() - startedAtMs,
      };
    } catch (err) {
      return {
        ok: false,
        passed: false,
        probe: 'P6D',
        action: 'p6d_enqueue',
        runId,
        supported: false,
        error: serializeSafeError(err),
        durationMs: Date.now() - startedAtMs,
      };
    }
  }

  if (action === 'p6d_inspect') {
    const cronRows = await db
      .select()
      .from(stgP6CronRuns)
      .where(eq(stgP6CronRuns.runId, runId))
      .orderBy(asc(stgP6CronRuns.firedAtMs))
      .all();
    const outboxRows = await db.select().from(stgP6Outbox).where(eq(stgP6Outbox.runId, runId)).all();

    // Detect actual missed minutes between consecutive scheduledMinuteUtc entries
    let missedMinutesTotal = 0;
    const missedGaps = [];
    for (let i = 1; i < cronRows.length; i += 1) {
      const prevMs = Date.parse(cronRows[i - 1].scheduledMinuteUtc);
      const currMs = Date.parse(cronRows[i].scheduledMinuteUtc);
      if (Number.isFinite(prevMs) && Number.isFinite(currMs)) {
        const diffMin = Math.round((currMs - prevMs) / 60_000);
        if (diffMin > 1) {
          missedMinutesTotal += diffMin - 1;
          missedGaps.push({
            from: cronRows[i - 1].scheduledMinuteUtc,
            to: cronRows[i].scheduledMinuteUtc,
            missedMinutes: diffMin - 1,
          });
        }
      }
    }

    const jitters = cronRows.map((r) => r.jitterMs);
    const outboxAllRecovered =
      outboxRows.length > 0 && outboxRows.every((r) => r.status === 'completed' && r.leaseOwner === 'cron_sweeper');
    const passed = cronRows.length > 0 && outboxAllRecovered;

    return {
      ok: passed,
      passed,
      probe: 'P6D',
      action: 'p6d_inspect',
      runId,
      cronTickCount: cronRows.length,
      missedMinutesTotal,
      missedGaps,
      jitterSummary: summarizeLatencies(jitters),
      outboxAllRecovered,
      outboxRows,
      durationMs: Date.now() - startedAtMs,
    };
  }

  if (action === 'p6e_seed') {
    await db.delete(stgP6Contention).where(eq(stgP6Contention.runId, runId)).run();
    await db.delete(stgP6HotRow).where(eq(stgP6HotRow.runId, runId)).run();
    await db
      .insert(stgP6HotRow)
      .values({ runId, counter: 0, lastWorkerSlot: -1, updatedAt: clock.iso })
      .run();
    return { ok: true, passed: true, probe: 'P6E', action: 'p6e_seed', runId, durationMs: Date.now() - startedAtMs };
  }

  if (action === 'p6e_write') {
    const workerSlot = Number.isInteger(input.workerSlot) ? input.workerSlot : 0;
    const writeStart = Date.now();
    try {
      const preDuration = Math.max(0, Date.now() - writeStart);
      const inserted = await db
        .insert(stgP6Contention)
        .values({
          runId,
          workerSlot,
          attempt: 1,
          durationMs: preDuration,
          createdAt: clock.iso,
        })
        .returning();
      const writeDurationMs = Date.now() - writeStart;
      // Record measured duration
      if (inserted[0]?.id !== undefined) {
        await db
          .update(stgP6Contention)
          .set({ durationMs: writeDurationMs })
          .where(eq(stgP6Contention.id, inserted[0].id))
          .run();
      }
      return {
        ok: true,
        probe: 'P6E',
        action: 'p6e_write',
        runId,
        workerSlot,
        rowId: inserted[0]?.id ?? null,
        writeDurationMs,
      };
    } catch (err) {
      return {
        ok: false,
        probe: 'P6E',
        action: 'p6e_write',
        runId,
        workerSlot,
        writeDurationMs: Date.now() - writeStart,
        error: serializeSafeError(err),
      };
    }
  }

  if (action === 'p6e_hot_update') {
    const workerSlot = Number.isInteger(input.workerSlot) ? input.workerSlot : 0;
    const writeStart = Date.now();
    try {
      const updated = await db.all(
        sql`UPDATE stg_p6_hot_row
            SET counter = counter + 1,
                last_worker_slot = ${workerSlot},
                updated_at = ${clock.iso}
            WHERE run_id = ${runId}
            RETURNING *`
      );
      const ok = Array.isArray(updated) && updated.length === 1;
      return {
        ok,
        probe: 'P6E',
        action: 'p6e_hot_update',
        runId,
        workerSlot,
        counterAfter: ok ? Number(updated[0].counter) : null,
        writeDurationMs: Date.now() - writeStart,
      };
    } catch (err) {
      return {
        ok: false,
        probe: 'P6E',
        action: 'p6e_hot_update',
        runId,
        workerSlot,
        writeDurationMs: Date.now() - writeStart,
        error: serializeSafeError(err),
      };
    }
  }

  if (action === 'p6e_inspect') {
    const rows = await db
      .select()
      .from(stgP6Contention)
      .where(eq(stgP6Contention.runId, runId))
      .all();
    const hotRow = await db.select().from(stgP6HotRow).where(eq(stgP6HotRow.runId, runId)).get();
    return {
      ok: true,
      passed: true,
      probe: 'P6E',
      action: 'p6e_inspect',
      runId,
      committedDisjointRowCount: rows.length,
      hotRowCounter: hotRow ? Number(hotRow.counter) : 0,
      durationMs: Date.now() - startedAtMs,
    };
  }

  // action === 'p6f_ceilings': bounded non-abusive ceiling probes
  const kvKey = `stg:p6f:${runId}`;
  const payload50Kb = 'x'.repeat(50 * 1024);
  let kv50KbRoundtripOk = false;
  let kvRoundtripMs = null;

  if (kv && typeof kv.set === 'function' && typeof kv.get === 'function') {
    const k0 = Date.now();
    await kv.set(kvKey, { runId, data: payload50Kb }, { ttl: 300 });
    const loaded = await kv.get(kvKey);
    kvRoundtripMs = Date.now() - k0;
    kv50KbRoundtripOk = Boolean(loaded && loaded.data && loaded.data.length === payload50Kb.length);
    if (typeof kv.delete === 'function') {
      await kv.delete(kvKey);
    }
  }

  // 50-row bounded SQLite batch write/read timing
  await db.delete(stgP6Contention).where(eq(stgP6Contention.runId, runId)).run();
  const batchStart = Date.now();
  const batchRows = Array.from({ length: 50 }, (_, idx) => ({
    runId,
    workerSlot: 1000 + idx,
    attempt: 1,
    durationMs: 0,
    createdAt: clock.iso,
  }));
  await db.insert(stgP6Contention).values(batchRows).run();
  const batchInsertMs = Date.now() - batchStart;

  const readStart = Date.now();
  const readBack = await db.select().from(stgP6Contention).where(eq(stgP6Contention.runId, runId)).all();
  const batchReadMs = Date.now() - readStart;
  await db.delete(stgP6Contention).where(eq(stgP6Contention.runId, runId)).run();

  const passed = kv50KbRoundtripOk && readBack.length === 50;

  return {
    ok: passed,
    passed,
    probe: 'P6F',
    action: 'p6f_ceilings',
    runId,
    suiteVersion: STAGING_SUITE_VERSION,
    measurements: {
      kv50KbRoundtripOk,
      kvRoundtripMs,
      sqliteBatch50InsertMs: batchInsertMs,
      sqliteBatch50ReadMs: batchReadMs,
      sqliteBatch50RowCount: readBack.length,
    },
    runtimeCapabilities: {
      hasWebCryptoSubtle: Boolean(globalThis.crypto && globalThis.crypto.subtle),
      hasSdkFetch: typeof sdkFetch === 'function',
      hasTasksEnqueue: Boolean(tasks && typeof tasks.enqueue === 'function'),
    },
    durationMs: Date.now() - startedAtMs,
  };
}
