/**
 * Local OS worker_threads harness for genuine multi-thread SQLite concurrency testing
 * (Phase 1.8.5.1.23.9).
 *
 * ARCHITECTURE:
 * - Resolves `'sdk'`, `'sdk/db'`, `'sdk/tasks'`, `'sdk/fetch'` via Node's `module.registerHooks`
 *   to the strict local test stubs and dynamically imports the ACTUAL production modules:
 *     - `tgcloud/endpoints/adminSyntheticProbes.js` (`createAdminSyntheticProbesHandler`)
 *     - `tgcloud/lib/probes/probeP2CasConcurrency.js` (`runProbeP2`)
 *     - `tgcloud/lib/probes/probeP6RuntimeCryptoCron.js` (`runProbeP6`)
 * - Zero duplicated SQL algorithms: every thread executes the real endpoint/probe JS code
 *   against its own independent `better-sqlite3` connection to the shared WAL SQLite database,
 *   synchronized by a `SharedArrayBuffer` / `Atomics` barrier.
 *
 * IMPORTANT BOUNDARY:
 * This harness proves real local multi-thread overlap and SQLite concurrency/locking behavior
 * through the actual local probe/endpoint code on a shared WAL SQLite file. It does NOT
 * prove Telegram Serverless cloud concurrency or cloud isolate scheduling.
 */

import Database from 'better-sqlite3';
import { registerHooks } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parentPort, workerData } from 'node:worker_threads';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const tgcloudRoot = path.resolve(__dirname, '..', '..');
const stubsDir = path.resolve(tgcloudRoot, 'testing', 'sdkStubs');

const SDK_STUB_URLS = {
  sdk: pathToFileURL(path.resolve(stubsDir, 'sdk.ts')).href,
  'sdk/db': pathToFileURL(path.resolve(stubsDir, 'sdkDb.ts')).href,
  'sdk/tasks': pathToFileURL(path.resolve(stubsDir, 'sdkTasks.ts')).href,
  'sdk/fetch': pathToFileURL(path.resolve(stubsDir, 'sdkFetch.ts')).href,
};

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (Object.prototype.hasOwnProperty.call(SDK_STUB_URLS, specifier)) {
      return { url: SDK_STUB_URLS[specifier], shortCircuit: true };
    }
    if (
      specifier.endsWith('.js') &&
      context.parentURL &&
      context.parentURL.includes('/tgcloud/testing/')
    ) {
      return nextResolve(specifier.replace(/\.js$/, '.ts'), context);
    }
    return nextResolve(specifier, context);
  },
});

const { createTgcloudSqliteClient, createStrictDocumentedKvStore } = await import(
  pathToFileURL(path.resolve(tgcloudRoot, 'testing', 'tgcloudSqliteRuntime.ts')).href
);
const { createAdminSyntheticProbesHandler } = await import(
  pathToFileURL(path.resolve(tgcloudRoot, 'endpoints', 'adminSyntheticProbes.js')).href
);
const { runProbeP2 } = await import(
  pathToFileURL(path.resolve(tgcloudRoot, 'lib', 'probes', 'probeP2CasConcurrency.js')).href
);
const { runProbeP6 } = await import(
  pathToFileURL(path.resolve(tgcloudRoot, 'lib', 'probes', 'probeP6RuntimeCryptoCron.js')).href
);

const {
  dbPath,
  mode,
  runId,
  workerSlot,
  batchChallenge,
  probe = 'P2',
  probeAction = 'attempt',
  ownerTelegramId = '831704732',
  nowSec,
  barrierBuf,
  workerCount,
  holdMs = 25,
} = workerData;

const barrier = new Int32Array(barrierBuf);

function spinHold(ms) {
  if (!ms || ms <= 0) return;
  const end = performance.now() + ms;
  while (performance.now() < end) {
    // Busy-wait inside the OS thread to guarantee genuine wall-clock overlap across threads
  }
}

/**
 * Wraps the real Drizzle-like SQLite client so the actual probe/handler code executes
 * inside a real overlapping window across OS threads without duplicating any SQL logic.
 */
function createHeldDbProxy(realDb, halfHoldMs) {
  let heldOnce = false;
  return new Proxy(realDb, {
    get(target, prop, receiver) {
      if (prop === 'update' || prop === 'all' || prop === 'insert') {
        const orig = Reflect.get(target, prop, receiver);
        return (...args) => {
          if (!heldOnce) {
            heldOnce = true;
            spinHold(halfHoldMs);
          }
          const res = orig.apply(target, args);
          return res;
        };
      }
      return Reflect.get(target, prop, receiver);
    },
  });
}

const sqlite = new Database(dbPath);
sqlite.pragma('busy_timeout = 5000');
sqlite.pragma('journal_mode = WAL');
const realDb = createTgcloudSqliteClient(sqlite);
const db = createHeldDbProxy(realDb, Math.floor(holdMs / 2));
const kv = createStrictDocumentedKvStore();

// Synchronize all OS threads at the barrier so they enter the real handler/probe simultaneously
const arrived = Atomics.add(barrier, 0, 1) + 1;
if (arrived === workerCount) {
  Atomics.store(barrier, 1, 1);
  Atomics.notify(barrier, 1);
} else {
  while (Atomics.load(barrier, 1) === 0) {
    Atomics.wait(barrier, 1, 0, 50);
  }
}

let payloadOut;
try {
  if (mode === 'p2_cas') {
    const res = await runProbeP2(
      {
        runId,
        action: 'attempt',
        workerSlot,
        workerId: `os_worker_${workerSlot}`,
      },
      { db }
    );
    spinHold(Math.floor(holdMs / 2));
    payloadOut = {
      ...res,
      finishedAtMs: Math.max(res.finishedAtMs, Date.now()),
      localOnlyScope: true,
    };
  } else if (mode === 'p6e_hot') {
    const res = await runProbeP6(
      {
        runId,
        action: 'p6e_hot_update',
        workerSlot,
      },
      { db, kv }
    );
    spinHold(Math.floor(holdMs / 2));
    payloadOut = {
      ...res,
      finishedAtMs: Math.max(res.finishedAtMs, Date.now()),
      localOnlyScope: true,
    };
  } else if (mode === 'handler_batch_p2') {
    const handler = createAdminSyntheticProbesHandler({
      db,
      kv,
      nowClock: () => ({
        ms: nowSec * 1000,
        sec: nowSec,
        iso: new Date(nowSec * 1000).toISOString(),
      }),
    });
    const ctx = {
      initData: {
        user: { id: Number(ownerTelegramId), username: 'owner' },
        auth_date: nowSec,
      },
    };
    const startedAtMs = Date.now();
    const monoStart = performance.now();
    try {
      const response = await handler(
        {
          action: 'runConcurrentStep',
          runId,
          probe,
          probeAction,
          challenge: batchChallenge,
          workerSlot,
          workerId: `os_handler_slot_${workerSlot}`,
        },
        ctx
      );
      spinHold(Math.floor(holdMs / 2));
      const monoEnd = performance.now();
      const finishedAtMs = Date.now();
      payloadOut = {
        workerSlot,
        claimed: true,
        code: 'OK',
        outcome: response.result.outcome,
        won: response.result.won,
        result: response.result,
        startedAtMs: Math.min(startedAtMs, response.result.startedAtMs),
        finishedAtMs: Math.max(finishedAtMs, response.result.finishedAtMs),
        monotonicStartMs: monoStart,
        monotonicEndMs: monoEnd,
        clockSource: response.result.clockSource,
        isolateInstanceId: response.isolateInstanceId,
        localOnlyScope: true,
      };
    } catch (err) {
      spinHold(Math.floor(holdMs / 2));
      const monoEnd = performance.now();
      const finishedAtMs = Date.now();
      payloadOut = {
        workerSlot,
        claimed: false,
        code: err?.message || 'HANDLER_REJECTED',
        outcome: 'REJECTED',
        won: false,
        startedAtMs,
        finishedAtMs,
        monotonicStartMs: monoStart,
        monotonicEndMs: monoEnd,
        clockSource: 'performance.now',
        isolateInstanceId: `os_rejected_${workerSlot}`,
        localOnlyScope: true,
      };
    }
  } else {
    throw new Error(`UNSUPPORTED_WORKER_MODE:${mode}`);
  }
} catch (err) {
  const msg = String(err?.message || err);
  const sqliteBusy = /SQLITE_BUSY|SQLITE_LOCKED|database is locked/i.test(msg);
  payloadOut = {
    workerSlot,
    won: false,
    ok: false,
    claimed: false,
    outcome: sqliteBusy ? 'SQLITE_BUSY' : 'WORKER_ERROR',
    sqliteBusy,
    error: msg,
    startedAtMs: Date.now(),
    finishedAtMs: Date.now(),
    localOnlyScope: true,
  };
} finally {
  try {
    sqlite.close();
  } catch {
    // ignore
  }
}

parentPort.postMessage(payloadOut);
