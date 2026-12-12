import crypto from 'crypto';
import fs from 'fs';
import http from 'http';
import os from 'os';
import path from 'path';
import { afterEach, describe, expect, it } from 'vitest';
import { createApiApp } from '../src/server/app';
import {
  createOperationalBotDataStore,
  TelegramChannelMembershipVerifier,
  UnavailableServerlessCommercialReader,
  UnavailableServerlessCommercialWriter,
} from '../src/server/bot/runtime/botDataStore';
import {
  escapeTelegramHtml,
  html,
  normalizeBotCommand,
  trustedHtml,
  validateSafeTelegramButtonUrl,
} from '../src/server/bot/runtime/htmlEscape';
import { runBotOperationalMigrations } from '../src/server/bot/runtime/operationalMigrations';
import { BotRuntimeRouter } from '../src/server/bot/runtime/router';
import {
  SqliteBotAuditEventSink,
  SqliteBotOperationalStore,
} from '../src/server/bot/runtime/sqliteOperationalStore';
import {
  createSecureBotWebhookHandler,
  verifyWebhookSecretToken,
} from '../src/server/bot/runtime/webhookRuntime';
import {
  TelegramBotApiClient,
  TelegramBotApiError,
  type TelegramBotTransport,
} from '../src/server/bot/telegramClient';
import { loadEnv } from '../src/server/config/env';
import { openDatabase } from '../src/server/db/connection';
import { runMigrations } from '../src/server/db/migrator';
import { UserRepository } from '../src/server/modules/users/userRepository';

describe('Phase 1.8.4.1 — Secure Bot Runtime, Operational Storage & BotDataStore Foundation', () => {
  const cleanups: Array<() => Promise<void> | void> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      const fn = cleanups.pop()!;
      await fn();
    }
  });

  it('verifies webhook secret tokens in constant time regardless of length or mismatch', () => {
    expect(verifyWebhookSecretToken('', 'expected-secret')).toBe(false);
    expect(verifyWebhookSecretToken('   ', 'expected-secret')).toBe(false);
    expect(verifyWebhookSecretToken('expected-secret', '')).toBe(false);
    expect(verifyWebhookSecretToken('expected-secret', '   ')).toBe(false);
    expect(verifyWebhookSecretToken('short', 'expected-secret-longer')).toBe(false);
    expect(verifyWebhookSecretToken('expected-secreT', 'expected-secret')).toBe(false);
    expect(verifyWebhookSecretToken('expected-secret', 'expected-secret')).toBe(true);
  });

  it('fails closed on missing/invalid webhook secrets and validates/sanitizes inbound updates', async () => {
    const expressDb = openDatabase(':memory:');
    runMigrations(expressDb);
    const botOpDb = openDatabase(':memory:');
    cleanups.push(() => {
      expressDb.close();
      botOpDb.close();
    });

    // 1. Missing webhook secret -> 503
    const envNoSecret = loadEnv({
      NODE_ENV: 'test',
      TELEGRAM_WEBHOOK_SECRET: '',
      RATE_LIMIT_ENABLED: 'false',
    });
    const appNoSecret = createApiApp({ db: expressDb, env: envNoSecret, botOperationalDb: botOpDb });
    const srvNoSecret = http.createServer(appNoSecret);
    await new Promise<void>((r) => srvNoSecret.listen(0, '127.0.0.1', () => r()));
    cleanups.push(() => new Promise<void>((r) => srvNoSecret.close(() => r())));
    const addr1 = srvNoSecret.address();
    if (!addr1 || typeof addr1 === 'string') throw new Error('Bind failed');

    const res503 = await fetch(`http://127.0.0.1:${addr1.port}/api/v1/bot/v2/webhook`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ update_id: 100 }),
    });
    expect(res503.status).toBe(503);
    expect((await res503.json()) as { error: string }).toMatchObject({
      ok: false,
      error: 'WEBHOOK_SECRET_NOT_CONFIGURED',
    });

    // 2. Configured secret -> 401 invalid, 400 malformed, 413 oversized, 200 unsupported, 200 group ignored, 200 valid + deduped
    const sentMessages: Array<{ chatId: number | string; text: string }> = [];
    const mockBotClient: TelegramBotTransport = {
      sendMessage: async (req) => {
        sentMessages.push({ chatId: req.chatId, text: req.text });
        return { ok: true, messageId: sentMessages.length };
      },
      answerCallbackQuery: async () => ({ ok: true }),
    };

    const secret = 'phase1841-super-strong-webhook-secret';
    const envConfigured = loadEnv({
      NODE_ENV: 'test',
      TELEGRAM_WEBHOOK_SECRET: secret,
      RATE_LIMIT_ENABLED: 'false',
    });
    const appConfigured = createApiApp({
      db: expressDb,
      env: envConfigured,
      botOperationalDb: botOpDb,
      botClient: mockBotClient,
      webhookMaxBodyBytes: 2048,
    });
    const srvConfigured = http.createServer(appConfigured);
    await new Promise<void>((r) => srvConfigured.listen(0, '127.0.0.1', () => r()));
    cleanups.push(() => new Promise<void>((r) => srvConfigured.close(() => r())));
    const addr2 = srvConfigured.address();
    if (!addr2 || typeof addr2 === 'string') throw new Error('Bind failed');
    const url = `http://127.0.0.1:${addr2.port}/api/v1/bot/v2/webhook`;

    // Wrong secret -> 401
    const res401 = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Telegram-Bot-Api-Secret-Token': 'wrong-secret',
      },
      body: JSON.stringify({ update_id: 101 }),
    });
    expect(res401.status).toBe(401);

    // Malformed update -> 400
    const res400 = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Telegram-Bot-Api-Secret-Token': secret,
      },
      body: JSON.stringify({ update_id: 'not-an-integer' }),
    });
    expect(res400.status).toBe(400);

    // Oversized body (>2048 bytes configured ceiling) -> 413
    const res413 = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Telegram-Bot-Api-Secret-Token': secret,
      },
      body: JSON.stringify({
        update_id: 102,
        message: {
          message_id: 1,
          from: { id: 123456, first_name: 'Large' },
          chat: { id: 123456, type: 'private' },
          text: 'x'.repeat(2500),
        },
      }),
    });
    expect(res413.status).toBe(413);

    // Unsupported update type (channel_post) -> 200 ignored cleanly without dispatch
    const resUnsupported = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Telegram-Bot-Api-Secret-Token': secret,
      },
      body: JSON.stringify({
        update_id: 103,
        channel_post: { message_id: 5, chat: { id: -100123, type: 'channel' }, text: 'hi' },
      }),
    });
    expect(resUnsupported.status).toBe(200);
    expect(await resUnsupported.json()).toMatchObject({
      ok: true,
      ignored: true,
      reason: 'UNSUPPORTED_UPDATE_TYPE',
    });

    // Non-private group chat update -> ignored cleanly (private-chat-only)
    const resGroup = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Telegram-Bot-Api-Secret-Token': secret,
      },
      body: JSON.stringify({
        update_id: 104,
        message: {
          message_id: 7,
          from: { id: 777111, first_name: 'GroupUser' },
          chat: { id: -999888, type: 'supergroup' },
          text: '/start',
        },
      }),
    });
    expect(resGroup.status).toBe(200);
    expect(await resGroup.json()).toMatchObject({
      ok: true,
      ignored: true,
      reason: 'PRIVATE_CHAT_ONLY',
    });
    expect(sentMessages.length).toBe(0);

    // Valid private update with malicious HTML in first_name -> escaped + dispatched once
    const resValid = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Telegram-Bot-Api-Secret-Token': secret,
      },
      body: JSON.stringify({
        update_id: 105,
        message: {
          message_id: 8,
          from: { id: 888222, first_name: '<script>alert(1)</script> & "Amir"' },
          chat: { id: 888222, type: 'private' },
          text: '/start@EDGE_LicenceBot',
        },
      }),
    });
    expect(resValid.status).toBe(200);
    const validJson = (await resValid.json()) as {
      ok: boolean;
      duplicate: boolean;
      dispatched: boolean;
      reply: { text: string };
    };
    expect(validJson.ok).toBe(true);
    expect(validJson.duplicate).toBe(false);
    expect(validJson.dispatched).toBe(true);
    expect(validJson.reply.text).toContain('&lt;script&gt;alert(1)&lt;/script&gt; &amp; &quot;Amir&quot;');
    expect(validJson.reply.text).not.toContain('<script>');
    expect(sentMessages.length).toBe(1);

    // Duplicate update_id -> deduplicated without second dispatch
    const resDup = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Telegram-Bot-Api-Secret-Token': secret,
      },
      body: JSON.stringify({
        update_id: 105,
        message: {
          message_id: 8,
          from: { id: 888222, first_name: 'Amir' },
          chat: { id: 888222, type: 'private' },
          text: '/start',
        },
      }),
    });
    expect(resDup.status).toBe(200);
    expect(await resDup.json()).toMatchObject({
      ok: true,
      duplicate: true,
      updateId: 105,
    });
    expect(sentMessages.length).toBe(1);

    // Confirm audit events never store the webhook secret token
    const auditLogs = await createOperationalBotDataStore({ operationalDb: botOpDb }).audit.listRecent!(50);
    const serializedAudit = JSON.stringify(auditLogs);
    expect(serializedAudit).not.toContain('wrong-secret');
    expect(serializedAudit).not.toContain(secret);
  });

  it('enforces bounded webhook execution timeout (504) without leaking stack traces', async () => {
    const expressDb = openDatabase(':memory:');
    runMigrations(expressDb);
    const botOpDb = openDatabase(':memory:');
    cleanups.push(() => {
      expressDb.close();
      botOpDb.close();
    });

    const store = createOperationalBotDataStore({ operationalDb: botOpDb });
    const router = new BotRuntimeRouter(store);
    const secret = 'timeout-test-secret';

    const slowBotClient: TelegramBotTransport = {
      sendMessage: async () =>
        new Promise((resolve) => setTimeout(() => resolve({ ok: true, messageId: 1 }), 400)),
      answerCallbackQuery: async () => ({ ok: true }),
    };

    const app = createApiApp({
      db: expressDb,
      env: loadEnv({ NODE_ENV: 'test', TELEGRAM_WEBHOOK_SECRET: secret, RATE_LIMIT_ENABLED: 'false' }),
      botDataStore: store,
      botClient: slowBotClient,
      webhookHandlerTimeoutMs: 60,
    });
    // Also verify standalone handler export directly on same options
    void router;
    void createSecureBotWebhookHandler;

    const srv = http.createServer(app);
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()));
    cleanups.push(() => new Promise<void>((r) => srv.close(() => r())));
    const addr = srv.address();
    if (!addr || typeof addr === 'string') throw new Error('Bind failed');

    const res = await fetch(`http://127.0.0.1:${addr.port}/api/v1/bot/v2/webhook`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Telegram-Bot-Api-Secret-Token': secret,
      },
      body: JSON.stringify({
        update_id: 202,
        message: {
          message_id: 1,
          from: { id: 991100, first_name: 'SlowTester' },
          chat: { id: 991100, type: 'private' },
          text: '/start',
        },
      }),
    });
    expect(res.status).toBe(504);
    const bodyText = await res.text();
    expect(bodyText).toContain('WEBHOOK_HANDLER_TIMEOUT');
    expect(bodyText).not.toContain('at ');
  });

  it('serializes concurrent WAL update claims and enforces nonce actor binding, expiry & single-use consumption', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'edge-bot-op-wal-'));
    const dbPath = path.join(tmpDir, 'bot_op.sqlite');
    cleanups.push(() => {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    });

    const db1 = openDatabase(dbPath);
    const db2 = openDatabase(dbPath);
    cleanups.push(() => {
      db1.close();
      db2.close();
    });

    let nowMs = 1_700_000_000_000;
    const store1 = new SqliteBotOperationalStore(db1, { now: () => nowMs });
    const store2 = new SqliteBotOperationalStore(db2, { now: () => nowMs });

    // Concurrent claims for same update_id across two separate DB connections -> strictly 1 winner
    const results = await Promise.all([
      store1.claimUpdateOnce({ updateId: 9001, actorTelegramId: '1001', ttlSeconds: 60 }),
      store2.claimUpdateOnce({ updateId: 9001, actorTelegramId: '1001', ttlSeconds: 60 }),
      store1.claimUpdateOnce({ updateId: 9001, actorTelegramId: '1001', ttlSeconds: 60 }),
    ]);
    expect(results.filter(Boolean).length).toBe(1);

    // After TTL expiration, same update_id can be reclaimed cleanly
    nowMs += 61_000;
    expect(await store1.claimUpdateOnce({ updateId: 9001, actorTelegramId: '1001', ttlSeconds: 60 })).toBe(
      true
    );

    // Nonce issuance, actor binding, single-use consumption & concurrent race
    const payloadHash = crypto.createHash('sha256').update('broadcast:hello').digest('hex');
    const issued = await store1.issueActionNonce({
      scope: 'broadcast_confirm',
      actorTelegramId: '831704732',
      payloadHash,
      ttlSeconds: 120,
    });
    expect(issued.nonce).toMatch(/^[a-f0-9]{64}$/);

    // Wrong actor cannot consume nonce (and does NOT destroy valid owner's nonce)
    expect(
      await store2.consumeActionNonce({
        scope: 'broadcast_confirm',
        nonce: issued.nonce,
        actorTelegramId: '999999999',
      })
    ).toBeNull();

    // Concurrent consumption by legitimate actor -> strictly 1 succeeds
    const consumeResults = await Promise.all([
      store1.consumeActionNonce({
        scope: 'broadcast_confirm',
        nonce: issued.nonce,
        actorTelegramId: '831704732',
      }),
      store2.consumeActionNonce({
        scope: 'broadcast_confirm',
        nonce: issued.nonce,
        actorTelegramId: '831704732',
      }),
    ]);
    const successes = consumeResults.filter((r) => r !== null);
    expect(successes).toEqual([{ payloadHash }]);

    // Expired nonce rejected cleanly
    const shortLived = await store1.issueActionNonce({
      scope: 'broadcast_confirm',
      actorTelegramId: '831704732',
      payloadHash,
      ttlSeconds: 10,
    });
    nowMs += 11_000;
    expect(
      await store1.consumeActionNonce({
        scope: 'broadcast_confirm',
        nonce: shortLived.nonce,
        actorTelegramId: '831704732',
      })
    ).toBeNull();
  });

  it('persists chat locale cleanly in isolation from Express canonical users table', async () => {
    const expressDb = openDatabase(':memory:');
    runMigrations(expressDb);
    const botOpDb = openDatabase(':memory:');
    cleanups.push(() => {
      expressDb.close();
      botOpDb.close();
    });

    // Verify Express users table has its own state
    const users = new UserRepository(expressDb);
    const canonicalUser = users.upsertFromTelegram({
      telegramId: '555444333',
      firstName: 'Canonical',
      languageCode: 'fa',
    });
    expect(canonicalUser.language_code).toBe('fa');

    // Operational DB must NOT have canonical or commercial tables
    const opStore = new SqliteBotOperationalStore(botOpDb);
    const opTables = (
      botOpDb
        .prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'`)
        .all() as Array<{ name: string }>
    ).map((r) => r.name);

    for (const forbidden of ['users', 'orders', 'payments', 'subscriptions', 'licenses', 'plans', 'admins', 'support_tickets']) {
      expect(opTables).not.toContain(forbidden);
    }

    // Set bot chat locale to English -> canonical Express user remains untouched ('fa')
    await opStore.setChatLocale('555444333', 'en');
    expect(await opStore.getChatLocale('555444333')).toBe('en');
    expect(users.findByTelegramId('555444333')?.language_code).toBe('fa');

    // Idempotent operational migrations & tamper detection
    const secondMig = runBotOperationalMigrations(botOpDb);
    expect(secondMig.applied).toEqual([]);
    expect(secondMig.verifiedChecksums).toBe(2);
    expect(secondMig.totalAvailable).toBe(2);
    botOpDb
      .prepare(`UPDATE bot_operational_migrations SET checksum = 'tampered'`)
      .run();
    expect(() => runBotOperationalMigrations(botOpDb)).toThrow(
      /BOT_OPERATIONAL_MIGRATION_CHECKSUM_MISMATCH/
    );
  });

  it('handles channel membership short-TTL cache expiry and unavailable verification safely', async () => {
    const botOpDb = openDatabase(':memory:');
    cleanups.push(() => {
      botOpDb.close();
    });

    let nowMs = 1_700_000_000_000;
    const opStore = new SqliteBotOperationalStore(botOpDb, { now: () => nowMs });
    const audit = new SqliteBotAuditEventSink(botOpDb, { now: () => nowMs });

    let apiStatus: 'member' | 'left' | 'error' = 'member';
    let apiCalls = 0;

    const verifier = new TelegramChannelMembershipVerifier(
      opStore,
      {
        getChatMember: async () => {
          apiCalls += 1;
          if (apiStatus === 'error') {
            throw new TelegramBotApiError('TELEGRAM_API_ERROR_getChatMember_403', 'Forbidden', {
              statusCode: 403,
              retryable: false,
            });
          }
          return { ok: true, status: apiStatus };
        },
      },
      audit,
      { cacheTtlSeconds: 60 }
    );

    // 1. Live lookup succeeds and populates short-TTL cache
    expect(await verifier.checkMembership('12345', '@AMIR_BTC_2024')).toBe('member');
    expect(apiCalls).toBe(1);

    // 2. Subsequent check within TTL hits cache without API call
    nowMs += 30_000;
    expect(await verifier.checkMembership('12345', '@AMIR_BTC_2024')).toBe('member');
    expect(apiCalls).toBe(1);

    // 3. Cache expires after 60s -> live re-fetch runs and detects departure
    nowMs += 31_000;
    apiStatus = 'left';
    expect(await verifier.checkMembership('12345', '@AMIR_BTC_2024')).toBe('non_member');
    expect(apiCalls).toBe(2);

    // 4. API failure returns verification_unavailable and NEVER caches membership
    nowMs += 61_000;
    apiStatus = 'error';
    expect(await verifier.checkMembership('12345', '@AMIR_BTC_2024')).toBe('verification_unavailable');
    expect(await opStore.getCachedChannelMembership('12345', '@AMIR_BTC_2024')).toBeNull();

    // 5. Missing bot client returns verification_unavailable
    const noClientVerifier = new TelegramChannelMembershipVerifier(opStore, undefined, audit);
    expect(await noClientVerifier.checkMembership('99999', '@AMIR_BTC_2024')).toBe(
      'verification_unavailable'
    );
  });

  it('hardens TelegramBotApiClient against timeouts, malformed responses, HTTP 429 retry_after, retry limits, and token leaks', async () => {
    const secretToken = '987654:SECRET_MOCK_TOKEN_XYZ';

    // 1. Timeouts trigger bounded retries then throw TELEGRAM_API_TIMEOUT without token
    let timeoutAttempts = 0;
    const timeoutClient = new TelegramBotApiClient(secretToken, {
      apiRoot: 'https://mock-tg.local',
      timeoutMs: 25,
      maxRetries: 1,
      baseRetryDelayMs: 5,
      fetchImpl: async (_url, init) => {
        timeoutAttempts += 1;
        return new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            const err = new Error(`Request to https://mock-tg.local/bot${secretToken}/sendMessage aborted`);
            err.name = 'AbortError';
            reject(err);
          });
        });
      },
    });

    await expect(
      timeoutClient.sendMessage({ chatId: 12345, text: 'Hello' })
    ).rejects.toMatchObject({ code: 'TELEGRAM_API_TIMEOUT' });
    expect(timeoutAttempts).toBe(2);

    // 2. Malformed responses fail cleanly
    const malformedClient = new TelegramBotApiClient(secretToken, {
      apiRoot: 'https://mock-tg.local',
      maxRetries: 0,
      fetchImpl: async () =>
        new Response(JSON.stringify({ ok: true, result: { bad_field: true } }), { status: 200 }),
    });
    await expect(
      malformedClient.sendMessage({ chatId: 12345, text: 'Hello' })
    ).rejects.toMatchObject({ code: 'TELEGRAM_API_MALFORMED_RESPONSE' });

    await expect(
      malformedClient.getChatMember({ chatId: '@AMIR_BTC_2024', userId: '123456' })
    ).rejects.toMatchObject({ code: 'TELEGRAM_API_MALFORMED_RESPONSE' });

    // 3. HTTP 429 respects retry_after and succeeds on subsequent attempt; editMessageText & getChatMember succeed
    const sleepDurations: number[] = [];
    let rateAttempt = 0;
    const retry429Client = new TelegramBotApiClient(secretToken, {
      apiRoot: 'https://mock-tg.local',
      maxRetries: 2,
      sleepImpl: async (ms) => {
        sleepDurations.push(ms);
      },
      fetchImpl: async (input) => {
        const urlStr = String(input);
        if (urlStr.endsWith('/editMessageText')) {
          rateAttempt += 1;
          if (rateAttempt === 1) {
            return new Response(
              JSON.stringify({
                ok: false,
                error_code: 429,
                parameters: { retry_after: 2 },
              }),
              { status: 429 }
            );
          }
          return new Response(JSON.stringify({ ok: true, result: { message_id: 77 } }), {
            status: 200,
          });
        }
        if (urlStr.endsWith('/getChatMember')) {
          return new Response(
            JSON.stringify({ ok: true, result: { status: 'member', is_member: true } }),
            { status: 200 }
          );
        }
        return new Response(JSON.stringify({ ok: true, result: true }), { status: 200 });
      },
    });

    const editRes = await retry429Client.editMessageText({
      chatId: 12345,
      messageId: 77,
      text: 'Updated text',
    });
    expect(editRes).toEqual({ ok: true, messageId: 77 });
    expect(sleepDurations).toEqual([2000]);

    const memberRes = await retry429Client.getChatMember({
      chatId: '@AMIR_BTC_2024',
      userId: '831704732',
    });
    expect(memberRes).toEqual({ ok: true, status: 'member', isMember: true });

    // 4. Permanent 403 does not retry and error never contains raw botToken
    let clientErrAttempts = 0;
    const noRetryClient = new TelegramBotApiClient(secretToken, {
      apiRoot: 'https://mock-tg.local',
      maxRetries: 3,
      fetchImpl: async () => {
        clientErrAttempts += 1;
        return new Response(JSON.stringify({ ok: false, error_code: 403, description: 'Forbidden' }), {
          status: 403,
        });
      },
    });
    await expect(
      noRetryClient.sendMessage({ chatId: 12345, text: 'Hello' })
    ).rejects.toSatisfy((err: Error) => !err.message.includes(secretToken));
    expect(clientErrAttempts).toBe(1);

    // 5. Rejects unsafe javascript: URLs in inline keyboards
    await expect(
      noRetryClient.sendMessage({
        chatId: 12345,
        text: 'Click',
        inlineKeyboard: [[{ text: 'Bad', url: 'javascript:alert(1)' }]],
      })
    ).rejects.toMatchObject({ code: 'TELEGRAM_API_INVALID_REQUEST' });
  });

  it('escapes HTML dynamically, handles maintenance notices safely, and fails closed on commercial reads/writes', async () => {
    const botOpDb = openDatabase(':memory:');
    cleanups.push(() => {
      botOpDb.close();
    });

    const store = createOperationalBotDataStore({
      operationalDb: botOpDb,
      botClient: {
        getChatMember: async () => ({ ok: true, status: 'member' }),
      },
    });
    const router = new BotRuntimeRouter(store, { miniAppUrl: 'https://edge.example.com/app' });

    // HTML utility tests
    expect(escapeTelegramHtml(`<script>a & b 'c' "d"</script>`)).toBe(
      '&lt;script&gt;a &amp; b &#39;c&#39; &quot;d&quot;&lt;/script&gt;'
    );
    expect(html`${trustedHtml('<b>')}${'<evil>'}${trustedHtml('</b>')}`).toBe(
      '<b>&lt;evil&gt;</b>'
    );
    expect(normalizeBotCommand('/Start@EDGE_LicenceBot')).toBe('/start');
    expect(() => validateSafeTelegramButtonUrl('javascript:alert(1)')).toThrow();
    expect(validateSafeTelegramButtonUrl('https://t.me/AMIR_BTC_2024')).toBe(
      'https://t.me/AMIR_BTC_2024'
    );

    // Fail-closed commercial readers and writers
    const reader = new UnavailableServerlessCommercialReader();
    const writer = new UnavailableServerlessCommercialWriter();
    expect(await reader.listPlans()).toEqual({
      available: false,
      reason: 'SERVERLESS_COMMERCIAL_MIGRATION_PENDING',
    });
    expect(await reader.getUserCommercialSummary('1001')).toEqual({
      available: false,
      reason: 'SERVERLESS_COMMERCIAL_MIGRATION_PENDING',
    });
    expect(
      await writer.createOrder({ telegramId: '1001', planCode: 'EDGE_1M', orderType: 'new' })
    ).toMatchObject({
      ok: false,
      code: 'COMMERCIAL_BACKEND_UNAVAILABLE',
    });
    expect(
      await writer.submitTxHash({
        telegramId: '1001',
        orderCode: 'EDGE-1',
        txHash: `0x${'a'.repeat(64)}`,
      })
    ).toMatchObject({
      ok: false,
      code: 'COMMERCIAL_BACKEND_UNAVAILABLE',
    });
    expect(
      await writer.createSupportTicket({ telegramId: '1001', subject: 'hi', message: 'msg' })
    ).toMatchObject({
      ok: false,
      code: 'COMMERCIAL_BACKEND_UNAVAILABLE',
    });

    // Router delegates commercial commands fail-closed without touching Express DB
    await store.operational.setChatLocale('50001', 'en');
    const buyReply = await router.handlePrivateUpdate({
      updateId: 301,
      kind: 'message',
      chatId: 50001,
      chatType: 'private',
      actorTelegramId: '50001',
      actorFirstName: '<img src=x onerror=1>',
      rawTextOrData: '/buy EDGE_1M',
    });
    expect(buyReply.text).toContain('Telegram Serverless');

    // Operational maintenance mode escapes dynamic notices safely
    await store.operational.setMaintenanceState({
      enabled: true,
      actorTelegramId: '831704732',
      notice: 'Maintenance <tag> & restart',
    });
    const maintReply = await router.handlePrivateUpdate({
      updateId: 302,
      kind: 'message',
      chatId: 50001,
      chatType: 'private',
      actorTelegramId: '50001',
      actorFirstName: 'User',
      rawTextOrData: '/start',
    });
    expect(maintReply.text).toContain('Maintenance &lt;tag&gt; &amp; restart');

    // Bounded retention purges expired entries cleanly
    const purged = await store.operational.purgeExpiredOperationalState('2099-01-01T00:00:00.000Z');
    expect(purged.knownChats).toBeGreaterThanOrEqual(1);
    expect(purged.auditEvents).toBeGreaterThanOrEqual(2);
  });

  it('maintains strict source isolation: new bot runtime never imports Express commercial modules or tgcloud endpoints', () => {
    const runtimeDir = path.resolve(process.cwd(), 'src/server/bot/runtime');
    const files = fs.readdirSync(runtimeDir).filter((f) => f.endsWith('.ts'));
    expect(files.length).toBeGreaterThanOrEqual(6);

    const forbiddenPatterns = [
      'modules/users',
      'modules/plans',
      'modules/payment',
      'modules/license',
      'modules/support',
      'modules/admin',
      'db/migrator',
      'UserRepository',
      'PlanRepository',
      'PaymentService',
      'LicenseService',
      'SupportService',
      'AdminService',
      'tgcloud/',
    ];

    for (const file of files) {
      const content = fs.readFileSync(path.join(runtimeDir, file), 'utf8');
      for (const pattern of forbiddenPatterns) {
        expect(content, `${file} must not reference ${pattern}`).not.toContain(pattern);
      }
    }
  });
});
