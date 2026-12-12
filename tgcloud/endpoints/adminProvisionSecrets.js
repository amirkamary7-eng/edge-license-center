/**
 * EDGE LICENSE CENTER by AMIRBTC (@EDGE_LicenceBot)
 * Owner-Authenticated Secret Provisioning Endpoint (`tgcloud/endpoints/adminProvisionSecrets.js`)
 * Phase 1.7.1 Step 1.2.4 — Candidate C1 Implementation
 *
 * Invoked exclusively from the @EDGE_LicenceBot Mini App via:
 *   1. `Telegram.WebApp.Serverless.call('adminProvisionSecrets', { action: 'issueChallenge' })`
 *   2. `Telegram.WebApp.Serverless.call('adminProvisionSecrets', { action: 'provisionSecrets', challenge, config })`
 *
 * Enforces all Phase 1.7.1 Step 1.2.4 mandatory security controls:
 * 1. Relies ONLY on officially documented Telegram Serverless capabilities:
 *    - Platform-verified `ctx.initData` (`ctx.initData.user.id`, `ctx.initData.auth_date`)
 *    - `Telegram.WebApp.Serverless.call`
 *    - `kv.get`, `kv.set`, and documented SQLite `sdk/db` operations (`select`, `insert`, `delete`, `returning`)
 *    - `EndpointError`
 * 2. Backend-only Owner Telegram ID verification:
 *    - Checks the caller's verified `ctx.initData.user.id` against the configured backend owner Telegram ID.
 *    - Never trusts client-supplied user IDs or frontend role claims.
 * 3. Strict `auth_date` freshness validation:
 *    - Rejects missing/non-integer `auth_date`, future-dated `auth_date` (`authDate > nowSec + 30`),
 *      and expired `auth_date` (`nowSec - authDate > 300`).
 * 4. One-time server-issued provisioning challenge (`admin_provision_challenge` scope in `request_nonces`):
 *    - Issued with 256 bits of CSPRNG entropy (64 lowercase hex characters) and a strict 120-second TTL.
 *    - Atomically consumed via single-statement `DELETE FROM request_nonces WHERE scope = ... AND nonce = ... RETURNING *`.
 *    - Guarantees that concurrent or replayed consumption attempts see 0 returned rows and are rejected (`CHALLENGE_INVALID_OR_REPLAYED`).
 * 5. Strict payload allowlist, payload size bounds (`<= 16 KB`), exact 32-byte (256-bit) HMAC key validation,
 *    and RSA-2048 (`modulusLength === 2048`) PKCS#8 private-key verification BEFORE touching `kv`.
 * 6. Write-only semantics:
 *    - Preserves previous valid configuration in `kv` if any validation fails.
 *    - Never returns, logs, or stores any secret material in responses, errors, or `audit_logs`.
 *    - Calls `clearTrialSecretsCache()` for same-isolate invalidation while preserving the 60-second
 *      bounded TTL (`TRIAL_SECRETS_CACHE_TTL_MS`) and 10-second cooldown refresh for multi-isolate deployments.
 */

import { EndpointError, db as defaultSdkDb, kv as defaultSdkKv } from 'sdk';
import { and, eq } from 'sdk/db';
import { ConfiguredBackendOwnerTelegramId } from '../lib/ownerConfig.js';
import {
  bytesToHex,
  constantTimeEqualAscii,
  normalizeSecretKeyBytes,
  validateAttestationPublicKeyMap,
} from '../lib/trialCrypto.js';
import { auditLogs, requestNonces } from '../schema.js';
import {
  TRIAL_SECRETS_CACHE_TTL_MS,
  TRIAL_SECRETS_KV_KEY,
  clearTrialSecretsCache,
} from './activateTrial.js';

export { ConfiguredBackendOwnerTelegramId };

export const ADMIN_OWNER_KV_KEY = 'config:owner_telegram_id';
export const ADMIN_CHALLENGE_SCOPE = 'admin_provision_challenge';
export const ADMIN_CHALLENGE_TTL_SECONDS = 120; // 2-minute one-time challenge window
export const ADMIN_AUTH_DATE_MAX_AGE_SECONDS = 300; // 5-minute Mini App initData freshness window
export const ADMIN_AUTH_DATE_MAX_FUTURE_SKEW_SECONDS = 30; // Max 30s future clock skew on auth_date
export const ADMIN_MAX_PAYLOAD_BYTES = 16_384; // 16 KB strict payload size ceiling
export const ADMIN_MAX_HMAC_KEY_SLOTS = 16; // Slots 0..15
export const ADMIN_MAX_RSA_PEM_CHARS = 4_096;

const TOP_LEVEL_ISSUE_KEYS = new Set(['action']);
const TOP_LEVEL_PROVISION_KEYS = new Set([
  'action',
  'challenge',
  'config',
  'expectedConfigVersion',
]);
const CONFIG_ALLOWED_KEYS = new Set([
  'handoffHmacKeys',
  'trialRsaPrivateKeyPem',
  'trialRsaKeyId',
  'attestationEd25519PublicKeys',
]);
const CHALLENGE_HEX_64_REGEX = /^[0-9a-f]{64}$/;
const RSA_KEY_ID_REGEX = /^[A-Za-z0-9_.-]{3,64}$/;

async function safeRecordAdminAudit(dbClient, entry) {
  try {
    await dbClient
      .insert(auditLogs)
      .values({
        actorType: entry.actorType ?? 'admin',
        actorId: String(entry.actorId ?? 'unknown'),
        action: entry.action,
        entityType: entry.entityType ?? 'trial_secrets_config',
        entityId: String(entry.entityId ?? TRIAL_SECRETS_KV_KEY),
        metadataJson: JSON.stringify(entry.metadata ?? {}),
        createdAt: entry.createdAt,
      })
      .run();
  } catch {
    // Non-fatal: audit log write must never mask an authoritative security rejection
  }
}

async function resolveExpectedOwnerTelegramId(kvClient) {
  if (
    typeof ConfiguredBackendOwnerTelegramId === 'string' &&
    /^\d{4,20}$/.test(ConfiguredBackendOwnerTelegramId.trim())
  ) {
    return ConfiguredBackendOwnerTelegramId.trim();
  }

  if (kvClient && typeof kvClient.get === 'function') {
    try {
      const storedOwner = await kvClient.get(ADMIN_OWNER_KV_KEY, { consistent: true });
      if (typeof storedOwner === 'string' || typeof storedOwner === 'number') {
        const candidate = String(storedOwner).trim();
        if (/^\d{4,20}$/.test(candidate)) {
          return candidate;
        }
      } else if (
        storedOwner &&
        typeof storedOwner === 'object' &&
        (typeof storedOwner.ownerTelegramId === 'string' ||
          typeof storedOwner.ownerTelegramId === 'number')
      ) {
        const candidate = String(storedOwner.ownerTelegramId).trim();
        if (/^\d{4,20}$/.test(candidate)) {
          return candidate;
        }
      }
    } catch {
      return null;
    }
  }

  return null;
}

function extractNonSensitiveConfigStatus(existingConfig) {
  if (existingConfig === null || existingConfig === undefined) {
    return {
      provisioned: false,
      configVersion: 0,
      activeHmacKids: [],
      trialRsaKeyId: null,
      activeAttestationKids: [],
      updatedAt: null,
      updatedByTelegramId: null,
    };
  }
  if (
    typeof existingConfig !== 'object' ||
    Array.isArray(existingConfig) ||
    !Number.isInteger(existingConfig.configVersion) ||
    existingConfig.configVersion < 1
  ) {
    throw new EndpointError('Existing KV configuration record has an invalid or corrupt configVersion.', {
      code: 'KV_CONFIG_VERSION_CORRUPT',
      reason: 'INVALID_EXISTING_CONFIG_VERSION',
    });
  }

  let activeHmacKids = [];
  if (typeof existingConfig.HANDOFF_HMAC_KEYS_JSON === 'string') {
    try {
      const parsedMap = JSON.parse(existingConfig.HANDOFF_HMAC_KEYS_JSON);
      if (parsedMap && typeof parsedMap === 'object' && !Array.isArray(parsedMap)) {
        activeHmacKids = Object.keys(parsedMap).sort((a, b) => Number(a) - Number(b));
      }
    } catch {
      activeHmacKids = [];
    }
  }

  let activeAttestationKids = [];
  if (typeof existingConfig.TRIAL_ATTESTATION_ED25519_PUBLIC_KEYS_JSON === 'string') {
    try {
      const parsedAttMap = JSON.parse(existingConfig.TRIAL_ATTESTATION_ED25519_PUBLIC_KEYS_JSON);
      if (parsedAttMap && typeof parsedAttMap === 'object' && !Array.isArray(parsedAttMap)) {
        activeAttestationKids = Object.keys(parsedAttMap).sort();
      }
    } catch {
      activeAttestationKids = [];
    }
  }

  return {
    provisioned: true,
    configVersion: existingConfig.configVersion,
    activeHmacKids,
    trialRsaKeyId:
      typeof existingConfig.TRIAL_RSA_KEY_ID === 'string' ? existingConfig.TRIAL_RSA_KEY_ID : null,
    activeAttestationKids,
    updatedAt: typeof existingConfig.updatedAt === 'string' ? existingConfig.updatedAt : null,
    updatedByTelegramId:
      typeof existingConfig.updatedByTelegramId === 'string'
        ? existingConfig.updatedByTelegramId
        : null,
  };
}

function pemToDerBytesStrict(pem) {
  const cleaned = String(pem ?? '')
    .replace(/-----BEGIN PRIVATE KEY-----/g, '')
    .replace(/-----END PRIVATE KEY-----/g, '')
    .replace(/\s+/g, '');
  if (!cleaned) {
    throw new Error('EMPTY_PKCS8_PEM');
  }
  const binary = atob(cleaned);
  const buffer = new ArrayBuffer(binary.length);
  const bytes = new Uint8Array(buffer);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

/**
 * Validates that a PEM string is a strict PKCS#8 RSA-2048 (`modulusLength === 2048`) private key
 * capable of signing a verification probe with `RSASSA-PKCS1-v1_5` / `SHA-256`.
 */
async function validateRsa2048Pkcs8PrivateKey(pem) {
  if (typeof pem !== 'string') {
    return { ok: false, reason: 'MISSING_TRIAL_RSA_PRIVATE_KEY' };
  }
  const trimmed = pem.trim();
  if (
    !trimmed.startsWith('-----BEGIN PRIVATE KEY-----') ||
    !trimmed.endsWith('-----END PRIVATE KEY-----')
  ) {
    return { ok: false, reason: 'INVALID_PKCS8_PEM_HEADER' };
  }
  if (trimmed.length > ADMIN_MAX_RSA_PEM_CHARS) {
    return { ok: false, reason: 'RSA_PEM_TOO_LARGE' };
  }

  try {
    const derBytes = pemToDerBytesStrict(trimmed);
    const cryptoKey = await crypto.subtle.importKey(
      'pkcs8',
      derBytes,
      { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
      false,
      ['sign']
    );

    const modulusLength = cryptoKey?.algorithm?.modulusLength;
    if (modulusLength !== 2048) {
      return { ok: false, reason: 'RSA_KEY_MUST_BE_2048_BITS' };
    }

    // Execute a test signature over a fixed non-secret probe to verify key usability
    const probe = new TextEncoder().encode('EDGE_TRIAL_PROVISION_KEY_CHECK_V1');
    const sig = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', cryptoKey, probe);
    if (!sig || sig.byteLength !== 256) {
      return { ok: false, reason: 'INVALID_RSA_2048_SIGNATURE_LENGTH' };
    }

    return { ok: true, normalizedPem: trimmed };
  } catch {
    return { ok: false, reason: 'INVALID_TRIAL_RSA_PRIVATE_KEY' };
  }
}

function validateAndNormalizeProvisionConfig(rawConfig) {
  if (!rawConfig || typeof rawConfig !== 'object' || Array.isArray(rawConfig)) {
    throw new EndpointError('Configuration object is required.', {
      code: 'INVALID_PAYLOAD_SCHEMA',
      reason: 'CONFIG_MUST_BE_OBJECT',
    });
  }

  const configKeys = Object.keys(rawConfig);
  if (configKeys.length === 0) {
    throw new EndpointError('Configuration object cannot be empty.', {
      code: 'INVALID_PAYLOAD_SCHEMA',
      reason: 'EMPTY_CONFIG_OBJECT',
    });
  }

  for (const k of configKeys) {
    if (!CONFIG_ALLOWED_KEYS.has(k)) {
      throw new EndpointError('Unexpected field in configuration object.', {
        code: 'UNEXPECTED_PAYLOAD_FIELD',
        field: k,
      });
    }
  }

  const rawHmacMap = rawConfig.handoffHmacKeys;
  if (!rawHmacMap || typeof rawHmacMap !== 'object' || Array.isArray(rawHmacMap)) {
    throw new EndpointError('handoffHmacKeys must be a plain object mapping key IDs (0..15) to 256-bit keys.', {
      code: 'INVALID_HANDOFF_HMAC_CONFIG',
      reason: 'MISSING_HANDOFF_KEY_MAP',
    });
  }

  const hmacEntries = Object.entries(rawHmacMap);
  if (hmacEntries.length === 0 || hmacEntries.length > ADMIN_MAX_HMAC_KEY_SLOTS) {
    throw new EndpointError('handoffHmacKeys must contain between 1 and 16 key slots.', {
      code: 'INVALID_HANDOFF_HMAC_CONFIG',
      reason: 'INVALID_HANDOFF_KEY_SLOT_COUNT',
    });
  }

  const normalizedHmacMap = {};
  for (const [kidStr, rawSecret] of hmacEntries) {
    if (!/^(?:[0-9]|1[0-5])$/.test(kidStr)) {
      throw new EndpointError('HMAC key ID slot must be an integer string in 0..15.', {
        code: 'INVALID_HANDOFF_HMAC_CONFIG',
        reason: 'INVALID_HANDOFF_KEY_ID_SLOT',
        slot: kidStr,
      });
    }
    if (typeof rawSecret !== 'string' || !rawSecret.trim()) {
      throw new EndpointError('HMAC secret must be a non-empty 256-bit string.', {
        code: 'INVALID_HANDOFF_HMAC_CONFIG',
        reason: 'INVALID_HANDOFF_HMAC_SECRET',
        slot: kidStr,
      });
    }
    try {
      const keyBytes = normalizeSecretKeyBytes(rawSecret);
      if (keyBytes.byteLength !== 32) {
        throw new Error('HANDOFF_KEY_MUST_BE_256_BITS');
      }
      // Store canonical 64-character lowercase hex representation (32 bytes / 256 bits)
      normalizedHmacMap[kidStr] = bytesToHex(keyBytes);
    } catch {
      throw new EndpointError('Each HMAC key must decode to exactly 32 bytes (256 bits).', {
        code: 'INVALID_HANDOFF_HMAC_CONFIG',
        reason: 'HANDOFF_KEY_MUST_BE_256_BITS',
        slot: kidStr,
      });
    }
  }

  const trialRsaKeyId =
    typeof rawConfig.trialRsaKeyId === 'string' ? rawConfig.trialRsaKeyId.trim() : '';
  if (!RSA_KEY_ID_REGEX.test(trialRsaKeyId)) {
    throw new EndpointError('trialRsaKeyId must be 3..64 characters matching [A-Za-z0-9_.-].', {
      code: 'INVALID_TRIAL_RSA_KEY_ID',
      reason: 'INVALID_RSA_KEY_ID_FORMAT',
    });
  }

  return {
    normalizedHmacMap,
    activeHmacKids: Object.keys(normalizedHmacMap).sort((a, b) => Number(a) - Number(b)),
    trialRsaKeyId,
    rawRsaPem: rawConfig.trialRsaPrivateKeyPem,
    rawAttestationPublicKeys: rawConfig.attestationEd25519PublicKeys,
  };
}

export default async function adminProvisionSecrets(input = {}, ctx = {}) {
  const dbClient = defaultSdkDb;
  const kvClient = defaultSdkKv;
  const nowMs = Date.now();
  const nowSec = Math.floor(nowMs / 1000);
  const nowIso = new Date(nowSec * 1000).toISOString();

  // 1. Verify platform-authenticated Mini App initData (`ctx.initData`)
  const initData = ctx?.initData;
  const tgUser = initData?.user;
  if (
    !initData ||
    typeof initData !== 'object' ||
    !tgUser ||
    (typeof tgUser.id !== 'number' && typeof tgUser.id !== 'string') ||
    !String(tgUser.id).trim()
  ) {
    throw new EndpointError('Telegram Mini App authentication (initData) is required.', {
      code: 'USER_AUTHENTICATION_REQUIRED',
      reason: 'MISSING_INIT_DATA_USER',
    });
  }

  const callerTelegramId = String(tgUser.id).trim();
  if (!/^\d{1,20}$/.test(callerTelegramId)) {
    throw new EndpointError('Invalid Telegram user ID in initData.', {
      code: 'USER_AUTHENTICATION_REQUIRED',
      reason: 'INVALID_TELEGRAM_USER_ID',
    });
  }

  // 2. Strict `auth_date` freshness & future-timestamp validation
  const rawAuthDate = initData.auth_date;
  const authDateSec =
    typeof rawAuthDate === 'number'
      ? rawAuthDate
      : typeof rawAuthDate === 'string' && /^\d+$/.test(rawAuthDate.trim())
        ? Number(rawAuthDate.trim())
        : Number.NaN;

  if (!Number.isInteger(authDateSec) || authDateSec <= 0) {
    await safeRecordAdminAudit(dbClient, {
      actorId: callerTelegramId,
      action: 'ADMIN_PROVISION_REJECTED_INVALID_AUTH_DATE',
      metadata: { reason: 'MISSING_OR_MALFORMED_AUTH_DATE' },
      createdAt: nowIso,
    });
    throw new EndpointError('Mini App initData.auth_date is missing or invalid.', {
      code: 'AUTH_DATE_INVALID',
      reason: 'MISSING_OR_MALFORMED_AUTH_DATE',
    });
  }

  if (authDateSec > nowSec + ADMIN_AUTH_DATE_MAX_FUTURE_SKEW_SECONDS) {
    await safeRecordAdminAudit(dbClient, {
      actorId: callerTelegramId,
      action: 'ADMIN_PROVISION_REJECTED_FUTURE_AUTH_DATE',
      metadata: { authDateSec, nowSec },
      createdAt: nowIso,
    });
    throw new EndpointError('Mini App initData.auth_date is in the future.', {
      code: 'AUTH_DATE_FUTURE',
      reason: 'AUTH_DATE_IN_FUTURE',
    });
  }

  if (nowSec - authDateSec > ADMIN_AUTH_DATE_MAX_AGE_SECONDS) {
    await safeRecordAdminAudit(dbClient, {
      actorId: callerTelegramId,
      action: 'ADMIN_PROVISION_REJECTED_EXPIRED_AUTH_DATE',
      metadata: { authDateSec, nowSec, maxAgeSeconds: ADMIN_AUTH_DATE_MAX_AGE_SECONDS },
      createdAt: nowIso,
    });
    throw new EndpointError('Mini App session (auth_date) has expired; reopen the Mini App.', {
      code: 'AUTH_DATE_EXPIRED',
      reason: 'INIT_DATA_SESSION_EXPIRED',
    });
  }

  // 3. Backend-only Owner Telegram ID verification
  const expectedOwnerTelegramId = await resolveExpectedOwnerTelegramId(kvClient);
  if (!expectedOwnerTelegramId) {
    await safeRecordAdminAudit(dbClient, {
      actorId: callerTelegramId,
      action: 'ADMIN_PROVISION_ABORTED_OWNER_UNCONFIGURED',
      metadata: { reason: 'OWNER_TELEGRAM_ID_NOT_CONFIGURED' },
      createdAt: nowIso,
    });
    throw new EndpointError('Owner Telegram ID is not configured on the backend.', {
      code: 'SERVER_UNAVAILABLE',
      reason: 'OWNER_TELEGRAM_ID_NOT_CONFIGURED',
    });
  }

  if (!constantTimeEqualAscii(callerTelegramId, expectedOwnerTelegramId)) {
    await safeRecordAdminAudit(dbClient, {
      actorId: callerTelegramId,
      action: 'ADMIN_PROVISION_REJECTED_NON_OWNER',
      metadata: { callerTelegramId },
      createdAt: nowIso,
    });
    throw new EndpointError('Forbidden: owner authorization required.', {
      code: 'FORBIDDEN_NOT_OWNER',
      reason: 'CALLER_IS_NOT_OWNER',
    });
  }

  // 4. Payload structure & size limit enforcement (`<= 16 KB`)
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new EndpointError('Input payload must be a plain JSON object.', {
      code: 'INVALID_PAYLOAD_SCHEMA',
      reason: 'INPUT_NOT_OBJECT',
    });
  }

  let serializedInputLength = 0;
  try {
    serializedInputLength = new TextEncoder().encode(JSON.stringify(input)).byteLength;
  } catch {
    throw new EndpointError('Input payload cannot be serialized.', {
      code: 'INVALID_PAYLOAD_SCHEMA',
      reason: 'UNSERIALIZABLE_INPUT',
    });
  }

  if (serializedInputLength > ADMIN_MAX_PAYLOAD_BYTES) {
    await safeRecordAdminAudit(dbClient, {
      actorId: callerTelegramId,
      action: 'ADMIN_PROVISION_REJECTED_OVERSIZED_PAYLOAD',
      metadata: { byteLength: serializedInputLength, maxBytes: ADMIN_MAX_PAYLOAD_BYTES },
      createdAt: nowIso,
    });
    throw new EndpointError('Input payload exceeds maximum allowed size (16 KB).', {
      code: 'PAYLOAD_TOO_LARGE',
      reason: 'MAX_PAYLOAD_BYTES_EXCEEDED',
    });
  }

  const action = input.action;
  if (action !== 'issueChallenge' && action !== 'provisionSecrets') {
    throw new EndpointError('Unsupported action; expected "issueChallenge" or "provisionSecrets".', {
      code: 'INVALID_ACTION',
      reason: 'UNSUPPORTED_ADMIN_ACTION',
    });
  }

  if (!kvClient || typeof kvClient.get !== 'function' || typeof kvClient.set !== 'function') {
    throw new EndpointError('Persistent KV store is unavailable.', {
      code: 'SERVER_UNAVAILABLE',
      reason: 'KV_CLIENT_MISSING',
    });
  }

  // ============================================================================
  // Action 1: Issue a One-Time Owner-Bound Provisioning Challenge (120s TTL)
  //           + Return Non-Sensitive Current KV Status for Crash Recovery Detection
  // ============================================================================
  if (action === 'issueChallenge') {
    for (const k of Object.keys(input)) {
      if (!TOP_LEVEL_ISSUE_KEYS.has(k)) {
        throw new EndpointError('Unexpected field in issueChallenge request.', {
          code: 'UNEXPECTED_PAYLOAD_FIELD',
          field: k,
        });
      }
    }

    let existingConfigForStatus = null;
    try {
      existingConfigForStatus = await kvClient.get(TRIAL_SECRETS_KV_KEY, { consistent: true });
    } catch {
      throw new EndpointError('Failed to inspect existing KV configuration status.', {
        code: 'KV_UNAVAILABLE',
        reason: 'KV_READ_FAILED',
      });
    }
    const currentConfigStatus = extractNonSensitiveConfigStatus(existingConfigForStatus);

    const challengeBytes = new Uint8Array(new ArrayBuffer(32));
    crypto.getRandomValues(challengeBytes);
    const challengeHex = bytesToHex(challengeBytes);
    const expiresAtSec = nowSec + ADMIN_CHALLENGE_TTL_SECONDS;
    const expiresAtIso = new Date(expiresAtSec * 1000).toISOString();

    await dbClient
      .insert(requestNonces)
      .values({
        scope: ADMIN_CHALLENGE_SCOPE,
        nonce: challengeHex,
        actorKey: callerTelegramId,
        expiresAt: expiresAtIso,
        createdAt: nowIso,
      })
      .run();

    await safeRecordAdminAudit(dbClient, {
      actorId: callerTelegramId,
      action: 'ADMIN_PROVISION_CHALLENGE_ISSUED',
      entityType: 'request_nonce',
      entityId: challengeHex.slice(0, 16),
      metadata: {
        ownerTelegramId: callerTelegramId,
        expiresAt: expiresAtIso,
        ttlSeconds: ADMIN_CHALLENGE_TTL_SECONDS,
        currentConfigVersion: currentConfigStatus.configVersion,
      },
      createdAt: nowIso,
    });

    return {
      ok: true,
      action: 'issueChallenge',
      challenge: challengeHex,
      expiresAt: expiresAtIso,
      ttlSeconds: ADMIN_CHALLENGE_TTL_SECONDS,
      currentConfigStatus,
    };
  }

  // ============================================================================
  // Action 2: Validate Configuration, Consume One-Time Challenge Atomically & Write KV
  // ============================================================================
  for (const k of Object.keys(input)) {
    if (!TOP_LEVEL_PROVISION_KEYS.has(k)) {
      throw new EndpointError('Unexpected top-level field in provisionSecrets request.', {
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

  const challenge = typeof input.challenge === 'string' ? input.challenge.trim().toLowerCase() : '';
  if (!CHALLENGE_HEX_64_REGEX.test(challenge)) {
    await safeRecordAdminAudit(dbClient, {
      actorId: callerTelegramId,
      action: 'ADMIN_PROVISION_REJECTED_INVALID_CHALLENGE',
      metadata: { reason: 'MALFORMED_CHALLENGE_FORMAT' },
      createdAt: nowIso,
    });
    throw new EndpointError('One-time provisioning challenge must be a 64-character lowercase hex string.', {
      code: 'CHALLENGE_INVALID',
      reason: 'MALFORMED_CHALLENGE_FORMAT',
    });
  }

  // 5. Complete Cryptographic Validation of `input.config` BEFORE consuming the challenge or touching `kv`
  //    This guarantees that invalid configuration payloads never overwrite or corrupt the previous valid KV state.
  const { normalizedHmacMap, activeHmacKids, trialRsaKeyId, rawRsaPem, rawAttestationPublicKeys } =
    validateAndNormalizeProvisionConfig(input.config);

  const rsaCheck = await validateRsa2048Pkcs8PrivateKey(rawRsaPem);
  if (!rsaCheck.ok) {
    await safeRecordAdminAudit(dbClient, {
      actorId: callerTelegramId,
      action: 'ADMIN_PROVISION_REJECTED_INVALID_RSA_KEY',
      metadata: { reason: rsaCheck.reason, trialRsaKeyId },
      createdAt: nowIso,
    });
    throw new EndpointError('RSA-2048 PKCS#8 private key validation failed.', {
      code: 'INVALID_TRIAL_RSA_PRIVATE_KEY',
      reason: rsaCheck.reason,
    });
  }

  let normalizedAttestationPublicKeyMap = null;
  if (rawAttestationPublicKeys !== undefined) {
    const attCheck = await validateAttestationPublicKeyMap(rawAttestationPublicKeys);
    if (!attCheck.ok) {
      await safeRecordAdminAudit(dbClient, {
        actorId: callerTelegramId,
        action: 'ADMIN_PROVISION_REJECTED_INVALID_ATTESTATION_PUBLIC_KEY',
        metadata: { reason: attCheck.reason },
        createdAt: nowIso,
      });
      throw new EndpointError('Ed25519 attestation SPKI public key validation failed.', {
        code: 'INVALID_ATTESTATION_PUBLIC_KEYS',
        reason: attCheck.reason,
      });
    }
    normalizedAttestationPublicKeyMap = attCheck.normalizedMap;
  }

  // 6. Atomic Single-Statement One-Time Challenge Consumption (`DELETE ... RETURNING *`)
  //    Because SQLite executes `DELETE FROM request_nonces WHERE ... RETURNING *` atomically,
  //    if 10 concurrent requests present the exact same challenge token, strictly ONE receives
  //    the deleted row and the other 9 receive `[]` and are rejected with `CHALLENGE_INVALID_OR_REPLAYED`.
  const consumedChallenges = await dbClient
    .delete(requestNonces)
    .where(
      and(
        eq(requestNonces.scope, ADMIN_CHALLENGE_SCOPE),
        eq(requestNonces.nonce, challenge),
        eq(requestNonces.actorKey, callerTelegramId)
      )
    )
    .returning();

  if (!Array.isArray(consumedChallenges) || consumedChallenges.length !== 1) {
    await safeRecordAdminAudit(dbClient, {
      actorId: callerTelegramId,
      action: 'ADMIN_PROVISION_REJECTED_CHALLENGE_REPLAY_OR_MISSING',
      entityType: 'request_nonce',
      entityId: challenge.slice(0, 16),
      metadata: { reason: 'CHALLENGE_NOT_FOUND_OR_ALREADY_CONSUMED' },
      createdAt: nowIso,
    });
    throw new EndpointError('Provisioning challenge is invalid, already used, or not issued for this owner.', {
      code: 'CHALLENGE_INVALID_OR_REPLAYED',
      reason: 'CHALLENGE_NOT_FOUND_OR_ALREADY_CONSUMED',
    });
  }

  const consumedRow = consumedChallenges[0];
  const challengeExpiresSec = Math.floor(Date.parse(consumedRow.expiresAt) / 1000);
  if (!Number.isFinite(challengeExpiresSec) || nowSec > challengeExpiresSec) {
    await safeRecordAdminAudit(dbClient, {
      actorId: callerTelegramId,
      action: 'ADMIN_PROVISION_REJECTED_CHALLENGE_EXPIRED',
      entityType: 'request_nonce',
      entityId: challenge.slice(0, 16),
      metadata: { expiresAt: consumedRow.expiresAt, nowIso },
      createdAt: nowIso,
    });
    throw new EndpointError('Provisioning challenge has expired; request a new challenge.', {
      code: 'CHALLENGE_EXPIRED',
      reason: 'PROVISIONING_CHALLENGE_EXPIRED',
    });
  }

  // 7. Read current KV configuration version (if any), enforce strict version monotonicity
  //    (never silently rolling back `configVersion` to 1 if an existing record is corrupt),
  //    and perform an atomic Compare-And-Swap (`kv.compareAndSwap`) write to `kv`.
  let existingConfig = null;
  try {
    existingConfig = await kvClient.get(TRIAL_SECRETS_KV_KEY, { consistent: true });
  } catch {
    throw new EndpointError('Failed to inspect existing KV configuration version.', {
      code: 'KV_UNAVAILABLE',
      reason: 'KV_READ_FAILED',
    });
  }

  const existingStatus = extractNonSensitiveConfigStatus(existingConfig);
  if (
    input.expectedConfigVersion !== undefined &&
    existingStatus.configVersion !== input.expectedConfigVersion
  ) {
    await safeRecordAdminAudit(dbClient, {
      actorId: callerTelegramId,
      action: 'ADMIN_PROVISION_REJECTED_VERSION_MISMATCH',
      metadata: {
        expectedConfigVersion: input.expectedConfigVersion,
        actualConfigVersion: existingStatus.configVersion,
      },
      createdAt: nowIso,
    });
    throw new EndpointError('KV configuration version does not match expectedConfigVersion.', {
      code: 'CONFIG_VERSION_MISMATCH',
      reason: 'EXPECTED_CONFIG_VERSION_MISMATCH',
      actualConfigVersion: existingStatus.configVersion,
    });
  }

  const nextConfigVersion = existingStatus.configVersion + 1;

  // Preserve previously configured Ed25519 attestation public keys during HMAC/RSA-only rotations
  // unless a new attestation public key map was explicitly supplied.
  let finalAttestationKeysJson;
  let activeAttestationKids = [];
  if (normalizedAttestationPublicKeyMap) {
    finalAttestationKeysJson = JSON.stringify(normalizedAttestationPublicKeyMap);
    activeAttestationKids = Object.keys(normalizedAttestationPublicKeyMap).sort();
  } else if (typeof existingConfig?.TRIAL_ATTESTATION_ED25519_PUBLIC_KEYS_JSON === 'string') {
    finalAttestationKeysJson = existingConfig.TRIAL_ATTESTATION_ED25519_PUBLIC_KEYS_JSON;
    activeAttestationKids = existingStatus.activeAttestationKids;
  }

  const kvRecordToPersist = {
    HANDOFF_HMAC_KEYS_JSON: JSON.stringify(normalizedHmacMap),
    TRIAL_RSA_PRIVATE_KEY_PEM: rsaCheck.normalizedPem,
    TRIAL_RSA_KEY_ID: trialRsaKeyId,
    ...(finalAttestationKeysJson
      ? { TRIAL_ATTESTATION_ED25519_PUBLIC_KEYS_JSON: finalAttestationKeysJson }
      : {}),
    configVersion: nextConfigVersion,
    updatedAt: nowIso,
    updatedByTelegramId: callerTelegramId,
  };

  let casConflictDetected = false;
  try {
    if (typeof kvClient.compareAndSwap === 'function') {
      const casRes = await kvClient.compareAndSwap(
        TRIAL_SECRETS_KV_KEY,
        existingConfig ?? null,
        kvRecordToPersist
      );
      if (!casRes || casRes.ok !== true) {
        casConflictDetected = true;
        throw new Error('KV_CAS_CONFLICT');
      }
    } else {
      const written = await kvClient.set(TRIAL_SECRETS_KV_KEY, kvRecordToPersist);
      if (!written) {
        throw new Error('KV_SET_RETURNED_FALSE');
      }
    }
  } catch {
    await safeRecordAdminAudit(dbClient, {
      actorId: callerTelegramId,
      action: casConflictDetected
        ? 'ADMIN_PROVISION_KV_CAS_CONFLICT'
        : 'ADMIN_PROVISION_KV_WRITE_FAILED',
      metadata: {
        ownerTelegramId: callerTelegramId,
        activeHmacKids,
        trialRsaKeyId,
        activeAttestationKids,
        attemptedConfigVersion: nextConfigVersion,
        timestamp: nowIso,
        result: casConflictDetected ? 'FAILED_KV_CAS_CONFLICT' : 'FAILED_KV_WRITE',
      },
      createdAt: nowIso,
    });
    if (casConflictDetected) {
      throw new EndpointError('Concurrent KV modification detected; configuration version was not overwritten.', {
        code: 'KV_CONCURRENT_MODIFICATION',
        reason: 'KV_COMPARE_AND_SWAP_CONFLICT',
      });
    }
    throw new EndpointError('Failed to write cryptographic configuration to persistent KV.', {
      code: 'KV_WRITE_FAILED',
      reason: 'KV_PERSISTENCE_ERROR',
    });
  }

  // 8. Invalidate in-memory isolate cache (clears warm cache if sharing the same V8 isolate;
  //    other active isolates automatically converge within <= 60s via TRIAL_SECRETS_CACHE_TTL_MS
  //    or immediately upon encountering a newly rotated HMAC or Ed25519 attestation `kid`).
  clearTrialSecretsCache();

  // 9. Record strictly non-sensitive audit metadata in SQLite `audit_logs`
  await safeRecordAdminAudit(dbClient, {
    actorType: 'admin',
    actorId: callerTelegramId,
    action: 'TRIAL_SIGNING_CONFIG_PROVISIONED',
    entityType: 'trial_secrets_config',
    entityId: `${TRIAL_SECRETS_KV_KEY}:v${nextConfigVersion}`,
    metadata: {
      ownerTelegramId: callerTelegramId,
      activeHmacKids,
      trialRsaKeyId,
      activeAttestationKids,
      configVersion: nextConfigVersion,
      timestamp: nowIso,
      result: 'SUCCESS',
    },
    createdAt: nowIso,
  });

  return {
    ok: true,
    action: 'provisionSecrets',
    ownerTelegramId: callerTelegramId,
    activeHmacKids,
    trialRsaKeyId,
    activeAttestationKids,
    configVersion: nextConfigVersion,
    updatedAt: nowIso,
    cacheInvalidation: {
      sameIsolateCleared: true,
      crossIsolateMaxTtlMs: TRIAL_SECRETS_CACHE_TTL_MS,
      newHmacKidImmediateRefresh: true,
    },
  };
}
