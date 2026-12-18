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
 *    - Loads cryptographic keys exclusively from `tgcloud` persistent `kv`
 *      (`await kv.get('secrets:trial_config')` with a 60s isolate cache and single-flight
 *      10s-cooldown `{ consistent: true }` refresh on unknown `kid`).
 *    - Zero `process.env`, `ctx.env`, `ctx.secretOverride`, or test-only runtime hooks.
 *    - Validates BOTH the HMAC key material (strictly 32 bytes / 256 bits) and RSA-2048
 *      PKCS#8 private key via `crypto.subtle.importKey` BEFORE writing any database rows.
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
import { and, eq, or, sql } from 'sdk/db';
import {
  ATTESTATION_REQUIRED_CHANNEL,
  TRIAL_DURATION_SECONDS,
  signTrialReceiptRsa2048,
  validateServerSigningConfig,
  verifyCompactHandoffToken,
  verifyMembershipAttestationEd25519,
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
export const TRIAL_INIT_DATA_AUTH_DATE_MAX_AGE_SECONDS = 300; // 5-minute Mini App initData freshness window
export const TRIAL_INIT_DATA_AUTH_DATE_MAX_FUTURE_SKEW_SECONDS = 30; // Max 30s future skew on auth_date
export const TRIAL_HANDOFF_NONCE_SCOPE = 'trial_handoff';
export const TRIAL_ATTESTATION_NONCE_SCOPE = 'trial_membership_attestation';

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
  let attestationPublicKeyMap = {};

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

  if (rawRecord?.TRIAL_ATTESTATION_ED25519_PUBLIC_KEYS_JSON) {
    try {
      const parsedAtt =
        typeof rawRecord.TRIAL_ATTESTATION_ED25519_PUBLIC_KEYS_JSON === 'string'
          ? JSON.parse(rawRecord.TRIAL_ATTESTATION_ED25519_PUBLIC_KEYS_JSON)
          : rawRecord.TRIAL_ATTESTATION_ED25519_PUBLIC_KEYS_JSON;
      if (parsedAtt && typeof parsedAtt === 'object' && !Array.isArray(parsedAtt)) {
        attestationPublicKeyMap = parsedAtt;
      }
    } catch {
      attestationPublicKeyMap = {};
    }
  }

  return {
    handoffKeyMap,
    attestationPublicKeyMap,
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
 * - Exclusively loads from persistent `kv` (`secrets:trial_config`) with a bounded 60-second isolate cache
 *   (`TRIAL_SECRETS_CACHE_TTL_MS`), single-flight deduplication, and a 10-second cooldown
 *   (`TRIAL_SECRETS_REFRESH_COOLDOWN_MS`) on `{ consistent: true }` refreshes when an unknown
 *   `kid` is presented (preventing refresh amplification / DoS against rate-limited consistent KV reads).
 * - Zero `process.env`, `ctx.env`, or `ctx.secretOverride` fallbacks.
 */
async function resolveRuntimeSecrets(kvClient, nowMs, forceConsistentRefresh = false) {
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
          attestationPublicKeyMap: {},
          trialRsaPrivateKeyPem: '',
          trialRsaKeyId: 'edge-trial-rsa-v1',
          fromCache: false,
          refreshThrottled: false,
        };
      }
      return {
        handoffKeyMap: {},
        attestationPublicKeyMap: {},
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
    attestationPublicKeyMap: {},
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
  const dbClient = defaultSdkDb;
  const kvClient = defaultSdkKv;
  const nowMs = Date.now();
  const nowSec = Math.floor(nowMs / 1000);
  const nowIso = new Date(nowSec * 1000).toISOString();

  // 1. Verify authentic Telegram Mini App user context (`ctx.initData`) — ZERO DB writes on failure
  const tgUser = ctx?.initData?.user;
  if (
    !tgUser ||
    (typeof tgUser.id !== 'number' && typeof tgUser.id !== 'string') ||
    !String(tgUser.id).trim()
  ) {
    return {
      ok: false,
      code: 'USER_AUTHENTICATION_REQUIRED',
      reason: 'MISSING_INIT_DATA_USER',
      message: 'Telegram Mini App authentication (initData) is required.',
    };
  }

  const telegramId = String(tgUser.id).trim();
  if (!/^\d{1,20}$/.test(telegramId)) {
    return {
      ok: false,
      code: 'USER_AUTHENTICATION_REQUIRED',
      reason: 'INVALID_TELEGRAM_USER_ID',
      message: 'Invalid Telegram user identity in initData.',
    };
  }

  // 2. Enforce strict `ctx.initData.auth_date` freshness — ZERO DB writes on failure
  const rawAuthDate = ctx?.initData?.auth_date;
  const authDateSec =
    typeof rawAuthDate === 'number'
      ? rawAuthDate
      : typeof rawAuthDate === 'string' && /^\d+$/.test(rawAuthDate.trim())
        ? Number(rawAuthDate.trim())
        : Number.NaN;

  if (!Number.isInteger(authDateSec) || authDateSec <= 0) {
    return {
      ok: false,
      code: 'AUTH_DATE_INVALID',
      reason: 'MISSING_OR_MALFORMED_AUTH_DATE',
      message: 'Mini App initData.auth_date is missing or invalid.',
    };
  }

  if (authDateSec > nowSec + TRIAL_INIT_DATA_AUTH_DATE_MAX_FUTURE_SKEW_SECONDS) {
    return {
      ok: false,
      code: 'AUTH_DATE_FUTURE',
      reason: 'AUTH_DATE_IN_FUTURE',
      message: 'Mini App initData.auth_date is in the future.',
    };
  }

  if (nowSec - authDateSec > TRIAL_INIT_DATA_AUTH_DATE_MAX_AGE_SECONDS) {
    return {
      ok: false,
      code: 'AUTH_DATE_EXPIRED',
      reason: 'INIT_DATA_SESSION_EXPIRED',
      message: 'Mini App session (auth_date) has expired; reopen the Mini App.',
    };
  }

  const startParam = ctx?.initData?.start_param;

  // Never trust an unverified input parameter if it contradicts or replaces `ctx.initData.start_param`
  if (typeof startParam !== 'string' || !startParam.trim()) {
    return {
      ok: false,
      code: 'DEVICE_AUTHENTICATION_FAILED',
      reason: 'MISSING_START_PARAM',
      message: 'Missing signed device handoff challenge in Mini App start_param.',
    };
  }

  if (
    input &&
    typeof input === 'object' &&
    input.startParam !== undefined &&
    input.startParam !== startParam
  ) {
    return {
      ok: false,
      code: 'DEVICE_AUTHENTICATION_FAILED',
      reason: 'START_PARAM_MISMATCH',
      message: 'Mini App start_param mismatch.',
    };
  }

  // 3. Require membership attestation input BEFORE any DB writes or KV secret mutations
  const rawMembershipAttestation =
    input && typeof input === 'object' ? input.membershipAttestation : undefined;
  if (typeof rawMembershipAttestation !== 'string' || !rawMembershipAttestation.trim()) {
    return {
      ok: false,
      code: 'CHANNEL_MEMBERSHIP_REQUIRED',
      reason: 'MISSING_MEMBERSHIP_ATTESTATION',
      channel: ATTESTATION_REQUIRED_CHANNEL,
      message: `Membership in ${ATTESTATION_REQUIRED_CHANNEL} is required to activate the Trial.`,
    };
  }

  // 4. Load and cryptographically pre-validate runtime keys BEFORE any database writes (fail-closed)
  let secrets = await resolveRuntimeSecrets(kvClient, nowMs, false);
  let keyConfigCheck = await validateServerSigningConfig({
    handoffKeyMap: secrets.handoffKeyMap,
    trialRsaPrivateKeyPem: secrets.trialRsaPrivateKeyPem,
    attestationPublicKeyMap: secrets.attestationPublicKeyMap,
  });

  if (!keyConfigCheck.ok) {
    return {
      ok: false,
      code: 'SERVER_UNAVAILABLE',
      reason: keyConfigCheck.reason,
      message: 'Trial activation signing keys are unavailable or invalid.',
    };
  }

  // 5. Verify BOTH 48-byte HMAC-SHA256-128 handoff token AND Ed25519 channel membership attestation
  let tokenCheck = await verifyCompactHandoffToken({
    token: startParam,
    keyMap: secrets.handoffKeyMap,
    nowSec,
  });

  let attestationCheck = await verifyMembershipAttestationEd25519({
    attestationToken: rawMembershipAttestation,
    publicKeyMap: secrets.attestationPublicKeyMap,
    expectedTelegramId: telegramId,
    nowSec,
  });

  // If either token or attestation uses a newly rotated `kid` not yet in the 60s isolate cache,
  // immediately invalidate the cache and perform a single `{ consistent: true }` KV reload (cooldown-bounded).
  const needsConsistentRefresh =
    secrets.fromCache &&
    ((!tokenCheck.ok && tokenCheck.reason === 'UNKNOWN_HANDOFF_KEY_ID') ||
      (!attestationCheck.ok && attestationCheck.reason === 'UNKNOWN_ATTESTATION_KEY_ID'));

  if (needsConsistentRefresh) {
    secrets = await resolveRuntimeSecrets(kvClient, nowMs, true);
    keyConfigCheck = await validateServerSigningConfig({
      handoffKeyMap: secrets.handoffKeyMap,
      trialRsaPrivateKeyPem: secrets.trialRsaPrivateKeyPem,
      attestationPublicKeyMap: secrets.attestationPublicKeyMap,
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
    attestationCheck = await verifyMembershipAttestationEd25519({
      attestationToken: rawMembershipAttestation,
      publicKeyMap: secrets.attestationPublicKeyMap,
      expectedTelegramId: telegramId,
      nowSec,
    });
  }

  if (!tokenCheck.ok) {
    return {
      ok: false,
      code: tokenCheck.code,
      reason: tokenCheck.reason,
      message: 'Device handoff challenge verification failed.',
    };
  }

  if (!attestationCheck.ok) {
    return {
      ok: false,
      code: attestationCheck.code,
      reason: attestationCheck.reason,
      channel: ATTESTATION_REQUIRED_CHANNEL,
      message: 'Verified channel membership attestation is invalid or expired.',
    };
  }

  const { attemptIdHex, fp160Hex, exp: tokenExpSec } = tokenCheck;
  const { jti: attestationJti, exp: attestationExpSec } = attestationCheck.payload;

  // 6. Atomic Single-Use Attestation JTI Consumption (`request_nonces`)
  //    Consumed BEFORE handoff nonce consumption, user creation, Trial insertion, or receipt signing.
  //    NOTE: Consumed attestation JTIs are NEVER deleted by compensating cleanup on post-JTI failures,
  //    ensuring failed requests require a fresh backend-issued attestation and can never replay a spent JTI.
  const attestationNonceExpiresIso = new Date((attestationExpSec + 3600) * 1000).toISOString();
  const consumedAttestations = await dbClient.all(
    sql`INSERT INTO request_nonces (scope, nonce, actor_key, expires_at, created_at)
        VALUES (${TRIAL_ATTESTATION_NONCE_SCOPE}, ${attestationJti}, ${telegramId}, ${attestationNonceExpiresIso}, ${nowIso})
        ON CONFLICT DO NOTHING
        RETURNING *`
  );

  if (!Array.isArray(consumedAttestations) || consumedAttestations.length === 0) {
    return {
      ok: false,
      code: 'ATTESTATION_REPLAYED',
      reason: 'ATTESTATION_JTI_ALREADY_USED',
      channel: ATTESTATION_REQUIRED_CHANNEL,
      message: 'This channel membership attestation has already been used.',
    };
  }

  // 7. Durable Handoff Nonce Consumption (`request_nonces` single-statement atomic insert)
  const nonceExpiresIso = new Date((tokenExpSec + 3600) * 1000).toISOString();
  const consumedNonces = await dbClient.all(
    sql`INSERT INTO request_nonces (scope, nonce, actor_key, expires_at, created_at)
        VALUES (${TRIAL_HANDOFF_NONCE_SCOPE}, ${attemptIdHex}, ${`${telegramId}:${fp160Hex}`}, ${nonceExpiresIso}, ${nowIso})
        ON CONFLICT DO NOTHING
        RETURNING *`
  );

  if (!Array.isArray(consumedNonces) || consumedNonces.length === 0) {
    return {
      ok: false,
      code: 'REQUEST_REPLAYED',
      message: 'This activation challenge has already been used.',
    };
  }

  // 8. Application-Level Referential Integrity & Pre-Check Before Creating `users` Row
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
      .onConflictDoNothing({ target: users.telegramId })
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

  const insertedTrials = await dbClient.all(
    sql`INSERT INTO trial_activations (
          activation_id,
          user_id,
          telegram_id,
          device_fingerprint,
          public_key_spki,
          status,
          trial_starts_at,
          trial_expires_at,
          created_at
        ) VALUES (
          ${activationId},
          ${user.id},
          ${telegramId},
          ${fp160Hex},
          ${null},
          ${'active'},
          ${trialStartsAtIso},
          ${trialExpiresAtIso},
          ${trialStartsAtIso}
        )
        ON CONFLICT DO NOTHING
        RETURNING *`
  );

  // Branch A: First-time Trial activation committed in `trial_activations`
  if (Array.isArray(insertedTrials) && insertedTrials.length === 1) {
    const rawCreated = insertedTrials[0];
    const created = {
      activationId: String(rawCreated.activationId ?? rawCreated.activation_id ?? activationId),
      trialStartsAt: String(
        rawCreated.trialStartsAt ?? rawCreated.trial_starts_at ?? trialStartsAtIso
      ),
      trialExpiresAt: String(
        rawCreated.trialExpiresAt ?? rawCreated.trial_expires_at ?? trialExpiresAtIso
      ),
    };

    try {
      // Register or update device binding in `devices`.
      // Even if the V8 isolate crashes immediately BEFORE or AFTER this `insert(devices)` statement,
      // the authoritative `trial_activations` row is already committed with immutable `trial_starts_at`
      // and `trial_expires_at`, so the user's next retry enters Case 3A below, repairs the `devices` row
      // via `onConflictDoNothing({ target: devices.deviceFingerprint })`, and recovers the exact same
      // receipt without extending expiry.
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
        .onConflictDoNothing({ target: devices.deviceFingerprint })
        .run();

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
        .onConflictDoNothing({ target: devices.deviceFingerprint })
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
