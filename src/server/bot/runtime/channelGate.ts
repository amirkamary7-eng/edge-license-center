import {
  OFFICIAL_CHANNEL_HANDLE,
  OFFICIAL_CHANNEL_URL,
} from '../../../shared/constants';
import type {
  BotAuditEventSink,
  ChannelGateDecision,
  ChannelMembershipVerifier,
} from './types';

/**
 * Immutable backend owner Telegram ID matching Telegram Serverless configuration.
 * Exempts ONLY the mandatory channel membership check for `@AMIR_BTC_2024`;
 * NEVER bypasses authentication, webhook signature checks, actor binding,
 * private-chat enforcement, or admin RBAC.
 */
export const ConfiguredBackendOwnerTelegramId = '831704732' as const;

export const REQUIRED_CHANNEL_HANDLE = OFFICIAL_CHANNEL_HANDLE;
export const REQUIRED_CHANNEL_URL = OFFICIAL_CHANNEL_URL;

export function isChannelGateOwnerBypass(telegramId: string): boolean {
  return telegramId.trim() === ConfiguredBackendOwnerTelegramId;
}

export type BotInteractionAccessClass =
  | { kind: 'unprotected_policy'; commandOrAction: string }
  | { kind: 'verify_membership'; actorId?: string }
  | { kind: 'protected'; reason: string };

const CALLBACK_GATE_VERIFY_RE = /^gate:verify(?::(\d{1,24}))?$/;

const UNPROTECTED_COMMANDS = new Set([
  '/language',
  '/help',
  '/terms',
  '/privacy',
]);

const UNPROTECTED_CALLBACKS = new Set([
  'menu:language',
  'menu:help',
]);

/**
 * Centralized Phase 1.8.4.3 policy matrix for protected vs unprotected bot interactions.
 * - First-run language onboarding (`savedLocale === null`) & `lang:set:*` are evaluated
 *   before this classifier; transitioning into Main Menu after `lang:set:*` STILL enforces
 *   `evaluateMandatoryChannelGate`.
 * - Unknown commands, unknown/malformed callbacks, bare `/start` (after language selection),
 *   deep-link `/start <payload>`, `/menu`, `menu:*`, and all commercial commands default to `'protected'`.
 */
export function classifyBotInteraction(params: {
  kind: 'message' | 'callback_query';
  normalizedCommand?: string;
  rawInput: string;
}): BotInteractionAccessClass {
  if (params.kind === 'callback_query') {
    const verifyMatch = CALLBACK_GATE_VERIFY_RE.exec(params.rawInput);
    if (verifyMatch) {
      return {
        kind: 'verify_membership',
        actorId: verifyMatch[1],
      };
    }
    if (UNPROTECTED_CALLBACKS.has(params.rawInput)) {
      return {
        kind: 'unprotected_policy',
        commandOrAction: params.rawInput,
      };
    }
    return {
      kind: 'protected',
      reason: `callback:${params.rawInput.slice(0, 32) || 'empty'}`,
    };
  }

  const cmd = params.normalizedCommand ?? '';
  if (UNPROTECTED_COMMANDS.has(cmd)) {
    return {
      kind: 'unprotected_policy',
      commandOrAction: cmd,
    };
  }

  return {
    kind: 'protected',
    reason: cmd ? `command:${cmd.slice(0, 32)}` : 'text_input',
  };
}

/**
 * Evaluates mandatory membership in `@AMIR_BTC_2024` for both Bot and Mini App entry points.
 * Fail-closed whenever Telegram Bot API is unavailable or membership cannot be verified.
 */
export async function evaluateMandatoryChannelGate(params: {
  telegramId: string;
  channelGate: ChannelMembershipVerifier;
  audit?: BotAuditEventSink;
  bypassCache?: boolean;
  surface?: 'bot' | 'miniapp' | 'api';
}): Promise<ChannelGateDecision> {
  const cleanId = params.telegramId.trim();
  const checkedAtIso = new Date().toISOString();
  const surface = params.surface ?? 'bot';

  if (!cleanId) {
    return {
      allowed: false,
      status: 'verification_unavailable',
      ownerBypass: false,
      channel: REQUIRED_CHANNEL_HANDLE,
      checkedAtIso,
    };
  }

  if (isChannelGateOwnerBypass(cleanId)) {
    await params.audit
      ?.record({
        actorType: 'owner',
        actorId: cleanId,
        action: 'CHANNEL_GATE_OWNER_BYPASS',
        entityType: 'telegram_channel',
        entityId: REQUIRED_CHANNEL_HANDLE,
        severity: 'info',
        metadata: {
          surface,
          bypassCache: Boolean(params.bypassCache),
        },
      })
      .catch(() => {});

    return {
      allowed: true,
      status: 'member',
      ownerBypass: true,
      channel: REQUIRED_CHANNEL_HANDLE,
      checkedAtIso,
    };
  }

  const status = await params.channelGate.checkMembership(
    cleanId,
    REQUIRED_CHANNEL_HANDLE,
    { bypassCache: params.bypassCache }
  );

  const allowed = status === 'member';

  await params.audit
    ?.record({
      actorType: surface === 'bot' ? 'bot' : 'system',
      actorId: cleanId,
      action: allowed
        ? 'CHANNEL_GATE_VERIFIED_MEMBER'
        : status === 'non_member'
          ? 'CHANNEL_GATE_BLOCKED_NON_MEMBER'
          : 'CHANNEL_GATE_VERIFICATION_UNAVAILABLE',
      entityType: 'telegram_channel',
      entityId: REQUIRED_CHANNEL_HANDLE,
      severity: allowed ? 'info' : 'warning',
      metadata: {
        surface,
        status,
        bypassCache: Boolean(params.bypassCache),
      },
    })
    .catch(() => {});

  return {
    allowed,
    status,
    ownerBypass: false,
    channel: REQUIRED_CHANNEL_HANDLE,
    checkedAtIso,
  };
}
