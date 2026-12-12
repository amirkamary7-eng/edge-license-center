import http from 'http';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it } from 'vitest';
import App from '../src/App';
import { ChannelMembershipGateView } from '../src/client/components/shell';
import { LOCALE_STORAGE_KEY } from '../src/client/i18n/locale';
import { detectTelegramRuntime } from '../src/client/telegram/webAppBridge';
import { createApiApp } from '../src/server/app';
import { createOperationalBotDataStore } from '../src/server/bot/runtime/botDataStore';
import {
  ConfiguredBackendOwnerTelegramId,
  REQUIRED_CHANNEL_HANDLE,
  REQUIRED_CHANNEL_URL,
} from '../src/server/bot/runtime/channelGate';
import { BotRuntimeRouter } from '../src/server/bot/runtime/router';
import {
  TelegramBotApiError,
  type EditMessageTextParams,
  type GetChatMemberResult,
  type SendMessageParams,
  type TelegramBotTransport,
} from '../src/server/bot/telegramClient';
import { loadEnv } from '../src/server/config/env';
import { openDatabase } from '../src/server/db/connection';
import { runMigrations } from '../src/server/db/migrator';
import { createSignedTelegramInitData } from '../src/server/security/telegramAuth';

describe('Phase 1.8.4.3 — Mandatory @AMIR_BTC_2024 Channel Membership Gate (Bot & Mini App)', () => {
  const cleanups: Array<() => Promise<void> | void> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      const fn = cleanups.pop()!;
      await fn();
    }
  });

  function setupBotEnv(opts?: {
    memberStatus?:
      | GetChatMemberResult
      | (() => Promise<GetChatMemberResult>);
    nowMs?: () => number;
    cacheTtlSeconds?: number;
    editFail502Once?: boolean;
  }) {
    const botOpDb = openDatabase(':memory:');
    cleanups.push(() => {
      botOpDb.close();
    });

    let apiCallCount = 0;
    const requestedChats: Array<{ chatId: number | string; userId: number | string }> = [];
    const sentMessages: SendMessageParams[] = [];
    const editedMessages: EditMessageTextParams[] = [];
    const answeredCallbacks: Array<{ callbackQueryId: string; text?: string }> = [];
    let editFailuresRemaining = opts?.editFail502Once ? 1 : 0;

    let currentResult: GetChatMemberResult | (() => Promise<GetChatMemberResult>) =
      opts?.memberStatus ?? { ok: true, status: 'left' };

    const botClient: TelegramBotTransport = {
      sendMessage: async (params) => {
        sentMessages.push(params);
        return { ok: true, messageId: 500 + sentMessages.length };
      },
      editMessageText: async (params) => {
        if (editFailuresRemaining > 0) {
          editFailuresRemaining -= 1;
          throw new TelegramBotApiError(
            'TELEGRAM_API_ERROR_editMessageText_502',
            'Transient 502',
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
      getChatMember: async (params) => {
        apiCallCount += 1;
        requestedChats.push(params);
        if (typeof currentResult === 'function') {
          return currentResult();
        }
        return currentResult;
      },
    };

    const store = createOperationalBotDataStore({
      operationalDb: botOpDb,
      botClient,
      storeOptions: opts?.nowMs ? { now: opts.nowMs } : undefined,
      verifierOptions:
        opts?.cacheTtlSeconds !== undefined ? { cacheTtlSeconds: opts.cacheTtlSeconds } : undefined,
    });
    const router = new BotRuntimeRouter(store, {
      miniAppUrl: 'https://miniapp.edge-license.example',
    });

    return {
      botOpDb,
      store,
      router,
      botClient,
      getApiCallCount: () => apiCallCount,
      requestedChats,
      sentMessages,
      editedMessages,
      answeredCallbacks,
      setMemberResult: (next: GetChatMemberResult | (() => Promise<GetChatMemberResult>)) => {
        currentResult = next;
      },
    };
  }

  describe('Part 1 — Bot Channel Gate (@EDGE_LicenceBot)', () => {
    it('blocks non-members in both languages, shows Join + actor-bound Verify buttons, and unlocks Main Menu in-place upon joining', async () => {
      const env = setupBotEnv({ memberStatus: { ok: true, status: 'left' } });
      const userId = 601001;
      await env.store.operational.setChatLocale(String(userId), 'fa');

      // Non-member opening /start (after language chosen) gets Persian gate prompt without Mini App URL
      const startGateFa = await env.router.handlePrivateUpdate({
        updateId: 8001,
        kind: 'message',
        chatId: userId,
        chatType: 'private',
        actorTelegramId: String(userId),
        actorFirstName: 'Reza',
        rawTextOrData: '/start',
      });
      expect(startGateFa.text).toContain('عضویت در کانال رسمی الزامی است');
      expect(startGateFa.text).toContain('@AMIR_BTC_2024');
      expect(env.requestedChats[0]).toEqual({
        chatId: REQUIRED_CHANNEL_HANDLE,
        userId: String(userId),
      });
      const flatButtonsFa = startGateFa.inlineKeyboard.flat();
      expect(flatButtonsFa.find((b) => b.url === REQUIRED_CHANNEL_URL)).toBeTruthy();
      expect(flatButtonsFa.find((b) => b.callback_data === `gate:verify:${userId}`)).toBeTruthy();
      expect(flatButtonsFa.some((b) => Boolean(b.web_app))).toBe(false);

      // Clicking Verify while still not a member bypasses cache, queries API again, and gives honest feedback
      const stillNotMember = await env.router.handlePrivateUpdate({
        updateId: 8002,
        kind: 'callback_query',
        chatId: userId,
        chatType: 'private',
        actorTelegramId: String(userId),
        actorFirstName: 'Reza',
        rawTextOrData: `gate:verify:${userId}`,
        callbackQueryId: 'cbq-verify-1',
        callbackMessageId: 44,
      });
      expect(env.getApiCallCount()).toBe(2);
      expect(stillNotMember.callbackToast).toContain('@AMIR_BTC_2024');
      expect(stillNotMember.text).toContain('عضویت شما هنوز تأیید نشده است');
      expect(stillNotMember.editMessageId).toBe(44);

      // Switch to English -> gate screen renders cleanly in English too
      const switchEn = await env.router.handlePrivateUpdate({
        updateId: 8003,
        kind: 'callback_query',
        chatId: userId,
        chatType: 'private',
        actorTelegramId: String(userId),
        actorFirstName: 'Reza',
        rawTextOrData: `lang:set:en:${userId}`,
        callbackQueryId: 'cbq-en',
        callbackMessageId: 44,
      });
      expect(switchEn.callbackToast).toBe('English language saved.');
      expect(switchEn.text).toContain('Channel Membership Required');
      expect(switchEn.inlineKeyboard.flat().some((b) => Boolean(b.web_app))).toBe(false);

      // User now joins @AMIR_BTC_2024 -> Verify Membership bypasses negative cache & edits gate into Main Menu
      env.setMemberResult({ ok: true, status: 'member' });
      const verifiedReply = await env.router.handlePrivateUpdate({
        updateId: 8004,
        kind: 'callback_query',
        chatId: userId,
        chatType: 'private',
        actorTelegramId: String(userId),
        actorFirstName: 'Reza',
        rawTextOrData: `gate:verify:${userId}`,
        callbackQueryId: 'cbq-verify-2',
        callbackMessageId: 44,
      });
      expect(verifiedReply.callbackToast).toBe('Membership verified! Opening menu.');
      expect(verifiedReply.editMessageId).toBe(44);
      expect(verifiedReply.text).toContain('Hello Reza.');
      expect(verifiedReply.inlineKeyboard[0][0].web_app?.url).toBe(
        'https://miniapp.edge-license.example/'
      );
    });

    it('grants owner bypass strictly to ConfiguredBackendOwnerTelegramId (831704732) and never to other admin IDs', async () => {
      const env = setupBotEnv({ memberStatus: { ok: true, status: 'left' } });
      await env.store.operational.setChatLocale(ConfiguredBackendOwnerTelegramId, 'en');
      await env.store.operational.setChatLocale('999888777', 'en');

      const ownerReply = await env.router.handlePrivateUpdate({
        updateId: 8010,
        kind: 'message',
        chatId: Number(ConfiguredBackendOwnerTelegramId),
        chatType: 'private',
        actorTelegramId: ConfiguredBackendOwnerTelegramId,
        actorFirstName: 'AmirOwner',
        rawTextOrData: '/menu',
      });
      expect(ownerReply.text).toContain('Hello AmirOwner.');
      expect(ownerReply.inlineKeyboard[0][0].web_app?.url).toBe(
        'https://miniapp.edge-license.example/'
      );
      expect(env.getApiCallCount()).toBe(0);

      // Non-owner admin/other ID must still be blocked
      const nonOwnerReply = await env.router.handlePrivateUpdate({
        updateId: 8011,
        kind: 'message',
        chatId: 999888777,
        chatType: 'private',
        actorTelegramId: '999888777',
        actorFirstName: 'OtherAdmin',
        rawTextOrData: '/menu',
      });
      expect(nonOwnerReply.text).toContain('Channel Membership Required');

      // Owner ID still cannot spoof another chat's callback actor binding
      const spoofReply = await env.router.handlePrivateUpdate({
        updateId: 8012,
        kind: 'callback_query',
        chatId: 999888777,
        chatType: 'private',
        actorTelegramId: ConfiguredBackendOwnerTelegramId,
        actorFirstName: 'AmirOwner',
        rawTextOrData: 'menu:home',
        callbackQueryId: 'cbq-spoof',
      });
      expect(spoofReply.callbackToast).toBe('Action denied for this account.');
    });

    it('enforces exact protected vs unprotected command & callback matrix and rejects cross-actor Verify callbacks', async () => {
      const env = setupBotEnv({ memberStatus: { ok: true, status: 'kicked' } });
      const userId = 601002;
      const validTrialToken = 'T'.repeat(64);
      const validPairToken = `pair_${'P'.repeat(59)}`;

      // First-run language onboarding is unprotected (no channel check yet)
      const firstRun = await env.router.handlePrivateUpdate({
        updateId: 8020,
        kind: 'message',
        chatId: userId,
        chatType: 'private',
        actorTelegramId: String(userId),
        actorFirstName: 'Mina',
        rawTextOrData: '/start',
      });
      expect(firstRun.text).toContain('Please select your preferred language');
      expect(env.getApiCallCount()).toBe(0);

      await env.store.operational.setChatLocale(String(userId), 'en');

      // Unprotected commands MUST work without leaking Mini App URLs
      for (const [idx, cmd] of ['/help', '/terms', '/privacy', '/language'].entries()) {
        const res = await env.router.handlePrivateUpdate({
          updateId: 8021 + idx,
          kind: 'message',
          chatId: userId,
          chatType: 'private',
          actorTelegramId: String(userId),
          actorFirstName: 'Mina',
          rawTextOrData: cmd,
        });
        expect(res.inlineKeyboard.flat().some((b) => Boolean(b.web_app))).toBe(false);
        if (cmd === '/terms') expect(res.text).toContain('Terms of Service');
        if (cmd === '/privacy') expect(res.text).toContain('Privacy Policy');
        if (cmd === '/help') expect(res.text).toContain('@AMIR_BTC_2024');
        if (cmd === '/language') expect(res.text).toContain('Language Settings');
      }

      // Unprotected callbacks: menu:language, menu:help
      const helpCb = await env.router.handlePrivateUpdate({
        updateId: 8030,
        kind: 'callback_query',
        chatId: userId,
        chatType: 'private',
        actorTelegramId: String(userId),
        actorFirstName: 'Mina',
        rawTextOrData: 'menu:help',
        callbackQueryId: 'cbq-help',
        callbackMessageId: 11,
      });
      expect(helpCb.text).toContain('Available Bot Commands');
      expect(helpCb.inlineKeyboard.flat().some((b) => Boolean(b.web_app))).toBe(false);

      // Protected messages (including deep links, commercial commands, unknown commands) MUST be gated
      const protectedCommands = [
        '/start',
        `/start ${validTrialToken}`,
        `/start ${validPairToken}`,
        '/start plan_EDGE_6M',
        '/start support',
        '/menu',
        '/plans',
        '/status',
        '/orders',
        '/license',
        '/profile',
        '/support',
        '/buy EDGE_1M',
        '/renew',
        '/upgrade',
        '/tx',
        '/pay',
        '/ticket test | body',
        '/admin',
        '/users',
        '/stats',
        '/unknown_command_x',
        'random text',
      ];
      for (const [idx, raw] of protectedCommands.entries()) {
        const res = await env.router.handlePrivateUpdate({
          updateId: 8040 + idx,
          kind: 'message',
          chatId: userId,
          chatType: 'private',
          actorTelegramId: String(userId),
          actorFirstName: 'Mina',
          rawTextOrData: raw,
        });
        expect(res.text, `Command ${raw} must be gated`).toContain('Channel Membership Required');
        expect(res.text).not.toContain(validTrialToken);
        expect(res.text).not.toContain(validPairToken);
        expect(res.inlineKeyboard.flat().some((b) => Boolean(b.web_app))).toBe(false);
      }

      // Protected & unknown callbacks MUST be gated
      for (const [idx, cb] of ['menu:home', 'menu:plans', 'menu:status', 'menu:support', 'bad:cb'].entries()) {
        const res = await env.router.handlePrivateUpdate({
          updateId: 8080 + idx,
          kind: 'callback_query',
          chatId: userId,
          chatType: 'private',
          actorTelegramId: String(userId),
          actorFirstName: 'Mina',
          rawTextOrData: cb,
          callbackQueryId: `cbq-p-${idx}`,
          callbackMessageId: 15,
        });
        expect(res.text, `Callback ${cb} must be gated`).toContain('Channel Membership Required');
        expect(res.inlineKeyboard.flat().some((b) => Boolean(b.web_app))).toBe(false);
      }

      // Cross-actor Verify callback replay rejected cleanly
      const actorMismatchVerify = await env.router.handlePrivateUpdate({
        updateId: 8090,
        kind: 'callback_query',
        chatId: userId,
        chatType: 'private',
        actorTelegramId: String(userId),
        actorFirstName: 'Mina',
        rawTextOrData: 'gate:verify:999999',
        callbackQueryId: 'cbq-mismatch',
        callbackMessageId: 15,
      });
      expect(actorMismatchVerify.callbackToast).toBe('Action denied for this account.');
      expect(actorMismatchVerify.inlineKeyboard).toEqual([]);
    });

    it('fails closed on verification_unavailable (missing token, 403, timeout, malformed) and enforces <=180s cache expiry + webhook replay recovery', async () => {
      let nowMs = 1_700_000_000_000;
      // Even if caller tries to pass 900s TTL, store & verifier clamp strictly to 180s
      const env = setupBotEnv({
        nowMs: () => nowMs,
        cacheTtlSeconds: 900,
        editFail502Once: true,
      });
      const userId = 601003;
      await env.store.operational.setChatLocale(String(userId), 'en');

      // 1. Simulate API 403/timeout error -> fails closed with verification_unavailable & NEVER caches
      env.setMemberResult(async () => {
        throw new TelegramBotApiError('TELEGRAM_API_TIMEOUT', 'Timed out', {
          method: 'getChatMember',
          retryable: true,
        });
      });

      const unavailableReply = await env.router.handlePrivateUpdate({
        updateId: 8100,
        kind: 'message',
        chatId: userId,
        chatType: 'private',
        actorTelegramId: String(userId),
        actorFirstName: 'Nima',
        rawTextOrData: '/menu',
      });
      expect(unavailableReply.text).toContain('Membership Verification Temporarily Unavailable');
      expect(
        await env.store.operational.getCachedChannelMembership(
          String(userId),
          REQUIRED_CHANNEL_HANDLE
        )
      ).toBeNull();

      // 2. Malformed restricted without isMember fails closed
      env.setMemberResult({ ok: true, status: 'restricted' });
      const malformedRestricted = await env.router.handlePrivateUpdate({
        updateId: 8101,
        kind: 'message',
        chatId: userId,
        chatType: 'private',
        actorTelegramId: String(userId),
        actorFirstName: 'Nima',
        rawTextOrData: '/menu',
      });
      expect(malformedRestricted.text).toContain('Verification Temporarily Unavailable');

      // 3. Valid administrator -> cached for <= 180s max!
      env.setMemberResult({ ok: true, status: 'administrator' });
      const callsBefore = env.getApiCallCount();
      const adminAllowed = await env.router.handlePrivateUpdate({
        updateId: 8102,
        kind: 'message',
        chatId: userId,
        chatType: 'private',
        actorTelegramId: String(userId),
        actorFirstName: 'Nima',
        rawTextOrData: '/menu',
      });
      expect(adminAllowed.text).toContain('Hello Nima.');
      expect(env.getApiCallCount()).toBe(callsBefore + 1);

      // Within 179s cache hits cleanly without extra API call
      nowMs += 179_000;
      await env.router.handlePrivateUpdate({
        updateId: 8103,
        kind: 'message',
        chatId: userId,
        chatType: 'private',
        actorTelegramId: String(userId),
        actorFirstName: 'Nima',
        rawTextOrData: '/menu',
      });
      expect(env.getApiCallCount()).toBe(callsBefore + 1);

      // Past 180s (even though 900s was requested!), cache expires and leaving channel immediately blocks user
      nowMs += 2_000;
      env.setMemberResult({ ok: true, status: 'left' });
      const reBlocked = await env.router.handlePrivateUpdate({
        updateId: 8104,
        kind: 'message',
        chatId: userId,
        chatType: 'private',
        actorTelegramId: String(userId),
        actorFirstName: 'Nima',
        rawTextOrData: '/menu',
      });
      expect(env.getApiCallCount()).toBe(callsBefore + 2);
      expect(reBlocked.text).toContain('Channel Membership Required');

      // 4. Webhook replay recovery when gate:verify editMessageText transiently fails with 502
      const expressDb = openDatabase(':memory:');
      runMigrations(expressDb);
      cleanups.push(() => {
        expressDb.close();
      });
      const webhookSecret = 'phase1843-replay-secret';
      const app = createApiApp({
        db: expressDb,
        env: loadEnv({
          NODE_ENV: 'test',
          TELEGRAM_WEBHOOK_SECRET: webhookSecret,
          RATE_LIMIT_ENABLED: 'false',
        }),
        botDataStore: env.store,
        botClient: env.botClient,
      });
      const srv = http.createServer(app);
      await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()));
      cleanups.push(() => new Promise<void>((r) => srv.close(() => r())));
      const addr = srv.address();
      if (!addr || typeof addr === 'string') throw new Error('Bind failed');
      const webhookUrl = `http://127.0.0.1:${addr.port}/api/v1/bot/v2/webhook`;

      env.setMemberResult({ ok: true, status: 'member' });
      const verifyPayload = {
        update_id: 8150,
        callback_query: {
          id: 'cbq-recover',
          from: { id: userId, first_name: 'Nima' },
          message: { message_id: 77, chat: { id: userId, type: 'private' } },
          data: `gate:verify:${userId}`,
        },
      };

      const failRes = await fetch(webhookUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Telegram-Bot-Api-Secret-Token': webhookSecret,
        },
        body: JSON.stringify(verifyPayload),
      });
      expect(failRes.status).toBe(502);

      const retryRes = await fetch(webhookUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Telegram-Bot-Api-Secret-Token': webhookSecret,
        },
        body: JSON.stringify(verifyPayload),
      });
      expect(retryRes.status).toBe(200);
      expect(env.editedMessages).toHaveLength(1);
      expect(env.editedMessages[0].text).toContain('Hello Nima.');
    });
  });

  describe('Part 2 — Direct Mini App Server & Client Gate (Without Bot Interaction)', () => {
    async function startMiniAppServer(opts?: {
      memberStatus?: GetChatMemberResult | (() => Promise<GetChatMemberResult>);
      nowMs?: () => number;
    }) {
      const db = openDatabase(':memory:');
      runMigrations(db);
      const botOpDb = openDatabase(':memory:');
      cleanups.push(() => {
        db.close();
        botOpDb.close();
      });

      const botToken = '777888999:MINIAPP_GATE_TEST_SECRET_TOKEN_XYZ';
      let currentStatus: GetChatMemberResult | (() => Promise<GetChatMemberResult>) =
        opts?.memberStatus ?? { ok: true, status: 'left' };

      const botClient: TelegramBotTransport = {
        sendMessage: async () => ({ ok: true, messageId: 1 }),
        answerCallbackQuery: async () => ({ ok: true }),
        getChatMember: async () => {
          if (typeof currentStatus === 'function') {
            return currentStatus();
          }
          return currentStatus;
        },
      };

      const botDataStore = createOperationalBotDataStore({
        operationalDb: botOpDb,
        botClient,
        storeOptions: opts?.nowMs ? { now: opts.nowMs } : undefined,
      });

      const app = createApiApp({
        db,
        env: loadEnv({
          NODE_ENV: 'test',
          TELEGRAM_BOT_TOKEN: botToken,
          SESSION_SECRET: 'miniapp-gate-session-secret-0123456',
          PAYMENT_VERIFICATION_MODE: 'DRY_RUN',
          LICENSE_ISSUANCE_MODE: 'DRY_RUN',
          RATE_LIMIT_ENABLED: 'false',
        }),
        botDataStore,
        botClient,
      });

      const server = http.createServer(app);
      await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
      cleanups.push(() => new Promise<void>((r) => server.close(() => r())));
      const addr = server.address();
      if (!addr || typeof addr === 'string') throw new Error('Bind failed');

      return {
        baseUrl: `http://127.0.0.1:${addr.port}`,
        botToken,
        botDataStore,
        setMemberStatus: (next: GetChatMemberResult | (() => Promise<GetChatMemberResult>)) => {
          currentStatus = next;
        },
      };
    }

    it('enforces server-side channel gate across /auth/telegram, /me, /channel-gate/verify, and ALL protected API routes without bot history', async () => {
      let nowMs = 1_700_000_000_000;
      const srv = await startMiniAppServer({
        memberStatus: { ok: true, status: 'left' },
        nowMs: () => nowMs,
      });

      // Direct Mini App user (710001) has NEVER interacted with the bot
      const directInitData = createSignedTelegramInitData(
        { id: 710001, first_name: 'DirectUser', username: 'direct_miniapp' },
        srv.botToken
      );

      // 1. Auth exchange succeeds for Telegram identity, reports non_member, never leaks bot token
      const authRes = await fetch(`${srv.baseUrl}/api/v1/auth/telegram`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          initData: directInitData,
          // Client tampering attempts MUST be ignored completely
          telegramId: ConfiguredBackendOwnerTelegramId,
          isMember: true,
        }),
      });
      expect(authRes.status).toBe(200);
      const authJson = (await authRes.json()) as {
        token: string;
        user: { telegram_id: string };
        channelMembership: { channel: string; status: string; ownerBypass: boolean };
      };
      expect(authJson.user.telegram_id).toBe('710001');
      expect(authJson.channelMembership.channel).toBe('@AMIR_BTC_2024');
      expect(authJson.channelMembership.status).toBe('non_member');
      expect(authJson.channelMembership.ownerBypass).toBe(false);
      expect(JSON.stringify(authJson)).not.toContain(srv.botToken);

      // 2. Direct API calls to EVERY protected route MUST fail closed with 403 CHANNEL_MEMBERSHIP_REQUIRED
      const protectedCalls: Array<{ method: string; path: string; body?: unknown }> = [
        { method: 'GET', path: '/api/v1/orders' },
        { method: 'POST', path: '/api/v1/orders', body: { planCode: 'EDGE_1M' } },
        { method: 'GET', path: '/api/v1/payments' },
        {
          method: 'POST',
          path: '/api/v1/payments/submit-tx',
          body: { orderCode: 'ORD-12345', txHash: `0x${'a'.repeat(64)}` },
        },
        { method: 'GET', path: '/api/v1/licenses' },
        { method: 'DELETE', path: '/api/v1/licenses/EDGE-TEST/devices/fp-1' },
        { method: 'GET', path: '/api/v1/support/tickets' },
        {
          method: 'POST',
          path: '/api/v1/support/tickets',
          body: { subject: 'Bypass test', message: 'Should fail cleanly' },
        },
        { method: 'GET', path: '/api/v1/notifications' },
        { method: 'GET', path: '/api/v1/admin/dashboard' },
      ];

      for (const call of protectedCalls) {
        const res = await fetch(`${srv.baseUrl}${call.path}`, {
          method: call.method,
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${authJson.token}`,
          },
          body: call.body ? JSON.stringify(call.body) : undefined,
        });
        expect(res.status, `${call.method} ${call.path} must return 403`).toBe(403);
        const body = (await res.json()) as { error: string; channel: string };
        expect(body.error).toBe('CHANNEL_MEMBERSHIP_REQUIRED');
        expect(body.channel).toBe('@AMIR_BTC_2024');
        expect(JSON.stringify(body)).not.toContain(srv.botToken);
      }

      // 3. User joins @AMIR_BTC_2024 -> Verify Membership bypasses negative cache immediately using SAME session token
      srv.setMemberStatus({ ok: true, status: 'member' });
      const verifyRes = await fetch(`${srv.baseUrl}/api/v1/channel-gate/verify`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${authJson.token}`,
        },
        body: JSON.stringify({ telegramId: '999999', isMember: false }),
      });
      expect(verifyRes.status).toBe(200);
      expect(await verifyRes.json()).toMatchObject({
        ok: true,
        channel: '@AMIR_BTC_2024',
        status: 'member',
        ownerBypass: false,
      });

      // Protected routes now succeed with the same Bearer session token
      const ordersRes = await fetch(`${srv.baseUrl}/api/v1/orders`, {
        headers: { Authorization: `Bearer ${authJson.token}` },
      });
      expect(ordersRes.status).toBe(200);

      // 4. User later leaves @AMIR_BTC_2024 -> after 180s cache TTL, old Bearer token is blocked again!
      nowMs += 181_000;
      srv.setMemberStatus({ ok: true, status: 'left' });
      const revokedOrdersRes = await fetch(`${srv.baseUrl}/api/v1/orders`, {
        headers: { Authorization: `Bearer ${authJson.token}` },
      });
      expect(revokedOrdersRes.status).toBe(403);
      expect(((await revokedOrdersRes.json()) as { error: string }).error).toBe(
        'CHANNEL_MEMBERSHIP_REQUIRED'
      );

      // 5. Verification unavailable returns 503 fail-closed once previous cache entry expires
      nowMs += 181_000;
      srv.setMemberStatus(async () => {
        throw new Error('TELEGRAM_UNAVAILABLE');
      });
      const unavailVerify = await fetch(`${srv.baseUrl}/api/v1/channel-gate/verify`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${authJson.token}` },
      });
      expect(unavailVerify.status).toBe(200);
      expect(await unavailVerify.json()).toMatchObject({
        ok: false,
        status: 'verification_unavailable',
      });
      const unavailOrders = await fetch(`${srv.baseUrl}/api/v1/orders`, {
        headers: { Authorization: `Bearer ${authJson.token}` },
      });
      expect(unavailOrders.status).toBe(503);
      expect(((await unavailOrders.json()) as { error: string }).error).toBe(
        'CHANNEL_VERIFICATION_UNAVAILABLE'
      );

      // 6. Owner (831704732) direct Mini App entry bypasses channel check cleanly even when API fails
      const ownerInitData = createSignedTelegramInitData(
        { id: Number(ConfiguredBackendOwnerTelegramId), first_name: 'Owner' },
        srv.botToken
      );
      const ownerMe = await fetch(`${srv.baseUrl}/api/v1/me`, {
        headers: { 'X-Telegram-Init-Data': ownerInitData },
      });
      expect(ownerMe.status).toBe(200);
      expect(await ownerMe.json()).toMatchObject({
        channelMembership: {
          channel: '@AMIR_BTC_2024',
          status: 'member',
          ownerBypass: true,
        },
      });
      const ownerOrders = await fetch(`${srv.baseUrl}/api/v1/orders`, {
        headers: { 'X-Telegram-Init-Data': ownerInitData },
      });
      expect(ownerOrders.status).toBe(200);

      // 7. Tampered or invalid initData rejected cleanly (401)
      const invalidMe = await fetch(`${srv.baseUrl}/api/v1/me`, {
        headers: { 'X-Telegram-Init-Data': `${directInitData}tampered` },
      });
      expect(invalidMe.status).toBe(401);
    });

    it('blocks Trial, Pairing, onboarding, and tabs in Mini App UI until server verification completes', () => {
      const origWindow = (globalThis as { window?: unknown }).window;
      cleanups.push(() => {
        if (origWindow === undefined) {
          delete (globalThis as { window?: unknown }).window;
        } else {
          (globalThis as { window?: unknown }).window = origWindow;
        }
      });

      const validTrialToken = 'T'.repeat(64);

      // 1. Telegram WebApp launch with initData + Trial deep link + client tampering localStorage -> MUST render Gate (checking), NOT Trial or Onboarding or AppShell!
      const storage = new Map<string, string>([
        [LOCALE_STORAGE_KEY, 'en'],
        ['channel_member', 'true'],
        ['isMember', 'true'],
      ]);
      (globalThis as { window?: unknown }).window = {
        localStorage: {
          getItem: (k: string) => storage.get(k) ?? null,
          setItem: (k: string, v: string) => storage.set(k, v),
        },
        location: { hostname: 'miniapp.edge-license.example', search: `?startapp=${validTrialToken}` },
        Telegram: {
          WebApp: {
            initData: 'user=%7B%22id%22%3A710002%7D&auth_date=1700000000&hash=pending_server_check',
            initDataUnsafe: { start_param: validTrialToken },
            ready: () => {},
            expand: () => {},
          },
        },
      };

      const gatedAppHtml = renderToStaticMarkup(React.createElement(App));
      expect(gatedAppHtml).toContain('data-testid="channel-membership-gate"');
      expect(gatedAppHtml).toContain('data-gate-state="checking"');
      expect(gatedAppHtml).not.toContain('data-testid="language-onboarding"');
      expect(gatedAppHtml).not.toContain('72-Hour Trial Activation');
      expect(gatedAppHtml).not.toContain('data-tab="home"');

      // 2. Non-Telegram unauthenticated production host -> fails closed cleanly
      const prodRuntime = detectTelegramRuntime({
        webApp: null,
        isDevBuild: false,
        hostname: 'miniapp.edge-license.example',
        search: `?startapp=${validTrialToken}`,
      });
      const prodLockHtml = renderToStaticMarkup(
        React.createElement(App, { runtimeOverride: prodRuntime })
      );
      expect(prodLockHtml).toContain('data-testid="telegram-only-lock"');
      expect(prodLockHtml).not.toContain('72-Hour Trial Activation');
      expect(prodLockHtml).not.toContain('data-tab="home"');

      // 3. ChannelMembershipGateView renders bilingual, Persian RTL, English LTR, and verification_unavailable states cleanly
      const bilingualHtml = renderToStaticMarkup(
        React.createElement(ChannelMembershipGateView, {
          state: 'not_member',
          locale: null,
          feedbackKind: 'still_not_member',
          onVerifyMembership: () => {},
        })
      );
      expect(bilingualHtml).toContain('https://t.me/AMIR_BTC_2024');
      expect(bilingualHtml).toContain('عضویت در کانال رسمی الزامی است');
      expect(bilingualHtml).toContain('Official Channel Membership Required');
      expect(bilingualHtml).toContain('data-testid="channel-gate-verify-btn"');

      const faUnavailableHtml = renderToStaticMarkup(
        React.createElement(ChannelMembershipGateView, {
          state: 'verification_unavailable',
          locale: 'fa',
          feedbackKind: 'unavailable',
          onVerifyMembership: () => {},
        })
      );
      expect(faUnavailableHtml).toContain('dir="rtl"');
      expect(faUnavailableHtml).toContain('بررسی عضویت موقتاً در دسترس نیست');
    });
  });
});
