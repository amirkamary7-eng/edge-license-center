/**
 * EDGE LICENSE CENTER by AMIRBTC (@EDGE_LicenceBot)
 * TEMPORARY Runnable Wrapper — P5 Non-Storage AbortController Probe
 * (`tgcloud/tasks/tmpNonStorageP5Abort.js`)
 *
 * Phase 57.2.7B.6 — Local-only preparation. DELETE after any authorized Cloud run.
 * - Single purpose: invokes `runProbeP5AbortController({})` ONLY.
 * - Accepts ONLY `undefined` or an empty plain object `{}`.
 * - NEVER reads, stores, logs, or forwards `ctx`.
 * - ZERO DB, KV, Network, fetch, Tasks, Schedules, Console logging, or Secrets.
 * - NEVER run `tgcloud push` while this temporary wrapper exists.
 */

import { runProbeP5AbortController } from '../lib/probes/probeP5AbortController.js';

function isValidEmptyInput(input) {
  if (input === undefined) return true;
  if (input === null || typeof input !== 'object' || Array.isArray(input)) return false;
  const proto = Object.getPrototypeOf(input);
  if (proto !== Object.prototype && proto !== null) return false;
  return Reflect.ownKeys(input).length === 0;
}

export default async function tmpNonStorageP5Abort(input = {}, _ctx = undefined) {
  if (!isValidEmptyInput(input)) {
    return {
      probe: 'P5',
      kind: 'non_storage_abort_controller',
      passed: false,
      status: 'FAIL',
      errorCode: 'INVALID_WRAPPER_INPUT',
    };
  }

  try {
    return await runProbeP5AbortController({});
  } catch {
    return {
      probe: 'P5',
      kind: 'non_storage_abort_controller',
      passed: false,
      status: 'FAIL',
      errorCode: 'WRAPPER_EXECUTION_ERROR',
    };
  }
}
