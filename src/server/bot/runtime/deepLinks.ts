import { TELEGRAM_BOT_USERNAME } from '../../../shared/constants';
import { validateSafeTelegramButtonUrl } from './htmlEscape';

export type SupportedPlanCode = 'EDGE_1M' | 'EDGE_3M' | 'EDGE_6M' | 'EDGE_12M';

export type ParsedStartPayload =
  | { kind: 'empty' }
  | { kind: 'trial'; startParam: string }
  | { kind: 'pairing'; startParam: string; token: string }
  | { kind: 'plan'; startParam: string; planCode: SupportedPlanCode }
  | { kind: 'order'; startParam: string; orderCode: string }
  | { kind: 'support'; startParam: 'support' }
  | { kind: 'invalid'; reason: string };

const TRIAL_HANDOFF_TOKEN_RE = /^[A-Za-z0-9_-]{64}$/;
const PAIRING_DEEP_LINK_RE = /^pair_([A-Za-z0-9_-]{16,64})$/;
const PLAN_DEEP_LINK_RE = /^plan_(EDGE_1M|EDGE_3M|EDGE_6M|EDGE_12M)$/;
const ORDER_DEEP_LINK_RE = /^order_([A-Z0-9-]{4,40})$/;

/**
 * Validates and classifies a `/start <payload>` or Mini App `startapp` parameter
 * using identical namespace rules to `src/client/navigation/router.ts`.
 *
 * Security invariants:
 * - Checks `pair_` BEFORE 64-character Trial tokens so pairing tokens can never
 *   collide with or fall through into Trial handoff handling.
 * - Rejects malformed, oversized, or unrecognized parameters fail-closed without
 *   echoing sensitive values.
 */
export function parseStartPayload(raw: string | null | undefined): ParsedStartPayload {
  if (raw === null || raw === undefined) {
    return { kind: 'empty' };
  }
  if (typeof raw !== 'string') {
    return { kind: 'invalid', reason: 'NON_STRING_PAYLOAD' };
  }

  const trimmed = raw.trim();
  if (!trimmed) {
    return { kind: 'empty' };
  }
  if (trimmed.length > 128) {
    return { kind: 'invalid', reason: 'PAYLOAD_TOO_LONG' };
  }
  if (/[\r\n\t\0\s<>'"`]/.test(trimmed)) {
    return { kind: 'invalid', reason: 'UNSAFE_PAYLOAD_CHARACTERS' };
  }

  // 1. Account Pairing namespace (`pair_<token>`) — strictly checked BEFORE Trial
  const pairingMatch = PAIRING_DEEP_LINK_RE.exec(trimmed);
  if (pairingMatch) {
    return {
      kind: 'pairing',
      startParam: trimmed,
      token: pairingMatch[1],
    };
  }
  if (trimmed.startsWith('pair_')) {
    return { kind: 'invalid', reason: 'MALFORMED_PAIRING_TOKEN' };
  }

  // 2. Plan namespace (`plan_EDGE_*`)
  const planMatch = PLAN_DEEP_LINK_RE.exec(trimmed);
  if (planMatch) {
    return {
      kind: 'plan',
      startParam: trimmed,
      planCode: planMatch[1] as SupportedPlanCode,
    };
  }
  if (trimmed.startsWith('plan_')) {
    return { kind: 'invalid', reason: 'UNSUPPORTED_PLAN_CODE' };
  }

  // 3. Order namespace (`order_<CODE>`)
  const orderMatch = ORDER_DEEP_LINK_RE.exec(trimmed);
  if (orderMatch) {
    return {
      kind: 'order',
      startParam: trimmed,
      orderCode: orderMatch[1],
    };
  }
  if (trimmed.startsWith('order_')) {
    return { kind: 'invalid', reason: 'MALFORMED_ORDER_CODE' };
  }

  // 4. Support namespace
  if (trimmed === 'support') {
    return { kind: 'support', startParam: 'support' };
  }

  // 5. Phase 1.7.1 Trial Handoff namespace (48-byte / 64-char Base64URL token)
  if (TRIAL_HANDOFF_TOKEN_RE.test(trimmed)) {
    return { kind: 'trial', startParam: trimmed };
  }

  return { kind: 'invalid', reason: 'UNKNOWN_START_PAYLOAD' };
}

export function normalizeStartParam(raw: string | null | undefined): string | null {
  const parsed = parseStartPayload(raw);
  if (parsed.kind === 'empty' || parsed.kind === 'invalid') {
    return null;
  }
  return parsed.startParam;
}

/**
 * Builds a validated `https://t.me/<bot>?startapp=<param>` Mini App deep link.
 */
export function buildTelegramStartAppUrl(opts?: {
  botUsername?: string;
  startParam?: string | null;
}): string {
  const username = (opts?.botUsername ?? TELEGRAM_BOT_USERNAME).trim();
  if (!/^[A-Za-z][A-Za-z0-9_]{3,31}$/.test(username)) {
    throw new Error('INVALID_BOT_USERNAME');
  }

  const base = new URL(`https://t.me/${username}`);
  if (opts?.startParam !== undefined && opts?.startParam !== null && opts.startParam.trim()) {
    const validParam = normalizeStartParam(opts.startParam);
    if (!validParam) {
      throw new Error('INVALID_MINI_APP_START_PARAM');
    }
    base.searchParams.set('startapp', validParam);
  }

  return validateSafeTelegramButtonUrl(base.toString());
}

/**
 * Builds a validated Mini App `web_app.url` carrying an optional validated `startapp` query parameter
 * compatible with `src/client/telegram/webAppBridge.ts`.
 */
export function buildMiniAppWebAppUrl(
  baseMiniAppUrl: string,
  startParam?: string | null
): string {
  const validatedBase = validateSafeTelegramButtonUrl(baseMiniAppUrl.trim());
  const url = new URL(validatedBase);

  if (startParam !== undefined && startParam !== null && startParam.trim()) {
    const validParam = normalizeStartParam(startParam);
    if (!validParam) {
      throw new Error('INVALID_MINI_APP_START_PARAM');
    }
    url.searchParams.set('startapp', validParam);
  }

  return validateSafeTelegramButtonUrl(url.toString());
}
