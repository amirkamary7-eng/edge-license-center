/**
 * EDGE LICENSE CENTER by AMIRBTC (@EDGE_LicenceBot)
 * Owner-Authenticated Commercial Payment Config Endpoint (`tgcloud/endpoints/adminCommercialConfig.js`)
 * Phase 57.2.2 — Reuses `adminProvisionSecrets.js` Security Pattern
 *
 * Actions:
 *   1. `getStatus`: returns current non-secret commercial config metadata (or default pending spec)
 *   2. `issueChallenge`: issues a 64-hex CSPRNG one-time challenge stored in `request_nonces`
 *      under scope `admin_commercial_config_challenge` (TTL 120s)
 *   3. `updateConfig`: validates config allowlist BEFORE consuming the challenge, atomically
 *      consumes the challenge via `DELETE ... RETURNING *`, enforces `expectedConfigVersion` CAS,
 *      blocks `ACTIVE_LIVE` in Phase 57.2.2, persists to KV, and records `audit_logs`.
 *
 * Zero modifications to `adminProvisionSecrets.js` or `activateTrial.js`.
 */

import { EndpointError, db as defaultSdkDb, kv as defaultSdkKv } from 'sdk';
import { and, eq } from 'sdk/db';
import {
  COMMERCIAL_CONFIG_KV_KEY,
  COMMERCIAL_CONFIG_STATUSES,
  buildDefaultPendingCommercialConfig,
  isPayableAmountDisplayAllowed,
  loadCommercialPaymentConfig,
  saveCommercialPaymentConfig,
  validateCommercialPaymentConfig,
} from '../lib/commercialConfig.js';
import { ConfiguredBackendOwnerTelegramId } from '../lib/ownerConfig.js';
import { bytesToHex, constantTimeEqualAscii } from '../lib/trialCrypto.js';
import { auditLogs, requestNonces } from '../schema.js';

export const COMMERCIAL_CONFIG_CHALLENGE_SCOPE = 'admin_commercial_config_challenge';
export const COMMERCIAL_CONFIG_CHALLENGE_TTL_SECONDS = 120;
export const COMMERCIAL_CONFIG_AUTH_DATE_MAX_AGE_SECONDS = 300;
export const COMMERCIAL_CONFIG_AUTH_DATE_MAX_FUTURE_SKEW_SECONDS = 30;

const TOP_LEVEL_READ_KEYS = new Set(['action']);
const TOP_LEVEL_UPDATE_KEYS = new Set([
  'action',
  'challenge',
  'config',
  'expectedConfigVersion',
]);
const UPDATE_CONFIG_ALLOWED_KEYS = new Set([
  'chainId',
  'network',
  'tokenContract',
  'tokenDecimals',
  'receiverWallet',
  'status',
]);
const CHALLENGE_HEX_64_REGEX = /^[0-9a-f]{64}$/;
const TELEGRAM_ID_REGEX = /^\d{4,20}$/;

async function safeRecordCommercialConfigAudit(dbClient, entry) {
  try {
    await dbClient
      .insert(auditLogs)
      .values({
        actorType: entry.actorType ?? 'admin',
        actorId: String(entry.actorId ?? 'unknown'),
        action: entry.action,
        entityType: 'commercial_payment_config',
        entityId: COMMERCIAL_CONFIG_KV_KEY,
        metadataJson: JSON.stringify(entry.metadata ?? {}),
        createdAt: entry.createdAt,
      })
      .run();
  } catch {
    // Non-fatal: audit write failure must never mask an authoritative security rejection
  }
}

function generateChallengeHex64() {
  if (!globalThis.crypto || typeof globalThis.crypto.getRandomValues !== 'function') {
    throw new EndpointError('CSPRNG unavailable for challenge generation.', {
      code: 'SERVER_UNAVAILABLE',
      reason: 'CSPRNG_UNAVAILABLE',
    });
  }
  const bytes = new Uint8Array(32);
  globalThis.crypto.getRandomValues(bytes);
  return bytesToHex(bytes);
}

function assertPlainObject(value, code) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new EndpointError('Request payload must be a plain object.', {
      code,
      reason: 'INVALID_PAYLOAD_OBJECT',
    });
  }
}

function authenticateOwnerContext(ctx, nowSec) {
  const initData = ctx?.initData;
  if (!initData || typeof initData !== 'object') {
    throw new EndpointError('Missing verified Telegram initData context.', {
      code: 'UNAUTHORIZED',
      reason: 'MISSING_INIT_DATA',
    });
  }

  const rawUserId = initData?.user?.id;
  const callerTelegramId =
    typeof rawUserId === 'string' || typeof rawUserId === 'number'
      ? String(rawUserId).trim()
      : '';

  if (!TELEGRAM_ID_REGEX.test(callerTelegramId)) {
    throw new EndpointError('Missing or malformed Telegram user ID.', {
      code: 'UNAUTHORIZED',
      reason: 'INVALID_TELEGRAM_USER_ID',
    });
  }

  const authDate = initData.auth_date;
  if (!Number.isInteger(authDate) || authDate <= 0) {
    throw new EndpointError('Missing or invalid initData auth_date.', {
      code: 'AUTH_DATE_INVALID',
      reason: 'MISSING_OR_NON_INTEGER_AUTH_DATE',
    });
  }

  if (authDate > nowSec + COMMERCIAL_CONFIG_AUTH_DATE_MAX_FUTURE_SKEW_SECONDS) {
    throw new EndpointError('initData auth_date is in the future.', {
      code: 'AUTH_DATE_FUTURE',
      reason: 'AUTH_DATE_FUTURE_SKEW_EXCEEDED',
    });
  }

  if (nowSec - authDate > COMMERCIAL_CONFIG_AUTH_DATE_MAX_AGE_SECONDS) {
    throw new EndpointError('initData auth_date is expired; reopen the Mini App.', {
      code: 'AUTH_DATE_EXPIRED',
      reason: 'AUTH_DATE_MAX_AGE_EXCEEDED',
    });
  }

  const configuredOwner =
    typeof ConfiguredBackendOwnerTelegramId === 'string'
      ? ConfiguredBackendOwnerTelegramId.trim()
      : '';

  if (!TELEGRAM_ID_REGEX.test(configuredOwner)) {
    throw new EndpointError('Backend owner Telegram ID is not configured.', {
      code: 'OWNER_NOT_CONFIGURED',
      reason: 'INVALID_BACKEND_OWNER_ID',
    });
  }

  return { callerTelegramId, configuredOwner, authDate };
}

export function createCommercialConfigAdminHandler(deps = {}) {
  const getDb = () => deps.db ?? defaultSdkDb;
  const getKv = () => deps.kv ?? defaultSdkKv;
  const getNowMs = () => (typeof deps.nowMs === 'function' ? deps.nowMs() : Date.now());
  const resolveOwnerId = () =>
    typeof deps.ownerTelegramId === 'string' && TELEGRAM_ID_REGEX.test(deps.ownerTelegramId.trim())
      ? deps.ownerTelegramId.trim()
      : ConfiguredBackendOwnerTelegramId;

  return async function handleAdminCommercialConfig(input, ctx) {
    const dbClient = getDb();
    const kvClient = getKv();
    const nowMs = getNowMs();
    const nowSec = Math.floor(nowMs / 1000);
    const nowIso = new Date(nowMs).toISOString();

    const { callerTelegramId } = authenticateOwnerContext(ctx, nowSec);
    const expectedOwnerId = String(resolveOwnerId() ?? '').trim();

    if (!constantTimeEqualAscii(callerTelegramId, expectedOwnerId)) {
      await safeRecordCommercialConfigAudit(dbClient, {
        actorId: callerTelegramId,
        action: 'COMMERCIAL_CONFIG_ACCESS_DENIED',
        metadata: { reason: 'NOT_BACKEND_OWNER' },
        createdAt: nowIso,
      });
      throw new EndpointError('Forbidden: caller is not the authenticated backend owner.', {
        code: 'FORBIDDEN_NOT_OWNER',
        reason: 'OWNER_ID_MISMATCH',
      });
    }

    assertPlainObject(input, 'INVALID_PAYLOAD_SCHEMA');
    const action = input.action;

    if (action === 'getStatus') {
      for (const k of Object.keys(input)) {
        if (!TOP_LEVEL_READ_KEYS.has(k)) {
          throw new EndpointError('Unexpected field in getStatus request.', {
            code: 'UNEXPECTED_PAYLOAD_FIELD',
            field: k,
          });
        }
      }

      const loaded = await loadCommercialPaymentConfig(kvClient, { consistent: true });
      if (!loaded.ok) {
        throw new EndpointError('Commercial payment configuration cannot be loaded safely.', {
          code: loaded.code,
          reason: loaded.reason,
        });
      }

      if (!loaded.exists) {
        const pendingDefault = buildDefaultPendingCommercialConfig(expectedOwnerId, nowIso);
        return {
          ok: true,
          provisioned: false,
          configVersion: 0,
          pendingDefault,
          payableDisplayAllowed: false,
        };
      }

      return {
        ok: true,
        provisioned: true,
        configVersion: loaded.config.configVersion,
        config: loaded.config,
        payableDisplayAllowed: isPayableAmountDisplayAllowed(loaded.config, {
          paymentMode: 'DRY_RUN',
        }),
      };
    }

    if (action === 'issueChallenge') {
      for (const k of Object.keys(input)) {
        if (!TOP_LEVEL_READ_KEYS.has(k)) {
          throw new EndpointError('Unexpected field in issueChallenge request.', {
            code: 'UNEXPECTED_PAYLOAD_FIELD',
            field: k,
          });
        }
      }

      const challenge = generateChallengeHex64();
      const expiresAtIso = new Date((nowSec + COMMERCIAL_CONFIG_CHALLENGE_TTL_SECONDS) * 1000).toISOString();

      await dbClient
        .insert(requestNonces)
        .values({
          scope: COMMERCIAL_CONFIG_CHALLENGE_SCOPE,
          nonce: challenge,
          actorKey: callerTelegramId,
          expiresAt: expiresAtIso,
          createdAt: nowIso,
        })
        .run();

      await safeRecordCommercialConfigAudit(dbClient, {
        actorId: callerTelegramId,
        action: 'COMMERCIAL_CONFIG_CHALLENGE_ISSUED',
        metadata: { challengePrefix: challenge.slice(0, 12), expiresAt: expiresAtIso },
        createdAt: nowIso,
      });

      return {
        ok: true,
        challenge,
        scope: COMMERCIAL_CONFIG_CHALLENGE_SCOPE,
        expiresAt: expiresAtIso,
        ttlSeconds: COMMERCIAL_CONFIG_CHALLENGE_TTL_SECONDS,
      };
    }

    if (action === 'updateConfig') {
      for (const k of Object.keys(input)) {
        if (!TOP_LEVEL_UPDATE_KEYS.has(k)) {
          throw new EndpointError('Unexpected top-level field in updateConfig request.', {
            code: 'UNEXPECTED_PAYLOAD_FIELD',
            field: k,
          });
        }
      }

      if (
        input.expectedConfigVersion !== undefined &&
        (!Number.isInteger(input.expectedConfigVersion) || input.expectedConfigVersion < 0)
      ) {
        throw new EndpointError('expectedConfigVersion must be a non-negative integer.', {
          code: 'INVALID_PAYLOAD_SCHEMA',
          reason: 'INVALID_EXPECTED_CONFIG_VERSION',
        });
      }

      const challenge =
        typeof input.challenge === 'string' ? input.challenge.trim().toLowerCase() : '';
      if (!CHALLENGE_HEX_64_REGEX.test(challenge)) {
        await safeRecordCommercialConfigAudit(dbClient, {
          actorId: callerTelegramId,
          action: 'COMMERCIAL_CONFIG_REJECTED_INVALID_CHALLENGE',
          metadata: { reason: 'MALFORMED_CHALLENGE_FORMAT' },
          createdAt: nowIso,
        });
        throw new EndpointError('Challenge must be a 64-character lowercase hex string.', {
          code: 'CHALLENGE_INVALID',
          reason: 'MALFORMED_CHALLENGE_FORMAT',
        });
      }

      // Validate config payload BEFORE consuming one-time challenge or writing KV
      assertPlainObject(input.config, 'INVALID_CONFIG_PAYLOAD');
      for (const k of Object.keys(input.config)) {
        if (!UPDATE_CONFIG_ALLOWED_KEYS.has(k)) {
          throw new EndpointError('Unexpected field in commercial payment config.', {
            code: 'UNEXPECTED_CONFIG_FIELD',
            field: k,
          });
        }
      }

      // Hard Phase 57.2.2 guard: ACTIVE_LIVE cannot be enabled in this phase
      if (input.config.status === COMMERCIAL_CONFIG_STATUSES.ACTIVE_LIVE) {
        await safeRecordCommercialConfigAudit(dbClient, {
          actorId: callerTelegramId,
          action: 'COMMERCIAL_CONFIG_REJECTED_LIVE_MODE_DISABLED',
          metadata: { requestedStatus: input.config.status },
          createdAt: nowIso,
        });
        throw new EndpointError('ACTIVE_LIVE commercial config is disabled in Phase 57.2.2.', {
          code: 'LIVE_MODE_DISABLED_IN_PHASE',
          reason: 'LIVE_PAYMENTS_DISABLED_IN_PHASE_57_2_2',
        });
      }

      const dryCheck = validateCommercialPaymentConfig({
        configVersion: 1,
        ...input.config,
        updatedAt: nowIso,
        updatedByTelegramId: callerTelegramId,
      });
      if (!dryCheck.ok) {
        await safeRecordCommercialConfigAudit(dbClient, {
          actorId: callerTelegramId,
          action: 'COMMERCIAL_CONFIG_REJECTED_INVALID_CONFIG',
          metadata: { code: dryCheck.code, reason: dryCheck.reason },
          createdAt: nowIso,
        });
        throw new EndpointError('Commercial payment configuration validation failed.', {
          code: dryCheck.code,
          reason: dryCheck.reason,
        });
      }

      // Atomic single-statement challenge consumption (`DELETE ... RETURNING *`)
      const consumedChallenges = await dbClient
        .delete(requestNonces)
        .where(
          and(
            eq(requestNonces.scope, COMMERCIAL_CONFIG_CHALLENGE_SCOPE),
            eq(requestNonces.nonce, challenge),
            eq(requestNonces.actorKey, callerTelegramId)
          )
        )
        .returning();

      if (!Array.isArray(consumedChallenges) || consumedChallenges.length !== 1) {
        await safeRecordCommercialConfigAudit(dbClient, {
          actorId: callerTelegramId,
          action: 'COMMERCIAL_CONFIG_REJECTED_CHALLENGE_REPLAY',
          metadata: { challengePrefix: challenge.slice(0, 12) },
          createdAt: nowIso,
        });
        throw new EndpointError('Challenge is invalid, expired, already used, or wrong actor.', {
          code: 'CHALLENGE_INVALID_OR_REPLAYED',
          reason: 'CHALLENGE_NOT_FOUND_OR_ALREADY_CONSUMED',
        });
      }

      const consumedRow = consumedChallenges[0];
      const expiresSec = Math.floor(Date.parse(consumedRow.expiresAt) / 1000);
      if (!Number.isFinite(expiresSec) || nowSec > expiresSec) {
        await safeRecordCommercialConfigAudit(dbClient, {
          actorId: callerTelegramId,
          action: 'COMMERCIAL_CONFIG_REJECTED_CHALLENGE_EXPIRED',
          metadata: { expiresAt: consumedRow.expiresAt, nowIso },
          createdAt: nowIso,
        });
        throw new EndpointError('Challenge has expired; request a new challenge.', {
          code: 'CHALLENGE_EXPIRED',
          reason: 'COMMERCIAL_CONFIG_CHALLENGE_EXPIRED',
        });
      }

      const saveRes = await saveCommercialPaymentConfig(kvClient, input.config, {
        expectedConfigVersion: input.expectedConfigVersion,
        updatedByTelegramId: callerTelegramId,
        nowIso,
      });

      if (!saveRes.ok) {
        await safeRecordCommercialConfigAudit(dbClient, {
          actorId: callerTelegramId,
          action: 'COMMERCIAL_CONFIG_UPDATE_FAILED',
          metadata: { code: saveRes.code, reason: saveRes.reason },
          createdAt: nowIso,
        });
        throw new EndpointError('Failed to persist commercial payment configuration.', {
          code: saveRes.code,
          reason: saveRes.reason,
          ...(saveRes.actualConfigVersion !== undefined
            ? { actualConfigVersion: saveRes.actualConfigVersion }
            : {}),
        });
      }

      await safeRecordCommercialConfigAudit(dbClient, {
        actorId: callerTelegramId,
        action: 'COMMERCIAL_CONFIG_UPDATED',
        metadata: {
          previousConfigVersion: saveRes.previousConfigVersion,
          newConfigVersion: saveRes.config.configVersion,
          status: saveRes.config.status,
          chainId: saveRes.config.chainId,
        },
        createdAt: nowIso,
      });

      return {
        ok: true,
        config: saveRes.config,
        previousConfigVersion: saveRes.previousConfigVersion,
        payableDisplayAllowed: isPayableAmountDisplayAllowed(saveRes.config, {
          paymentMode: 'DRY_RUN',
        }),
      };
    }

    throw new EndpointError('Unsupported action for adminCommercialConfig.', {
      code: 'UNKNOWN_ACTION',
      reason: 'UNSUPPORTED_ACTION',
    });
  };
}

export default createCommercialConfigAdminHandler();
