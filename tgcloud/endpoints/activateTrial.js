/**
 * EDGE LICENSE CENTER by AMIRBTC (@EDGE_LicenceBot)
 * Telegram Serverless Endpoint (`tgcloud/endpoints/activateTrial.js`) — Phase 1.7.1 Step 1.2
 *
 * Invoked from the @EDGE_LicenceBot Mini App via:
 *   `Telegram.WebApp.Serverless.call('activateTrial', {})`
 *
 * Enforces all Phase 1.7.0.5 / Phase 1.7.1 Step 1.2 invariants:
 * 1. Relies exclusively on platform-verified `ctx.initData.user` and `ctx.initData.start_param`.
 * 2. Official Runtime Secret Contract (`resolveRuntimeSecrets`):
 *    - In production Telegram Serverless V8 isolates (`process.env` does NOT exist and `ctx`
 *      only contains `{ initData }`), loads cryptographic keys from `tgcloud` persistent `kv`
 *      (`await kv.get('secrets:trial_config', { consistent: true })`).
 *    - Allows explicit `ctx.secretOverride` injection ONLY for local unit/integration testing.
 *    - Removes unsupported `process.env` and `ctx.env` fallback paths.
 *    - Validates BOTH the HMAC key material (minimum 16 bytes) and RSA-2048 PKCS#8 private key
 *      via `crypto.subtle.importKey` BEFORE writing any database rows (fail-closed preflight).
 * 3. Verifies the 48-byte (64-char Base64URL) HMAC-SHA256-128 handoff token (`ver_kid`, `exp`, `attempt_id`, `fp160`, `tag128`).
 * 4. Consumes `attempt_id` once in `request_nonces` via single-statement `ON CONFLICT DO NOTHING RETURNING`.
 * 5. Crash-Safe Activation State Machine (No multi-statement SQLite transactions exist in `@tgcloud/cli` `sdk/db`):
 *    - Every step is ordered and idempotent so that if the V8 isolate crashes or terminates
 *      between ANY two `await db.*` calls, a subsequent request with a fresh handoff token
 *      reconciles and recovers the exact original receipt without extending `trial_expires_at`
 *      and without leaving unrecoverable partial state.
 * 6. Production Referential Integrity (Production `tgcloud` runs with `PRAGMA foreign_keys = OFF`):
 *    - Enforces parent-before-child creation (`users` -> `trial_activations` -> `devices`) and
 *      pre-checks `trial_activations` before creating new `users` rows so rejected cross-user
 *      and cross-device requests leave zero orphan `users` or `devices` rows.
 */

import { db as defaultSdkDb, kv as defaultSdkKv } from 'sdk';
import { and, eq, or } from 'sdk/db';
import {
  TRIAL_DURATION_SECONDS,
  signTrialReceiptRsa2048,
  validateServerSigningConfig,
  verifyCompactHandoffToken,
} from '../lib/trialCrypto.js';
import {
  auditLogs,
  devices,
  requestNonces,
  trialActivations,
  users,
} from '../schema.js';

export const TRIAL_SECRETS_KV_KEY = 'secrets:trial_config';
export const TRIAL_SECRETS_CACHE_TTL_MS = 60_000; // 60-second bounded isolate cache TTL
export const TRIAL_SECRETS_REFRESH_COOLDOWN_MS = 10_000; // 10-second minimum cooldown between consistent KV refreshes

let cachedKvSecretEntry = null;
let lastConsistentRefreshAtMs = 0;
let inFlightConsistentRefreshPromise = null;

export function clearTrialSecretsCache() {
  cachedKvSecretEntry = null;
  lastConsistentRefreshAtMs = 0;
  inFlightConsistentRefreshPromise = null;
}

function parseSecretRecord(rawRecord) {
  let handoffKeyMap = {};

  if (rawRecord?.HANDOFF_HMAC_KEYS_JSON) {
    try {
      const parsed =
        typeof rawRecord.HANDOFF_HMAC_KEYS_JSON === 'string'
          ? JSON.parse(rawRecord.HANDOFF_HMAC_KEYS_JSON)
          : rawRecord.HANDOFF_HMAC_KEYS_JSON;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        handoffKeyMap = parsed;
      }
    } catch {
      handoffKeyMap = {};
    }
  } else if (rawRecord?.HANDOFF_SIGNING_SECRET) {
    handoffKeyMap = { '0': rawRecord.HANDOFF_SIGNING_SECRET };
  }

  return {
    handoffKeyMap,
    trialRsaPrivateKeyPem:
      typeof rawRecord?.TRIAL_RSA_PRIVATE_KEY_PEM === 'string'
        ? rawRecord.TRIAL_RSA_PRIVATE_KEY_PEM
        : '',
    trialRsaKeyId:
      typeof rawRecord?.TRIAL_RSA_KEY_ID === 'string' && rawRecord.TRIAL_RSA_KEY_ID.trim()
        ? rawRecord.TRIAL_RSA_KEY_ID.trim()
        : 'edge-trial-rsa-v1',
  };
}

/**
 * Resolves cryptographic keys strictly according to the official `tgcloud` V8 isolate runtime contract:
 * - Production: `await kv.get('secrets:trial_config')` with a bounded 60-second isolate cache
 *   (`TRIAL_SECRETS_CACHE_TTL_MS`), single-flight deduplication, and a 10-second cooldown
 *   (`TRIAL_SECRETS_REFRESH_COOLDOWN_MS`) on `{ consistent: true }` refreshes when an unknown
 *   `kid` is presented (preventing refresh amplification / DoS against rate-limited consistent KV reads).
 * - Isolated Local Testing: explicit `ctx.secretOverride` (or legacy test alias `ctx.env`).
 * - Zero `process.env` fallback (Node.js `process.env` does not exist in `tgcloud` V8 isolates).
 */
async function resolveRuntimeSecrets(ctx, kvClient, nowMs, forceConsistentRefresh = false) {
  const testOverride = ctx?.secretOverride ?? ctx?.env;
  if (testOverride && typeof testOverride === 'object') {
    return {
      ...parseSecretRecord(testOverride),
      fromCache: false,
      refreshThrottled: false,
    };
  }

  if (
    !forceConsistentRefresh &&
    cachedKvSecretEntry &&
    cachedKvSecretEntry.kvRef === kvClient &&
    nowMs >= cachedKvSecretEntry.loadedAtMs &&
    nowMs - cachedKvSecretEntry.loadedAtMs < TRIAL_SECRETS_CACHE_TTL_MS
  ) {
    return {
      ...cachedKvSecretEntry.parsed,
      fromCache: true,
      refreshThrottled: false,
    };
  }

  if (forceConsistentRefresh) {
    // 1. Single-flight deduplication: concurrent unknown-kid requests share a single in-flight consistent KV read
    if (inFlightConsistentRefreshPromise) {
      return inFlightConsistentRefreshPromise;
    }

    // 2. Cooldown protection: if a consistent refresh already occurred within the last 10 seconds
    // for this KV client, do not trigger another rate-limited `{ consistent: true }` read.
    if (
      cachedKvSecretEntry &&
      cachedKvSecretEntry.kvRef === kvClient &&
      lastConsistentRefreshAtMs > 0 &&
      nowMs >= lastConsistentRefreshAtMs &&
      nowMs - lastConsistentRefreshAtMs < TRIAL_SECRETS_REFRESH_COOLDOWN_MS
    ) {
      return {
        ...cachedKvSecretEntry.parsed,
        fromCache: true,
        refreshThrottled: true,
      };
    }
  }

  if (kvClient && typeof kvClient.get === 'function') {
    const executeLoad = async () => {
      try {
        if (forceConsistentRefresh) {
          lastConsistentRefreshAtMs = nowMs;
        }
        const kvSecrets = forceConsistentRefresh
          ? await kvClient.get(TRIAL_SECRETS_KV_KEY, { consistent: true })
          : await kvClient.get(TRIAL_SECRETS_KV_KEY);
        if (kvSecrets && typeof kvSecrets === 'object') {
          const parsed = parseSecretRecord(kvSecrets);
          cachedKvSecretEntry = {
            kvRef: kvClient,
            loadedAtMs: nowMs,
            parsed,
          };
          return {
            ...parsed,
            fromCache: false,
            refreshThrottled: false,
          };
        }
        cachedKvSecretEntry = null;
      } catch {
        // Fail closed: clear cache so a failed refresh never restores or accepts a stale/retired key
        cachedKvSecretEntry = null;
        return {
          handoffKeyMap: {},
          trialRsaPrivateKeyPem: '',
          trialRsaKeyId: 'edge-trial-rsa-v1',
          fromCache: false,
          refreshThrottled: false,
        };
      }
      return {
        handoffKeyMap: {},
        trialRsaPrivateKeyPem: '',
        trialRsaKeyId: 'edge-trial-rsa-v1',
        fromCache: false,
        refreshThrottled: false,
      };
    };

    if (forceConsistentRefresh) {
      inFlightConsistentRefreshPromise = executeLoad().finally(() => {
        inFlightConsistentRefreshPromise = null;
      });
      return inFlightConsistentRefreshPromise;
    }

    return executeLoad();
  }

  return {
    handoffKeyMap: {},
    trialRsaPrivateKeyPem: '',
    trialRsaKeyId: 'edge-trial-rsa-v1',
    fromCache: false,
    refreshThrottled: false,
  };
}

async function safeRecordAudit(dbClient, entry) {
  try {
    await dbClient
      .insert(auditLogs)
      .values({
        actorType: entry.actorType,
        actorId: String(entry.actorId),
        action: entry.action,
        entityType: entry.entityType,
        entityId: String(entry.entityId),
        metadataJson: JSON.stringify(entry.metadata ?? {}),
        createdAt: entry.createdAt,
      })
      .run();
  } catch {
    // Non-fatal: audit log write must never mask an authoritative security rejection
  }
}

/**
 * Best-effort compensating cleanup when an activation fails after database writes.
 * NOTE (Step 1.2 Architecture Rule): Because `@tgcloud/cli` `sdk/db` does not provide
 * multi-statement SQLite transactions (`BEGIN`/`COMMIT`/`ROLLBACK`), compensating DELETEs
 * are NOT guaranteed atomic rollback if the V8 isolate crashes mid-execution.
 * True crash recovery is guaranteed by the idempotent Case 3A reconciliation state machine below.
 */
async function bestEffortCompensatingCleanup(dbClient, params) {
  const { activationId, userId, fp160Hex, attemptIdHex, wasUserCreatedInThisCall } = params;

  try {
    await dbClient
      .delete(devices)
      .where(and(eq(devices.userId, userId), eq(devices.deviceFingerprint, fp160Hex)))
      .run();
  } catch {
    // Best-effort cleanup
  }

  try {
    await dbClient
      .delete(trialActivations)
      .where(eq(trialActivations.activationId, activationId))
      .run();
  } catch {
    // Best-effort cleanup
  }

  if (wasUserCreatedInThisCall) {
    try {
      const remainingTrials = await dbClient
        .select()
        .from(trialActivations)
        .where(eq(trialActivations.userId, userId))
        .all();
      const remainingDevices = await dbClient
        .select()
        .from(devices)
        .where(eq(devices.userId, userId))
        .all();
      if (remainingTrials.length === 0 && remainingDevices.length === 0) {
        await dbClient.delete(users).where(eq(users.id, userId)).run();
      }
    } catch {
      // Best-effort cleanup
    }
  }

  try {
    await dbClient
      .delete(requestNonces)
      .where(and(eq(requestNonces.scope, 'trial_handoff'), eq(requestNonces.nonce, attemptIdHex)))
      .run();
  } catch {
    // Best-effort cleanup
  }
}

export default async function activateTrial(input = {}, ctx = {}) {
  const dbClient = ctx?.db ?? defaultSdkDb;
  const kvClient = ctx?.kv ?? defaultSdkKv;
  const nowMs = typeof ctx?.now === 'function' ? ctx.now() : Date.now();
  const nowSec = Math.floor(nowMs / 1000);
  const nowIso = new Date(nowSec * 1000).toISOString();

  // 1. Verify authentic Telegram Mini App user context (`ctx.initData`)
  const tgUser = ctx?.initData?.user;
  if (
    !tgUser ||
    (typeof tgUser.id !== 'number' && typeof tgUser.id !== 'string') ||
    !String(tgUser.id).trim()
  ) {
    return {
      ok: false,
      code: 'USER_AUTHENTICATION_REQUIRED',
      message: 'Telegram Mini App authentication (initData) is required.',
    };
  }

  const telegramId = String(tgUser.id).trim();
  const startParam = ctx?.initData?.start_param;

  // Never trust an unverified input parameter if it contradicts or replaces `ctx.initData.start_param`
  if (typeof startParam !== 'string' || !startParam.trim()) {
    await safeRecordAudit(dbClient, {
      actorType: 'user',
      actorId: telegramId,
      action: 'TRIAL_REJECTED_MISSING_START_PARAM',
      entityType: 'trial_handoff',
      entityId: telegramId,
      createdAt: nowIso,
    });
    return {
      ok: false,
      code: 'DEVICE_AUTHENTICATION_FAILED',
      message: 'Missing signed device handoff challenge in Mini App start_param.',
    };
  }

  if (
    input &&
    typeof input === 'object' &&
    input.startParam !== undefined &&
    input.startParam !== startParam
  ) {
    await safeRecordAudit(dbClient, {
      actorType: 'user',
      actorId: telegramId,
      action: 'TRIAL_REJECTED_START_PARAM_MISMATCH',
      entityType: 'trial_handoff',
      entityId: telegramId,
      createdAt: nowIso,
    });
    return {
      ok: false,
      code: 'DEVICE_AUTHENTICATION_FAILED',
      message: 'Mini App start_param mismatch.',
    };
  }

  // 2. Load and cryptographically pre-validate runtime secrets BEFORE any database writes (fail-closed)
  let secrets = await resolveRuntimeSecrets(ctx, kvClient, nowMs, false);
  let keyConfigCheck = await validateServerSigningConfig({
    handoffKeyMap: secrets.handoffKeyMap,
    trialRsaPrivateKeyPem: secrets.trialRsaPrivateKeyPem,
  });

  if (!keyConfigCheck.ok) {
    await safeRecordAudit(dbClient, {
      actorType: 'system',
      actorId: telegramId,
      action: 'TRIAL_ABORTED_INVALID_SIGNING_CONFIG',
      entityType: 'trial_handoff',
      entityId: telegramId,
      metadata: { reason: keyConfigCheck.reason },
      createdAt: nowIso,
    });
    return {
      ok: false,
      code: 'SERVER_UNAVAILABLE',
      reason: keyConfigCheck.reason,
      message: 'Trial activation signing keys are unavailable or invalid.',
    };
  }

  // 3. Verify 48-byte (64-char Base64URL) HMAC-SHA256-128 handoff token
  let tokenCheck = await verifyCompactHandoffToken({
    token: startParam,
    keyMap: secrets.handoffKeyMap,
    nowSec,
  });

  // If the token uses a newly rotated `kid` that was not in the 60s isolate cache,
  // immediately invalidate the cache and perform a single `{ consistent: true }` KV reload.
  if (!tokenCheck.ok && tokenCheck.reason === 'UNKNOWN_HANDOFF_KEY_ID' && secrets.fromCache) {
    secrets = await resolveRuntimeSecrets(ctx, kvClient, nowMs, true);
    keyConfigCheck = await validateServerSigningConfig({
      handoffKeyMap: secrets.handoffKeyMap,
      trialRsaPrivateKeyPem: secrets.trialRsaPrivateKeyPem,
    });
    if (!keyConfigCheck.ok) {
      return {
        ok: false,
        code: 'SERVER_UNAVAILABLE',
        reason: keyConfigCheck.reason,
        message: 'Trial activation signing keys are unavailable or invalid.',
      };
    }
    tokenCheck = await verifyCompactHandoffToken({
      token: startParam,
      keyMap: secrets.handoffKeyMap,
      nowSec,
    });
  }

  if (!tokenCheck.ok) {
    await safeRecordAudit(dbClient, {
      actorType: 'user',
      actorId: telegramId,
      action: 'TRIAL_REJECTED_INVALID_HANDOFF_TOKEN',
      entityType: 'trial_handoff',
      entityId: telegramId,
      metadata: { reason: tokenCheck.reason, code: tokenCheck.code },
      createdAt: nowIso,
    });
    return {
      ok: false,
      code: tokenCheck.code,
      reason: tokenCheck.reason,
      message: 'Device handoff challenge verification failed.',
    };
  }

  const { attemptIdHex, fp160Hex, exp: tokenExpSec } = tokenCheck;

  // 4. Durable Nonce Consumption (`request_nonces` single-statement atomic insert)
  const nonceExpiresIso = new Date((tokenExpSec + 3600) * 1000).toISOString();
  const consumedNonces = await dbClient
    .insert(requestNonces)
    .values({
      scope: 'trial_handoff',
      nonce: attemptIdHex,
      actorKey: `${telegramId}:${fp160Hex}`,
      expiresAt: nonceExpiresIso,
      createdAt: nowIso,
    })
    .onConflictDoNothing()
    .returning();

  if (!Array.isArray(consumedNonces) || consumedNonces.length === 0) {
    await safeRecordAudit(dbClient, {
      actorType: 'user',
      actorId: telegramId,
      action: 'TRIAL_REPLAY_BLOCKED',
      entityType: 'request_nonce',
      entityId: attemptIdHex,
      metadata: { fp160Hex },
      createdAt: nowIso,
    });
    return {
      ok: false,
      code: 'REQUEST_REPLAYED',
      message: 'This activation challenge has already been used.',
    };
  }

  // 5. Application-Level Referential Integrity & Pre-Check Before Creating `users` Row
  let user = await dbClient
    .select()
    .from(users)
    .where(eq(users.telegramId, telegramId))
    .get();

  let wasUserCreatedInThisCall = false;

  if (!user) {
    // Pre-check if `fp160Hex` is already claimed by another Telegram user before creating a new `users` record.
    // Guarantees that a rejected cross-user request (`User 2` on already-used `Device 1`) leaves zero orphan `users` rows.
    const existingDeviceTrial = await dbClient
      .select()
      .from(trialActivations)
      .where(eq(trialActivations.deviceFingerprint, fp160Hex))
      .get();

    if (existingDeviceTrial && String(existingDeviceTrial.telegramId) !== telegramId) {
      await safeRecordAudit(dbClient, {
        actorType: 'user',
        actorId: telegramId,
        action: 'TRIAL_REJECTED_ALREADY_USED',
        entityType: 'trial_activation',
        entityId: `${telegramId}:${fp160Hex}`,
        metadata: {
          reason: 'DEVICE_ALREADY_CLAIMED_BY_ANOTHER_USER',
          fp160Hex,
        },
        createdAt: nowIso,
      });

      return {
        ok: false,
        code: 'TRIAL_ALREADY_USED',
        message: 'A free Trial has already been used for this Telegram account or device.',
      };
    }

    const insertedUsers = await dbClient
      .insert(users)
      .values({
        telegramId,
        username: tgUser.username ? String(tgUser.username) : null,
        firstName: tgUser.first_name ? String(tgUser.first_name) : null,
        status: 'active',
        createdAt: nowIso,
        updatedAt: nowIso,
      })
      .onConflictDoNothing()
      .returning();

    if (Array.isArray(insertedUsers) && insertedUsers.length === 1) {
      user = insertedUsers[0];
      wasUserCreatedInThisCall = true;
    } else {
      user = await dbClient
        .select()
        .from(users)
        .where(eq(users.telegramId, telegramId))
        .get();
    }
  }

  if (!user) {
    return {
      ok: false,
      code: 'SERVER_UNAVAILABLE',
      message: 'Failed to resolve internal user record.',
    };
  }

  if (user.status !== 'active') {
    await safeRecordAudit(dbClient, {
      actorType: 'user',
      actorId: telegramId,
      action: 'TRIAL_REJECTED_ACCOUNT_RESTRICTED',
      entityType: 'user',
      entityId: user.id,
      metadata: { status: user.status },
      createdAt: nowIso,
    });
    return {
      ok: false,
      code: 'USER_AUTHENTICATION_REQUIRED',
      reason: 'ACCOUNT_RESTRICTED',
      message: 'Telegram account is not eligible for Trial activation.',
    };
  }

  // 6. Crash-Safe Single-Statement Atomic Trial Insertion (`trial_activations`)
  // Enforces `UNIQUE(user_id)`, `UNIQUE(telegram_id)`, and `UNIQUE(device_fingerprint)` atomically.
  // We pre-sign the deterministic receipt for `(activationId, user.id, telegramId, fp160Hex)` BEFORE
  // inserting `trial_activations` so a signature failure can never occur after the DB row is written.
  const activationId = crypto.randomUUID();
  const trialStartsAtSec = nowSec;
  const trialExpiresAtSec = nowSec + TRIAL_DURATION_SECONDS;
  const trialStartsAtIso = new Date(trialStartsAtSec * 1000).toISOString();
  const trialExpiresAtIso = new Date(trialExpiresAtSec * 1000).toISOString();

  let preSignedInitialReceipt;
  try {
    preSignedInitialReceipt = await signTrialReceiptRsa2048({
      kid: secrets.trialRsaKeyId,
      activationId,
      internalUserId: user.id,
      telegramId,
      fp160Hex,
      iat: trialStartsAtSec,
      nbf: trialStartsAtSec,
      exp: trialExpiresAtSec,
      privateKeyPem: secrets.trialRsaPrivateKeyPem,
    });
  } catch (err) {
    await bestEffortCompensatingCleanup(dbClient, {
      activationId,
      userId: user.id,
      fp160Hex,
      attemptIdHex,
      wasUserCreatedInThisCall,
    });
    return {
      ok: false,
      code: 'SERVER_UNAVAILABLE',
      reason: 'TRIAL_RECEIPT_ISSUANCE_FAILED',
      message: 'Failed to sign Trial activation receipt.',
    };
  }

  const insertedTrials = await dbClient
    .insert(trialActivations)
    .values({
      activationId,
      userId: user.id,
      telegramId,
      deviceFingerprint: fp160Hex,
      publicKeySpki: null,
      status: 'active',
      trialStartsAt: trialStartsAtIso,
      trialExpiresAt: trialExpiresAtIso,
      createdAt: trialStartsAtIso,
    })
    .onConflictDoNothing()
    .returning();

  // Branch A: First-time Trial activation committed in `trial_activations`
  if (Array.isArray(insertedTrials) && insertedTrials.length === 1) {
    const created = insertedTrials[0];

    try {
      // Register or update device binding in `devices`.
      // Even if the V8 isolate crashes immediately BEFORE or AFTER this `insert(devices)` statement,
      // the authoritative `trial_activations` row is already committed with immutable `trial_starts_at`
      // and `trial_expires_at`, so the user's next retry enters Case 3A below, repairs the `devices` row
      // via `onConflictDoNothing()`, and recovers the exact same receipt without extending expiry.
      await dbClient
        .insert(devices)
        .values({
          userId: user.id,
          deviceFingerprint: fp160Hex,
          publicKeySpki: null,
          status: 'active',
          createdAt: nowIso,
          lastSeenAt: nowIso,
        })
        .onConflictDoNothing()
        .run();

      if (typeof ctx?.simulateFaultAfterTrialInsert === 'function') {
        await ctx.simulateFaultAfterTrialInsert();
      }

      await safeRecordAudit(dbClient, {
        actorType: 'user',
        actorId: telegramId,
        action: 'TRIAL_ACTIVATED',
        entityType: 'trial_activation',
        entityId: created.activationId,
        metadata: {
          userId: user.id,
          fp160Hex,
          trialStartsAt: created.trialStartsAt,
          trialExpiresAt: created.trialExpiresAt,
        },
        createdAt: nowIso,
      });

      return {
        ok: true,
        code: 'TRIAL_ACTIVATED',
        recovered: false,
        activationId: created.activationId,
        internalUserId: user.id,
        deviceFingerprint: fp160Hex,
        trialStartsAt: created.trialStartsAt,
        trialExpiresAt: created.trialExpiresAt,
        receiptToken: preSignedInitialReceipt.receiptToken,
      };
    } catch (err) {
      await bestEffortCompensatingCleanup(dbClient, {
        activationId: created.activationId,
        userId: user.id,
        fp160Hex,
        attemptIdHex,
        wasUserCreatedInThisCall,
      });

      await safeRecordAudit(dbClient, {
        actorType: 'system',
        actorId: telegramId,
        action: 'TRIAL_ACTIVATION_COMPENSATED',
        entityType: 'trial_activation',
        entityId: created.activationId,
        metadata: {
          fp160Hex,
          reason: err instanceof Error ? err.message : 'POST_INSERT_STEP_FAILED',
        },
        createdAt: nowIso,
      });

      return {
        ok: false,
        code: 'SERVER_UNAVAILABLE',
        reason: 'TRIAL_POST_INSERT_STEP_FAILED',
        message: 'Failed to finalize Trial activation.',
      };
    }
  }

  // Branch B: Conflict occurred on `UNIQUE(user_id)`, `UNIQUE(telegram_id)`, or `UNIQUE(device_fingerprint)`
  const conflictingRows = await dbClient
    .select()
    .from(trialActivations)
    .where(
      or(
        eq(trialActivations.userId, user.id),
        eq(trialActivations.telegramId, telegramId),
        eq(trialActivations.deviceFingerprint, fp160Hex)
      )
    )
    .all();

  // Case 3A: Crash-Safe Idempotent Receipt Reconciliation & Recovery
  // Covers BOTH:
  // (1) Network drop after Branch A succeeded, AND
  // (2) Abrupt V8 isolate termination after `insert(trial_activations)` succeeded but before
  //     `insert(devices)` or HTTP response delivery completed.
  // Exact same user AND exact same device fingerprint, still active and unrevoked,
  // and original `trial_expires_at` is still in the future.
  if (Array.isArray(conflictingRows) && conflictingRows.length === 1) {
    const existing = conflictingRows[0];
    const origStartsAtSec = Math.floor(Date.parse(existing.trialStartsAt) / 1000);
    const origExpiresAtSec = Math.floor(Date.parse(existing.trialExpiresAt) / 1000);

    const isExactSameBinding =
      Number(existing.userId) === Number(user.id) &&
      String(existing.telegramId) === telegramId &&
      String(existing.deviceFingerprint).toLowerCase() === fp160Hex;

    const isStillValid =
      existing.status === 'active' &&
      Number.isFinite(origStartsAtSec) &&
      Number.isFinite(origExpiresAtSec) &&
      origExpiresAtSec > nowSec;

    if (isExactSameBinding && isStillValid) {
      // Reconcile `devices` table idempotently in case a prior isolate crashed right after `insert(trial_activations)`
      await dbClient
        .insert(devices)
        .values({
          userId: user.id,
          deviceFingerprint: fp160Hex,
          publicKeySpki: null,
          status: 'active',
          createdAt: nowIso,
          lastSeenAt: nowIso,
        })
        .onConflictDoNothing()
        .run();

      // Re-issue deterministic receipt using ORIGINAL timestamps & ORIGINAL activationId.
      // Never resets or extends the original Trial expiry.
      const { receiptToken } = await signTrialReceiptRsa2048({
        kid: secrets.trialRsaKeyId,
        activationId: existing.activationId,
        internalUserId: user.id,
        telegramId,
        fp160Hex,
        iat: origStartsAtSec,
        nbf: origStartsAtSec,
        exp: origExpiresAtSec,
        privateKeyPem: secrets.trialRsaPrivateKeyPem,
      });

      await safeRecordAudit(dbClient, {
        actorType: 'user',
        actorId: telegramId,
        action: 'TRIAL_RECEIPT_RECOVERED',
        entityType: 'trial_activation',
        entityId: existing.activationId,
        metadata: {
          userId: user.id,
          fp160Hex,
          originalTrialStartsAt: existing.trialStartsAt,
          originalTrialExpiresAt: existing.trialExpiresAt,
        },
        createdAt: nowIso,
      });

      return {
        ok: true,
        code: 'TRIAL_ACTIVATED',
        recovered: true,
        activationId: existing.activationId,
        internalUserId: user.id,
        deviceFingerprint: fp160Hex,
        trialStartsAt: existing.trialStartsAt,
        trialExpiresAt: existing.trialExpiresAt,
        receiptToken,
      };
    }
  }

  // Case 3B: Hard Rejection (`TRIAL_ALREADY_USED`)
  // If a brand-new user lost a concurrent race for an already-claimed device, clean up the unreferenced `users` row
  // so zero orphan `users` rows remain.
  const rejectedUserId = user.id;
  if (wasUserCreatedInThisCall) {
    try {
      const userTrials = await dbClient
        .select()
        .from(trialActivations)
        .where(eq(trialActivations.userId, rejectedUserId))
        .all();
      const userDevices = await dbClient
        .select()
        .from(devices)
        .where(eq(devices.userId, rejectedUserId))
        .all();
      if (userTrials.length === 0 && userDevices.length === 0) {
        await dbClient.delete(users).where(eq(users.id, rejectedUserId)).run();
      }
    } catch {
      // Best-effort cleanup
    }
  }

  await safeRecordAudit(dbClient, {
    actorType: 'user',
    actorId: telegramId,
    action: 'TRIAL_REJECTED_ALREADY_USED',
    entityType: 'trial_activation',
    entityId: `${rejectedUserId}:${fp160Hex}`,
    metadata: {
      userId: rejectedUserId,
      fp160Hex,
      conflictCount: Array.isArray(conflictingRows) ? conflictingRows.length : 0,
    },
    createdAt: nowIso,
  });

  return {
    ok: false,
    code: 'TRIAL_ALREADY_USED',
    message: 'A free Trial has already been used for this Telegram account or device.',
  };
}
