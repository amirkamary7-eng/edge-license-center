import crypto from 'crypto';
import http from 'http';
import { afterEach, describe, expect, it } from 'vitest';
import { createApiApp } from '../src/server/app';
import { loadEnv, type ServerEnv } from '../src/server/config/env';
import { openDatabase, type SqliteDb } from '../src/server/db/connection';
import { runMigrations } from '../src/server/db/migrator';
import {
  deriveSessionSigningKey,
  MIN_SESSION_SECRET_BYTES,
  SessionSecretConfigError,
  signSessionToken,
  validateSessionSecret,
  verifySessionToken,
} from '../src/server/security/sessionToken';
import { createSignedTelegramInitData } from '../src/server/security/telegramAuth';

const VALID_BOT_TOKEN_A = '123456789:TEST_BOT_TOKEN_ALPHA_FOR_SESSION_TESTS_ONLY';
const VALID_BOT_TOKEN_B = '987654321:TEST_BOT_TOKEN_BRAVO_ROTATED_FOR_TESTS_ONLY';
const VALID_SESSION_SECRET_A = crypto.randomBytes(32).toString('hex'); // 64 ASCII bytes
const VALID_SESSION_SECRET_B = crypto.randomBytes(32).toString('hex'); // distinct 64 ASCII bytes

async function startTestServer(env: ServerEnv): Promise<{
  db: SqliteDb;
  baseUrl: string;
  close: () => Promise<void>;
}> {
  const db = openDatabase(':memory:');
  runMigrations(db);
  const app = createApiApp({
    db,
    env,
    botClient: {
      sendMessage: async () => ({ ok: true, messageId: 1 }),
      answerCallbackQuery: async () => ({ ok: true }),
      getChatMember: async () => ({ ok: true, status: 'member' }),
    },
  });
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address();
  if (!addr || typeof addr === 'string') {
    throw new Error('Failed to bind test server');
  }
  return {
    db,
    baseUrl: `http://127.0.0.1:${addr.port}`,
    close: async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      db.close();
    },
  };
}

describe('Phase 1.8.5.1.3 — Independent SESSION_SECRET Security Hardening', () => {
  const cleanups: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      const fn = cleanups.pop()!;
      await fn();
    }
  });

  it('rejects missing, empty, and whitespace-only SESSION_SECRET with zero fallback to TELEGRAM_BOT_TOKEN', () => {
    expect(MIN_SESSION_SECRET_BYTES).toBe(32);

    for (const bad of [undefined, '', '   ', '\t\n  ']) {
      expect(() => validateSessionSecret(bad, VALID_BOT_TOKEN_A)).toThrow(SessionSecretConfigError);
      try {
        validateSessionSecret(bad, VALID_BOT_TOKEN_A);
      } catch (err) {
        expect(err).toBeInstanceOf(SessionSecretConfigError);
        const cfgErr = err as SessionSecretConfigError;
        expect(cfgErr.code).toBe('SESSION_SECRET_NOT_CONFIGURED');
        expect(cfgErr.statusCode).toBe(503);
        expect(cfgErr.message).not.toContain(VALID_BOT_TOKEN_A);
      }
    }

    expect(() => deriveSessionSigningKey('', VALID_BOT_TOKEN_A)).toThrow(SessionSecretConfigError);
    expect(() => deriveSessionSigningKey('   ', VALID_BOT_TOKEN_A)).toThrow(
      SessionSecretConfigError
    );
  });

  it('rejects secrets shorter than 32 bytes and weak/placeholder secrets', () => {
    const thirtyOneBytes = 'aB3$cD5!eF7@gH9#iJ1%kL2^mN4&oP6'; // exactly 31 ASCII bytes
    expect(Buffer.byteLength(thirtyOneBytes, 'utf8')).toBe(31);

    try {
      deriveSessionSigningKey(thirtyOneBytes, VALID_BOT_TOKEN_A);
      expect.unreachable('Expected SESSION_SECRET_TOO_SHORT');
    } catch (err) {
      expect(err).toBeInstanceOf(SessionSecretConfigError);
      const cfgErr = err as SessionSecretConfigError;
      expect(cfgErr.code).toBe('SESSION_SECRET_TOO_SHORT');
      expect(cfgErr.message).not.toContain(thirtyOneBytes);
    }

    const lowEntropySecret = 'a'.repeat(64);
    const placeholderSecret = 'REPLACE_WITH_AT_LEAST_32_BYTES_RANDOM_HEX';
    for (const weak of [lowEntropySecret, placeholderSecret]) {
      try {
        deriveSessionSigningKey(weak, VALID_BOT_TOKEN_A);
        expect.unreachable('Expected SESSION_SECRET_TOO_WEAK');
      } catch (err) {
        expect(err).toBeInstanceOf(SessionSecretConfigError);
        const cfgErr = err as SessionSecretConfigError;
        expect(cfgErr.code).toBe('SESSION_SECRET_TOO_WEAK');
        expect(cfgErr.message).not.toContain(weak);
      }
    }
  });

  it('rejects SESSION_SECRET === TELEGRAM_BOT_TOKEN without leaking either secret', () => {
    expect(Buffer.byteLength(VALID_BOT_TOKEN_A, 'utf8')).toBeGreaterThanOrEqual(32);

    try {
      deriveSessionSigningKey(VALID_BOT_TOKEN_A, VALID_BOT_TOKEN_A);
      expect.unreachable('Expected SESSION_SECRET_REUSES_BOT_TOKEN');
    } catch (err) {
      expect(err).toBeInstanceOf(SessionSecretConfigError);
      const cfgErr = err as SessionSecretConfigError;
      expect(cfgErr.code).toBe('SESSION_SECRET_REUSES_BOT_TOKEN');
      expect(cfgErr.message).not.toContain(VALID_BOT_TOKEN_A);
    }

    for (const nodeEnv of ['development', 'test', 'production'] as const) {
      expect(() =>
        loadEnv({
          NODE_ENV: nodeEnv,
          TELEGRAM_BOT_TOKEN: VALID_BOT_TOKEN_A,
          SESSION_SECRET: VALID_BOT_TOKEN_A,
        })
      ).toThrow(SessionSecretConfigError);
    }
  });

  it('fails closed at loadEnv and createApiApp startup in production when SESSION_SECRET is missing, short, weak, or reused', () => {
    const shortSecret = 'short-secret-under-32-bytes';

    // Missing or empty in production fails closed immediately
    expect(() =>
      loadEnv({
        NODE_ENV: 'production',
        TELEGRAM_BOT_TOKEN: VALID_BOT_TOKEN_A,
        SESSION_SECRET: '',
      })
    ).toThrow(SessionSecretConfigError);

    // Short secret fails closed in all environments
    for (const nodeEnv of ['development', 'test', 'production'] as const) {
      expect(() =>
        loadEnv({
          NODE_ENV: nodeEnv,
          TELEGRAM_BOT_TOKEN: VALID_BOT_TOKEN_A,
          SESSION_SECRET: shortSecret,
        })
      ).toThrow(SessionSecretConfigError);
    }

    // Even if a caller manually constructs a ServerEnv bypassing loadEnv, createApiApp fails closed in production
    const forgedProdEnv: ServerEnv = {
      ...loadEnv({ NODE_ENV: 'test', TELEGRAM_BOT_TOKEN: VALID_BOT_TOKEN_A, SESSION_SECRET: '' }),
      NODE_ENV: 'production',
      SESSION_SECRET: '',
    };
    const db = openDatabase(':memory:');
    try {
      runMigrations(db);
      expect(() => createApiApp({ db, env: forgedProdEnv })).toThrow(SessionSecretConfigError);
    } finally {
      db.close();
    }

    // Valid independent production config succeeds
    const validProdEnv = loadEnv({
      NODE_ENV: 'production',
      TELEGRAM_BOT_TOKEN: VALID_BOT_TOKEN_A,
      SESSION_SECRET: VALID_SESSION_SECRET_A,
    });
    expect(validProdEnv.SESSION_SECRET).toBe(VALID_SESSION_SECRET_A);
  });

  it('keeps signing key completely independent of TELEGRAM_BOT_TOKEN and invalidates old sessions on SESSION_SECRET rotation', () => {
    const keyWithTokenA = deriveSessionSigningKey(VALID_SESSION_SECRET_A, VALID_BOT_TOKEN_A);
    const keyWithTokenB = deriveSessionSigningKey(VALID_SESSION_SECRET_A, VALID_BOT_TOKEN_B);
    const keyWithoutBotToken = deriveSessionSigningKey(VALID_SESSION_SECRET_A);

    // Changing TELEGRAM_BOT_TOKEN does not change the derived session signing key
    expect(keyWithTokenA).toBe(keyWithTokenB);
    expect(keyWithTokenA).toBe(keyWithoutBotToken);

    const { token } = signSessionToken(
      { telegramId: '555001122', userId: 42, ttlSeconds: 600 },
      keyWithTokenA
    );
    expect(token.startsWith('edge1.')).toBe(true);

    // Token remains valid when TELEGRAM_BOT_TOKEN rotates
    const verifiedAfterBotRotation = verifySessionToken(token, keyWithTokenB);
    expect(verifiedAfterBotRotation.sub).toBe('555001122');
    expect(verifiedAfterBotRotation.uid).toBe(42);

    // Rotating SESSION_SECRET immediately invalidates tokens signed by the old secret
    const rotatedKey = deriveSessionSigningKey(VALID_SESSION_SECRET_B, VALID_BOT_TOKEN_A);
    expect(rotatedKey).not.toBe(keyWithTokenA);
    expect(() => verifySessionToken(token, rotatedKey)).toThrow('SESSION_TOKEN_INVALID_SIGNATURE');
  });

  it('fails closed (503) on /api/v1/auth/telegram and Bearer routes when SESSION_SECRET is unset in non-production without falling back or leaking secrets', async () => {
    const envNoSessionSecret = loadEnv({
      NODE_ENV: 'test',
      TELEGRAM_BOT_TOKEN: VALID_BOT_TOKEN_A,
      SESSION_SECRET: '',
      RATE_LIMIT_ENABLED: 'false',
    });
    expect(envNoSessionSecret.SESSION_SECRET).toBe('');

    const srv = await startTestServer(envNoSessionSecret);
    cleanups.push(srv.close);

    const initData = createSignedTelegramInitData(
      { id: 777111222, first_name: 'NoFallbackUser', username: 'nofallback' },
      VALID_BOT_TOKEN_A
    );

    // 1. /api/v1/auth/telegram must refuse with 503 SESSION_SECRET_NOT_CONFIGURED (never falls back to TELEGRAM_BOT_TOKEN)
    const exchangeRes = await fetch(`${srv.baseUrl}/api/v1/auth/telegram`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Telegram-Init-Data': initData,
      },
    });
    expect(exchangeRes.status).toBe(503);
    const exchangeText = await exchangeRes.text();
    expect(JSON.parse(exchangeText)).toEqual({ error: 'SESSION_SECRET_NOT_CONFIGURED' });
    expect(exchangeText).not.toContain(VALID_BOT_TOKEN_A);

    // 2. initData replay nonce must NOT have been burned by the failed misconfiguration attempt
    const claimedRows = srv.db
      .prepare(`SELECT COUNT(*) AS cnt FROM idempotency_records WHERE scope = 'telegram_init_data_exchange'`)
      .get() as { cnt: number };
    expect(claimedRows.cnt).toBe(0);

    // 3. Bearer token verification also fails closed with 503 and never accepts a token signed using TELEGRAM_BOT_TOKEN
    const forgedKeyFromBotToken = crypto
      .createHmac('sha256', 'EDGE_SESSION_V1')
      .update(VALID_BOT_TOKEN_A)
      .digest('hex');
    const { token: forgedToken } = signSessionToken(
      { telegramId: '777111222', userId: 1, ttlSeconds: 600 },
      forgedKeyFromBotToken
    );

    const meRes = await fetch(`${srv.baseUrl}/api/v1/me`, {
      headers: { Authorization: `Bearer ${forgedToken}` },
    });
    expect(meRes.status).toBe(503);
    const meText = await meRes.text();
    expect(JSON.parse(meText)).toEqual({ error: 'SESSION_SECRET_NOT_CONFIGURED' });
    expect(meText).not.toContain(VALID_BOT_TOKEN_A);

    // 4. Audit logs record the misconfiguration code without leaking any secret
    const auditRows = srv.db
      .prepare(`SELECT action, metadata_json FROM audit_logs WHERE action = 'SESSION_SECRET_MISCONFIGURED'`)
      .all() as Array<{ action: string; metadata_json: string }>;
    expect(auditRows.length).toBeGreaterThanOrEqual(2);
    for (const row of auditRows) {
      expect(row.metadata_json).not.toContain(VALID_BOT_TOKEN_A);
      expect(row.metadata_json).not.toContain(VALID_SESSION_SECRET_A);
    }
  });

  it('accepts valid independent SESSION_SECRET end-to-end on /api/v1/auth/telegram and Bearer verification', async () => {
    const validEnv = loadEnv({
      NODE_ENV: 'test',
      TELEGRAM_BOT_TOKEN: VALID_BOT_TOKEN_A,
      SESSION_SECRET: VALID_SESSION_SECRET_A,
      RATE_LIMIT_ENABLED: 'false',
    });
    const srv = await startTestServer(validEnv);
    cleanups.push(srv.close);

    const initData = createSignedTelegramInitData(
      { id: 888222333, first_name: 'ValidSessionUser', username: 'valid_sess' },
      VALID_BOT_TOKEN_A
    );

    const authRes = await fetch(`${srv.baseUrl}/api/v1/auth/telegram`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Telegram-Init-Data': initData,
      },
    });
    expect(authRes.status).toBe(200);
    const authJson = (await authRes.json()) as { token: string; user: { telegram_id: string } };
    expect(authJson.token.startsWith('edge1.')).toBe(true);
    expect(authJson.user.telegram_id).toBe('888222333');

    const meRes = await fetch(`${srv.baseUrl}/api/v1/me`, {
      headers: { Authorization: `Bearer ${authJson.token}` },
    });
    expect(meRes.status).toBe(200);
    const meJson = (await meRes.json()) as { authMode: string; user: { telegram_id: string } };
    expect(meJson.authMode).toBe('bearer_session');
    expect(meJson.user.telegram_id).toBe('888222333');
  });
});
