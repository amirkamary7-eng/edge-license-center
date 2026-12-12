import { TELEGRAM_BOT_USERNAME } from '../../../shared/constants';
import { validateSafeTelegramButtonUrl } from './htmlEscape';
import type { BotLocale } from './types';

export interface BotFatherCommandEntry {
  command: string;
  description: string;
}

export interface BotFatherSetMyCommandsPayload {
  language_code?: BotLocale;
  commands: readonly BotFatherCommandEntry[];
}

export interface BotFatherMenuButtonSpec {
  menu_button: {
    type: 'web_app';
    text: string;
    web_app: {
      url: string;
    };
  };
}

/**
 * Reviewable BotFather / Telegram Bot API command definitions.
 * Note: This module is strictly static configuration specification — it NEVER
 * executes live `setMyCommands`, `setChatMenuButton`, or `setWebhook` calls.
 */
export const BOTFATHER_COMMANDS_FA: readonly BotFatherCommandEntry[] = [
  { command: 'start', description: 'شروع کار با ربات و باز کردن پنل' },
  { command: 'menu', description: 'نمایش منوی اصلی و دسترسی سریع' },
  { command: 'language', description: 'تغییر زبان بین فارسی و English' },
  { command: 'help', description: 'راهنمای استفاده و دستورهای ربات' },
  { command: 'terms', description: 'قوانین و شرایط استفاده از سرویس' },
  { command: 'privacy', description: 'سیاست حریم خصوصی و حفاظت از داده' },
] as const;

export const BOTFATHER_COMMANDS_EN: readonly BotFatherCommandEntry[] = [
  { command: 'start', description: 'Start bot and open EDGE portal' },
  { command: 'menu', description: 'Show the main navigation menu' },
  { command: 'language', description: 'Switch language (فارسی / English)' },
  { command: 'help', description: 'View help guide and bot commands' },
  { command: 'terms', description: 'View terms of service summary' },
  { command: 'privacy', description: 'View privacy and data policy' },
] as const;

export const BOTFATHER_COMMANDS_DEFAULT: readonly BotFatherCommandEntry[] =
  BOTFATHER_COMMANDS_EN;

export function buildBotFatherCommandPayloads(): {
  default: BotFatherSetMyCommandsPayload;
  fa: BotFatherSetMyCommandsPayload;
  en: BotFatherSetMyCommandsPayload;
} {
  return {
    default: { commands: BOTFATHER_COMMANDS_DEFAULT },
    fa: { language_code: 'fa', commands: BOTFATHER_COMMANDS_FA },
    en: { language_code: 'en', commands: BOTFATHER_COMMANDS_EN },
  };
}

export function buildBotFatherMenuButtonSpec(
  miniAppUrl: string,
  locale: BotLocale = 'en'
): BotFatherMenuButtonSpec {
  const safeUrl = validateSafeTelegramButtonUrl(miniAppUrl.trim());
  return {
    menu_button: {
      type: 'web_app',
      text: locale === 'fa' ? 'پنل EDGE' : 'EDGE App',
      web_app: {
        url: safeUrl,
      },
    },
  };
}

export const BOTFATHER_SPEC_META = {
  botUsername: TELEGRAM_BOT_USERNAME,
  webhookEndpointPath: '/api/v1/bot/v2/webhook',
  privateChatOnly: true,
  allowedUpdates: ['message', 'callback_query'] as const,
} as const;
