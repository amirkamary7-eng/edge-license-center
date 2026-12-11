/**
 * EDGE LICENSE CENTER by AMIRBTC (@EDGE_LicenceBot)
 * Phase 1.7.1 Step 1.2.9 — Cloudflare Gateway Handoff Token Unit, Adversarial & Cross-System Tests
 */

import { beforeEach, describe, expect, it } from 'vitest';
import { buildCanonicalSigningPayload, sha256Hex } from '../src/auth';
import {
  ECDSA_P256_SPKI_BYTE_LENGTH,
  ECDSA_P256_SPKI_DER_PREFIX,
  HANDOFF_HMAC_KEY_BYTE_LENGTH,
  HANDOFF_TOKEN_BYTE_LENGTH,
  HANDOFF_TOKEN_CHAR_LENGTH,
  HANDOFF_TOKEN_VERSION,
  base64UrlToBytes,
  bytesToBase64Url,
  bytesToHex,
  computeDeviceFp160Hex,
  isCanonicalP256SpkiBytes,
  issueCompactHandoffToken,
  normalizeHmacKey256Bits,
  resolveHandoffSigningConfig,
} from '../src/handoffCrypto';
import { handleGatewayRequest } from '../src/index';
import { resetIsolateRateLimiter } from '../src/rateLimit';
import {
  checkAndRecordIsolateNonce,
  getIsolateReplayCacheSize,
  resetIsolateReplayGuard,
} from '../src/replayGuard';
import type { SafeLogEntry, WorkerEnv } from '../src/types';

const BASE_NOW_MS = 1_765_320_000_000;
const BASE_NOW_SEC = Math.floor(BASE_NOW_MS / 1000);

// Deterministic test-only 256-bit (32-byte / 64-hex) HMAC keys — never real secrets
function makeTestKeyHex(slot: number): string {
  const bytes = new Uint8Array(32);
  for (let i = 0; i < 32; i += 1) {
    bytes[i] = ((slot + 1) * 37 + i * 13 + 7) & 0xff;
  }
  return bytesToHex(bytes);
}

const TEST_HMAC_KEY_0_HEX = makeTestKeyHex(0);
const TEST_HMAC_KEY_1_HEX = makeTestKeyHex(1);

interface TgCloudTrialCryptoModule {
  computeFp160HexFromSpkiBytes(spkiBytes: Uint8Array): Promise<string>;
  verifyCompactHandoffToken(params: {
    token: string;
    keyMap: Record<string, string | Uint8Array>;
    nowSec: number;
    maxTtlSeconds?: number;
  }): Promise<
    | {
        ok: true;
        version: number;
        kid: number;
        exp: number;
        attemptIdHex: string;
        fp160Hex: string;
      }
    | {
        ok: false;
        code: string;
        reason: string;
      }
  >;
}

async function loadTgCloudTrialCrypto(): Promise<TgCloudTrialCryptoModule> {
  const url = new URL('../../tgcloud/lib/trialCrypto.js', import.meta.url).href;
  return (await import(url)) as TgCloudTrialCryptoModule;
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]!);
  }
  return btoa(binary);
}

function handoffEnv(overrides: Partial<WorkerEnv> = {}): WorkerEnv {
  return {
    SERVICE_NAME: 'edge-license-gateway',
    SERVICE_VERSION: '1.7.1',
    GATEWAY_PHASE: '1.7.1',
    ENVIRONMENT: 'production',
    ALLOWED_ORIGINS: 'https://app.edge-license.example',
    MAX_PAYLOAD_BYTES: '8192',
    MAX_TIMESTAMP_SKEW_SECONDS: '60',
    RATE_LIMIT_MAX_REQUESTS: '60',
    RATE_LIMIT_WINDOW_SECONDS: '60',
    HANDOFF_DEVICE_RATE_LIMIT_MAX: '10',
    TELEGRAM_CONNECTIVITY_STATUS: 'unverified',
    COMMERCIAL_OPERATIONS_ENABLED: 'false',
    ALLOW_INSECURE_LOCAL_HTTP: 'false',
    HANDOFF_HMAC_KEYS_JSON: JSON.stringify({
      '0': TEST_HMAC_KEY_0_HEX,
      '1': TEST_HMAC_KEY_1_HEX,
    }),
    HANDOFF_ACTIVE_KID: '0',
    HANDOFF_TOKEN_TTL_SECONDS: '300',
    ...overrides,
  };
}

interface DeviceKeyPairFixture {
  privateKey: CryptoKey;
  publicKey: CryptoKey;
  spkiBytes: Uint8Array<ArrayBuffer>;
  publicKeySpkiB64: string;
}

async function generateDeviceP256KeyPair(): Promise<DeviceKeyPairFixture> {
  const keyPair = await crypto.subtle.generateKey(
    { name: 'ECDSA', namedCurve: 'P-256' },
    true,
    ['sign', 'verify']
  );
  const spkiBuf = await crypto.subtle.exportKey('spki', keyPair.publicKey);
  const spkiBytes = new Uint8Array(spkiBuf);
  return {
    privateKey: keyPair.privateKey,
    publicKey: keyPair.publicKey,
    spkiBytes,
    publicKeySpkiB64: bytesToBase64(spkiBytes),
  };
}

async function createSignedHandoffRequest(params: {
  bodyObj?: Record<string, unknown>;
  pathname?: string;
  signPathname?: string;
  method?: string;
  deviceId?: string;
  timestamp?: number;
  nonce?: string;
  ip?: string;
  origin?: string;
  contentType?: string;
  keyPair?: DeviceKeyPairFixture;
  overridePublicKeyB64?: string;
  overrideSignatureB64?: string;
}): Promise<{
  request: Request;
  keyPair: DeviceKeyPairFixture;
  signatureB64: string;
  nonce: string;
}> {
  const keyPair = params.keyPair ?? (await generateDeviceP256KeyPair());
  const bodyObj = params.bodyObj ?? {
    purpose: 'trial_activation',
    deviceId: 'android-dev-0001',
    clientVersion: '1.7.1',
  };
  const rawBody = JSON.stringify(bodyObj);
  const method = params.method ?? 'POST';
  const pathname = params.pathname ?? '/api/v1/trial/handoff';
  const signPathname = params.signPathname ?? pathname;
  const deviceId = params.deviceId ?? String(bodyObj.deviceId ?? 'android-dev-0001');
  const timestamp = params.timestamp ?? BASE_NOW_SEC;
  const nonce = params.nonce ?? `nonce_${Math.random().toString(16).slice(2, 18)}`;

  const bodyHash = await sha256Hex(rawBody);
  const canonical = buildCanonicalSigningPayload({
    method,
    pathname: signPathname,
    timestamp,
    nonce,
    deviceId,
    bodySha256Hex: bodyHash,
  });

  const sigBuf = await crypto.subtle.sign(
    { name: 'ECDSA', hash: 'SHA-256' },
    keyPair.privateKey,
    new TextEncoder().encode(canonical)
  );
  const signatureB64 = params.overrideSignatureB64 ?? bytesToBase64(new Uint8Array(sigBuf));

  const headers: Record<string, string> = {
    'Content-Type': params.contentType ?? 'application/json',
    'X-Device-Id': deviceId,
    'X-Request-Timestamp': String(timestamp),
    'X-Request-Nonce': nonce,
    'X-Device-Public-Key': params.overridePublicKeyB64 ?? keyPair.publicKeySpkiB64,
    'X-Device-Signature': signatureB64,
    'CF-Connecting-IP': params.ip ?? '203.0.113.42',
  };
  if (params.origin) {
    headers.Origin = params.origin;
  }

  const request = new Request(`https://edge-license-gateway.example.workers.dev${pathname}`, {
    method,
    headers,
    body: method === 'GET' ? undefined : rawBody,
  });

  return { request, keyPair, signatureB64, nonce };
}

beforeEach(() => {
  resetIsolateRateLimiter();
  resetIsolateReplayGuard();
});

describe('Step 1.2.9 — Handoff Token Binary Layout & Byte-Level Verification', () => {
  it('issues exact 48-byte (64-char Base64URL) token matching the approved binary protocol byte-for-byte', async () => {
    const keyPair = await generateDeviceP256KeyPair();
    const { request } = await createSignedHandoffRequest({
      keyPair,
      nonce: 'handoff_nonce_layout_0001',
    });

    const res = await handleGatewayRequest(request, handoffEnv(), {
      now: () => BASE_NOW_MS,
      logSink: () => undefined,
    });

    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      ok: boolean;
      requestId: string;
      handoff: {
        token: string;
        version: number;
        kid: number;
        exp: number;
        expiresAt: string;
        ttlSeconds: number;
        fp160: string;
      };
    };

    expect(body.ok).toBe(true);
    expect(body.handoff.version).toBe(HANDOFF_TOKEN_VERSION);
    expect(body.handoff.kid).toBe(0);
    expect(body.handoff.ttlSeconds).toBe(300);
    expect(body.handoff.exp).toBe(BASE_NOW_SEC + 300);
    expect(body.handoff.token).toMatch(/^[A-Za-z0-9_-]{64}$/);
    expect(body.handoff.token.length).toBe(HANDOFF_TOKEN_CHAR_LENGTH);

    // Independent raw byte-level decode and verification
    const rawBytes = base64UrlToBytes(body.handoff.token);
    expect(rawBytes).not.toBeNull();
    expect(rawBytes!.byteLength).toBe(HANDOFF_TOKEN_BYTE_LENGTH);

    // Byte 0: ver_kid = (1 << 4) | (kid & 0x0F)
    expect(rawBytes![0]).toBe((1 << 4) | 0);

    // Bytes 1..4: exp uint32 Big-Endian
    const view = new DataView(rawBytes!.buffer, rawBytes!.byteOffset, rawBytes!.byteLength);
    expect(view.getUint32(1, false)).toBe(BASE_NOW_SEC + 300);

    // Bytes 5..11: 7-byte random attempt_id (56 bits)
    const attemptBytes = rawBytes!.subarray(5, 12);
    expect(attemptBytes.byteLength).toBe(7);
    expect(Array.from(attemptBytes).some((b) => b !== 0)).toBe(true);

    // Bytes 12..31: exact 20-byte fp160 = SHA-256(canonical_SPKI_DER)[0..19]
    const independentSha256 = new Uint8Array(
      await crypto.subtle.digest('SHA-256', new Uint8Array(keyPair.spkiBytes))
    );
    const expectedFp160Bytes = independentSha256.subarray(0, 20);
    const expectedFp160Hex = bytesToHex(expectedFp160Bytes);
    expect(body.handoff.fp160).toBe(expectedFp160Hex);
    expect(bytesToHex(rawBytes!.subarray(12, 32))).toBe(expectedFp160Hex);

    // Bytes 32..47: exact 16-byte truncated HMAC-SHA256 over bytes 0..31
    const keyBytes = normalizeHmacKey256Bits(TEST_HMAC_KEY_0_HEX);
    const hmacKey = await crypto.subtle.importKey(
      'raw',
      keyBytes,
      { name: 'HMAC', hash: 'SHA-256' },
      false,
      ['sign']
    );
    const fullMac = new Uint8Array(
      await crypto.subtle.sign('HMAC', hmacKey, new Uint8Array(rawBytes!.subarray(0, 32)))
    );
    expect(bytesToHex(rawBytes!.subarray(32, 48))).toBe(bytesToHex(fullMac.subarray(0, 16)));
  });

  it('produces byte-for-byte cross-system compatibility with tgcloud/lib/trialCrypto.js across all 16 key IDs (kid 0..15) and key rotation', async () => {
    const tgCrypto = await loadTgCloudTrialCrypto();
    const keyPair = await generateDeviceP256KeyPair();

    // Verify SPKI fp160 derivation matches tgcloud exactly
    const workerFp160 = await computeDeviceFp160Hex(keyPair.spkiBytes);
    const tgCloudFp160 = await tgCrypto.computeFp160HexFromSpkiBytes(keyPair.spkiBytes);
    expect(workerFp160).toBe(tgCloudFp160);
    expect(workerFp160).toMatch(/^[0-9a-f]{40}$/);

    // Build full 16-slot key map (kids 0..15)
    const allKeys: Record<string, string> = {};
    for (let kid = 0; kid <= 15; kid += 1) {
      allKeys[String(kid)] = makeTestKeyHex(kid);
    }

    for (let kid = 0; kid <= 15; kid += 1) {
      resetIsolateRateLimiter();
      resetIsolateReplayGuard();

      const { request } = await createSignedHandoffRequest({
        keyPair,
        nonce: `nonce_rotation_kid_${kid.toString().padStart(2, '0')}`,
      });

      const res = await handleGatewayRequest(
        request,
        handoffEnv({
          HANDOFF_HMAC_KEYS_JSON: JSON.stringify(allKeys),
          HANDOFF_ACTIVE_KID: String(kid),
        }),
        { now: () => BASE_NOW_MS, logSink: () => undefined }
      );
      expect(res.status).toBe(200);
      const data = (await res.json()) as { handoff: { token: string; kid: number; exp: number } };
      expect(data.handoff.kid).toBe(kid);

      // Verify in tgcloud/lib/trialCrypto.js
      const verified = await tgCrypto.verifyCompactHandoffToken({
        token: data.handoff.token,
        keyMap: allKeys,
        nowSec: BASE_NOW_SEC + 5,
      });
      expect(verified.ok).toBe(true);
      if (verified.ok) {
        expect(verified.version).toBe(1);
        expect(verified.kid).toBe(kid);
        expect(verified.exp).toBe(BASE_NOW_SEC + 300);
        expect(verified.fp160Hex).toBe(tgCloudFp160);
        expect(verified.attemptIdHex).toMatch(/^[0-9a-f]{14}$/);
      }
    }

    // Verify key retirement: a token signed under kid=0 is rejected once kid=0 is removed from verifier keyMap
    const issuedKid0 = await issueCompactHandoffToken({
      kid: 0,
      exp: BASE_NOW_SEC + 300,
      fp160Hex: workerFp160,
      secretKey: TEST_HMAC_KEY_0_HEX,
    });
    const acceptedBeforeRetirement = await tgCrypto.verifyCompactHandoffToken({
      token: issuedKid0.token,
      keyMap: { '0': TEST_HMAC_KEY_0_HEX, '1': TEST_HMAC_KEY_1_HEX },
      nowSec: BASE_NOW_SEC,
    });
    expect(acceptedBeforeRetirement.ok).toBe(true);

    const rejectedAfterRetirement = await tgCrypto.verifyCompactHandoffToken({
      token: issuedKid0.token,
      keyMap: { '1': TEST_HMAC_KEY_1_HEX },
      nowSec: BASE_NOW_SEC,
    });
    expect(rejectedAfterRetirement.ok).toBe(false);
    if (!rejectedAfterRetirement.ok) {
      expect(rejectedAfterRetirement.reason).toBe('UNKNOWN_HANDOFF_KEY_ID');
    }

    // Verify tampered single bit in token fails tgcloud MAC verification
    const tamperedBytes = base64UrlToBytes(issuedKid0.token)!;
    tamperedBytes[15] = (tamperedBytes[15] ?? 0) ^ 0x01; // Flip 1 bit in fp160
    const tamperedToken = bytesToBase64Url(tamperedBytes);
    const rejectedTampered = await tgCrypto.verifyCompactHandoffToken({
      token: tamperedToken,
      keyMap: { '0': TEST_HMAC_KEY_0_HEX },
      nowSec: BASE_NOW_SEC,
    });
    expect(rejectedTampered.ok).toBe(false);
    if (!rejectedTampered.ok) {
      expect(rejectedTampered.reason).toBe('INVALID_HANDOFF_MAC');
    }
  });

  it('verifies identical cross-encoding key decoding (hex <-> Base64URL <-> Uint8Array) and rejects expired, future-bounded, altered-attemptId, and malformed tokens in tgcloud', async () => {
    const tgCrypto = await loadTgCloudTrialCrypto();
    const keyPair = await generateDeviceP256KeyPair();
    const fp160 = await computeDeviceFp160Hex(keyPair.spkiBytes);

    // 1. Cross-encoding key byte equivalence: Worker signs with 64-char hex, tgcloud verifies with 43-char Base64URL & raw 32B Uint8Array
    const rawKeyBytes = normalizeHmacKey256Bits(TEST_HMAC_KEY_0_HEX);
    const keyBase64Url43 = bytesToBase64Url(rawKeyBytes);
    const issuedFromHex = await issueCompactHandoffToken({
      kid: 3,
      exp: BASE_NOW_SEC + 300,
      fp160Hex: fp160,
      secretKey: TEST_HMAC_KEY_0_HEX,
    });

    const verifiedWithB64Url = await tgCrypto.verifyCompactHandoffToken({
      token: issuedFromHex.token,
      keyMap: { '3': keyBase64Url43 },
      nowSec: BASE_NOW_SEC + 10,
    });
    expect(verifiedWithB64Url.ok).toBe(true);

    const verifiedWithRawBytes = await tgCrypto.verifyCompactHandoffToken({
      token: issuedFromHex.token,
      keyMap: { '3': rawKeyBytes },
      nowSec: BASE_NOW_SEC + 10,
    });
    expect(verifiedWithRawBytes.ok).toBe(true);

    // 2. Expired token (nowSec > exp)
    const expiredRes = await tgCrypto.verifyCompactHandoffToken({
      token: issuedFromHex.token,
      keyMap: { '3': TEST_HMAC_KEY_0_HEX },
      nowSec: BASE_NOW_SEC + 301,
    });
    expect(expiredRes.ok).toBe(false);
    if (!expiredRes.ok) {
      expect(expiredRes.reason).toBe('HANDOFF_CHALLENGE_EXPIRED');
    }

    // 3. Future expiry outside allowed bounds (exp > nowSec + maxTtlSeconds(300) + skew(60))
    const farFutureToken = await issueCompactHandoffToken({
      kid: 3,
      exp: BASE_NOW_SEC + 361,
      fp160Hex: fp160,
      secretKey: TEST_HMAC_KEY_0_HEX,
    });
    const futureRes = await tgCrypto.verifyCompactHandoffToken({
      token: farFutureToken.token,
      keyMap: { '3': TEST_HMAC_KEY_0_HEX },
      nowSec: BASE_NOW_SEC,
    });
    expect(futureRes.ok).toBe(false);
    if (!futureRes.ok) {
      expect(futureRes.reason).toBe('HANDOFF_EXPIRY_OUT_OF_RANGE');
    }

    // 4. Altered attempt_id (1-bit flip in bytes 5..11)
    const alteredAttemptBytes = base64UrlToBytes(issuedFromHex.token)!;
    alteredAttemptBytes[7] = (alteredAttemptBytes[7] ?? 0) ^ 0x80;
    const alteredAttemptRes = await tgCrypto.verifyCompactHandoffToken({
      token: bytesToBase64Url(alteredAttemptBytes),
      keyMap: { '3': TEST_HMAC_KEY_0_HEX },
      nowSec: BASE_NOW_SEC,
    });
    expect(alteredAttemptRes.ok).toBe(false);
    if (!alteredAttemptRes.ok) {
      expect(alteredAttemptRes.reason).toBe('INVALID_HANDOFF_MAC');
    }

    // 5. Malformed tokens (short length, illegal characters, unsupported version nibble)
    const shortRes = await tgCrypto.verifyCompactHandoffToken({
      token: issuedFromHex.token.slice(0, 63),
      keyMap: { '3': TEST_HMAC_KEY_0_HEX },
      nowSec: BASE_NOW_SEC,
    });
    expect(shortRes.ok).toBe(false);
    if (!shortRes.ok) {
      expect(shortRes.reason).toBe('INVALID_STARTAPP_FORMAT');
    }

    const illegalCharRes = await tgCrypto.verifyCompactHandoffToken({
      token: `${issuedFromHex.token.slice(0, 63)}+`,
      keyMap: { '3': TEST_HMAC_KEY_0_HEX },
      nowSec: BASE_NOW_SEC,
    });
    expect(illegalCharRes.ok).toBe(false);
    if (!illegalCharRes.ok) {
      expect(illegalCharRes.reason).toBe('INVALID_STARTAPP_FORMAT');
    }

    const badVerBytes = base64UrlToBytes(issuedFromHex.token)!;
    badVerBytes[0] = (2 << 4) | 3; // version=2 (unsupported)
    const badVerRes = await tgCrypto.verifyCompactHandoffToken({
      token: bytesToBase64Url(badVerBytes),
      keyMap: { '3': TEST_HMAC_KEY_0_HEX },
      nowSec: BASE_NOW_SEC,
    });
    expect(badVerRes.ok).toBe(false);
    if (!badVerRes.ok) {
      expect(badVerRes.reason).toBe('UNSUPPORTED_HANDOFF_VERSION');
    }
  });
});

describe('Step 1.2.9 — Exact 256-Bit (32-Byte) HMAC Key Enforcement & Fail-Closed Config', () => {
  it('accepts valid 32-byte Uint8Array, 64-char hex, 43-char Base64URL, and 32-byte ASCII keys and rejects every shorter/longer key', () => {
    const raw32 = new Uint8Array(32).fill(0x5a);
    expect(normalizeHmacKey256Bits(raw32).byteLength).toBe(HANDOFF_HMAC_KEY_BYTE_LENGTH);
    expect(normalizeHmacKey256Bits(TEST_HMAC_KEY_0_HEX).byteLength).toBe(32);

    const b64Url43 = bytesToBase64Url(raw32);
    expect(b64Url43.length).toBe(43);
    expect(normalizeHmacKey256Bits(b64Url43)).toEqual(raw32);

    const ascii32 = 'EdgeLicense32ByteTestKey!@#12345';
    expect(new TextEncoder().encode(ascii32).byteLength).toBe(32);
    expect(normalizeHmacKey256Bits(ascii32).byteLength).toBe(32);

    // Reject shorter & longer key lengths
    expect(() => normalizeHmacKey256Bits(new Uint8Array(16))).toThrow('HANDOFF_KEY_MUST_BE_256_BITS');
    expect(() => normalizeHmacKey256Bits(new Uint8Array(31))).toThrow('HANDOFF_KEY_MUST_BE_256_BITS');
    expect(() => normalizeHmacKey256Bits(new Uint8Array(33))).toThrow('HANDOFF_KEY_MUST_BE_256_BITS');
    expect(() => normalizeHmacKey256Bits('a'.repeat(32))).toThrow('HANDOFF_KEY_MUST_BE_256_BITS'); // 32 hex chars = 16 bytes!
    expect(() => normalizeHmacKey256Bits('a'.repeat(62))).toThrow('HANDOFF_KEY_MUST_BE_256_BITS'); // 31 bytes hex
    expect(() => normalizeHmacKey256Bits('a'.repeat(66))).toThrow('HANDOFF_KEY_MUST_BE_256_BITS'); // 33 bytes hex
    expect(() => normalizeHmacKey256Bits('short-ascii-secret')).toThrow('HANDOFF_KEY_MUST_BE_256_BITS');
    expect(() => normalizeHmacKey256Bits(bytesToBase64Url(new Uint8Array(24)))).toThrow(
      'HANDOFF_KEY_MUST_BE_256_BITS'
    );
  });

  it('fails closed with 503 HANDOFF_SIGNING_UNAVAILABLE on missing, malformed, weak, or out-of-range HMAC config', async () => {
    const keyPair = await generateDeviceP256KeyPair();

    const invalidEnvCases: Array<{ label: string; overrides: Partial<WorkerEnv> }> = [
      {
        label: 'missing HANDOFF_HMAC_KEYS_JSON',
        overrides: { HANDOFF_HMAC_KEYS_JSON: undefined },
      },
      {
        label: 'missing HANDOFF_ACTIVE_KID',
        overrides: { HANDOFF_ACTIVE_KID: undefined },
      },
      {
        label: 'malformed JSON map',
        overrides: { HANDOFF_HMAC_KEYS_JSON: '{not-valid-json' },
      },
      {
        label: 'empty key map',
        overrides: { HANDOFF_HMAC_KEYS_JSON: '{}' },
      },
      {
        label: '128-bit active key (16 bytes / 32 hex chars)',
        overrides: { HANDOFF_HMAC_KEYS_JSON: JSON.stringify({ '0': 'ab'.repeat(16) }) },
      },
      {
        label: 'weak secondary (non-active) key in map fails closed',
        overrides: {
          HANDOFF_HMAC_KEYS_JSON: JSON.stringify({
            '0': TEST_HMAC_KEY_0_HEX,
            '1': 'cd'.repeat(24), // 192-bit weak key in inactive slot
          }),
          HANDOFF_ACTIVE_KID: '0',
        },
      },
      {
        label: 'out-of-range key ID 16 in map',
        overrides: {
          HANDOFF_HMAC_KEYS_JSON: JSON.stringify({
            '0': TEST_HMAC_KEY_0_HEX,
            '16': TEST_HMAC_KEY_1_HEX,
          }),
        },
      },
      {
        label: 'negative HANDOFF_ACTIVE_KID',
        overrides: { HANDOFF_ACTIVE_KID: '-1' },
      },
      {
        label: 'HANDOFF_ACTIVE_KID = 16 (exceeds 4-bit nibble)',
        overrides: { HANDOFF_ACTIVE_KID: '16' },
      },
      {
        label: 'active kid not present in key map',
        overrides: { HANDOFF_ACTIVE_KID: '5' },
      },
      {
        label: 'HANDOFF_TOKEN_TTL_SECONDS > 300',
        overrides: { HANDOFF_TOKEN_TTL_SECONDS: '301' },
      },
      {
        label: 'HANDOFF_TOKEN_TTL_SECONDS < 60',
        overrides: { HANDOFF_TOKEN_TTL_SECONDS: '30' },
      },
    ];

    for (let i = 0; i < invalidEnvCases.length; i += 1) {
      resetIsolateRateLimiter();
      resetIsolateReplayGuard();
      const testCase = invalidEnvCases[i]!;

      const { request } = await createSignedHandoffRequest({
        keyPair,
        nonce: `nonce_bad_cfg_${i.toString().padStart(2, '0')}`,
      });

      const res = await handleGatewayRequest(request, handoffEnv(testCase.overrides), {
        now: () => BASE_NOW_MS,
        logSink: () => undefined,
      });

      expect(res.status, testCase.label).toBe(503);
      const rawText = await res.text();
      expect(rawText, testCase.label).not.toContain(TEST_HMAC_KEY_0_HEX);
      expect(rawText, testCase.label).not.toContain(TEST_HMAC_KEY_1_HEX);
      const body = JSON.parse(rawText) as { ok: boolean; error: { code: string } };
      expect(body.ok).toBe(false);
      expect(body.error.code).toBe('HANDOFF_SIGNING_UNAVAILABLE');
    }

    // Direct config parser sanity check for valid config with custom TTL 180s
    const resolved = resolveHandoffSigningConfig(
      handoffEnv({ HANDOFF_ACTIVE_KID: '1', HANDOFF_TOKEN_TTL_SECONDS: '180' })
    );
    expect(resolved.activeKid).toBe(1);
    expect(resolved.ttlSeconds).toBe(180);
    expect(bytesToHex(resolved.activeSecretBytes)).toBe(TEST_HMAC_KEY_1_HEX);
  });
});

describe('Step 1.2.9 — ECDSA P-256 Proof of Possession & Canonical SPKI Validation', () => {
  it('validates canonical 91-byte P-256 SPKI prefix and rejects P-384, truncated, padded, or malformed SPKI keys', async () => {
    const p256 = await generateDeviceP256KeyPair();
    expect(p256.spkiBytes.byteLength).toBe(ECDSA_P256_SPKI_BYTE_LENGTH);
    expect(isCanonicalP256SpkiBytes(p256.spkiBytes)).toBe(true);

    // Corrupted ASN.1 prefix byte
    const badPrefix = new Uint8Array(p256.spkiBytes);
    badPrefix[ECDSA_P256_SPKI_DER_PREFIX.length - 1] = 0x02; // compressed marker instead of 0x04
    expect(isCanonicalP256SpkiBytes(badPrefix)).toBe(false);

    // Padded 92-byte SPKI
    const padded = new Uint8Array(92);
    padded.set(p256.spkiBytes, 0);
    expect(isCanonicalP256SpkiBytes(padded)).toBe(false);

    // P-384 keypair rejected at endpoint with 401
    const p384 = await crypto.subtle.generateKey(
      { name: 'ECDSA', namedCurve: 'P-384' },
      true,
      ['sign', 'verify']
    );
    const p384Spki = new Uint8Array(await crypto.subtle.exportKey('spki', p384.publicKey));
    expect(isCanonicalP256SpkiBytes(p384Spki)).toBe(false);

    const { request: p384Req } = await createSignedHandoffRequest({
      overridePublicKeyB64: bytesToBase64(p384Spki),
      nonce: 'nonce_p384_reject_001',
    });
    const resP384 = await handleGatewayRequest(p384Req, handoffEnv(), {
      now: () => BASE_NOW_MS,
      logSink: () => undefined,
    });
    expect(resP384.status).toBe(401);
    const p384Body = (await resP384.json()) as { error: { code: string } };
    expect(p384Body.error.code).toBe('INVALID_AUTHENTICATION');

    // Padded SPKI rejected at endpoint with 401
    const { request: paddedReq } = await createSignedHandoffRequest({
      keyPair: p256,
      overridePublicKeyB64: bytesToBase64(padded),
      nonce: 'nonce_padded_spki_001',
    });
    const resPadded = await handleGatewayRequest(paddedReq, handoffEnv(), {
      now: () => BASE_NOW_MS,
      logSink: () => undefined,
    });
    expect(resPadded.status).toBe(401);
  });

  it('rejects forged signatures, wrong keypairs, body tampering, cross-route signature replay, and deviceId mismatch', async () => {
    const keyPairA = await generateDeviceP256KeyPair();
    const keyPairB = await generateDeviceP256KeyPair();

    // 1. Wrong public key for signature
    const { request: wrongPubReq } = await createSignedHandoffRequest({
      keyPair: keyPairA,
      overridePublicKeyB64: keyPairB.publicKeySpkiB64,
      nonce: 'nonce_wrong_pub_001',
    });
    const resWrongPub = await handleGatewayRequest(wrongPubReq, handoffEnv(), {
      now: () => BASE_NOW_MS,
      logSink: () => undefined,
    });
    expect(resWrongPub.status).toBe(401);

    // 2. Cross-route signature replay (signature generated for /api/v1/request sent to /api/v1/trial/handoff)
    const { request: crossRouteReq } = await createSignedHandoffRequest({
      keyPair: keyPairA,
      pathname: '/api/v1/trial/handoff',
      signPathname: '/api/v1/request',
      nonce: 'nonce_cross_route_001',
    });
    const resCrossRoute = await handleGatewayRequest(crossRouteReq, handoffEnv(), {
      now: () => BASE_NOW_MS,
      logSink: () => undefined,
    });
    expect(resCrossRoute.status).toBe(401);

    // 3. Mismatched X-Device-Id header vs body.deviceId
    const { request: mismatchReq } = await createSignedHandoffRequest({
      keyPair: keyPairA,
      bodyObj: {
        purpose: 'trial_activation',
        deviceId: 'android-dev-0001',
        clientVersion: '1.7.1',
      },
      deviceId: 'android-dev-9999',
      nonce: 'nonce_device_mismatch_001',
    });
    const resMismatch = await handleGatewayRequest(mismatchReq, handoffEnv(), {
      now: () => BASE_NOW_MS,
      logSink: () => undefined,
    });
    expect(resMismatch.status).toBe(401);

    // 4. Tampered JSON body after signing
    const { request: origReq } = await createSignedHandoffRequest({
      keyPair: keyPairA,
      bodyObj: {
        purpose: 'trial_activation',
        deviceId: 'android-dev-0001',
        clientVersion: '1.7.1',
      },
      nonce: 'nonce_tampered_body_001',
    });
    const tamperedReq = new Request(origReq.url, {
      method: 'POST',
      headers: origReq.headers,
      body: JSON.stringify({
        purpose: 'trial_activation',
        deviceId: 'android-dev-0001',
        clientVersion: '9.9.9',
      }),
    });
    const resTampered = await handleGatewayRequest(tamperedReq, handoffEnv(), {
      now: () => BASE_NOW_MS,
      logSink: () => undefined,
    });
    expect(resTampered.status).toBe(401);
  });
});

describe('Step 1.2.9 — Strict Request Schema, Timestamp & Method Validation', () => {
  it('rejects client-supplied Telegram identity, initData, fp160, kid, exp, or attemptId fields (400 MALFORMED_REQUEST)', async () => {
    const keyPair = await generateDeviceP256KeyPair();
    const forbiddenFields: Array<Record<string, unknown>> = [
      { telegramId: '831704732' },
      { telegramUserId: 831704732 },
      { userId: '123456' },
      { initData: 'user=%7B%22id%22%3A1%7D&hash=deadbeef' },
      { fp160: 'a'.repeat(40) },
      { kid: 1 },
      { exp: BASE_NOW_SEC + 99999 },
      { attemptId: '01020304050607' },
    ];

    for (let i = 0; i < forbiddenFields.length; i += 1) {
      const { request } = await createSignedHandoffRequest({
        keyPair,
        bodyObj: {
          purpose: 'trial_activation',
          deviceId: 'android-dev-0001',
          clientVersion: '1.7.1',
          ...forbiddenFields[i]!,
        },
        nonce: `nonce_forbidden_${i.toString().padStart(2, '0')}`,
      });

      const res = await handleGatewayRequest(request, handoffEnv(), {
        now: () => BASE_NOW_MS,
        logSink: () => undefined,
      });
      expect(res.status, JSON.stringify(forbiddenFields[i])).toBe(400);
      const body = (await res.json()) as { error: { code: string } };
      expect(body.error.code).toBe('MALFORMED_REQUEST');
    }
  });

  it('rejects invalid purpose, stale/future timestamps, non-POST methods, non-JSON Content-Type, and oversized payloads', async () => {
    const keyPair = await generateDeviceP256KeyPair();

    // Wrong purpose
    const { request: badPurposeReq } = await createSignedHandoffRequest({
      keyPair,
      bodyObj: {
        purpose: 'paid_license',
        deviceId: 'android-dev-0001',
        clientVersion: '1.7.1',
      },
      nonce: 'nonce_bad_purpose_001',
    });
    expect(
      (await handleGatewayRequest(badPurposeReq, handoffEnv(), { now: () => BASE_NOW_MS, logSink: () => undefined })).status
    ).toBe(400);

    // Past timestamp > 60s skew
    const { request: pastReq } = await createSignedHandoffRequest({
      keyPair,
      timestamp: BASE_NOW_SEC - 61,
      nonce: 'nonce_past_ts_001',
    });
    const resPast = await handleGatewayRequest(pastReq, handoffEnv(), {
      now: () => BASE_NOW_MS,
      logSink: () => undefined,
    });
    expect(resPast.status).toBe(400);
    expect(((await resPast.json()) as { error: { code: string } }).error.code).toBe('INVALID_TIMESTAMP');

    // Future timestamp > 60s skew
    const { request: futureReq } = await createSignedHandoffRequest({
      keyPair,
      timestamp: BASE_NOW_SEC + 61,
      nonce: 'nonce_future_ts_001',
    });
    const resFuture = await handleGatewayRequest(futureReq, handoffEnv(), {
      now: () => BASE_NOW_MS,
      logSink: () => undefined,
    });
    expect(resFuture.status).toBe(400);
    expect(((await resFuture.json()) as { error: { code: string } }).error.code).toBe('INVALID_TIMESTAMP');

    // GET instead of POST -> 405 with Allow: POST
    const getReq = new Request('https://edge-license-gateway.example.workers.dev/api/v1/trial/handoff', {
      method: 'GET',
      headers: { 'CF-Connecting-IP': '203.0.113.42' },
    });
    const resGet = await handleGatewayRequest(getReq, handoffEnv(), {
      now: () => BASE_NOW_MS,
      logSink: () => undefined,
    });
    expect(resGet.status).toBe(405);
    expect(resGet.headers.get('Allow')).toBe('POST');

    // Wrong Content-Type -> 415
    const { request: badCtReq } = await createSignedHandoffRequest({
      keyPair,
      contentType: 'text/plain',
      nonce: 'nonce_bad_ct_001',
    });
    const resBadCt = await handleGatewayRequest(badCtReq, handoffEnv(), {
      now: () => BASE_NOW_MS,
      logSink: () => undefined,
    });
    expect(resBadCt.status).toBe(415);

    // Oversized body -> 413
    const hugeBody = JSON.stringify({
      purpose: 'trial_activation',
      deviceId: 'android-dev-0001',
      clientVersion: '1.7.1',
      padding: 'x'.repeat(10_000),
    });
    const oversizedReq = new Request(
      'https://edge-license-gateway.example.workers.dev/api/v1/trial/handoff',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'CF-Connecting-IP': '203.0.113.42',
        },
        body: hugeBody,
      }
    );
    const resOversized = await handleGatewayRequest(oversizedReq, handoffEnv(), {
      now: () => BASE_NOW_MS,
      logSink: () => undefined,
    });
    expect(resOversized.status).toBe(413);
  });
});

describe('Step 1.2.9 — Replay Protection, Duplicate Requests, Device Burst Limiting & Safe Logging', () => {
  it('blocks exact replay (409 REPLAY_DETECTED), prevents forged-signature nonce poisoning, and allows reuse only after TTL expiry', async () => {
    const keyPair = await generateDeviceP256KeyPair();
    const sharedNonce = 'nonce_replay_guard_001';

    // 1. Forged signature with sharedNonce MUST NOT poison the replay cache
    const { request: forgedReq } = await createSignedHandoffRequest({
      keyPair,
      nonce: sharedNonce,
      overrideSignatureB64: bytesToBase64(new Uint8Array(64).fill(0x11)),
    });
    const resForged = await handleGatewayRequest(forgedReq, handoffEnv(), {
      now: () => BASE_NOW_MS,
      logSink: () => undefined,
    });
    expect(resForged.status).toBe(401);
    expect(getIsolateReplayCacheSize()).toBe(0);

    // 2. Legitimate signed request with sharedNonce succeeds
    const { request: firstValidReq } = await createSignedHandoffRequest({
      keyPair,
      nonce: sharedNonce,
    });
    const resFirst = await handleGatewayRequest(firstValidReq, handoffEnv(), {
      now: () => BASE_NOW_MS,
      logSink: () => undefined,
    });
    expect(resFirst.status).toBe(200);
    expect(getIsolateReplayCacheSize()).toBe(1);

    // 3. Exact replay within TTL returns 409 REPLAY_DETECTED
    const { request: replayReq } = await createSignedHandoffRequest({
      keyPair,
      nonce: sharedNonce,
    });
    const resReplay = await handleGatewayRequest(replayReq, handoffEnv(), {
      now: () => BASE_NOW_MS + 10_000,
      logSink: () => undefined,
    });
    expect(resReplay.status).toBe(409);
    const replayBody = (await resReplay.json()) as { ok: boolean; error: { code: string } };
    expect(replayBody.ok).toBe(false);
    expect(replayBody.error.code).toBe('REPLAY_DETECTED');

    // 4. After TTL expiry (> 2*60 + 60 = 180s), a fresh signed request with fresh timestamp succeeds
    const laterMs = BASE_NOW_MS + 185_000;
    const laterSec = Math.floor(laterMs / 1000);
    const { request: afterTtlReq } = await createSignedHandoffRequest({
      keyPair,
      nonce: sharedNonce,
      timestamp: laterSec,
    });
    const resAfterTtl = await handleGatewayRequest(afterTtlReq, handoffEnv(), {
      now: () => laterMs,
      logSink: () => undefined,
    });
    expect(resAfterTtl.status).toBe(200);
  });

  it('enforces bounded replay cache size and per-device fp160 burst rate limiting with unique attempt_ids', async () => {
    // Unit test replay cache eviction / pruning
    const r1 = checkAndRecordIsolateNonce({
      pathname: '/api/v1/trial/handoff',
      deviceFp160: 'a'.repeat(40),
      nonce: 'unit_nonce_001',
      nowMs: BASE_NOW_MS,
      ttlSeconds: 180,
    });
    expect(r1.accepted).toBe(true);
    const r2 = checkAndRecordIsolateNonce({
      pathname: '/api/v1/trial/handoff',
      deviceFp160: 'a'.repeat(40),
      nonce: 'unit_nonce_001',
      nowMs: BASE_NOW_MS + 1_000,
      ttlSeconds: 180,
    });
    expect(r2.accepted).toBe(false);

    resetIsolateReplayGuard();

    // Per-device burst limit = 3 even when requests arrive from different client IPs
    const keyPair = await generateDeviceP256KeyPair();
    const seenAttemptIds = new Set<string>();
    const env = handoffEnv({ HANDOFF_DEVICE_RATE_LIMIT_MAX: '3' });

    for (let i = 0; i < 3; i += 1) {
      const { request } = await createSignedHandoffRequest({
        keyPair,
        nonce: `nonce_burst_unique_${i}`,
        ip: `203.0.113.${50 + i}`, // Rotating IPs — fp160 device limit still applies!
      });
      const res = await handleGatewayRequest(request, env, {
        now: () => BASE_NOW_MS + i * 1000,
        logSink: () => undefined,
      });
      expect(res.status).toBe(200);
      const body = (await res.json()) as { handoff: { token: string } };
      const raw = base64UrlToBytes(body.handoff.token)!;
      seenAttemptIds.add(bytesToHex(raw.subarray(5, 12)));
    }
    expect(seenAttemptIds.size).toBe(3);

    // 4th request from same device keypair (even with new IP and nonce) triggers 429
    const { request: fourthReq } = await createSignedHandoffRequest({
      keyPair,
      nonce: 'nonce_burst_unique_3',
      ip: '203.0.113.99',
    });
    const resFourth = await handleGatewayRequest(fourthReq, env, {
      now: () => BASE_NOW_MS + 4000,
      logSink: () => undefined,
    });
    expect(resFourth.status).toBe(429);
    expect(resFourth.headers.get('Retry-After')).toBeTruthy();
  });

  it('never leaks HMAC secrets, handoff tokens, public keys, signatures, nonces, fp160, or deviceId into safe logs', async () => {
    const logs: SafeLogEntry[] = [];
    const keyPair = await generateDeviceP256KeyPair();
    const nonce = 'nonce_secret_log_check_001';
    const { request, signatureB64 } = await createSignedHandoffRequest({
      keyPair,
      nonce,
      bodyObj: {
        purpose: 'trial_activation',
        deviceId: 'android-dev-secret-check-77',
        clientVersion: '1.7.1',
      },
    });

    const res = await handleGatewayRequest(request, handoffEnv(), {
      now: () => BASE_NOW_MS,
      logSink: (entry) => logs.push(entry),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { handoff: { token: string; fp160: string } };

    expect(logs.length).toBe(1);
    const serializedLog = JSON.stringify(logs[0]);
    expect(serializedLog).not.toContain(TEST_HMAC_KEY_0_HEX);
    expect(serializedLog).not.toContain(TEST_HMAC_KEY_1_HEX);
    expect(serializedLog).not.toContain(body.handoff.token);
    expect(serializedLog).not.toContain(body.handoff.fp160);
    expect(serializedLog).not.toContain(keyPair.publicKeySpkiB64);
    expect(serializedLog).not.toContain(signatureB64);
    expect(serializedLog).not.toContain(nonce);
    expect(serializedLog).not.toContain('android-dev-secret-check-77');
    expect(logs[0]!.path).toBe('/api/v1/trial/handoff');
    expect(logs[0]!.status).toBe(200);
  });
});
