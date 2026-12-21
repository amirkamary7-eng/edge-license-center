/**
 * EDGE LICENSE CENTER by AMIRBTC (@EDGE_LicenceBot)
 * TEMPORARY Runnable Wrapper — P1 Non-Storage WebCrypto SHA-256 Digest Probe
 * (`tgcloud/tasks/tmpNonStorageP1Digest.js`)
 *
 * Phase 57.2.7B.6 — Local-only preparation. DELETE after any authorized Cloud run.
 * - Single purpose: invokes `runProbeP1CryptoDigest({})` ONLY.
 * - Accepts ONLY `undefined` or an empty plain object `{}`.
 * - NEVER reads, stores, logs, or forwards `ctx`.
 * - ZERO DB, KV, Network, fetch, Tasks, Schedules, Console logging, or Secrets.
 * - NEVER run `tgcloud push` while this temporary wrapper exists.
 */

import { runProbeP1CryptoDigest } from '../lib/probes/probeP1CryptoDigest.js';

function isValidEmptyInput(input) {
  if (input === undefined) return true;
  if (input === null || typeof input !== 'object' || Array.isArray(input)) return false;
  const proto = Object.getPrototypeOf(input);
  if (proto !== Object.prototype && proto !== null) return false;
  return Reflect.ownKeys(input).length === 0;
}

export default async function tmpNonStorageP1Digest(input = {}, _ctx = undefined) {
  if (!isValidEmptyInput(input)) {
    return {
      probe: 'P1',
      kind: 'non_storage_crypto_digest',
      passed: false,
      status: 'FAIL',
      errorCode: 'INVALID_WRAPPER_INPUT',
    };
  }

  try {
    return await runProbeP1CryptoDigest({});
  } catch {
    return {
      probe: 'P1',
      kind: 'non_storage_crypto_digest',
      passed: false,
      status: 'FAIL',
      errorCode: 'WRAPPER_EXECUTION_ERROR',
    };
  }
}
