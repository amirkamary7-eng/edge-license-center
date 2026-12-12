/**
 * EDGE LICENSE CENTER by AMIRBTC (@EDGE_LicenceBot)
 * Phase 1.7.1 Step 1 — Portable Cryptographic Primitives (`tgcloud/lib/trialCrypto.js`)
 *
 * Strictly Web-Platform / V8-Isolate compatible:
 * - Zero Node.js `Buffer` dependency (uses `Uint8Array`, `DataView`, `crypto.subtle`).
 * - Implements the Phase 1.7.0.5 48-byte (64-char Base64URL) HMAC-SHA256-128 handoff token.
 * - Implements the Phase 1.7.0.5 detached two-part (`<payloadB64Url>.<sigB64Url>`)
 *   RSA-2048 (`RSASSA-PKCS1-v1_5` / `SHA-256`) Trial Activation Receipt.
 */

export const HANDOFF_TOKEN_VERSION = 1;
export const HANDOFF_TOKEN_BYTE_LENGTH = 48;
export const HANDOFF_TOKEN_CHAR_LENGTH = 64;
export const HANDOFF_HMAC_KEY_BYTE_LENGTH = 32; // Strictly 256 bits (32 decoded bytes)
export const HANDOFF_MAX_TTL_SECONDS = 300;
export const CLOCK_SKEW_TOLERANCE_SECONDS = 60;
export const TRIAL_DURATION_SECONDS = 259_200; // 72 hours exact / max

export const ATTESTATION_TOKEN_VERSION = 1;
export const ATTESTATION_TOKEN_TYPE = 'EDGE_CHANNEL_MEMBERSHIP_ATTESTATION';
export const ATTESTATION_ISSUER = 'edge-license-center-express';
export const ATTESTATION_AUDIENCE = 'tgcloud:activateTrial';
export const ATTESTATION_PURPOSE = 'trial_activation';
export const ATTESTATION_REQUIRED_CHANNEL = '@AMIR_BTC_2024';
export const ATTESTATION_MAX_TTL_SECONDS = 120;
export const ATTESTATION_DEFAULT_TTL_SECONDS = 60;
export const ATTESTATION_CLOCK_SKEW_SECONDS = 30;
export const ATTESTATION_MAX_PUBLIC_KEYS = 16;
export const ATTESTATION_MAX_PEM_CHARS = 2048;

const ATTESTATION_KID_REGEX = /^[A-Za-z0-9_.-]{3,64}$/;
const TELEGRAM_ID_REGEX = /^\d{1,20}$/;
const HEX_64_LOWER_REGEX = /^[0-9a-f]{64}$/;

const BASE64URL_64_REGEX = /^[A-Za-z0-9_-]{64}$/;
const BASE64URL_SEGMENT_REGEX = /^[A-Za-z0-9_-]+$/;
const HEX_14_REGEX = /^[0-9a-f]{14}$/;
const HEX_40_REGEX = /^[0-9a-f]{40}$/;
const HEX_64_REGEX = /^[0-9a-fA-F]{64}$/;
const BASE64URL_43_REGEX = /^[A-Za-z0-9_-]{43}$/;

export function bytesToHex(bytes) {
  let out = '';
  for (let i = 0; i < bytes.byteLength; i += 1) {
    out += bytes[i].toString(16).padStart(2, '0');
  }
  return out;
}

export function hexToBytes(hex) {
  const normalized = String(hex ?? '').trim().toLowerCase();
  if (normalized.length % 2 !== 0 || !/^[0-9a-f]+$/.test(normalized)) {
    throw new Error('INVALID_HEX_STRING');
  }
  const buffer = new ArrayBuffer(normalized.length / 2);
  const bytes = new Uint8Array(buffer);
  for (let i = 0; i < bytes.byteLength; i += 1) {
    bytes[i] = Number.parseInt(normalized.slice(i * 2, i * 2 + 2), 16);
  }
  return bytes;
}

export function bytesToBase64Url(bytes) {
  let binary = '';
  for (let i = 0; i < bytes.byteLength; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

export function base64UrlToBytes(b64url) {
  if (typeof b64url !== 'string' || !BASE64URL_SEGMENT_REGEX.test(b64url)) {
    return null;
  }
  const base64 = b64url.replace(/-/g, '+').replace(/_/g, '/');
  const padded = base64 + '='.repeat((4 - (base64.length % 4)) % 4);
  try {
    const binary = atob(padded);
    const buffer = new ArrayBuffer(binary.length);
    const bytes = new Uint8Array(buffer);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
  } catch {
    return null;
  }
}

export function constantTimeEqualBytes(a, b) {
  if (!(a instanceof Uint8Array) || !(b instanceof Uint8Array)) {
    return false;
  }
  if (a.byteLength !== b.byteLength) {
    return false;
  }
  let diff = 0;
  for (let i = 0; i < a.byteLength; i += 1) {
    diff |= a[i] ^ b[i];
  }
  return diff === 0;
}

export function constantTimeEqualAscii(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) {
    return false;
  }
  const enc = new TextEncoder();
  return constantTimeEqualBytes(enc.encode(a), enc.encode(b));
}

/**
 * Computes the 160-bit device fingerprint (`fp160`, 40 lowercase hex chars)
 * as the first 20 bytes of `SHA-256(SPKI_DER)`.
 */
export async function computeFp160HexFromSpkiBytes(spkiBytes) {
  const digest = await crypto.subtle.digest('SHA-256', spkiBytes);
  return bytesToHex(new Uint8Array(digest).subarray(0, 20));
}

async function computeHmacSha256Tag128(secretBytes, messageBytes) {
  const key = await crypto.subtle.importKey(
    'raw',
    secretBytes,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const fullMac = await crypto.subtle.sign('HMAC', key, messageBytes);
  return new Uint8Array(fullMac).subarray(0, 16);
}

/**
 * Decodes and enforces strictly 32 bytes (256 bits) of HMAC key material.
 * Accepts:
 * - `Uint8Array` of exact length 32 bytes
 * - 64-character hex string (32 decoded bytes)
 * - 43-character Base64URL string decoding to 32 bytes
 * - 32-byte raw ASCII string
 * Rejects any shorter or longer decoded key material.
 */
export function normalizeSecretKeyBytes(rawKey) {
  if (rawKey instanceof Uint8Array) {
    if (rawKey.byteLength !== HANDOFF_HMAC_KEY_BYTE_LENGTH) {
      throw new Error('HANDOFF_KEY_MUST_BE_256_BITS');
    }
    const buf = new ArrayBuffer(rawKey.byteLength);
    const copy = new Uint8Array(buf);
    copy.set(rawKey);
    return copy;
  }
  if (typeof rawKey === 'string') {
    const trimmed = rawKey.trim();
    if (/^[0-9a-fA-F]+$/.test(trimmed)) {
      if (!HEX_64_REGEX.test(trimmed)) {
        throw new Error('HANDOFF_KEY_MUST_BE_256_BITS');
      }
      return hexToBytes(trimmed);
    }
    if (BASE64URL_43_REGEX.test(trimmed)) {
      const decoded = base64UrlToBytes(trimmed);
      if (decoded && decoded.byteLength === HANDOFF_HMAC_KEY_BYTE_LENGTH) {
        return decoded;
      }
    }
    const encoded = new TextEncoder().encode(trimmed);
    if (encoded.byteLength !== HANDOFF_HMAC_KEY_BYTE_LENGTH) {
      throw new Error('HANDOFF_KEY_MUST_BE_256_BITS');
    }
    return encoded;
  }
  throw new Error('INVALID_HANDOFF_KEY');
}

/**
 * Encodes and signs a 48-byte (`64-character Base64URL`) HMAC-SHA256-128 handoff token:
 * - Byte 0:      `ver_kid` (`(1 << 4) | (kid & 0x0F)`)
 * - Bytes 1..4:  `exp` (`uint32` Big-Endian Unix seconds)
 * - Bytes 5..11: `attempt_id` (7 bytes / 56 bits)
 * - Bytes 12..31:`fp160` (20 bytes / 160 bits of SHA-256(SPKI))
 * - Bytes 32..47:`tag128` (16 bytes / 128 bits of HMAC-SHA256)
 */
export async function issueCompactHandoffToken(params) {
  const kid = params.kid ?? 0;
  if (!Number.isInteger(kid) || kid < 0 || kid > 15) {
    throw new Error('INVALID_HANDOFF_KID');
  }
  if (!Number.isInteger(params.exp) || params.exp <= 0 || params.exp > 0xffffffff) {
    throw new Error('INVALID_HANDOFF_EXP');
  }
  const fp160Hex = String(params.fp160Hex ?? '').trim().toLowerCase();
  if (!HEX_40_REGEX.test(fp160Hex)) {
    throw new Error('INVALID_FP160_HEX');
  }

  let attemptBytes;
  if (params.attemptIdHex !== undefined) {
    const normalizedAttempt = String(params.attemptIdHex).trim().toLowerCase();
    if (!HEX_14_REGEX.test(normalizedAttempt)) {
      throw new Error('INVALID_ATTEMPT_ID_HEX');
    }
    attemptBytes = hexToBytes(normalizedAttempt);
  } else {
    attemptBytes = new Uint8Array(new ArrayBuffer(7));
    crypto.getRandomValues(attemptBytes);
  }

  const fpBytes = hexToBytes(fp160Hex);
  const tokenBuffer = new ArrayBuffer(HANDOFF_TOKEN_BYTE_LENGTH);
  const tokenBytes = new Uint8Array(tokenBuffer);
  const view = new DataView(tokenBuffer);

  tokenBytes[0] = ((HANDOFF_TOKEN_VERSION & 0x0f) << 4) | (kid & 0x0f);
  view.setUint32(1, params.exp, false); // Big-Endian
  tokenBytes.set(attemptBytes, 5);
  tokenBytes.set(fpBytes, 12);

  const secretBytes = normalizeSecretKeyBytes(params.secretKey);
  const payloadSlice = new Uint8Array(tokenBuffer, 0, 32);
  const tag128 = await computeHmacSha256Tag128(secretBytes, payloadSlice);
  tokenBytes.set(tag128, 32);

  const token = bytesToBase64Url(tokenBytes);
  return {
    token,
    version: HANDOFF_TOKEN_VERSION,
    kid,
    exp: params.exp,
    attemptIdHex: bytesToHex(attemptBytes),
    fp160Hex,
  };
}

/**
 * Verifies and decodes a 64-character Base64URL `start_param` handoff token.
 * Rejects malformed length, unsupported version, unknown key ID, invalid 128-bit MAC,
 * expired tokens, or tokens with an `exp` unreasonably far in the future.
 */
export async function verifyCompactHandoffToken(params) {
  const { token, keyMap, nowSec, maxTtlSeconds = HANDOFF_MAX_TTL_SECONDS } = params;

  if (typeof token !== 'string' || !BASE64URL_64_REGEX.test(token)) {
    return { ok: false, code: 'DEVICE_AUTHENTICATION_FAILED', reason: 'INVALID_STARTAPP_FORMAT' };
  }

  const rawBytes = base64UrlToBytes(token);
  if (!rawBytes || rawBytes.byteLength !== HANDOFF_TOKEN_BYTE_LENGTH) {
    return { ok: false, code: 'DEVICE_AUTHENTICATION_FAILED', reason: 'INVALID_STARTAPP_LENGTH' };
  }

  const version = (rawBytes[0] >> 4) & 0x0f;
  const kid = rawBytes[0] & 0x0f;

  if (version !== HANDOFF_TOKEN_VERSION) {
    return {
      ok: false,
      code: 'DEVICE_AUTHENTICATION_FAILED',
      reason: 'UNSUPPORTED_HANDOFF_VERSION',
    };
  }

  const rawSecret = keyMap?.[String(kid)] ?? keyMap?.[kid];
  if (!rawSecret) {
    return { ok: false, code: 'DEVICE_AUTHENTICATION_FAILED', reason: 'UNKNOWN_HANDOFF_KEY_ID' };
  }

  let secretBytes;
  try {
    secretBytes = normalizeSecretKeyBytes(rawSecret);
  } catch {
    return { ok: false, code: 'SERVER_UNAVAILABLE', reason: 'INVALID_SERVER_HANDOFF_KEY' };
  }

  const payloadBuf = new ArrayBuffer(32);
  const payloadBytes = new Uint8Array(payloadBuf);
  payloadBytes.set(rawBytes.subarray(0, 32));

  const expectedTag128 = await computeHmacSha256Tag128(secretBytes, payloadBytes);
  const providedTag128 = rawBytes.subarray(32, 48);

  if (!constantTimeEqualBytes(expectedTag128, providedTag128)) {
    return { ok: false, code: 'DEVICE_AUTHENTICATION_FAILED', reason: 'INVALID_HANDOFF_MAC' };
  }

  const view = new DataView(rawBytes.buffer, rawBytes.byteOffset, rawBytes.byteLength);
  const exp = view.getUint32(1, false); // Big-Endian

  if (nowSec > exp) {
    return {
      ok: false,
      code: 'USER_AUTHENTICATION_REQUIRED',
      reason: 'HANDOFF_CHALLENGE_EXPIRED',
    };
  }

  if (exp > nowSec + maxTtlSeconds + CLOCK_SKEW_TOLERANCE_SECONDS) {
    return {
      ok: false,
      code: 'DEVICE_AUTHENTICATION_FAILED',
      reason: 'HANDOFF_EXPIRY_OUT_OF_RANGE',
    };
  }

  const attemptIdHex = bytesToHex(rawBytes.subarray(5, 12));
  const fp160Hex = bytesToHex(rawBytes.subarray(12, 32));

  return {
    ok: true,
    version,
    kid,
    exp,
    attemptIdHex,
    fp160Hex,
  };
}

function pemToDerBytes(pem) {
  const cleaned = String(pem ?? '')
    .replace(/-----BEGIN [A-Z0-9 ]+-----/g, '')
    .replace(/-----END [A-Z0-9 ]+-----/g, '')
    .replace(/\s+/g, '');
  if (!cleaned) {
    throw new Error('EMPTY_PEM_KEY');
  }
  const binary = atob(cleaned);
  const buffer = new ArrayBuffer(binary.length);
  const bytes = new Uint8Array(buffer);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

/**
 * Serializes the detached Trial Receipt payload with a deterministic fixed key order
 * and zero whitespace. Never includes the signature inside the signed JSON object.
 */
export function serializeCanonicalReceiptPayload(fields) {
  const ordered = {
    v: 1,
    typ: 'EDGE_TRIAL_RECEIPT',
    kid: String(fields.kid),
    aid: String(fields.aid),
    uid: Number(fields.uid),
    tgid: String(fields.tgid),
    fp160: String(fields.fp160).toLowerCase(),
    iat: Number(fields.iat),
    nbf: Number(fields.nbf),
    exp: Number(fields.exp),
  };
  return JSON.stringify(ordered);
}

export async function validateEd25519SpkiPublicKeyPem(pem) {
  if (typeof pem !== 'string' || !pem.trim()) {
    return { ok: false, reason: 'MISSING_ATTESTATION_PUBLIC_KEY' };
  }
  const trimmed = pem.trim();
  if (/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/i.test(trimmed)) {
    return { ok: false, reason: 'PRIVATE_KEY_FORBIDDEN_IN_ATTESTATION_PUBLIC_KEY' };
  }
  if (
    !trimmed.startsWith('-----BEGIN PUBLIC KEY-----') ||
    !trimmed.endsWith('-----END PUBLIC KEY-----')
  ) {
    return { ok: false, reason: 'INVALID_ATTESTATION_SPKI_PEM_HEADER' };
  }
  if (trimmed.length > ATTESTATION_MAX_PEM_CHARS) {
    return { ok: false, reason: 'ATTESTATION_PUBLIC_KEY_TOO_LARGE' };
  }

  try {
    const spkiBytes = pemToDerBytes(trimmed);
    const cryptoKey = await crypto.subtle.importKey(
      'spki',
      spkiBytes,
      { name: 'Ed25519' },
      false,
      ['verify']
    );
    if (!cryptoKey || cryptoKey.algorithm?.name !== 'Ed25519') {
      return { ok: false, reason: 'INVALID_ATTESTATION_PUBLIC_KEY' };
    }
    return { ok: true, normalizedPem: trimmed };
  } catch {
    return { ok: false, reason: 'INVALID_ATTESTATION_PUBLIC_KEY' };
  }
}

export async function validateAttestationPublicKeyMap(attestationPublicKeyMap) {
  if (
    !attestationPublicKeyMap ||
    typeof attestationPublicKeyMap !== 'object' ||
    Array.isArray(attestationPublicKeyMap)
  ) {
    return { ok: false, reason: 'MISSING_ATTESTATION_PUBLIC_KEY_MAP' };
  }

  const entries = Object.entries(attestationPublicKeyMap);
  if (entries.length === 0 || entries.length > ATTESTATION_MAX_PUBLIC_KEYS) {
    return { ok: false, reason: 'EMPTY_ATTESTATION_PUBLIC_KEY_MAP' };
  }

  const normalizedMap = {};
  for (const [kidStr, rawPem] of entries) {
    const trimmedKid = String(kidStr ?? '').trim();
    if (!ATTESTATION_KID_REGEX.test(trimmedKid)) {
      return { ok: false, reason: 'INVALID_ATTESTATION_KEY_ID' };
    }
    const check = await validateEd25519SpkiPublicKeyPem(rawPem);
    if (!check.ok) {
      return { ok: false, reason: check.reason };
    }
    normalizedMap[trimmedKid] = check.normalizedPem;
  }

  return { ok: true, normalizedMap };
}

/**
 * Preflight validation of server signing & verification configuration:
 * (`handoffKeyMap`, `trialRsaPrivateKeyPem`, and `attestationPublicKeyMap`).
 * Fails closed BEFORE any database write occurs if any required key is missing or invalid.
 */
export async function validateServerSigningConfig(params) {
  const { handoffKeyMap, trialRsaPrivateKeyPem, attestationPublicKeyMap } = params ?? {};
  if (!handoffKeyMap || typeof handoffKeyMap !== 'object' || Array.isArray(handoffKeyMap)) {
    return { ok: false, reason: 'MISSING_HANDOFF_KEY_MAP' };
  }

  const entries = Object.entries(handoffKeyMap);
  if (entries.length === 0) {
    return { ok: false, reason: 'EMPTY_HANDOFF_KEY_MAP' };
  }

  for (const [kidStr, rawSecret] of entries) {
    const kidNum = Number(kidStr);
    if (!Number.isInteger(kidNum) || kidNum < 0 || kidNum > 15) {
      return { ok: false, reason: 'INVALID_HANDOFF_KEY_ID_SLOT' };
    }
    try {
      normalizeSecretKeyBytes(rawSecret);
    } catch {
      return { ok: false, reason: 'INVALID_HANDOFF_HMAC_SECRET' };
    }
  }

  if (typeof trialRsaPrivateKeyPem !== 'string' || !trialRsaPrivateKeyPem.trim()) {
    return { ok: false, reason: 'MISSING_TRIAL_RSA_PRIVATE_KEY' };
  }

  try {
    const pkcs8Bytes = pemToDerBytes(trialRsaPrivateKeyPem);
    await crypto.subtle.importKey(
      'pkcs8',
      pkcs8Bytes,
      { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
      false,
      ['sign']
    );
  } catch {
    return { ok: false, reason: 'INVALID_TRIAL_RSA_PRIVATE_KEY' };
  }

  const attestationCheck = await validateAttestationPublicKeyMap(attestationPublicKeyMap);
  if (!attestationCheck.ok) {
    return { ok: false, reason: attestationCheck.reason };
  }

  return { ok: true };
}

/**
 * Signs a detached two-part RSA-2048 Trial Activation Receipt (`<payloadB64Url>.<sigB64Url>`).
 * Algorithm: `RSASSA-PKCS1-v1_5` with `SHA-256` over `ASCII(payloadB64Url)`.
 */
export async function signTrialReceiptRsa2048(params) {
  const payloadJson = serializeCanonicalReceiptPayload({
    kid: params.kid,
    aid: params.activationId,
    uid: params.internalUserId,
    tgid: params.telegramId,
    fp160: params.fp160Hex,
    iat: params.iat,
    nbf: params.nbf,
    exp: params.exp,
  });

  const payloadBytes = new TextEncoder().encode(payloadJson);
  const payloadB64Url = bytesToBase64Url(payloadBytes);
  const signingInput = new TextEncoder().encode(payloadB64Url);

  const pkcs8Bytes = pemToDerBytes(params.privateKeyPem);
  const privateKey = await crypto.subtle.importKey(
    'pkcs8',
    pkcs8Bytes,
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
    false,
    ['sign']
  );

  const sigBuf = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', privateKey, signingInput);
  const sigB64Url = bytesToBase64Url(new Uint8Array(sigBuf));

  return {
    receiptToken: `${payloadB64Url}.${sigB64Url}`,
    payload: JSON.parse(payloadJson),
  };
}

/**
 * Statelessly verifies a detached two-part RSA-2048 Trial Activation Receipt
 * (`<payloadB64Url>.<sigB64Url>`) against a public-key map (`kid -> SPKI PEM`)
 * and enforces all Phase 1.7.0.5 timestamp, duration, and `fp160` device-binding rules.
 */
export async function verifyTrialReceiptRsa2048(params) {
  const {
    receiptToken,
    publicKeyMap,
    nowSec,
    expectedFp160Hex,
    maxDurationSeconds = TRIAL_DURATION_SECONDS,
  } = params;

  if (typeof receiptToken !== 'string') {
    return { ok: false, code: 'DEVICE_AUTHENTICATION_FAILED', reason: 'INVALID_RECEIPT_TYPE' };
  }

  const parts = receiptToken.split('.');
  if (parts.length !== 2) {
    return { ok: false, code: 'DEVICE_AUTHENTICATION_FAILED', reason: 'INVALID_RECEIPT_FORMAT' };
  }

  const [payloadB64Url, sigB64Url] = parts;
  if (!payloadB64Url || !sigB64Url) {
    return { ok: false, code: 'DEVICE_AUTHENTICATION_FAILED', reason: 'EMPTY_RECEIPT_SEGMENT' };
  }

  const payloadBytes = base64UrlToBytes(payloadB64Url);
  const sigBytes = base64UrlToBytes(sigB64Url);
  if (!payloadBytes || !sigBytes || sigBytes.byteLength !== 256) {
    return { ok: false, code: 'DEVICE_AUTHENTICATION_FAILED', reason: 'INVALID_RECEIPT_ENCODING' };
  }

  let payload;
  try {
    payload = JSON.parse(new TextDecoder().decode(payloadBytes));
  } catch {
    return { ok: false, code: 'DEVICE_AUTHENTICATION_FAILED', reason: 'INVALID_RECEIPT_JSON' };
  }

  if (
    !payload ||
    typeof payload !== 'object' ||
    Array.isArray(payload) ||
    payload.v !== 1 ||
    payload.typ !== 'EDGE_TRIAL_RECEIPT' ||
    typeof payload.kid !== 'string' ||
    typeof payload.aid !== 'string' ||
    !Number.isInteger(payload.uid) ||
    payload.uid <= 0 ||
    typeof payload.tgid !== 'string' ||
    typeof payload.fp160 !== 'string' ||
    !HEX_40_REGEX.test(payload.fp160) ||
    !Number.isInteger(payload.iat) ||
    !Number.isInteger(payload.nbf) ||
    !Number.isInteger(payload.exp)
  ) {
    return { ok: false, code: 'DEVICE_AUTHENTICATION_FAILED', reason: 'INVALID_RECEIPT_SCHEMA' };
  }

  const publicKeyPem = publicKeyMap?.[payload.kid];
  if (!publicKeyPem) {
    return { ok: false, code: 'DEVICE_AUTHENTICATION_FAILED', reason: 'UNKNOWN_RECEIPT_KEY_ID' };
  }

  let publicKey;
  try {
    const spkiBytes = pemToDerBytes(publicKeyPem);
    publicKey = await crypto.subtle.importKey(
      'spki',
      spkiBytes,
      { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
      false,
      ['verify']
    );
  } catch {
    return { ok: false, code: 'SERVER_UNAVAILABLE', reason: 'INVALID_SERVER_RSA_PUBLIC_KEY' };
  }

  const signingInput = new TextEncoder().encode(payloadB64Url);
  const signatureValid = await crypto.subtle.verify(
    'RSASSA-PKCS1-v1_5',
    publicKey,
    sigBytes,
    signingInput
  );

  if (!signatureValid) {
    return { ok: false, code: 'DEVICE_AUTHENTICATION_FAILED', reason: 'INVALID_RECEIPT_SIGNATURE' };
  }

  // Timestamp & duration invariants
  if (payload.iat > nowSec + CLOCK_SKEW_TOLERANCE_SECONDS) {
    return { ok: false, code: 'DEVICE_AUTHENTICATION_FAILED', reason: 'RECEIPT_FUTURE_DATED' };
  }
  if (payload.nbf !== payload.iat || nowSec + CLOCK_SKEW_TOLERANCE_SECONDS < payload.nbf) {
    return { ok: false, code: 'DEVICE_AUTHENTICATION_FAILED', reason: 'RECEIPT_NOT_YET_VALID' };
  }
  if (payload.exp <= nowSec) {
    return { ok: false, code: 'DEVICE_AUTHENTICATION_FAILED', reason: 'RECEIPT_EXPIRED' };
  }
  const duration = payload.exp - payload.nbf;
  if (duration <= 0 || duration > maxDurationSeconds) {
    return {
      ok: false,
      code: 'DEVICE_AUTHENTICATION_FAILED',
      reason: 'RECEIPT_DURATION_EXCEEDS_MAX',
    };
  }

  if (expectedFp160Hex !== undefined) {
    const normalizedExpected = String(expectedFp160Hex).trim().toLowerCase();
    if (!constantTimeEqualAscii(payload.fp160, normalizedExpected)) {
      return {
        ok: false,
        code: 'DEVICE_AUTHENTICATION_FAILED',
        reason: 'RECEIPT_DEVICE_FINGERPRINT_MISMATCH',
      };
    }
  }

  return {
    ok: true,
    payload,
  };
}

/**
 * Serializes a canonical Channel Membership Attestation payload in deterministic key order.
 */
export function serializeCanonicalMembershipAttestationPayload(fields) {
  const ordered = {
    v: Number(fields.v ?? ATTESTATION_TOKEN_VERSION),
    typ: String(fields.typ ?? ATTESTATION_TOKEN_TYPE),
    kid: String(fields.kid),
    iss: String(fields.iss ?? ATTESTATION_ISSUER),
    aud: String(fields.aud ?? ATTESTATION_AUDIENCE),
    purpose: String(fields.purpose ?? ATTESTATION_PURPOSE),
    sub: String(fields.sub),
    ch: String(fields.ch ?? ATTESTATION_REQUIRED_CHANNEL),
    ownerBypass: Boolean(fields.ownerBypass),
    iat: Number(fields.iat),
    exp: Number(fields.exp),
    jti: String(fields.jti),
  };
  return JSON.stringify(ordered);
}

/**
 * Signs a detached two-part Ed25519 Channel Membership Attestation (`<payloadB64Url>.<sigB64Url>`).
 * Used exclusively by the trusted Express backend (and security tests).
 */
export async function signMembershipAttestationEd25519(params) {
  const kid = String(params?.kid ?? '').trim();
  if (!ATTESTATION_KID_REGEX.test(kid)) {
    throw new Error('INVALID_ATTESTATION_KEY_ID');
  }
  const sub = String(params?.telegramId ?? '').trim();
  if (!TELEGRAM_ID_REGEX.test(sub)) {
    throw new Error('INVALID_ATTESTATION_SUBJECT');
  }
  const iat = Number(params?.iat);
  const exp = Number(params?.exp);
  if (!Number.isInteger(iat) || iat <= 0 || !Number.isInteger(exp) || exp <= iat) {
    throw new Error('INVALID_ATTESTATION_TIMESTAMPS');
  }
  const ch = String(params?.channel ?? ATTESTATION_REQUIRED_CHANNEL);
  const iss = String(params?.issuer ?? ATTESTATION_ISSUER);
  const aud = String(params?.audience ?? ATTESTATION_AUDIENCE);
  const purpose = String(params?.purpose ?? ATTESTATION_PURPOSE);

  let jti;
  if (params?.jti !== undefined) {
    jti = String(params.jti).trim().toLowerCase();
    if (!HEX_64_LOWER_REGEX.test(jti)) {
      throw new Error('INVALID_ATTESTATION_JTI');
    }
  } else {
    const jtiBytes = new Uint8Array(new ArrayBuffer(32));
    crypto.getRandomValues(jtiBytes);
    jti = bytesToHex(jtiBytes);
  }

  const privateKeyPem = String(params?.privateKeyPem ?? '').trim();
  if (
    !privateKeyPem.startsWith('-----BEGIN PRIVATE KEY-----') ||
    !privateKeyPem.endsWith('-----END PRIVATE KEY-----')
  ) {
    throw new Error('INVALID_ATTESTATION_PKCS8_PEM');
  }

  const pkcs8Bytes = pemToDerBytes(privateKeyPem);
  const privateKey = await crypto.subtle.importKey(
    'pkcs8',
    pkcs8Bytes,
    { name: 'Ed25519' },
    false,
    ['sign']
  );

  const payloadJson = serializeCanonicalMembershipAttestationPayload({
    v: params?.version ?? ATTESTATION_TOKEN_VERSION,
    typ: params?.type ?? ATTESTATION_TOKEN_TYPE,
    kid,
    iss,
    aud,
    purpose,
    sub,
    ch,
    ownerBypass: Boolean(params?.ownerBypass),
    iat,
    exp,
    jti,
  });

  const payloadB64Url = bytesToBase64Url(new TextEncoder().encode(payloadJson));
  const signingInput = new TextEncoder().encode(payloadB64Url);
  const sigBuf = await crypto.subtle.sign('Ed25519', privateKey, signingInput);
  const sigBytes = new Uint8Array(sigBuf);
  if (sigBytes.byteLength !== 64) {
    throw new Error('INVALID_ED25519_SIGNATURE_LENGTH');
  }

  return {
    attestationToken: `${payloadB64Url}.${bytesToBase64Url(sigBytes)}`,
    payload: JSON.parse(payloadJson),
  };
}

/**
 * Verifies a detached Ed25519 Channel Membership Attestation (`<payloadB64Url>.<sigB64Url>`)
 * using only public keys configured in KV (`publicKeyMap`). Fails closed on any mismatch or invalidity.
 */
export async function verifyMembershipAttestationEd25519(params) {
  const {
    attestationToken,
    publicKeyMap,
    expectedTelegramId,
    nowSec,
    requiredChannel = ATTESTATION_REQUIRED_CHANNEL,
    expectedIssuer = ATTESTATION_ISSUER,
    expectedAudience = ATTESTATION_AUDIENCE,
    expectedPurpose = ATTESTATION_PURPOSE,
    maxTtlSeconds = ATTESTATION_MAX_TTL_SECONDS,
    maxFutureSkewSeconds = ATTESTATION_CLOCK_SKEW_SECONDS,
  } = params ?? {};

  if (typeof attestationToken !== 'string' || !attestationToken.trim()) {
    return {
      ok: false,
      code: 'CHANNEL_MEMBERSHIP_REQUIRED',
      reason: 'MISSING_MEMBERSHIP_ATTESTATION',
    };
  }

  const trimmedToken = attestationToken.trim();
  if (trimmedToken.length > 4096) {
    return {
      ok: false,
      code: 'CHANNEL_MEMBERSHIP_REQUIRED',
      reason: 'ATTESTATION_TOO_LARGE',
    };
  }

  const parts = trimmedToken.split('.');
  if (parts.length !== 2 || !parts[0] || !parts[1]) {
    return {
      ok: false,
      code: 'CHANNEL_MEMBERSHIP_REQUIRED',
      reason: 'INVALID_ATTESTATION_FORMAT',
    };
  }

  const [payloadB64Url, sigB64Url] = parts;
  const payloadBytes = base64UrlToBytes(payloadB64Url);
  const sigBytes = base64UrlToBytes(sigB64Url);
  if (!payloadBytes || !sigBytes || sigBytes.byteLength !== 64) {
    return {
      ok: false,
      code: 'CHANNEL_MEMBERSHIP_REQUIRED',
      reason: 'INVALID_ATTESTATION_ENCODING',
    };
  }

  let payload;
  try {
    payload = JSON.parse(new TextDecoder().decode(payloadBytes));
  } catch {
    return {
      ok: false,
      code: 'CHANNEL_MEMBERSHIP_REQUIRED',
      reason: 'INVALID_ATTESTATION_JSON',
    };
  }

  if (
    !payload ||
    typeof payload !== 'object' ||
    Array.isArray(payload) ||
    payload.v !== ATTESTATION_TOKEN_VERSION ||
    payload.typ !== ATTESTATION_TOKEN_TYPE ||
    typeof payload.kid !== 'string' ||
    !ATTESTATION_KID_REGEX.test(payload.kid) ||
    typeof payload.iss !== 'string' ||
    typeof payload.aud !== 'string' ||
    typeof payload.purpose !== 'string' ||
    typeof payload.sub !== 'string' ||
    !TELEGRAM_ID_REGEX.test(payload.sub) ||
    typeof payload.ch !== 'string' ||
    typeof payload.ownerBypass !== 'boolean' ||
    !Number.isInteger(payload.iat) ||
    payload.iat <= 0 ||
    !Number.isInteger(payload.exp) ||
    payload.exp <= 0 ||
    typeof payload.jti !== 'string' ||
    !HEX_64_LOWER_REGEX.test(payload.jti)
  ) {
    return {
      ok: false,
      code: 'CHANNEL_MEMBERSHIP_REQUIRED',
      reason: 'INVALID_ATTESTATION_SCHEMA',
    };
  }

  const publicKeyPem =
    publicKeyMap && typeof publicKeyMap === 'object' ? publicKeyMap[payload.kid] : undefined;
  if (typeof publicKeyPem !== 'string' || !publicKeyPem.trim()) {
    return {
      ok: false,
      code: 'CHANNEL_MEMBERSHIP_REQUIRED',
      reason: 'UNKNOWN_ATTESTATION_KEY_ID',
    };
  }

  const keyValidation = await validateEd25519SpkiPublicKeyPem(publicKeyPem);
  if (!keyValidation.ok) {
    return {
      ok: false,
      code: 'SERVER_UNAVAILABLE',
      reason: keyValidation.reason,
    };
  }

  let publicKey;
  try {
    const spkiBytes = pemToDerBytes(keyValidation.normalizedPem);
    publicKey = await crypto.subtle.importKey(
      'spki',
      spkiBytes,
      { name: 'Ed25519' },
      false,
      ['verify']
    );
  } catch {
    return {
      ok: false,
      code: 'SERVER_UNAVAILABLE',
      reason: 'INVALID_ATTESTATION_PUBLIC_KEY',
    };
  }

  const signingInput = new TextEncoder().encode(payloadB64Url);
  const sigValid = await crypto.subtle.verify('Ed25519', publicKey, sigBytes, signingInput);
  if (!sigValid) {
    return {
      ok: false,
      code: 'CHANNEL_MEMBERSHIP_REQUIRED',
      reason: 'INVALID_ATTESTATION_SIGNATURE',
    };
  }

  if (!constantTimeEqualAscii(payload.iss, expectedIssuer)) {
    return {
      ok: false,
      code: 'CHANNEL_MEMBERSHIP_REQUIRED',
      reason: 'ATTESTATION_ISSUER_MISMATCH',
    };
  }

  if (!constantTimeEqualAscii(payload.aud, expectedAudience)) {
    return {
      ok: false,
      code: 'CHANNEL_MEMBERSHIP_REQUIRED',
      reason: 'ATTESTATION_AUDIENCE_MISMATCH',
    };
  }

  if (!constantTimeEqualAscii(payload.purpose, expectedPurpose)) {
    return {
      ok: false,
      code: 'CHANNEL_MEMBERSHIP_REQUIRED',
      reason: 'ATTESTATION_PURPOSE_MISMATCH',
    };
  }

  if (!constantTimeEqualAscii(payload.ch, requiredChannel)) {
    return {
      ok: false,
      code: 'CHANNEL_MEMBERSHIP_REQUIRED',
      reason: 'ATTESTATION_CHANNEL_MISMATCH',
    };
  }

  const normalizedExpectedSub = String(expectedTelegramId ?? '').trim();
  if (!TELEGRAM_ID_REGEX.test(normalizedExpectedSub) || !constantTimeEqualAscii(payload.sub, normalizedExpectedSub)) {
    return {
      ok: false,
      code: 'CHANNEL_MEMBERSHIP_REQUIRED',
      reason: 'ATTESTATION_SUBJECT_MISMATCH',
    };
  }

  const ttl = payload.exp - payload.iat;
  if (ttl <= 0 || ttl > maxTtlSeconds) {
    return {
      ok: false,
      code: 'CHANNEL_MEMBERSHIP_REQUIRED',
      reason: 'ATTESTATION_TTL_EXCEEDS_MAX',
    };
  }

  if (payload.iat > nowSec + maxFutureSkewSeconds) {
    return {
      ok: false,
      code: 'CHANNEL_MEMBERSHIP_REQUIRED',
      reason: 'ATTESTATION_FUTURE_DATED',
    };
  }

  if (nowSec >= payload.exp) {
    return {
      ok: false,
      code: 'CHANNEL_MEMBERSHIP_REQUIRED',
      reason: 'ATTESTATION_EXPIRED',
    };
  }

  return {
    ok: true,
    payload,
  };
}
