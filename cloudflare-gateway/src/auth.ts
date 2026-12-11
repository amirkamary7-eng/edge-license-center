import {
  computeDeviceFp160Hex,
  constantTimeEqualBytes,
  isCanonicalP256SpkiBytes,
} from './handoffCrypto';
import type { VerifiedDeviceAuth } from './types';
import { GatewayHttpError } from './validation';

const DEVICE_ID_REGEX = /^[a-zA-Z0-9._:-]{8,128}$/;
const NONCE_REGEX = /^[a-zA-Z0-9_-]{16,128}$/;
const BASE64_REGEX = /^[A-Za-z0-9+/=_-]+$/;

function decodeBase64ToBytes(encoded: string): Uint8Array<ArrayBuffer> | null {
  const normalized = encoded.trim().replace(/-/g, '+').replace(/_/g, '/');
  if (!normalized || !BASE64_REGEX.test(normalized)) {
    return null;
  }
  const padded = normalized + '='.repeat((4 - (normalized.length % 4)) % 4);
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

export async function sha256Hex(input: string): Promise<string> {
  const data = new TextEncoder().encode(input);
  const digest = await crypto.subtle.digest('SHA-256', data);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

export function buildCanonicalSigningPayload(params: {
  method: string;
  pathname: string;
  timestamp: number;
  nonce: string;
  deviceId: string;
  bodySha256Hex: string;
}): string {
  return [
    params.method.toUpperCase(),
    params.pathname,
    String(params.timestamp),
    params.nonce,
    params.deviceId,
    params.bodySha256Hex.toLowerCase(),
  ].join('\n');
}

/**
 * Verifies the Phase 1.7.0 Device Public-Key Authentication envelope (Android Keystore ECDSA P-256).
 *
 * Security boundaries:
 * - Zero shared secret is ever embedded in the Android APK.
 * - Verifies cryptographic signature possession of the supplied SPKI ECDSA P-256 key via WebCrypto.
 * - `registryVerified` is explicitly `false` in Phase 1.7.0 because authoritative device public-key
 *   pinning and nonce replay persistence belong exclusively in Telegram Serverless SQLite.
 */
export async function verifyDevicePublicKeyAuth(params: {
  request: Request;
  pathname: string;
  timestamp: number;
  rawBody: string;
  bodyDeviceId: string;
}): Promise<VerifiedDeviceAuth> {
  const deviceId = params.request.headers.get('X-Device-Id')?.trim() ?? '';
  const nonce = params.request.headers.get('X-Request-Nonce')?.trim() ?? '';
  const publicKeyB64 = params.request.headers.get('X-Device-Public-Key')?.trim() ?? '';
  const signatureB64 = params.request.headers.get('X-Device-Signature')?.trim() ?? '';

  if (!deviceId || !nonce || !publicKeyB64 || !signatureB64) {
    throw new GatewayHttpError(
      401,
      'MISSING_AUTHENTICATION',
      'Missing required device authentication headers (X-Device-Id, X-Request-Nonce, X-Device-Public-Key, X-Device-Signature).'
    );
  }

  if (!DEVICE_ID_REGEX.test(deviceId) || deviceId !== params.bodyDeviceId) {
    throw new GatewayHttpError(
      401,
      'INVALID_AUTHENTICATION',
      'Device identifier header is malformed or does not match request body.'
    );
  }

  if (!NONCE_REGEX.test(nonce)) {
    throw new GatewayHttpError(
      401,
      'INVALID_AUTHENTICATION',
      'X-Request-Nonce must be 16-128 URL-safe characters.'
    );
  }

  const spkiBytes = decodeBase64ToBytes(publicKeyB64);
  const signatureBytes = decodeBase64ToBytes(signatureB64);
  if (!spkiBytes || !isCanonicalP256SpkiBytes(spkiBytes)) {
    throw new GatewayHttpError(
      401,
      'INVALID_AUTHENTICATION',
      'X-Device-Public-Key must be a canonical 91-byte uncompressed RFC 5480 SPKI ECDSA P-256 public key.'
    );
  }
  if (!signatureBytes || signatureBytes.byteLength !== 64) {
    throw new GatewayHttpError(
      401,
      'INVALID_AUTHENTICATION',
      'X-Device-Signature must be a valid base64-encoded 64-byte IEEE P1363 ECDSA P-256 signature.'
    );
  }

  let cryptoKey: CryptoKey;
  try {
    cryptoKey = await crypto.subtle.importKey(
      'spki',
      spkiBytes,
      { name: 'ECDSA', namedCurve: 'P-256' },
      true,
      ['verify']
    );
    const canonicalReExport = new Uint8Array(await crypto.subtle.exportKey('spki', cryptoKey));
    if (!constantTimeEqualBytes(spkiBytes, canonicalReExport)) {
      throw new Error('NON_CANONICAL_SPKI_ENCODING');
    }
  } catch {
    throw new GatewayHttpError(
      401,
      'INVALID_AUTHENTICATION',
      'Failed to import or validate canonical ECDSA P-256 SPKI public key.'
    );
  }

  const bodyHash = await sha256Hex(params.rawBody);
  const canonical = buildCanonicalSigningPayload({
    method: params.request.method,
    pathname: params.pathname,
    timestamp: params.timestamp,
    nonce,
    deviceId,
    bodySha256Hex: bodyHash,
  });

  const valid = await crypto.subtle.verify(
    { name: 'ECDSA', hash: 'SHA-256' },
    cryptoKey,
    signatureBytes,
    new TextEncoder().encode(canonical)
  );

  if (!valid) {
    throw new GatewayHttpError(
      401,
      'INVALID_AUTHENTICATION',
      'Device ECDSA P-256 signature verification failed.'
    );
  }

  const deviceFp160 = await computeDeviceFp160Hex(spkiBytes);

  return {
    scheme: 'device-ecdsa-p256',
    deviceId,
    deviceFp160,
    timestamp: params.timestamp,
    nonce,
    signatureVerified: true,
    registryVerified: false,
  };
}
