import crypto from 'crypto';
import http from 'http';
import Database from 'better-sqlite3';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('sdk', async () => {
  return await import('../tgcloud/testing/tgcloudSqliteRuntime.ts');
});
vi.mock('sdk/db', async () => {
  return await import('../tgcloud/testing/tgcloudSqliteRuntime.ts');
});

import { createApiApp } from '../src/server/app';
import { createOperationalBotDataStore } from '../src/server/bot/runtime/botDataStore';
import type { GetChatMemberResult, TelegramBotTransport } from '../src/server/bot/telegramClient';
import { loadEnv } from '../src/server/config/env';
import { openDatabase } from '../src/server/db/connection';
import { runMigrations } from '../src/server/db/migrator';
import { createSignedTelegramInitData } from '../src/server/security/telegramAuth';
import { SecondaryRouteShellView } from '../src/client/components/shell/DestinationShells';
import { TrialHandoffView } from '../src/client/components/TrialHandoffView';
import {
  buildTelegramBotDeepLink,
  createTrialActivationController,
  mapActivateTrialResultToUiState,
  resolveInitialTrialUiState,
} from '../src/client/components/trial/trialHandoffController';
import { getShellDictionary } from '../src/client/i18n/dictionaries';
import { detectTelegramRuntime } from '../src/client/telegram/webAppBridge';
import {
  activateAttestedServerlessTrial,
  type ActivateTrialResult,
  type ActivateTrialSuccessResult,
} from '../src/client/trialActivation';
import activateTrial, {
  TRIAL_SECRETS_KV_KEY,
  clearTrialSecretsCache,
} from '../tgcloud/endpoints/activateTrial.js';
import {
  TRIAL_DURATION_SECONDS,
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
const TEST_SESSION_SECRET = 'phase185136-session-secret-0123456789abcdef';
const TEST_BOT_TOKEN = '991122334:PHASE185136_TEST_BOT_TOKEN_SECRET';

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

async function generateDeviceFp160(): Promise<string> {
  const kp = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const spkiDer = kp.publicKey.export({ type: 'spki', format: 'der' });
  return computeFp160HexFromSpkiBytes(new Uint8Array(spkiDer));
}

describe('Phase 1.8.5.1.36 — Trial Mini App UI Integration & End-to-End Attested RPC Suite', () => {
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

  async function startExpressBackend(opts?: {
    memberStatus?: GetChatMemberResult;
  }) {
    const db = openDatabase(':memory:');
    runMigrations(db);
    const botOpDb = openDatabase(':memory:');
    cleanups.push(() => {
      db.close();
      botOpDb.close();
    });

    const edKeys = generateEd25519KeyPairPem();
    let currentStatus: GetChatMemberResult = opts?.memberStatus ?? { ok: true, status: 'member' };

    const botClient: TelegramBotTransport = {
      sendMessage: async () => ({ ok: true, messageId: 1 }),
      answerCallbackQuery: async () => ({ ok: true }),
      getChatMember: async () => currentStatus,
    };

    const botDataStore = createOperationalBotDataStore({
      operationalDb: botOpDb,
      botClient,
    });

    const env = loadEnv({
      NODE_ENV: 'test',
      TELEGRAM_BOT_TOKEN: TEST_BOT_TOKEN,
      SESSION_SECRET: TEST_SESSION_SECRET,
      PAYMENT_VERIFICATION_MODE: 'DRY_RUN',
      LICENSE_ISSUANCE_MODE: 'DRY_RUN',
      RATE_LIMIT_ENABLED: 'false',
      ALLOW_PHASE0_PREVIEW_SESSION: 'false',
      TRIAL_ATTESTATION_ED25519_PRIVATE_KEY_PEM: edKeys.privateKeyPem,
      TRIAL_ATTESTATION_KEY_ID: 'edge-attest-ed25519-v1',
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
      throw new Error('Failed to bind ephemeral server port');
    }

    return {
      db,
      botOpDb,
      baseUrl: `http://127.0.0.1:${addr.port}`,
      edKeys,
      setMemberStatus: (next: GetChatMemberResult) => {
        currentStatus = next;
      },
    };
  }

  function setupTgcloudRuntime(opts: { edPublicKeyPem: string }) {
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
        'edge-attest-ed25519-v1': opts.edPublicKeyPem,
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

  function wireMiniAppGlobals(opts: {
    baseUrl: string;
    initData: string;
    telegramUser: { id: number; username?: string; first_name: string };
    authDate: number;
    startParam: string;
    storageGetSpy?: ReturnType<typeof vi.fn>;
    storageSetSpy?: ReturnType<typeof vi.fn>;
    onRpcInvoked?: (endpoint: string, payload: Record<string, unknown>) => void;
    onAttestationSeen?: (token: string) => void;
  }) {
    const realFetch = originalFetch;
    const storageGetSpy = opts.storageGetSpy ?? vi.fn(() => null);
    const storageSetSpy = opts.storageSetSpy ?? vi.fn();
    const mockStorage = {
      getItem: storageGetSpy,
      setItem: storageSetSpy,
      removeItem: vi.fn(),
      clear: vi.fn(),
    };

    const callSpy = vi.fn(
      (
        endpoint: string,
        payload: Record<string, unknown>,
        cb: (err: null | { message?: string; type?: string }, result?: unknown) => void
      ) => {
        opts.onRpcInvoked?.(endpoint, payload);
        if (endpoint !== 'activateTrial') {
          cb({ type: 'UNKNOWN_ENDPOINT', message: `Unsupported endpoint ${endpoint}` });
          return;
        }
        if (typeof payload.membershipAttestation === 'string') {
          opts.onAttestationSeen?.(payload.membershipAttestation);
        }
        void activateTrial(payload, {
          initData: {
            user: opts.telegramUser,
            auth_date: opts.authDate,
            start_param: opts.startParam,
          },
        }).then(
          (res) => cb(null, res),
          (err) => cb({ type: 'SERVERLESS_EXCEPTION', message: String(err) })
        );
      }
    );

    (globalThis as Record<string, unknown>).window = {
      location: { hostname: 'miniapp.amirbtc.com', search: '' },
      localStorage: mockStorage,
      sessionStorage: mockStorage,
      Telegram: {
        WebApp: {
          initData: opts.initData,
          initDataUnsafe: {
            user: opts.telegramUser,
            start_param: opts.startParam,
          },
          platform: 'android',
          version: '8.0',
          Serverless: { call: callSpy },
        },
      },
    };

    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.startsWith('/')) {
        return realFetch(`${opts.baseUrl}${url}`, init);
      }
      return realFetch(input, init);
    }) as typeof fetch;

    return { callSpy, storageGetSpy, storageSetSpy };
  }

  it('1. Activates 72h Trial end-to-end with genuine Telegram context, Express attestation, tgcloud RPC, and renders success UI cleanly in FA & EN', async () => {
    const srv = await startExpressBackend({ memberStatus: { ok: true, status: 'member' } });
    const tg = setupTgcloudRuntime({ edPublicKeyPem: srv.edKeys.publicKeyPem });

    const nowSec = Math.floor(Date.now() / 1000);
    const fp160Hex = await generateDeviceFp160();
    const handoff = await issueCompactHandoffToken({
      kid: 0,
      exp: nowSec + 300,
      fp160Hex,
      secretKey: TEST_HANDOFF_SECRET_V0,
    });
    const tgUser = { id: 810001, username: 'amir_tester', first_name: 'Amir' };
    const initData = createSignedTelegramInitData(tgUser, TEST_BOT_TOKEN, nowSec);

    let capturedAttestation = '';
    const { callSpy } = wireMiniAppGlobals({
      baseUrl: srv.baseUrl,
      initData,
      telegramUser: tgUser,
      authDate: nowSec,
      startParam: handoff.token,
      onAttestationSeen: (tok) => {
        capturedAttestation = tok;
      },
    });

    const runtime = detectTelegramRuntime();
    expect(runtime.isTelegram).toBe(true);
    expect(runtime.hasInitData).toBe(true);
    expect(runtime.hasServerlessBridge).toBe(true);

    // Ready UI renders cleanly with CTA before click
    const readyHtml = renderToStaticMarkup(
      React.createElement(SecondaryRouteShellView, {
        route: { id: 'trial_handoff', token: handoff.token },
        locale: 'fa',
        session: null,
        runtime,
        onGoBack: () => {},
      })
    );
    expect(readyHtml).toContain('data-testid="trial-state-ready"');
    expect(readyHtml).toContain('data-testid="trial-activate-btn"');
    expect(readyHtml).not.toContain('Live Trial activation wiring happens in Phase B');

    // Execute real client flow via controller
    const controller = createTrialActivationController(activateAttestedServerlessTrial);
    const outcome = await controller.trigger({ runtime, isOnline: true });

    expect(outcome.deduplicated).toBe(false);
    expect(outcome.uiState).toBe('success');
    expect(outcome.result.ok).toBe(true);
    const success = outcome.result as ActivateTrialSuccessResult;
    expect(success.code).toBe('TRIAL_ACTIVATED');
    expect(success.recovered).toBe(false);
    expect(success.deviceFingerprint).toBe(fp160Hex);
    expect(callSpy).toHaveBeenCalledWith(
      'activateTrial',
      { membershipAttestation: capturedAttestation },
      expect.any(Function)
    );

    // Duration is strictly <= 72h and RSA receipt validates against fp160
    const startSec = Math.floor(Date.parse(success.trialStartsAt) / 1000);
    const expSec = Math.floor(Date.parse(success.trialExpiresAt) / 1000);
    expect(expSec - startSec).toBe(TRIAL_DURATION_SECONDS);

    const verifiedReceipt = await verifyTrialReceiptRsa2048({
      receiptToken: success.receiptToken,
      publicKeyMap: { 'edge-trial-rsa-v1': tg.rsaKeys.publicKeyPem },
      nowSec: nowSec + 5,
      expectedFp160Hex: fp160Hex,
    });
    expect(verifiedReceipt.ok).toBe(true);

    // Success UI renders both FA & EN with receipt and without attestation leakage
    for (const locale of ['fa', 'en'] as const) {
      const html = renderToStaticMarkup(
        React.createElement(TrialHandoffView, {
          locale,
          runtime,
          handoffToken: handoff.token,
          initialUiState: 'success',
          initialResult: success,
          onGoBack: () => {},
        })
      );
      expect(html).toContain('data-testid="trial-state-success"');
      expect(html).toContain('data-testid="trial-copy-receipt-btn"');
      expect(html).toContain(success.activationId);
      expect(html).toContain(success.receiptToken);
      expect(html).not.toContain(capturedAttestation);
    }
  });

  it('2. Blocks activation outside Telegram or without initData/Serverless without writing to tgcloud', async () => {
    const srv = await startExpressBackend();
    const tg = setupTgcloudRuntime({ edPublicKeyPem: srv.edKeys.publicKeyPem });

    const browserRuntime = detectTelegramRuntime({
      webApp: null,
      isDevBuild: false,
      hostname: 'app.amirbtc.com',
    });
    expect(browserRuntime.isTelegram).toBe(false);
    expect(resolveInitialTrialUiState({ runtime: browserRuntime })).toBe('outside_telegram');

    const outsideHtml = renderToStaticMarkup(
      React.createElement(TrialHandoffView, {
        locale: 'en',
        runtime: browserRuntime,
        handoffToken: 'A'.repeat(64),
        onGoBack: () => {},
      })
    );
    expect(outsideHtml).toContain('data-testid="trial-state-outside-telegram"');
    expect(outsideHtml).toContain('Open in @EDGE_LicenceBot');
    expect(outsideHtml).not.toContain('data-testid="trial-activate-btn"');
    expect(buildTelegramBotDeepLink('A'.repeat(64))).toBe(
      `https://t.me/EDGE_LicenceBot?startapp=${'A'.repeat(64)}`
    );

    const clientFail = await activateAttestedServerlessTrial({ runtime: browserRuntime });
    expect(clientFail.ok).toBe(false);
    if (!clientFail.ok) {
      expect(['USER_AUTHENTICATION_REQUIRED', 'SERVERLESS_BRIDGE_UNAVAILABLE']).toContain(
        clientFail.code
      );
      expect(mapActivateTrialResultToUiState(clientFail)).toBe('outside_telegram');
    }

    // Also direct tgcloud RPC rejects missing initData.user cleanly
    const rpcReject = await activateTrial(
      { membershipAttestation: 'dummy.sig' },
      { initData: { auth_date: Math.floor(Date.now() / 1000) } }
    );
    expect(rpcReject.ok).toBe(false);
    expect(rpcReject.code).toBe('USER_AUTHENTICATION_REQUIRED');

    const count = tg.rawSqlite.prepare('SELECT COUNT(*) AS c FROM trial_activations').get() as {
      c: number;
    };
    expect(count.c).toBe(0);
  });

  it('3. Rejects non-members, wrong-user attestations, and replayed attestation JTIs', async () => {
    const srv = await startExpressBackend({ memberStatus: { ok: true, status: 'left' } });
    setupTgcloudRuntime({ edPublicKeyPem: srv.edKeys.publicKeyPem });

    const nowSec = Math.floor(Date.now() / 1000);
    const fp160Hex = await generateDeviceFp160();
    const handoff = await issueCompactHandoffToken({
      kid: 0,
      exp: nowSec + 300,
      fp160Hex,
      secretKey: TEST_HANDOFF_SECRET_V0,
    });
    const tgUser = { id: 810003, username: 'nonmember', first_name: 'NonMember' };
    const initData = createSignedTelegramInitData(tgUser, TEST_BOT_TOKEN, nowSec);

    wireMiniAppGlobals({
      baseUrl: srv.baseUrl,
      initData,
      telegramUser: tgUser,
      authDate: nowSec,
      startParam: handoff.token,
    });

    const runtime = detectTelegramRuntime();
    const nonMemberRes = await activateAttestedServerlessTrial({ runtime, isOnline: true });
    expect(nonMemberRes.ok).toBe(false);
    if (!nonMemberRes.ok) {
      expect(nonMemberRes.code).toBe('CHANNEL_MEMBERSHIP_REQUIRED');
      expect(mapActivateTrialResultToUiState(nonMemberRes)).toBe('channel_required');
    }

    const channelHtml = renderToStaticMarkup(
      React.createElement(TrialHandoffView, {
        locale: 'fa',
        runtime,
        initialUiState: 'channel_required',
        initialResult: nonMemberRes,
        onGoBack: () => {},
      })
    );
    expect(channelHtml).toContain('data-testid="trial-state-channel-required"');
    expect(channelHtml).toContain('https://t.me/AMIR_BTC_2024');

    // Now make user a member, obtain real attestation, and attempt to present it as a DIFFERENT Telegram user
    srv.setMemberStatus({ ok: true, status: 'member' });
    const attResp = await fetch(`${srv.baseUrl}/api/v1/trial/attestation`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Telegram-Init-Data': initData,
      },
    });
    const attJson = (await attResp.json()) as { attestation: string };

    const attackerRes = await activateTrial(
      { membershipAttestation: attJson.attestation },
      {
        initData: {
          user: { id: 9999999, username: 'attacker', first_name: 'Attacker' },
          auth_date: nowSec,
          start_param: handoff.token,
        },
      }
    );
    expect(attackerRes.ok).toBe(false);
    expect(attackerRes.code).toBe('CHANNEL_MEMBERSHIP_REQUIRED');
    expect(mapActivateTrialResultToUiState(attackerRes as ActivateTrialResult)).toBe('channel_required');
  });

  it('4. Handles expired, missing, and replayed Android handoff tokens as handoff_invalid', async () => {
    const srv = await startExpressBackend({ memberStatus: { ok: true, status: 'member' } });
    setupTgcloudRuntime({ edPublicKeyPem: srv.edKeys.publicKeyPem });

    const nowSec = Math.floor(Date.now() / 1000);
    const fp160Hex = await generateDeviceFp160();
    const expiredHandoff = await issueCompactHandoffToken({
      kid: 0,
      exp: nowSec - 120,
      fp160Hex,
      secretKey: TEST_HANDOFF_SECRET_V0,
    });

    const tgUser = { id: 810004, username: 'expired_handoff', first_name: 'Expired' };
    const initData = createSignedTelegramInitData(tgUser, TEST_BOT_TOKEN, nowSec);

    wireMiniAppGlobals({
      baseUrl: srv.baseUrl,
      initData,
      telegramUser: tgUser,
      authDate: nowSec,
      startParam: expiredHandoff.token,
    });

    const runtime = detectTelegramRuntime();
    const expiredResult = await activateAttestedServerlessTrial({ runtime, isOnline: true });
    expect(expiredResult.ok).toBe(false);
    if (!expiredResult.ok) {
      expect(expiredResult.reason).toBe('HANDOFF_CHALLENGE_EXPIRED');
      expect(mapActivateTrialResultToUiState(expiredResult)).toBe('handoff_invalid');
    }

    // Also verify missing start_param and replayed handoff map to handoff_invalid
    expect(
      mapActivateTrialResultToUiState({
        ok: false,
        code: 'DEVICE_AUTHENTICATION_FAILED',
        reason: 'MISSING_START_PARAM',
        message: 'missing start_param',
      })
    ).toBe('handoff_invalid');
    expect(
      mapActivateTrialResultToUiState({
        ok: false,
        code: 'REQUEST_REPLAYED',
        reason: 'HANDOFF_TOKEN_REPLAYED',
        message: 'replayed',
      })
    ).toBe('handoff_invalid');

    const invalidHtml = renderToStaticMarkup(
      React.createElement(TrialHandoffView, {
        locale: 'en',
        runtime,
        initialUiState: 'handoff_invalid',
        initialResult: expiredResult,
        onGoBack: () => {},
      })
    );
    expect(invalidHtml).toContain('data-testid="trial-state-handoff-invalid"');
    expect(invalidHtml).toContain(getShellDictionary('en').trial.handoffInvalidTitle);
  });

  it('5. Blocks duplicate Trial for same user on new device and cross-user on same device (TRIAL_ALREADY_USED -> already_used)', async () => {
    const srv = await startExpressBackend({ memberStatus: { ok: true, status: 'member' } });
    setupTgcloudRuntime({ edPublicKeyPem: srv.edKeys.publicKeyPem });

    const nowSec = Math.floor(Date.now() / 1000);
    const device1Fp = await generateDeviceFp160();
    const device2Fp = await generateDeviceFp160();

    const userA = { id: 810005, username: 'user_a', first_name: 'UserA' };
    const userB = { id: 810006, username: 'user_b', first_name: 'UserB' };

    // First activation: User A + Device 1 -> success
    const hA1 = await issueCompactHandoffToken({
      kid: 0,
      exp: nowSec + 300,
      fp160Hex: device1Fp,
      secretKey: TEST_HANDOFF_SECRET_V0,
    });
    wireMiniAppGlobals({
      baseUrl: srv.baseUrl,
      initData: createSignedTelegramInitData(userA, TEST_BOT_TOKEN, nowSec),
      telegramUser: userA,
      authDate: nowSec,
      startParam: hA1.token,
    });
    const first = await activateAttestedServerlessTrial({ runtime: detectTelegramRuntime() });
    expect(first.ok).toBe(true);

    // Same User A + Device 2 -> TRIAL_ALREADY_USED
    const hA2 = await issueCompactHandoffToken({
      kid: 0,
      exp: nowSec + 300,
      fp160Hex: device2Fp,
      secretKey: TEST_HANDOFF_SECRET_V0,
    });
    wireMiniAppGlobals({
      baseUrl: srv.baseUrl,
      initData: createSignedTelegramInitData(userA, TEST_BOT_TOKEN, nowSec),
      telegramUser: userA,
      authDate: nowSec,
      startParam: hA2.token,
    });
    const dupUser = await activateAttestedServerlessTrial({ runtime: detectTelegramRuntime() });
    expect(dupUser.ok).toBe(false);
    if (!dupUser.ok) {
      expect(dupUser.code).toBe('TRIAL_ALREADY_USED');
      expect(mapActivateTrialResultToUiState(dupUser)).toBe('already_used');
    }

    // Different User B + Same Device 1 -> TRIAL_ALREADY_USED
    const hB1 = await issueCompactHandoffToken({
      kid: 0,
      exp: nowSec + 300,
      fp160Hex: device1Fp,
      secretKey: TEST_HANDOFF_SECRET_V0,
    });
    wireMiniAppGlobals({
      baseUrl: srv.baseUrl,
      initData: createSignedTelegramInitData(userB, TEST_BOT_TOKEN, nowSec),
      telegramUser: userB,
      authDate: nowSec,
      startParam: hB1.token,
    });
    const dupDevice = await activateAttestedServerlessTrial({ runtime: detectTelegramRuntime() });
    expect(dupDevice.ok).toBe(false);
    if (!dupDevice.ok) {
      expect(dupDevice.code).toBe('TRIAL_ALREADY_USED');
      expect(mapActivateTrialResultToUiState(dupDevice)).toBe('already_used');
    }

    const usedHtml = renderToStaticMarkup(
      React.createElement(TrialHandoffView, {
        locale: 'fa',
        runtime: detectTelegramRuntime(),
        initialUiState: 'already_used',
        initialResult: dupDevice,
        onSelectTab: () => {},
        onGoBack: () => {},
      })
    );
    expect(usedHtml).toContain('data-testid="trial-state-already-used"');
    expect(usedHtml).toContain(getShellDictionary('fa').trial.alreadyUsedTitle);
  });

  it('6. Recovers active Trial for same user + same device without extending trialExpiresAt', async () => {
    const srv = await startExpressBackend({ memberStatus: { ok: true, status: 'member' } });
    setupTgcloudRuntime({ edPublicKeyPem: srv.edKeys.publicKeyPem });

    const nowSec = Math.floor(Date.now() / 1000);
    const fp160Hex = await generateDeviceFp160();
    const user = { id: 810007, username: 'recover_user', first_name: 'Recover' };

    const h1 = await issueCompactHandoffToken({
      kid: 0,
      exp: nowSec + 300,
      fp160Hex,
      secretKey: TEST_HANDOFF_SECRET_V0,
    });
    wireMiniAppGlobals({
      baseUrl: srv.baseUrl,
      initData: createSignedTelegramInitData(user, TEST_BOT_TOKEN, nowSec),
      telegramUser: user,
      authDate: nowSec,
      startParam: h1.token,
    });
    const initial = (await activateAttestedServerlessTrial({
      runtime: detectTelegramRuntime(),
    })) as ActivateTrialSuccessResult;
    expect(initial.ok).toBe(true);
    expect(initial.recovered).toBe(false);

    // Retry later with fresh handoff + fresh attestation on same user & device
    const h2 = await issueCompactHandoffToken({
      kid: 0,
      exp: nowSec + 300,
      fp160Hex,
      secretKey: TEST_HANDOFF_SECRET_V0,
    });
    wireMiniAppGlobals({
      baseUrl: srv.baseUrl,
      initData: createSignedTelegramInitData(user, TEST_BOT_TOKEN, nowSec + 10),
      telegramUser: user,
      authDate: nowSec + 10,
      startParam: h2.token,
    });
    const recovered = (await activateAttestedServerlessTrial({
      runtime: detectTelegramRuntime(),
    })) as ActivateTrialSuccessResult;
    expect(recovered.ok).toBe(true);
    expect(recovered.recovered).toBe(true);
    expect(recovered.activationId).toBe(initial.activationId);
    expect(recovered.trialStartsAt).toBe(initial.trialStartsAt);
    expect(recovered.trialExpiresAt).toBe(initial.trialExpiresAt);

    const recoveredHtml = renderToStaticMarkup(
      React.createElement(TrialHandoffView, {
        locale: 'en',
        runtime: detectTelegramRuntime(),
        initialUiState: 'success',
        initialResult: recovered,
        onGoBack: () => {},
      })
    );
    expect(recoveredHtml).toContain('data-testid="trial-recovered-notice"');
    expect(recoveredHtml).toContain(getShellDictionary('en').trial.recoveredStatus);
  });

  it('7. Handles Serverless RPC exceptions, empty responses, and network offline errors cleanly', async () => {
    const mockRuntime = {
      mode: 'telegram_webapp' as const,
      isTelegram: true,
      hasInitData: true,
      hasServerlessBridge: true,
      platform: 'android',
      version: '8.0',
      startParam: 'B'.repeat(64),
      displayUserHint: {
        firstName: 'Test',
        lastName: null,
        username: 'tester',
        languageCode: 'en',
        photoUrl: null,
        isPremium: false,
      },
    };

    // Offline precheck short-circuits cleanly
    const offlineRes = await activateAttestedServerlessTrial({
      runtime: mockRuntime,
      isOnline: false,
    });
    expect(offlineRes.ok).toBe(false);
    if (!offlineRes.ok) {
      expect(offlineRes.code).toBe('NETWORK_ERROR');
      expect(mapActivateTrialResultToUiState(offlineRes)).toBe('service_unavailable');
    }

    // Fetch throws network error
    (globalThis as Record<string, unknown>).window = {
      Telegram: {
        WebApp: {
          initData: 'signed_init_data',
          Serverless: { call: vi.fn() },
        },
      },
    };
    globalThis.fetch = vi.fn(async () => {
      throw new TypeError('Failed to fetch');
    }) as unknown as typeof fetch;

    const netRes = await activateAttestedServerlessTrial({ runtime: mockRuntime, isOnline: true });
    expect(netRes.ok).toBe(false);
    if (!netRes.ok) {
      expect(netRes.code).toBe('NETWORK_ERROR');
      expect(mapActivateTrialResultToUiState(netRes)).toBe('service_unavailable');
    }

    // Serverless returns invalid/empty payload
    globalThis.fetch = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ ok: true, attestation: 'att.tok' }),
    })) as unknown as typeof fetch;
    (globalThis as Record<string, unknown>).window = {
      Telegram: {
        WebApp: {
          initData: 'signed_init_data',
          Serverless: {
            call: vi.fn((_ep, _payload, cb) => cb(null, undefined)),
          },
        },
      },
    };

    const emptyRpc = await activateAttestedServerlessTrial({ runtime: mockRuntime, isOnline: true });
    expect(emptyRpc.ok).toBe(false);
    if (!emptyRpc.ok) {
      expect(emptyRpc.code).toBe('INVALID_SERVERLESS_RESPONSE');
      expect(mapActivateTrialResultToUiState(emptyRpc)).toBe('auth_or_rpc_error');
    }

    const unavailHtml = renderToStaticMarkup(
      React.createElement(TrialHandoffView, {
        locale: 'en',
        runtime: mockRuntime,
        initialUiState: 'service_unavailable',
        initialResult: netRes,
        onGoBack: () => {},
      })
    );
    expect(unavailHtml).toContain('data-testid="trial-state-service-unavailable"');
  });

  it('8. Prevents duplicate concurrent / double-click activations and locks the activating button', async () => {
    let releasePromise!: (res: ActivateTrialResult) => void;
    const executorSpy = vi.fn(
      () =>
        new Promise<ActivateTrialResult>((resolve) => {
          releasePromise = resolve;
        })
    );

    const controller = createTrialActivationController(executorSpy);
    expect(controller.isActivating()).toBe(false);

    const p1 = controller.trigger();
    const p2 = controller.trigger();
    expect(controller.isActivating()).toBe(true);
    expect(executorSpy).toHaveBeenCalledTimes(1);

    const finalRes: ActivateTrialSuccessResult = {
      ok: true,
      code: 'TRIAL_ACTIVATED',
      recovered: false,
      activationId: 'act-concurrent-1',
      internalUserId: 10,
      deviceFingerprint: 'c'.repeat(40),
      trialStartsAt: '2026-12-18T00:00:00.000Z',
      trialExpiresAt: '2026-12-21T00:00:00.000Z',
      receiptToken: 'payload.signature',
    };
    releasePromise(finalRes);

    const [o1, o2] = await Promise.all([p1, p2]);
    expect(o1.deduplicated).toBe(false);
    expect(o2.deduplicated).toBe(true);
    expect(o1.result).toEqual(finalRes);
    expect(o2.result).toEqual(finalRes);
    expect(controller.isActivating()).toBe(false);

    // Activating state disables the CTA button and sets aria-busy="true"
    const activatingHtml = renderToStaticMarkup(
      React.createElement(TrialHandoffView, {
        locale: 'en',
        runtime: {
          mode: 'telegram_webapp',
          isTelegram: true,
          hasInitData: true,
          hasServerlessBridge: true,
          platform: 'android',
          version: '8.0',
          startParam: 'C'.repeat(64),
          displayUserHint: {
            firstName: 'Test',
            lastName: null,
            username: null,
            languageCode: 'en',
            photoUrl: null,
            isPremium: false,
          },
        },
        initialUiState: 'activating',
        onGoBack: () => {},
      })
    );
    expect(activatingHtml).toContain('data-testid="trial-state-activating"');
    expect(activatingHtml).toContain('disabled=""');
    expect(activatingHtml).toContain('aria-busy="true"');
  });

  it('9. Persists Trial state exclusively in tgcloud SQLite tables while Express commercial SQLite remains untouched', async () => {
    const srv = await startExpressBackend({ memberStatus: { ok: true, status: 'member' } });
    const tg = setupTgcloudRuntime({ edPublicKeyPem: srv.edKeys.publicKeyPem });

    const nowSec = Math.floor(Date.now() / 1000);
    const fp160Hex = await generateDeviceFp160();
    const handoff = await issueCompactHandoffToken({
      kid: 0,
      exp: nowSec + 300,
      fp160Hex,
      secretKey: TEST_HANDOFF_SECRET_V0,
    });
    const tgUser = { id: 810009, username: 'isolation_user', first_name: 'Iso' };
    wireMiniAppGlobals({
      baseUrl: srv.baseUrl,
      initData: createSignedTelegramInitData(tgUser, TEST_BOT_TOKEN, nowSec),
      telegramUser: tgUser,
      authDate: nowSec,
      startParam: handoff.token,
    });

    const res = await activateAttestedServerlessTrial({ runtime: detectTelegramRuntime() });
    expect(res.ok).toBe(true);

    // tgcloud SQLite holds Trial activation & device
    const tgTrials = tg.rawSqlite.prepare('SELECT COUNT(*) AS c FROM trial_activations').get() as {
      c: number;
    };
    const tgDevs = tg.rawSqlite.prepare('SELECT COUNT(*) AS c FROM devices').get() as {
      c: number;
    };
    expect(tgTrials.c).toBe(1);
    expect(tgDevs.c).toBe(1);

    // Express commercial SQLite MUST have 0 licenses, 0 subscriptions, 0 orders, 0 devices, and no trial_activations table
    for (const table of ['licenses', 'subscriptions', 'orders', 'devices']) {
      const row = srv.db.prepare(`SELECT COUNT(*) AS c FROM ${table}`).get() as { c: number };
      expect(row.c).toBe(0);
    }
    const trialTable = srv.db
      .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='trial_activations'")
      .get();
    expect(trialTable).toBeUndefined();
  });

  it('10. Never leaks private keys, secrets, or membershipAttestation into UI, browser storage, or Express audit logs', async () => {
    const srv = await startExpressBackend({ memberStatus: { ok: true, status: 'member' } });
    const tg = setupTgcloudRuntime({ edPublicKeyPem: srv.edKeys.publicKeyPem });

    const nowSec = Math.floor(Date.now() / 1000);
    const fp160Hex = await generateDeviceFp160();
    const handoff = await issueCompactHandoffToken({
      kid: 0,
      exp: nowSec + 300,
      fp160Hex,
      secretKey: TEST_HANDOFF_SECRET_V0,
    });
    const tgUser = { id: 810010, username: 'leak_check', first_name: 'LeakCheck' };
    const initData = createSignedTelegramInitData(tgUser, TEST_BOT_TOKEN, nowSec);

    const storageGetSpy = vi.fn(() => null);
    const storageSetSpy = vi.fn();
    let seenAttestation = '';

    wireMiniAppGlobals({
      baseUrl: srv.baseUrl,
      initData,
      telegramUser: tgUser,
      authDate: nowSec,
      startParam: handoff.token,
      storageGetSpy,
      storageSetSpy,
      onAttestationSeen: (tok) => {
        seenAttestation = tok;
      },
    });

    const runtime = detectTelegramRuntime();
    const success = (await activateAttestedServerlessTrial({
      runtime,
    })) as ActivateTrialSuccessResult;
    expect(success.ok).toBe(true);
    expect(seenAttestation.length).toBeGreaterThan(20);
    expect(storageGetSpy).not.toHaveBeenCalled();
    expect(storageSetSpy).not.toHaveBeenCalled();

    // Even if upstream error tries to echo secret material, client redacts it before surfacing UI error
    globalThis.fetch = vi.fn(async () => ({
      ok: false,
      status: 500,
      json: async () => ({
        error: 'SERVER_UNAVAILABLE',
        message: `Leak ${tg.rsaKeys.privateKeyPem}`,
      }),
    })) as unknown as typeof fetch;

    const redactedFail = await activateAttestedServerlessTrial({ runtime });
    expect(redactedFail.ok).toBe(false);
    if (!redactedFail.ok) {
      expect(redactedFail.message).not.toContain('BEGIN PRIVATE KEY');
    }

    // Check rendered HTML across states never contains secrets or attestation
    const edPrivateSnippet = srv.edKeys.privateKeyPem
      .replace(/-----BEGIN PRIVATE KEY-----/g, '')
      .replace(/-----END PRIVATE KEY-----/g, '')
      .replace(/\s+/g, '')
      .slice(0, 20);
    const rsaPrivateSnippet = tg.rsaKeys.privateKeyPem
      .replace(/-----BEGIN PRIVATE KEY-----/g, '')
      .replace(/-----END PRIVATE KEY-----/g, '')
      .replace(/\s+/g, '')
      .slice(0, 20);

    const renderedSuccess = renderToStaticMarkup(
      React.createElement(TrialHandoffView, {
        locale: 'fa',
        runtime,
        initialUiState: 'success',
        initialResult: success,
        onGoBack: () => {},
      })
    );
    const renderedAuthErr = renderToStaticMarkup(
      React.createElement(TrialHandoffView, {
        locale: 'en',
        runtime,
        initialUiState: 'auth_or_rpc_error',
        initialResult: redactedFail,
        onGoBack: () => {},
      })
    );

    const combinedUi = `${renderedSuccess}\n${renderedAuthErr}`;
    for (const sensitive of [
      'BEGIN PRIVATE KEY',
      edPrivateSnippet,
      rsaPrivateSnippet,
      TEST_HANDOFF_SECRET_V0,
      TEST_SESSION_SECRET,
      TEST_BOT_TOKEN,
      seenAttestation,
    ]) {
      expect(combinedUi).not.toContain(sensitive);
    }

    const auditRows = srv.db
      .prepare('SELECT metadata_json FROM audit_logs')
      .all() as Array<{ metadata_json: string }>;
    expect(JSON.stringify(auditRows)).not.toContain(seenAttestation);
    expect(JSON.stringify(auditRows)).not.toContain('BEGIN PRIVATE KEY');
  });
});
