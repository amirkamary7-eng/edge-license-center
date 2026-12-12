import crypto from 'crypto';
import { OFFICIAL_CHANNEL_HANDLE } from '../../shared/constants';

export const TRIAL_ATTESTATION_VERSION = 1;
export const TRIAL_ATTESTATION_TYPE = 'EDGE_CHANNEL_MEMBERSHIP_ATTESTATION';
export const TRIAL_ATTESTATION_ISSUER = 'edge-license-center-express';
export const TRIAL_ATTESTATION_AUDIENCE = 'tgcloud:activateTrial';
export const TRIAL_ATTESTATION_PURPOSE = 'trial_activation';
export const TRIAL_ATTESTATION_CHANNEL = OFFICIAL_CHANNEL_HANDLE;
export const TRIAL_ATTESTATION_DEFAULT_TTL_SECONDS = 60;
export const TRIAL_ATTESTATION_MAX_TTL_SECONDS = 120;

const ATTESTATION_KEY_ID_REGEX = /^[A-Za-z0-9_.-]{3,64}$/;
const TELEGRAM_ID_REGEX = /^\d{1,20}$/;

export class TrialAttestationError extends Error {
  public readonly statusCode: number;
  public readonly code: string;
  public readonly reason: string;

  constructor(code: string, reason: string, message: string, statusCode = 503) {
    super(message);
    this.name = 'TrialAttestationError';
    this.code = code;
    this.reason = reason;
    this.statusCode = statusCode;
  }
}

export interface MembershipAttestationPayload {
  v: number;
  typ: string;
  kid: string;
  iss: string;
  aud: string;
  purpose: string;
  sub: string;
  ch: string;
  ownerBypass: boolean;
  iat: number;
  exp: number;
  jti: string;
}

export interface IssuedTrialMembershipAttestation {
  attestationToken: string;
  payload: MembershipAttestationPayload;
  issuedAtIso: string;
  expiresAtIso: string;
  ttlSeconds: number;
}

function toBase64Url(input: Buffer): string {
  return input
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
}

export function validateEd25519AttestationSignerConfig(
  privateKeyPem: string,
  keyId: string
): { privateKey: crypto.KeyObject; normalizedKeyId: string } {
  const normalizedKeyId = String(keyId ?? '').trim();
  if (!ATTESTATION_KEY_ID_REGEX.test(normalizedKeyId)) {
    throw new TrialAttestationError(
      'TRIAL_ATTESTATION_UNAVAILABLE',
      'INVALID_ATTESTATION_KEY_ID',
      'Trial attestation key ID is missing or invalid.',
      503
    );
  }

  const trimmedPem = String(privateKeyPem ?? '').trim();
  if (!trimmedPem) {
    throw new TrialAttestationError(
      'TRIAL_ATTESTATION_UNAVAILABLE',
      'MISSING_ATTESTATION_SIGNING_KEY',
      'Trial attestation signing key is not configured.',
      503
    );
  }

  if (
    !trimmedPem.startsWith('-----BEGIN PRIVATE KEY-----') ||
    !trimmedPem.endsWith('-----END PRIVATE KEY-----')
  ) {
    throw new TrialAttestationError(
      'TRIAL_ATTESTATION_UNAVAILABLE',
      'INVALID_ATTESTATION_PRIVATE_KEY',
      'Trial attestation signing key must be PKCS#8 PEM format.',
      503
    );
  }

  let privateKey: crypto.KeyObject;
  try {
    privateKey = crypto.createPrivateKey({
      key: trimmedPem,
      format: 'pem',
      type: 'pkcs8',
    });
  } catch {
    throw new TrialAttestationError(
      'TRIAL_ATTESTATION_UNAVAILABLE',
      'INVALID_ATTESTATION_PRIVATE_KEY',
      'Trial attestation signing key could not be parsed.',
      503
    );
  }

  if (privateKey.type !== 'private' || privateKey.asymmetricKeyType !== 'ed25519') {
    throw new TrialAttestationError(
      'TRIAL_ATTESTATION_UNAVAILABLE',
      'ATTESTATION_KEY_MUST_BE_ED25519',
      'Trial attestation signing key must be an Ed25519 private key.',
      503
    );
  }

  return { privateKey, normalizedKeyId };
}

export function issueTrialMembershipAttestation(params: {
  telegramId: string;
  ownerBypass: boolean;
  privateKeyPem: string;
  keyId: string;
  ttlSeconds?: number;
  nowMs?: number;
}): IssuedTrialMembershipAttestation {
  const cleanTelegramId = String(params.telegramId ?? '').trim();
  if (!TELEGRAM_ID_REGEX.test(cleanTelegramId)) {
    throw new TrialAttestationError(
      'TELEGRAM_AUTH_REQUIRED',
      'INVALID_TELEGRAM_USER_ID',
      'Authenticated Telegram identity is invalid.',
      401
    );
  }

  const ttlSeconds = params.ttlSeconds ?? TRIAL_ATTESTATION_DEFAULT_TTL_SECONDS;
  if (
    !Number.isInteger(ttlSeconds) ||
    ttlSeconds < 1 ||
    ttlSeconds > TRIAL_ATTESTATION_MAX_TTL_SECONDS
  ) {
    throw new TrialAttestationError(
      'TRIAL_ATTESTATION_UNAVAILABLE',
      'INVALID_ATTESTATION_TTL',
      'Attestation TTL exceeds allowed bounds.',
      500
    );
  }

  const { privateKey, normalizedKeyId } = validateEd25519AttestationSignerConfig(
    params.privateKeyPem,
    params.keyId
  );

  const nowSec = Math.floor((params.nowMs ?? Date.now()) / 1000);
  const expSec = nowSec + ttlSeconds;
  const jti = crypto.randomBytes(32).toString('hex');

  const payload: MembershipAttestationPayload = {
    v: TRIAL_ATTESTATION_VERSION,
    typ: TRIAL_ATTESTATION_TYPE,
    kid: normalizedKeyId,
    iss: TRIAL_ATTESTATION_ISSUER,
    aud: TRIAL_ATTESTATION_AUDIENCE,
    purpose: TRIAL_ATTESTATION_PURPOSE,
    sub: cleanTelegramId,
    ch: TRIAL_ATTESTATION_CHANNEL,
    ownerBypass: Boolean(params.ownerBypass),
    iat: nowSec,
    exp: expSec,
    jti,
  };

  const payloadB64Url = toBase64Url(Buffer.from(JSON.stringify(payload), 'utf8'));
  const signature = crypto.sign(null, Buffer.from(payloadB64Url, 'utf8'), privateKey);
  if (signature.byteLength !== 64) {
    throw new TrialAttestationError(
      'TRIAL_ATTESTATION_UNAVAILABLE',
      'ATTESTATION_SIGNING_FAILED',
      'Failed to produce valid Ed25519 signature.',
      503
    );
  }

  return {
    attestationToken: `${payloadB64Url}.${toBase64Url(signature)}`,
    payload,
    issuedAtIso: new Date(nowSec * 1000).toISOString(),
    expiresAtIso: new Date(expSec * 1000).toISOString(),
    ttlSeconds,
  };
}
