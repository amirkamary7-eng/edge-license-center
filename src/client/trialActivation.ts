/**
 * EDGE LICENSE CENTER by AMIRBTC (@EDGE_LicenceBot)
 * Attested Mini App Trial Activation Client (`src/client/trialActivation.ts`)
 * Phase 1.8.4.3.2
 *
 * Security invariants:
 * 1. Requests a fresh, single-use, user-bound Ed25519 channel membership attestation
 *    from Express `POST /api/v1/trial/attestation` (never cached or persisted).
 * 2. Passes `{ membershipAttestation }` in memory directly to
 *    `Telegram.WebApp.Serverless.call('activateTrial', ...)`.
 * 3. Never stores attestations in `localStorage`, `sessionStorage`, `IndexedDB`, or URLs.
 */

import { apiClient, type TelegramServerlessCallError } from './api';
import { isTelegramServerlessAvailable } from './serverlessProvisioning';
import type { TelegramRuntimeSnapshot } from './telegram/webAppBridge';

export const ACTIVATE_TRIAL_ENDPOINT = 'activateTrial' as const;

export interface ActivateTrialSuccessResult {
  ok: true;
  code: 'TRIAL_ACTIVATED';
  recovered: boolean;
  activationId: string;
  internalUserId: number;
  deviceFingerprint: string;
  trialStartsAt: string;
  trialExpiresAt: string;
  receiptToken: string;
}

export interface ActivateTrialFailureResult {
  ok: false;
  code: string;
  reason?: string;
  channel?: string;
  message: string;
}

export type ActivateTrialResult = ActivateTrialSuccessResult | ActivateTrialFailureResult;

export interface ActivateTrialOptions {
  isOnline?: boolean;
  runtime?: Pick<TelegramRuntimeSnapshot, 'isTelegram' | 'hasInitData' | 'hasServerlessBridge'>;
}

function sanitizeTrialErrorText(rawMessage: unknown, fallback: string): string {
  if (typeof rawMessage !== 'string' || !rawMessage.trim()) {
    return fallback;
  }
  const trimmed = rawMessage.trim();
  if (
    /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/i.test(trimmed) ||
    /\b[0-9a-f]{64}\b/i.test(trimmed) ||
    /\beyJ[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}\b/.test(trimmed)
  ) {
    return fallback;
  }
  return trimmed.slice(0, 240);
}

function getLiveTelegramInitData(): string {
  if (typeof window === 'undefined') return '';
  return typeof window.Telegram?.WebApp?.initData === 'string'
    ? window.Telegram.WebApp.initData.trim()
    : '';
}

function checkTrialRuntimePrerequisites(
  opts?: ActivateTrialOptions
): ActivateTrialFailureResult | null {
  if (
    opts?.isOnline === false ||
    (typeof navigator !== 'undefined' && navigator.onLine === false)
  ) {
    return {
      ok: false,
      code: 'NETWORK_ERROR',
      reason: 'OFFLINE',
      message: 'Network connection is unavailable.',
    };
  }

  if (opts?.runtime) {
    if (!opts.runtime.isTelegram || !opts.runtime.hasInitData) {
      return {
        ok: false,
        code: 'USER_AUTHENTICATION_REQUIRED',
        reason: 'TELEGRAM_CONTEXT_REQUIRED',
        message: 'Telegram Mini App authentication context is required.',
      };
    }
    if (!opts.runtime.hasServerlessBridge) {
      return {
        ok: false,
        code: 'SERVERLESS_BRIDGE_UNAVAILABLE',
        reason: 'MISSING_TELEGRAM_WEBAPP_SERVERLESS',
        message: 'Telegram Mini App Serverless runtime is unavailable in this browser context.',
      };
    }
  }

  if (!isTelegramServerlessAvailable()) {
    return {
      ok: false,
      code: 'SERVERLESS_BRIDGE_UNAVAILABLE',
      reason: 'MISSING_TELEGRAM_WEBAPP_SERVERLESS',
      message: 'Telegram Mini App Serverless runtime is unavailable in this browser context.',
    };
  }

  if (!getLiveTelegramInitData()) {
    return {
      ok: false,
      code: 'USER_AUTHENTICATION_REQUIRED',
      reason: 'MISSING_INIT_DATA',
      message: 'Telegram Mini App initData is required for Trial activation.',
    };
  }

  return null;
}

function normalizeAttestationRequestError(err: unknown): ActivateTrialFailureResult {
  const e = err as {
    status?: number;
    code?: string;
    reason?: string;
    channel?: string;
    message?: string;
  } | null;

  let code =
    typeof e?.code === 'string' && e.code.trim() ? e.code.trim() : '';

  if (!code) {
    if (e?.status === 401) {
      code = 'TELEGRAM_AUTH_REQUIRED';
    } else if (e?.status === 403) {
      code = 'CHANNEL_MEMBERSHIP_REQUIRED';
    } else if (e?.status === 429) {
      code = 'RATE_LIMIT_EXCEEDED';
    } else if (e?.status === 503) {
      code = 'TRIAL_ATTESTATION_UNAVAILABLE';
    } else if (typeof e?.status === 'number' && e.status >= 500) {
      code = 'SERVER_UNAVAILABLE';
    } else if (e?.status === undefined) {
      code = 'NETWORK_ERROR';
    } else {
      code = 'TRIAL_ATTESTATION_UNAVAILABLE';
    }
  }

  return {
    ok: false,
    code,
    reason:
      typeof e?.reason === 'string' && e.reason.trim()
        ? e.reason.trim()
        : e?.status === undefined
          ? 'ATTESTATION_NETWORK_FAILED'
          : undefined,
    channel: typeof e?.channel === 'string' && e.channel.trim() ? e.channel.trim() : undefined,
    message: sanitizeTrialErrorText(
      e?.message,
      'Failed to verify channel membership attestation.'
    ),
  };
}

function normalizeServerlessResult(raw: unknown): ActivateTrialResult {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return {
      ok: false,
      code: 'INVALID_SERVERLESS_RESPONSE',
      message: 'Empty response from Telegram Serverless activateTrial.',
    };
  }

  const obj = raw as Record<string, unknown>;
  if (obj.ok === true) {
    if (
      typeof obj.activationId !== 'string' ||
      !obj.activationId.trim() ||
      typeof obj.trialStartsAt !== 'string' ||
      !obj.trialStartsAt.trim() ||
      typeof obj.trialExpiresAt !== 'string' ||
      !obj.trialExpiresAt.trim() ||
      typeof obj.receiptToken !== 'string' ||
      !obj.receiptToken.trim()
    ) {
      return {
        ok: false,
        code: 'INVALID_SERVERLESS_RESPONSE',
        message: 'Incomplete Trial activation response from Telegram Serverless.',
      };
    }

    return {
      ok: true,
      code: 'TRIAL_ACTIVATED',
      recovered: Boolean(obj.recovered),
      activationId: obj.activationId,
      internalUserId: typeof obj.internalUserId === 'number' ? obj.internalUserId : 0,
      deviceFingerprint: typeof obj.deviceFingerprint === 'string' ? obj.deviceFingerprint : '',
      trialStartsAt: obj.trialStartsAt,
      trialExpiresAt: obj.trialExpiresAt,
      receiptToken: obj.receiptToken,
    };
  }

  if (obj.ok === false) {
    return {
      ok: false,
      code:
        typeof obj.code === 'string' && obj.code.trim()
          ? obj.code.trim()
          : 'SERVERLESS_CALL_FAILED',
      reason:
        typeof obj.reason === 'string' && obj.reason.trim() ? obj.reason.trim() : undefined,
      channel:
        typeof obj.channel === 'string' && obj.channel.trim() ? obj.channel.trim() : undefined,
      message: sanitizeTrialErrorText(obj.message, 'Trial activation could not be completed.'),
    };
  }

  return {
    ok: false,
    code: 'INVALID_SERVERLESS_RESPONSE',
    message: 'Unexpected response format from Telegram Serverless activateTrial.',
  };
}

function invokeActivateTrialRpc(membershipAttestation: string): Promise<ActivateTrialResult> {
  if (!isTelegramServerlessAvailable()) {
    return Promise.resolve({
      ok: false,
      code: 'SERVERLESS_BRIDGE_UNAVAILABLE',
      reason: 'MISSING_TELEGRAM_WEBAPP_SERVERLESS',
      message: 'Telegram Mini App Serverless runtime is unavailable in this browser context.',
    });
  }

  return new Promise<ActivateTrialResult>((resolve) => {
    try {
      window.Telegram!.WebApp!.Serverless!.call(
        ACTIVATE_TRIAL_ENDPOINT,
        { membershipAttestation },
        (err: TelegramServerlessCallError | null, result?: unknown) => {
          if (err) {
            const params =
              err.parameters && typeof err.parameters === 'object' ? err.parameters : {};
            resolve({
              ok: false,
              code:
                typeof params.code === 'string' && params.code.trim()
                  ? params.code.trim()
                  : err.type || 'SERVERLESS_CALL_FAILED',
              reason: typeof params.reason === 'string' ? params.reason : undefined,
              channel: typeof params.channel === 'string' ? params.channel : undefined,
              message: sanitizeTrialErrorText(
                err.message,
                'Trial activation RPC failed.'
              ),
            });
            return;
          }

          resolve(normalizeServerlessResult(result));
        }
      );
    } catch (err) {
      resolve({
        ok: false,
        code: 'SERVERLESS_CALL_FAILED',
        message: sanitizeTrialErrorText(
          err instanceof Error ? err.message : undefined,
          'Trial activation RPC invocation failed.'
        ),
      });
    }
  });
}

/**
 * Executes the full Phase 1.8.4.3.2 Trial activation flow:
 * 1. Validates Telegram Mini App context (`initData` + Serverless bridge) & connectivity.
 * 2. Requests a fresh backend @AMIR_BTC_2024 membership verification -> signed Ed25519 attestation.
 * 3. Calls authoritative `tgcloud` RPC (`activateTrial`) with `{ membershipAttestation }` only.
 */
export async function activateAttestedServerlessTrial(
  opts?: ActivateTrialOptions
): Promise<ActivateTrialResult> {
  const precheckError = checkTrialRuntimePrerequisites(opts);
  if (precheckError) {
    return precheckError;
  }

  let attestationToken: string;
  try {
    const response = await apiClient.requestTrialAttestation();
    if (!response || typeof response.attestation !== 'string' || !response.attestation.trim()) {
      return {
        ok: false,
        code: 'TRIAL_ATTESTATION_UNAVAILABLE',
        reason: 'EMPTY_ATTESTATION_RESPONSE',
        message: 'Channel membership attestation response was empty.',
      };
    }
    attestationToken = response.attestation.trim();
  } catch (err) {
    return normalizeAttestationRequestError(err);
  }

  return invokeActivateTrialRpc(attestationToken);
}
