/**
 * EDGE LICENSE CENTER by AMIRBTC (@EDGE_LicenceBot)
 * Trial Handoff UI State Machine, Error Mapping & Concurrency Guard
 * Phase 1.8.5.1.36
 */

import { TELEGRAM_BOT_USERNAME } from '../../../shared/constants';
import type { TelegramRuntimeSnapshot } from '../../telegram/webAppBridge';
import {
  activateAttestedServerlessTrial,
  type ActivateTrialOptions,
  type ActivateTrialResult,
} from '../../trialActivation';

export type TrialHandoffUiState =
  | 'outside_telegram'
  | 'ready'
  | 'activating'
  | 'success'
  | 'already_used'
  | 'handoff_invalid'
  | 'channel_required'
  | 'auth_or_rpc_error'
  | 'service_unavailable';

const HANDOFF_INVALID_REASONS = new Set([
  'HANDOFF_CHALLENGE_EXPIRED',
  'HANDOFF_CHALLENGE_INVALID',
  'HANDOFF_TOKEN_REPLAYED',
  'MISSING_START_PARAM',
  'START_PARAM_MISMATCH',
  'INVALID_STARTAPP_FORMAT',
  'INVALID_STARTAPP_LENGTH',
  'UNSUPPORTED_HANDOFF_VERSION',
  'UNKNOWN_HANDOFF_KEY_ID',
  'INVALID_HANDOFF_MAC',
  'HANDOFF_EXPIRY_OUT_OF_RANGE',
]);

const HANDOFF_INVALID_CODES = new Set([
  'HANDOFF_CHALLENGE_EXPIRED',
  'HANDOFF_CHALLENGE_INVALID',
  'DEVICE_AUTHENTICATION_FAILED',
  'REQUEST_REPLAYED',
]);

const TRANSIENT_SERVICE_CODES = new Set([
  'NETWORK_ERROR',
  'SERVER_UNAVAILABLE',
  'CHANNEL_VERIFICATION_UNAVAILABLE',
  'TRIAL_ATTESTATION_UNAVAILABLE',
  'RATE_LIMIT_EXCEEDED',
]);

export function hasGenuineTrialTelegramContext(
  runtime: Pick<TelegramRuntimeSnapshot, 'isTelegram' | 'hasInitData' | 'hasServerlessBridge'>
): boolean {
  return Boolean(runtime.isTelegram && runtime.hasInitData && runtime.hasServerlessBridge);
}

export function resolveInitialTrialUiState(opts: {
  runtime: Pick<TelegramRuntimeSnapshot, 'isTelegram' | 'hasInitData' | 'hasServerlessBridge'>;
  isOffline?: boolean;
}): TrialHandoffUiState {
  if (!hasGenuineTrialTelegramContext(opts.runtime)) {
    return 'outside_telegram';
  }
  if (opts.isOffline) {
    return 'service_unavailable';
  }
  return 'ready';
}

export function mapActivateTrialResultToUiState(
  result: ActivateTrialResult
): TrialHandoffUiState {
  if (result.ok) {
    return 'success';
  }

  const code = result.code.trim();
  const reason = result.reason?.trim() ?? '';

  if (code === 'TRIAL_ALREADY_USED') {
    return 'already_used';
  }

  if (
    code === 'SERVERLESS_BRIDGE_UNAVAILABLE' ||
    reason === 'TELEGRAM_CONTEXT_REQUIRED' ||
    reason === 'MISSING_TELEGRAM_WEBAPP_SERVERLESS'
  ) {
    return 'outside_telegram';
  }

  // Must check reason BEFORE USER_AUTHENTICATION_REQUIRED because expired handoff tokens
  // emit { code: 'USER_AUTHENTICATION_REQUIRED', reason: 'HANDOFF_CHALLENGE_EXPIRED' }.
  if (HANDOFF_INVALID_REASONS.has(reason) || HANDOFF_INVALID_CODES.has(code)) {
    return 'handoff_invalid';
  }

  if (code === 'CHANNEL_MEMBERSHIP_REQUIRED') {
    return 'channel_required';
  }

  if (TRANSIENT_SERVICE_CODES.has(code)) {
    return 'service_unavailable';
  }

  return 'auth_or_rpc_error';
}

export function buildTelegramBotDeepLink(handoffToken?: string | null): string {
  const clean = typeof handoffToken === 'string' ? handoffToken.trim() : '';
  if (/^[A-Za-z0-9_-]{1,128}$/.test(clean)) {
    return `https://t.me/${TELEGRAM_BOT_USERNAME}?startapp=${encodeURIComponent(clean)}`;
  }
  return `https://t.me/${TELEGRAM_BOT_USERNAME}`;
}

export interface TrialActivationController {
  isActivating: () => boolean;
  trigger: (opts?: ActivateTrialOptions) => Promise<{
    uiState: TrialHandoffUiState;
    result: ActivateTrialResult;
    deduplicated: boolean;
  }>;
}

/**
 * Concurrency-safe activation coordinator: ensures rapid double-taps or concurrent
 * triggers cannot fire duplicate attestation requests or duplicate Serverless RPC calls.
 */
export function createTrialActivationController(
  executor: (opts?: ActivateTrialOptions) => Promise<ActivateTrialResult> = activateAttestedServerlessTrial
): TrialActivationController {
  let inFlightPromise: Promise<{
    uiState: TrialHandoffUiState;
    result: ActivateTrialResult;
  }> | null = null;

  return {
    isActivating: () => inFlightPromise !== null,
    trigger: async (opts?: ActivateTrialOptions) => {
      if (inFlightPromise) {
        const shared = await inFlightPromise;
        return { ...shared, deduplicated: true };
      }

      const runPromise = (async () => {
        try {
          const result = await executor(opts);
          return {
            uiState: mapActivateTrialResultToUiState(result),
            result,
          };
        } finally {
          inFlightPromise = null;
        }
      })();

      inFlightPromise = runPromise;
      const resolved = await runPromise;
      return { ...resolved, deduplicated: false };
    },
  };
}
