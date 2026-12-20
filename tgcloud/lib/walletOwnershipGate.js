/**
 * EDGE LICENSE CENTER by AMIRBTC (@EDGE_LicenceBot)
 * Independent Wallet Ownership Verification Gate (`tgcloud/lib/walletOwnershipGate.js`)
 * Phase 57.2.3 — Scope A (Governance Contract ONLY — NO Live Proof Execution)
 *
 * Critical Separation Invariants:
 * - This gate is strictly INDEPENDENT from Polygon Verifier development and testing.
 * - Status remains `PENDING_OWNER_VERIFICATION`.
 * - This module makes ZERO claims about private-key ownership or control.
 * - It sends ZERO transactions and executes ZERO live ownership challenges.
 * - Until a valid, independently verified owner attestation is recorded AND live
 *   mode is explicitly enabled in a future authorized phase, `ACTIVE_LIVE` MUST
 *   remain unconditionally blocked.
 */

import {
  COMMERCIAL_CHAIN_ID,
  COMMERCIAL_CONFIG_STATUSES,
  OWNER_APPROVED_RECEIVER_WALLET,
  normalizeEvmAddress,
} from './commercialConfig.js';
import { ConfiguredBackendOwnerTelegramId } from './ownerConfig.js';
import { constantTimeEqualAscii } from './trialCrypto.js';

export const WALLET_OWNERSHIP_GATE_KV_KEY = 'config:wallet_ownership_gate';

export const WALLET_OWNERSHIP_STATUSES = Object.freeze({
  PENDING_OWNER_VERIFICATION: COMMERCIAL_CONFIG_STATUSES.PENDING_OWNER_VERIFICATION,
  OWNER_ATTESTATION_RECORDED_UNVERIFIED: 'OWNER_ATTESTATION_RECORDED_UNVERIFIED',
  VERIFIED_BY_OWNER: 'VERIFIED_BY_OWNER',
  REVOKED: 'REVOKED',
});

export const WALLET_OWNERSHIP_PROOF_METHODS = Object.freeze([
  'EIP191_PERSONAL_SIGN_OUT_OF_BAND',
  'EIP712_TYPED_DATA_OUT_OF_BAND',
  'HARDWARE_WALLET_ATTESTATION',
  'OWNER_SIGNED_OFFLINE_RECORD',
]);

/**
 * Phase 57.2.3 hard safety lock: ACTIVE_LIVE cannot be activated regardless of
 * any gate record in this phase.
 */
export const PHASE_ALLOWS_ACTIVE_LIVE = false;

const VALID_GATE_STATUS_SET = new Set(Object.values(WALLET_OWNERSHIP_STATUSES));
const VALID_PROOF_METHOD_SET = new Set(WALLET_OWNERSHIP_PROOF_METHODS);
const SHA256_HEX_REGEX = /^[0-9a-f]{64}$/;
const TELEGRAM_ID_REGEX = /^\d{4,20}$/;
const REF_ID_REGEX = /^[A-Za-z0-9_.:-]{6,128}$/;

const ALLOWED_ATTESTATION_KEYS = new Set([
  'schemaVersion',
  'walletAddress',
  'chainId',
  'status',
  'proofMethod',
  'challengeRef',
  'proofDigestSha256',
  'verifiedByTelegramId',
  'verifiedAt',
  'auditTrailRef',
  'notes',
]);

/**
 * Formal contract specification for recording independent owner verification
 * in a future authorized phase. Never stores private keys, seed phrases, or secrets.
 */
export const WALLET_OWNERSHIP_ATTESTATION_CONTRACT = Object.freeze({
  schemaVersion: 'wallet-ownership-gate-v1',
  requiredFieldsForVerifiedStatus: Object.freeze([
    'schemaVersion',
    'walletAddress',
    'chainId',
    'status',
    'proofMethod',
    'challengeRef',
    'proofDigestSha256',
    'verifiedByTelegramId',
    'verifiedAt',
    'auditTrailRef',
  ]),
  acceptedProofMethods: WALLET_OWNERSHIP_PROOF_METHODS,
  forbiddenFields: Object.freeze([
    'privateKey',
    'mnemonic',
    'seedPhrase',
    'keystoreJson',
    'botToken',
  ]),
  liveActivationPolicy:
    'Requires (1) valid VERIFIED_BY_OWNER attestation matching ConfiguredBackendOwnerTelegramId and approved walletAddress, (2) recorded audit_logs reference, AND (3) explicit future phase enabling ACTIVE_LIVE.',
});

/**
 * Builds the canonical unverified initial gate state.
 * Makes zero claims about private key ownership or control.
 */
export function buildPendingWalletOwnershipGateRecord() {
  return Object.freeze({
    schemaVersion: 'wallet-ownership-gate-v1',
    walletAddress: OWNER_APPROVED_RECEIVER_WALLET,
    chainId: COMMERCIAL_CHAIN_ID,
    status: WALLET_OWNERSHIP_STATUSES.PENDING_OWNER_VERIFICATION,
    proofMethod: null,
    challengeRef: null,
    proofDigestSha256: null,
    verifiedByTelegramId: null,
    verifiedAt: null,
    auditTrailRef: null,
    notes:
      'Owner-approved address recorded for governance only. Independent proof of control has NOT been executed in Phase 57.2.3.',
  });
}

/**
 * Validates the structure and field constraints of a wallet ownership attestation record.
 */
export function validateWalletOwnershipAttestationRecord(rawRecord, options = {}) {
  const expectedOwnerTelegramId = String(
    options.expectedOwnerTelegramId ?? ConfiguredBackendOwnerTelegramId ?? ''
  ).trim();
  const expectedWalletAddress = normalizeEvmAddress(
    options.expectedWalletAddress ?? OWNER_APPROVED_RECEIVER_WALLET
  );

  if (!rawRecord || typeof rawRecord !== 'object' || Array.isArray(rawRecord)) {
    return {
      ok: false,
      code: 'GATE_RECORD_INVALID',
      reason: 'RECORD_NOT_A_PLAIN_OBJECT',
    };
  }

  for (const key of Object.keys(rawRecord)) {
    if (!ALLOWED_ATTESTATION_KEYS.has(key)) {
      return {
        ok: false,
        code: 'GATE_UNEXPECTED_FIELD',
        reason: `UNEXPECTED_FIELD:${key}`,
      };
    }
  }

  if (rawRecord.schemaVersion !== 'wallet-ownership-gate-v1') {
    return {
      ok: false,
      code: 'GATE_SCHEMA_VERSION_INVALID',
      reason: 'UNSUPPORTED_SCHEMA_VERSION',
    };
  }

  const wallet = normalizeEvmAddress(rawRecord.walletAddress);
  if (!wallet || (expectedWalletAddress && wallet !== expectedWalletAddress)) {
    return {
      ok: false,
      code: 'GATE_WALLET_MISMATCH',
      reason: 'WALLET_ADDRESS_INVALID_OR_MISMATCH',
    };
  }

  if (rawRecord.chainId !== COMMERCIAL_CHAIN_ID) {
    return {
      ok: false,
      code: 'GATE_CHAIN_ID_INVALID',
      reason: 'ONLY_POLYGON_POS_CHAIN_137_ALLOWED',
    };
  }

  if (!VALID_GATE_STATUS_SET.has(rawRecord.status)) {
    return {
      ok: false,
      code: 'GATE_STATUS_INVALID',
      reason: 'UNKNOWN_GATE_STATUS',
    };
  }

  if (rawRecord.status === WALLET_OWNERSHIP_STATUSES.PENDING_OWNER_VERIFICATION) {
    return {
      ok: true,
      record: Object.freeze({
        schemaVersion: 'wallet-ownership-gate-v1',
        walletAddress: wallet,
        chainId: COMMERCIAL_CHAIN_ID,
        status: WALLET_OWNERSHIP_STATUSES.PENDING_OWNER_VERIFICATION,
        proofMethod: null,
        challengeRef: null,
        proofDigestSha256: null,
        verifiedByTelegramId: null,
        verifiedAt: null,
        auditTrailRef: null,
        notes: typeof rawRecord.notes === 'string' ? rawRecord.notes.slice(0, 300) : null,
      }),
    };
  }

  if (rawRecord.status === WALLET_OWNERSHIP_STATUSES.VERIFIED_BY_OWNER) {
    if (!VALID_PROOF_METHOD_SET.has(rawRecord.proofMethod)) {
      return {
        ok: false,
        code: 'GATE_PROOF_METHOD_INVALID',
        reason: 'MISSING_OR_UNSUPPORTED_PROOF_METHOD',
      };
    }

    if (typeof rawRecord.challengeRef !== 'string' || !REF_ID_REGEX.test(rawRecord.challengeRef)) {
      return {
        ok: false,
        code: 'GATE_CHALLENGE_REF_INVALID',
        reason: 'MISSING_OR_MALFORMED_CHALLENGE_REF',
      };
    }

    if (
      typeof rawRecord.proofDigestSha256 !== 'string' ||
      !SHA256_HEX_REGEX.test(rawRecord.proofDigestSha256.toLowerCase())
    ) {
      return {
        ok: false,
        code: 'GATE_PROOF_DIGEST_INVALID',
        reason: 'PROOF_DIGEST_MUST_BE_SHA256_HEX',
      };
    }

    const verifierId = String(rawRecord.verifiedByTelegramId ?? '').trim();
    if (!TELEGRAM_ID_REGEX.test(verifierId)) {
      return {
        ok: false,
        code: 'GATE_VERIFIER_INVALID',
        reason: 'MISSING_OR_MALFORMED_VERIFIER_TELEGRAM_ID',
      };
    }

    if (
      !TELEGRAM_ID_REGEX.test(expectedOwnerTelegramId) ||
      !constantTimeEqualAscii(verifierId, expectedOwnerTelegramId)
    ) {
      return {
        ok: false,
        code: 'GATE_VERIFIER_NOT_OWNER',
        reason: 'VERIFIER_TELEGRAM_ID_DOES_NOT_MATCH_BACKEND_OWNER',
      };
    }

    if (typeof rawRecord.verifiedAt !== 'string' || !Number.isFinite(Date.parse(rawRecord.verifiedAt))) {
      return {
        ok: false,
        code: 'GATE_VERIFIED_AT_INVALID',
        reason: 'VERIFIED_AT_MUST_BE_ISO_TIMESTAMP',
      };
    }

    if (typeof rawRecord.auditTrailRef !== 'string' || !REF_ID_REGEX.test(rawRecord.auditTrailRef)) {
      return {
        ok: false,
        code: 'GATE_AUDIT_REF_INVALID',
        reason: 'MISSING_OR_MALFORMED_AUDIT_TRAIL_REF',
      };
    }

    return {
      ok: true,
      record: Object.freeze({
        schemaVersion: 'wallet-ownership-gate-v1',
        walletAddress: wallet,
        chainId: COMMERCIAL_CHAIN_ID,
        status: WALLET_OWNERSHIP_STATUSES.VERIFIED_BY_OWNER,
        proofMethod: rawRecord.proofMethod,
        challengeRef: rawRecord.challengeRef,
        proofDigestSha256: rawRecord.proofDigestSha256.toLowerCase(),
        verifiedByTelegramId: verifierId,
        verifiedAt: new Date(Date.parse(rawRecord.verifiedAt)).toISOString(),
        auditTrailRef: rawRecord.auditTrailRef,
        notes: typeof rawRecord.notes === 'string' ? rawRecord.notes.slice(0, 300) : null,
      }),
    };
  }

  return {
    ok: true,
    record: Object.freeze({
      schemaVersion: 'wallet-ownership-gate-v1',
      walletAddress: wallet,
      chainId: COMMERCIAL_CHAIN_ID,
      status: rawRecord.status,
      proofMethod: VALID_PROOF_METHOD_SET.has(rawRecord.proofMethod) ? rawRecord.proofMethod : null,
      challengeRef:
        typeof rawRecord.challengeRef === 'string' && REF_ID_REGEX.test(rawRecord.challengeRef)
          ? rawRecord.challengeRef
          : null,
      proofDigestSha256:
        typeof rawRecord.proofDigestSha256 === 'string' &&
        SHA256_HEX_REGEX.test(rawRecord.proofDigestSha256.toLowerCase())
          ? rawRecord.proofDigestSha256.toLowerCase()
          : null,
      verifiedByTelegramId: null,
      verifiedAt: null,
      auditTrailRef:
        typeof rawRecord.auditTrailRef === 'string' && REF_ID_REGEX.test(rawRecord.auditTrailRef)
          ? rawRecord.auditTrailRef
          : null,
      notes: typeof rawRecord.notes === 'string' ? rawRecord.notes.slice(0, 300) : null,
    }),
  };
}

/**
 * Evaluates whether the Wallet Ownership Gate permits `ACTIVE_LIVE` activation.
 * Always returns `allowedForActiveLive: false` while status is unverified OR
 * while `PHASE_ALLOWS_ACTIVE_LIVE` is false (Phase 57.2.3).
 */
export function evaluateWalletOwnershipGate(rawRecord, options = {}) {
  const effectiveRecord =
    rawRecord === null || rawRecord === undefined
      ? buildPendingWalletOwnershipGateRecord()
      : rawRecord;

  const validated = validateWalletOwnershipAttestationRecord(effectiveRecord, options);
  if (!validated.ok) {
    return Object.freeze({
      ok: false,
      status: WALLET_OWNERSHIP_STATUSES.PENDING_OWNER_VERIFICATION,
      allowedForActiveLive: false,
      code: validated.code,
      reason: validated.reason,
    });
  }

  const { record } = validated;

  if (record.status !== WALLET_OWNERSHIP_STATUSES.VERIFIED_BY_OWNER) {
    return Object.freeze({
      ok: true,
      status: record.status,
      allowedForActiveLive: false,
      code:
        record.status === WALLET_OWNERSHIP_STATUSES.REVOKED
          ? 'WALLET_OWNERSHIP_REVOKED'
          : 'WALLET_OWNERSHIP_PENDING_VERIFICATION',
      reason: 'INDEPENDENT_OWNER_VERIFICATION_REQUIRED',
    });
  }

  if (!PHASE_ALLOWS_ACTIVE_LIVE) {
    return Object.freeze({
      ok: true,
      status: record.status,
      allowedForActiveLive: false,
      code: 'LIVE_MODE_DISABLED_IN_PHASE',
      reason: 'PHASE_57_2_3_DRY_RUN_ONLY',
    });
  }

  return Object.freeze({
    ok: true,
    status: record.status,
    allowedForActiveLive: true,
    code: 'GATE_VERIFIED',
    reason: 'OWNER_ATTESTATION_VALID',
  });
}

/**
 * Reads the wallet ownership gate status from KV without ever throwing raw errors
 * or mutating state. Absence defaults cleanly to `PENDING_OWNER_VERIFICATION`.
 */
export async function loadWalletOwnershipGateStatus(kvClient, options = {}) {
  if (!kvClient || typeof kvClient.get !== 'function') {
    return Object.freeze({
      ok: true,
      exists: false,
      status: WALLET_OWNERSHIP_STATUSES.PENDING_OWNER_VERIFICATION,
      allowedForActiveLive: false,
      code: 'WALLET_OWNERSHIP_PENDING_VERIFICATION',
    });
  }

  let stored = null;
  try {
    stored = await kvClient.get(WALLET_OWNERSHIP_GATE_KV_KEY, { consistent: true });
  } catch {
    return Object.freeze({
      ok: false,
      exists: false,
      status: WALLET_OWNERSHIP_STATUSES.PENDING_OWNER_VERIFICATION,
      allowedForActiveLive: false,
      code: 'GATE_KV_UNAVAILABLE',
      reason: 'KV_READ_FAILED',
    });
  }

  if (stored === null || stored === undefined) {
    return Object.freeze({
      ok: true,
      exists: false,
      status: WALLET_OWNERSHIP_STATUSES.PENDING_OWNER_VERIFICATION,
      allowedForActiveLive: false,
      code: 'WALLET_OWNERSHIP_PENDING_VERIFICATION',
    });
  }

  const evalRes = evaluateWalletOwnershipGate(stored, options);
  return Object.freeze({
    ...evalRes,
    exists: true,
  });
}
