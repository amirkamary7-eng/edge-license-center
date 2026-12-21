/**
 * EDGE LICENSE CENTER by AMIRBTC (@EDGE_LicenceBot)
 * Pure Non-Storage Cloud Runtime Probe — P2: WebCrypto `crypto.getRandomValues`
 * (`tgcloud/lib/probes/probeP2CryptoRandom.js`)
 *
 * Isolation guarantees:
 * - ZERO imports (no sdk, sdk/db, sdk/kv, sdk/fetch, sdk/tasks, schema.js, or project modules).
 * - ZERO database, KV, cache, task, schedule, network, or timer usage.
 * - ZERO access to commercial, trial, license, payment, owner, or secret state.
 * - NEVER stores, returns, hashes, or prints any generated random bytes.
 * - Explicitly does NOT claim statistical entropy, uniformity, or security proof.
 * - Does NOT replace `probeP2CasConcurrency.js` (SQLite DB-writing probe).
 *
 * Entrypoint note (`@tgcloud/cli@0.3.0`):
 * - Exports both `runProbeP2CryptoRandom` and `export default async function (input, ctx)`.
 * - `tgcloud/lib/` has `runnable: false` in `@tgcloud/cli@0.3.0`, so direct
 *   `tgcloud run lib/probes/probeP2CryptoRandom` is rejected by the CLI unless invoked
 *   from an approved runnable wrapper under `tgcloud/tasks/` or `tgcloud/endpoints/`.
 */

const SAMPLE_BYTE_LENGTH = 32;
const SAMPLE_COUNT = 2;

function isPlainEmptyInput(input) {
  if (input === undefined) return true;
  if (input === null || typeof input !== 'object' || Array.isArray(input)) return false;
  const proto = Object.getPrototypeOf(input);
  if (proto !== Object.prototype && proto !== null) return false;
  return Object.keys(input).length === 0;
}

function isAllZero(bytes) {
  let acc = 0;
  for (let i = 0; i < bytes.length; i += 1) {
    acc |= bytes[i];
  }
  return acc === 0;
}

function buffersEqual(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a[i] ^ b[i];
  }
  return diff === 0;
}

function safeErrorName(err) {
  const raw = err && typeof err === 'object' && typeof err.name === 'string' ? err.name : 'Error';
  return /^[A-Za-z0-9_]{1,64}$/.test(raw) ? raw : 'Error';
}

export async function runProbeP2CryptoRandom(input = {}, _ctx = {}) {
  if (!isPlainEmptyInput(input)) {
    return {
      probe: 'P2',
      kind: 'non_storage_crypto_random',
      apiAvailable: false,
      sampleByteLength: SAMPLE_BYTE_LENGTH,
      sampleCount: SAMPLE_COUNT,
      returnsUint8Array: false,
      sampleALengthValid: false,
      sampleBLengthValid: false,
      anySampleAllZero: false,
      samplesDiffer: false,
      statisticalSecurityProven: false,
      note: 'Runtime API availability and shape check only; does NOT prove cryptographic entropy, uniformity, or statistical security.',
      passed: false,
      status: 'FAIL',
      errorCode: 'INVALID_INPUT',
    };
  }

  const getRandomValuesFn = globalThis.crypto?.getRandomValues;
  if (typeof getRandomValuesFn !== 'function') {
    return {
      probe: 'P2',
      kind: 'non_storage_crypto_random',
      apiAvailable: false,
      sampleByteLength: SAMPLE_BYTE_LENGTH,
      sampleCount: SAMPLE_COUNT,
      returnsUint8Array: false,
      sampleALengthValid: false,
      sampleBLengthValid: false,
      anySampleAllZero: false,
      samplesDiffer: false,
      statisticalSecurityProven: false,
      note: 'Runtime API availability and shape check only; does NOT prove cryptographic entropy, uniformity, or statistical security.',
      passed: false,
      status: 'FAIL',
      errorCode: 'CRYPTO_GET_RANDOM_VALUES_UNAVAILABLE',
    };
  }

  const sampleA = new Uint8Array(SAMPLE_BYTE_LENGTH);
  const sampleB = new Uint8Array(SAMPLE_BYTE_LENGTH);
  try {
    const outA = globalThis.crypto.getRandomValues(sampleA);
    const outB = globalThis.crypto.getRandomValues(sampleB);

    const returnsUint8Array = outA instanceof Uint8Array && outB instanceof Uint8Array;
    const sampleALengthValid = returnsUint8Array && outA.byteLength === SAMPLE_BYTE_LENGTH;
    const sampleBLengthValid = returnsUint8Array && outB.byteLength === SAMPLE_BYTE_LENGTH;
    const anySampleAllZero =
      sampleALengthValid && sampleBLengthValid ? isAllZero(outA) || isAllZero(outB) : true;
    const samplesDiffer =
      sampleALengthValid && sampleBLengthValid ? !buffersEqual(outA, outB) : false;

    const passed =
      returnsUint8Array &&
      sampleALengthValid &&
      sampleBLengthValid &&
      !anySampleAllZero &&
      samplesDiffer;

    return {
      probe: 'P2',
      kind: 'non_storage_crypto_random',
      apiAvailable: true,
      sampleByteLength: SAMPLE_BYTE_LENGTH,
      sampleCount: SAMPLE_COUNT,
      returnsUint8Array,
      sampleALengthValid,
      sampleBLengthValid,
      anySampleAllZero,
      samplesDiffer,
      statisticalSecurityProven: false,
      note: 'Runtime API availability and shape check only; does NOT prove cryptographic entropy, uniformity, or statistical security.',
      passed,
      status: passed ? 'PASS' : 'FAIL',
      errorCode: passed ? null : 'CRYPTO_RANDOM_CHECK_FAILED',
    };
  } catch (err) {
    return {
      probe: 'P2',
      kind: 'non_storage_crypto_random',
      apiAvailable: true,
      sampleByteLength: SAMPLE_BYTE_LENGTH,
      sampleCount: SAMPLE_COUNT,
      returnsUint8Array: false,
      sampleALengthValid: false,
      sampleBLengthValid: false,
      anySampleAllZero: false,
      samplesDiffer: false,
      statisticalSecurityProven: false,
      note: 'Runtime API availability and shape check only; does NOT prove cryptographic entropy, uniformity, or statistical security.',
      passed: false,
      status: 'FAIL',
      errorCode: 'CRYPTO_GET_RANDOM_VALUES_ERROR',
      errorName: safeErrorName(err),
    };
  } finally {
    sampleA.fill(0);
    sampleB.fill(0);
  }
}

export default async function probeP2CryptoRandom(input = {}, ctx = {}) {
  return runProbeP2CryptoRandom(input, ctx);
}
