import crypto from 'crypto';
import http from 'http';
import Database from 'better-sqlite3';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('sdk', async () => {
  return await import('../tgcloud/testing/tgcloudSqliteRuntime.ts');
});
vi.mock('sdk/db', async () => {
  return await import('../tgcloud/testing/tgcloudSqliteRuntime.ts');
});

import { createApiApp } from '../src/server/app';
import { createOperationalBotDataStore } from '../src/server/bot/runtime/botDataStore';
import { ConfiguredBackendOwnerTelegramId } from '../src/server/bot/runtime/channelGate';
import {
  TelegramBotApiError,
  type GetChatMemberResult,
  type TelegramBotTransport,
} from '../src/server/bot/telegramClient';
import { loadEnv } from '../src/server/config/env';
import { openDatabase } from '../src/server/db/connection';
import { runMigrations } from '../src/server/db/migrator';
import { createSignedTelegramInitData } from '../src/server/security/telegramAuth';
import {
  TRIAL_ATTESTATION_MAX_TTL_SECONDS,
  TrialAttestationError,
  issueTrialMembershipAttestation,
  validateEd25519AttestationSignerConfig,
} from '../src/server/security/trialAttestation';
import { activateAttestedServerlessTrial } from '../src/client/trialActivation';
import activateTrial, {
  TRIAL_SECRETS_KV_KEY,
  clearTrialSecretsCache,
} from '../tgcloud/endpoints/activateTrial.js';
import {
  computeFp160HexFromSpkiBytes,
  issueCompactHandoffToken,
  verifyTrialReceiptRsa2048,
} from '../tgcloud/lib/trialCrypto.js';
import { SCHEMA_FOREIGN_KEYS } from '../tgcloud/lib/schemaMetadata.js';
import {
  auditLogs as tgAuditLogs,
  devices as tgDevices,
  requestNonces as tgRequestNonces,
  trialActivations as tgTrialActivations,
  users as tgUsers,
} from '../tgcloud/schema.js';
import {
  createTgcloudKvStore,
  createTgcloudSqliteClient,
  setActiveTestSdkRuntime,
} from '../tgcloud/testing/tgcloudSqliteRuntime.js';

const TEST_HANDOFF_SECRET_V0 = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

function generateEd25519KeyPairPem(): { privateKeyPem: string; publicKeyPem: string } {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  return {
    privateKeyPem: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
    publicKeyPem: publicKey.export({ type: 'spki', format: 'pem' }).toString(),
  };
}

function generateRsa2048KeyPairPem(): { privateKeyPem: string; publicKeyPem: string } {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  return {
    privateKeyPem: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
    publicKeyPem: publicKey.export({ type: 'spki', format: 'pem' }).toString(),
  };
}

describe('Phase 1.8.4.3.2 — Express Trial Membership Attestation & End-to-End tgcloud RPC Integration', () => {
  const cleanups: Array<() => Promise<void> | void> = [];
  const originalWindow = (globalThis as Record<string, unknown>).window;
  const originalFetch = globalThis.fetch;

  afterEach(async () => {
    while (cleanups.length > 0) {
      const fn = cleanups.pop()!;
      await fn();
    }
    if (originalWindow === undefined) {
      delete (globalThis as Record<string, unknown>).window;
    } else {
      (globalThis as Record<string, unknown>).window = originalWindow;
    }
    globalThis.fetch = originalFetch;
    clearTrialSecretsCache();
    vi.restoreAllMocks();
  });

  async function startAttestationServer(opts?: {
    memberStatus?: GetChatMemberResult | (() => Promise<GetChatMemberResult>);
    attestationPrivateKeyPem?: string;
    attestationKeyId?: string;
    allowPreviewSession?: boolean;
  }) {
    const db = openDatabase(':memory:');
    runMigrations(db);
    const botOpDb = openDatabase(':memory:');
    cleanups.push(() => {
      db.close();
      botOpDb.close();
    });

    const edKeys = generateEd25519KeyPairPem();
    const botToken = '888999111:ATTESTATION_TEST_BOT_TOKEN_SECRET';
    let getChatMemberCalls = 0;
    let currentMemberStatus: GetChatMemberResult | (() => Promise<GetChatMemberResult>) =
      opts?.memberStatus ?? { ok: true, status: 'left' };

    const botClient: TelegramBotTransport = {
      sendMessage: async () => ({ ok: true, messageId: 1 }),
      answerCallbackQuery: async () => ({ ok: true }),
      getChatMember: async () => {
        getChatMemberCalls += 1;
        if (typeof currentMemberStatus === 'function') {
          return currentMemberStatus();
        }
        return currentMemberStatus;
      },
    };

    const botDataStore = createOperationalBotDataStore({
      operationalDb: botOpDb,
      botClient,
    });

    const env = loadEnv({
      NODE_ENV: 'test',
      TELEGRAM_BOT_TOKEN: botToken,
      SESSION_SECRET: 'attestation-session-secret-0123456789',
      PAYMENT_VERIFICATION_MODE: 'DRY_RUN',
      LICENSE_ISSUANCE_MODE: 'DRY_RUN',
      RATE_LIMIT_ENABLED: 'false',
      ALLOW_PHASE0_PREVIEW_SESSION: opts?.allowPreviewSession ? 'true' : 'false',
      TRIAL_ATTESTATION_ED25519_PRIVATE_KEY_PEM:
        opts?.attestationPrivateKeyPem !== undefined
          ? opts.attestationPrivateKeyPem
          : edKeys.privateKeyPem,
      TRIAL_ATTESTATION_KEY_ID: opts?.attestationKeyId ?? 'edge-attest-ed25519-v1',
    });

    const app = createApiApp({
      db,
      env,
      botDataStore,
      botClient,
    });

    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    cleanups.push(() => new Promise<void>((resolve) => server.close(() => resolve())));
    const addr = server.address();
    if (!addr || typeof addr === 'string') {
      throw new Error('Failed to bind ephemeral port');
    }

    return {
      db,
      baseUrl: `http://127.0.0.1:${addr.port}`,
      botToken,
      edKeys,
      botDataStore,
      getChatMemberCalls: () => getChatMemberCalls,
      setMemberStatus: (next: GetChatMemberResult | (() => Promise<GetChatMemberResult>)) => {
        currentMemberStatus = next;
      },
    };
  }

  function setupTgcloudRuntime(opts: { edPublicKeyPem: string; edKid: string }) {
    const rawSqlite = new Database(':memory:');
    const dbClient = createTgcloudSqliteClient(rawSqlite);
    dbClient.applySchema(
      [tgUsers, tgDevices, tgTrialActivations, tgRequestNonces, tgAuditLogs],
      SCHEMA_FOREIGN_KEYS
    );
    const kvStore = createTgcloudKvStore();
    const rsaKeys = generateRsa2048KeyPairPem();

    kvStore.__rawStore.set(TRIAL_SECRETS_KV_KEY, {
      HANDOFF_HMAC_KEYS_JSON: JSON.stringify({ '0': TEST_HANDOFF_SECRET_V0 }),
      TRIAL_RSA_PRIVATE_KEY_PEM: rsaKeys.privateKeyPem,
      TRIAL_RSA_KEY_ID: 'edge-trial-rsa-v1',
      TRIAL_ATTESTATION_ED25519_PUBLIC_KEYS_JSON: JSON.stringify({
        [opts.edKid]: opts.edPublicKeyPem,
      }),
      configVersion: 1,
    });

    clearTrialSecretsCache();
    setActiveTestSdkRuntime({ db: dbClient, kv: kvStore });
    cleanups.push(() => {
      rawSqlite.close();
    });

    return { rawSqlite, dbClient, kvStore, rsaKeys };
  }

  it('rejects unauthenticated and phase0_preview requests to POST /api/v1/trial/attestation', async () => {
    const srv = await startAttestationServer({
      memberStatus: { ok: true, status: 'member' },
      allowPreviewSession: true,
    });

    const previewRes = await fetch(`${srv.baseUrl}/api/v1/trial/attestation`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
    });
    expect(previewRes.status).toBe(403);
    const previewBody = (await previewRes.json()) as { error: string; reason: string };
    expect(previewBody.error).toBe('TELEGRAM_AUTH_REQUIRED');
    expect(previewBody.reason).toBe('PREVIEW_SESSION_NOT_ALLOWED_FOR_TRIAL_ATTESTATION');
    expect(srv.getChatMemberCalls()).toBe(0);

    const strictSrv = await startAttestationServer({
      memberStatus: { ok: true, status: 'member' },
      allowPreviewSession: false,
    });
    const unauthRes = await fetch(`${strictSrv.baseUrl}/api/v1/trial/attestation`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
    });
    expect(unauthRes.status).toBe(401);
  });

  it('fails closed when Ed25519 private signing key is missing or non-Ed25519 (RSA rejected)', async () => {
    const missingKeySrv = await startAttestationServer({
      memberStatus: { ok: true, status: 'member' },
      attestationPrivateKeyPem: '',
    });
    const initData1 = createSignedTelegramInitData(
      { id: 750001, first_name: 'Member' },
      missingKeySrv.botToken
    );

    const resMissing = await fetch(`${missingKeySrv.baseUrl}/api/v1/trial/attestation`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Telegram-Init-Data': initData1,
      },
    });
    expect(resMissing.status).toBe(503);
    const bodyMissing = (await resMissing.json()) as { error: string; message: string };
    expect(bodyMissing.error).toBe('TRIAL_ATTESTATION_UNAVAILABLE');

    // Supplying an RSA private key instead of Ed25519 must fail closed
    const rsaKeys = generateRsa2048KeyPairPem();
    const rsaInsteadSrv = await startAttestationServer({
      memberStatus: { ok: true, status: 'member' },
      attestationPrivateKeyPem: rsaKeys.privateKeyPem,
    });
    const initData2 = createSignedTelegramInitData(
      { id: 750002, first_name: 'Member' },
      rsaInsteadSrv.botToken
    );

    const resRsa = await fetch(`${rsaInsteadSrv.baseUrl}/api/v1/trial/attestation`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Telegram-Init-Data': initData2,
      },
    });
    expect(resRsa.status).toBe(503);
    const bodyRsa = (await resRsa.json()) as { error: string; message: string };
    expect(bodyRsa.error).toBe('TRIAL_ATTESTATION_UNAVAILABLE');
    expect(JSON.stringify(bodyRsa)).not.toContain('BEGIN PRIVATE KEY');

    // Direct signer config validator enforces exact fail-closed reasons
    expect(() => validateEd25519AttestationSignerConfig('', 'edge-attest-ed25519-v1')).toThrow(
      TrialAttestationError
    );
    try {
      validateEd25519AttestationSignerConfig(rsaKeys.privateKeyPem, 'edge-attest-ed25519-v1');
      expect.unreachable('Expected RSA key rejection');
    } catch (err) {
      expect(err).toBeInstanceOf(TrialAttestationError);
      expect((err as TrialAttestationError).reason).toBe('ATTESTATION_KEY_MUST_BE_ED25519');
    }
  });

  it('bypasses stale positive cache on POST /api/v1/trial/attestation and blocks non-members & API outages', async () => {
    const srv = await startAttestationServer({
      memberStatus: { ok: true, status: 'member' },
    });

    const userId = 750010;
    const initData = createSignedTelegramInitData(
      { id: userId, username: 'leaver', first_name: 'Leaver' },
      srv.botToken
    );

    // 1. Auth exchange populates positive channel_membership_cache (`status: 'member'`)
    const authRes = await fetch(`${srv.baseUrl}/api/v1/auth/telegram`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ initData }),
    });
    expect(authRes.status).toBe(200);
    const authJson = (await authRes.json()) as { token: string };
    expect(srv.getChatMemberCalls()).toBe(1);

    // 2. User leaves @AMIR_BTC_2024 immediately (cache would still be warm for /me, etc.)
    srv.setMemberStatus({ ok: true, status: 'left' });

    // POST /api/v1/trial/attestation MUST bypass positive cache and make a fresh getChatMember call!
    const attNonMember = await fetch(`${srv.baseUrl}/api/v1/trial/attestation`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${authJson.token}`,
      },
      // Spoofed body claims must be ignored completely
      body: JSON.stringify({
        telegramId: ConfiguredBackendOwnerTelegramId,
        isMember: true,
        ownerBypass: true,
      }),
    });
    expect(srv.getChatMemberCalls()).toBe(2);
    expect(attNonMember.status).toBe(403);
    const nonMemberJson = (await attNonMember.json()) as Record<string, unknown>;
    expect(nonMemberJson.error).toBe('CHANNEL_MEMBERSHIP_REQUIRED');
    expect(nonMemberJson.attestation).toBeUndefined();

    // 3. Telegram Bot API failure -> fail closed 503 CHANNEL_VERIFICATION_UNAVAILABLE
    srv.setMemberStatus(async () => {
      throw new TelegramBotApiError('TELEGRAM_API_ERROR_getChatMember_500', 'Upstream error', {
        method: 'getChatMember',
        statusCode: 500,
        retryable: true,
      });
    });
    const attUnavailable = await fetch(`${srv.baseUrl}/api/v1/trial/attestation`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${authJson.token}`,
      },
    });
    expect(attUnavailable.status).toBe(503);
    const unavailJson = (await attUnavailable.json()) as Record<string, unknown>;
    expect(unavailJson.error).toBe('CHANNEL_VERIFICATION_UNAVAILABLE');
    expect(unavailJson.attestation).toBeUndefined();
  });

  it('executes full Express attestation -> tgcloud activateTrial flow for verified member & Owner without leaking keys', async () => {
    const srv = await startAttestationServer({
      memberStatus: { ok: true, status: 'member' },
    });
    const tg = setupTgcloudRuntime({
      edPublicKeyPem: srv.edKeys.publicKeyPem,
      edKid: 'edge-attest-ed25519-v1',
    });

    const nowSec = Math.floor(Date.now() / 1000);
    const memberInitData = createSignedTelegramInitData(
      { id: 750020, username: 'verified_edge_user', first_name: 'Sara' },
      srv.botToken,
      nowSec
    );

    const authRes = await fetch(`${srv.baseUrl}/api/v1/auth/telegram`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ initData: memberInitData }),
    });
    const authJson = (await authRes.json()) as { token: string };

    // Mint attestation via Express endpoint
    const attRes = await fetch(`${srv.baseUrl}/api/v1/trial/attestation`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${authJson.token}`,
      },
      body: JSON.stringify({
        // Spoofed owner/subject in body must never alter attested subject
        telegramId: ConfiguredBackendOwnerTelegramId,
        ownerBypass: true,
      }),
    });
    expect(attRes.status).toBe(200);
    const attJson = (await attRes.json()) as {
      ok: boolean;
      attestation: string;
      ttlSeconds: number;
      ownerBypass: boolean;
      channel: string;
    };
    expect(attJson.ok).toBe(true);
    expect(attJson.channel).toBe('@AMIR_BTC_2024');
    expect(attJson.ttlSeconds).toBeLessThanOrEqual(TRIAL_ATTESTATION_MAX_TTL_SECONDS);
    expect(attJson.ownerBypass).toBe(false);

    // Ensure private Ed25519 key material is never exposed in HTTP response or audit logs
    const privatePemBodySnippet = srv.edKeys.privateKeyPem
      .replace(/-----BEGIN PRIVATE KEY-----/g, '')
      .replace(/-----END PRIVATE KEY-----/g, '')
      .replace(/\s+/g, '')
      .slice(0, 24);
    expect(JSON.stringify(attJson)).not.toContain('BEGIN PRIVATE KEY');
    expect(JSON.stringify(attJson)).not.toContain(privatePemBodySnippet);

    const expressAuditRows = srv.db
      .prepare('SELECT metadata_json FROM audit_logs')
      .all() as Array<{ metadata_json: string }>;
    expect(JSON.stringify(expressAuditRows)).not.toContain(privatePemBodySnippet);
    expect(JSON.stringify(expressAuditRows)).not.toContain(attJson.attestation);

    // Present attestation + Android device handoff token to tgcloud activateTrial
    const kp = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
    const spkiDer = kp.publicKey.export({ type: 'spki', format: 'der' });
    const fp160Hex = await computeFp160HexFromSpkiBytes(new Uint8Array(spkiDer));
    const handoff = await issueCompactHandoffToken({
      kid: 0,
      exp: nowSec + 300,
      fp160Hex,
      secretKey: TEST_HANDOFF_SECRET_V0,
    });

    const trialRes = await activateTrial(
      { membershipAttestation: attJson.attestation },
      {
        initData: {
          user: { id: 750020, username: 'verified_edge_user', first_name: 'Sara' },
          auth_date: nowSec,
          start_param: handoff.token,
        },
      }
    );

    expect(trialRes.ok).toBe(true);
    expect(trialRes.code).toBe('TRIAL_ACTIVATED');
    expect(trialRes.receiptToken).toBeTruthy();

    const verifiedReceipt = await verifyTrialReceiptRsa2048({
      receiptToken: trialRes.receiptToken,
      publicKeyMap: { 'edge-trial-rsa-v1': tg.rsaKeys.publicKeyPem },
      nowSec: nowSec + 5,
      expectedFp160Hex: fp160Hex,
    });
    expect(verifiedReceipt.ok).toBe(true);

    // Replaying the same attestation JTI fails
    const handoff2 = await issueCompactHandoffToken({
      kid: 0,
      exp: nowSec + 300,
      fp160Hex,
      secretKey: TEST_HANDOFF_SECRET_V0,
    });
    const replayTrialRes = await activateTrial(
      { membershipAttestation: attJson.attestation },
      {
        initData: {
          user: { id: 750020, username: 'verified_edge_user', first_name: 'Sara' },
          auth_date: nowSec,
          start_param: handoff2.token,
        },
      }
    );
    expect(replayTrialRes.ok).toBe(false);
    expect(replayTrialRes.code).toBe('ATTESTATION_REPLAYED');

    // Owner (831704732) when NOT a channel member still receives Owner bypass attestation via Express gate
    srv.setMemberStatus({ ok: true, status: 'left' });
    const ownerInitData = createSignedTelegramInitData(
      { id: Number(ConfiguredBackendOwnerTelegramId), username: 'amirbtc', first_name: 'AMIRBTC' },
      srv.botToken,
      nowSec
    );
    const ownerAttRes = await fetch(`${srv.baseUrl}/api/v1/trial/attestation`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Telegram-Init-Data': ownerInitData,
      },
    });
    expect(ownerAttRes.status).toBe(200);
    const ownerAttJson = (await ownerAttRes.json()) as {
      attestation: string;
      ownerBypass: boolean;
    };
    expect(ownerAttJson.ownerBypass).toBe(true);

    const ownerKp = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
    const ownerFp = await computeFp160HexFromSpkiBytes(
      new Uint8Array(ownerKp.publicKey.export({ type: 'spki', format: 'der' }))
    );
    const ownerHandoff = await issueCompactHandoffToken({
      kid: 0,
      exp: nowSec + 300,
      fp160Hex: ownerFp,
      secretKey: TEST_HANDOFF_SECRET_V0,
    });

    const ownerTrialRes = await activateTrial(
      { membershipAttestation: ownerAttJson.attestation },
      {
        initData: {
          user: { id: Number(ConfiguredBackendOwnerTelegramId), first_name: 'AMIRBTC' },
          auth_date: nowSec,
          start_param: ownerHandoff.token,
        },
      }
    );
    expect(ownerTrialRes.ok).toBe(true);
    expect(ownerTrialRes.code).toBe('TRIAL_ACTIVATED');
  });

  it('client activateAttestedServerlessTrial fetches attestation from Express and invokes Telegram.WebApp.Serverless.call without touching browser storage', async () => {
    const edKeys = generateEd25519KeyPairPem();
    const issued = issueTrialMembershipAttestation({
      telegramId: '750099',
      ownerBypass: false,
      privateKeyPem: edKeys.privateKeyPem,
      keyId: 'edge-attest-ed25519-v1',
    });

    const storageGetSpy = vi.fn();
    const storageSetSpy = vi.fn();
    const mockStorage = {
      getItem: storageGetSpy,
      setItem: storageSetSpy,
      removeItem: vi.fn(),
      clear: vi.fn(),
    };

    const callSpy = vi.fn((endpoint, payload, cb) => {
      cb(null, {
        ok: true,
        code: 'TRIAL_ACTIVATED',
        recovered: false,
        activationId: 'act-1',
        internalUserId: 1,
        deviceFingerprint: 'a'.repeat(40),
        trialStartsAt: '2026-12-12T00:00:00.000Z',
        trialExpiresAt: '2026-12-15T00:00:00.000Z',
        receiptToken: 'mock.receipt',
      });
    });

    (globalThis as Record<string, unknown>).window = {
      localStorage: mockStorage,
      sessionStorage: mockStorage,
      Telegram: {
        WebApp: {
          initData: 'signed_init_data_mock',
          Serverless: { call: callSpy },
        },
      },
    };

    const fetchSpy = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        ok: true,
        attestation: issued.attestationToken,
        channel: '@AMIR_BTC_2024',
        kid: 'edge-attest-ed25519-v1',
        jti: issued.payload.jti,
        issuedAt: issued.issuedAtIso,
        expiresAt: issued.expiresAtIso,
        ttlSeconds: issued.ttlSeconds,
        ownerBypass: false,
      }),
    }));
    globalThis.fetch = fetchSpy as unknown as typeof fetch;

    const result = await activateAttestedServerlessTrial();
    expect(result.ok).toBe(true);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(callSpy).toHaveBeenCalledWith(
      'activateTrial',
      { membershipAttestation: issued.attestationToken },
      expect.any(Function)
    );
    expect(storageGetSpy).not.toHaveBeenCalled();
    expect(storageSetSpy).not.toHaveBeenCalled();
  });
});
