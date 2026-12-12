import fs from 'fs';
import http from 'http';
import path from 'path';
import { afterEach, describe, expect, it } from 'vitest';
import { createApiApp } from '../src/server/app';
import { createOperationalBotDataStore } from '../src/server/bot/runtime/botDataStore';
import { BotRuntimeRouter, type RuntimeBotReply } from '../src/server/bot/runtime/router';
import {
  TelegramBotApiError,
  type GetChatMemberResult,
  type TelegramBotTransport,
  type TelegramInlineKeyboardButton,
} from '../src/server/bot/telegramClient';
import { loadEnv } from '../src/server/config/env';
import { openDatabase } from '../src/server/db/connection';
import { runMigrations } from '../src/server/db/migrator';

function flattenButtons(reply: RuntimeBotReply): TelegramInlineKeyboardButton[] {
  return reply.inlineKeyboard.flat();
}

function assertNoProtectedNavigation(reply: RuntimeBotReply, contextLabel: string): void {
  const buttons = flattenButtons(reply);
  for (const btn of buttons) {
    expect(btn.web_app, `${contextLabel} leaked web_app button`).toBeUndefined();
    if (btn.url) {
      expect(btn.url, `${contextLabel} leaked Mini App startapp URL`).not.toContain('startapp');
      expect(btn.url, `${contextLabel} leaked non-channel URL`).toBe('https://t.me/AMIR_BTC_2024');
    }
    if (btn.callback_data) {
      expect(
        ['menu:home', 'menu:plans', 'menu:status', 'menu:support'].includes(btn.callback_data),
        `${contextLabel} leaked protected callback ${btn.callback_data}`
      ).toBe(false);
    }
  }
}

describe('Phase 1.8.4.3.3 / 1.8.4.3.4 — Legacy Entry Point Closure, Physical Removal & Bot V2 Gate Ordering', () => {
  const cleanups: Array<() => Promise<void> | void> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      const fn = cleanups.pop()!;
      await fn();
    }
  });

  async function startExpressServer(opts?: {
    memberStatus?: GetChatMemberResult | (() => Promise<GetChatMemberResult>);
    webhookSecret?: string;
  }) {
    const db = openDatabase(':memory:');
    runMigrations(db);
    const botOpDb = openDatabase(':memory:');
    cleanups.push(() => {
      db.close();
      botOpDb.close();
    });

    const sentMessages: Array<{ chatId: number; text: string }> = [];
    let currentMemberStatus: GetChatMemberResult | (() => Promise<GetChatMemberResult>) =
      opts?.memberStatus ?? { ok: true, status: 'left' };

    const botClient: TelegramBotTransport = {
      sendMessage: async (req) => {
        sentMessages.push({ chatId: req.chatId, text: req.text });
        return { ok: true, messageId: sentMessages.length };
      },
      answerCallbackQuery: async () => ({ ok: true }),
      getChatMember: async () =>
        typeof currentMemberStatus === 'function' ? currentMemberStatus() : currentMemberStatus,
    };

    const botDataStore = createOperationalBotDataStore({
      operationalDb: botOpDb,
      botClient,
    });

    const webhookSecret = opts?.webhookSecret ?? 'phase-18433-webhook-secret-999';
    const env = loadEnv({
      NODE_ENV: 'test',
      APP_URL: 'https://miniapp.edge-license.example',
      TELEGRAM_WEBHOOK_SECRET: webhookSecret,
      TELEGRAM_BOT_SEND_ENABLED: 'false',
      PAYMENT_VERIFICATION_MODE: 'DRY_RUN',
      LICENSE_ISSUANCE_MODE: 'DRY_RUN',
      RATE_LIMIT_ENABLED: 'false',
    });

    const app = createApiApp({
      db,
      env,
      botClient,
      botOperationalDb: botOpDb,
      botDataStore,
    });

    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    cleanups.push(() => new Promise<void>((resolve) => server.close(() => resolve())));
    const addr = server.address();
    if (!addr || typeof addr === 'string') throw new Error('Bind failed');

    return {
      app,
      db,
      botOpDb,
      botDataStore,
      baseUrl: `http://127.0.0.1:${addr.port}`,
      webhookSecret,
      sentMessages,
      setMemberStatus: (next: GetChatMemberResult | (() => Promise<GetChatMemberResult>)) => {
        currentMemberStatus = next;
      },
    };
  }

  it('permanently disables legacy Express /api/v1/bot/webhook (410 Gone) and blocks every legacy commercial command', async () => {
    const srv = await startExpressServer({ memberStatus: { ok: true, status: 'left' } });

    const legacyCommercialPayloads: Array<Record<string, unknown>> = [
      {
        update_id: 1,
        message: { message_id: 1, from: { id: 880001, first_name: 'Bypass' }, chat: { id: 880001, type: 'private' }, text: '/start' },
      },
      {
        update_id: 2,
        message: { message_id: 2, from: { id: 880001, first_name: 'Bypass' }, chat: { id: 880001, type: 'private' }, text: '/plans' },
      },
      {
        update_id: 3,
        message: { message_id: 3, from: { id: 880001, first_name: 'Bypass' }, chat: { id: 880001, type: 'private' }, text: '/buy EDGE_1M' },
      },
      {
        update_id: 4,
        callback_query: { id: 'cb-buy', from: { id: 880001, first_name: 'Bypass' }, data: 'buy:EDGE_1M' },
      },
      {
        update_id: 5,
        message: { message_id: 5, from: { id: 880001, first_name: 'Bypass' }, chat: { id: 880001, type: 'private' }, text: '/renew' },
      },
      {
        update_id: 6,
        message: { message_id: 6, from: { id: 880001, first_name: 'Bypass' }, chat: { id: 880001, type: 'private' }, text: '/upgrade' },
      },
      {
        update_id: 7,
        message: { message_id: 7, from: { id: 880001, first_name: 'Bypass' }, chat: { id: 880001, type: 'private' }, text: '/ticket Bypass | Unverified user' },
      },
      {
        update_id: 8,
        message: { message_id: 8, from: { id: 880001, first_name: 'Bypass' }, chat: { id: 880001, type: 'private' }, text: '/admin' },
      },
    ];

    for (const payload of legacyCommercialPayloads) {
      const res = await fetch(`${srv.baseUrl}/api/v1/bot/webhook`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Telegram-Bot-Api-Secret-Token': srv.webhookSecret,
        },
        body: JSON.stringify(payload),
      });
      expect(res.status).toBe(410);
      const body = (await res.json()) as { ok: boolean; error: string; replacement: string };
      expect(body.ok).toBe(false);
      expect(body.error).toBe('LEGACY_BOT_WEBHOOK_DECOMMISSIONED');
      expect(body.replacement).toBe('/api/v1/bot/v2/webhook');
    }

    // Non-POST methods on legacy path are also 410 Gone
    const getLegacy = await fetch(`${srv.baseUrl}/api/v1/bot/webhook`);
    expect(getLegacy.status).toBe(410);

    // Zero Express commercial SQLite mutations and zero outbound Bot API calls
    expect((srv.db.prepare('SELECT COUNT(*) AS cnt FROM users').get() as { cnt: number }).cnt).toBe(0);
    expect((srv.db.prepare('SELECT COUNT(*) AS cnt FROM orders').get() as { cnt: number }).cnt).toBe(0);
    expect((srv.db.prepare('SELECT COUNT(*) AS cnt FROM support_tickets').get() as { cnt: number }).cnt).toBe(0);
    expect(srv.sentMessages.length).toBe(0);

    // Meanwhile Bot V2 at /api/v1/bot/v2/webhook remains fully operational and enforces @AMIR_BTC_2024
    const v2Start = await fetch(`${srv.baseUrl}/api/v1/bot/v2/webhook`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Telegram-Bot-Api-Secret-Token': srv.webhookSecret,
      },
      body: JSON.stringify({
        update_id: 1001,
        message: {
          message_id: 1,
          from: { id: 880001, first_name: 'MemberCandidate' },
          chat: { id: 880001, type: 'private' },
          text: '/start',
        },
      }),
    });
    expect(v2Start.status).toBe(200);
    expect(srv.sentMessages.length).toBe(1);
  });

  it('verifies static and runtime route registration: legacy handler is unmounted and staging setup script targets Bot V2', async () => {
    const srv = await startExpressServer();

    // Runtime Express router stack inspection
    const routerStack = (srv.app as unknown as { _router?: { stack?: Array<{ route?: { path?: string; methods?: Record<string, boolean> } }> } })._router?.stack ?? [];
    const registeredPaths = routerStack
      .filter((layer) => layer.route?.path)
      .map((layer) => ({
        path: layer.route!.path!,
        methods: Object.keys(layer.route!.methods ?? {}),
      }));

    const v2Route = registeredPaths.find((r) => r.path === '/api/v1/bot/v2/webhook');
    expect(v2Route).toBeDefined();
    expect(v2Route?.methods).toContain('post');

    // Static check: src/server/app.ts must NOT import or invoke legacy createTelegramWebhookHandler or EdgeBotRouter
    const appSource = fs.readFileSync(path.resolve(process.cwd(), 'src/server/app.ts'), 'utf8');
    expect(appSource).not.toContain('createTelegramWebhookHandler');
    expect(appSource).not.toContain('EdgeBotRouter');
    expect(appSource).toContain('LEGACY_BOT_WEBHOOK_DECOMMISSIONED');

    // Staging setup script must point to Bot V2 webhook, never legacy /api/v1/bot/webhook
    const setupScript = fs.readFileSync(path.resolve(process.cwd(), 'deploy/setup-staging-bot.sh'), 'utf8');
    expect(setupScript).toContain('/api/v1/bot/v2/webhook');
    expect(setupScript).not.toMatch(/\/api\/v1\/bot\/webhook(?![/a-z0-9_-])/);
  });

  it('verifies physical removal of obsolete D1 cloudflare-worker and legacy Bot V1 modules while preserving active gateway and Bot V2', () => {
    const removedPaths = [
      'cloudflare-worker',
      'cloudflare-worker/wrangler.toml',
      'cloudflare-worker/src/index.ts',
      'cloudflare-worker/src/telegramBot.ts',
      'cloudflare-worker/migrations/0001_path_b1_d1_schema.sql',
      'tests/pathB1.staging.test.ts',
      'docs/PATH_B1_ARCHITECTURE_AND_STAGING.md',
      'src/server/bot/commands.ts',
      'src/server/bot/webhookHandler.ts',
    ];
    for (const relPath of removedPaths) {
      expect(fs.existsSync(path.resolve(process.cwd(), relPath)), `${relPath} should be deleted`).toBe(false);
    }

    const preservedPaths = [
      'cloudflare-gateway/wrangler.toml',
      'cloudflare-gateway/src/index.ts',
      'src/server/bot/telegramClient.ts',
      'src/server/bot/runtime/webhookRuntime.ts',
      'src/server/bot/runtime/channelGate.ts',
      'src/server/bot/runtime/router.ts',
      'src/server/bot/runtime/htmlEscape.ts',
      'tgcloud/endpoints/activateTrial.js',
    ];
    for (const relPath of preservedPaths) {
      expect(fs.existsSync(path.resolve(process.cwd(), relPath)), `${relPath} must remain active`).toBe(true);
    }
  });

  it('enforces Bot V2 gate ordering: maintenance mode, malformed input, actor replay, and all non-member responses never leak protected navigation', async () => {
    const botOpDb = openDatabase(':memory:');
    cleanups.push(() => {
      botOpDb.close();
    });

    let memberMode: 'left' | 'unavailable' | 'member' = 'left';
    const store = createOperationalBotDataStore({
      operationalDb: botOpDb,
      botClient: {
        getChatMember: async () => {
          if (memberMode === 'unavailable') {
            throw new TelegramBotApiError('TELEGRAM_API_ERROR_getChatMember_500', 'Upstream down', {
              method: 'getChatMember',
              statusCode: 500,
              retryable: true,
            });
          }
          return { ok: true, status: memberMode };
        },
      },
    });

    const router = new BotRuntimeRouter(store, {
      miniAppUrl: 'https://miniapp.edge-license.example',
    });

    // --- 1. Maintenance mode MUST NOT expose Mini App web_app button to unverified users ---
    await store.operational.setMaintenanceState({
      enabled: true,
      actorTelegramId: '831704732',
      notice: 'Scheduled security upgrade',
    });

    // Un-onboarded non-member during maintenance
    const maintUnonboarded = await router.handlePrivateUpdate({
      updateId: 6001,
      kind: 'message',
      chatId: 910101,
      chatType: 'private',
      actorTelegramId: '910101',
      actorFirstName: 'NonMember',
      rawTextOrData: '/start',
    });
    expect(maintUnonboarded.text).toContain('Scheduled security upgrade');
    expect(maintUnonboarded.inlineKeyboard).toEqual([]);
    assertNoProtectedNavigation(maintUnonboarded, 'maintenance un-onboarded');

    // Onboarded non-member during maintenance
    await store.operational.setChatLocale('910101', 'en');
    const maintNonMember = await router.handlePrivateUpdate({
      updateId: 6002,
      kind: 'message',
      chatId: 910101,
      chatType: 'private',
      actorTelegramId: '910101',
      actorFirstName: 'NonMember',
      rawTextOrData: '/menu',
    });
    expect(maintNonMember.inlineKeyboard).toEqual([]);
    assertNoProtectedNavigation(maintNonMember, 'maintenance non-member');

    // Turn off maintenance for remaining gate-ordering checks
    await store.operational.setMaintenanceState({
      enabled: false,
      actorTelegramId: '831704732',
    });

    // --- 2. Malformed raw input (control chars) MUST NOT return Main Menu before membership verification ---
    const malformedMsgNonMember = await router.handlePrivateUpdate({
      updateId: 6003,
      kind: 'message',
      chatId: 910101,
      chatType: 'private',
      actorTelegramId: '910101',
      actorFirstName: 'NonMember',
      rawTextOrData: '/start\u0000bypass',
    });
    assertNoProtectedNavigation(malformedMsgNonMember, 'malformed message non-member');
    expect(flattenButtons(malformedMsgNonMember).some((b) => b.callback_data === 'gate:verify:910101')).toBe(
      true
    );

    const malformedCbNonMember = await router.handlePrivateUpdate({
      updateId: 6004,
      kind: 'callback_query',
      chatId: 910101,
      chatType: 'private',
      actorTelegramId: '910101',
      actorFirstName: 'NonMember',
      rawTextOrData: 'menu:plans\u0007bad',
      callbackQueryId: 'cb-malformed-1',
      callbackMessageId: 10,
    });
    assertNoProtectedNavigation(malformedCbNonMember, 'malformed callback non-member');
    expect(flattenButtons(malformedCbNonMember).some((b) => b.callback_data === 'gate:verify:910101')).toBe(
      true
    );

    // Malformed input when Telegram API is unavailable -> fail closed, zero protected buttons
    memberMode = 'unavailable';
    const malformedUnavailable = await router.handlePrivateUpdate({
      updateId: 6005,
      kind: 'message',
      chatId: 910102,
      chatType: 'private',
      actorTelegramId: '910102',
      actorFirstName: 'UnavailableUser',
      rawTextOrData: '/start',
    });
    await store.operational.setChatLocale('910102', 'en');
    const malformedUnavailAfterLocale = await router.handlePrivateUpdate({
      updateId: 6006,
      kind: 'message',
      chatId: 910102,
      chatType: 'private',
      actorTelegramId: '910102',
      actorFirstName: 'UnavailableUser',
      rawTextOrData: 'hello\u0000world',
    });
    assertNoProtectedNavigation(malformedUnavailable, 'onboarding unavailable');
    assertNoProtectedNavigation(malformedUnavailAfterLocale, 'malformed message unavailable');

    // --- 3. Actor-mismatched lang:set:* replay by non-member with saved locale MUST NOT leak Main Menu ---
    memberMode = 'left';
    const replayLangMismatch = await router.handlePrivateUpdate({
      updateId: 6007,
      kind: 'callback_query',
      chatId: 910101,
      chatType: 'private',
      actorTelegramId: '910101',
      actorFirstName: 'NonMember',
      rawTextOrData: 'lang:set:en:999999',
      callbackQueryId: 'cb-replay-1',
      callbackMessageId: 11,
    });
    expect(replayLangMismatch.inlineKeyboard).toEqual([]);
    assertNoProtectedNavigation(replayLangMismatch, 'lang:set actor mismatch replay');

    // --- 4. Non-member responses across allowed public & blocked commands NEVER leak protected navigation ---
    const nonMemberInputs: Array<{ kind: 'message' | 'callback_query'; raw: string }> = [
      { kind: 'message', raw: '/language' },
      { kind: 'callback_query', raw: 'menu:language' },
      { kind: 'message', raw: '/help' },
      { kind: 'callback_query', raw: 'menu:help' },
      { kind: 'message', raw: '/terms' },
      { kind: 'message', raw: '/privacy' },
      { kind: 'message', raw: '/start' },
      { kind: 'message', raw: '/start trial_abc123' },
      { kind: 'message', raw: '/menu' },
      { kind: 'message', raw: '/plans' },
      { kind: 'message', raw: '/buy EDGE_1M' },
      { kind: 'message', raw: '/unknowncmd' },
      { kind: 'callback_query', raw: 'menu:home' },
      { kind: 'callback_query', raw: 'menu:plans' },
      { kind: 'callback_query', raw: 'unknown:callback' },
    ];

    let uid = 6100;
    for (const item of nonMemberInputs) {
      const reply = await router.handlePrivateUpdate({
        updateId: ++uid,
        kind: item.kind,
        chatId: 910101,
        chatType: 'private',
        actorTelegramId: '910101',
        actorFirstName: 'NonMember',
        rawTextOrData: item.raw,
        callbackQueryId: item.kind === 'callback_query' ? `cb-${uid}` : undefined,
        callbackMessageId: item.kind === 'callback_query' ? 20 : undefined,
      });
      assertNoProtectedNavigation(reply, `non-member ${item.kind}:${item.raw}`);
    }

    // --- 5. Once user joins @AMIR_BTC_2024 and clicks explicit Verify, Main Menu unlocks and malformed input shows Main Menu ---
    memberMode = 'member';
    const verifiedReply = await router.handlePrivateUpdate({
      updateId: 6200,
      kind: 'callback_query',
      chatId: 910101,
      chatType: 'private',
      actorTelegramId: '910101',
      actorFirstName: 'VerifiedMember',
      rawTextOrData: 'gate:verify:910101',
      callbackQueryId: 'cb-verify-ok',
      callbackMessageId: 21,
    });
    expect(flattenButtons(verifiedReply).some((b) => Boolean(b.web_app?.url))).toBe(true);

    const malformedMemberReply = await router.handlePrivateUpdate({
      updateId: 6201,
      kind: 'message',
      chatId: 910101,
      chatType: 'private',
      actorTelegramId: '910101',
      actorFirstName: 'VerifiedMember',
      rawTextOrData: '/menu\u0000bad',
    });
    expect(malformedMemberReply.text).toContain('/menu');
    expect(flattenButtons(malformedMemberReply).some((b) => Boolean(b.web_app?.url))).toBe(true);
  });
});
