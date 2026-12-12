import crypto from 'crypto';
import type { Request, Response } from 'express';
import { z } from 'zod';
import {
  TelegramBotApiError,
  type TelegramBotTransport,
} from '../telegramClient';
import type { BotRuntimeRouter, RuntimeIncomingUpdate } from './router';
import type { BotDataStore } from './types';

export const DEFAULT_WEBHOOK_MAX_BODY_BYTES = 131_072; // 128 KB
export const DEFAULT_WEBHOOK_HANDLER_TIMEOUT_MS = 10_000; // 10 seconds
export const DEFAULT_UPDATE_DEDUP_TTL_SECONDS = 86_400; // 24 hours

/**
 * Constant-time webhook secret verification using SHA-256 digests so neither
 * secret bytes nor secret length leak via comparison timing.
 */
export function verifyWebhookSecretToken(
  providedHeader: string | undefined,
  expectedSecret: string
): boolean {
  if (!expectedSecret || !expectedSecret.trim()) return false;
  if (!providedHeader || !providedHeader.trim()) return false;

  const expectedDigest = crypto.createHash('sha256').update(expectedSecret, 'utf8').digest();
  const providedDigest = crypto.createHash('sha256').update(providedHeader, 'utf8').digest();
  return crypto.timingSafeEqual(providedDigest, expectedDigest);
}

const TelegramActorSchema = z.object({
  id: z.number().int().positive().refine(Number.isSafeInteger, 'INVALID_ACTOR_ID'),
  is_bot: z.boolean().optional(),
  first_name: z.string().min(1).max(256),
  last_name: z.string().max(256).optional(),
  username: z.string().max(64).optional(),
  language_code: z.string().max(16).optional(),
});

const TelegramChatSchema = z.object({
  id: z.number().int().refine((n) => n !== 0 && Number.isSafeInteger(n), 'INVALID_CHAT_ID'),
  type: z.enum(['private', 'group', 'supergroup', 'channel']),
});

const TelegramMessageSchema = z.object({
  message_id: z.number().int().positive().refine(Number.isSafeInteger, 'INVALID_MESSAGE_ID'),
  from: TelegramActorSchema.optional(),
  chat: TelegramChatSchema,
  text: z.string().max(4096).optional(),
  caption: z.string().max(4096).optional(),
});

const TelegramCallbackQuerySchema = z.object({
  id: z.string().min(1).max(128),
  from: TelegramActorSchema,
  message: z
    .object({
      message_id: z.number().int().positive(),
      chat: TelegramChatSchema,
    })
    .optional(),
  data: z.string().max(256).optional(),
});

const UNSUPPORTED_UPDATE_KEYS = [
  'edited_message',
  'channel_post',
  'edited_channel_post',
  'business_connection',
  'business_message',
  'edited_business_message',
  'deleted_business_messages',
  'message_reaction',
  'message_reaction_count',
  'inline_query',
  'chosen_inline_result',
  'shipping_query',
  'pre_checkout_query',
  'purchased_paid_media',
  'poll',
  'poll_answer',
  'my_chat_member',
  'chat_member',
  'chat_join_request',
  'chat_boost',
  'removed_chat_boost',
] as const;

const BaseTelegramUpdateSchema = z
  .object({
    update_id: z.number().int().positive().refine(Number.isSafeInteger, 'INVALID_UPDATE_ID'),
    message: TelegramMessageSchema.optional(),
    callback_query: TelegramCallbackQuerySchema.optional(),
  })
  .passthrough();

export interface SecureWebhookHandlerOptions {
  botDataStore: BotDataStore;
  botRouter: BotRuntimeRouter;
  webhookSecret: string;
  botClient?: Pick<
    TelegramBotTransport,
    'sendMessage' | 'answerCallbackQuery' | 'editMessageText'
  >;
  sendRepliesViaApi?: boolean;
  maxBodyBytes?: number;
  handlerTimeoutMs?: number;
  processingLeaseSeconds?: number;
  dedupTtlSeconds?: number;
}

class WebhookTimeoutError extends Error {
  constructor() {
    super('WEBHOOK_HANDLER_TIMEOUT');
    this.name = 'WebhookTimeoutError';
  }
}

async function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new WebhookTimeoutError()), timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function safeAudit(
  store: BotDataStore,
  event: Parameters<BotDataStore['audit']['record']>[0]
): Promise<void> {
  try {
    await store.audit.record(event);
  } catch {
    // Non-fatal: audit write failures must never mask fail-closed security responses
  }
}

/**
 * Phase 1.8.4.1 Hardened Telegram Webhook Handler:
 * 1. Fail-closed 503 if `TELEGRAM_WEBHOOK_SECRET` is unset/blank.
 * 2. Constant-time `X-Telegram-Bot-Api-Secret-Token` validation (401 on invalid/missing).
 * 3. Bounded payload size validation (413 on oversized request).
 * 4. Strict Zod update validation (400 on malformed updates; 200 ignored on unsupported update types).
 * 5. Private-chat-only enforcement for commands/callbacks.
 * 6. Atomic `update_id` deduplication in `BotOperationalStateStore` before dispatch.
 * 7. Bounded execution timeout (504) with zero stack trace or secret leakage.
 */
export function createSecureBotWebhookHandler(options: SecureWebhookHandlerOptions) {
  const maxBodyBytes = Math.max(
    1024,
    Math.min(1_048_576, options.maxBodyBytes ?? DEFAULT_WEBHOOK_MAX_BODY_BYTES)
  );
  const handlerTimeoutMs = Math.max(
    50,
    Math.min(30_000, options.handlerTimeoutMs ?? DEFAULT_WEBHOOK_HANDLER_TIMEOUT_MS)
  );
  const dedupTtlSeconds = Math.max(
    60,
    Math.min(604_800, options.dedupTtlSeconds ?? DEFAULT_UPDATE_DEDUP_TTL_SECONDS)
  );
  const processingLeaseSeconds = Math.max(
    1,
    Math.min(
      600,
      options.processingLeaseSeconds ?? Math.max(5, Math.ceil(handlerTimeoutMs / 1000) + 5)
    )
  );

  return async (req: Request, res: Response) => {
    // 1. Fail-closed when secret is missing
    if (!options.webhookSecret || !options.webhookSecret.trim()) {
      await safeAudit(options.botDataStore, {
        actorType: 'system',
        actorId: 'bot_webhook_v2',
        action: 'WEBHOOK_SECRET_MISSING_BLOCKED',
        entityType: 'security',
        severity: 'critical',
        ipAddress: req.ip ?? null,
      });
      res.status(503).json({ ok: false, error: 'WEBHOOK_SECRET_NOT_CONFIGURED' });
      return;
    }

    // 2. Constant-time webhook secret token validation
    const secretHeader = req.header('x-telegram-bot-api-secret-token');
    if (!verifyWebhookSecretToken(secretHeader, options.webhookSecret)) {
      await safeAudit(options.botDataStore, {
        actorType: 'system',
        actorId: 'bot_webhook_v2',
        action: 'WEBHOOK_INVALID_SECRET',
        entityType: 'security',
        severity: 'warning',
        ipAddress: req.ip ?? null,
      });
      res.status(401).json({ ok: false, error: 'INVALID_WEBHOOK_SECRET' });
      return;
    }

    // 3. Enforce bounded request body size
    const contentLengthHeader = req.header('content-length');
    const declaredBytes = contentLengthHeader ? Number(contentLengthHeader) : 0;
    const rawBodyBytes =
      typeof req.rawBody === 'string'
        ? Buffer.byteLength(req.rawBody, 'utf8')
        : req.body && typeof req.body === 'object'
          ? Buffer.byteLength(JSON.stringify(req.body), 'utf8')
          : 0;

    if (
      (Number.isFinite(declaredBytes) && declaredBytes > maxBodyBytes) ||
      rawBodyBytes > maxBodyBytes
    ) {
      await safeAudit(options.botDataStore, {
        actorType: 'system',
        actorId: 'bot_webhook_v2',
        action: 'WEBHOOK_PAYLOAD_TOO_LARGE',
        entityType: 'security',
        severity: 'warning',
        ipAddress: req.ip ?? null,
        metadata: { maxBodyBytes },
      });
      res.status(413).json({ ok: false, error: 'WEBHOOK_PAYLOAD_TOO_LARGE' });
      return;
    }

    // 4. Strict update schema validation
    const parsed = BaseTelegramUpdateSchema.safeParse(req.body);
    if (!parsed.success) {
      await safeAudit(options.botDataStore, {
        actorType: 'system',
        actorId: 'bot_webhook_v2',
        action: 'WEBHOOK_INVALID_UPDATE',
        entityType: 'telegram_update',
        severity: 'warning',
        ipAddress: req.ip ?? null,
      });
      res.status(400).json({ ok: false, error: 'INVALID_TELEGRAM_UPDATE' });
      return;
    }

    const update = parsed.data;
    const hasUnsupportedKey = UNSUPPORTED_UPDATE_KEYS.some(
      (k) => Object.prototype.hasOwnProperty.call(update, k) && update[k] !== undefined
    );

    if (!update.message && !update.callback_query) {
      if (hasUnsupportedKey) {
        await safeAudit(options.botDataStore, {
          actorType: 'bot',
          actorId: 'unknown',
          action: 'BOT_UNSUPPORTED_UPDATE_IGNORED',
          entityType: 'telegram_update',
          entityId: String(update.update_id),
          severity: 'info',
        });
        res.status(200).json({
          ok: true,
          ignored: true,
          reason: 'UNSUPPORTED_UPDATE_TYPE',
          updateId: update.update_id,
        });
        return;
      }

      await safeAudit(options.botDataStore, {
        actorType: 'system',
        actorId: 'bot_webhook_v2',
        action: 'WEBHOOK_EMPTY_UPDATE_REJECTED',
        entityType: 'telegram_update',
        entityId: String(update.update_id),
        severity: 'warning',
        ipAddress: req.ip ?? null,
      });
      res.status(400).json({ ok: false, error: 'INVALID_TELEGRAM_UPDATE' });
      return;
    }

    // 5. Private-chat-only guard before lease acquisition
    let incoming: RuntimeIncomingUpdate | null = null;
    if (update.message) {
      if (!update.message.from) {
        res.status(200).json({
          ok: true,
          ignored: true,
          reason: 'UNSUPPORTED_UPDATE_TYPE',
          updateId: update.update_id,
        });
        return;
      }
      const actorTelegramId = String(update.message.from.id);
      if (update.message.chat.type !== 'private') {
        await safeAudit(options.botDataStore, {
          actorType: 'bot',
          actorId: actorTelegramId,
          action: 'BOT_NON_PRIVATE_CHAT_IGNORED',
          entityType: 'telegram_update',
          entityId: String(update.update_id),
          severity: 'info',
          metadata: { chatType: update.message.chat.type },
        });
        res.status(200).json({
          ok: true,
          ignored: true,
          reason: 'PRIVATE_CHAT_ONLY',
          updateId: update.update_id,
        });
        return;
      }
      if (update.message.from.is_bot) {
        res.status(200).json({
          ok: true,
          ignored: true,
          reason: 'BOT_SENDER_IGNORED',
          updateId: update.update_id,
        });
        return;
      }
      if (update.message.chat.id !== update.message.from.id) {
        await safeAudit(options.botDataStore, {
          actorType: 'bot',
          actorId: actorTelegramId,
          action: 'BOT_PRIVATE_CHAT_ACTOR_MISMATCH',
          entityType: 'telegram_update',
          entityId: String(update.update_id),
          severity: 'warning',
        });
        res.status(200).json({
          ok: true,
          ignored: true,
          reason: 'ACTOR_CHAT_MISMATCH',
          updateId: update.update_id,
        });
        return;
      }
      incoming = {
        updateId: update.update_id,
        kind: 'message',
        chatId: update.message.chat.id,
        chatType: 'private',
        actorTelegramId,
        actorFirstName: update.message.from.first_name,
        rawTextOrData: update.message.text ?? '',
      };
    } else if (update.callback_query) {
      const actorTelegramId = String(update.callback_query.from.id);
      const cbChat = update.callback_query.message?.chat;
      if (!cbChat || cbChat.type !== 'private') {
        await safeAudit(options.botDataStore, {
          actorType: 'bot',
          actorId: actorTelegramId,
          action: 'BOT_NON_PRIVATE_CHAT_IGNORED',
          entityType: 'telegram_update',
          entityId: String(update.update_id),
          severity: 'info',
          metadata: { chatType: cbChat?.type ?? 'inline_or_missing_chat' },
        });
        res.status(200).json({
          ok: true,
          ignored: true,
          reason: 'PRIVATE_CHAT_ONLY',
          updateId: update.update_id,
        });
        return;
      }
      if (update.callback_query.from.is_bot) {
        res.status(200).json({
          ok: true,
          ignored: true,
          reason: 'BOT_SENDER_IGNORED',
          updateId: update.update_id,
        });
        return;
      }
      if (cbChat.id !== update.callback_query.from.id) {
        await safeAudit(options.botDataStore, {
          actorType: 'bot',
          actorId: actorTelegramId,
          action: 'BOT_CALLBACK_ACTOR_MISMATCH',
          entityType: 'telegram_update',
          entityId: String(update.update_id),
          severity: 'warning',
        });
        res.status(200).json({
          ok: true,
          ignored: true,
          reason: 'CALLBACK_ACTOR_MISMATCH',
          updateId: update.update_id,
        });
        return;
      }
      incoming = {
        updateId: update.update_id,
        kind: 'callback_query',
        chatId: cbChat.id,
        chatType: 'private',
        actorTelegramId,
        actorFirstName: update.callback_query.from.first_name,
        rawTextOrData: update.callback_query.data ?? '',
        callbackQueryId: update.callback_query.id,
        callbackMessageId: update.callback_query.message?.message_id,
      };
    }

    if (!incoming) {
      res.status(200).json({
        ok: true,
        ignored: true,
        reason: 'UNSUPPORTED_UPDATE_TYPE',
        updateId: update.update_id,
      });
      return;
    }

    // 6. Atomic processing lease claim BEFORE execution/dispatch
    const leaseOwner = `req_${update.update_id}_${crypto.randomBytes(8).toString('hex')}`;
    const claim = await options.botDataStore.operational.beginUpdateProcessing({
      updateId: update.update_id,
      actorTelegramId: incoming.actorTelegramId,
      leaseOwner,
      leaseSeconds: processingLeaseSeconds,
      completionTtlSeconds: dedupTtlSeconds,
    });

    if (claim.status === 'already_completed') {
      res.status(200).json({
        ok: true,
        duplicate: true,
        status: 'already_completed',
        updateId: update.update_id,
      });
      return;
    }

    if (claim.status === 'in_progress') {
      res.status(409).json({
        ok: false,
        duplicate: true,
        inProgress: true,
        status: 'in_progress',
        updateId: update.update_id,
        error: 'UPDATE_IN_PROGRESS',
      });
      return;
    }

    // 7. Process update + dispatch inside bounded execution window with guaranteed lease release/completion
    try {
      const outcome = await withTimeout(
        (async () => {
          const reply = await options.botRouter.handlePrivateUpdate(incoming);
          let dispatched = false;

          if (reply && options.sendRepliesViaApi && options.botClient) {
            try {
              if (reply.callbackQueryId) {
                await options.botClient.answerCallbackQuery({
                  callbackQueryId: reply.callbackQueryId,
                  text: reply.callbackToast,
                });
              }
              let editedInPlace = false;
              if (
                reply.editMessageId !== undefined &&
                typeof options.botClient.editMessageText === 'function'
              ) {
                try {
                  await options.botClient.editMessageText({
                    chatId: reply.chatId,
                    messageId: reply.editMessageId,
                    text: reply.text,
                    parseMode: reply.parseMode,
                    disableWebPagePreview: reply.disableWebPagePreview,
                    inlineKeyboard: reply.inlineKeyboard,
                  });
                  editedInPlace = true;
                } catch (editErr) {
                  if (
                    editErr instanceof TelegramBotApiError &&
                    editErr.options?.statusCode === 400
                  ) {
                    editedInPlace = false;
                  } else {
                    throw editErr;
                  }
                }
              }
              if (!editedInPlace) {
                await options.botClient.sendMessage({
                  chatId: reply.chatId,
                  text: reply.text,
                  parseMode: reply.parseMode,
                  disableWebPagePreview: reply.disableWebPagePreview,
                  inlineKeyboard: reply.inlineKeyboard,
                });
              }
              dispatched = true;
            } catch (dispatchErr) {
              const isApiErr = dispatchErr instanceof TelegramBotApiError;
              const errorCode = isApiErr
                ? dispatchErr.code
                : 'BOT_API_DISPATCH_FAILED';
              const isRetryable = isApiErr
                ? (dispatchErr.options?.retryable ?? true)
                : true;
              const retryAfterSeconds = isApiErr
                ? dispatchErr.options?.retryAfterSeconds
                : undefined;

              await safeAudit(options.botDataStore, {
                actorType: 'bot',
                actorId: String(reply.chatId),
                action: 'BOT_API_DISPATCH_FAILED',
                entityType: 'telegram_update',
                entityId: String(update.update_id),
                severity: 'warning',
                metadata: {
                  code: errorCode,
                  retryable: isRetryable,
                },
              });

              return {
                status: 'dispatch_failed' as const,
                errorCode,
                isRetryable,
                retryAfterSeconds,
              };
            }
          }

          return { status: 'processed' as const, dispatched, reply };
        })(),
        handlerTimeoutMs
      );

      if (outcome.status === 'dispatch_failed') {
        await options.botDataStore.operational.releaseUpdateProcessing({
          updateId: update.update_id,
          leaseOwner,
          errorCode: outcome.errorCode,
          retryable: outcome.isRetryable,
          retryAfterSeconds: outcome.retryAfterSeconds,
          completionTtlSeconds: dedupTtlSeconds,
        });

        if (!outcome.isRetryable) {
          res.status(200).json({
            ok: true,
            duplicate: false,
            dispatched: false,
            permanentFailure: true,
            error: outcome.errorCode,
          });
          return;
        }

        res.status(502).json({
          ok: false,
          error: 'BOT_API_DISPATCH_FAILED',
          retryable: true,
        });
        return;
      }

      const completed = await options.botDataStore.operational.completeUpdateProcessing({
        updateId: update.update_id,
        leaseOwner,
        completionTtlSeconds: dedupTtlSeconds,
      });

      res.status(200).json({
        ok: true,
        duplicate: false,
        completed,
        dispatched: outcome.dispatched,
        reply: outcome.reply,
      });
    } catch (err) {
      const isTimeout = err instanceof WebhookTimeoutError;
      await options.botDataStore.operational
        .releaseUpdateProcessing({
          updateId: update.update_id,
          leaseOwner,
          errorCode: isTimeout ? 'WEBHOOK_HANDLER_TIMEOUT' : 'WEBHOOK_INTERNAL_ERROR',
          retryable: true,
          completionTtlSeconds: dedupTtlSeconds,
        })
        .catch(() => {});

      if (isTimeout) {
        await safeAudit(options.botDataStore, {
          actorType: 'system',
          actorId: 'bot_webhook_v2',
          action: 'WEBHOOK_HANDLER_TIMEOUT',
          entityType: 'telegram_update',
          entityId: String(update.update_id),
          severity: 'warning',
        });
        if (!res.headersSent) {
          res.status(504).json({ ok: false, error: 'WEBHOOK_HANDLER_TIMEOUT' });
        }
        return;
      }

      await safeAudit(options.botDataStore, {
        actorType: 'system',
        actorId: 'bot_webhook_v2',
        action: 'WEBHOOK_INTERNAL_ERROR',
        entityType: 'telegram_update',
        entityId: String(update.update_id),
        severity: 'critical',
        metadata: {
          errorName: err instanceof Error ? err.name : 'UNKNOWN_ERROR',
        },
      });
      if (!res.headersSent) {
        res.status(500).json({ ok: false, error: 'BOT_WEBHOOK_INTERNAL_ERROR' });
      }
    }
  };
}
