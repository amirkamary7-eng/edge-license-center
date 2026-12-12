import { TELEGRAM_BOT_USERNAME } from '../../../shared/constants';

const HTML_ESCAPE_MAP: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

/**
 * Escapes any untrusted/dynamic value for safe Telegram Bot API `parse_mode: 'HTML'` output.
 * Must be used at every HTML rendering boundary (never on stored state).
 */
export function escapeTelegramHtml(raw: unknown): string {
  if (raw === null || raw === undefined) return '';
  return String(raw).replace(/[&<>"']/g, (ch) => HTML_ESCAPE_MAP[ch] ?? ch);
}

const TRUSTED_HTML_SYMBOL = Symbol('TrustedTelegramHtml');

export interface TrustedTelegramHtml {
  readonly [TRUSTED_HTML_SYMBOL]: true;
  readonly value: string;
}

/**
 * Marks a pre-sanitized / static markup fragment as trusted so `html` tagged
 * templates preserve intentional formatting tags (e.g., `<b>...</b>`) while
 * escaping all other dynamic interpolations automatically.
 */
export function trustedHtml(rawMarkup: string): TrustedTelegramHtml {
  return {
    [TRUSTED_HTML_SYMBOL]: true,
    value: rawMarkup,
  };
}

function isTrustedHtml(value: unknown): value is TrustedTelegramHtml {
  return (
    typeof value === 'object' &&
    value !== null &&
    TRUSTED_HTML_SYMBOL in value &&
    (value as TrustedTelegramHtml)[TRUSTED_HTML_SYMBOL] === true
  );
}

/**
 * Centralized safe-by-default HTML template tag for Telegram messages.
 * Every dynamic value is passed through `escapeTelegramHtml` unless explicitly
 * wrapped in `trustedHtml(...)`.
 */
export function html(strings: TemplateStringsArray, ...values: unknown[]): string {
  let out = '';
  for (let i = 0; i < strings.length; i++) {
    out += strings[i];
    if (i < values.length) {
      const val = values[i];
      out += isTrustedHtml(val) ? val.value : escapeTelegramHtml(val);
    }
  }
  return out;
}

/**
 * Strips optional `@EDGE_LicenceBot` mention suffix from slash commands.
 */
export function normalizeBotCommand(rawToken: string): string {
  const token = rawToken.trim();
  if (!token.startsWith('/')) return token;
  const atIdx = token.indexOf('@');
  if (atIdx === -1) return token.toLowerCase();
  const cmd = token.slice(0, atIdx).toLowerCase();
  const target = token.slice(atIdx + 1).toLowerCase();
  if (target === TELEGRAM_BOT_USERNAME.toLowerCase()) {
    return cmd;
  }
  return token.toLowerCase();
}

/**
 * Validates URLs placed inside Telegram inline keyboard `url` / `web_app.url` fields.
 * Blocks dangerous schemes such as `javascript:` or `data:`.
 */
export function validateSafeTelegramButtonUrl(rawUrl: string): string {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error('INVALID_TELEGRAM_BUTTON_URL');
  }
  if (parsed.protocol === 'https:') {
    return parsed.toString();
  }
  if (
    parsed.protocol === 'http:' &&
    (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1')
  ) {
    return parsed.toString();
  }
  throw new Error('UNSAFE_TELEGRAM_BUTTON_URL_SCHEME');
}
