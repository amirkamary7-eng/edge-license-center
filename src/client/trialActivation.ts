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
              message:
                typeof err.message === 'string' && err.message.trim()
                  ? err.message.trim()
                  : 'Trial activation RPC failed.',
            });
            return;
          }

          if (!result || typeof result !== 'object') {
            resolve({
              ok: false,
              code: 'INVALID_SERVERLESS_RESPONSE',
              message: 'Empty response from Telegram Serverless activateTrial.',
            });
            return;
          }

          resolve(result as ActivateTrialResult);
        }
      );
    } catch (err) {
      resolve({
        ok: false,
        code: 'SERVERLESS_CALL_FAILED',
        message: err instanceof Error ? err.message : 'Trial activation RPC invocation failed.',
      });
    }
  });
}

/**
 * Executes the full Phase 1.8.4.3.2 Trial activation flow:
 * 1. Fresh backend @AMIR_BTC_2024 membership verification -> signed Ed25519 attestation.
 * 2. Authoritative `tgcloud` RPC call (`activateTrial`) with `{ membershipAttestation }`.
 */
export async function activateAttestedServerlessTrial(): Promise<ActivateTrialResult> {
  if (!isTelegramServerlessAvailable()) {
    return {
      ok: false,
      code: 'SERVERLESS_BRIDGE_UNAVAILABLE',
      reason: 'MISSING_TELEGRAM_WEBAPP_SERVERLESS',
      message: 'Telegram Mini App Serverless runtime is unavailable in this browser context.',
    };
  }

  const response = await apiClient.requestTrialAttestation();
  return invokeActivateTrialRpc(response.attestation);
}
