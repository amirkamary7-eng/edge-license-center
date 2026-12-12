import crypto from 'crypto';
import http from 'http';
import { afterEach, describe, expect, it } from 'vitest';
import { createApiApp } from '../src/server/app';
import {
  TelegramBotApiClient,
  type TelegramBotTransport,
} from '../src/server/bot/telegramClient';
import { loadEnv, type ServerEnv } from '../src/server/config/env';
import { openDatabase, type SqliteDb } from '../src/server/db/connection';
import { runMigrations } from '../src/server/db/migrator';
import { UserRepository } from '../src/server/modules/users/userRepository';
import { generateEphemeralRsaKeyPair } from '../src/server/security/rsaSigner';
import { createSignedTelegramInitData } from '../src/server/security/telegramAuth';

async function startTestServer(
  envOverrides: Record<string, string | undefined>,
  options?: { botClient?: TelegramBotTransport }
): Promise<{
  db: SqliteDb;
  env: ServerEnv;
  baseUrl: string;
  close: () => Promise<void>;
}> {
  const db = openDatabase(':memory:');
  runMigrations(db);
  const env = loadEnv({
    NODE_ENV: 'test',
    PAYMENT_VERIFICATION_MODE: 'DRY_RUN',
    LICENSE_ISSUANCE_MODE: 'DRY_RUN',
    RATE_LIMIT_ENABLED: 'false',
    ...envOverrides,
  });
  const botClient: TelegramBotTransport = options?.botClient ?? {
    sendMessage: async () => ({ ok: true, messageId: 1 }),
    answerCallbackQuery: async () => ({ ok: true }),
    getChatMember: async () => ({ ok: true, status: 'member' }),
  };
  const app = createApiApp({ db, env, botClient });
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address();
  if (!addr || typeof addr === 'string') throw new Error('Bind failed');
  return {
    db,
    env,
    baseUrl: `http://127.0.0.1:${addr.port}`,
    close: async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      db.close();
    },
  };
}

describe('Phase 1 Security Hardening, RBAC Matrix, Bot Transport & Gateway HMAC Suite', () => {
  const cleanups: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      const fn = cleanups.pop()!;
      await fn();
    }
  });

  it('fails closed (503) when TELEGRAM_WEBHOOK_SECRET or GATEWAY_SHARED_SECRET are empty', async () => {
    const srv = await startTestServer({
      TELEGRAM_WEBHOOK_SECRET: '',
      GATEWAY_SHARED_SECRET: '',
    });
    cleanups.push(srv.close);

    const legacyWebhookRes = await fetch(`${srv.baseUrl}/api/v1/bot/webhook`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ update_id: 1 }),
    });
    expect(legacyWebhookRes.status).toBe(410);

    const webhookRes = await fetch(`${srv.baseUrl}/api/v1/bot/v2/webhook`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ update_id: 1 }),
    });
    expect(webhookRes.status).toBe(503);
    const whBody = (await webhookRes.json()) as { error: string };
    expect(whBody.error).toBe('WEBHOOK_SECRET_NOT_CONFIGURED');

    const gatewayRes = await fetch(`${srv.baseUrl}/api/v1/gateway/validate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        licenseKey: 'EDGE-1111-2222-3333-4444',
        deviceFingerprint: 'android-device-001',
      }),
    });
    expect(gatewayRes.status).toBe(503);
    const gwBody = (await gatewayRes.json()) as { error: string };
    expect(gwBody.error).toBe('GATEWAY_SECRET_NOT_CONFIGURED');
  });

  it('defaults ALLOW_PHASE0_PREVIEW_SESSION to false and NEVER grants admin privileges when explicitly enabled', async () => {
    // 1. Default env must have preview disabled -> 401
    const defaultEnv = loadEnv({});
    expect(defaultEnv.ALLOW_PHASE0_PREVIEW_SESSION).toBe(false);

    const lockedSrv = await startTestServer({});
    cleanups.push(lockedSrv.close);
    const lockedMe = await fetch(`${lockedSrv.baseUrl}/api/v1/me`);
    expect(lockedMe.status).toBe(401);

    // 2. Even when explicitly enabled in dev/test, preview user has ZERO admin privileges
    const previewSrv = await startTestServer({
      ALLOW_PHASE0_PREVIEW_SESSION: 'true',
    });
    cleanups.push(previewSrv.close);

    const meRes = await fetch(`${previewSrv.baseUrl}/api/v1/me`);
    expect(meRes.status).toBe(200);
    const me = (await meRes.json()) as { adminRole: string | null; permissions: string[] };
    expect(me.adminRole).toBeNull();
    expect(me.permissions).toEqual([]);

    const adminRes = await fetch(`${previewSrv.baseUrl}/api/v1/admin/dashboard`);
    expect(adminRes.status).toBe(403);
  });

  it('enforces single-use Telegram initData anti-replay on /api/v1/auth/telegram and accepts resulting Bearer token', async () => {
    const botToken = '111222333:SESSION_TEST_TOKEN';
    const srv = await startTestServer({
      TELEGRAM_BOT_TOKEN: botToken,
      SESSION_SECRET: 'test-session-secret-0123456789abcdef',
    });
    cleanups.push(srv.close);

    const initData = createSignedTelegramInitData(
      { id: 444555666, first_name: 'SessionUser', username: 'session_u' },
      botToken
    );

    const firstExchange = await fetch(`${srv.baseUrl}/api/v1/auth/telegram`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Telegram-Init-Data': initData },
    });
    expect(firstExchange.status).toBe(200);
    const { token } = (await firstExchange.json()) as { token: string };
    expect(token.startsWith('edge1.')).toBe(true);

    // Replaying the exact same initData MUST be blocked with 401
    const replayExchange = await fetch(`${srv.baseUrl}/api/v1/auth/telegram`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Telegram-Init-Data': initData },
    });
    expect(replayExchange.status).toBe(401);
    expect(((await replayExchange.json()) as { error: string }).error).toBe(
      'TELEGRAM_INIT_DATA_REPLAYED'
    );

    // Bearer session token works on protected endpoints
    const meRes = await fetch(`${srv.baseUrl}/api/v1/me`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(meRes.status).toBe(200);
    const me = (await meRes.json()) as { authMode: string; user: { telegram_id: string } };
    expect(me.authMode).toBe('bearer_session');
    expect(me.user.telegram_id).toBe('444555666');
  });

  it('enforces HTTP Idempotency-Key replay caching, 409 payload conflict, and sliding-window rate limiting (429)', async () => {
    const botToken = '111222333:IDEM_RATE_TOKEN';
    const srv = await startTestServer({
      TELEGRAM_BOT_TOKEN: botToken,
      RATE_LIMIT_ENABLED: 'true',
    });
    cleanups.push(srv.close);

    const initData = createSignedTelegramInitData(
      { id: 7001001, first_name: 'IdemUser' },
      botToken
    );

    // 1. Same Idempotency-Key + same payload returns exact same order without creating a second row
    const key = 'idem-order-key-0001';
    const r1 = await fetch(`${srv.baseUrl}/api/v1/orders`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Telegram-Init-Data': initData,
        'Idempotency-Key': key,
      },
      body: JSON.stringify({ planCode: 'EDGE_1M' }),
    });
    expect(r1.status).toBe(201);
    const body1 = (await r1.json()) as { order: { order_code: string } };

    const r2 = await fetch(`${srv.baseUrl}/api/v1/orders`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Telegram-Init-Data': initData,
        'Idempotency-Key': key,
      },
      body: JSON.stringify({ planCode: 'EDGE_1M' }),
    });
    expect(r2.status).toBe(201);
    expect(r2.headers.get('x-idempotent-replayed')).toBe('true');
    const body2 = (await r2.json()) as { order: { order_code: string } };
    expect(body2.order.order_code).toBe(body1.order.order_code);

    // 2. Reusing Idempotency-Key with a DIFFERENT payload returns 409
    const rConflict = await fetch(`${srv.baseUrl}/api/v1/orders`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Telegram-Init-Data': initData,
        'Idempotency-Key': key,
      },
      body: JSON.stringify({ planCode: 'EDGE_12M' }),
    });
    expect(rConflict.status).toBe(409);

    // 3. Exceeding sensitive write rate limit (15/min) triggers 429 + Retry-After
    let hit429 = false;
    for (let i = 0; i < 18; i++) {
      const resp = await fetch(`${srv.baseUrl}/api/v1/auth/telegram`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ initData: 'invalid' }),
      });
      if (resp.status === 429) {
        expect(resp.headers.get('retry-after')).toBeTruthy();
        hit429 = true;
        break;
      }
    }
    expect(hit429).toBe(true);
  });

  it('enforces all 5 RBAC roles across admin endpoints and prevents removing/demoting the last super_admin', async () => {
    const botToken = '111222333:RBAC_TEST_TOKEN';
    const superTg = '800000001';
    const srv = await startTestServer({
      TELEGRAM_BOT_TOKEN: botToken,
      BOOTSTRAP_SUPER_ADMIN_TELEGRAM_ID: superTg,
    });
    cleanups.push(srv.close);

    const users = new UserRepository(srv.db);
    const makeRoleHeaders = (tgId: string, role?: 'admin' | 'finance' | 'support' | 'auditor') => {
      if (role) {
        const u = users.upsertFromTelegram({ telegramId: tgId, firstName: role });
        users.ensureAdminRole(u.id, tgId, role);
      }
      return {
        'Content-Type': 'application/json',
        'X-Telegram-Init-Data': createSignedTelegramInitData(
          { id: Number(tgId), first_name: role ?? 'super' },
          botToken
        ),
      };
    };

    const superHeaders = makeRoleHeaders(superTg);
    const adminHeaders = makeRoleHeaders('800000002', 'admin');
    const financeHeaders = makeRoleHeaders('800000003', 'finance');
    const supportHeaders = makeRoleHeaders('800000004', 'support');
    const auditorHeaders = makeRoleHeaders('800000005', 'auditor');

    // Finance can read financial report, CANNOT modify plans or admins
    expect(
      (await fetch(`${srv.baseUrl}/api/v1/admin/reports/finance`, { headers: financeHeaders })).status
    ).toBe(200);
    expect(
      (
        await fetch(`${srv.baseUrl}/api/v1/admin/plans/EDGE_1M`, {
          method: 'PATCH',
          headers: financeHeaders,
          body: JSON.stringify({ isActive: false }),
        })
      ).status
    ).toBe(403);

    // Support can read tickets/users, CANNOT read finance or write admins
    expect(
      (await fetch(`${srv.baseUrl}/api/v1/admin/tickets`, { headers: supportHeaders })).status
    ).toBe(200);
    expect(
      (await fetch(`${srv.baseUrl}/api/v1/admin/reports/finance`, { headers: supportHeaders })).status
    ).toBe(403);

    // Auditor can read security logs, CANNOT mutate user status
    expect(
      (await fetch(`${srv.baseUrl}/api/v1/admin/reports/security`, { headers: auditorHeaders })).status
    ).toBe(200);
    expect(
      (
        await fetch(`${srv.baseUrl}/api/v1/admin/users/1/status`, {
          method: 'PATCH',
          headers: auditorHeaders,
          body: JSON.stringify({ status: 'suspended' }),
        })
      ).status
    ).toBe(403);

    // Admin can update user status, CANNOT modify plans or assign admin roles
    expect(
      (
        await fetch(`${srv.baseUrl}/api/v1/admin/users/4/status`, {
          method: 'PATCH',
          headers: adminHeaders,
          body: JSON.stringify({ status: 'active' }),
        })
      ).status
    ).toBe(200);
    expect(
      (
        await fetch(`${srv.baseUrl}/api/v1/admin/plans/EDGE_1M`, {
          method: 'PATCH',
          headers: adminHeaders,
          body: JSON.stringify({ isActive: false }),
        })
      ).status
    ).toBe(403);
    expect(
      (
        await fetch(`${srv.baseUrl}/api/v1/admin/admins`, {
          method: 'POST',
          headers: adminHeaders,
          body: JSON.stringify({ telegramId: '800000004', role: 'admin' }),
        })
      ).status
    ).toBe(403);

    // Super Admin CAN toggle plan visibility
    expect(
      (
        await fetch(`${srv.baseUrl}/api/v1/admin/plans/EDGE_1M`, {
          method: 'PATCH',
          headers: superHeaders,
          body: JSON.stringify({ isActive: false }),
        })
      ).status
    ).toBe(200);

    // Super Admin CANNOT demote or deactivate the last active super_admin
    const demoteLastRes = await fetch(`${srv.baseUrl}/api/v1/admin/admins`, {
      method: 'POST',
      headers: superHeaders,
      body: JSON.stringify({ telegramId: superTg, role: 'admin' }),
    });
    expect(demoteLastRes.status).toBe(409);
    expect(((await demoteLastRes.json()) as { error: string }).error).toBe(
      'CANNOT_REMOVE_LAST_SUPER_ADMIN'
    );

    const superAdminRow = srv.db
      .prepare(`SELECT id FROM admins WHERE telegram_id = ?`)
      .get(superTg) as { id: number };
    const deactivateLastRes = await fetch(
      `${srv.baseUrl}/api/v1/admin/admins/${superAdminRow.id}/deactivate`,
      { method: 'PATCH', headers: superHeaders }
    );
    expect(deactivateLastRes.status).toBe(409);
  });

  it('decommissions legacy Bot V1 webhook (410), routes Bot V2 commands safely with deduplication, and dispatches Bot API calls', async () => {
    const sentMessages: Array<{ chatId: number; text: string }> = [];
    const answeredCallbacks: string[] = [];

    const mockBotClient: TelegramBotTransport = {
      sendMessage: async (req) => {
        sentMessages.push({ chatId: req.chatId, text: req.text });
        return { ok: true, messageId: sentMessages.length };
      },
      answerCallbackQuery: async (req) => {
        answeredCallbacks.push(req.callbackQueryId);
        return { ok: true };
      },
      getChatMember: async () => ({ ok: true, status: 'member' }),
    };

    const secret = 'bot-webhook-secret-phase1';
    const srv = await startTestServer(
      { TELEGRAM_WEBHOOK_SECRET: secret },
      { botClient: mockBotClient }
    );
    cleanups.push(srv.close);

    // 0. Legacy webhook returns 410 and never writes Express commercial tables
    const legacyTicketRes = await fetch(`${srv.baseUrl}/api/v1/bot/webhook`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Telegram-Bot-Api-Secret-Token': secret,
      },
      body: JSON.stringify({
        update_id: 5000,
        message: {
          message_id: 1,
          from: { id: 910001, first_name: 'BotBuyer' },
          chat: { id: 910001, type: 'private' },
          text: '/ticket Bypass | Must not create ticket',
        },
      }),
    });
    expect(legacyTicketRes.status).toBe(410);
    const ticketCount = (
      srv.db.prepare('SELECT COUNT(*) AS cnt FROM support_tickets').get() as { cnt: number }
    ).cnt;
    expect(ticketCount).toBe(0);

    const postV2Update = (payload: Record<string, unknown>) =>
      fetch(`${srv.baseUrl}/api/v1/bot/v2/webhook`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Telegram-Bot-Api-Secret-Token': secret,
        },
        body: JSON.stringify(payload),
      });

    // 1. Bot V2 mention normalized `/start@EDGE_LicenceBot` + Bot API sendMessage called
    const startRes = await postV2Update({
      update_id: 5001,
      message: {
        message_id: 1,
        from: { id: 910001, first_name: 'BotBuyer' },
        chat: { id: 910001, type: 'private' },
        text: '/start@EDGE_LicenceBot',
      },
    });
    expect(startRes.status).toBe(200);
    expect(sentMessages.length).toBe(1);
    expect(sentMessages[0].text).toContain('EDGE LICENSE CENTER');

    // 2. Duplicate update_id deduplicated cleanly (no duplicate reply dispatched)
    const dupRes = await postV2Update({
      update_id: 5001,
      message: {
        message_id: 1,
        from: { id: 910001, first_name: 'BotBuyer' },
        chat: { id: 910001, type: 'private' },
        text: '/start@EDGE_LicenceBot',
      },
    });
    expect(dupRes.status).toBe(200);
    expect(((await dupRes.json()) as { duplicate?: boolean }).duplicate).toBe(true);
    expect(sentMessages.length).toBe(1);

    // 3. Language selection callback triggers answerCallbackQuery and unlocks menu for member
    const cbRes = await postV2Update({
      update_id: 5003,
      callback_query: {
        id: 'cb-query-777',
        from: { id: 910001, first_name: 'BotBuyer' },
        data: 'lang:set:en:910001',
        message: { message_id: 3, chat: { id: 910001, type: 'private' } },
      },
    });
    expect(cbRes.status).toBe(200);
    expect(answeredCallbacks).toContain('cb-query-777');
    expect(
      (srv.db.prepare('SELECT COUNT(*) AS cnt FROM support_tickets').get() as { cnt: number }).cnt
    ).toBe(0);
  });

  it('enforces Express gateway HMAC signing verification', async () => {
    const gatewaySecret = 'worker-origin-hmac-secret-2026';
    const { privateKeyPem, publicKeyPem } = generateEphemeralRsaKeyPair();
    const srv = await startTestServer({
      GATEWAY_SHARED_SECRET: gatewaySecret,
      LICENSE_ISSUANCE_MODE: 'LIVE',
      RSA_PRIVATE_KEY_PEM: privateKeyPem,
      RSA_PUBLIC_KEY_PEM: publicKeyPem,
    });
    cleanups.push(srv.close);

    // 1. Express /api/v1/gateway/validate accepts validly HMAC-signed requests
    const payload = JSON.stringify({
      licenseKey: 'EDGE-1111-2222-3333-4444',
      deviceFingerprint: 'android-worker-fp-01',
    });
    const nowTs = String(Math.floor(Date.now() / 1000));
    const validSig = crypto
      .createHmac('sha256', gatewaySecret)
      .update(`${nowTs}.${payload}`)
      .digest('hex');

    const forwarded = await fetch(`${srv.baseUrl}/api/v1/gateway/validate`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Edge-Gateway-Secret': gatewaySecret,
        'X-Edge-Timestamp': nowTs,
        'X-Edge-Signature': validSig,
        'X-Forwarded-Client-IP': '198.51.100.10',
      },
      body: payload,
    });
    expect(forwarded.status).toBe(200);
    const forwardedJson = (await forwarded.json()) as { valid: boolean; reason: string };
    expect(forwardedJson.valid).toBe(false);
    expect(forwardedJson.reason).toBe('LICENSE_NOT_FOUND');

    // 3. Tampered HMAC signature directly to backend rejected with 401
    const badHmacRes = await fetch(`${srv.baseUrl}/api/v1/gateway/validate`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Edge-Gateway-Secret': gatewaySecret,
        'X-Edge-Timestamp': nowTs,
        'X-Edge-Signature': crypto
          .createHmac('sha256', 'wrong-key')
          .update(`${nowTs}.${payload}`)
          .digest('hex'),
      },
      body: payload,
    });
    expect(badHmacRes.status).toBe(401);
  });

  it('serializes TelegramBotApiClient sendMessage and answerCallbackQuery over mocked fetch transport', async () => {
    const calls: Array<{ url: string; body: Record<string, unknown> }> = [];
    const client = new TelegramBotApiClient('12345:MOCK_BOT_TOKEN', {
      apiRoot: 'https://mock-telegram.local',
      fetchImpl: async (input, init) => {
        calls.push({
          url: String(input),
          body: JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>,
        });
        return new Response(JSON.stringify({ ok: true, result: { message_id: 42 } }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      },
    });

    const msgRes = await client.sendMessage({
      chatId: 910001,
      text: '<b>EDGE</b>',
      inlineKeyboard: [[{ text: 'Plans', callback_data: 'menu:plans' }]],
    });
    expect(msgRes.ok).toBe(true);
    expect(msgRes.messageId).toBe(42);
    expect(calls[0].url).toBe('https://mock-telegram.local/bot12345:MOCK_BOT_TOKEN/sendMessage');
    expect(calls[0].body.chat_id).toBe(910001);
    expect(calls[0].body.parse_mode).toBe('HTML');

    const cbRes = await client.answerCallbackQuery({
      callbackQueryId: 'cb-999',
      text: 'Done',
    });
    expect(cbRes.ok).toBe(true);
    expect(calls[1].url).toBe(
      'https://mock-telegram.local/bot12345:MOCK_BOT_TOKEN/answerCallbackQuery'
    );
    expect(calls[1].body.callback_query_id).toBe('cb-999');
  });
});
