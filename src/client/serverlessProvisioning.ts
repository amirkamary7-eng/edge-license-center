/**
 * EDGE LICENSE CENTER by AMIRBTC (@EDGE_LicenceBot)
 * Owner-Only Telegram Serverless Secret Provisioning Client (`src/client/serverlessProvisioning.ts`)
 * Phase 1.7.1 Step 1.2.7
 *
 * Security invariants:
 * - Uses ONLY the officially documented `Telegram.WebApp.Serverless.call('adminProvisionSecrets', ...)` interface.
 * - Separates challenge issuance (`action: 'issueChallenge'`) from secret provisioning (`action: 'provisionSecrets'`).
 * - Never persists secrets in `localStorage`, `sessionStorage`, `IndexedDB`, URLs, analytics, or `console` logs.
 * - Never echoes or exposes secret material (HMAC keys or RSA private key PEMs) in thrown errors or UI messages.
 * - Does not generate production keys automatically.
 */

import type { TelegramServerlessCallError } from './api';

export const ADMIN_PROVISION_ENDPOINT = 'adminProvisionSecrets' as const;

export interface NonSensitiveConfigStatus {
  provisioned: boolean;
  configVersion: number;
  activeHmacKids: string[];
  trialRsaKeyId: string | null;
  activeAttestationKids?: string[];
  updatedAt: string | null;
  updatedByTelegramId: string | null;
}

export interface IssueChallengeResponse {
  ok: true;
  action: 'issueChallenge';
  challenge: string;
  expiresAt: string;
  ttlSeconds: number;
  currentConfigStatus: NonSensitiveConfigStatus;
}

export interface ProvisionSecretsRequest {
  challenge: string;
  expectedConfigVersion?: number;
  config: {
    handoffHmacKeys: Record<string, string>;
    trialRsaPrivateKeyPem: string;
    trialRsaKeyId: string;
    attestationEd25519PublicKeys?: Record<string, string>;
  };
}

export interface ProvisionSecretsResponse {
  ok: true;
  action: 'provisionSecrets';
  ownerTelegramId: string;
  activeHmacKids: string[];
  trialRsaKeyId: string;
  activeAttestationKids?: string[];
  configVersion: number;
  updatedAt: string;
  cacheInvalidation: {
    sameIsolateCleared: boolean;
    crossIsolateMaxTtlMs: number;
    newHmacKidImmediateRefresh: boolean;
  };
}

export class ServerlessProvisioningError extends Error {
  public readonly code: string;
  public readonly reason?: string;
  public readonly errorType: string;

  constructor(message: string, opts: { code: string; reason?: string; errorType?: string }) {
    super(message);
    this.name = 'ServerlessProvisioningError';
    this.code = opts.code;
    this.reason = opts.reason;
    this.errorType = opts.errorType ?? 'CLIENT_ERROR';
  }
}

function sanitizeSafeErrorText(rawMessage: unknown, fallback: string): string {
  if (typeof rawMessage !== 'string' || !rawMessage.trim()) {
    return fallback;
  }
  const trimmed = rawMessage.trim();
  // Defense-in-depth: never allow PEM blocks or 64-hex secret strings to surface in UI error strings
  if (
    /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/i.test(trimmed) ||
    /\b[0-9a-f]{64}\b/i.test(trimmed)
  ) {
    return fallback;
  }
  return trimmed.slice(0, 240);
}

export function isTelegramServerlessAvailable(): boolean {
  return typeof window !== 'undefined' && typeof window.Telegram?.WebApp?.Serverless?.call === 'function';
}

function callServerlessEndpoint<T>(
  endpoint: string,
  payload: Record<string, unknown>
): Promise<T> {
  if (!isTelegramServerlessAvailable()) {
    return Promise.reject(
      new ServerlessProvisioningError(
        'Telegram Mini App Serverless runtime is unavailable in this browser context.',
        {
          code: 'SERVERLESS_BRIDGE_UNAVAILABLE',
          reason: 'MISSING_TELEGRAM_WEBAPP_SERVERLESS',
        }
      )
    );
  }

  return new Promise<T>((resolve, reject) => {
    try {
      window.Telegram!.WebApp!.Serverless!.call(
        endpoint,
        payload,
        (err: TelegramServerlessCallError | null, result?: unknown) => {
          if (err) {
            const params = err.parameters && typeof err.parameters === 'object' ? err.parameters : {};
            const code =
              typeof params.code === 'string' && params.code.trim()
                ? params.code.trim()
                : typeof err.type === 'string' && err.type.trim()
                  ? err.type.trim()
                  : 'SERVERLESS_CALL_FAILED';
            const reason =
              typeof params.reason === 'string' && params.reason.trim()
                ? params.reason.trim()
                : undefined;
            const safeMessage = sanitizeSafeErrorText(
              err.message,
              'Provisioning request was rejected by Telegram Serverless.'
            );
            reject(
              new ServerlessProvisioningError(safeMessage, {
                code,
                reason,
                errorType: typeof err.type === 'string' ? err.type : 'SERVERLESS_ERROR',
              })
            );
            return;
          }

          if (!result || typeof result !== 'object') {
            reject(
              new ServerlessProvisioningError('Unexpected empty response from Telegram Serverless.', {
                code: 'INVALID_SERVERLESS_RESPONSE',
              })
            );
            return;
          }

          resolve(result as T);
        }
      );
    } catch {
      reject(
        new ServerlessProvisioningError('Failed to invoke Telegram Serverless bridge.', {
          code: 'SERVERLESS_INVOCATION_FAILED',
        })
      );
    }
  });
}

export function issueProvisioningChallenge(): Promise<IssueChallengeResponse> {
  return callServerlessEndpoint<IssueChallengeResponse>(ADMIN_PROVISION_ENDPOINT, {
    action: 'issueChallenge',
  });
}

export function submitSecretProvisioning(
  request: ProvisionSecretsRequest
): Promise<ProvisionSecretsResponse> {
  const configPayload: Record<string, unknown> = {
    handoffHmacKeys: request.config.handoffHmacKeys,
    trialRsaPrivateKeyPem: request.config.trialRsaPrivateKeyPem,
    trialRsaKeyId: request.config.trialRsaKeyId.trim(),
  };

  if (
    request.config.attestationEd25519PublicKeys &&
    Object.keys(request.config.attestationEd25519PublicKeys).length > 0
  ) {
    const normalizedAttMap: Record<string, string> = {};
    for (const [kid, pem] of Object.entries(request.config.attestationEd25519PublicKeys)) {
      const trimmedKid = kid.trim();
      const trimmedPem = pem.trim();
      if (trimmedKid && trimmedPem) {
        normalizedAttMap[trimmedKid] = trimmedPem;
      }
    }
    if (Object.keys(normalizedAttMap).length > 0) {
      configPayload.attestationEd25519PublicKeys = normalizedAttMap;
    }
  }

  const payload: Record<string, unknown> = {
    action: 'provisionSecrets',
    challenge: request.challenge.trim().toLowerCase(),
    config: configPayload,
  };

  if (request.expectedConfigVersion !== undefined) {
    payload.expectedConfigVersion = request.expectedConfigVersion;
  }

  return callServerlessEndpoint<ProvisionSecretsResponse>(ADMIN_PROVISION_ENDPOINT, payload);
}
