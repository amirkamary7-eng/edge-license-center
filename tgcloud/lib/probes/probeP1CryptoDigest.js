/**
 * EDGE LICENSE CENTER by AMIRBTC (@EDGE_LicenceBot)
 * Pure Non-Storage Cloud Runtime Probe — P1: WebCrypto `crypto.subtle.digest` (SHA-256)
 * (`tgcloud/lib/probes/probeP1CryptoDigest.js`)
 *
 * Isolation guarantees:
 * - ZERO imports (no sdk, sdk/db, sdk/kv, sdk/fetch, sdk/tasks, schema.js, or project modules).
 * - ZERO database, KV, cache, task, schedule, network, or timer usage.
 * - ZERO access to commercial, trial, license, payment, owner, or secret state.
 * - Does NOT replace `probeP1Transactions.js` (SQLite DB-writing probe).
 *
 * Entrypoint note (`@tgcloud/cli@0.3.0`):
 * - Exports both `runProbeP1CryptoDigest` and `export default async function (input, ctx)`.
 * - `tgcloud/lib/` has `runnable: false` in `@tgcloud/cli@0.3.0`, so direct
 *   `tgcloud run lib/probes/probeP1CryptoDigest` is rejected by the CLI unless invoked
 *   from an approved runnable wrapper under `tgcloud/tasks/` or `tgcloud/endpoints/`.
 */

const ALGORITHM = 'SHA-256';
// Fixed non-sensitive NIST FIPS 180-4 test vector: ASCII "abc"
const INPUT_VECTOR_LABEL = 'abc';
const INPUT_VECTOR_BYTES = new Uint8Array([0x61, 0x62, 0x63]);
const EXPECTED_OUTPUT_BYTE_LENGTH = 32;
const EXPECTED_SHA256_HEX =
  'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad';

function isPlainEmptyInput(input) {
  if (input === undefined) return true;
  if (input === null || typeof input !== 'object' || Array.isArray(input)) return false;
  const proto = Object.getPrototypeOf(input);
  if (proto !== Object.prototype && proto !== null) return false;
  return Object.keys(input).length === 0;
}

function bytesToLowerHex(bytes) {
  let out = '';
  for (let i = 0; i < bytes.length; i += 1) {
    out += bytes[i].toString(16).padStart(2, '0');
  }
  return out;
}

function constantTimeEqualAscii(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const len = Math.max(a.length, b.length);
  let diff = a.length ^ b.length;
  for (let i = 0; i < len; i += 1) {
    const ca = i < a.length ? a.charCodeAt(i) : 0;
    const cb = i < b.length ? b.charCodeAt(i) : 0;
    diff |= ca ^ cb;
  }
  return diff === 0;
}

function safeErrorName(err) {
  const raw = err && typeof err === 'object' && typeof err.name === 'string' ? err.name : 'Error';
  return /^[A-Za-z0-9_]{1,64}$/.test(raw) ? raw : 'Error';
}

export async function runProbeP1CryptoDigest(input = {}, _ctx = {}) {
  if (!isPlainEmptyInput(input)) {
    return {
      probe: 'P1',
      kind: 'non_storage_crypto_digest',
      algorithm: ALGORITHM,
      inputVector: INPUT_VECTOR_LABEL,
      inputByteLength: INPUT_VECTOR_BYTES.byteLength,
      digestAvailable: false,
      outputByteLength: 0,
      digestMatchesReference: false,
      passed: false,
      status: 'FAIL',
      errorCode: 'INVALID_INPUT',
    };
  }

  const digestFn = globalThis.crypto?.subtle?.digest;
  if (typeof digestFn !== 'function') {
    return {
      probe: 'P1',
      kind: 'non_storage_crypto_digest',
      algorithm: ALGORITHM,
      inputVector: INPUT_VECTOR_LABEL,
      inputByteLength: INPUT_VECTOR_BYTES.byteLength,
      digestAvailable: false,
      outputByteLength: 0,
      digestMatchesReference: false,
      passed: false,
      status: 'FAIL',
      errorCode: 'CRYPTO_SUBTLE_DIGEST_UNAVAILABLE',
    };
  }

  try {
    const copy = new Uint8Array(INPUT_VECTOR_BYTES);
    const buffer = await globalThis.crypto.subtle.digest(ALGORITHM, copy);
    const bytes = new Uint8Array(buffer);
    const outputByteLength = bytes.byteLength;
    const lengthValid = outputByteLength === EXPECTED_OUTPUT_BYTE_LENGTH;
    const actualHex = lengthValid ? bytesToLowerHex(bytes) : '';
    const digestMatchesReference =
      lengthValid && constantTimeEqualAscii(actualHex, EXPECTED_SHA256_HEX);
    const passed = lengthValid && digestMatchesReference;

    return {
      probe: 'P1',
      kind: 'non_storage_crypto_digest',
      algorithm: ALGORITHM,
      inputVector: INPUT_VECTOR_LABEL,
      inputByteLength: copy.byteLength,
      digestAvailable: true,
      outputByteLength,
      expectedByteLength: EXPECTED_OUTPUT_BYTE_LENGTH,
      digestMatchesReference,
      passed,
      status: passed ? 'PASS' : 'FAIL',
      errorCode: passed ? null : lengthValid ? 'DIGEST_MISMATCH' : 'INVALID_DIGEST_LENGTH',
    };
  } catch (err) {
    return {
      probe: 'P1',
      kind: 'non_storage_crypto_digest',
      algorithm: ALGORITHM,
      inputVector: INPUT_VECTOR_LABEL,
      inputByteLength: INPUT_VECTOR_BYTES.byteLength,
      digestAvailable: true,
      outputByteLength: 0,
      expectedByteLength: EXPECTED_OUTPUT_BYTE_LENGTH,
      digestMatchesReference: false,
      passed: false,
      status: 'FAIL',
      errorCode: 'CRYPTO_SUBTLE_DIGEST_ERROR',
      errorName: safeErrorName(err),
    };
  }
}

export default async function probeP1CryptoDigest(input = {}, ctx = {}) {
  return runProbeP1CryptoDigest(input, ctx);
}
