/**
 * EDGE LICENSE CENTER by AMIRBTC (@EDGE_LicenceBot)
 * Isolated Polygon PoS Native USDC Verifier (`tgcloud/lib/polygonVerifier.js`)
 * Phase 57.2.3 — Scope C (DRY_RUN ONLY — Zero Live RPC / Zero License Issuance)
 *
 * Security & Fail-Closed Guarantees:
 * - Zero default outbound RPC calls: `deps.rpcProvider` MUST be explicitly injected
 *   (Mock RPC in local tests). Calling without a provider fails closed.
 * - Verifies `chainId === 137` (Polygon PoS) strictly from the RPC provider.
 * - Accepts ONLY official Native USDC (`0x3c499c542cef5e3811e1192ce70d8cc03d5c3359`).
 * - Explicitly detects and rejects bridged `USDC.e` (`0x2791bca1f2de4661ed88a30c99a7a9449aa84174`).
 * - Compares receiver, token contract, chainId, and exact micro-USDC amount strictly
 *   against the immutable Order Snapshot (verified via SHA-256 `snapshotHash`).
 * - Reads `minConfirmations` strictly from authoritative server-side configuration.
 * - Enforces single-flight verification lock via `entity_fences` (`lock_slot_key='LOCK'`)
 *   with stale-lease crash recovery, plus atomic `UNIQUE(tx_hash)` enforcement in `payments`.
 * - Timeout or incomplete/malformed RPC responses return `AMBIGUOUS_RETRYABLE` (Fail-Closed).
 * - Never confirms a payment solely because a `txHash` was submitted.
 * - NEVER creates or updates `subscriptions`, `licenses`, or `license_history`.
 */

import { db as defaultSdkDb, kv as defaultSdkKv } from 'sdk';
import { and, eq } from 'sdk/db';
import {
  COMMERCIAL_CHAIN_ID,
  COMMERCIAL_MIN_CONFIRMATIONS,
  COMMERCIAL_TOKEN_CONTRACT,
  COMMERCIAL_TOKEN_DECIMALS,
  canIssuePayableOrder,
  loadCommercialPaymentConfig,
  normalizeEvmAddress,
} from './commercialConfig.js';
import {
  isTerminalOrderStatus,
  verifyOrderSnapshotIntegrity,
} from './commercialOrders.js';
import { bytesToHex } from './trialCrypto.js';
import { auditLogs, entityFences, orders, payments } from '../schema.js';

export const POLYGON_CHAIN_ID = COMMERCIAL_CHAIN_ID;
export const POLYGON_NATIVE_USDC_CONTRACT = COMMERCIAL_TOKEN_CONTRACT;
export const POLYGON_BRIDGED_USDCE_CONTRACT = '0x2791bca1f2de4661ed88a30c99a7a9449aa84174';
export const ERC20_TRANSFER_TOPIC =
  '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
export const ORDER_CREATED_CLOCK_SKEW_SECONDS = 60;
export const DEFAULT_RPC_TIMEOUT_MS = 5_000;
export const VERIFY_LOCK_LEASE_MS = 30_000;

export const VERIFICATION_OUTCOMES = Object.freeze({
  VERIFIED_DRY_RUN: 'VERIFIED_DRY_RUN',
  PENDING_CONFIRMATIONS: 'PENDING_CONFIRMATIONS',
  REJECTED: 'REJECTED',
  AMBIGUOUS_RETRYABLE: 'AMBIGUOUS_RETRYABLE',
});

const TX_HASH_REGEX = /^0x[0-9a-f]{64}$/;
const BLOCK_HASH_REGEX = /^0x[0-9a-f]{64}$/;
const TOPIC_WORD_REGEX = /^0x[0-9a-f]{64}$/;
const UINT256_DATA_REGEX = /^0x[0-9a-f]{64}$/;
const ZERO_ABI_PADDING_12_BYTES = '0'.repeat(24);
const HEX_QUANTITY_REGEX = /^0x[0-9a-f]+$/;
const ORDER_CODE_REGEX = /^EDGE-[A-F0-9]{12}$/;
const VERIFY_LOCK_FENCE_KIND = 'lock';
const VERIFY_LOCK_ENTITY_TYPE = 'order';
const VERIFY_LOCK_SLOT_KEY = 'LOCK';

const ALLOWED_VERIFY_INPUT_KEYS = new Set([
  'orderCode',
  'txHash',
  'userId',
  'telegramId',
]);

function baseDryRunFlags() {
  return {
    paymentMode: 'DRY_RUN',
    subscriptionUpdated: false,
    licenseIssued: false,
  };
}

export function normalizeTxHash(raw) {
  if (typeof raw !== 'string') {
    return null;
  }
  const normalized = raw.trim().toLowerCase();
  if (!TX_HASH_REGEX.test(normalized)) {
    return null;
  }
  return normalized;
}

export function normalizeBlockHash(raw) {
  if (typeof raw !== 'string') {
    return null;
  }
  const normalized = raw.trim().toLowerCase();
  if (!BLOCK_HASH_REGEX.test(normalized)) {
    return null;
  }
  return normalized;
}

function parseHexNonNegativeInteger(raw) {
  if (typeof raw === 'number') {
    return Number.isSafeInteger(raw) && raw >= 0 ? raw : null;
  }
  if (typeof raw !== 'string') {
    return null;
  }
  const clean = raw.trim().toLowerCase();
  if (!HEX_QUANTITY_REGEX.test(clean)) {
    return null;
  }
  try {
    const big = BigInt(clean);
    if (big < 0n || big > BigInt(Number.MAX_SAFE_INTEGER)) {
      return null;
    }
    return Number(big);
  } catch {
    return null;
  }
}

function parseUint256DataStrict(raw) {
  if (typeof raw !== 'string') {
    return null;
  }
  const clean = raw.trim().toLowerCase();
  if (!UINT256_DATA_REGEX.test(clean)) {
    return null;
  }
  try {
    return BigInt(clean);
  } catch {
    return null;
  }
}

function decodeTopicAddress(topic) {
  if (typeof topic !== 'string') {
    return null;
  }
  const clean = topic.trim().toLowerCase();
  if (!TOPIC_WORD_REGEX.test(clean)) {
    return null;
  }
  // Strict ABI validation: first 12 bytes (24 hex chars after '0x') MUST be zero.
  if (clean.slice(2, 26) !== ZERO_ABI_PADDING_12_BYTES) {
    return null;
  }
  return `0x${clean.slice(26)}`;
}

/**
 * Extracts ERC-20 `Transfer(address,address,uint256)` logs separated into
 * official Native USDC vs bridged USDC.e transfers.
 *
 * Phase 57.2.5 Hardening:
 * - Rejects any receipt containing `log.removed === true` (or invalid non-boolean `removed`).
 * - Requires exact `log.topics.length === 3`.
 * - Enforces 12-byte zero ABI padding on `topics[1]` and `topics[2]`.
 * - Enforces exact 66-character `0x` + 64-hex `log.data` (32-byte uint256).
 * - Tracks malformed Native USDC / USDC.e Transfer logs so callers fail closed.
 */
export function inspectReceiptTransfers(receipt) {
  const nativeTransfers = [];
  const bridgedUsdceTransfers = [];
  const malformedNativeTransferLogs = [];
  const malformedUsdceTransferLogs = [];

  if (!receipt || !Array.isArray(receipt.logs)) {
    return {
      ok: false,
      reason: 'RECEIPT_LOGS_MALFORMED',
      removedLogDetected: false,
      nativeTransfers,
      bridgedUsdceTransfers,
      malformedNativeTransferLogs,
      malformedUsdceTransferLogs,
    };
  }

  for (let i = 0; i < receipt.logs.length; i += 1) {
    const log = receipt.logs[i];
    if (!log || typeof log !== 'object' || Array.isArray(log)) {
      return {
        ok: false,
        reason: 'RECEIPT_LOGS_MALFORMED',
        removedLogDetected: false,
        nativeTransfers,
        bridgedUsdceTransfers,
        malformedNativeTransferLogs,
        malformedUsdceTransferLogs,
      };
    }

    if (log.removed === true) {
      return {
        ok: false,
        reason: 'REMOVED_LOG_DETECTED',
        removedLogDetected: true,
        removedLogIndex: i,
        nativeTransfers,
        bridgedUsdceTransfers,
        malformedNativeTransferLogs,
        malformedUsdceTransferLogs,
      };
    }

    if (log.removed !== undefined && log.removed !== false) {
      return {
        ok: false,
        reason: 'RECEIPT_LOG_REMOVED_FLAG_INVALID',
        removedLogDetected: true,
        removedLogIndex: i,
        nativeTransfers,
        bridgedUsdceTransfers,
        malformedNativeTransferLogs,
        malformedUsdceTransferLogs,
      };
    }

    const address = normalizeEvmAddress(log.address);
    if (!address) {
      continue;
    }

    if (!Array.isArray(log.topics) || log.topics.length === 0) {
      continue;
    }

    const topic0 = typeof log.topics[0] === 'string' ? log.topics[0].trim().toLowerCase() : '';
    if (topic0 !== ERC20_TRANSFER_TOPIC) {
      continue;
    }

    const isNativeUsdc = address === POLYGON_NATIVE_USDC_CONTRACT;
    const isBridgedUsdce = address === POLYGON_BRIDGED_USDCE_CONTRACT;
    const recordMalformed = (reason) => {
      if (isNativeUsdc) {
        malformedNativeTransferLogs.push({ logIndex: i, reason });
      } else if (isBridgedUsdce) {
        malformedUsdceTransferLogs.push({ logIndex: i, reason });
      }
    };

    if (log.topics.length !== 3) {
      recordMalformed('INVALID_TOPICS_LENGTH');
      continue;
    }

    const fromAddress = decodeTopicAddress(log.topics[1]);
    const toAddress = decodeTopicAddress(log.topics[2]);
    if (!fromAddress || !toAddress) {
      recordMalformed('INVALID_TOPIC_ADDRESS_PADDING');
      continue;
    }

    const amountUsdcMicro = parseUint256DataStrict(log.data);
    if (amountUsdcMicro === null) {
      recordMalformed('INVALID_TRANSFER_DATA_LENGTH');
      continue;
    }

    const entry = {
      logIndex: i,
      contractAddress: address,
      fromAddress,
      toAddress,
      amountUsdcMicro,
    };

    if (isNativeUsdc) {
      nativeTransfers.push(entry);
    } else if (isBridgedUsdce) {
      bridgedUsdceTransfers.push(entry);
    }
  }

  return {
    ok: true,
    removedLogDetected: false,
    nativeTransfers,
    bridgedUsdceTransfers,
    malformedNativeTransferLogs,
    malformedUsdceTransferLogs,
  };
}

/**
 * Reads authoritative `minConfirmations` strictly from server-side config.
 * Never accepts confirmation thresholds from client input.
 */
export function resolveAuthoritativeMinConfirmations(validatedConfig) {
  if (
    validatedConfig &&
    Number.isInteger(validatedConfig.minConfirmations) &&
    validatedConfig.minConfirmations >= 1
  ) {
    return validatedConfig.minConfirmations;
  }
  return COMMERCIAL_MIN_CONFIRMATIONS;
}

class RpcTimeoutError extends Error {
  constructor(methodName, timeoutMs) {
    super(`RPC call '${methodName}' timed out after ${timeoutMs}ms.`);
    this.name = 'RpcTimeoutError';
    this.code = 'RPC_TIMEOUT';
  }
}

export function isPlatformTimeoutGuaranteed(options = {}) {
  const hasTimers =
    typeof globalThis.setTimeout === 'function' &&
    typeof globalThis.clearTimeout === 'function';
  if (!hasTimers) {
    return false;
  }
  // In tgcloud Cloud Runtime, timers are documented as unsupported; timeout is only
  // reported as guaranteed when the caller explicitly confirms runtime verification.
  return options.platformTimeoutVerified === true;
}

async function callRpcWithTimeout(methodName, fn, timeoutMs) {
  const hasSetTimeout = typeof globalThis.setTimeout === 'function';
  if (!hasSetTimeout) {
    // Cloud-safe fallback when timer APIs are unavailable (timeoutGuaranteed is strictly false)
    return fn();
  }

  let timerId = null;
  try {
    return await Promise.race([
      Promise.resolve().then(() => fn()),
      new Promise((_, reject) => {
        timerId = globalThis.setTimeout(() => {
          reject(new RpcTimeoutError(methodName, timeoutMs));
        }, timeoutMs);
      }),
    ]);
  } finally {
    if (timerId !== null && typeof globalThis.clearTimeout === 'function') {
      globalThis.clearTimeout(timerId);
    }
  }
}

function generateLockHolder() {
  const bytes = new Uint8Array(8);
  globalThis.crypto.getRandomValues(bytes);
  return `vlock_${bytesToHex(bytes)}`;
}

async function acquireVerificationLock(dbClient, orderCode, nowMs, lockHolder) {
  const nowIso = new Date(nowMs).toISOString();
  const expiresAt = new Date(nowMs + VERIFY_LOCK_LEASE_MS).toISOString();

  const inserted = await dbClient
    .insert(entityFences)
    .values({
      fenceKind: VERIFY_LOCK_FENCE_KIND,
      entityType: VERIFY_LOCK_ENTITY_TYPE,
      entityId: orderCode,
      lockSlotKey: VERIFY_LOCK_SLOT_KEY,
      lockHolder,
      state: 'active',
      expiresAt,
      createdAt: nowIso,
      updatedAt: nowIso,
    })
    .onConflictDoNothing()
    .returning();

  if (Array.isArray(inserted) && inserted.length === 1) {
    return { acquired: true, recoveredStaleLock: false };
  }

  const existing = await dbClient
    .select()
    .from(entityFences)
    .where(
      and(
        eq(entityFences.fenceKind, VERIFY_LOCK_FENCE_KIND),
        eq(entityFences.entityType, VERIFY_LOCK_ENTITY_TYPE),
        eq(entityFences.entityId, orderCode),
        eq(entityFences.lockSlotKey, VERIFY_LOCK_SLOT_KEY)
      )
    )
    .get();

  if (!existing) {
    return { acquired: false, reason: 'LOCK_STATE_UNAVAILABLE' };
  }

  const existingExpMs = Date.parse(existing.expiresAt);
  if (Number.isFinite(existingExpMs) && existingExpMs > nowMs) {
    return { acquired: false, reason: 'VERIFICATION_IN_PROGRESS' };
  }

  // Stale lock crash-recovery takeover via atomic CAS
  const taken = await dbClient
    .update(entityFences)
    .set({
      lockHolder,
      state: 'active',
      expiresAt,
      updatedAt: nowIso,
    })
    .where(
      and(
        eq(entityFences.id, existing.id),
        eq(entityFences.lockHolder, existing.lockHolder ?? '')
      )
    )
    .returning();

  if (Array.isArray(taken) && taken.length === 1) {
    return { acquired: true, recoveredStaleLock: true };
  }

  return { acquired: false, reason: 'VERIFICATION_IN_PROGRESS' };
}

async function releaseVerificationLock(dbClient, orderCode, lockHolder) {
  try {
    await dbClient
      .delete(entityFences)
      .where(
        and(
          eq(entityFences.fenceKind, VERIFY_LOCK_FENCE_KIND),
          eq(entityFences.entityType, VERIFY_LOCK_ENTITY_TYPE),
          eq(entityFences.entityId, orderCode),
          eq(entityFences.lockSlotKey, VERIFY_LOCK_SLOT_KEY),
          eq(entityFences.lockHolder, lockHolder)
        )
      )
      .run();
  } catch {
    // Non-fatal: stale lease expiry guarantees eventual recovery
  }
}

async function safeRecordVerifierAudit(dbClient, entry) {
  try {
    await dbClient
      .insert(auditLogs)
      .values({
        actorType: entry.actorType ?? 'system',
        actorId: String(entry.actorId ?? 'polygon_verifier'),
        action: entry.action,
        entityType: 'commercial_payment',
        entityId: String(entry.entityId ?? 'unknown'),
        metadataJson: JSON.stringify(entry.metadata ?? {}),
        createdAt: entry.createdAt,
      })
      .run();
  } catch {
    // Non-fatal: audit write failure must never mask an authoritative rejection
  }
}

/**
 * Pure deterministic receipt evaluator against an immutable order snapshot.
 * Does not touch DB, KV, or network.
 *
 * @param {{
 *   txHash: string,
 *   chainId: number | null,
 *   receipt: any,
 *   latestBlockNumber: number | null,
 *   blockTimestamp?: number | null,
 *   blockHeader?: Record<string, any> | null,
 *   transaction?: Record<string, any> | null,
 *   requireBlockHeader?: boolean,
 *   orderSnapshot: Record<string, any>,
 *   minConfirmations?: number,
 * }} params
 */
export function evaluatePolygonReceiptAgainstSnapshot({
  txHash,
  chainId,
  receipt,
  latestBlockNumber,
  blockTimestamp = undefined,
  blockHeader = undefined,
  transaction = undefined,
  requireBlockHeader = false,
  orderSnapshot,
  minConfirmations = COMMERCIAL_MIN_CONFIRMATIONS,
}) {
  const normalizedHash = normalizeTxHash(txHash);
  if (!normalizedHash) {
    return {
      ok: false,
      outcome: VERIFICATION_OUTCOMES.REJECTED,
      code: 'INVALID_TX_HASH',
      reason: 'TX_HASH_MUST_BE_64_HEX_WITH_0X',
    };
  }

  if (typeof chainId !== 'number' || !Number.isInteger(chainId)) {
    return {
      ok: false,
      outcome: VERIFICATION_OUTCOMES.AMBIGUOUS_RETRYABLE,
      code: 'RPC_INCOMPLETE_RESPONSE',
      reason: 'CHAIN_ID_MISSING_OR_INVALID',
    };
  }

  if (chainId !== POLYGON_CHAIN_ID) {
    return {
      ok: false,
      outcome: VERIFICATION_OUTCOMES.REJECTED,
      code: 'WRONG_CHAIN_ID',
      reason: `EXPECTED_137_GOT_${chainId}`,
    };
  }

  if (receipt === null || receipt === undefined) {
    return {
      ok: false,
      outcome: VERIFICATION_OUTCOMES.AMBIGUOUS_RETRYABLE,
      code: 'RECEIPT_NOT_FOUND',
      reason: 'TX_RECEIPT_NOT_MINED_OR_UNAVAILABLE',
    };
  }

  if (typeof receipt !== 'object' || Array.isArray(receipt)) {
    return {
      ok: false,
      outcome: VERIFICATION_OUTCOMES.AMBIGUOUS_RETRYABLE,
      code: 'RPC_INCOMPLETE_RESPONSE',
      reason: 'RECEIPT_NOT_AN_OBJECT',
    };
  }

  const receiptHash = normalizeTxHash(receipt.transactionHash);
  if (!receiptHash || typeof receipt.status !== 'string' || !Array.isArray(receipt.logs)) {
    return {
      ok: false,
      outcome: VERIFICATION_OUTCOMES.AMBIGUOUS_RETRYABLE,
      code: 'RPC_INCOMPLETE_RESPONSE',
      reason: 'RECEIPT_MISSING_REQUIRED_FIELDS',
    };
  }

  if (receiptHash !== normalizedHash) {
    return {
      ok: false,
      outcome: VERIFICATION_OUTCOMES.REJECTED,
      code: 'RECEIPT_TX_HASH_MISMATCH',
      reason: 'RECEIPT_HASH_DOES_NOT_MATCH_REQUEST',
    };
  }

  const statusClean = receipt.status.trim().toLowerCase();
  if (statusClean !== '0x1' && statusClean !== '0x0') {
    return {
      ok: false,
      outcome: VERIFICATION_OUTCOMES.AMBIGUOUS_RETRYABLE,
      code: 'RPC_INCOMPLETE_RESPONSE',
      reason: 'RECEIPT_STATUS_UNRECOGNIZED',
    };
  }

  if (statusClean === '0x0') {
    return {
      ok: false,
      outcome: VERIFICATION_OUTCOMES.REJECTED,
      code: 'TX_REVERTED',
      reason: 'TRANSACTION_EXECUTION_REVERTED',
    };
  }

  const blockNumber = parseHexNonNegativeInteger(receipt.blockNumber);
  if (blockNumber === null) {
    return {
      ok: false,
      outcome: VERIFICATION_OUTCOMES.AMBIGUOUS_RETRYABLE,
      code: 'RPC_INCOMPLETE_RESPONSE',
      reason: 'BLOCK_NUMBER_MISSING_OR_INVALID',
    };
  }

  // Validate receipt.blockHash whenever present or when a block header is required/provided.
  const hasReceiptBlockHash = receipt.blockHash !== undefined && receipt.blockHash !== null;
  const receiptBlockHash = hasReceiptBlockHash ? normalizeBlockHash(receipt.blockHash) : null;
  if (hasReceiptBlockHash && !receiptBlockHash) {
    return {
      ok: false,
      outcome: VERIFICATION_OUTCOMES.AMBIGUOUS_RETRYABLE,
      code: 'RPC_INCOMPLETE_RESPONSE',
      reason: 'RECEIPT_BLOCK_HASH_INVALID',
    };
  }

  let effectiveBlockTimestamp = blockTimestamp;

  if (blockHeader !== undefined || requireBlockHeader) {
    if (!blockHeader || typeof blockHeader !== 'object' || Array.isArray(blockHeader)) {
      return {
        ok: false,
        outcome: VERIFICATION_OUTCOMES.AMBIGUOUS_RETRYABLE,
        code: 'RPC_INCOMPLETE_RESPONSE',
        reason: 'BLOCK_HEADER_MISSING_OR_INVALID',
      };
    }

    const headerHash = normalizeBlockHash(blockHeader.hash);
    const headerNumber = parseHexNonNegativeInteger(blockHeader.number);
    const headerTimestamp = parseHexNonNegativeInteger(blockHeader.timestamp);

    if (!headerHash || headerNumber === null) {
      return {
        ok: false,
        outcome: VERIFICATION_OUTCOMES.AMBIGUOUS_RETRYABLE,
        code: 'RPC_INCOMPLETE_RESPONSE',
        reason: 'BLOCK_HEADER_FIELDS_INVALID',
      };
    }

    if (!receiptBlockHash) {
      return {
        ok: false,
        outcome: VERIFICATION_OUTCOMES.AMBIGUOUS_RETRYABLE,
        code: 'RPC_INCOMPLETE_RESPONSE',
        reason: 'RECEIPT_BLOCK_HASH_MISSING',
      };
    }

    if (headerNumber !== blockNumber) {
      return {
        ok: false,
        outcome: VERIFICATION_OUTCOMES.AMBIGUOUS_RETRYABLE,
        code: 'BLOCK_NUMBER_MISMATCH',
        reason: 'RECEIPT_BLOCK_NUMBER_DOES_NOT_MATCH_BLOCK_HEADER',
      };
    }

    if (receiptBlockHash !== headerHash) {
      return {
        ok: false,
        outcome: VERIFICATION_OUTCOMES.AMBIGUOUS_RETRYABLE,
        code: 'BLOCK_HASH_MISMATCH',
        reason: 'RECEIPT_BLOCK_HASH_DOES_NOT_MATCH_BLOCK_HEADER',
      };
    }

    if (headerTimestamp !== null && headerTimestamp > 0) {
      if (
        effectiveBlockTimestamp !== undefined &&
        effectiveBlockTimestamp !== null &&
        effectiveBlockTimestamp !== headerTimestamp
      ) {
        return {
          ok: false,
          outcome: VERIFICATION_OUTCOMES.AMBIGUOUS_RETRYABLE,
          code: 'BLOCK_TIMESTAMP_MISMATCH',
          reason: 'BLOCK_TIMESTAMP_DOES_NOT_MATCH_BLOCK_HEADER',
        };
      }
      effectiveBlockTimestamp = headerTimestamp;
    }
  }

  if (transaction !== undefined) {
    if (!transaction || typeof transaction !== 'object' || Array.isArray(transaction)) {
      return {
        ok: false,
        outcome: VERIFICATION_OUTCOMES.AMBIGUOUS_RETRYABLE,
        code: 'RPC_INCOMPLETE_RESPONSE',
        reason: 'TRANSACTION_MISSING_OR_INVALID',
      };
    }
    const txObjHash = normalizeTxHash(transaction.hash);
    const txObjBlockNumber = parseHexNonNegativeInteger(transaction.blockNumber);
    const txObjBlockHash = normalizeBlockHash(transaction.blockHash);
    if (!txObjHash || txObjBlockNumber === null || !txObjBlockHash) {
      return {
        ok: false,
        outcome: VERIFICATION_OUTCOMES.AMBIGUOUS_RETRYABLE,
        code: 'RPC_INCOMPLETE_RESPONSE',
        reason: 'TRANSACTION_FIELDS_INVALID',
      };
    }
    if (txObjHash !== receiptHash) {
      return {
        ok: false,
        outcome: VERIFICATION_OUTCOMES.AMBIGUOUS_RETRYABLE,
        code: 'RPC_INCONSISTENT_RESPONSE',
        reason: 'TX_HASH_DOES_NOT_MATCH_RECEIPT',
      };
    }
    if (txObjBlockNumber !== blockNumber) {
      return {
        ok: false,
        outcome: VERIFICATION_OUTCOMES.AMBIGUOUS_RETRYABLE,
        code: 'BLOCK_NUMBER_MISMATCH',
        reason: 'TX_BLOCK_NUMBER_DOES_NOT_MATCH_RECEIPT',
      };
    }
    if (receiptBlockHash && txObjBlockHash !== receiptBlockHash) {
      return {
        ok: false,
        outcome: VERIFICATION_OUTCOMES.AMBIGUOUS_RETRYABLE,
        code: 'BLOCK_HASH_MISMATCH',
        reason: 'TX_BLOCK_HASH_DOES_NOT_MATCH_RECEIPT',
      };
    }
  }

  if (
    typeof latestBlockNumber !== 'number' ||
    !Number.isInteger(latestBlockNumber) ||
    latestBlockNumber < 0
  ) {
    return {
      ok: false,
      outcome: VERIFICATION_OUTCOMES.AMBIGUOUS_RETRYABLE,
      code: 'RPC_INCOMPLETE_RESPONSE',
      reason: 'LATEST_BLOCK_NUMBER_MISSING_OR_INVALID',
    };
  }

  if (latestBlockNumber < blockNumber) {
    return {
      ok: false,
      outcome: VERIFICATION_OUTCOMES.AMBIGUOUS_RETRYABLE,
      code: 'RPC_INCOMPLETE_RESPONSE',
      reason: 'LATEST_BLOCK_BEHIND_RECEIPT_BLOCK',
    };
  }

  const confirmations = latestBlockNumber - blockNumber + 1;
  if (confirmations < minConfirmations) {
    return {
      ok: false,
      outcome: VERIFICATION_OUTCOMES.PENDING_CONFIRMATIONS,
      code: 'INSUFFICIENT_CONFIRMATIONS',
      reason: `NEED_${minConfirmations}_GOT_${confirmations}`,
      confirmations,
      blockNumber,
      minConfirmations,
    };
  }

  if (
    typeof effectiveBlockTimestamp !== 'number' ||
    !Number.isInteger(effectiveBlockTimestamp) ||
    effectiveBlockTimestamp <= 0
  ) {
    return {
      ok: false,
      outcome: VERIFICATION_OUTCOMES.AMBIGUOUS_RETRYABLE,
      code: 'BLOCK_TIMESTAMP_MISSING',
      reason: 'BLOCK_TIMESTAMP_REQUIRED_FOR_WINDOW_CHECK',
      confirmations,
      blockNumber,
    };
  }

  const orderCreatedSec = Math.floor(Date.parse(orderSnapshot.createdAt) / 1000);
  const orderExpiresSec = Math.floor(Date.parse(orderSnapshot.expiresAt) / 1000);
  if (!Number.isFinite(orderCreatedSec) || !Number.isFinite(orderExpiresSec)) {
    return {
      ok: false,
      outcome: VERIFICATION_OUTCOMES.REJECTED,
      code: 'ORDER_SNAPSHOT_CORRUPTED',
      reason: 'ORDER_TIMESTAMPS_INVALID',
    };
  }

  if (effectiveBlockTimestamp < orderCreatedSec - ORDER_CREATED_CLOCK_SKEW_SECONDS) {
    return {
      ok: false,
      outcome: VERIFICATION_OUTCOMES.REJECTED,
      code: 'TX_PREDATES_ORDER',
      reason: 'TRANSACTION_MINED_BEFORE_ORDER_CREATION',
      blockNumber,
      confirmations,
      blockTimestamp: effectiveBlockTimestamp,
    };
  }

  if (effectiveBlockTimestamp > orderExpiresSec) {
    return {
      ok: false,
      outcome: VERIFICATION_OUTCOMES.REJECTED,
      code: 'TX_AFTER_ORDER_EXPIRY',
      reason: 'TRANSACTION_MINED_AFTER_ORDER_EXPIRY',
      blockNumber,
      confirmations,
      blockTimestamp: effectiveBlockTimestamp,
    };
  }

  const inspected = inspectReceiptTransfers(receipt);
  if (!inspected.ok) {
    if (inspected.removedLogDetected) {
      return {
        ok: false,
        outcome: VERIFICATION_OUTCOMES.REJECTED,
        code: 'REMOVED_LOG_DETECTED',
        reason: inspected.reason,
        blockNumber,
        confirmations,
      };
    }
    return {
      ok: false,
      outcome: VERIFICATION_OUTCOMES.AMBIGUOUS_RETRYABLE,
      code: 'RPC_INCOMPLETE_RESPONSE',
      reason: inspected.reason ?? 'RECEIPT_LOGS_MALFORMED',
    };
  }

  // Fail closed if any Native USDC Transfer event has invalid ABI encoding / length / padding.
  if (inspected.malformedNativeTransferLogs.length > 0) {
    const firstMalformed = inspected.malformedNativeTransferLogs[0];
    return {
      ok: false,
      outcome: VERIFICATION_OUTCOMES.REJECTED,
      code: 'MALFORMED_TRANSFER_LOG',
      reason: firstMalformed.reason,
      blockNumber,
      confirmations,
    };
  }

  if (inspected.nativeTransfers.length === 0) {
    if (inspected.bridgedUsdceTransfers.length > 0) {
      return {
        ok: false,
        outcome: VERIFICATION_OUTCOMES.REJECTED,
        code: 'BRIDGED_USDCE_NOT_ACCEPTED',
        reason: 'ONLY_NATIVE_USDC_POLYGON_ACCEPTED',
        blockNumber,
        confirmations,
      };
    }
    return {
      ok: false,
      outcome: VERIFICATION_OUTCOMES.REJECTED,
      code: 'NO_MATCHING_NATIVE_USDC_TRANSFER',
      reason: 'NO_OFFICIAL_NATIVE_USDC_TRANSFER_LOG',
      blockNumber,
      confirmations,
    };
  }

  const expectedReceiver = normalizeEvmAddress(orderSnapshot.receiverWallet);
  const expectedAmountBig = BigInt(orderSnapshot.payableAmountUsdcMicro);
  const expectedSender = orderSnapshot.expectedSenderWallet
    ? normalizeEvmAddress(orderSnapshot.expectedSenderWallet)
    : null;

  // 1. Keep ONLY official Native USDC transfers to the exact expected receiver.
  const toReceiverTransfers = inspected.nativeTransfers.filter(
    (t) => t.toAddress === expectedReceiver
  );

  if (toReceiverTransfers.length === 0) {
    return {
      ok: false,
      outcome: VERIFICATION_OUTCOMES.REJECTED,
      code: 'WRONG_RECEIVER',
      reason: 'TRANSFER_RECEIVER_DOES_NOT_MATCH_ORDER_SNAPSHOT',
      blockNumber,
      confirmations,
    };
  }

  // 2. Apply expectedSenderWallet filter BEFORE picking an exact amount match.
  //    Prevents an unrelated sender's equal-amount transfer from shadowing or failing
  //    the legitimate sender's transfer inside a multi-event transaction.
  const candidateTransfers = expectedSender
    ? toReceiverTransfers.filter((t) => t.fromAddress === expectedSender)
    : toReceiverTransfers;

  if (candidateTransfers.length === 0) {
    return {
      ok: false,
      outcome: VERIFICATION_OUTCOMES.REJECTED,
      code: 'SENDER_WALLET_MISMATCH',
      reason: 'TRANSFER_SENDER_DOES_NOT_MATCH_EXPECTED_WALLET',
      blockNumber,
      confirmations,
    };
  }

  // 3. Enforce single-transfer exact-amount policy (never sum split transfers).
  const exactMatches = candidateTransfers.filter(
    (t) => t.amountUsdcMicro === expectedAmountBig
  );

  if (exactMatches.length === 0) {
    const totalCandidateAmount = candidateTransfers.reduce(
      (sum, t) => sum + t.amountUsdcMicro,
      0n
    );
    if (candidateTransfers.length > 1 && totalCandidateAmount === expectedAmountBig) {
      return {
        ok: false,
        outcome: VERIFICATION_OUTCOMES.REJECTED,
        code: 'SPLIT_PAYMENT_NOT_ACCEPTED',
        reason: 'MULTIPLE_TRANSFERS_DO_NOT_SATISFY_SINGLE_TRANSFER_EXACT_AMOUNT_POLICY',
        blockNumber,
        confirmations,
      };
    }
    const maxTransfer = candidateTransfers.reduce(
      (max, t) => (t.amountUsdcMicro > max ? t.amountUsdcMicro : max),
      0n
    );
    const isUnderpaid = maxTransfer < expectedAmountBig;
    return {
      ok: false,
      outcome: VERIFICATION_OUTCOMES.REJECTED,
      code: isUnderpaid ? 'UNDERPAID_AMOUNT' : 'OVERPAID_AMOUNT',
      reason: isUnderpaid
        ? 'TRANSFER_AMOUNT_LESS_THAN_ORDER_SNAPSHOT'
        : 'TRANSFER_AMOUNT_GREATER_THAN_ORDER_SNAPSHOT',
      blockNumber,
      confirmations,
    };
  }

  if (exactMatches.length > 1) {
    return {
      ok: false,
      outcome: VERIFICATION_OUTCOMES.REJECTED,
      code: 'AMBIGUOUS_MULTIPLE_MATCHING_TRANSFERS',
      reason: 'MULTIPLE_IDENTICAL_EXACT_AMOUNT_TRANSFERS_TO_RECEIVER',
      blockNumber,
      confirmations,
    };
  }

  const exactAmountMatch = exactMatches[0];

  return {
    ok: true,
    outcome: VERIFICATION_OUTCOMES.VERIFIED_DRY_RUN,
    code: 'VERIFIED_DRY_RUN',
    reason: 'ONCHAIN_TRANSFER_MATCHES_ORDER_SNAPSHOT_DRY_RUN_ONLY',
    txHash: normalizedHash,
    chainId: POLYGON_CHAIN_ID,
    tokenContract: POLYGON_NATIVE_USDC_CONTRACT,
    senderAddress: exactAmountMatch.fromAddress,
    receiverAddress: exactAmountMatch.toAddress,
    amountUsdcMicro: Number(exactAmountMatch.amountUsdcMicro),
    blockNumber,
    blockHash: receiptBlockHash,
    blockTimestamp: effectiveBlockTimestamp,
    confirmations,
    minConfirmations,
  };
}

/**
 * Full DRY_RUN verification orchestration combining:
 * - Server-side config validation (`PENDING_OWNER_VERIFICATION` & `DISABLED` fail closed)
 * - Ownership & immutable snapshot integrity verification
 * - Single-flight `entity_fences` verification lock (with stale-lease recovery)
 * - Duplicate `txHash` prevention (pre-check + atomic `UNIQUE(tx_hash)` insert)
 * - Mock/injected `rpcProvider` calls with strict timeout & incomplete-response handling
 * - ZERO Subscription or License issuance in all paths
 *
 * @param {Record<string, any>} input
 * @param {Record<string, any>} [deps]
 * @returns {Promise<Record<string, any>>}
 */
export async function verifyPolygonPaymentWithRpc(input, deps = {}) {
  const dbClient = deps.db ?? defaultSdkDb;
  const kvClient = deps.kv ?? defaultSdkKv;
  const rpcProvider = deps.rpcProvider ?? null;
  const rpcTimeoutMs =
    Number.isInteger(deps.rpcTimeoutMs) && deps.rpcTimeoutMs > 0
      ? deps.rpcTimeoutMs
      : DEFAULT_RPC_TIMEOUT_MS;
  const nowMs = typeof deps.nowMs === 'function' ? deps.nowMs() : Date.now();
  const nowIso = new Date(nowMs).toISOString();

  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return {
      ok: false,
      outcome: VERIFICATION_OUTCOMES.REJECTED,
      code: 'INVALID_REQUEST',
      reason: 'INPUT_MUST_BE_PLAIN_OBJECT',
      ...baseDryRunFlags(),
    };
  }

  for (const key of Object.keys(input)) {
    if (!ALLOWED_VERIFY_INPUT_KEYS.has(key)) {
      return {
        ok: false,
        outcome: VERIFICATION_OUTCOMES.REJECTED,
        code: 'CLIENT_VERIFICATION_OVERRIDE_FORBIDDEN',
        reason: `FIELD_NOT_ALLOWED:${key}`,
        ...baseDryRunFlags(),
      };
    }
  }

  const orderCode = typeof input.orderCode === 'string' ? input.orderCode.trim().toUpperCase() : '';
  if (!ORDER_CODE_REGEX.test(orderCode)) {
    return {
      ok: false,
      outcome: VERIFICATION_OUTCOMES.REJECTED,
      code: 'INVALID_ORDER_CODE',
      reason: 'ORDER_CODE_MALFORMED',
      ...baseDryRunFlags(),
    };
  }

  const txHash = normalizeTxHash(input.txHash);
  if (!txHash) {
    return {
      ok: false,
      outcome: VERIFICATION_OUTCOMES.REJECTED,
      code: 'INVALID_TX_HASH',
      reason: 'TX_HASH_MUST_BE_64_HEX_WITH_0X',
      ...baseDryRunFlags(),
    };
  }

  const userId = input.userId;
  const telegramId = String(input.telegramId ?? '').trim();
  if (!Number.isInteger(userId) || userId <= 0 || !/^\d{4,20}$/.test(telegramId)) {
    return {
      ok: false,
      outcome: VERIFICATION_OUTCOMES.REJECTED,
      code: 'INVALID_IDENTITY',
      reason: 'USER_OR_TELEGRAM_ID_INVALID',
      ...baseDryRunFlags(),
    };
  }

  // Never allow live RPC calls by default. Supports either:
  // (a) Strict Adapter mode (`getChainId`, `getTransactionByHash`, `getTransactionReceipt`, `getBlockByNumber`), OR
  // (b) Legacy mock provider mode (`getChainId`, `getTransactionReceipt`, `getLatestBlockNumber`, `getBlockTimestamp`).
  const isStrictAdapterMode =
    !!rpcProvider &&
    typeof rpcProvider.getChainId === 'function' &&
    typeof rpcProvider.getTransactionByHash === 'function' &&
    typeof rpcProvider.getTransactionReceipt === 'function' &&
    typeof rpcProvider.getBlockByNumber === 'function';

  const isLegacyMockMode =
    !isStrictAdapterMode &&
    !!rpcProvider &&
    typeof rpcProvider.getChainId === 'function' &&
    typeof rpcProvider.getTransactionReceipt === 'function' &&
    typeof rpcProvider.getLatestBlockNumber === 'function' &&
    typeof rpcProvider.getBlockTimestamp === 'function';

  const adapterTimeoutGuaranteed =
    rpcProvider &&
    rpcProvider.capabilities &&
    typeof rpcProvider.capabilities.timeoutGuaranteed === 'boolean'
      ? rpcProvider.capabilities.timeoutGuaranteed
      : isPlatformTimeoutGuaranteed({
          platformTimeoutVerified: deps.platformTimeoutVerified === true,
        });

  if (!isStrictAdapterMode && !isLegacyMockMode) {
    return {
      ok: false,
      outcome: VERIFICATION_OUTCOMES.AMBIGUOUS_RETRYABLE,
      code: 'RPC_PROVIDER_NOT_CONFIGURED',
      reason: 'LIVE_POLYGON_RPC_DISABLED_IN_PHASE_57_2_5',
      timeoutGuaranteed: false,
      ...baseDryRunFlags(),
    };
  }

  // 1. Fail-closed server-side commercial config check
  const configLoaded = await loadCommercialPaymentConfig(kvClient, { consistent: true });
  if (!configLoaded.ok) {
    return {
      ok: false,
      outcome: VERIFICATION_OUTCOMES.AMBIGUOUS_RETRYABLE,
      code: configLoaded.code,
      reason: configLoaded.reason,
      ...baseDryRunFlags(),
    };
  }
  if (!configLoaded.exists) {
    return {
      ok: false,
      outcome: VERIFICATION_OUTCOMES.REJECTED,
      code: 'CONFIG_MISSING',
      reason: 'COMMERCIAL_PAYMENT_CONFIG_NOT_PROVISIONED',
      ...baseDryRunFlags(),
    };
  }

  const cfgEligibility = canIssuePayableOrder(configLoaded.config, { paymentMode: 'DRY_RUN' });
  if (!cfgEligibility.ok) {
    return {
      ok: false,
      outcome: VERIFICATION_OUTCOMES.REJECTED,
      code: cfgEligibility.code,
      reason: cfgEligibility.reason,
      ...baseDryRunFlags(),
    };
  }

  const minConfirmations = resolveAuthoritativeMinConfirmations(cfgEligibility.config);

  // 2. Load & authorize order + verify immutable snapshot hash
  const orderRow = await dbClient.select().from(orders).where(eq(orders.orderCode, orderCode)).get();
  if (!orderRow || orderRow.userId !== userId || String(orderRow.telegramId) !== telegramId) {
    return {
      ok: false,
      outcome: VERIFICATION_OUTCOMES.REJECTED,
      code: 'ORDER_NOT_FOUND',
      reason: 'ORDER_NOT_FOUND_OR_NOT_OWNED',
      ...baseDryRunFlags(),
    };
  }

  if (isTerminalOrderStatus(orderRow.status)) {
    return {
      ok: false,
      outcome: VERIFICATION_OUTCOMES.REJECTED,
      code: 'ORDER_NOT_PAYABLE',
      reason: `ORDER_TERMINAL_${String(orderRow.status).toUpperCase()}`,
      ...baseDryRunFlags(),
    };
  }

  const integrity = await verifyOrderSnapshotIntegrity(orderRow);
  if (!integrity.ok) {
    return {
      ok: false,
      outcome: VERIFICATION_OUTCOMES.REJECTED,
      code: 'ORDER_SNAPSHOT_CORRUPTED',
      reason: 'SNAPSHOT_HASH_MISMATCH',
      ...baseDryRunFlags(),
    };
  }

  if (
    orderRow.chainId !== POLYGON_CHAIN_ID ||
    normalizeEvmAddress(orderRow.tokenContract) !== POLYGON_NATIVE_USDC_CONTRACT ||
    orderRow.tokenDecimals !== COMMERCIAL_TOKEN_DECIMALS ||
    !normalizeEvmAddress(orderRow.receiverWallet)
  ) {
    return {
      ok: false,
      outcome: VERIFICATION_OUTCOMES.REJECTED,
      code: 'ORDER_SNAPSHOT_CORRUPTED',
      reason: 'ORDER_SNAPSHOT_NETWORK_OR_TOKEN_INVALID',
      ...baseDryRunFlags(),
    };
  }

  // 3. Acquire single-flight verification lock (`entity_fences`)
  const lockHolder = generateLockHolder();
  const lockRes = await acquireVerificationLock(dbClient, orderCode, nowMs, lockHolder);
  if (!lockRes.acquired) {
    return {
      ok: false,
      outcome: VERIFICATION_OUTCOMES.AMBIGUOUS_RETRYABLE,
      code: 'VERIFICATION_IN_PROGRESS',
      reason: lockRes.reason ?? 'CONCURRENT_VERIFICATION_ACTIVE',
      ...baseDryRunFlags(),
    };
  }

  try {
    // 4. Reject duplicate TxHash BEFORE calling RPC
    const existingTx = await dbClient
      .select()
      .from(payments)
      .where(eq(payments.txHash, txHash))
      .get();
    if (existingTx) {
      return {
        ok: false,
        outcome: VERIFICATION_OUTCOMES.REJECTED,
        code: 'DUPLICATE_TX_HASH',
        reason: 'TX_HASH_ALREADY_RECORDED',
        ...baseDryRunFlags(),
      };
    }

    // Check if order already has an active recorded payment
    const existingOrderPayment = await dbClient
      .select()
      .from(payments)
      .where(and(eq(payments.orderId, orderRow.id), eq(payments.activeSlotKey, 'ACTIVE')))
      .get();
    if (existingOrderPayment) {
      return {
        ok: false,
        outcome: VERIFICATION_OUTCOMES.REJECTED,
        code: 'ORDER_PAYMENT_ALREADY_RECORDED',
        reason: 'ORDER_ALREADY_HAS_ACTIVE_PAYMENT',
        ...baseDryRunFlags(),
      };
    }

    // 5. Execute bounded RPC calls (Fail-Closed on timeout, redirect, 429, or incomplete/inconsistent response)
    let chainId;
    let transaction;
    let receipt;
    let latestBlockNumber;
    let blockTimestamp = null;
    let blockHeader;

    const mapAdapterFailure = (res) => {
      const code = res.code ?? 'RPC_ERROR';
      const status = typeof res.status === 'number' ? res.status : undefined;
      const retryAfterSec =
        typeof res.retryAfterSec === 'number' && Number.isInteger(res.retryAfterSec) && res.retryAfterSec >= 0
          ? res.retryAfterSec
          : null;

      // Security & deterministic non-retryable errors MUST remain REJECTED with retryable: false.
      const isNonRetryableHttp = status === 401 || status === 403 || status === 404;
      const isExplicitlyNonRetryable = res.retryable === false;
      const isHardSecurityError =
        code === 'REMOVED_LOG_DETECTED' ||
        code === 'RPC_REDIRECT_BLOCKED' ||
        code === 'RPC_RESPONSE_TOO_LARGE';

      if (code === 'RPC_RATE_LIMITED' || status === 429) {
        const canRetry429 = retryAfterSec !== null && res.retryable !== false;
        return {
          ok: false,
          outcome: canRetry429
            ? VERIFICATION_OUTCOMES.AMBIGUOUS_RETRYABLE
            : VERIFICATION_OUTCOMES.REJECTED,
          code,
          reason: canRetry429
            ? res.reason ?? 'HTTP_429_TOO_MANY_REQUESTS'
            : 'HTTP_429_MISSING_VALID_RETRY_AFTER',
          retryable: canRetry429,
          ...(status !== undefined ? { status } : {}),
          ...(retryAfterSec !== null ? { retryAfterSec } : {}),
          timeoutGuaranteed:
            typeof res.timeoutGuaranteed === 'boolean'
              ? res.timeoutGuaranteed
              : adapterTimeoutGuaranteed,
          ...baseDryRunFlags(),
        };
      }

      if (isHardSecurityError || isNonRetryableHttp || isExplicitlyNonRetryable) {
        return {
          ok: false,
          outcome: VERIFICATION_OUTCOMES.REJECTED,
          code,
          reason: res.reason ?? 'RPC_ADAPTER_FAILED_NON_RETRYABLE',
          retryable: false,
          ...(status !== undefined ? { status } : {}),
          timeoutGuaranteed:
            typeof res.timeoutGuaranteed === 'boolean'
              ? res.timeoutGuaranteed
              : adapterTimeoutGuaranteed,
          ...baseDryRunFlags(),
        };
      }

      return {
        ok: false,
        outcome: VERIFICATION_OUTCOMES.AMBIGUOUS_RETRYABLE,
        code,
        reason: res.reason ?? 'RPC_ADAPTER_FAILED',
        retryable: true,
        ...(status !== undefined ? { status } : {}),
        ...(res.retryAfterSec !== undefined ? { retryAfterSec: res.retryAfterSec } : {}),
        timeoutGuaranteed:
          typeof res.timeoutGuaranteed === 'boolean'
            ? res.timeoutGuaranteed
            : adapterTimeoutGuaranteed,
        ...baseDryRunFlags(),
      };
    };

    const unwrapAdapterResult = (raw) => {
      if (raw && typeof raw === 'object' && !Array.isArray(raw) && typeof raw.ok === 'boolean') {
        if (!raw.ok) {
          return { failed: true, failure: mapAdapterFailure(raw) };
        }
        return { failed: false, value: raw.value };
      }
      return { failed: false, value: raw };
    };

    try {
      const chainRes = unwrapAdapterResult(
        await callRpcWithTimeout('getChainId', () => rpcProvider.getChainId(), rpcTimeoutMs)
      );
      if (chainRes.failed) {
        return chainRes.failure;
      }
      chainId = chainRes.value;
      if (typeof chainId !== 'number' || !Number.isInteger(chainId)) {
        return {
          ok: false,
          outcome: VERIFICATION_OUTCOMES.AMBIGUOUS_RETRYABLE,
          code: 'RPC_INCOMPLETE_RESPONSE',
          reason: 'CHAIN_ID_MISSING_OR_INVALID',
          timeoutGuaranteed: adapterTimeoutGuaranteed,
          ...baseDryRunFlags(),
        };
      }
      if (chainId !== POLYGON_CHAIN_ID) {
        return {
          ok: false,
          outcome: VERIFICATION_OUTCOMES.REJECTED,
          code: 'WRONG_CHAIN_ID',
          reason: `EXPECTED_137_GOT_${chainId}`,
          timeoutGuaranteed: adapterTimeoutGuaranteed,
          ...baseDryRunFlags(),
        };
      }

      if (isStrictAdapterMode) {
        const txRes = unwrapAdapterResult(
          await callRpcWithTimeout(
            'getTransactionByHash',
            () => rpcProvider.getTransactionByHash(txHash),
            rpcTimeoutMs
          )
        );
        if (txRes.failed) {
          return txRes.failure;
        }
        transaction = txRes.value;
      }

      const receiptRes = unwrapAdapterResult(
        await callRpcWithTimeout(
          'getTransactionReceipt',
          () => rpcProvider.getTransactionReceipt(txHash),
          rpcTimeoutMs
        )
      );
      if (receiptRes.failed) {
        return receiptRes.failure;
      }
      receipt = receiptRes.value;
      if (receipt === null || receipt === undefined) {
        return {
          ok: false,
          outcome: VERIFICATION_OUTCOMES.AMBIGUOUS_RETRYABLE,
          code: 'RECEIPT_NOT_FOUND',
          reason: 'TX_RECEIPT_NOT_MINED_OR_UNAVAILABLE',
          timeoutGuaranteed: adapterTimeoutGuaranteed,
          ...baseDryRunFlags(),
        };
      }

      if (isStrictAdapterMode) {
        const latestRes = unwrapAdapterResult(
          await callRpcWithTimeout(
            'getBlockByNumber(latest)',
            () => rpcProvider.getBlockByNumber('latest', false),
            rpcTimeoutMs
          )
        );
        if (latestRes.failed) {
          return latestRes.failure;
        }
        const latestBlockObj = latestRes.value;
        latestBlockNumber =
          latestBlockObj && typeof latestBlockObj === 'object'
            ? parseHexNonNegativeInteger(latestBlockObj.number)
            : null;

        if (receipt && typeof receipt.blockNumber === 'string') {
          const headerRes = unwrapAdapterResult(
            await callRpcWithTimeout(
              'getBlockByNumber',
              () => rpcProvider.getBlockByNumber(receipt.blockNumber, false),
              rpcTimeoutMs
            )
          );
          if (headerRes.failed) {
            return headerRes.failure;
          }
          blockHeader = headerRes.value;
          blockTimestamp =
            blockHeader && typeof blockHeader === 'object'
              ? parseHexNonNegativeInteger(blockHeader.timestamp)
              : null;
        } else {
          blockHeader = null;
        }
      } else {
        latestBlockNumber = await callRpcWithTimeout(
          'getLatestBlockNumber',
          () => rpcProvider.getLatestBlockNumber(),
          rpcTimeoutMs
        );

        if (receipt && typeof receipt.blockNumber === 'string') {
          blockTimestamp = await callRpcWithTimeout(
            'getBlockTimestamp',
            () => rpcProvider.getBlockTimestamp(receipt.blockNumber),
            rpcTimeoutMs
          );
        }
      }
    } catch (err) {
      if (err && err.code === 'RPC_TIMEOUT') {
        return {
          ok: false,
          outcome: VERIFICATION_OUTCOMES.AMBIGUOUS_RETRYABLE,
          code: 'RPC_TIMEOUT',
          reason: 'RPC_CALL_TIMED_OUT',
          timeoutGuaranteed: adapterTimeoutGuaranteed,
          ...baseDryRunFlags(),
        };
      }
      return {
        ok: false,
        outcome: VERIFICATION_OUTCOMES.AMBIGUOUS_RETRYABLE,
        code: 'RPC_ERROR',
        reason: 'RPC_PROVIDER_ERROR',
        timeoutGuaranteed: adapterTimeoutGuaranteed,
        ...baseDryRunFlags(),
      };
    }

    // 6. Deterministic on-chain validation against immutable order snapshot
    const evalResult = evaluatePolygonReceiptAgainstSnapshot({
      txHash,
      chainId,
      receipt,
      latestBlockNumber,
      blockTimestamp,
      ...(isStrictAdapterMode ? { blockHeader, transaction, requireBlockHeader: true } : {}),
      orderSnapshot: {
        receiverWallet: orderRow.receiverWallet,
        expectedSenderWallet: orderRow.expectedSenderWallet ?? null,
        payableAmountUsdcMicro: orderRow.payableAmountUsdcMicro,
        createdAt: orderRow.createdAt,
        expiresAt: orderRow.expiresAt,
      },
      minConfirmations,
    });

    if (!evalResult.ok) {
      await safeRecordVerifierAudit(dbClient, {
        actorId: telegramId,
        action:
          evalResult.outcome === VERIFICATION_OUTCOMES.PENDING_CONFIRMATIONS
            ? 'PAYMENT_DRY_RUN_PENDING_CONFIRMATIONS'
            : evalResult.outcome === VERIFICATION_OUTCOMES.AMBIGUOUS_RETRYABLE
              ? 'PAYMENT_DRY_RUN_AMBIGUOUS'
              : 'PAYMENT_DRY_RUN_REJECTED',
        entityId: orderCode,
        metadata: {
          code: evalResult.code,
          outcome: evalResult.outcome,
          txHashPrefix: txHash.slice(0, 14),
        },
        createdAt: nowIso,
      });
      return {
        ...evalResult,
        timeoutGuaranteed: adapterTimeoutGuaranteed,
        ...baseDryRunFlags(),
      };
    }

    // 7. Atomically persist DRY_RUN verified payment record (`status='verifying'`)
    //    NEVER marks order confirmed and NEVER issues Subscription or License!
    const insertedPayments = await dbClient
      .insert(payments)
      .values({
        orderId: orderRow.id,
        orderCode: orderRow.orderCode,
        userId: orderRow.userId,
        telegramId: String(orderRow.telegramId),
        txHash: evalResult.txHash,
        activeSlotKey: 'ACTIVE',
        chainId: evalResult.chainId,
        network: orderRow.network,
        tokenContract: evalResult.tokenContract,
        senderAddress: evalResult.senderAddress,
        receiverAddress: evalResult.receiverAddress,
        amountUsdcMicro: evalResult.amountUsdcMicro,
        blockNumber: evalResult.blockNumber,
        confirmations: evalResult.confirmations,
        status: 'verifying',
        verificationNote: 'DRY_RUN_VERIFIED_NO_LICENSE_ISSUED',
        verifiedAt: nowIso,
        createdAt: nowIso,
        updatedAt: nowIso,
      })
      .onConflictDoNothing()
      .returning();

    if (!Array.isArray(insertedPayments) || insertedPayments.length !== 1) {
      const racedTx = await dbClient
        .select()
        .from(payments)
        .where(eq(payments.txHash, evalResult.txHash))
        .get();
      return {
        ok: false,
        outcome: VERIFICATION_OUTCOMES.REJECTED,
        code: racedTx ? 'DUPLICATE_TX_HASH' : 'ORDER_PAYMENT_ALREADY_RECORDED',
        reason: racedTx ? 'TX_HASH_ALREADY_RECORDED' : 'ORDER_ALREADY_HAS_ACTIVE_PAYMENT',
        ...baseDryRunFlags(),
      };
    }

    await safeRecordVerifierAudit(dbClient, {
      actorId: telegramId,
      action: 'PAYMENT_DRY_RUN_VERIFIED',
      entityId: orderCode,
      metadata: {
        txHashPrefix: evalResult.txHash.slice(0, 14),
        chainId: evalResult.chainId,
        blockNumber: evalResult.blockNumber,
        confirmations: evalResult.confirmations,
        amountUsdcMicro: evalResult.amountUsdcMicro,
        licenseIssued: false,
        subscriptionUpdated: false,
      },
      createdAt: nowIso,
    });

    return {
      ok: true,
      outcome: VERIFICATION_OUTCOMES.VERIFIED_DRY_RUN,
      code: 'VERIFIED_DRY_RUN',
      reason: 'DRY_RUN_VERIFIED_NO_LICENSE_ISSUED',
      recoveredStaleLock: lockRes.recoveredStaleLock,
      orderCode: orderRow.orderCode,
      payment: Object.freeze({
        txHash: insertedPayments[0].txHash,
        status: insertedPayments[0].status,
        chainId: insertedPayments[0].chainId,
        tokenContract: insertedPayments[0].tokenContract,
        senderAddress: insertedPayments[0].senderAddress,
        receiverAddress: insertedPayments[0].receiverAddress,
        amountUsdcMicro: insertedPayments[0].amountUsdcMicro,
        blockNumber: insertedPayments[0].blockNumber,
        confirmations: insertedPayments[0].confirmations,
        verificationNote: insertedPayments[0].verificationNote,
      }),
      timeoutGuaranteed: adapterTimeoutGuaranteed,
      ...baseDryRunFlags(),
    };
  } finally {
    await releaseVerificationLock(dbClient, orderCode, lockHolder);
  }
}
