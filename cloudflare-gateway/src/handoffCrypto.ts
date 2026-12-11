/**
 * EDGE LICENSE CENTER by AMIRBTC — Phase 1.7.1 Step 1.2.9
 * Cloudflare Gateway Handoff Token Cryptography (`cloudflare-gateway/src/handoffCrypto.ts`)
 *
 * Strictly Web-Platform / Cloudflare Workers V8 compatible:
 * - Zero Node.js `Buffer` dependency (uses `Uint8Array`, `DataView`, `crypto.subtle`).
 * - Byte-for-byte compatible with `tgcloud/lib/trialCrypto.js`:
 *   - 48-byte raw binary layout encoded as 64-character Base64URL (unpadded):
 *       Byte 0:       `ver_kid` = `((1 & 0x0f) << 4) | (kid & 0x0f)`
 *       Bytes 1..4:   `exp` (`uint32` Big-Endian Unix seconds)
 *       Bytes 5..11:  `attempt_id` (7 bytes / 56 bits CSPRNG)
 *       Bytes 12..31: `fp160` (20 bytes / 160 bits = SHA-256(canonical_P256_SPKI_DER)[0..19])
 *       Bytes 32..47: `tag128` (16 bytes / 128 bits = HMAC-SHA256(key_32B, bytes[0..31])[0..15])
 * - Enforces strictly 32 decoded bytes (256 bits) for every configured HMAC key.
 * - Fails closed on any missing, malformed, or out-of-range signing configuration.
 */

import type { WorkerEnv } from './types';
import { GatewayHttpError } from './validation';

export const HANDOFF_TOKEN_VERSION = 1;
export const HANDOFF_TOKEN_BYTE_LENGTH = 48;
export const HANDOFF_TOKEN_CHAR_LENGTH = 64;
export const HANDOFF_HMAC_KEY_BYTE_LENGTH = 32; // Strictly 256 bits (32 decoded bytes)
export const HANDOFF_MIN_TTL_SECONDS = 60;
export const HANDOFF_DEFAULT_TTL_SECONDS = 300;
export const HANDOFF_MAX_TTL_SECONDS = 300;
export const HANDOFF_CLOCK_SKEW_TOLERANCE_SECONDS = 60;

/**
 * Exact RFC 5480 DER SubjectPublicKeyInfo (SPKI) envelope for uncompressed ECDSA P-256 (secp256r1):
 *   30 59 (SEQUENCE, 89 bytes)
 *     30 13 (AlgorithmIdentifier SEQUENCE, 19 bytes)
 *       06 07 2a 86 48 ce 3d 02 01 (OID 1.2.840.10045.2.1 id-ecPublicKey)
 *       06 08 2a 86 48 ce 3d 03 01 07 (OID 1.2.840.10045.3.1.7 prime256v1)
 *     03 42 00 (BIT STRING, 66 bytes, 0 unused bits)
 *       04 (Uncompressed EC point indicator, followed by 32B X || 32B Y)
 * Total exact length = 27 + 64 = 91 bytes.
 */
export const ECDSA_P256_SPKI_BYTE_LENGTH = 91;
export const ECDSA_P256_SPKI_DER_PREFIX = new Uint8Array([
  0x30, 0x59, 0x30, 0x13, 0x06, 0x07, 0x2a, 0x86,
  0x48, 0xce, 0x3d, 0x02, 0x01, 0x06, 0x08, 0x2a,
  0x86, 0x48, 0xce, 0x3d, 0x03, 0x01, 0x07, 0x03,
  0x42, 0x00, 0x04,
]);

const BASE64URL_64_REGEX = /^[A-Za-z0-9_-]{64}$/;
const BASE64URL_SEGMENT_REGEX = /^[A-Za-z0-9_-]+$/;
const BASE64URL_43_REGEX = /^[A-Za-z0-9_-]{43}$/;
const HEX_14_REGEX = /^[0-9a-f]{14}$/;
const HEX_40_REGEX = /^[0-9a-f]{40}$/;
const HEX_64_REGEX = /^[0-9a-fA-F]{64}$/;
const KID_SLOT_REGEX = /^(?:[0-9]|1[0-5])$/;

export function bytesToHex(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.byteLength; i += 1) {
    out += bytes[i]!.toString(16).padStart(2, '0');
  }
  return out;
}

export function hexToBytes(hex: string): Uint8Array<ArrayBuffer> {
  const normalized = hex.trim().toLowerCase();
  if (normalized.length === 0 || normalized.length % 2 !== 0 || !/^[0-9a-f]+$/.test(normalized)) {
    throw new Error('INVALID_HEX_STRING');
  }
  const buffer = new ArrayBuffer(normalized.length / 2);
  const bytes = new Uint8Array(buffer);
  for (let i = 0; i < bytes.byteLength; i += 1) {
    bytes[i] = Number.parseInt(normalized.slice(i * 2, i * 2 + 2), 16);
  }
  return bytes;
}

export function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.byteLength; i += 1) {
    binary += String.fromCharCode(bytes[i]!);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

export function base64UrlToBytes(b64url: string): Uint8Array<ArrayBuffer> | null {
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

export function constantTimeEqualBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.byteLength !== b.byteLength) {
    return false;
  }
  let diff = 0;
  for (let i = 0; i < a.byteLength; i += 1) {
    diff |= a[i]! ^ b[i]!;
  }
  return diff === 0;
}

/**
 * Verifies that `spkiBytes` is strictly a canonical 91-byte uncompressed RFC 5480
 * ECDSA P-256 SubjectPublicKeyInfo DER structure. Prevents ASN.1/compression
 * malleability attacks that could otherwise alter `SHA-256(SPKI)` (`fp160`)
 * for the same underlying Android Keystore ECDSA P-256 keypair.
 */
export function isCanonicalP256SpkiBytes(spkiBytes: Uint8Array): boolean {
  if (spkiBytes.byteLength !== ECDSA_P256_SPKI_BYTE_LENGTH) {
    return false;
  }
  for (let i = 0; i < ECDSA_P256_SPKI_DER_PREFIX.byteLength; i += 1) {
    if (spkiBytes[i] !== ECDSA_P256_SPKI_DER_PREFIX[i]) {
      return false;
    }
  }
  return true;
}

/**
 * Computes the canonical 160-bit device fingerprint (`fp160`, 40 lowercase hex chars)
 * as the first 20 bytes of `SHA-256(canonical_SPKI_DER)`.
 */
export async function computeDeviceFp160Hex(spkiBytes: Uint8Array<ArrayBuffer>): Promise<string> {
  if (!isCanonicalP256SpkiBytes(spkiBytes)) {
    throw new Error('INVALID_CANONICAL_P256_SPKI');
  }
  const digest = await crypto.subtle.digest('SHA-256', spkiBytes);
  return bytesToHex(new Uint8Array(digest).subarray(0, 20));
}

/**
 * Decodes and strictly enforces 32 bytes (256 bits) of HMAC key material.
 * Matches `tgcloud/lib/trialCrypto.js#normalizeSecretKeyBytes` identically.
 */
export function normalizeHmacKey256Bits(rawKey: unknown): Uint8Array<ArrayBuffer> {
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
    const buf = new ArrayBuffer(encoded.byteLength);
    const copy = new Uint8Array(buf);
    copy.set(encoded);
    return copy;
  }
  throw new Error('INVALID_HANDOFF_KEY');
}

async function computeHmacSha256Tag128(
  secretBytes: Uint8Array<ArrayBuffer>,
  messageBytes: Uint8Array<ArrayBuffer>
): Promise<Uint8Array> {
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

export interface ResolvedHandoffSigningConfig {
  activeKid: number;
  activeSecretBytes: Uint8Array<ArrayBuffer>;
  ttlSeconds: number;
}

/**
 * Resolves and strictly validates Cloudflare Worker runtime handoff signing secrets.
 * Fails closed (503 `HANDOFF_SIGNING_UNAVAILABLE`) on any missing, invalid, or non-256-bit key,
 * invalid `kid`, or missing active slot. Never exposes key material in errors.
 */
export function resolveHandoffSigningConfig(env: WorkerEnv): ResolvedHandoffSigningConfig {
  const rawKeysJson = env.HANDOFF_HMAC_KEYS_JSON?.trim();
  const rawActiveKid = env.HANDOFF_ACTIVE_KID?.trim();

  if (!rawKeysJson || !rawActiveKid) {
    throw new GatewayHttpError(
      503,
      'HANDOFF_SIGNING_UNAVAILABLE',
      'Handoff token signing keys are not configured.'
    );
  }

  if (!KID_SLOT_REGEX.test(rawActiveKid)) {
    throw new GatewayHttpError(
      503,
      'HANDOFF_SIGNING_UNAVAILABLE',
      'Configured handoff signing key ID is invalid.'
    );
  }

  let parsedMap: unknown;
  try {
    parsedMap = JSON.parse(rawKeysJson);
  } catch {
    throw new GatewayHttpError(
      503,
      'HANDOFF_SIGNING_UNAVAILABLE',
      'Configured handoff signing key map is malformed.'
    );
  }

  if (!parsedMap || typeof parsedMap !== 'object' || Array.isArray(parsedMap)) {
    throw new GatewayHttpError(
      503,
      'HANDOFF_SIGNING_UNAVAILABLE',
      'Configured handoff signing key map must be a JSON object.'
    );
  }

  const entries = Object.entries(parsedMap as Record<string, unknown>);
  if (entries.length === 0 || entries.length > 16) {
    throw new GatewayHttpError(
      503,
      'HANDOFF_SIGNING_UNAVAILABLE',
      'Configured handoff signing key map has an invalid slot count.'
    );
  }

  const validatedKeys = new Map<string, Uint8Array<ArrayBuffer>>();
  for (const [slot, rawSecret] of entries) {
    if (!KID_SLOT_REGEX.test(slot)) {
      throw new GatewayHttpError(
        503,
        'HANDOFF_SIGNING_UNAVAILABLE',
        'Configured handoff signing key map contains an unsupported key ID slot.'
      );
    }
    try {
      validatedKeys.set(slot, normalizeHmacKey256Bits(rawSecret));
    } catch {
      throw new GatewayHttpError(
        503,
        'HANDOFF_SIGNING_UNAVAILABLE',
        'Configured handoff signing key failed 256-bit strength validation.'
      );
    }
  }

  const activeSecretBytes = validatedKeys.get(rawActiveKid);
  if (!activeSecretBytes) {
    throw new GatewayHttpError(
      503,
      'HANDOFF_SIGNING_UNAVAILABLE',
      'Active handoff key ID is not present in the configured signing key map.'
    );
  }

  let ttlSeconds = HANDOFF_DEFAULT_TTL_SECONDS;
  if (env.HANDOFF_TOKEN_TTL_SECONDS !== undefined && env.HANDOFF_TOKEN_TTL_SECONDS.trim() !== '') {
    const rawTtl = env.HANDOFF_TOKEN_TTL_SECONDS.trim();
    if (!/^\d+$/.test(rawTtl)) {
      throw new GatewayHttpError(
        503,
        'HANDOFF_SIGNING_UNAVAILABLE',
        'Configured handoff token TTL is invalid.'
      );
    }
    const parsedTtl = Number.parseInt(rawTtl, 10);
    if (
      !Number.isInteger(parsedTtl) ||
      parsedTtl < HANDOFF_MIN_TTL_SECONDS ||
      parsedTtl > HANDOFF_MAX_TTL_SECONDS
    ) {
      throw new GatewayHttpError(
        503,
        'HANDOFF_SIGNING_UNAVAILABLE',
        'Configured handoff token TTL is outside allowed bounds (60..300 seconds).'
      );
    }
    ttlSeconds = parsedTtl;
  }

  return {
    activeKid: Number.parseInt(rawActiveKid, 10),
    activeSecretBytes,
    ttlSeconds,
  };
}

export interface IssuedHandoffToken {
  token: string;
  version: number;
  kid: number;
  exp: number;
  attemptIdHex: string;
  fp160Hex: string;
}

/**
 * Issues a 48-byte (64-character Base64URL) HMAC-SHA256-128 compact handoff token:
 *   Byte 0:       `ver_kid` = `((1 & 0x0f) << 4) | (kid & 0x0f)`
 *   Bytes 1..4:   `exp` (`uint32` Big-Endian Unix seconds)
 *   Bytes 5..11:  `attempt_id` (7 bytes / 56 bits)
 *   Bytes 12..31: `fp160` (20 bytes / 160 bits)
 *   Bytes 32..47: `tag128` (16 bytes / 128 bits HMAC-SHA256 truncated)
 */
export async function issueCompactHandoffToken(params: {
  kid: number;
  exp: number;
  fp160Hex: string;
  secretKey: string | Uint8Array;
  attemptIdHex?: string;
}): Promise<IssuedHandoffToken> {
  if (!Number.isInteger(params.kid) || params.kid < 0 || params.kid > 15) {
    throw new Error('INVALID_HANDOFF_KID');
  }
  if (!Number.isInteger(params.exp) || params.exp <= 0 || params.exp > 0xffffffff) {
    throw new Error('INVALID_HANDOFF_EXP');
  }

  const fp160Hex = params.fp160Hex.trim().toLowerCase();
  if (!HEX_40_REGEX.test(fp160Hex)) {
    throw new Error('INVALID_FP160_HEX');
  }

  let attemptBytes: Uint8Array<ArrayBuffer>;
  if (params.attemptIdHex !== undefined) {
    const normalizedAttempt = params.attemptIdHex.trim().toLowerCase();
    if (!HEX_14_REGEX.test(normalizedAttempt)) {
      throw new Error('INVALID_ATTEMPT_ID_HEX');
    }
    attemptBytes = hexToBytes(normalizedAttempt);
  } else {
    attemptBytes = new Uint8Array(new ArrayBuffer(7));
    crypto.getRandomValues(attemptBytes);
  }

  const fpBytes = hexToBytes(fp160Hex);
  const secretBytes = normalizeHmacKey256Bits(params.secretKey);

  const tokenBuffer = new ArrayBuffer(HANDOFF_TOKEN_BYTE_LENGTH);
  const tokenBytes = new Uint8Array(tokenBuffer);
  const view = new DataView(tokenBuffer);

  tokenBytes[0] = ((HANDOFF_TOKEN_VERSION & 0x0f) << 4) | (params.kid & 0x0f);
  view.setUint32(1, params.exp, false); // Big-Endian uint32
  tokenBytes.set(attemptBytes, 5);
  tokenBytes.set(fpBytes, 12);

  const payloadBuf = new ArrayBuffer(32);
  const payloadBytes = new Uint8Array(payloadBuf);
  payloadBytes.set(tokenBytes.subarray(0, 32));

  const tag128 = await computeHmacSha256Tag128(secretBytes, payloadBytes);
  tokenBytes.set(tag128, 32);

  const token = bytesToBase64Url(tokenBytes);
  if (!BASE64URL_64_REGEX.test(token)) {
    throw new Error('INVALID_ENCODED_HANDOFF_TOKEN');
  }

  return {
    token,
    version: HANDOFF_TOKEN_VERSION,
    kid: params.kid,
    exp: params.exp,
    attemptIdHex: bytesToHex(attemptBytes),
    fp160Hex,
  };
}
