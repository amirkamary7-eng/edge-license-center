import fs from 'fs';
import http from 'http';
import os from 'os';
import path from 'path';
import { afterEach, describe, expect, it } from 'vitest';
import { createApiApp } from '../src/server/app';
import {
  createOperationalBotDataStore,
  TelegramChannelMembershipVerifier,
} from '../src/server/bot/runtime/botDataStore';
import { runBotOperationalMigrations } from '../src/server/bot/runtime/operationalMigrations';
import { BotRuntimeRouter } from '../src/server/bot/runtime/router';
import {
  SqliteBotAuditEventSink,
  SqliteBotOperationalStore,
} from '../src/server/bot/runtime/sqliteOperationalStore';
import { createSecureBotWebhookHandler } from '../src/server/bot/runtime/webhookRuntime';
import {
  TelegramBotApiClient,
  TelegramBotApiError,
  type TelegramBotTransport,
} from '../src/server/bot/telegramClient';
import { loadEnv } from '../src/server/config/env';
import { openDatabase } from '../src/server/db/connection';
import { runMigrations } from '../src/server/db/migrator';

function makePrivateStartUpdate(updateId: number, userId = 880011) {
  return {
    update_id: updateId,
    message: {
      message_id: updateId,
      from: { id: userId, first_name: 'RecoveryTester' },
      chat: { id: userId, type: 'private' as const },
      text: '/start',
    },
  };
}

describe('Phase 1.8.4.1.1 — Webhook Replay Recovery & Channel Membership Hardening', () => {
  const cleanups: Array<() => Promise<void> | void> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      const fn = cleanups.pop()!;
      await fn();
    }
  });

  it('prevents re-execution after successful completion and suppresses duplicates', async () => {
    const expressDb = openDatabase(':memory:');
    runMigrations(expressDb);
    const botOpDb = openDatabase(':memory:');
    cleanups.push(() => {
      expressDb.close();
      botOpDb.close();
    });

    let sendCount = 0;
    const botClient: TelegramBotTransport = {
      sendMessage: async () => {
        sendCount += 1;
        return { ok: true, messageId: sendCount };
      },
      answerCallbackQuery: async () => ({ ok: true }),
    };

    const secret = 'phase18411-secret';
    const app = createApiApp({
      db: expressDb,
      env: loadEnv({ NODE_ENV: 'test', TELEGRAM_WEBHOOK_SECRET: secret, RATE_LIMIT_ENABLED: 'false' }),
      botOperationalDb: botOpDb,
      botClient,
    });
    const srv = http.createServer(app);
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()));
    cleanups.push(() => new Promise<void>((r) => srv.close(() => r())));
    const addr = srv.address();
    if (!addr || typeof addr === 'string') throw new Error('Bind failed');
    const url = `http://127.0.0.1:${addr.port}/api/v1/bot/v2/webhook`;

    const first = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Telegram-Bot-Api-Secret-Token': secret,
      },
      body: JSON.stringify(makePrivateStartUpdate(10001)),
    });
    expect(first.status).toBe(200);
    expect(await first.json()).toMatchObject({ ok: true, duplicate: false, completed: true, dispatched: true });
    expect(sendCount).toBe(1);

    const second = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Telegram-Bot-Api-Secret-Token': secret,
      },
      body: JSON.stringify(makePrivateStartUpdate(10001)),
    });
    expect(second.status).toBe(200);
    expect(await second.json()).toMatchObject({
      ok: true,
      duplicate: true,
      status: 'already_completed',
      updateId: 10001,
    });
    expect(sendCount).toBe(1);
  });

  it('recovers cleanly after a thrown handler error AND after transient Bot API dispatch failure', async () => {
    const botOpDb = openDatabase(':memory:');
    cleanups.push(() => {
      botOpDb.close();
    });

    const store = createOperationalBotDataStore({ operationalDb: botOpDb });
    const baseRouter = new BotRuntimeRouter(store);

    let routerShouldThrow = true;
    const flakyRouter = {
      handlePrivateUpdate: async (u: Parameters<BotRuntimeRouter['handlePrivateUpdate']>[0]) => {
        if (routerShouldThrow) {
          throw new Error('SIMULATED_ROUTER_FAILURE');
        }
        return baseRouter.handlePrivateUpdate(u);
      },
    } as unknown as BotRuntimeRouter;

    let dispatchShouldFail = true;
    let sendSuccessCount = 0;
    const flakyBotClient: TelegramBotTransport = {
      sendMessage: async () => {
        if (dispatchShouldFail) {
          throw new TelegramBotApiError('TELEGRAM_API_ERROR_sendMessage_502', 'Upstream 502', {
            method: 'sendMessage',
            statusCode: 502,
            retryable: true,
          });
        }
        sendSuccessCount += 1;
        return { ok: true, messageId: sendSuccessCount };
      },
      answerCallbackQuery: async () => ({ ok: true }),
    };

    const secret = 'phase18411-recovery';
    const express = (await import('express')).default;
    const app = express();
    app.use(express.json());
    app.post(
      '/webhook',
      createSecureBotWebhookHandler({
        botDataStore: store,
        botRouter: flakyRouter,
        webhookSecret: secret,
        botClient: flakyBotClient,
        sendRepliesViaApi: true,
      })
    );
    const srv = http.createServer(app);
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()));
    cleanups.push(() => new Promise<void>((r) => srv.close(() => r())));
    const addr = srv.address();
    if (!addr || typeof addr === 'string') throw new Error('Bind failed');
    const url = `http://127.0.0.1:${addr.port}/webhook`;

    // Attempt 1: Handler throws -> 500, lease released so retry is allowed
    const errRes = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Telegram-Bot-Api-Secret-Token': secret,
      },
      body: JSON.stringify(makePrivateStartUpdate(10002)),
    });
    expect(errRes.status).toBe(500);

    // Attempt 2: Handler succeeds, Bot API fails transiently -> 502, lease released so retry is allowed
    routerShouldThrow = false;
    const dispatchFailRes = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Telegram-Bot-Api-Secret-Token': secret,
      },
      body: JSON.stringify(makePrivateStartUpdate(10002)),
    });
    expect(dispatchFailRes.status).toBe(502);
    expect(sendSuccessCount).toBe(0);

    // Attempt 3: Retry recovers completely -> 200 completed
    dispatchShouldFail = false;
    const recoveredRes = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Telegram-Bot-Api-Secret-Token': secret,
      },
      body: JSON.stringify(makePrivateStartUpdate(10002)),
    });
    expect(recoveredRes.status).toBe(200);
    expect(await recoveredRes.json()).toMatchObject({ ok: true, duplicate: false, completed: true, dispatched: true });
    expect(sendSuccessCount).toBe(1);

    // Attempt 4: Completed update cannot run again
    const replayRes = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Telegram-Bot-Api-Secret-Token': secret,
      },
      body: JSON.stringify(makePrivateStartUpdate(10002)),
    });
    expect(replayRes.status).toBe(200);
    expect(await replayRes.json()).toMatchObject({ ok: true, duplicate: true, status: 'already_completed' });
    expect(sendSuccessCount).toBe(1);
  });

  it('recovers cleanly after a handler timeout (504) without leaving the update stuck', async () => {
    const botOpDb = openDatabase(':memory:');
    cleanups.push(() => {
      botOpDb.close();
    });

    const store = createOperationalBotDataStore({ operationalDb: botOpDb });
    const baseRouter = new BotRuntimeRouter(store);

    let slowMode = true;
    const slowBotClient: TelegramBotTransport = {
      sendMessage: async () => {
        if (slowMode) {
          await new Promise((r) => setTimeout(r, 250));
        }
        return { ok: true, messageId: 99 };
      },
      answerCallbackQuery: async () => ({ ok: true }),
    };

    const secret = 'phase18411-timeout';
    const express = (await import('express')).default;
    const app = express();
    app.use(express.json());
    app.post(
      '/webhook',
      createSecureBotWebhookHandler({
        botDataStore: store,
        botRouter: baseRouter,
        webhookSecret: secret,
        botClient: slowBotClient,
        sendRepliesViaApi: true,
        handlerTimeoutMs: 60,
        processingLeaseSeconds: 10,
      })
    );
    const srv = http.createServer(app);
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()));
    cleanups.push(() => new Promise<void>((r) => srv.close(() => r())));
    const addr = srv.address();
    if (!addr || typeof addr === 'string') throw new Error('Bind failed');
    const url = `http://127.0.0.1:${addr.port}/webhook`;

    const timedOut = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Telegram-Bot-Api-Secret-Token': secret,
      },
      body: JSON.stringify(makePrivateStartUpdate(10003)),
    });
    expect(timedOut.status).toBe(504);

    // Retry succeeds immediately once upstream latency recovers
    slowMode = false;
    const recovered = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Telegram-Bot-Api-Secret-Token': secret,
      },
      body: JSON.stringify(makePrivateStartUpdate(10003)),
    });
    expect(recovered.status).toBe(200);
    expect(await recovered.json()).toMatchObject({ ok: true, duplicate: false, completed: true, dispatched: true });
  });

  it('prevents concurrent duplicate execution while lease is active and allows recovery after lease expiration', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'edge-bot-lease-wal-'));
    const dbPath = path.join(tmpDir, 'bot_lease.sqlite');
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

    // 1. Concurrent claim attempts on same update_id -> strictly 1 winner
    const [c1, c2, c3] = await Promise.all([
      store1.beginUpdateProcessing({ updateId: 20001, actorTelegramId: '777', leaseOwner: 'worker_A', leaseSeconds: 15 }),
      store2.beginUpdateProcessing({ updateId: 20001, actorTelegramId: '777', leaseOwner: 'worker_B', leaseSeconds: 15 }),
      store1.beginUpdateProcessing({ updateId: 20001, actorTelegramId: '777', leaseOwner: 'worker_C', leaseSeconds: 15 }),
    ]);
    const outcomes = [c1, c2, c3];
    const acquired = outcomes.filter((o) => o.status === 'acquired');
    const inProgress = outcomes.filter((o) => o.status === 'in_progress');
    expect(acquired.length).toBe(1);
    expect(inProgress.length).toBe(2);

    const firstOwner = acquired[0].status === 'acquired' ? acquired[0].leaseOwner : '';

    // 2. While first lease is active, another claim returns in_progress
    nowMs += 5_000;
    expect(
      await store2.beginUpdateProcessing({
        updateId: 20001,
        actorTelegramId: '777',
        leaseOwner: 'worker_D',
        leaseSeconds: 15,
      })
    ).toMatchObject({ status: 'in_progress' });

    // 3. Simulate worker crash -> lease expires after 15s -> recovery claim succeeds & stale owner cannot overwrite
    nowMs += 11_000; // total +16s > 15s lease
    const recovered = await store2.beginUpdateProcessing({
      updateId: 20001,
      actorTelegramId: '777',
      leaseOwner: 'worker_recovery',
      leaseSeconds: 15,
    });
    expect(recovered).toMatchObject({
      status: 'acquired',
      attemptCount: 2,
      leaseOwner: 'worker_recovery',
    });

    // Stale first worker waking up late CANNOT complete or release the recovery worker's lease
    expect(
      await store1.completeUpdateProcessing({ updateId: 20001, leaseOwner: firstOwner })
    ).toBe(false);
    expect(
      await store1.releaseUpdateProcessing({ updateId: 20001, leaseOwner: firstOwner, retryable: true })
    ).toBe('ignored');

    // Legitimate recovery worker completes update -> permanently blocks subsequent executions
    expect(
      await store2.completeUpdateProcessing({ updateId: 20001, leaseOwner: 'worker_recovery' })
    ).toBe(true);
    expect(
      await store1.beginUpdateProcessing({
        updateId: 20001,
        actorTelegramId: '777',
        leaseOwner: 'worker_late',
        leaseSeconds: 15,
      })
    ).toEqual({ status: 'already_completed' });
  });

  it('rejects concurrent HTTP webhook delivery with 409 while active lease is in flight and suppresses permanent API rejections', async () => {
    const expressDb = openDatabase(':memory:');
    runMigrations(expressDb);
    const botOpDb = openDatabase(':memory:');
    cleanups.push(() => {
      expressDb.close();
      botOpDb.close();
    });

    const store = createOperationalBotDataStore({ operationalDb: botOpDb });
    let releaseFirst!: () => void;
    let markEntered!: () => void;
    const firstEntered = new Promise<void>((resolve) => {
      markEntered = resolve;
    });
    let permanentRejectMode = false;

    const slowBotClient: TelegramBotTransport = {
      sendMessage: async () => {
        if (permanentRejectMode) {
          throw new TelegramBotApiError('TELEGRAM_API_ERROR_sendMessage_403', 'Bot blocked by user', {
            method: 'sendMessage',
            statusCode: 403,
            retryable: false,
          });
        }
        markEntered();
        await new Promise<void>((done) => {
          releaseFirst = done;
        });
        return { ok: true, messageId: 1 };
      },
      answerCallbackQuery: async () => ({ ok: true }),
    };

    const secret = 'concurrent-http-secret';
    const app = createApiApp({
      db: expressDb,
      env: loadEnv({ NODE_ENV: 'test', TELEGRAM_WEBHOOK_SECRET: secret, RATE_LIMIT_ENABLED: 'false' }),
      botDataStore: store,
      botClient: slowBotClient,
      webhookHandlerTimeoutMs: 5000,
    });
    const srv = http.createServer(app);
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()));
    cleanups.push(() => new Promise<void>((r) => srv.close(() => r())));
    const addr = srv.address();
    if (!addr || typeof addr === 'string') throw new Error('Bind failed');
    const url = `http://127.0.0.1:${addr.port}/api/v1/bot/v2/webhook`;

    const firstPromise = fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Telegram-Bot-Api-Secret-Token': secret,
      },
      body: JSON.stringify(makePrivateStartUpdate(30001)),
    });

    await firstEntered;

    const concurrentRes = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Telegram-Bot-Api-Secret-Token': secret,
      },
      body: JSON.stringify(makePrivateStartUpdate(30001)),
    });
    expect(concurrentRes.status).toBe(409);
    expect(await concurrentRes.json()).toMatchObject({
      ok: false,
      duplicate: true,
      inProgress: true,
      error: 'UPDATE_IN_PROGRESS',
    });

    releaseFirst();
    const firstRes = await firstPromise;
    expect(firstRes.status).toBe(200);
    expect(await firstRes.json()).toMatchObject({ ok: true, completed: true, dispatched: true });

    // Permanent non-retryable rejection (e.g. 403 bot blocked) marks completed so retries stop
    permanentRejectMode = true;
    const permRes = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Telegram-Bot-Api-Secret-Token': secret,
      },
      body: JSON.stringify(makePrivateStartUpdate(30002)),
    });
    expect(permRes.status).toBe(200);
    expect(await permRes.json()).toMatchObject({
      ok: true,
      dispatched: false,
      permanentFailure: true,
      error: 'TELEGRAM_API_ERROR_sendMessage_403',
    });

    const permReplay = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Telegram-Bot-Api-Secret-Token': secret,
      },
      body: JSON.stringify(makePrivateStartUpdate(30002)),
    });
    expect(permReplay.status).toBe(200);
    expect(await permReplay.json()).toMatchObject({
      ok: true,
      duplicate: true,
      status: 'already_completed',
    });
  });

  it('enforces exact TelegramChannelMembershipVerifier status rules and never caches verification_unavailable', async () => {
    const botOpDb = openDatabase(':memory:');
    cleanups.push(() => {
      botOpDb.close();
    });

    let nowMs = 1_700_000_000_000;
    const opStore = new SqliteBotOperationalStore(botOpDb, { now: () => nowMs });
    const audit = new SqliteBotAuditEventSink(botOpDb, { now: () => nowMs });

    let nextTransportResult: unknown = { ok: true, status: 'member' };

    const verifier = new TelegramChannelMembershipVerifier(
      opStore,
      {
        getChatMember: async () => nextTransportResult as never,
      },
      audit,
      { cacheTtlSeconds: 120 }
    );

    // 1. creator -> member
    nextTransportResult = { ok: true, status: 'creator' };
    expect(await verifier.checkMembership('101', '@AMIR_BTC_2024')).toBe('member');

    // 2. administrator -> member
    nextTransportResult = { ok: true, status: 'administrator' };
    expect(await verifier.checkMembership('102', '@AMIR_BTC_2024')).toBe('member');

    // 3. member -> member
    nextTransportResult = { ok: true, status: 'member' };
    expect(await verifier.checkMembership('103', '@AMIR_BTC_2024')).toBe('member');

    // 4. restricted with is_member=true -> member
    nextTransportResult = { ok: true, status: 'restricted', isMember: true };
    expect(await verifier.checkMembership('104', '@AMIR_BTC_2024')).toBe('member');
    expect((await opStore.getCachedChannelMembership('104', '@AMIR_BTC_2024'))?.isMember).toBe(true);

    // 5. restricted with is_member=false -> non_member (NOT member!)
    nextTransportResult = { ok: true, status: 'restricted', isMember: false };
    expect(await verifier.checkMembership('105', '@AMIR_BTC_2024')).toBe('non_member');
    expect((await opStore.getCachedChannelMembership('105', '@AMIR_BTC_2024'))?.isMember).toBe(false);

    // 6. restricted with missing isMember -> malformed -> verification_unavailable & NEVER cached
    nextTransportResult = { ok: true, status: 'restricted' };
    expect(await verifier.checkMembership('106', '@AMIR_BTC_2024')).toBe('verification_unavailable');
    expect(await opStore.getCachedChannelMembership('106', '@AMIR_BTC_2024')).toBeNull();

    // 7. left / kicked -> non_member
    nextTransportResult = { ok: true, status: 'left' };
    expect(await verifier.checkMembership('107', '@AMIR_BTC_2024')).toBe('non_member');
    nextTransportResult = { ok: true, status: 'kicked' };
    expect(await verifier.checkMembership('108', '@AMIR_BTC_2024')).toBe('non_member');

    // 8. Unknown status -> verification_unavailable & NEVER cached (neither positive nor negative)
    nextTransportResult = { ok: true, status: 'mystery_unknown_role' };
    expect(await verifier.checkMembership('109', '@AMIR_BTC_2024')).toBe('verification_unavailable');
    expect(await opStore.getCachedChannelMembership('109', '@AMIR_BTC_2024')).toBeNull();

    // 9. Malformed response shape from transport -> verification_unavailable & NEVER cached
    nextTransportResult = { malformed: true };
    expect(await verifier.checkMembership('110', '@AMIR_BTC_2024')).toBe('verification_unavailable');
    expect(await opStore.getCachedChannelMembership('110', '@AMIR_BTC_2024')).toBeNull();

    // 10. Real TelegramBotApiClient rejects restricted missing is_member or unknown status -> verifier maps to verification_unavailable
    const realClientBadRestricted = new TelegramBotApiClient('123:MOCK_TOKEN', {
      apiRoot: 'https://mock-tg.local',
      maxRetries: 0,
      fetchImpl: async () =>
        new Response(JSON.stringify({ ok: true, result: { status: 'restricted' } }), { status: 200 }),
    });
    const realVerifier = new TelegramChannelMembershipVerifier(opStore, realClientBadRestricted, audit);
    expect(await realVerifier.checkMembership('111', '@AMIR_BTC_2024')).toBe('verification_unavailable');
    expect(await opStore.getCachedChannelMembership('111', '@AMIR_BTC_2024')).toBeNull();

    // 11. Operational migration idempotency check (both 001 and 002 verified)
    const mig = runBotOperationalMigrations(botOpDb);
    expect(mig.applied).toEqual([]);
    expect(mig.verifiedChecksums).toBe(2);
    expect(mig.totalAvailable).toBe(2);
  });
});
