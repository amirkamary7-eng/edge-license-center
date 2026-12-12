import crypto from 'crypto';

export interface SessionTokenPayload {
  sub: string; // telegram_id
  uid: number; // internal user id
  iat: number; // epoch seconds
  exp: number; // epoch seconds
  jti: string; // unique token id
}

function base64UrlEncode(input: Buffer | string): string {
  return Buffer.from(input).toString('base64url');
}

function base64UrlDecode(input: string): string {
  return Buffer.from(input, 'base64url').toString('utf8');
}

export const MIN_SESSION_SECRET_BYTES = 32;
const MIN_UNIQUE_SECRET_CHARS = 8;
const PLACEHOLDER_SECRET_PATTERN =
  /^(replace[_-]?with|change[_-]?me|changeme|your[_-]?secret|example[_-]?secret|placeholder|session[_-]?secret|dummy[_-]?secret)/i;

export class SessionSecretConfigError extends Error {
  public readonly code: string;
  public readonly statusCode: number;

  constructor(code: string, message: string, statusCode = 503) {
    super(message);
    this.name = 'SessionSecretConfigError';
    this.code = code;
    this.statusCode = statusCode;
  }
}

function timingSafeStringEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) {
    return false;
  }
  return crypto.timingSafeEqual(bufA, bufB);
}

/**
 * Validates that SESSION_SECRET is independently configured, contains at least
 * 32 bytes of non-placeholder, non-trivial secret material, and never equals
 * TELEGRAM_BOT_TOKEN. Never includes secret material in thrown errors.
 */
export function validateSessionSecret(
  sessionSecret: string | undefined,
  botToken?: string
): string {
  const trimmed = typeof sessionSecret === 'string' ? sessionSecret.trim() : '';
  if (!trimmed) {
    throw new SessionSecretConfigError(
      'SESSION_SECRET_NOT_CONFIGURED',
      'SESSION_SECRET must be independently configured and non-empty.'
    );
  }

  if (Buffer.byteLength(trimmed, 'utf8') < MIN_SESSION_SECRET_BYTES) {
    throw new SessionSecretConfigError(
      'SESSION_SECRET_TOO_SHORT',
      `SESSION_SECRET must contain at least ${MIN_SESSION_SECRET_BYTES} bytes of secret material.`
    );
  }

  const trimmedBotToken = typeof botToken === 'string' ? botToken.trim() : '';
  if (trimmedBotToken && timingSafeStringEqual(trimmed, trimmedBotToken)) {
    throw new SessionSecretConfigError(
      'SESSION_SECRET_REUSES_BOT_TOKEN',
      'SESSION_SECRET must be independent from TELEGRAM_BOT_TOKEN.'
    );
  }

  if (
    PLACEHOLDER_SECRET_PATTERN.test(trimmed) ||
    new Set(trimmed).size < MIN_UNIQUE_SECRET_CHARS
  ) {
    throw new SessionSecretConfigError(
      'SESSION_SECRET_TOO_WEAK',
      'SESSION_SECRET must be a cryptographically strong, non-placeholder secret.'
    );
  }

  return trimmed;
}

export function deriveSessionSigningKey(sessionSecret: string, botToken?: string): string {
  const validSecret = validateSessionSecret(sessionSecret, botToken);
  return crypto.createHmac('sha256', 'EDGE_SESSION_V1').update(validSecret).digest('hex');
}

export function signSessionToken(
  params: { telegramId: string; userId: number; ttlSeconds: number },
  signingKey: string
): { token: string; expiresAt: string } {
  const now = Math.floor(Date.now() / 1000);
  const payload: SessionTokenPayload = {
    sub: params.telegramId,
    uid: params.userId,
    iat: now,
    exp: now + params.ttlSeconds,
    jti: crypto.randomBytes(12).toString('hex'),
  };

  const encodedPayload = base64UrlEncode(JSON.stringify(payload));
  const signature = crypto
    .createHmac('sha256', signingKey)
    .update(encodedPayload)
    .digest('base64url');

  return {
    token: `edge1.${encodedPayload}.${signature}`,
    expiresAt: new Date(payload.exp * 1000).toISOString(),
  };
}

export function verifySessionToken(
  token: string,
  signingKey: string,
  nowEpochSeconds = Math.floor(Date.now() / 1000)
): SessionTokenPayload {
  const parts = token.trim().split('.');
  if (parts.length !== 3 || parts[0] !== 'edge1') {
    throw new Error('SESSION_TOKEN_MALFORMED');
  }

  const [, encodedPayload, providedSig] = parts;
  const expectedSig = crypto
    .createHmac('sha256', signingKey)
    .update(encodedPayload)
    .digest('base64url');

  const a = Buffer.from(providedSig, 'utf8');
  const b = Buffer.from(expectedSig, 'utf8');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    throw new Error('SESSION_TOKEN_INVALID_SIGNATURE');
  }

  const parsed = JSON.parse(base64UrlDecode(encodedPayload)) as SessionTokenPayload;
  if (!parsed?.sub || typeof parsed.uid !== 'number' || typeof parsed.exp !== 'number') {
    throw new Error('SESSION_TOKEN_INVALID_PAYLOAD');
  }
  if (nowEpochSeconds >= parsed.exp) {
    throw new Error('SESSION_TOKEN_EXPIRED');
  }

  return parsed;
}
