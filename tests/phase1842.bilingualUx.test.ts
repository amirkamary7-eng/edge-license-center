import fs from 'fs';
import http from 'http';
import os from 'os';
import path from 'path';
import { afterEach, describe, expect, it } from 'vitest';
import { parseStartParam } from '../src/client/navigation/router';
import { detectTelegramRuntime } from '../src/client/telegram/webAppBridge';
import { createApiApp } from '../src/server/app';
import { createOperationalBotDataStore } from '../src/server/bot/runtime/botDataStore';
import {
  BOTFATHER_COMMANDS_DEFAULT,
  BOTFATHER_COMMANDS_EN,
  BOTFATHER_COMMANDS_FA,
  buildBotFatherCommandPayloads,
  buildBotFatherMenuButtonSpec,
} from '../src/server/bot/runtime/botFatherConfig';
import {
  buildMiniAppWebAppUrl,
  buildTelegramStartAppUrl,
  parseStartPayload,
} from '../src/server/bot/runtime/deepLinks';
import { t } from '../src/server/bot/runtime/i18n';
import { BotRuntimeRouter } from '../src/server/bot/runtime/router';
import {
  TelegramBotApiError,
  type EditMessageTextParams,
  type SendMessageParams,
  type TelegramBotTransport,
} from '../src/server/bot/telegramClient';
import { loadEnv } from '../src/server/config/env';
import { openDatabase } from '../src/server/db/connection';
import { runMigrations } from '../src/server/db/migrator';

describe('Phase 1.8.4.2 — Bilingual Bot UX, Language Selection & Mini App Deep Links', () => {
  const cleanups: Array<() => Promise<void> | void> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      const fn = cleanups.pop()!;
      await fn();
    }
  });

  function setupWebhookTestApp(opts?: {
    botOperationalDbPath?: string;
    editBehavior?: 'ok' | 'fail_400' | 'fail_502_once';
  }) {
    const expressDb = openDatabase(':memory:');
    runMigrations(expressDb);
    const botOpDb = openDatabase(opts?.botOperationalDbPath ?? ':memory:');
    cleanups.push(() => {
      expressDb.close();
      botOpDb.close();
    });

    const sentMessages: SendMessageParams[] = [];
    const editedMessages: EditMessageTextParams[] = [];
    const answeredCallbacks: Array<{ callbackQueryId: string; text?: string }> = [];
    let editFailCount = 0;

    const mockBotClient: TelegramBotTransport = {
      sendMessage: async (params) => {
        sentMessages.push(params);
        return { ok: true, messageId: 100 + sentMessages.length };
      },
      editMessageText: async (params) => {
        if (opts?.editBehavior === 'fail_400') {
          throw new TelegramBotApiError(
            'TELEGRAM_API_ERROR_editMessageText_400',
            'Bad Request: message to edit not found',
            { method: 'editMessageText', statusCode: 400, retryable: false }
          );
        }
        if (opts?.editBehavior === 'fail_502_once' && editFailCount === 0) {
          editFailCount += 1;
          throw new TelegramBotApiError(
            'TELEGRAM_API_ERROR_editMessageText_502',
            'Bad Gateway',
            { method: 'editMessageText', statusCode: 502, retryable: true }
          );
        }
        editedMessages.push(params);
        return { ok: true, messageId: params.messageId };
      },
      answerCallbackQuery: async (params) => {
        answeredCallbacks.push({ callbackQueryId: params.callbackQueryId, text: params.text });
        return { ok: true };
      },
      getChatMember: async () => ({ ok: true, status: 'member' }),
    };

    const secret = 'phase1842-webhook-secret';
    const app = createApiApp({
      db: expressDb,
      env: loadEnv({
        NODE_ENV: 'test',
        APP_URL: 'https://miniapp.edge-license.example',
        TELEGRAM_WEBHOOK_SECRET: secret,
        TELEGRAM_BOT_USERNAME: 'EDGE_LicenceBot',
        RATE_LIMIT_ENABLED: 'false',
      }),
      botOperationalDb: botOpDb,
      botClient: mockBotClient,
    });

    return {
      expressDb,
      botOpDb,
      app,
      secret,
      sentMessages,
      editedMessages,
      answeredCallbacks,
    };
  }

  async function startHttpServer(app: ReturnType<typeof createApiApp>) {
    const srv = http.createServer(app);
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()));
    cleanups.push(() => new Promise<void>((r) => srv.close(() => r())));
    const addr = srv.address();
    if (!addr || typeof addr === 'string') throw new Error('Bind failed');
    return `http://127.0.0.1:${addr.port}/api/v1/bot/v2/webhook`;
  }

  it('prompts bilingual language choice on first interaction without silently saving Telegram language_code and persists choice across restarts', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'edge-bot-1842-persist-'));
    const opDbPath = path.join(tmpDir, 'bot_operational.sqlite');
    cleanups.push(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

    // 1. First session: user with Telegram language_code='en' opens /start -> bilingual prompt, locale stays NULL
    const session1 = setupWebhookTestApp({ botOperationalDbPath: opDbPath });
    const url1 = await startHttpServer(session1.app);

    const startRes = await fetch(url1, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Telegram-Bot-Api-Secret-Token': session1.secret,
      },
      body: JSON.stringify({
        update_id: 4001,
        message: {
          message_id: 1,
          from: { id: 700001, first_name: 'Aria', language_code: 'en' },
          chat: { id: 700001, type: 'private' },
          text: '/start',
        },
      }),
    });
    expect(startRes.status).toBe(200);
    const startJson = (await startRes.json()) as {
      reply: { text: string; inlineKeyboard: Array<Array<{ text: string; callback_data?: string }>> };
    };
    expect(startJson.reply.text).toContain('Aria');
    expect(startJson.reply.text).toContain('زبان مورد نظر خود را انتخاب کنید');
    expect(startJson.reply.text).toContain('Please select your preferred language');
    expect(startJson.reply.inlineKeyboard[0]).toEqual([
      { text: '🇮🇷 فارسی', callback_data: 'lang:set:fa:700001' },
      { text: '🇬🇧 English', callback_data: 'lang:set:en:700001' },
    ]);

    const store1 = createOperationalBotDataStore({ operationalDb: session1.botOpDb });
    // Crucial: Telegram `from.language_code` MUST NOT be silently persisted
    expect(await store1.operational.getChatLocale('700001')).toBeNull();

    // Even sending /help before choosing language prompts explicitly without auto-saving
    const preHelpRes = await fetch(url1, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Telegram-Bot-Api-Secret-Token': session1.secret,
      },
      body: JSON.stringify({
        update_id: 4002,
        message: {
          message_id: 2,
          from: { id: 700001, first_name: 'Aria', language_code: 'fa' },
          chat: { id: 700001, type: 'private' },
          text: '/help',
        },
      }),
    });
    expect(preHelpRes.status).toBe(200);
    expect(await store1.operational.getChatLocale('700001')).toBeNull();

    // 2. User explicitly selects Persian -> saved to bot_chat_locales + callback answered + message edited in-place
    const cbRes = await fetch(url1, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Telegram-Bot-Api-Secret-Token': session1.secret,
      },
      body: JSON.stringify({
        update_id: 4003,
        callback_query: {
          id: 'cbq-fa-1',
          from: { id: 700001, first_name: 'Aria', language_code: 'en' },
          message: { message_id: 102, chat: { id: 700001, type: 'private' } },
          data: 'lang:set:fa:700001',
        },
      }),
    });
    expect(cbRes.status).toBe(200);
    expect(await store1.operational.getChatLocale('700001')).toBe('fa');
    expect(session1.answeredCallbacks).toEqual([
      { callbackQueryId: 'cbq-fa-1', text: 'زبان فارسی ذخیره شد.' },
    ]);
    expect(session1.editedMessages).toHaveLength(1);
    expect(session1.editedMessages[0].messageId).toBe(102);
    expect(session1.editedMessages[0].text).toContain('سلام Aria عزیز');

    // 3. Simulate restart with brand-new DB connection & app -> saved Persian locale immediately used without re-prompting
    const session2 = setupWebhookTestApp({ botOperationalDbPath: opDbPath });
    const url2 = await startHttpServer(session2.app);
    const store2 = createOperationalBotDataStore({ operationalDb: session2.botOpDb });
    expect(await store2.operational.getChatLocale('700001')).toBe('fa');

    const postRestartStart = await fetch(url2, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Telegram-Bot-Api-Secret-Token': session2.secret,
      },
      body: JSON.stringify({
        update_id: 4004,
        message: {
          message_id: 10,
          from: { id: 700001, first_name: 'Aria', language_code: 'en' },
          chat: { id: 700001, type: 'private' },
          text: '/start',
        },
      }),
    });
    expect(postRestartStart.status).toBe(200);
    const restartJson = (await postRestartStart.json()) as { reply: { text: string } };
    expect(restartJson.reply.text).toContain('سلام Aria عزیز');
    expect(restartJson.reply.text).not.toContain('Please select your preferred language');
  });

  it('prevents cross-actor callbacks from mutating another actor locale at both webhook and router layers', async () => {
    const { botOpDb, app, secret, answeredCallbacks } = setupWebhookTestApp();
    const url = await startHttpServer(app);
    const store = createOperationalBotDataStore({ operationalDb: botOpDb });
    const router = new BotRuntimeRouter(store, { miniAppUrl: 'https://miniapp.edge-license.example' });

    await store.operational.setChatLocale('111111', 'fa');
    await store.operational.setChatLocale('222222', 'en');

    // 1. Webhook request where chat.id != callback_query.from.id -> blocked cleanly before any mutation
    const spoofedWebhook = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Telegram-Bot-Api-Secret-Token': secret,
      },
      body: JSON.stringify({
        update_id: 4101,
        callback_query: {
          id: 'cbq-spoof',
          from: { id: 222222, first_name: 'Attacker' },
          message: { message_id: 55, chat: { id: 111111, type: 'private' } },
          data: 'lang:set:en:111111',
        },
      }),
    });
    expect(spoofedWebhook.status).toBe(200);
    expect(await spoofedWebhook.json()).toMatchObject({
      ok: true,
      ignored: true,
      reason: 'CALLBACK_ACTOR_MISMATCH',
    });
    expect(answeredCallbacks).toHaveLength(0);
    expect(await store.operational.getChatLocale('111111')).toBe('fa');
    expect(await store.operational.getChatLocale('222222')).toBe('en');

    // 2. Direct router call where actor 222222 replays actor 111111's bound callback payload -> rejected
    const replayReply = await router.handlePrivateUpdate({
      updateId: 4102,
      kind: 'callback_query',
      chatId: 222222,
      chatType: 'private',
      actorTelegramId: '222222',
      actorFirstName: 'Attacker',
      rawTextOrData: 'lang:set:fa:111111',
      callbackQueryId: 'cbq-replay',
      callbackMessageId: 88,
    });
    expect(replayReply.callbackToast).toBe('Action denied for this account.');
    expect(replayReply.editMessageId).toBeUndefined();
    expect(await store.operational.getChatLocale('111111')).toBe('fa');
    expect(await store.operational.getChatLocale('222222')).toBe('en');
  });

  it('supports public commands (/start, /menu, /help, /language, /terms, /privacy, @mention) in both languages and switches cleanly', async () => {
    const botOpDb = openDatabase(':memory:');
    cleanups.push(() => {
      botOpDb.close();
    });
    const store = createOperationalBotDataStore({
      operationalDb: botOpDb,
      botClient: { getChatMember: async () => ({ ok: true, status: 'member' }) },
    });
    const router = new BotRuntimeRouter(store, {
      miniAppUrl: 'https://miniapp.edge-license.example',
    });

    // Select English explicitly via callback
    const selectEn = await router.handlePrivateUpdate({
      updateId: 4201,
      kind: 'callback_query',
      chatId: 700002,
      chatType: 'private',
      actorTelegramId: '700002',
      actorFirstName: 'Sara',
      rawTextOrData: 'lang:set:en:700002',
      callbackQueryId: 'cbq-en',
      callbackMessageId: 10,
    });
    expect(selectEn.text).toContain('Hello Sara.');
    expect(selectEn.inlineKeyboard.flat().map((b) => b.text)).toEqual([
      '🚀 Open EDGE Mini App',
      '💎 Subscription / Plans',
      '📊 My Status',
      '🛟 Support',
      '🌐 Language',
      '❓ Help',
    ]);

    // Verify all public commands in English (including @EDGE_LicenceBot suffix)
    const helpEn = await router.handlePrivateUpdate({
      updateId: 4202,
      kind: 'message',
      chatId: 700002,
      chatType: 'private',
      actorTelegramId: '700002',
      actorFirstName: 'Sara',
      rawTextOrData: '/help@EDGE_LicenceBot',
    });
    expect(helpEn.text).toContain('Available Bot Commands');
    expect(helpEn.text).toContain('/terms');
    expect(helpEn.text).toContain('/privacy');

    const termsEn = await router.handlePrivateUpdate({
      updateId: 4203,
      kind: 'message',
      chatId: 700002,
      chatType: 'private',
      actorTelegramId: '700002',
      actorFirstName: 'Sara',
      rawTextOrData: '/terms',
    });
    expect(termsEn.text).toContain('Terms of Service');
    expect(termsEn.text).toContain('Polygon PoS');

    const privacyEn = await router.handlePrivateUpdate({
      updateId: 4204,
      kind: 'message',
      chatId: 700002,
      chatType: 'private',
      actorTelegramId: '700002',
      actorFirstName: 'Sara',
      rawTextOrData: '/privacy',
    });
    expect(privacyEn.text).toContain('Privacy Policy');

    const langMenuEn = await router.handlePrivateUpdate({
      updateId: 4205,
      kind: 'message',
      chatId: 700002,
      chatType: 'private',
      actorTelegramId: '700002',
      actorFirstName: 'Sara',
      rawTextOrData: '/language',
    });
    expect(langMenuEn.text).toContain('Language Settings');

    // Switch to Persian via callback
    const switchFa = await router.handlePrivateUpdate({
      updateId: 4206,
      kind: 'callback_query',
      chatId: 700002,
      chatType: 'private',
      actorTelegramId: '700002',
      actorFirstName: 'Sara',
      rawTextOrData: 'lang:set:fa:700002',
      callbackQueryId: 'cbq-switch-fa',
      callbackMessageId: 12,
    });
    expect(switchFa.text).toContain('سلام Sara عزیز');

    // /menu, /terms, /privacy, /help now render in Persian
    const menuFa = await router.handlePrivateUpdate({
      updateId: 4207,
      kind: 'message',
      chatId: 700002,
      chatType: 'private',
      actorTelegramId: '700002',
      actorFirstName: 'Sara',
      rawTextOrData: '/menu@EDGE_LicenceBot',
    });
    expect(menuFa.inlineKeyboard.flat().map((b) => b.text)).toEqual([
      '🚀 ورود به پنل Mini App',
      '💎 اشتراک و پلن‌ها',
      '📊 وضعیت حساب من',
      '🛟 پشتیبانی',
      '🌐 تغییر زبان',
      '❓ راهنما',
    ]);

    const termsFa = await router.handlePrivateUpdate({
      updateId: 4208,
      kind: 'message',
      chatId: 700002,
      chatType: 'private',
      actorTelegramId: '700002',
      actorFirstName: 'Sara',
      rawTextOrData: '/terms@EDGE_LicenceBot',
    });
    expect(termsFa.text).toContain('شرایط و قوانین استفاده');

    const privacyFa = await router.handlePrivateUpdate({
      updateId: 4209,
      kind: 'message',
      chatId: 700002,
      chatType: 'private',
      actorTelegramId: '700002',
      actorFirstName: 'Sara',
      rawTextOrData: '/privacy',
    });
    expect(privacyFa.text).toContain('حریم خصوصی');

    // Unknown command, @OtherBot command, invalid callback, and malformed input recover gracefully
    const unknownReply = await router.handlePrivateUpdate({
      updateId: 4210,
      kind: 'message',
      chatId: 700002,
      chatType: 'private',
      actorTelegramId: '700002',
      actorFirstName: '<b>Sara</b>',
      rawTextOrData: '/doesnotexist',
    });
    expect(unknownReply.text).toContain('&lt;b&gt;Sara&lt;/b&gt;');
    expect(unknownReply.text).toContain('/menu');

    const otherBotReply = await router.handlePrivateUpdate({
      updateId: 4211,
      kind: 'message',
      chatId: 700002,
      chatType: 'private',
      actorTelegramId: '700002',
      actorFirstName: 'Sara',
      rawTextOrData: '/help@SomeOtherBot',
    });
    expect(otherBotReply.text).toContain('/menu');

    const invalidCbReply = await router.handlePrivateUpdate({
      updateId: 4212,
      kind: 'callback_query',
      chatId: 700002,
      chatType: 'private',
      actorTelegramId: '700002',
      actorFirstName: 'Sara',
      rawTextOrData: 'unknown:action',
      callbackQueryId: 'cbq-bad',
      callbackMessageId: 20,
    });
    expect(invalidCbReply.callbackToast).toBe('گزینه نامعتبر است.');
    expect(invalidCbReply.inlineKeyboard[0][0].web_app?.url).toBe(
      'https://miniapp.edge-license.example/'
    );

    const malformedReply = await router.handlePrivateUpdate({
      updateId: 4213,
      kind: 'message',
      chatId: 700002,
      chatType: 'private',
      actorTelegramId: '700002',
      actorFirstName: 'Sara',
      rawTextOrData: '/start\u0000bad',
    });
    expect(malformedReply.text).toContain('/menu');
  });

  it('handles main menu commercial callbacks honestly without fabricating live data or using Express SQLite', async () => {
    const botOpDb = openDatabase(':memory:');
    cleanups.push(() => {
      botOpDb.close();
    });
    const store = createOperationalBotDataStore({
      operationalDb: botOpDb,
      botClient: { getChatMember: async () => ({ ok: true, status: 'member' }) },
    });
    const router = new BotRuntimeRouter(store, {
      miniAppUrl: 'https://miniapp.edge-license.example',
    });
    await store.operational.setChatLocale('700003', 'en');

    const plansReply = await router.handlePrivateUpdate({
      updateId: 4301,
      kind: 'callback_query',
      chatId: 700003,
      chatType: 'private',
      actorTelegramId: '700003',
      actorFirstName: 'Daniel',
      rawTextOrData: 'menu:plans',
      callbackQueryId: 'cbq-plans',
      callbackMessageId: 30,
    });
    expect(plansReply.editMessageId).toBe(30);
    expect(plansReply.text).toContain('Telegram Serverless');
    expect(plansReply.inlineKeyboard[0][0].web_app?.url).toBe(
      'https://miniapp.edge-license.example/?startapp=plan_EDGE_6M'
    );

    const statusReply = await router.handlePrivateUpdate({
      updateId: 4302,
      kind: 'callback_query',
      chatId: 700003,
      chatType: 'private',
      actorTelegramId: '700003',
      actorFirstName: 'Daniel',
      rawTextOrData: 'menu:status',
      callbackQueryId: 'cbq-status',
      callbackMessageId: 30,
    });
    expect(statusReply.editMessageId).toBe(30);
    expect(statusReply.text).toContain('Telegram Serverless');
    expect(statusReply.text).not.toContain('EDGE-LIVE-');
    expect(statusReply.inlineKeyboard[0][0].web_app?.url).toBe(
      'https://miniapp.edge-license.example/'
    );

    const supportReply = await router.handlePrivateUpdate({
      updateId: 4303,
      kind: 'callback_query',
      chatId: 700003,
      chatType: 'private',
      actorTelegramId: '700003',
      actorFirstName: 'Daniel',
      rawTextOrData: 'menu:support',
      callbackQueryId: 'cbq-support',
      callbackMessageId: 30,
    });
    expect(supportReply.editMessageId).toBe(30);
    expect(supportReply.inlineKeyboard[0][0].web_app?.url).toBe(
      'https://miniapp.edge-license.example/?startapp=support'
    );
    expect(supportReply.inlineKeyboard[1][0].url).toBe('https://t.me/AMIR_BTC_2024');
  });

  it('strictly validates deep-link namespaces, isolates Trial from Pairing tokens, and masks tokens from logs', async () => {
    const validTrialToken = 'T'.repeat(64);
    const pair64Token = `pair_${'P'.repeat(59)}`;
    expect(pair64Token).toHaveLength(64);

    // 1. Parser consistency with Mini App client `parseStartParam` & `detectTelegramRuntime`
    expect(parseStartPayload(validTrialToken)).toEqual({
      kind: 'trial',
      startParam: validTrialToken,
    });
    expect(parseStartPayload(pair64Token)).toEqual({
      kind: 'pairing',
      startParam: pair64Token,
      token: 'P'.repeat(59),
    });
    expect(parseStartPayload('pair_short')).toEqual({
      kind: 'invalid',
      reason: 'MALFORMED_PAIRING_TOKEN',
    });
    expect(parseStartPayload('plan_EDGE_12M')).toEqual({
      kind: 'plan',
      startParam: 'plan_EDGE_12M',
      planCode: 'EDGE_12M',
    });
    expect(parseStartPayload('plan_EDGE_99M')).toEqual({
      kind: 'invalid',
      reason: 'UNSUPPORTED_PLAN_CODE',
    });
    expect(parseStartPayload('order_ORD-2026-0001')).toEqual({
      kind: 'order',
      startParam: 'order_ORD-2026-0001',
      orderCode: 'ORD-2026-0001',
    });
    expect(parseStartPayload('support')).toEqual({
      kind: 'support',
      startParam: 'support',
    });
    expect(parseStartPayload('<script>alert(1)</script>')).toEqual({
      kind: 'invalid',
      reason: 'UNSAFE_PAYLOAD_CHARACTERS',
    });

    // Client round-trip compatibility check
    const trialWebAppUrl = buildMiniAppWebAppUrl(
      'https://miniapp.edge-license.example',
      validTrialToken
    );
    const pairWebAppUrl = buildMiniAppWebAppUrl(
      'https://miniapp.edge-license.example',
      pair64Token
    );
    const trialRuntime = detectTelegramRuntime({
      webApp: null,
      search: new URL(trialWebAppUrl).search,
    });
    const pairRuntime = detectTelegramRuntime({
      webApp: null,
      search: new URL(pairWebAppUrl).search,
    });
    expect(parseStartParam(trialRuntime.startParam)).toEqual({
      namespace: 'trial',
      token: validTrialToken,
    });
    expect(parseStartParam(pairRuntime.startParam)).toEqual({
      namespace: 'pairing',
      token: 'P'.repeat(59),
    });

    // t.me fallback URL generation & invalid param rejection
    expect(buildTelegramStartAppUrl({ startParam: 'support' })).toBe(
      'https://t.me/EDGE_LicenceBot?startapp=support'
    );
    expect(() => buildTelegramStartAppUrl({ startParam: 'javascript:alert(1)' })).toThrow();
    expect(() =>
      buildMiniAppWebAppUrl('javascript:alert(1)', 'support')
    ).toThrow();

    // 2. End-to-end bot /start <payload> handling + zero token exposure in text or audit logs
    const botOpDb = openDatabase(':memory:');
    cleanups.push(() => {
      botOpDb.close();
    });
    const store = createOperationalBotDataStore({
      operationalDb: botOpDb,
      botClient: { getChatMember: async () => ({ ok: true, status: 'member' }) },
    });
    const router = new BotRuntimeRouter(store, {
      miniAppUrl: 'https://miniapp.edge-license.example',
    });
    await store.operational.setChatLocale('700004', 'en');

    const trialReply = await router.handlePrivateUpdate({
      updateId: 4401,
      kind: 'message',
      chatId: 700004,
      chatType: 'private',
      actorTelegramId: '700004',
      actorFirstName: 'Tester',
      rawTextOrData: `/start ${validTrialToken}`,
    });
    expect(trialReply.text).toContain('Trial Activation');
    expect(trialReply.text).not.toContain(validTrialToken);
    expect(trialReply.inlineKeyboard[0][0].web_app?.url).toBe(trialWebAppUrl);

    const pairReply = await router.handlePrivateUpdate({
      updateId: 4402,
      kind: 'message',
      chatId: 700004,
      chatType: 'private',
      actorTelegramId: '700004',
      actorFirstName: 'Tester',
      rawTextOrData: `/start ${pair64Token}`,
    });
    expect(pairReply.text).toContain('Account Pairing');
    expect(pairReply.text).not.toContain(pair64Token);
    expect(pairReply.inlineKeyboard[0][0].web_app?.url).toBe(pairWebAppUrl);

    const maliciousSecretPayload = 'secret_admin_token_DO_NOT_LOG_12345';
    const invalidReply = await router.handlePrivateUpdate({
      updateId: 4403,
      kind: 'message',
      chatId: 700004,
      chatType: 'private',
      actorTelegramId: '700004',
      actorFirstName: 'Tester',
      rawTextOrData: `/start ${maliciousSecretPayload}`,
    });
    expect(invalidReply.text).toContain('Invalid or Unsupported Link');
    expect(invalidReply.text).not.toContain(maliciousSecretPayload);

    const audits = await store.audit.listRecent!(50);
    const serialized = JSON.stringify(audits);
    expect(serialized).not.toContain(validTrialToken);
    expect(serialized).not.toContain(pair64Token);
    expect(serialized).not.toContain(maliciousSecretPayload);
  });

  it('falls back to sendMessage when editMessageText fails with 400 and preserves replay recovery on 502', async () => {
    // 1. 400 fallback to sendMessage
    const fallbackSetup = setupWebhookTestApp({ editBehavior: 'fail_400' });
    const fallbackUrl = await startHttpServer(fallbackSetup.app);
    const fallbackRes = await fetch(fallbackUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Telegram-Bot-Api-Secret-Token': fallbackSetup.secret,
      },
      body: JSON.stringify({
        update_id: 4501,
        callback_query: {
          id: 'cbq-400',
          from: { id: 700005, first_name: 'FallbackUser' },
          message: { message_id: 77, chat: { id: 700005, type: 'private' } },
          data: 'lang:set:en:700005',
        },
      }),
    });
    expect(fallbackRes.status).toBe(200);
    expect(fallbackSetup.editedMessages).toHaveLength(0);
    expect(fallbackSetup.sentMessages).toHaveLength(1);
    expect(fallbackSetup.sentMessages[0].text).toContain('Hello FallbackUser.');

    // 2. Transient 502 during editMessageText releases lease -> retry succeeds & completes
    const retrySetup = setupWebhookTestApp({ editBehavior: 'fail_502_once' });
    const retryUrl = await startHttpServer(retrySetup.app);
    const payload = {
      update_id: 4502,
      callback_query: {
        id: 'cbq-502',
        from: { id: 700006, first_name: 'RetryUser' },
        message: { message_id: 88, chat: { id: 700006, type: 'private' } },
        data: 'lang:set:fa:700006',
      },
    };
    const firstAttempt = await fetch(retryUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Telegram-Bot-Api-Secret-Token': retrySetup.secret,
      },
      body: JSON.stringify(payload),
    });
    expect(firstAttempt.status).toBe(502);

    const secondAttempt = await fetch(retryUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Telegram-Bot-Api-Secret-Token': retrySetup.secret,
      },
      body: JSON.stringify(payload),
    });
    expect(secondAttempt.status).toBe(200);
    expect(await secondAttempt.json()).toMatchObject({ ok: true, completed: true, dispatched: true });
    expect(retrySetup.editedMessages).toHaveLength(1);
  });

  it('escapes HTML cleanly across i18n keys and provides valid BotFather command & menu specs', () => {
    const escapedPrompt = t('en', 'onboarding.prompt', {
      firstName: '<img src=x onerror="alert(1)"> & \'Me\'',
    });
    expect(escapedPrompt).toContain('&lt;img src=x onerror=&quot;alert(1)&quot;&gt; &amp; &#39;Me&#39;');
    expect(escapedPrompt).not.toContain('<img');

    const payloads = buildBotFatherCommandPayloads();
    expect(BOTFATHER_COMMANDS_DEFAULT).toEqual(BOTFATHER_COMMANDS_EN);
    expect(payloads.fa.commands.map((c) => c.command)).toEqual([
      'start',
      'menu',
      'language',
      'help',
      'terms',
      'privacy',
    ]);
    expect(payloads.en.commands.map((c) => c.command)).toEqual(
      payloads.fa.commands.map((c) => c.command)
    );
    for (const cmd of [...BOTFATHER_COMMANDS_FA, ...BOTFATHER_COMMANDS_EN]) {
      expect(cmd.command).toMatch(/^[a-z0-9_]{1,32}$/);
      expect(cmd.description.length).toBeGreaterThanOrEqual(3);
      expect(cmd.description.length).toBeLessThanOrEqual(256);
    }

    const menuEn = buildBotFatherMenuButtonSpec('https://miniapp.edge-license.example', 'en');
    const menuFa = buildBotFatherMenuButtonSpec('https://miniapp.edge-license.example', 'fa');
    expect(menuEn.menu_button.type).toBe('web_app');
    expect(menuFa.menu_button.text).toBe('پنل EDGE');
    expect(() => buildBotFatherMenuButtonSpec('javascript:alert(1)')).toThrow();
  });
});
