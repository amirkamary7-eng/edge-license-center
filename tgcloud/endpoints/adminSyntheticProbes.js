/**
 * EDGE LICENSE CENTER by AMIRBTC (@EDGE_LicenceBot)
 * Owner-Authenticated Synthetic Cloud Probes Endpoint (`tgcloud/endpoints/adminSyntheticProbes.js`)
 * Phase 1.8.5.1.23.7 — Hardened Security, Exact Challenge Scope Binding & Reliability
 *
 * Security & Isolation Guarantees:
 * A. Strict Authentication Isolation:
 *    - Authenticates strictly via platform-verified `ctx.initData.user.id` and `ctx.initData.auth_date`
 *      (`<= 300s` age, `<= 30s` future clock skew).
 *    - Compares owner identity in constant time ONLY against immutable
 *      `ConfiguredBackendOwnerTelegramId` (`tgcloud/lib/ownerConfig.js`). No KV fallback.
 *    - Unauthenticated, expired, malformed, or non-owner requests fail BEFORE any DB or KV access.
 *    - Never imports or touches production tables (`users`, `devices`, `trial_activations`,
 *      `request_nonces`, `audit_logs`), production KV keys (`secrets:*`, `config:*`),
 *      or Telegram messaging APIs.
 * B. Exact Owner-Bound Single-Use & Batch Challenges:
 *    - Stored exclusively in synthetic table `stg_probe_control`.
 *    - Single-use challenges: 256-bit CSPRNG, TTL <= 120s, bound to
 *      `(ownerTelegramId, runId, probe, targetAction, targetProbeAction)`, consumed atomically via
 *      `DELETE ... RETURNING *`. Mismatched requests NEVER consume a valid challenge.
 *    - Batch challenges: 256-bit CSPRNG, max 20 uses, TTL <= 60s, bound to
 *      `(ownerTelegramId, runId, probe, 'runConcurrentStep', targetProbeAction)`.
 *      Validates `workerSlot < maxUses` and atomically claims the unique `worker_slot` BEFORE
 *      decrementing `uses_remaining`, guaranteeing duplicate or invalid slots NEVER burn capacity.
 *    - Expired `challenge`, `batch_challenge`, and `worker_slot` rows are safely purged.
 * C. Dependency Propagation & Bounded Aggregates:
 *    - Propagates injected `{ db, kv, tasks }` cleanly into every dispatched probe module (outbound fetch disabled).
 *    - Replaces unbounded full-table count scans with bounded `SELECT COUNT(*)` SQL aggregates.
 */

import { EndpointError, db as defaultSdkDb, kv as defaultSdkKv } from 'sdk';
import { and, eq, sql } from 'sdk/db';
import { ConfiguredBackendOwnerTelegramId } from '../lib/ownerConfig.js';
import { bytesToHex, constantTimeEqualAscii } from '../lib/trialCrypto.js';
import {
  stgBackupAuto,
  stgBackupChildren,
  stgBackupParents,
  stgP5Fences,
  stgP5Orders,
  stgP5Soas,
  stgP5Subs,
  stgP5Users,
  stgProbeCas,
  stgProbeControl,
  stgProbeEvents,
} from '../schema.js';
import {
  SYNTHETIC_PROBE_TABLE_NAMES,
  SYNTHETIC_SCHEMA_VERSION,
} from '../lib/schemaMetadata.js';
import {
  ISOLATE_INSTANCE_ID,
  PROBE_SUITE_VERSION,
  SDK_COMPATIBILITY_MANIFEST,
  assertSyntheticRunId,
  deleteSyntheticKvKey,
  isKvNotFoundError,
  isKvRateLimitedError,
  nowClock,
  serializeSafeError,
  sha256Hex,
} from '../lib/probes/stagingGuard.js';
import { runProbeP1 } from '../lib/probes/probeP1Transactions.js';
import { runProbeP2 } from '../lib/probes/probeP2CasConcurrency.js';
import { runProbeP3 } from '../lib/probes/probeP3PartialUnique.js';
import { runProbeP4 } from '../lib/probes/probeP4UpsertReturning.js';
import { runProbeP5 } from '../lib/probes/probeP5FencingPolicies.js';
import { runProbeP6 } from '../lib/probes/probeP6RuntimeCryptoCron.js';
import { runProbeBackup } from '../lib/probes/probeBackupExportDesign.js';

export const PROBE_AUTH_MAX_AGE_SECONDS = 300;
export const PROBE_AUTH_MAX_FUTURE_SKEW_SECONDS = 30;
export const PROBE_MAX_PAYLOAD_BYTES = 16_384;
export const PROBE_MAX_SUMMARY_BYTES = 8_192;
export const SINGLE_CHALLENGE_MAX_TTL_SECONDS = 120;
export const BATCH_CHALLENGE_MAX_TTL_SECONDS = 60;
export const BATCH_CHALLENGE_MAX_USES = 20;

const CHALLENGE_HEX_PATTERN = /^[0-9a-f]{64}$/;
const TELEGRAM_ID_PATTERN = /^\d{1,20}$/;

const KIND_CHALLENGE = 'challenge';
const KIND_BATCH_CHALLENGE = 'batch_challenge';
const KIND_WORKER_SLOT = 'worker_slot';
const KIND_RUN_SUMMARY = 'run_summary';

const ALLOWED_TOP_LEVEL_ACTIONS = new Set([
  'status',
  'readRun',
  'verify',
  'issueChallenge',
  'issueBatchChallenge',
  'seed',
  'runStep',
  'runConcurrentStep',
  'backup_seed',
  'export_step',
  'verify_archive',
  'restore_step',
  'verify_integrity',
  'cleanup',
]);

const ALLOWED_PROBES = new Set(['P1', 'P2', 'P3', 'P4', 'P5', 'P6', 'BACKUP', 'ALL']);

const SINGLE_MUTATING_ACTIONS = new Set([
  'seed',
  'runStep',
  'backup_seed',
  'export_step',
  'verify_archive',
  'restore_step',
  'verify_integrity',
  'cleanup',
]);

const ALLOWED_KEYS_BY_ACTION = Object.freeze({
  status: new Set(['action', 'runId']),
  readRun: new Set(['action', 'runId']),
  verify: new Set(['action', 'runId', 'probe', 'probeAction', 'params']),
  issueChallenge: new Set([
    'action',
    'runId',
    'probe',
    'targetAction',
    'targetProbeAction',
    'ttlSeconds',
  ]),
  issueBatchChallenge: new Set([
    'action',
    'runId',
    'probe',
    'targetAction',
    'targetProbeAction',
    'maxUses',
    'ttlSeconds',
  ]),
  seed: new Set(['action', 'runId', 'probe', 'probeAction', 'challenge', 'params']),
  runStep: new Set(['action', 'runId', 'probe', 'probeAction', 'challenge', 'params']),
  runConcurrentStep: new Set([
    'action',
    'runId',
    'probe',
    'probeAction',
    'challenge',
    'workerSlot',
    'workerId',
    'params',
  ]),
  backup_seed: new Set(['action', 'runId', 'probe', 'challenge', 'params']),
  export_step: new Set(['action', 'runId', 'probe', 'challenge', 'params']),
  verify_archive: new Set(['action', 'runId', 'probe', 'challenge', 'params']),
  restore_step: new Set(['action', 'runId', 'probe', 'challenge', 'params']),
  verify_integrity: new Set(['action', 'runId', 'probe', 'challenge', 'params']),
  cleanup: new Set(['action', 'runId', 'probe', 'challenge']),
});

const SYNTHETIC_TABLE_OBJECTS = Object.freeze([
  ['stg_probe_control', stgProbeControl],
  ['stg_probe_events', stgProbeEvents],
  ['stg_probe_cas', stgProbeCas],
  ['stg_p5_users', stgP5Users],
  ['stg_p5_subs', stgP5Subs],
  ['stg_p5_orders', stgP5Orders],
  ['stg_p5_soas', stgP5Soas],
  ['stg_p5_fences', stgP5Fences],
  ['stg_backup_parents', stgBackupParents],
  ['stg_backup_children', stgBackupChildren],
  ['stg_backup_auto', stgBackupAuto],
]);

const READ_ONLY_VERIFY_ACTIONS = Object.freeze({
  P1: new Set(['verify_persistence']),
  P2: new Set(['verify']),
  P3: new Set(['verify_index']),
  P6: new Set(['p6d_verify', 'p6d_verify_async_task', 'p6e_verify']),
});

const SEED_ACTIONS = Object.freeze({
  P2: 'seed',
  P5: 'race_seed',
  P6: 'p6e_seed_hot',
});

const CONCURRENT_STEP_ACTIONS = Object.freeze({
  P2: new Set(['attempt']),
  P5: new Set([
    'race_admin_lock',
    'race_renewal',
    'race_ban_user',
    'race_settle_order',
    'race_worker_claim',
  ]),
  P6: new Set(['p6e_write', 'p6e_hot_update']),
});

const RUN_STEP_ACTIONS = Object.freeze({
  P1: new Set(['run']),
  P2: new Set(['negative_checks']),
  P3: new Set(['run']),
  P4: new Set(['run', 'nonce_claim', 'lease_claim']),
  P5: new Set(['run']),
  P6: new Set([
    'p6b_rsa2048',
    'p6c_ed25519',
    'p6d_arm_cron',
    'p6d_disarm_cron',
    'p6d_enqueue_async_task',
    'p6f_ceilings',
  ]),
  BACKUP: new Set(['tamper_tests', 'key_rotation_test', 'unknown_table_check']),
});

const DISABLED_SECURITY_PROBE_ACTIONS = new Set(['p6a_polygon_rpc']);

const BACKUP_DIRECT_ACTIONS = new Set([
  'backup_seed',
  'export_step',
  'verify_archive',
  'restore_step',
  'verify_integrity',
]);

function makeError(code, status, message, extra = {}) {
  return new EndpointError(code, {
    code,
    status,
    message,
    ...extra,
  });
}

function isRateLimitedProbeResult(result) {
  return (
    result?.errorKind === 'RATE_LIMITED' ||
    isKvRateLimitedError(result?.error) ||
    String(result?.error?.code || '').toUpperCase() === 'RATE_LIMITED'
  );
}

function throwIncompleteCleanupError({ runId, probe, cleanedProbes, failedResult, fallbackPrefix }) {
  const rateLimited = isRateLimitedProbeResult(failedResult);
  const errorCode = rateLimited ? 'CLEANUP_INCOMPLETE_RATE_LIMITED' : 'CLEANUP_INCOMPLETE_KV_ERROR';
  const httpStatus = rateLimited ? 429 : 503;
  const fallbackMessage = rateLimited
    ? `${fallbackPrefix} was rate-limited and remains incomplete.`
    : `${fallbackPrefix} encountered a KV error and remains incomplete.`;
  throw makeError(errorCode, httpStatus, failedResult?.error?.message || fallbackMessage, {
    runId,
    probe,
    cleaned: false,
    cleanedProbes,
  });
}

function makeP6aDisabledError() {
  return makeError(
    'P6A_OUTBOUND_FETCH_DISABLED',
    403,
    'P6A outbound fetch is disabled because sdk/fetch follows redirects automatically without a documented pre-request redirect-prevention control.',
    {
      probe: 'P6A',
      action: 'p6a_polygon_rpc',
      passed: false,
      status: 'DISABLED_SECURITY_BLOCK',
      httpStatus: 403,
      error: 'P6A_OUTBOUND_FETCH_DISABLED',
      cloudCompatible: false,
    }
  );
}

function isPlainObject(val) {
  if (!val || typeof val !== 'object' || Array.isArray(val)) return false;
  const proto = Object.getPrototypeOf(val);
  return proto === Object.prototype || proto === null;
}

/**
 * Design Correction A:
 * Authenticate caller strictly using platform-verified `ctx.initData` and immutable
 * `ConfiguredBackendOwnerTelegramId`. Runs BEFORE any DB or KV access.
 */
function authenticateOwnerOrThrow(ctx, nowSec) {
  const configuredOwnerId = String(ConfiguredBackendOwnerTelegramId || '').trim();
  if (!TELEGRAM_ID_PATTERN.test(configuredOwnerId)) {
    throw makeError(
      'OWNER_CONFIG_INVALID',
      500,
      'Immutable backend owner configuration is invalid.'
    );
  }

  const initData = ctx?.initData;
  if (!initData || typeof initData !== 'object') {
    throw makeError(
      'UNAUTHORIZED_INIT_DATA',
      401,
      'Platform-verified Telegram initData is required.'
    );
  }

  const rawUserId = initData.user?.id;
  const callerId =
    typeof rawUserId === 'number' && Number.isSafeInteger(rawUserId) && rawUserId > 0
      ? String(rawUserId)
      : typeof rawUserId === 'string' && TELEGRAM_ID_PATTERN.test(rawUserId.trim())
        ? rawUserId.trim()
        : null;

  if (!callerId) {
    throw makeError(
      'UNAUTHORIZED_USER_IDENTITY',
      401,
      'Valid platform-verified Telegram user identity is required.'
    );
  }

  const rawAuthDate = initData.auth_date;
  const authDate =
    typeof rawAuthDate === 'number'
      ? rawAuthDate
      : typeof rawAuthDate === 'string' && /^\d+$/.test(rawAuthDate.trim())
        ? Number(rawAuthDate.trim())
        : NaN;

  if (!Number.isSafeInteger(authDate) || authDate <= 0) {
    throw makeError('AUTH_DATE_INVALID', 401, 'Valid platform auth_date is required.');
  }

  if (authDate > nowSec + PROBE_AUTH_MAX_FUTURE_SKEW_SECONDS) {
    throw makeError(
      'AUTH_DATE_FUTURE_SKEW',
      401,
      'Telegram initData auth_date exceeds allowed future clock skew.'
    );
  }

  if (nowSec - authDate > PROBE_AUTH_MAX_AGE_SECONDS) {
    throw makeError(
      'AUTH_DATE_EXPIRED',
      401,
      'Telegram initData auth_date has expired (max 300 seconds).'
    );
  }

  if (!constantTimeEqualAscii(callerId, configuredOwnerId)) {
    throw makeError(
      'FORBIDDEN_OWNER_ONLY',
      403,
      'Owner authorization required for synthetic probe operations.'
    );
  }

  return {
    ownerTelegramId: callerId,
    authDate,
  };
}

function validatePayloadEnvelope(rawPayload) {
  if (!isPlainObject(rawPayload)) {
    throw makeError('INVALID_PAYLOAD', 400, 'Request payload must be a plain JSON object.');
  }
  let serialized;
  try {
    serialized = JSON.stringify(rawPayload);
  } catch {
    throw makeError('INVALID_PAYLOAD', 400, 'Request payload is not JSON-serializable.');
  }
  const byteLen = new TextEncoder().encode(serialized).length;
  if (byteLen > PROBE_MAX_PAYLOAD_BYTES) {
    throw makeError(
      'PAYLOAD_TOO_LARGE',
      413,
      `Payload exceeds ${PROBE_MAX_PAYLOAD_BYTES} byte safety ceiling.`
    );
  }

  const action = typeof rawPayload.action === 'string' ? rawPayload.action.trim() : '';
  if (!ALLOWED_TOP_LEVEL_ACTIONS.has(action)) {
    throw makeError('UNSUPPORTED_ACTION', 400, 'Unsupported synthetic probe action.');
  }

  const allowedKeys = ALLOWED_KEYS_BY_ACTION[action];
  for (const key of Object.keys(rawPayload)) {
    if (!allowedKeys.has(key)) {
      throw makeError(
        'UNEXPECTED_PAYLOAD_FIELD',
        400,
        `Unexpected field "${key.slice(0, 48)}" for action "${action}".`
      );
    }
  }

  if (rawPayload.params !== undefined && !isPlainObject(rawPayload.params)) {
    throw makeError('INVALID_PARAMS', 400, 'params must be a plain JSON object.');
  }

  return action;
}

function validateProbeName(rawProbe, allowAll = false) {
  const probe = typeof rawProbe === 'string' ? rawProbe.trim().toUpperCase() : '';
  if (!ALLOWED_PROBES.has(probe) || (!allowAll && probe === 'ALL')) {
    throw makeError('INVALID_PROBE', 400, 'Valid synthetic probe identifier is required.');
  }
  return probe;
}

function validateRunId(rawRunId) {
  try {
    return assertSyntheticRunId(rawRunId);
  } catch (err) {
    throw makeError('INVALID_RUN_ID', 400, serializeSafeError(err).message);
  }
}

function validateChallengeToken(rawToken) {
  if (typeof rawToken !== 'string' || !CHALLENGE_HEX_PATTERN.test(rawToken)) {
    throw makeError(
      'CHALLENGE_FORMAT_INVALID',
      400,
      'Valid 64-hex server-issued challenge token is required.'
    );
  }
  return rawToken;
}

function generateChallengeToken() {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return bytesToHex(bytes);
}

/**
 * Resolves and validates the exact `targetProbeAction` bound to a challenge.
 * Enforces exact probe+action+probeAction scope binding for both single-use and batch challenges.
 */
function resolveBoundTargetProbeAction(probe, targetAction, rawTargetProbeAction) {
  const supplied =
    typeof rawTargetProbeAction === 'string' && rawTargetProbeAction.trim()
      ? rawTargetProbeAction.trim()
      : '';

  if (DISABLED_SECURITY_PROBE_ACTIONS.has(supplied)) {
    throw makeP6aDisabledError();
  }

  if (targetAction === 'runConcurrentStep') {
    const allowed = CONCURRENT_STEP_ACTIONS[probe];
    if (!allowed) {
      throw makeError(
        'INVALID_BATCH_PROBE',
        400,
        `Probe "${probe}" does not support concurrent batch execution.`
      );
    }
    if (!supplied || !allowed.has(supplied)) {
      throw makeError(
        'INVALID_TARGET_PROBE_ACTION',
        400,
        `Batch challenge requires a valid targetProbeAction for probe ${probe}.`
      );
    }
    return supplied;
  }

  if (targetAction === 'runStep') {
    const allowed = RUN_STEP_ACTIONS[probe];
    if (!allowed || !supplied || !allowed.has(supplied)) {
      throw makeError(
        'INVALID_TARGET_PROBE_ACTION',
        400,
        `Single-use runStep challenge requires a valid targetProbeAction for probe ${probe}.`
      );
    }
    return supplied;
  }

  if (targetAction === 'seed') {
    const expected = SEED_ACTIONS[probe];
    if (!expected) {
      throw makeError('INVALID_TARGET_PROBE_ACTION', 400, `Probe ${probe} does not support seed.`);
    }
    if (supplied && supplied !== expected) {
      throw makeError(
        'INVALID_TARGET_PROBE_ACTION',
        400,
        `Seed targetProbeAction for probe ${probe} must be "${expected}".`
      );
    }
    return expected;
  }

  if (BACKUP_DIRECT_ACTIONS.has(targetAction)) {
    if (probe !== 'BACKUP') {
      throw makeError('INVALID_PROBE', 400, `Action "${targetAction}" requires probe "BACKUP".`);
    }
    if (supplied && supplied !== targetAction) {
      throw makeError(
        'INVALID_TARGET_PROBE_ACTION',
        400,
        `Backup direct action targetProbeAction must match "${targetAction}".`
      );
    }
    return targetAction;
  }

  if (targetAction === 'cleanup') {
    if (supplied && supplied !== 'cleanup') {
      throw makeError(
        'INVALID_TARGET_PROBE_ACTION',
        400,
        'Cleanup targetProbeAction must be "cleanup".'
      );
    }
    return 'cleanup';
  }

  throw makeError('INVALID_CHALLENGE_TARGET_ACTION', 400, 'Unsupported challenge target action.');
}

function buildBoundActionKey(targetAction, targetProbeAction) {
  return `${targetAction}:${targetProbeAction}`;
}

async function purgeExpiredChallenges(db, nowSec) {
  await db.run(
    sql`DELETE FROM stg_probe_control
        WHERE kind IN (${KIND_CHALLENGE}, ${KIND_BATCH_CHALLENGE}, ${KIND_WORKER_SLOT})
          AND lease_expires_at_sec > 0
          AND lease_expires_at_sec < ${nowSec}`
  );
}

async function consumeSingleChallengeOrThrow(
  db,
  { ownerTelegramId, runId, probe, action, probeAction, token, nowSec }
) {
  const boundActionKey = buildBoundActionKey(action, probeAction);
  const itemKey = `${probe}:${boundActionKey}:${token}`;
  const deleted = await db.all(
    sql`DELETE FROM stg_probe_control
        WHERE run_id = ${runId}
          AND kind = ${KIND_CHALLENGE}
          AND item_key = ${itemKey}
          AND owner_telegram_id = ${ownerTelegramId}
          AND probe = ${probe}
          AND action = ${boundActionKey}
          AND lease_expires_at_sec >= ${nowSec}
        RETURNING *`
  );

  if (!Array.isArray(deleted) || deleted.length !== 1) {
    throw makeError(
      'CHALLENGE_INVALID_OR_REPLAYED',
      403,
      'Challenge is invalid, expired, mismatched, or already consumed.'
    );
  }
  return deleted[0];
}

/**
 * P0 Fix #1 & #2:
 * 1. Validates `workerSlot` type/range against the unexpired, exact-scope batch row FIRST.
 * 2. Atomically claims the unique `worker_slot` (`INSERT ... ON CONFLICT DO NOTHING RETURNING *`)
 *    BEFORE decrementing `uses_remaining`, so duplicate or out-of-range slots NEVER burn capacity.
 * 3. Atomically decrements `uses_remaining` with `WHERE uses_remaining > 0 AND lease_expires_at_sec >= nowSec`.
 *    If decrement fails concurrently, rolls back the newly claimed `worker_slot` row.
 */
async function consumeBatchChallengeAndFenceSlotOrThrow(
  db,
  { ownerTelegramId, runId, probe, action, probeAction, token, workerSlot, nowSec, iso }
) {
  if (
    typeof workerSlot !== 'number' ||
    !Number.isInteger(workerSlot) ||
    workerSlot < 0 ||
    workerSlot >= BATCH_CHALLENGE_MAX_USES
  ) {
    throw makeError(
      'INVALID_WORKER_SLOT',
      400,
      `workerSlot must be an integer between 0 and ${BATCH_CHALLENGE_MAX_USES - 1}.`
    );
  }

  const boundActionKey = buildBoundActionKey(action, probeAction);
  const itemKey = `${probe}:${boundActionKey}:${token}`;

  // Step 1: Read candidate batch challenge (zero mutation if invalid, expired, mismatched, or exhausted)
  const batchCandidates = await db.all(
    sql`SELECT id, max_uses, uses_remaining, lease_expires_at_sec
        FROM stg_probe_control
        WHERE run_id = ${runId}
          AND kind = ${KIND_BATCH_CHALLENGE}
          AND item_key = ${itemKey}
          AND owner_telegram_id = ${ownerTelegramId}
          AND probe = ${probe}
          AND action = ${boundActionKey}
          AND lease_expires_at_sec >= ${nowSec}`
  );

  if (!Array.isArray(batchCandidates) || batchCandidates.length !== 1) {
    throw makeError(
      'BATCH_CHALLENGE_EXHAUSTED_OR_INVALID',
      403,
      'Batch challenge is invalid, expired, mismatched, or exhausted.'
    );
  }

  const candidate = batchCandidates[0];
  const maxUses = Number(candidate.max_uses);
  const currentRemaining = Number(candidate.uses_remaining);
  const batchExpiresAtSec = Number(candidate.lease_expires_at_sec);

  // Validate workerSlot against this batch's exact maxUses BEFORE touching capacity or slots
  if (workerSlot >= maxUses) {
    throw makeError(
      'WORKER_SLOT_OUT_OF_RANGE',
      400,
      `workerSlot ${workerSlot} exceeds batch maxUses (${maxUses}).`
    );
  }

  if (currentRemaining <= 0) {
    throw makeError(
      'BATCH_CHALLENGE_EXHAUSTED_OR_INVALID',
      403,
      'Batch challenge is invalid, expired, mismatched, or exhausted.'
    );
  }

  // Step 2: Atomically claim unique workerSlot BEFORE decrementing uses_remaining
  const tokenHashPrefix = (await sha256Hex(new TextEncoder().encode(token))).slice(0, 16);
  const slotKey = `${tokenHashPrefix}:${workerSlot}`;
  const slotId = `${runId}:${KIND_WORKER_SLOT}:${slotKey}`;
  const slotInserted = await db.all(
    sql`INSERT INTO stg_probe_control (
          id,
          run_id,
          kind,
          item_key,
          owner_telegram_id,
          probe,
          action,
          status,
          lease_owner,
          lease_expires_at_sec,
          attempt_count,
          uses_remaining,
          max_uses,
          payload_json,
          created_at,
          updated_at
        ) VALUES (
          ${slotId},
          ${runId},
          ${KIND_WORKER_SLOT},
          ${slotKey},
          ${ownerTelegramId},
          ${probe},
          ${boundActionKey},
          ${'claimed'},
          ${`slot_${workerSlot}`},
          ${batchExpiresAtSec},
          ${1},
          ${0},
          ${1},
          ${JSON.stringify({ workerSlot, probeAction })},
          ${iso},
          ${iso}
        )
        ON CONFLICT DO NOTHING
        RETURNING *`
  );

  if (!Array.isArray(slotInserted) || slotInserted.length !== 1) {
    throw makeError(
      'DUPLICATE_WORKER_SLOT',
      409,
      `Duplicate workerSlot ${workerSlot} rejected for this batch challenge.`
    );
  }

  // Step 3: Atomically decrement uses_remaining via documented raw SQL RETURNING *
  const consumed = await db.all(
    sql`UPDATE stg_probe_control
        SET uses_remaining = uses_remaining - 1,
            attempt_count = attempt_count + 1,
            updated_at = ${iso}
        WHERE run_id = ${runId}
          AND kind = ${KIND_BATCH_CHALLENGE}
          AND item_key = ${itemKey}
          AND owner_telegram_id = ${ownerTelegramId}
          AND probe = ${probe}
          AND action = ${boundActionKey}
          AND uses_remaining > 0
          AND lease_expires_at_sec >= ${nowSec}
        RETURNING *`
  );

  if (!Array.isArray(consumed) || consumed.length !== 1) {
    // Roll back the claimed slot row if capacity was exhausted or expired concurrently
    await db.delete(stgProbeControl).where(eq(stgProbeControl.id, slotId));
    throw makeError(
      'BATCH_CHALLENGE_EXHAUSTED_OR_INVALID',
      403,
      'Batch challenge is invalid, expired, mismatched, or exhausted.'
    );
  }

  const batchRow = consumed[0];
  return {
    usesRemaining: Number(batchRow.uses_remaining),
    maxUses: Number(batchRow.max_uses),
    attemptCount: Number(batchRow.attempt_count),
  };
}

async function persistCompactRunSummary(db, { runId, ownerTelegramId, probe, action, result, iso }) {
  const itemKey = `${probe}:${action}`;
  const id = `${runId}:${KIND_RUN_SUMMARY}:${itemKey}`;
  let summaryJson = JSON.stringify(result);
  if (new TextEncoder().encode(summaryJson).length > PROBE_MAX_SUMMARY_BYTES) {
    summaryJson = JSON.stringify({
      probe,
      action,
      runId,
      passed: Boolean(result?.passed ?? result?.ok ?? false),
      truncated: true,
      updatedAt: iso,
    });
  }

  await db
    .delete(stgProbeControl)
    .where(
      and(
        eq(stgProbeControl.runId, runId),
        eq(stgProbeControl.kind, KIND_RUN_SUMMARY),
        eq(stgProbeControl.itemKey, itemKey)
      )
    );
  await db.insert(stgProbeControl).values({
    id,
    runId,
    kind: KIND_RUN_SUMMARY,
    itemKey,
    ownerTelegramId,
    probe,
    action,
    status: result?.passed === false ? 'failed' : 'completed',
    leaseOwner: null,
    leaseExpiresAtSec: 0,
    attemptCount: 1,
    usesRemaining: 0,
    maxUses: 0,
    payloadJson: summaryJson,
    createdAt: iso,
    updatedAt: iso,
  });
}

/**
 * P2 Fix #14: Bounded SQL COUNT(*) aggregates across the fixed 11-table synthetic allowlist.
 * Never loads full table rows into V8 isolate memory to compute counts.
 */
async function countSyntheticTableRows(db, tableName, runId = null) {
  const queryMap = {
    stg_probe_control: runId
      ? sql`SELECT COUNT(*) AS cnt FROM stg_probe_control WHERE run_id = ${runId}`
      : sql`SELECT COUNT(*) AS cnt FROM stg_probe_control`,
    stg_probe_events: runId
      ? sql`SELECT COUNT(*) AS cnt FROM stg_probe_events WHERE run_id = ${runId}`
      : sql`SELECT COUNT(*) AS cnt FROM stg_probe_events`,
    stg_probe_cas: runId
      ? sql`SELECT COUNT(*) AS cnt FROM stg_probe_cas WHERE run_id = ${runId}`
      : sql`SELECT COUNT(*) AS cnt FROM stg_probe_cas`,
    stg_p5_users: runId
      ? sql`SELECT COUNT(*) AS cnt FROM stg_p5_users WHERE run_id = ${runId}`
      : sql`SELECT COUNT(*) AS cnt FROM stg_p5_users`,
    stg_p5_subs: runId
      ? sql`SELECT COUNT(*) AS cnt FROM stg_p5_subs WHERE run_id = ${runId}`
      : sql`SELECT COUNT(*) AS cnt FROM stg_p5_subs`,
    stg_p5_orders: runId
      ? sql`SELECT COUNT(*) AS cnt FROM stg_p5_orders WHERE run_id = ${runId}`
      : sql`SELECT COUNT(*) AS cnt FROM stg_p5_orders`,
    stg_p5_soas: runId
      ? sql`SELECT COUNT(*) AS cnt FROM stg_p5_soas WHERE run_id = ${runId}`
      : sql`SELECT COUNT(*) AS cnt FROM stg_p5_soas`,
    stg_p5_fences: runId
      ? sql`SELECT COUNT(*) AS cnt FROM stg_p5_fences WHERE run_id = ${runId}`
      : sql`SELECT COUNT(*) AS cnt FROM stg_p5_fences`,
    stg_backup_parents: runId
      ? sql`SELECT COUNT(*) AS cnt FROM stg_backup_parents WHERE run_id = ${runId}`
      : sql`SELECT COUNT(*) AS cnt FROM stg_backup_parents`,
    stg_backup_children: runId
      ? sql`SELECT COUNT(*) AS cnt FROM stg_backup_children WHERE run_id = ${runId}`
      : sql`SELECT COUNT(*) AS cnt FROM stg_backup_children`,
    stg_backup_auto: runId
      ? sql`SELECT COUNT(*) AS cnt FROM stg_backup_auto WHERE run_id = ${runId}`
      : sql`SELECT COUNT(*) AS cnt FROM stg_backup_auto`,
  };
  const q = queryMap[tableName];
  if (!q) {
    throw new Error(`UNKNOWN_SYNTHETIC_TABLE:${tableName}`);
  }
  const rows = await db.all(q);
  const cnt = Array.isArray(rows) && rows[0] ? Number(rows[0].cnt ?? 0) : 0;
  return Number.isFinite(cnt) ? cnt : 0;
}

async function collectSyntheticTableCounts(db, runId = null) {
  const counts = {};
  let totalRows = 0;
  for (const [name] of SYNTHETIC_TABLE_OBJECTS) {
    const cnt = await countSyntheticTableRows(db, name, runId);
    counts[name] = cnt;
    totalRows += cnt;
  }
  return { counts, totalRows };
}

async function dispatchProbe(probe, probeAction, runId, extra = {}, probeDeps = {}) {
  const payload = { ...extra, runId, action: probeAction };
  switch (probe) {
    case 'P1':
      return runProbeP1(payload, probeDeps);
    case 'P2':
      return runProbeP2(payload, probeDeps);
    case 'P3':
      return runProbeP3(payload, probeDeps);
    case 'P4':
      return runProbeP4(payload, probeDeps);
    case 'P5':
      return runProbeP5(payload, probeDeps);
    case 'P6':
      return runProbeP6(payload, probeDeps);
    case 'BACKUP':
      return runProbeBackup(payload, probeDeps);
    default:
      throw makeError('INVALID_PROBE', 400, 'Unsupported probe.');
  }
}

export function createAdminSyntheticProbesHandler(deps = {}) {
  const db = deps.db || defaultSdkDb;
  const kv = deps.kv || defaultSdkKv;
  const clockFn = deps.nowClock || nowClock;
  const probeDeps = {
    db,
    kv,
    ...(deps.tasks ? { tasks: deps.tasks } : {}),
  };

  return async function handleAdminSyntheticProbes(rawPayload, ctx) {
    const clock = clockFn();

    // 1. STRICT AUTH FIRST — ZERO DB/KV ACCESS BEFORE THIS SUCCEEDS
    const { ownerTelegramId } = authenticateOwnerOrThrow(ctx, clock.sec);

    // 2. STRICT PAYLOAD BOUNDS & SCHEMA ALLOWLIST
    const action = validatePayloadEnvelope(rawPayload);

    // 3. READ-ONLY ACTIONS (Owner initData only)
    if (action === 'status') {
      const runId = rawPayload.runId !== undefined ? validateRunId(rawPayload.runId) : null;
      const { counts, totalRows } = await collectSyntheticTableCounts(db, runId);
      return {
        ok: true,
        action: 'status',
        suiteVersion: PROBE_SUITE_VERSION,
        syntheticSchemaVersion: SYNTHETIC_SCHEMA_VERSION,
        syntheticTableCount: SYNTHETIC_PROBE_TABLE_NAMES.length,
        syntheticTables: [...SYNTHETIC_PROBE_TABLE_NAMES],
        isolateInstanceId: ISOLATE_INSTANCE_ID,
        cronScheduleActiveInConfig: false,
        sdkCompatibility: SDK_COMPATIBILITY_MANIFEST,
        runId,
        totalSyntheticRows: totalRows,
        tableCounts: counts,
        checkedAt: clock.iso,
      };
    }

    if (action === 'readRun') {
      const runId = validateRunId(rawPayload.runId);
      const summaries = await db
        .select()
        .from(stgProbeControl)
        .where(and(eq(stgProbeControl.runId, runId), eq(stgProbeControl.kind, KIND_RUN_SUMMARY)));
      const { counts, totalRows } = await collectSyntheticTableCounts(db, runId);
      return {
        ok: true,
        action: 'readRun',
        runId,
        totalSyntheticRows: totalRows,
        tableCounts: counts,
        summaries: summaries.map((row) => {
          let parsed = null;
          try {
            parsed = JSON.parse(row.payloadJson || '{}');
          } catch {
            parsed = { rawInvalid: true };
          }
          return {
            probe: row.probe,
            action: row.action,
            status: row.status,
            updatedAt: row.updatedAt,
            result: parsed,
          };
        }),
      };
    }

    if (action === 'verify') {
      const runId = validateRunId(rawPayload.runId);
      const probe = validateProbeName(rawPayload.probe, false);
      const allowedVerify = READ_ONLY_VERIFY_ACTIONS[probe];
      const probeAction =
        typeof rawPayload.probeAction === 'string' ? rawPayload.probeAction.trim() : '';
      if (DISABLED_SECURITY_PROBE_ACTIONS.has(probeAction)) {
        throw makeP6aDisabledError();
      }
      if (!allowedVerify || !allowedVerify.has(probeAction)) {
        throw makeError(
          'UNSUPPORTED_VERIFY_ACTION',
          400,
          `Verify action "${probeAction}" is not permitted for probe ${probe}.`
        );
      }
      const result = await dispatchProbe(probe, probeAction, runId, rawPayload.params || {}, probeDeps);
      return {
        ok: true,
        action: 'verify',
        runId,
        probe,
        probeAction,
        result,
      };
    }

    // 4. CHALLENGE ISSUANCE (Writes ONLY to `stg_probe_control`, bound to exact targetProbeAction)
    if (action === 'issueChallenge') {
      const runId = validateRunId(rawPayload.runId);
      const targetAction =
        typeof rawPayload.targetAction === 'string' ? rawPayload.targetAction.trim() : '';
      if (!SINGLE_MUTATING_ACTIONS.has(targetAction)) {
        throw makeError(
          'INVALID_CHALLENGE_TARGET_ACTION',
          400,
          'Single-use challenge targetAction must be a valid mutating action.'
        );
      }
      const probe = validateProbeName(rawPayload.probe, targetAction === 'cleanup');
      const targetProbeAction = resolveBoundTargetProbeAction(
        probe,
        targetAction,
        rawPayload.targetProbeAction
      );
      const requestedTtl =
        rawPayload.ttlSeconds === undefined ? SINGLE_CHALLENGE_MAX_TTL_SECONDS : rawPayload.ttlSeconds;
      if (
        typeof requestedTtl !== 'number' ||
        !Number.isInteger(requestedTtl) ||
        requestedTtl < 5 ||
        requestedTtl > SINGLE_CHALLENGE_MAX_TTL_SECONDS
      ) {
        throw makeError(
          'INVALID_CHALLENGE_TTL',
          400,
          `Single-use challenge TTL must be an integer between 5 and ${SINGLE_CHALLENGE_MAX_TTL_SECONDS} seconds.`
        );
      }

      await purgeExpiredChallenges(db, clock.sec);

      const challenge = generateChallengeToken();
      const expiresAtSec = clock.sec + requestedTtl;
      const boundActionKey = buildBoundActionKey(targetAction, targetProbeAction);
      const itemKey = `${probe}:${boundActionKey}:${challenge}`;
      const id = `${runId}:${KIND_CHALLENGE}:${challenge.slice(0, 24)}`;

      await db.insert(stgProbeControl).values({
        id,
        runId,
        kind: KIND_CHALLENGE,
        itemKey,
        ownerTelegramId,
        probe,
        action: boundActionKey,
        status: 'issued',
        leaseOwner: ownerTelegramId,
        leaseExpiresAtSec: expiresAtSec,
        attemptCount: 0,
        usesRemaining: 1,
        maxUses: 1,
        payloadJson: JSON.stringify({
          boundProbe: probe,
          boundAction: targetAction,
          boundProbeAction: targetProbeAction,
        }),
        createdAt: clock.iso,
        updatedAt: clock.iso,
      });

      return {
        ok: true,
        action: 'issueChallenge',
        runId,
        probe,
        targetAction,
        targetProbeAction,
        challenge,
        ttlSeconds: requestedTtl,
        expiresAt: new Date(expiresAtSec * 1000).toISOString(),
      };
    }

    if (action === 'issueBatchChallenge') {
      const runId = validateRunId(rawPayload.runId);
      const targetAction =
        typeof rawPayload.targetAction === 'string' ? rawPayload.targetAction.trim() : '';
      if (targetAction !== 'runConcurrentStep') {
        throw makeError(
          'INVALID_BATCH_TARGET_ACTION',
          400,
          'Batch challenges may only target action "runConcurrentStep".'
        );
      }
      const probe = validateProbeName(rawPayload.probe, false);
      const targetProbeAction = resolveBoundTargetProbeAction(
        probe,
        targetAction,
        rawPayload.targetProbeAction
      );
      const maxUses = rawPayload.maxUses;
      if (
        typeof maxUses !== 'number' ||
        !Number.isInteger(maxUses) ||
        maxUses < 1 ||
        maxUses > BATCH_CHALLENGE_MAX_USES
      ) {
        throw makeError(
          'INVALID_BATCH_MAX_USES',
          400,
          `Batch maxUses must be an integer between 1 and ${BATCH_CHALLENGE_MAX_USES}.`
        );
      }
      const requestedTtl =
        rawPayload.ttlSeconds === undefined ? BATCH_CHALLENGE_MAX_TTL_SECONDS : rawPayload.ttlSeconds;
      if (
        typeof requestedTtl !== 'number' ||
        !Number.isInteger(requestedTtl) ||
        requestedTtl < 5 ||
        requestedTtl > BATCH_CHALLENGE_MAX_TTL_SECONDS
      ) {
        throw makeError(
          'INVALID_BATCH_TTL',
          400,
          `Batch challenge TTL must be an integer between 5 and ${BATCH_CHALLENGE_MAX_TTL_SECONDS} seconds.`
        );
      }

      await purgeExpiredChallenges(db, clock.sec);

      const challenge = generateChallengeToken();
      const expiresAtSec = clock.sec + requestedTtl;
      const boundActionKey = buildBoundActionKey(targetAction, targetProbeAction);
      const itemKey = `${probe}:${boundActionKey}:${challenge}`;
      const id = `${runId}:${KIND_BATCH_CHALLENGE}:${challenge.slice(0, 24)}`;

      await db.insert(stgProbeControl).values({
        id,
        runId,
        kind: KIND_BATCH_CHALLENGE,
        itemKey,
        ownerTelegramId,
        probe,
        action: boundActionKey,
        status: 'issued',
        leaseOwner: ownerTelegramId,
        leaseExpiresAtSec: expiresAtSec,
        attemptCount: 0,
        usesRemaining: maxUses,
        maxUses,
        payloadJson: JSON.stringify({
          boundProbe: probe,
          boundAction: targetAction,
          boundProbeAction: targetProbeAction,
          maxUses,
        }),
        createdAt: clock.iso,
        updatedAt: clock.iso,
      });

      return {
        ok: true,
        action: 'issueBatchChallenge',
        runId,
        probe,
        targetAction,
        targetProbeAction,
        challenge,
        maxUses,
        ttlSeconds: requestedTtl,
        expiresAt: new Date(expiresAtSec * 1000).toISOString(),
      };
    }

    // 5. BATCH CONCURRENT MUTATING STEP (`runConcurrentStep`)
    if (action === 'runConcurrentStep') {
      const runId = validateRunId(rawPayload.runId);
      const probe = validateProbeName(rawPayload.probe, false);
      const allowedConcurrent = CONCURRENT_STEP_ACTIONS[probe];
      const probeAction =
        typeof rawPayload.probeAction === 'string' ? rawPayload.probeAction.trim() : '';
      if (DISABLED_SECURITY_PROBE_ACTIONS.has(probeAction)) {
        throw makeP6aDisabledError();
      }
      if (!allowedConcurrent || !allowedConcurrent.has(probeAction)) {
        throw makeError(
          'UNSUPPORTED_CONCURRENT_STEP',
          400,
          `Concurrent step "${probeAction}" is not permitted for probe ${probe}.`
        );
      }
      const token = validateChallengeToken(rawPayload.challenge);
      const batchReceipt = await consumeBatchChallengeAndFenceSlotOrThrow(db, {
        ownerTelegramId,
        runId,
        probe,
        action: 'runConcurrentStep',
        probeAction,
        token,
        workerSlot: rawPayload.workerSlot,
        nowSec: clock.sec,
        iso: clock.iso,
      });

      const result = await dispatchProbe(
        probe,
        probeAction,
        runId,
        {
          ...(rawPayload.params || {}),
          workerSlot: rawPayload.workerSlot,
          workerId: rawPayload.workerId,
        },
        probeDeps
      );

      return {
        ok: true,
        action: 'runConcurrentStep',
        runId,
        probe,
        probeAction,
        workerSlot: rawPayload.workerSlot,
        batchReceipt,
        isolateInstanceId: ISOLATE_INSTANCE_ID,
        result,
      };
    }

    // 6. SINGLE-USE MUTATING ACTIONS
    const runId = validateRunId(rawPayload.runId);
    const token = validateChallengeToken(rawPayload.challenge);

    if (action === 'cleanup') {
      const probe = validateProbeName(rawPayload.probe || 'ALL', true);
      await consumeSingleChallengeOrThrow(db, {
        ownerTelegramId,
        runId,
        probe,
        action: 'cleanup',
        probeAction: 'cleanup',
        token,
        nowSec: clock.sec,
      });

      const cleanedProbes = {};
      if (probe === 'ALL') {
        // 1. Run all prerequisite probe cleanup operations
        cleanedProbes.P1 = await runProbeP1({ runId, action: 'cleanup' }, probeDeps);
        cleanedProbes.P2 = await runProbeP2({ runId, action: 'cleanup' }, probeDeps);
        cleanedProbes.P3 = await runProbeP3({ runId, action: 'cleanup' }, probeDeps);
        cleanedProbes.P4 = await runProbeP4({ runId, action: 'cleanup' }, probeDeps);
        cleanedProbes.P5 = await runProbeP5({ runId, action: 'cleanup' }, probeDeps);
        cleanedProbes.BACKUP = await runProbeBackup({ runId, action: 'cleanup' }, probeDeps);

        // 2. Execute P6 cleanup
        cleanedProbes.P6 = await runProbeP6({ runId, action: 'cleanup' }, probeDeps);

        // 3. Execute P6D arming-key consistent KV read/delete BEFORE any full SQLite wipe
        // (skip only if P6 cleanup already failed on the same arming key)
        if (cleanedProbes.P6?.cleaned !== false) {
          try {
            const armed = await kv.get('stg:p6d:active_run_id', { consistent: true });
            if (armed === runId) {
              await deleteSyntheticKvKey(kv, 'stg:p6d:active_run_id');
            }
          } catch (err) {
            if (!isKvNotFoundError(err)) {
              const rateLimited = isKvRateLimitedError(err);
              const safeErr = serializeSafeError(err);
              cleanedProbes.P6D_ARMING_KEY = {
                probe: 'P6D',
                action: 'cleanup',
                runId,
                cleaned: false,
                passed: false,
                errorKind: rateLimited ? 'RATE_LIMITED' : 'KV_ERROR',
                error: safeErr,
              };
            }
            // Verified missing KV key: treat as already absent
          }
        }

        // 4-5. Validate EVERY cleanup result; abort with sanitized HTTP 429/503 BEFORE any SQLite wipe
        const incompleteAllResults = Object.values(cleanedProbes).filter(
          (res) => res?.cleaned === false
        );
        if (incompleteAllResults.length > 0) {
          const primaryFailure =
            incompleteAllResults.find((res) => isRateLimitedProbeResult(res)) ||
            incompleteAllResults[0];
          throwIncompleteCleanupError({
            runId,
            probe,
            cleanedProbes,
            failedResult: primaryFailure,
            fallbackPrefix:
              primaryFailure === cleanedProbes.P6D_ARMING_KEY
                ? 'Synthetic P6D arming-key KV cleanup'
                : 'Synthetic probe KV cleanup',
          });
        }

        // 6. Only after ALL probe and P6D KV cleanups succeed, execute the 11-table synthetic SQLite wipe
        for (const [, tableObj] of SYNTHETIC_TABLE_OBJECTS) {
          await db.delete(tableObj).where(eq(tableObj.runId, runId));
        }
      } else {
        cleanedProbes[probe] = await dispatchProbe(probe, 'cleanup', runId, {}, probeDeps);
        if (cleanedProbes[probe]?.cleaned === false) {
          throwIncompleteCleanupError({
            runId,
            probe,
            cleanedProbes,
            failedResult: cleanedProbes[probe],
            fallbackPrefix: `Synthetic ${probe} cleanup`,
          });
        }
        // P2 Fix #10: Also remove run_summary, worker_slot, challenge, and batch_challenge rows for this probe+runId
        await db.run(
          sql`DELETE FROM stg_probe_control
              WHERE run_id = ${runId}
                AND probe = ${probe}
                AND kind IN (${KIND_RUN_SUMMARY}, ${KIND_WORKER_SLOT}, ${KIND_CHALLENGE}, ${KIND_BATCH_CHALLENGE})`
        );
      }

      const { counts, totalRows } = await collectSyntheticTableCounts(db, runId);
      return {
        ok: true,
        action: 'cleanup',
        runId,
        probe,
        cleanedProbes,
        remainingSyntheticRows: totalRows,
        remainingTableCounts: counts,
      };
    }

    if (BACKUP_DIRECT_ACTIONS.has(action)) {
      const probe = rawPayload.probe ? validateProbeName(rawPayload.probe, false) : 'BACKUP';
      if (probe !== 'BACKUP') {
        throw makeError('INVALID_PROBE', 400, `Action "${action}" requires probe "BACKUP".`);
      }
      await consumeSingleChallengeOrThrow(db, {
        ownerTelegramId,
        runId,
        probe: 'BACKUP',
        action,
        probeAction: action,
        token,
        nowSec: clock.sec,
      });

      const result = await runProbeBackup(
        {
          ...(rawPayload.params || {}),
          runId,
          action,
        },
        probeDeps
      );
      if (action === 'backup_seed' && result?.cleaned === false && result?.seeded === false) {
        const rateLimited = isRateLimitedProbeResult(result);
        const errorCode = rateLimited
          ? 'CLEANUP_INCOMPLETE_RATE_LIMITED'
          : 'CLEANUP_INCOMPLETE_KV_ERROR';
        const httpStatus = rateLimited ? 429 : 503;
        throw makeError(
          errorCode,
          httpStatus,
          result.error?.message ||
            (rateLimited
              ? 'Synthetic backup pre-cleanup before seeding was rate-limited and remains incomplete.'
              : 'Synthetic backup pre-cleanup before seeding encountered a KV error and remains incomplete.'),
          {
            runId,
            probe: 'BACKUP',
            action,
            seeded: false,
            cleaned: false,
            result,
          }
        );
      }
      await persistCompactRunSummary(db, {
        runId,
        ownerTelegramId,
        probe: 'BACKUP',
        action,
        result,
        iso: clock.iso,
      });
      return {
        ok: true,
        action,
        runId,
        probe: 'BACKUP',
        result,
      };
    }

    if (action === 'seed') {
      const probe = validateProbeName(rawPayload.probe, false);
      const expectedSeedAction = SEED_ACTIONS[probe];
      const probeAction =
        typeof rawPayload.probeAction === 'string' && rawPayload.probeAction.trim()
          ? rawPayload.probeAction.trim()
          : expectedSeedAction;
      if (!expectedSeedAction || probeAction !== expectedSeedAction) {
        throw makeError(
          'UNSUPPORTED_SEED_ACTION',
          400,
          `Probe "${probe}" does not support seed action "${probeAction}".`
        );
      }
      await consumeSingleChallengeOrThrow(db, {
        ownerTelegramId,
        runId,
        probe,
        action: 'seed',
        probeAction,
        token,
        nowSec: clock.sec,
      });
      const result = await dispatchProbe(probe, probeAction, runId, rawPayload.params || {}, probeDeps);
      await persistCompactRunSummary(db, {
        runId,
        ownerTelegramId,
        probe,
        action: `seed:${probeAction}`,
        result,
        iso: clock.iso,
      });
      return {
        ok: true,
        action: 'seed',
        runId,
        probe,
        probeAction,
        result,
      };
    }

    // action === 'runStep'
    const probe = validateProbeName(rawPayload.probe, false);
    const allowedSteps = RUN_STEP_ACTIONS[probe];
    const probeAction =
      typeof rawPayload.probeAction === 'string' ? rawPayload.probeAction.trim() : '';
    if (DISABLED_SECURITY_PROBE_ACTIONS.has(probeAction)) {
      throw makeP6aDisabledError();
    }
    if (!allowedSteps || !allowedSteps.has(probeAction)) {
      throw makeError(
        'UNSUPPORTED_RUN_STEP',
        400,
        `Step "${probeAction}" is not permitted for probe ${probe}.`
      );
    }

    await consumeSingleChallengeOrThrow(db, {
      ownerTelegramId,
      runId,
      probe,
      action: 'runStep',
      probeAction,
      token,
      nowSec: clock.sec,
    });

    const result = await dispatchProbe(probe, probeAction, runId, rawPayload.params || {}, probeDeps);
    await persistCompactRunSummary(db, {
      runId,
      ownerTelegramId,
      probe,
      action: probeAction,
      result,
      iso: clock.iso,
    });

    return {
      ok: true,
      action: 'runStep',
      runId,
      probe,
      probeAction,
      result,
    };
  };
}

const defaultHandler = createAdminSyntheticProbesHandler();

export default async function adminSyntheticProbes(payload, ctx) {
  return defaultHandler(payload, ctx);
}
