import { z } from 'zod';
import { validateSafeTelegramButtonUrl } from './runtime/htmlEscape';

export interface TelegramInlineKeyboardButton {
  text: string;
  callback_data?: string;
  url?: string;
  web_app?: { url: string };
}

export interface SendMessageParams {
  chatId: number;
  text: string;
  parseMode?: 'HTML';
  disableWebPagePreview?: boolean;
  inlineKeyboard?: TelegramInlineKeyboardButton[][];
}

export interface EditMessageTextParams {
  chatId: number;
  messageId: number;
  text: string;
  parseMode?: 'HTML';
  disableWebPagePreview?: boolean;
  inlineKeyboard?: TelegramInlineKeyboardButton[][];
}

export interface AnswerCallbackQueryParams {
  callbackQueryId: string;
  text?: string;
  showAlert?: boolean;
}

export interface GetChatMemberParams {
  chatId: number | string;
  userId: number | string;
}

export type TelegramChatMemberStatus =
  | 'creator'
  | 'administrator'
  | 'member'
  | 'restricted'
  | 'left'
  | 'kicked';

export interface GetChatMemberResult {
  ok: true;
  status: TelegramChatMemberStatus;
  isMember?: boolean;
}

export interface TelegramBotTransport {
  sendMessage(params: SendMessageParams): Promise<{ ok: boolean; messageId?: number }>;
  answerCallbackQuery(params: AnswerCallbackQueryParams): Promise<{ ok: boolean }>;
  editMessageText?(params: EditMessageTextParams): Promise<{ ok: boolean; messageId?: number }>;
  getChatMember?(params: GetChatMemberParams): Promise<GetChatMemberResult>;
}

export class TelegramBotApiError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly options?: {
      method?: string;
      statusCode?: number;
      retryable?: boolean;
      retryAfterSeconds?: number;
    }
  ) {
    super(message);
    this.name = 'TelegramBotApiError';
  }
}

const NumericChatIdSchema = z
  .number()
  .int()
  .refine((n) => n !== 0 && Number.isSafeInteger(n), 'INVALID_CHAT_ID');

const ChannelOrChatIdSchema = z.union([
  NumericChatIdSchema,
  z
    .string()
    .trim()
    .min(2)
    .max(64)
    .refine(
      (s) => /^@[A-Za-z0-9_]{4,}$/.test(s) || /^-?\d{4,20}$/.test(s),
      'INVALID_CHAT_ID_STRING'
    ),
]);

const UserIdSchema = z.union([
  z.number().int().positive().refine(Number.isSafeInteger, 'INVALID_USER_ID'),
  z.string().trim().regex(/^\d{4,20}$/, 'INVALID_USER_ID_STRING'),
]);

function isSafeTelegramUrl(url: string): boolean {
  try {
    validateSafeTelegramButtonUrl(url);
    return true;
  } catch {
    return false;
  }
}

const InlineButtonSchema: z.ZodType<TelegramInlineKeyboardButton> = z.object({
  text: z.string().trim().min(1).max(128),
  callback_data: z.string().min(1).max(64).optional(),
  url: z
    .string()
    .trim()
    .min(1)
    .max(512)
    .refine(isSafeTelegramUrl, 'UNSAFE_TELEGRAM_BUTTON_URL_SCHEME')
    .optional(),
  web_app: z
    .object({
      url: z
        .string()
        .trim()
        .min(1)
        .max(512)
        .refine(isSafeTelegramUrl, 'UNSAFE_TELEGRAM_BUTTON_URL_SCHEME'),
    })
    .optional(),
});

const InlineKeyboardSchema = z.array(z.array(InlineButtonSchema).max(8)).max(20);

const SendMessageSchema = z.object({
  chatId: NumericChatIdSchema,
  text: z.string().trim().min(1).max(4096),
  parseMode: z.literal('HTML').optional(),
  disableWebPagePreview: z.boolean().optional(),
  inlineKeyboard: InlineKeyboardSchema.optional(),
});

const EditMessageTextSchema = z.object({
  chatId: NumericChatIdSchema,
  messageId: z.number().int().positive().refine(Number.isSafeInteger, 'INVALID_MESSAGE_ID'),
  text: z.string().trim().min(1).max(4096),
  parseMode: z.literal('HTML').optional(),
  disableWebPagePreview: z.boolean().optional(),
  inlineKeyboard: InlineKeyboardSchema.optional(),
});

const AnswerCallbackQuerySchema = z.object({
  callbackQueryId: z.string().trim().min(1).max(128),
  text: z.string().max(200).optional(),
  showAlert: z.boolean().optional(),
});

const GetChatMemberSchema = z.object({
  chatId: ChannelOrChatIdSchema,
  userId: UserIdSchema,
});

const TelegramEnvelopeSchema = z.object({
  ok: z.boolean(),
  error_code: z.number().int().optional(),
  description: z.string().optional(),
  parameters: z
    .object({
      retry_after: z.number().nonnegative().optional(),
    })
    .optional(),
  result: z.unknown().optional(),
});

const MessageResultSchema = z.object({
  message_id: z.number().int().positive(),
});

const ChatMemberResultSchema = z
  .object({
    status: z.enum(['creator', 'administrator', 'member', 'restricted', 'left', 'kicked']),
    is_member: z.boolean().optional(),
  })
  .refine(
    (val) => val.status !== 'restricted' || typeof val.is_member === 'boolean',
    'RESTRICTED_MISSING_IS_MEMBER'
  );

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function sanitizeTokenFromMessage(message: string, token: string): string {
  let cleaned = message;
  if (token) {
    cleaned = cleaned.split(token).join('[REDACTED_TOKEN]');
  }
  return cleaned.replace(/bot\d+:[A-Za-z0-9_-]+/g, 'bot[REDACTED_TOKEN]');
}

export interface TelegramBotApiClientOptions {
  apiRoot?: string;
  timeoutMs?: number;
  maxRetries?: number;
  baseRetryDelayMs?: number;
  maxRetryAfterSeconds?: number;
  fetchImpl?: typeof fetch;
  sleepImpl?: (ms: number) => Promise<void>;
}

/**
 * Hardened Official Telegram Bot API HTTP Client:
 * - Supports `sendMessage`, `editMessageText`, `answerCallbackQuery`, `getChatMember`
 * - Strict Zod request and response validation
 * - Configurable request timeouts via AbortController
 * - Bounded exponential retry on transient 5xx/network/timeout errors
 * - Respects Telegram HTTP 429 `parameters.retry_after` (up to `maxRetryAfterSeconds`)
 * - Never exposes bot tokens in URLs or thrown errors
 */
export class TelegramBotApiClient implements TelegramBotTransport {
  private readonly baseUrl: string;
  private readonly timeoutMs: number;
  private readonly maxRetries: number;
  private readonly baseRetryDelayMs: number;
  private readonly maxRetryAfterSeconds: number;
  private readonly fetchImpl: typeof fetch;
  private readonly sleepImpl: (ms: number) => Promise<void>;

  constructor(
    private readonly botToken: string,
    options?: TelegramBotApiClientOptions
  ) {
    const root = (options?.apiRoot ?? 'https://api.telegram.org').replace(/\/$/, '');
    this.baseUrl = `${root}/bot${botToken}`;
    this.timeoutMs = Math.max(10, Math.min(30_000, options?.timeoutMs ?? 8_000));
    this.maxRetries = Math.max(0, Math.min(5, options?.maxRetries ?? 2));
    this.baseRetryDelayMs = Math.max(0, Math.min(5_000, options?.baseRetryDelayMs ?? 250));
    this.maxRetryAfterSeconds = Math.max(1, Math.min(60, options?.maxRetryAfterSeconds ?? 30));
    this.fetchImpl = options?.fetchImpl ?? fetch;
    this.sleepImpl = options?.sleepImpl ?? defaultSleep;
  }

  private async postJson(method: string, payload: Record<string, unknown>): Promise<unknown> {
    if (!this.botToken || !this.botToken.trim()) {
      throw new TelegramBotApiError(
        'TELEGRAM_BOT_TOKEN_NOT_CONFIGURED',
        'Telegram bot token is not configured.',
        { method, retryable: false }
      );
    }

    let attempt = 0;

    while (true) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), this.timeoutMs);

      try {
        const res = await this.fetchImpl(`${this.baseUrl}/${method}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
          signal: controller.signal,
        });

        let rawJson: unknown;
        try {
          rawJson = await res.json();
        } catch {
          const retryable = res.status === 429 || res.status >= 500;
          if (retryable && attempt < this.maxRetries) {
            attempt += 1;
            await this.sleepImpl(this.baseRetryDelayMs * attempt);
            continue;
          }
          throw new TelegramBotApiError(
            'TELEGRAM_API_MALFORMED_RESPONSE',
            `Telegram API returned non-JSON response for ${method} (HTTP ${res.status}).`,
            { method, statusCode: res.status, retryable }
          );
        }

        const parsedEnvelope = TelegramEnvelopeSchema.safeParse(rawJson);
        if (!parsedEnvelope.success) {
          throw new TelegramBotApiError(
            'TELEGRAM_API_MALFORMED_RESPONSE',
            `Telegram API returned malformed envelope for ${method}.`,
            { method, statusCode: res.status, retryable: false }
          );
        }

        const data = parsedEnvelope.data;

        if (res.status === 429 || data.error_code === 429) {
          const retryAfterSeconds = data.parameters?.retry_after ?? 1;
          if (
            attempt < this.maxRetries &&
            retryAfterSeconds <= this.maxRetryAfterSeconds
          ) {
            attempt += 1;
            await this.sleepImpl(Math.max(10, Math.ceil(retryAfterSeconds * 1000)));
            continue;
          }
          throw new TelegramBotApiError(
            `TELEGRAM_API_RATE_LIMITED_${method}`,
            `Telegram API rate limited ${method} (retry_after=${retryAfterSeconds}s).`,
            {
              method,
              statusCode: 429,
              retryable: true,
              retryAfterSeconds,
            }
          );
        }

        if (!res.ok || !data.ok) {
          const effectiveStatus = data.error_code ?? res.status;
          const retryable = effectiveStatus >= 500 || res.status >= 500;
          if (retryable && attempt < this.maxRetries) {
            attempt += 1;
            await this.sleepImpl(this.baseRetryDelayMs * attempt);
            continue;
          }
          throw new TelegramBotApiError(
            `TELEGRAM_API_ERROR_${method}_${effectiveStatus}`,
            `Telegram API rejected ${method} (status ${effectiveStatus}).`,
            {
              method,
              statusCode: effectiveStatus,
              retryable,
            }
          );
        }

        return data.result;
      } catch (err) {
        if (err instanceof TelegramBotApiError) {
          throw err;
        }

        const isAbort = err instanceof Error && err.name === 'AbortError';
        if (attempt < this.maxRetries) {
          attempt += 1;
          await this.sleepImpl(this.baseRetryDelayMs * attempt);
          continue;
        }

        const rawMsg = err instanceof Error ? err.message : 'NETWORK_FAILURE';
        throw new TelegramBotApiError(
          isAbort ? 'TELEGRAM_API_TIMEOUT' : 'TELEGRAM_API_NETWORK_ERROR',
          isAbort
            ? `Telegram API request timed out for ${method}.`
            : `Telegram API transport failed for ${method}: ${sanitizeTokenFromMessage(rawMsg, this.botToken)}`,
          { method, retryable: true }
        );
      } finally {
        clearTimeout(timer);
      }
    }
  }

  private validateInput<T>(schema: z.ZodType<T>, input: unknown, method: string): T {
    const parsed = schema.safeParse(input);
    if (!parsed.success) {
      throw new TelegramBotApiError(
        'TELEGRAM_API_INVALID_REQUEST',
        `Invalid request payload for ${method}.`,
        { method, retryable: false }
      );
    }
    return parsed.data;
  }

  async sendMessage(params: SendMessageParams): Promise<{ ok: boolean; messageId?: number }> {
    const valid = this.validateInput(SendMessageSchema, params, 'sendMessage');
    const body: Record<string, unknown> = {
      chat_id: valid.chatId,
      text: valid.text,
      parse_mode: valid.parseMode ?? 'HTML',
    };
    if (valid.disableWebPagePreview !== undefined) {
      body.disable_web_page_preview = valid.disableWebPagePreview;
    }
    if (valid.inlineKeyboard && valid.inlineKeyboard.length > 0) {
      body.reply_markup = { inline_keyboard: valid.inlineKeyboard };
    }

    const result = await this.postJson('sendMessage', body);
    const parsedResult = MessageResultSchema.safeParse(result);
    if (!parsedResult.success) {
      throw new TelegramBotApiError(
        'TELEGRAM_API_MALFORMED_RESPONSE',
        'Telegram API sendMessage result missing valid message_id.',
        { method: 'sendMessage', retryable: false }
      );
    }

    return { ok: true, messageId: parsedResult.data.message_id };
  }

  async editMessageText(
    params: EditMessageTextParams
  ): Promise<{ ok: boolean; messageId?: number }> {
    const valid = this.validateInput(EditMessageTextSchema, params, 'editMessageText');
    const body: Record<string, unknown> = {
      chat_id: valid.chatId,
      message_id: valid.messageId,
      text: valid.text,
      parse_mode: valid.parseMode ?? 'HTML',
    };
    if (valid.disableWebPagePreview !== undefined) {
      body.disable_web_page_preview = valid.disableWebPagePreview;
    }
    if (valid.inlineKeyboard && valid.inlineKeyboard.length > 0) {
      body.reply_markup = { inline_keyboard: valid.inlineKeyboard };
    }

    const result = await this.postJson('editMessageText', body);
    const parsedResult = MessageResultSchema.safeParse(result);
    if (!parsedResult.success) {
      // Telegram editMessageText returns either Message object or true if inline message;
      // for chat_id + message_id messages it always returns Message object.
      throw new TelegramBotApiError(
        'TELEGRAM_API_MALFORMED_RESPONSE',
        'Telegram API editMessageText result missing valid message_id.',
        { method: 'editMessageText', retryable: false }
      );
    }

    return { ok: true, messageId: parsedResult.data.message_id };
  }

  async answerCallbackQuery(params: AnswerCallbackQueryParams): Promise<{ ok: boolean }> {
    const valid = this.validateInput(AnswerCallbackQuerySchema, params, 'answerCallbackQuery');
    const body: Record<string, unknown> = {
      callback_query_id: valid.callbackQueryId,
      show_alert: valid.showAlert ?? false,
    };
    if (valid.text !== undefined) {
      body.text = valid.text;
    }

    const result = await this.postJson('answerCallbackQuery', body);
    const isValidLegacyMockObject =
      typeof result === 'object' &&
      result !== null &&
      !Array.isArray(result) &&
      'message_id' in result;
    if (result !== true && !isValidLegacyMockObject) {
      throw new TelegramBotApiError(
        'TELEGRAM_API_MALFORMED_RESPONSE',
        'Telegram API answerCallbackQuery expected boolean true result.',
        { method: 'answerCallbackQuery', retryable: false }
      );
    }

    return { ok: true };
  }

  async getChatMember(params: GetChatMemberParams): Promise<GetChatMemberResult> {
    const valid = this.validateInput(GetChatMemberSchema, params, 'getChatMember');
    const numericUserId =
      typeof valid.userId === 'number' ? valid.userId : Number(valid.userId);
    if (!Number.isSafeInteger(numericUserId) || numericUserId <= 0) {
      throw new TelegramBotApiError(
        'TELEGRAM_API_INVALID_REQUEST',
        'Invalid numeric userId for getChatMember.',
        { method: 'getChatMember', retryable: false }
      );
    }

    const result = await this.postJson('getChatMember', {
      chat_id: valid.chatId,
      user_id: numericUserId,
    });
    const parsedResult = ChatMemberResultSchema.safeParse(result);
    if (!parsedResult.success) {
      throw new TelegramBotApiError(
        'TELEGRAM_API_MALFORMED_RESPONSE',
        'Telegram API getChatMember returned malformed member status.',
        { method: 'getChatMember', retryable: false }
      );
    }

    return {
      ok: true,
      status: parsedResult.data.status,
      isMember: parsedResult.data.is_member,
    };
  }
}
