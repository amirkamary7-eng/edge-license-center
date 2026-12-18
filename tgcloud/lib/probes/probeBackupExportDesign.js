/**
 * EDGE LICENSE CENTER by AMIRBTC — Phase 1.8.5.1.23.5
 * Probe Backup/Restore: Cross-Invocation Resumable Encrypted Export/Restore & Tamper Verification
 * (`tgcloud/lib/probes/probeBackupExportDesign.js`)
 *
 * Design Correction E compliance:
 * 1. Guards `PRAGMA quick_check` / `PRAGMA integrity_check` capability without crashing if unsupported.
 * 2. Guards `UPDATE sqlite_sequence` capability AND explicitly verifies monotonic AUTOINCREMENT
 *    behavior by inserting a canary row after restore, confirming `seq_id > maxRestoredSeqId`,
 *    then deleting the canary row.
 * 3. Splits execution into separate resumable cross-invocation actions:
 *    - `backup_seed`
 *    - `export_step` (resumable per table/page via `stg_probe_control` `kind='backup_checkpoint'`)
 *    - `verify_archive` (verifies manifest, Ed25519 signature, SHA-256 hashes, AAD & ALL chunks
 *      BEFORE any synthetic data is touched)
 *    - `restore_step` (refuses to mutate unless `verify_archive` succeeded for the exact archive digest;
 *      restores resumably per chunk across invocations; preserves existing data if verification fails)
 *    - `verify_integrity` (verifies exact row counts, digests, parent-child FK consistency,
 *      guarded PRAGMA integrity check, and post-restore monotonic AUTOINCREMENT check)
 *    - `tamper_tests` (verifies chunk tamper, manifest tamper, AAD swap, and signature tamper all fail
 *      WITHOUT mutating live synthetic rows)
 *    - `key_rotation_test` (verifies key rotation between key_v1 and key_v2)
 *    - `unknown_table_check` (verifies unknown/production table names in archives are rejected)
 *    - `cleanup` (removes all synthetic backup rows and `stg:backup:*` KV keys for `runId`)
 * 4. Enforces strict `<= 25 KB` (`25_600` bytes) encrypted chunk size cap stored ONLY under `stg:backup:*` KV keys.
 * 5. Zero access to production tables (`users`, `devices`, `trial_activations`, `request_nonces`, `audit_logs`)
 *    or production KV keys (`secrets:*`, `config:*`).
 */

import { db as defaultSdkDb, kv as defaultSdkKv } from 'sdk';
import { eq, and, asc, sql } from 'sdk/db';
import {
  stgBackupParents,
  stgBackupChildren,
  stgBackupAuto,
  stgProbeControl,
} from '../../schema.js';
import { SYNTHETIC_BACKUP_TABLE_INVENTORY } from '../schemaMetadata.js';
import {
  PROBE_SUITE_VERSION,
  assertSyntheticRunId,
  assertAllowedAction,
  assertSyntheticKvKey,
  assertSyntheticTableName,
  deleteSyntheticKvKey,
  nowClock,
  serializeSafeError,
  isKvRateLimitedError,
  isKvNotFoundError,
  canonicalJsonStringify,
  bytesToBase64Url,
  base64UrlToBytes,
  sha256Hex,
} from './stagingGuard.js';

export const BACKUP_MAX_CHUNK_BYTES = 25_600; // Strict <= 25 KB KV chunk ceiling
/**
 * SECURITY BOUNDARY LABEL:
 * Storing ephemeral probe encryption keys in the same synthetic KV namespace as encrypted chunks
 * (`stg:backup:<runId>:ephemeral_keys`) is STRICTLY for synthetic probe validation ONLY.
 * It is NOT acceptable for production commercial backup key custody (production backups MUST store
 * decryption/verification keys externally outside the backup storage medium).
 */
export const SYNTHETIC_KEY_CUSTODY_MODE = 'SYNTHETIC_ONLY_NOT_FOR_COMMERCIAL_BACKUP';
const BACKUP_CHECKPOINT_KIND = 'backup_checkpoint';
const MAX_CLEANUP_CHUNK_SCAN = 2048;
const BACKUP_ALLOWED_ACTIONS = new Set([
  'backup_seed',
  'export_step',
  'verify_archive',
  'restore_step',
  'verify_integrity',
  'tamper_tests',
  'key_rotation_test',
  'unknown_table_check',
  'cleanup',
]);

const TABLE_MAP = Object.freeze({
  stg_backup_parents: stgBackupParents,
  stg_backup_children: stgBackupChildren,
  stg_backup_auto: stgBackupAuto,
});

const BACKUP_PK_TARGET_MAP = Object.freeze({
  stg_backup_parents: stgBackupParents.id,
  stg_backup_children: stgBackupChildren.id,
  stg_backup_auto: stgBackupAuto.seqId,
});

function kvKeyPrefix(runId) {
  return `stg:backup:${runId}`;
}

function kvMetaKey(runId) {
  return assertSyntheticKvKey(`${kvKeyPrefix(runId)}:meta`);
}

function kvManifestKey(runId) {
  return assertSyntheticKvKey(`${kvKeyPrefix(runId)}:manifest`);
}

function kvChunkKey(runId, chunkIndex) {
  return assertSyntheticKvKey(`${kvKeyPrefix(runId)}:chunk:${chunkIndex}`);
}

function kvKeysBundleKey(runId) {
  return assertSyntheticKvKey(`${kvKeyPrefix(runId)}:ephemeral_keys`);
}

function checkpointId(runId, phaseKey) {
  return `${runId}:${BACKUP_CHECKPOINT_KIND}:${phaseKey}`;
}

async function readCheckpoint(db, runId, phaseKey) {
  const rows = await db
    .select()
    .from(stgProbeControl)
    .where(
      and(
        eq(stgProbeControl.runId, runId),
        eq(stgProbeControl.kind, BACKUP_CHECKPOINT_KIND),
        eq(stgProbeControl.itemKey, phaseKey)
      )
    );
  if (rows.length === 0) return null;
  try {
    return {
      status: rows[0].status,
      data: JSON.parse(rows[0].payloadJson || '{}'),
    };
  } catch {
    return { status: rows[0].status, data: {} };
  }
}

async function writeCheckpoint(db, runId, phaseKey, status, data, iso) {
  const id = checkpointId(runId, phaseKey);
  const payloadJson = JSON.stringify(data);
  await db
    .delete(stgProbeControl)
    .where(
      and(
        eq(stgProbeControl.runId, runId),
        eq(stgProbeControl.kind, BACKUP_CHECKPOINT_KIND),
        eq(stgProbeControl.itemKey, phaseKey)
      )
    );
  await db.insert(stgProbeControl).values({
    id,
    runId,
    kind: BACKUP_CHECKPOINT_KIND,
    itemKey: phaseKey,
    status,
    leaseOwner: 'backup_probe',
    leaseExpiresAtSec: 0,
    attemptCount: 1,
    usesRemaining: 0,
    maxUses: 0,
    payloadJson,
    createdAt: iso,
    updatedAt: iso,
  });
}

export function assertSyntheticKeyCustodyMetadata(record, contextLabel = 'backup_metadata') {
  if (!record || typeof record !== 'object') {
    throw new Error(`KEY_CUSTODY_METADATA_MISSING:${contextLabel}`);
  }
  if (record.keyCustodyMode !== SYNTHETIC_KEY_CUSTODY_MODE) {
    throw new Error(`KEY_CUSTODY_MODE_INVALID:${contextLabel}`);
  }
  if (record.commercialBackupProhibited !== true) {
    throw new Error(`COMMERCIAL_BACKUP_PROHIBITION_REQUIRED:${contextLabel}`);
  }
}

async function generateEphemeralKeyBundle(keyVersion = 'kv1') {
  const aesKeyRaw = new Uint8Array(32);
  crypto.getRandomValues(aesKeyRaw);
  const edPair = await crypto.subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify']);
  const pkcs8 = new Uint8Array(await crypto.subtle.exportKey('pkcs8', edPair.privateKey));
  const spki = new Uint8Array(await crypto.subtle.exportKey('spki', edPair.publicKey));
  return {
    keyVersion,
    keyCustodyMode: SYNTHETIC_KEY_CUSTODY_MODE,
    commercialBackupProhibited: true,
    aesKeyB64: bytesToBase64Url(aesKeyRaw),
    edPrivatePkcs8B64: bytesToBase64Url(pkcs8),
    edPublicSpkiB64: bytesToBase64Url(spki),
  };
}

async function importAesKey(aesKeyB64) {
  return crypto.subtle.importKey(
    'raw',
    base64UrlToBytes(aesKeyB64),
    { name: 'AES-GCM' },
    false,
    ['encrypt', 'decrypt']
  );
}

async function encryptChunk({ aesKeyB64, runId, tableName, chunkIndex, keyVersion, rows }) {
  const plaintext = new TextEncoder().encode(canonicalJsonStringify(rows));
  const iv = new Uint8Array(12);
  crypto.getRandomValues(iv);
  const aadText = `edge-stg-backup|v1|${runId}|${tableName}|${chunkIndex}|${keyVersion}`;
  const aadBytes = new TextEncoder().encode(aadText);
  const aesKey = await importAesKey(aesKeyB64);
  const ciphertext = new Uint8Array(
    await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: aadBytes }, aesKey, plaintext)
  );
  const envelope = {
    v: 1,
    runId,
    tableName,
    chunkIndex,
    keyVersion,
    ivB64: bytesToBase64Url(iv),
    aad: aadText,
    ciphertextB64: bytesToBase64Url(ciphertext),
  };
  const serialized = canonicalJsonStringify(envelope);
  const serializedBytes = new TextEncoder().encode(serialized);
  if (serializedBytes.length > BACKUP_MAX_CHUNK_BYTES) {
    throw new Error(
      `BACKUP_CHUNK_TOO_LARGE: ${serializedBytes.length} bytes exceeds ${BACKUP_MAX_CHUNK_BYTES} byte limit`
    );
  }
  const plaintextSha256 = await sha256Hex(plaintext);
  const envelopeSha256 = await sha256Hex(serializedBytes);
  return {
    serialized,
    byteLength: serializedBytes.length,
    plaintextSha256,
    envelopeSha256,
    rowCount: rows.length,
  };
}

async function decryptAndVerifyChunk({
  aesKeyB64,
  expectedRunId,
  expectedEntry,
  serializedEnvelope,
}) {
  const rawBytes = new TextEncoder().encode(serializedEnvelope);
  if (rawBytes.length > BACKUP_MAX_CHUNK_BYTES) {
    throw new Error('CHUNK_EXCEEDS_25KB_LIMIT');
  }
  const actualEnvelopeHash = await sha256Hex(rawBytes);
  if (actualEnvelopeHash !== expectedEntry.envelopeSha256) {
    throw new Error('CHUNK_ENVELOPE_HASH_MISMATCH');
  }
  const env = JSON.parse(serializedEnvelope);
  assertSyntheticTableName(env.tableName);
  if (!Object.prototype.hasOwnProperty.call(TABLE_MAP, env.tableName)) {
    throw new Error(`UNKNOWN_BACKUP_TABLE:${env.tableName}`);
  }
  if (env.runId !== expectedRunId || env.tableName !== expectedEntry.tableName || env.chunkIndex !== expectedEntry.chunkIndex) {
    throw new Error('CHUNK_METADATA_MISMATCH');
  }
  const expectedAad = `edge-stg-backup|v1|${expectedRunId}|${expectedEntry.tableName}|${expectedEntry.chunkIndex}|${expectedEntry.keyVersion}`;
  if (env.aad !== expectedAad) {
    throw new Error('CHUNK_AAD_MISMATCH');
  }
  const aesKey = await importAesKey(aesKeyB64);
  const plaintextBuf = await crypto.subtle.decrypt(
    {
      name: 'AES-GCM',
      iv: base64UrlToBytes(env.ivB64),
      additionalData: new TextEncoder().encode(expectedAad),
    },
    aesKey,
    base64UrlToBytes(env.ciphertextB64)
  );
  const plaintextBytes = new Uint8Array(plaintextBuf);
  const actualPlaintextHash = await sha256Hex(plaintextBytes);
  if (actualPlaintextHash !== expectedEntry.plaintextSha256) {
    throw new Error('CHUNK_PLAINTEXT_HASH_MISMATCH');
  }
  const rows = JSON.parse(new TextDecoder().decode(plaintextBytes));
  if (!Array.isArray(rows) || rows.length !== expectedEntry.rowCount) {
    throw new Error('CHUNK_ROW_COUNT_MISMATCH');
  }
  return rows;
}

async function signManifestPayload(manifestBody, edPrivatePkcs8B64) {
  const privKey = await crypto.subtle.importKey(
    'pkcs8',
    base64UrlToBytes(edPrivatePkcs8B64),
    { name: 'Ed25519' },
    false,
    ['sign']
  );
  const canonicalBytes = new TextEncoder().encode(canonicalJsonStringify(manifestBody));
  const sig = new Uint8Array(await crypto.subtle.sign('Ed25519', privKey, canonicalBytes));
  return {
    manifestSha256: await sha256Hex(canonicalBytes),
    signatureB64: bytesToBase64Url(sig),
  };
}

async function verifyManifestSignature(signedManifest, edPublicSpkiB64) {
  if (!signedManifest || !signedManifest.body || typeof signedManifest.signatureB64 !== 'string') {
    throw new Error('MALFORMED_SIGNED_MANIFEST');
  }
  const pubKey = await crypto.subtle.importKey(
    'spki',
    base64UrlToBytes(edPublicSpkiB64),
    { name: 'Ed25519' },
    false,
    ['verify']
  );
  const canonicalBytes = new TextEncoder().encode(canonicalJsonStringify(signedManifest.body));
  const actualDigest = await sha256Hex(canonicalBytes);
  if (actualDigest !== signedManifest.manifestSha256) {
    throw new Error('MANIFEST_DIGEST_MISMATCH');
  }
  const sigBytes = base64UrlToBytes(signedManifest.signatureB64);
  const ok = await crypto.subtle.verify('Ed25519', pubKey, sigBytes, canonicalBytes);
  if (!ok) {
    throw new Error('MANIFEST_SIGNATURE_INVALID');
  }
  return actualDigest;
}

async function fetchSyntheticTableRows(db, runId, tableName) {
  assertSyntheticTableName(tableName);
  if (tableName === 'stg_backup_parents') {
    return db
      .select()
      .from(stgBackupParents)
      .where(eq(stgBackupParents.runId, runId))
      .orderBy(asc(stgBackupParents.id));
  }
  if (tableName === 'stg_backup_children') {
    return db
      .select()
      .from(stgBackupChildren)
      .where(eq(stgBackupChildren.runId, runId))
      .orderBy(asc(stgBackupChildren.id));
  }
  if (tableName === 'stg_backup_auto') {
    return db
      .select()
      .from(stgBackupAuto)
      .where(eq(stgBackupAuto.runId, runId))
      .orderBy(asc(stgBackupAuto.seqId));
  }
  throw new Error(`UNKNOWN_BACKUP_TABLE:${tableName}`);
}

async function computeSyntheticSnapshotSummary(db, runId) {
  const parents = await fetchSyntheticTableRows(db, runId, 'stg_backup_parents');
  const children = await fetchSyntheticTableRows(db, runId, 'stg_backup_children');
  const autos = await fetchSyntheticTableRows(db, runId, 'stg_backup_auto');
  const canonical = canonicalJsonStringify({ parents, children, autos });
  const snapshotSha256 = await sha256Hex(new TextEncoder().encode(canonical));
  const maxSeqId = autos.reduce((acc, r) => (r.seqId > acc ? r.seqId : acc), 0);
  return {
    counts: {
      stg_backup_parents: parents.length,
      stg_backup_children: children.length,
      stg_backup_auto: autos.length,
    },
    maxSeqId,
    snapshotSha256,
  };
}

async function verifyArchiveInternal(kv, runId) {
  const rawManifest = await kv.get(kvManifestKey(runId), { consistent: true });
  const rawKeys = await kv.get(kvKeysBundleKey(runId), { consistent: true });
  if (!rawManifest || !rawKeys) {
    throw new Error('ARCHIVE_OR_KEYS_MISSING');
  }
  const signedManifest = JSON.parse(rawManifest);
  const keyBundle = JSON.parse(rawKeys);
  assertSyntheticKeyCustodyMetadata(keyBundle, 'ephemeral_key_bundle');
  const manifestDigest = await verifyManifestSignature(signedManifest, keyBundle.edPublicSpkiB64);

  const body = signedManifest.body;
  assertSyntheticKeyCustodyMetadata(body, 'manifest_body');
  if (body.runId !== runId) {
    throw new Error('MANIFEST_RUN_ID_MISMATCH');
  }
  if (!Array.isArray(body.tables) || !Array.isArray(body.chunks) || body.chunks.length === 0) {
    throw new Error('MANIFEST_EMPTY_ARCHIVE');
  }
  for (const tbl of body.tables) {
    assertSyntheticTableName(tbl);
    if (!Object.prototype.hasOwnProperty.call(TABLE_MAP, tbl)) {
      throw new Error(`UNKNOWN_BACKUP_TABLE:${tbl}`);
    }
  }

  let verifiedRows = 0;
  let maxChunkBytes = 0;
  for (const entry of body.chunks) {
    assertSyntheticTableName(entry.tableName);
    if (!Object.prototype.hasOwnProperty.call(TABLE_MAP, entry.tableName)) {
      throw new Error(`UNKNOWN_BACKUP_TABLE:${entry.tableName}`);
    }
    const rawChunk = await kv.get(kvChunkKey(runId, entry.chunkIndex), { consistent: true });
    if (!rawChunk) {
      throw new Error(`MISSING_ARCHIVE_CHUNK:${entry.chunkIndex}`);
    }
    const byteLen = new TextEncoder().encode(rawChunk).length;
    if (byteLen > maxChunkBytes) maxChunkBytes = byteLen;
    const rows = await decryptAndVerifyChunk({
      aesKeyB64: keyBundle.aesKeyB64,
      expectedRunId: runId,
      expectedEntry: entry,
      serializedEnvelope: rawChunk,
    });
    verifiedRows += rows.length;
  }

  return {
    verified: true,
    manifestDigest,
    chunkCount: body.chunks.length,
    verifiedRows,
    maxChunkBytes,
    allChunksWithin25Kb: maxChunkBytes <= BACKUP_MAX_CHUNK_BYTES,
    keyCustodyMode: keyBundle.keyCustodyMode,
    commercialBackupProhibited: keyBundle.commercialBackupProhibited,
    expectedCounts: body.tableCounts,
    expectedSnapshotSha256: body.snapshotSha256,
    expectedMaxSeqId: body.maxSeqId,
    signedManifest,
    keyBundle,
  };
}

const KV_CLEANUP_ERROR_TAG = Symbol('KV_CLEANUP_ERROR');

function wrapKvCleanupError(err) {
  return { [KV_CLEANUP_ERROR_TAG]: true, cause: err };
}

function isWrappedKvCleanupError(err) {
  return Boolean(err && typeof err === 'object' && err[KV_CLEANUP_ERROR_TAG] === true);
}

async function deleteSyntheticKvKeyOrFailClosed(kv, key) {
  try {
    await deleteSyntheticKvKey(kv, key);
    return true;
  } catch (err) {
    if (isKvNotFoundError(err)) {
      return false;
    }
    throw wrapKvCleanupError(err);
  }
}

async function cleanupBackupRun(db, kv, runId, progress = { deletedChunks: 0 }) {
  let knownMaxChunks = 32;

  // 1. Check meta KV key (consistent read-after-write; fail closed on any non-NOT_FOUND KV error)
  let metaRaw = null;
  try {
    metaRaw = await kv.get(kvMetaKey(runId), { consistent: true });
  } catch (err) {
    if (!isKvNotFoundError(err)) {
      throw wrapKvCleanupError(err);
    }
  }
  if (metaRaw) {
    try {
      const parsed = JSON.parse(metaRaw);
      if (typeof parsed.totalChunks === 'number' && parsed.totalChunks > 0) {
        knownMaxChunks = Math.max(knownMaxChunks, parsed.totalChunks + 4);
      }
    } catch {
      // ignore corrupt meta JSON
    }
  }

  // 2. Check manifest KV key (consistent read-after-write; fail closed on any non-NOT_FOUND KV error)
  let manifestRaw = null;
  try {
    manifestRaw = await kv.get(kvManifestKey(runId), { consistent: true });
  } catch (err) {
    if (!isKvNotFoundError(err)) {
      throw wrapKvCleanupError(err);
    }
  }
  if (manifestRaw) {
    try {
      const parsed = JSON.parse(manifestRaw);
      const manifestChunks = parsed?.body?.chunks;
      if (Array.isArray(manifestChunks)) {
        knownMaxChunks = Math.max(knownMaxChunks, manifestChunks.length + 4);
        for (const c of manifestChunks) {
          if (typeof c?.chunkIndex === 'number' && c.chunkIndex >= 0) {
            knownMaxChunks = Math.max(knownMaxChunks, c.chunkIndex + 2);
          }
        }
      }
    } catch {
      // ignore corrupt manifest JSON
    }
  }

  // 3. Check export checkpoint in DB (JSON corruption is isolated inside readCheckpoint; DB/SELECT errors propagate)
  const exportCp = await readCheckpoint(db, runId, 'export');
  if (exportCp?.data) {
    if (typeof exportCp.data.nextChunkIndex === 'number') {
      knownMaxChunks = Math.max(knownMaxChunks, exportCp.data.nextChunkIndex + 4);
    }
    if (Array.isArray(exportCp.data.chunks)) {
      knownMaxChunks = Math.max(knownMaxChunks, exportCp.data.chunks.length + 4);
    }
  }

  knownMaxChunks = Math.min(knownMaxChunks, MAX_CLEANUP_CHUNK_SCAN);

  for (let i = 0; i < knownMaxChunks; i += 1) {
    const key = kvChunkKey(runId, i);
    let existing = null;
    try {
      existing = await kv.get(key, { consistent: true });
    } catch (err) {
      if (!isKvNotFoundError(err)) {
        throw wrapKvCleanupError(err);
      }
      existing = null;
    }
    if (existing !== null && existing !== undefined) {
      const deleted = await deleteSyntheticKvKeyOrFailClosed(kv, key);
      if (deleted) {
        progress.deletedChunks += 1;
      }
    }
  }

  // 4. Forward-scan beyond knownMaxChunks in case meta/manifest/checkpoint were missing or >32 chunks existed
  let consecutiveMisses = 0;
  for (let i = knownMaxChunks; i < MAX_CLEANUP_CHUNK_SCAN; i += 1) {
    const key = kvChunkKey(runId, i);
    let existing = null;
    try {
      existing = await kv.get(key, { consistent: true });
    } catch (err) {
      if (!isKvNotFoundError(err)) {
        throw wrapKvCleanupError(err);
      }
      existing = null;
    }
    if (existing !== null && existing !== undefined) {
      consecutiveMisses = 0;
      const deleted = await deleteSyntheticKvKeyOrFailClosed(kv, key);
      if (deleted) {
        progress.deletedChunks += 1;
      }
    } else {
      consecutiveMisses += 1;
      if (consecutiveMisses >= 4) break;
    }
  }

  await deleteSyntheticKvKeyOrFailClosed(kv, kvMetaKey(runId));
  await deleteSyntheticKvKeyOrFailClosed(kv, kvManifestKey(runId));
  await deleteSyntheticKvKeyOrFailClosed(kv, kvKeysBundleKey(runId));

  await db.delete(stgBackupAuto).where(eq(stgBackupAuto.runId, runId));
  await db.delete(stgBackupChildren).where(eq(stgBackupChildren.runId, runId));
  await db.delete(stgBackupParents).where(eq(stgBackupParents.runId, runId));
  await db
    .delete(stgProbeControl)
    .where(and(eq(stgProbeControl.runId, runId), eq(stgProbeControl.kind, BACKUP_CHECKPOINT_KIND)));

  return { deletedChunks: progress.deletedChunks };
}

export async function runProbeBackup(payload = {}, deps = {}) {
  const db = deps.db || defaultSdkDb;
  const kv = deps.kv || defaultSdkKv;
  const runId = assertSyntheticRunId(payload.runId);
  const action = assertAllowedAction(payload.action, BACKUP_ALLOWED_ACTIONS);
  const clock = nowClock();

  if (action === 'cleanup') {
    const cleanupProgress = { deletedChunks: 0 };
    try {
      const { deletedChunks } = await cleanupBackupRun(db, kv, runId, cleanupProgress);
      const p = await db.select().from(stgBackupParents).where(eq(stgBackupParents.runId, runId));
      const c = await db.select().from(stgBackupChildren).where(eq(stgBackupChildren.runId, runId));
      const a = await db.select().from(stgBackupAuto).where(eq(stgBackupAuto.runId, runId));
      const allCleared = p.length === 0 && c.length === 0 && a.length === 0;
      return {
        probe: 'BACKUP',
        suiteVersion: PROBE_SUITE_VERSION,
        action,
        runId,
        cleaned: allCleared,
        passed: allCleared,
        remainingRows: p.length + c.length + a.length,
        deletedChunks,
      };
    } catch (err) {
      if (isWrappedKvCleanupError(err) || isKvRateLimitedError(err)) {
        const cause = isWrappedKvCleanupError(err) ? err.cause : err;
        const rateLimited = isKvRateLimitedError(cause);
        return {
          probe: 'BACKUP',
          suiteVersion: PROBE_SUITE_VERSION,
          action,
          runId,
          cleaned: false,
          passed: false,
          errorKind: rateLimited ? 'RATE_LIMITED' : 'KV_ERROR',
          deletedChunks: cleanupProgress.deletedChunks,
          error: serializeSafeError(cause),
        };
      }
      throw err;
    }
  }

  // 1. backup_seed: seed synthetic parent/child/autoincrement records (with intentional seq_id gap)
  if (action === 'backup_seed') {
    const preCleanupProgress = { deletedChunks: 0 };
    try {
      await cleanupBackupRun(db, kv, runId, preCleanupProgress);
    } catch (err) {
      if (isWrappedKvCleanupError(err) || isKvRateLimitedError(err)) {
        const cause = isWrappedKvCleanupError(err) ? err.cause : err;
        const rateLimited = isKvRateLimitedError(cause);
        return {
          probe: 'BACKUP',
          suiteVersion: PROBE_SUITE_VERSION,
          action,
          runId,
          seeded: false,
          cleaned: false,
          passed: false,
          errorKind: rateLimited ? 'RATE_LIMITED' : 'KV_ERROR',
          deletedChunks: preCleanupProgress.deletedChunks,
          error: serializeSafeError(cause),
        };
      }
      throw err;
    }
    const parentCount =
      typeof payload.parentCount === 'number' && payload.parentCount >= 2 && payload.parentCount <= 20
        ? Math.floor(payload.parentCount)
        : 4;
    const childrenPerParent =
      typeof payload.childrenPerParent === 'number' &&
      payload.childrenPerParent >= 1 &&
      payload.childrenPerParent <= 10
        ? Math.floor(payload.childrenPerParent)
        : 2;

    const parents = [];
    const children = [];
    const autos = [];
    for (let i = 1; i <= parentCount; i += 1) {
      const parentId = `${runId}:bp_${String(i).padStart(3, '0')}`;
      parents.push({
        id: parentId,
        runId,
        label: `Synthetic Parent ${i}`,
        commercialVersion: i,
        createdAt: clock.iso,
      });
      for (let j = 1; j <= childrenPerParent; j += 1) {
        children.push({
          id: `${runId}:bc_${String(i).padStart(3, '0')}_${j}`,
          runId,
          parentId,
          state: j % 2 === 0 ? 'active' : 'expired',
          createdAt: clock.iso,
        });
      }
      autos.push({
        runId,
        parentId,
        note: `Synthetic auto entry ${i}`,
        createdAt: clock.iso,
      });
    }

    await db.insert(stgBackupParents).values(parents);
    await db.insert(stgBackupChildren).values(children);
    await db.insert(stgBackupAuto).values(autos);

    const summary = await computeSyntheticSnapshotSummary(db, runId);
    const keyBundle = await generateEphemeralKeyBundle('kv1');
    // SYNTHETIC_ONLY_NOT_FOR_COMMERCIAL_BACKUP: same-KV storage is strictly synthetic probe scaffolding.
    await kv.set(kvKeysBundleKey(runId), JSON.stringify(keyBundle));
    await writeCheckpoint(
      db,
      runId,
      'export',
      'in_progress',
      {
        tableIndex: 0,
        rowOffset: 0,
        nextChunkIndex: 0,
        chunks: [],
        rowsPerChunk:
          typeof payload.rowsPerChunk === 'number' &&
          payload.rowsPerChunk >= 1 &&
          payload.rowsPerChunk <= 10
            ? Math.floor(payload.rowsPerChunk)
            : 2,
      },
      clock.iso
    );
    await kv.set(
      kvMetaKey(runId),
      JSON.stringify({
        runId,
        seededAt: clock.iso,
        summary,
        totalChunks: 0,
        keyCustodyMode: SYNTHETIC_KEY_CUSTODY_MODE,
        commercialBackupProhibited: true,
      })
    );

    return {
      probe: 'BACKUP',
      suiteVersion: PROBE_SUITE_VERSION,
      action,
      runId,
      seeded: true,
      keyCustodyMode: SYNTHETIC_KEY_CUSTODY_MODE,
      commercialBackupProhibited: true,
      summary,
      passed: true,
    };
  }

  // 2. export_step: resumable cross-invocation bounded-chunk export
  if (action === 'export_step') {
    let rawKeys;
    try {
      rawKeys = await kv.get(kvKeysBundleKey(runId), { consistent: true });
    } catch (err) {
      if (isKvRateLimitedError(err)) {
        return {
          probe: 'BACKUP',
          suiteVersion: PROBE_SUITE_VERSION,
          action,
          runId,
          done: false,
          exportedThisStep: 0,
          passed: false,
          error: serializeSafeError(err),
        };
      }
      throw err;
    }
    if (!rawKeys) {
      return {
        probe: 'BACKUP',
        suiteVersion: PROBE_SUITE_VERSION,
        action,
        runId,
        passed: false,
        error: { name: 'BackupStateError', code: 'NOT_SEEDED', message: 'Run backup_seed first.' },
      };
    }
    let keyBundle;
    try {
      keyBundle = JSON.parse(rawKeys);
      assertSyntheticKeyCustodyMetadata(keyBundle, 'ephemeral_key_bundle');
    } catch (err) {
      return {
        probe: 'BACKUP',
        suiteVersion: PROBE_SUITE_VERSION,
        action,
        runId,
        done: false,
        exportedThisStep: 0,
        passed: false,
        error: serializeSafeError(err),
      };
    }
    const cp = await readCheckpoint(db, runId, 'export');
    if (!cp) {
      return {
        probe: 'BACKUP',
        suiteVersion: PROBE_SUITE_VERSION,
        action,
        runId,
        passed: false,
        error: { name: 'BackupStateError', code: 'CHECKPOINT_MISSING', message: 'Export checkpoint missing.' },
      };
    }

    if (cp.status === 'completed') {
      return {
        probe: 'BACKUP',
        suiteVersion: PROBE_SUITE_VERSION,
        action,
        runId,
        done: true,
        alreadyCompleted: true,
        totalChunks: cp.data.chunks.length,
        keyCustodyMode: keyBundle.keyCustodyMode,
        commercialBackupProhibited: keyBundle.commercialBackupProhibited,
        passed: true,
      };
    }

    const maxChunksThisStep =
      typeof payload.maxChunksPerStep === 'number' &&
      payload.maxChunksPerStep >= 1 &&
      payload.maxChunksPerStep <= 20
        ? Math.floor(payload.maxChunksPerStep)
        : 2;

    const state = {
      tableIndex: Number(cp.data.tableIndex || 0),
      rowOffset: Number(cp.data.rowOffset || 0),
      nextChunkIndex: Number(cp.data.nextChunkIndex || 0),
      chunks: Array.isArray(cp.data.chunks) ? [...cp.data.chunks] : [],
      rowsPerChunk: Number(cp.data.rowsPerChunk || 2),
    };

    let exportedThisStep = 0;
    while (
      state.tableIndex < SYNTHETIC_BACKUP_TABLE_INVENTORY.length &&
      exportedThisStep < maxChunksThisStep
    ) {
      const tableName = SYNTHETIC_BACKUP_TABLE_INVENTORY[state.tableIndex];
      const allRows = await fetchSyntheticTableRows(db, runId, tableName);
      if (state.rowOffset >= allRows.length) {
        state.tableIndex += 1;
        state.rowOffset = 0;
        continue;
      }

      const slice = allRows.slice(state.rowOffset, state.rowOffset + state.rowsPerChunk);
      const encrypted = await encryptChunk({
        aesKeyB64: keyBundle.aesKeyB64,
        runId,
        tableName,
        chunkIndex: state.nextChunkIndex,
        keyVersion: keyBundle.keyVersion,
        rows: slice,
      });
      await kv.set(kvChunkKey(runId, state.nextChunkIndex), encrypted.serialized);

      state.chunks.push({
        chunkIndex: state.nextChunkIndex,
        tableName,
        keyVersion: keyBundle.keyVersion,
        rowCount: encrypted.rowCount,
        byteLength: encrypted.byteLength,
        plaintextSha256: encrypted.plaintextSha256,
        envelopeSha256: encrypted.envelopeSha256,
      });
      state.nextChunkIndex += 1;
      state.rowOffset += slice.length;
      exportedThisStep += 1;

      if (state.rowOffset >= allRows.length) {
        state.tableIndex += 1;
        state.rowOffset = 0;
      }
    }

    const done = state.tableIndex >= SYNTHETIC_BACKUP_TABLE_INVENTORY.length;
    await writeCheckpoint(db, runId, 'export', done ? 'completed' : 'in_progress', state, clock.iso);

    let manifestSha256 = null;
    if (done) {
      const summary = await computeSyntheticSnapshotSummary(db, runId);
      const manifestBody = {
        formatVersion: 'edge-stg-backup-v1',
        keyCustodyMode: keyBundle.keyCustodyMode,
        commercialBackupProhibited: keyBundle.commercialBackupProhibited,
        runId,
        keyVersion: keyBundle.keyVersion,
        exportedAt: clock.iso,
        tables: [...SYNTHETIC_BACKUP_TABLE_INVENTORY],
        tableCounts: summary.counts,
        maxSeqId: summary.maxSeqId,
        snapshotSha256: summary.snapshotSha256,
        chunks: state.chunks,
      };
      const signed = await signManifestPayload(manifestBody, keyBundle.edPrivatePkcs8B64);
      manifestSha256 = signed.manifestSha256;
      await kv.set(
        kvManifestKey(runId),
        canonicalJsonStringify({
          body: manifestBody,
          manifestSha256: signed.manifestSha256,
          signatureB64: signed.signatureB64,
        })
      );
      await kv.set(
        kvMetaKey(runId),
        JSON.stringify({
          runId,
          exportedAt: clock.iso,
          summary,
          totalChunks: state.chunks.length,
          keyCustodyMode: keyBundle.keyCustodyMode,
          commercialBackupProhibited: keyBundle.commercialBackupProhibited,
        })
      );
    }

    return {
      probe: 'BACKUP',
      suiteVersion: PROBE_SUITE_VERSION,
      action,
      runId,
      done,
      exportedThisStep,
      totalChunksSoFar: state.chunks.length,
      maxChunkBytesSoFar: state.chunks.reduce((m, c) => Math.max(m, c.byteLength), 0),
      allChunksWithin25Kb: state.chunks.every((c) => c.byteLength <= BACKUP_MAX_CHUNK_BYTES),
      keyCustodyMode: keyBundle.keyCustodyMode,
      commercialBackupProhibited: keyBundle.commercialBackupProhibited,
      manifestSha256,
      passed: true,
    };
  }

  // 3. verify_archive: MUST verify manifest, signature, hashes, AAD, and ALL chunks BEFORE any restore
  if (action === 'verify_archive') {
    try {
      const verification = await verifyArchiveInternal(kv, runId);
      await writeCheckpoint(
        db,
        runId,
        'verified_archive',
        'verified',
        {
          manifestDigest: verification.manifestDigest,
          chunkCount: verification.chunkCount,
          verifiedAt: clock.iso,
        },
        clock.iso
      );
      return {
        probe: 'BACKUP',
        suiteVersion: PROBE_SUITE_VERSION,
        action,
        runId,
        verified: true,
        manifestDigest: verification.manifestDigest,
        chunkCount: verification.chunkCount,
        verifiedRows: verification.verifiedRows,
        maxChunkBytes: verification.maxChunkBytes,
        allChunksWithin25Kb: verification.allChunksWithin25Kb,
        keyCustodyMode: verification.keyCustodyMode,
        passed: verification.verified && verification.allChunksWithin25Kb,
      };
    } catch (err) {
      if (isKvRateLimitedError(err)) {
        return {
          probe: 'BACKUP',
          suiteVersion: PROBE_SUITE_VERSION,
          action,
          runId,
          verified: false,
          passed: false,
          error: serializeSafeError(err),
        };
      }
      await writeCheckpoint(
        db,
        runId,
        'verified_archive',
        'failed',
        { failedAt: clock.iso, reason: serializeSafeError(err).message },
        clock.iso
      );
      return {
        probe: 'BACKUP',
        suiteVersion: PROBE_SUITE_VERSION,
        action,
        runId,
        verified: false,
        passed: false,
        error: serializeSafeError(err),
      };
    }
  }

  // 4. restore_step: crash-resumable idempotent cross-invocation restore
  if (action === 'restore_step') {
    const preRestoreSnapshot = await computeSyntheticSnapshotSummary(db, runId);
    let verification;
    try {
      verification = await verifyArchiveInternal(kv, runId);
    } catch (err) {
      // CRITICAL INVARIANT: preserve existing synthetic rows completely when verification fails!
      const afterSnapshot = await computeSyntheticSnapshotSummary(db, runId);
      return {
        probe: 'BACKUP',
        suiteVersion: PROBE_SUITE_VERSION,
        action,
        runId,
        restored: false,
        existingDataPreserved: preRestoreSnapshot.snapshotSha256 === afterSnapshot.snapshotSha256,
        passed: false,
        error: serializeSafeError(err),
      };
    }

    const verifiedCp = await readCheckpoint(db, runId, 'verified_archive');
    if (
      !verifiedCp ||
      verifiedCp.status !== 'verified' ||
      verifiedCp.data.manifestDigest !== verification.manifestDigest
    ) {
      return {
        probe: 'BACKUP',
        suiteVersion: PROBE_SUITE_VERSION,
        action,
        runId,
        restored: false,
        existingDataPreserved: true,
        passed: false,
        error: {
          name: 'BackupVerificationRequired',
          code: 'VERIFY_ARCHIVE_FIRST',
          message: 'verify_archive must succeed for the exact manifest digest before restore_step.',
        },
      };
    }

    const maxChunksThisStep =
      typeof payload.maxChunksPerStep === 'number' &&
      payload.maxChunksPerStep >= 1 &&
      payload.maxChunksPerStep <= 20
        ? Math.floor(payload.maxChunksPerStep)
        : 2;

    const chunks = verification.signedManifest.body.chunks;
    const restoreCp = await readCheckpoint(db, runId, 'restore');
    let nextChunkCursor = 0;
    let wipedSyntheticTables = false;

    if (restoreCp && restoreCp.status === 'completed' && restoreCp.data.manifestDigest === verification.manifestDigest) {
      return {
        probe: 'BACKUP',
        suiteVersion: PROBE_SUITE_VERSION,
        action,
        runId,
        done: true,
        alreadyCompleted: true,
        passed: true,
      };
    }

    if (restoreCp && restoreCp.status === 'in_progress' && restoreCp.data.manifestDigest === verification.manifestDigest) {
      nextChunkCursor = Number(restoreCp.data.nextChunkCursor || 0);
      wipedSyntheticTables = Boolean(restoreCp.data.wipedSyntheticTables);
    }

    // Only clear synthetic backup tables for this runId AFTER archive verification succeeded,
    // and immediately persist the post-wipe checkpoint BEFORE inserting any chunk so a mid-step
    // crash never re-wipes already-restored chunks.
    if (!wipedSyntheticTables) {
      await db.delete(stgBackupAuto).where(eq(stgBackupAuto.runId, runId));
      await db.delete(stgBackupChildren).where(eq(stgBackupChildren.runId, runId));
      await db.delete(stgBackupParents).where(eq(stgBackupParents.runId, runId));
      wipedSyntheticTables = true;
      await writeCheckpoint(
        db,
        runId,
        'restore',
        'in_progress',
        {
          manifestDigest: verification.manifestDigest,
          nextChunkCursor: 0,
          totalChunks: chunks.length,
          wipedSyntheticTables: true,
        },
        clock.iso
      );
    }

    let restoredChunksThisStep = 0;
    let restoredRowsThisStep = 0;

    while (nextChunkCursor < chunks.length && restoredChunksThisStep < maxChunksThisStep) {
      const entry = chunks[nextChunkCursor];
      const rawChunk = await kv.get(kvChunkKey(runId, entry.chunkIndex), { consistent: true });
      if (!rawChunk) {
        throw new Error(`MISSING_ARCHIVE_CHUNK:${entry.chunkIndex}`);
      }
      const rows = await decryptAndVerifyChunk({
        aesKeyB64: verification.keyBundle.aesKeyB64,
        expectedRunId: runId,
        expectedEntry: entry,
        serializedEnvelope: rawChunk,
      });

      const targetTable = TABLE_MAP[entry.tableName];
      const conflictTarget = BACKUP_PK_TARGET_MAP[entry.tableName];
      if (!targetTable || !conflictTarget) {
        throw new Error(`UNKNOWN_BACKUP_TABLE:${entry.tableName}`);
      }
      if (rows.length > 0) {
        // Idempotent chunk insert: if a previous invocation crashed after inserting rows
        // and before persisting the updated checkpoint, replaying this chunk succeeds without
        // UNIQUE/PK collision and without losing rows.
        await db
          .insert(targetTable)
          .values(rows)
          .onConflictDoNothing({ target: conflictTarget })
          .run();
      }
      restoredRowsThisStep += rows.length;
      restoredChunksThisStep += 1;
      nextChunkCursor += 1;

      // Persist incremental checkpoint after each chunk (if not final, status stays in_progress)
      if (nextChunkCursor < chunks.length) {
        await writeCheckpoint(
          db,
          runId,
          'restore',
          'in_progress',
          {
            manifestDigest: verification.manifestDigest,
            nextChunkCursor,
            totalChunks: chunks.length,
            wipedSyntheticTables: true,
          },
          clock.iso
        );
      }
    }

    const done = nextChunkCursor >= chunks.length;
    let sqliteSequenceGuard = { attempted: false, supported: false, updated: false, note: null };

    if (done && verification.expectedMaxSeqId > 0) {
      sqliteSequenceGuard.attempted = true;
      if (typeof db.run === 'function') {
        try {
          await db.run(
            sql`UPDATE sqlite_sequence SET seq = MAX(seq, ${verification.expectedMaxSeqId}) WHERE name = 'stg_backup_auto'`
          );
          sqliteSequenceGuard.supported = true;
          sqliteSequenceGuard.updated = true;
        } catch (seqErr) {
          sqliteSequenceGuard.supported = false;
          sqliteSequenceGuard.note = serializeSafeError(seqErr).message;
        }
      } else {
        sqliteSequenceGuard.note = 'db.run unavailable for sqlite_sequence update';
      }
    }

    await writeCheckpoint(
      db,
      runId,
      'restore',
      done ? 'completed' : 'in_progress',
      {
        manifestDigest: verification.manifestDigest,
        nextChunkCursor,
        totalChunks: chunks.length,
        wipedSyntheticTables,
        sqliteSequenceGuard,
      },
      clock.iso
    );

    return {
      probe: 'BACKUP',
      suiteVersion: PROBE_SUITE_VERSION,
      action,
      runId,
      done,
      restoredChunksThisStep,
      restoredRowsThisStep,
      nextChunkCursor,
      totalChunks: chunks.length,
      sqliteSequenceGuard,
      passed: true,
    };
  }

  // 5. verify_integrity: row counts, exact snapshot digest, FK integrity, guarded PRAGMA, monotonic seq_id
  if (action === 'verify_integrity') {
    const verification = await verifyArchiveInternal(kv, runId);
    const current = await computeSyntheticSnapshotSummary(db, runId);

    // Parent-child referential check (all children & autos reference an existing parent)
    const parents = await fetchSyntheticTableRows(db, runId, 'stg_backup_parents');
    const children = await fetchSyntheticTableRows(db, runId, 'stg_backup_children');
    const autos = await fetchSyntheticTableRows(db, runId, 'stg_backup_auto');
    const parentIds = new Set(parents.map((p) => p.id));
    const orphanChildren = children.filter((c) => !parentIds.has(c.parentId)).length;
    const orphanAutos = autos.filter((a) => !parentIds.has(a.parentId)).length;

    // Guarded PRAGMA quick_check / integrity_check
    const pragmaCheck = { supported: false, mode: null, result: null, passed: false, note: null };
    if (typeof db.all === 'function') {
      try {
        const res = await db.all(sql`PRAGMA quick_check`);
        const val = Array.isArray(res) && res[0] ? Object.values(res[0])[0] : null;
        pragmaCheck.supported = true;
        pragmaCheck.mode = 'quick_check';
        pragmaCheck.result = String(val ?? '');
        pragmaCheck.passed = String(val ?? '').toLowerCase() === 'ok';
      } catch (qErr) {
        try {
          const res = await db.all(sql`PRAGMA integrity_check`);
          const val = Array.isArray(res) && res[0] ? Object.values(res[0])[0] : null;
          pragmaCheck.supported = true;
          pragmaCheck.mode = 'integrity_check';
          pragmaCheck.result = String(val ?? '');
          pragmaCheck.passed = String(val ?? '').toLowerCase() === 'ok';
        } catch (iErr) {
          pragmaCheck.supported = false;
          pragmaCheck.note = `PRAGMA blocked/unsupported: ${serializeSafeError(iErr).message}`;
        }
      }
    } else {
      pragmaCheck.note = 'db.all unavailable for PRAGMA integrity_check';
    }

    // Post-restore monotonic AUTOINCREMENT canary check on `stg_backup_auto`
    const monotonicCheck = {
      tested: false,
      maxRestoredSeqId: current.maxSeqId,
      canarySeqId: null,
      monotonic: false,
      canaryCleaned: false,
    };
    if (parents.length > 0) {
      const inserted = await db
        .insert(stgBackupAuto)
        .values({
          runId,
          parentId: parents[0].id,
          note: 'monotonic_canary',
          createdAt: clock.iso,
        })
        .returning();
      const canary = Array.isArray(inserted) ? inserted[0] : null;
      monotonicCheck.tested = true;
      monotonicCheck.canarySeqId = canary?.seqId ?? null;
      monotonicCheck.monotonic =
        typeof canary?.seqId === 'number' && canary.seqId > current.maxSeqId;
      if (canary?.seqId !== undefined) {
        await db.delete(stgBackupAuto).where(eq(stgBackupAuto.seqId, canary.seqId));
        monotonicCheck.canaryCleaned = true;
      }
    }

    const digestMatched = current.snapshotSha256 === verification.expectedSnapshotSha256;
    const countsMatched =
      current.counts.stg_backup_parents === verification.expectedCounts.stg_backup_parents &&
      current.counts.stg_backup_children === verification.expectedCounts.stg_backup_children &&
      current.counts.stg_backup_auto === verification.expectedCounts.stg_backup_auto;
    const referentialOk = orphanChildren === 0 && orphanAutos === 0;
    const pragmaOk = pragmaCheck.supported ? pragmaCheck.passed : true;

    return {
      probe: 'BACKUP',
      suiteVersion: PROBE_SUITE_VERSION,
      action,
      runId,
      digestMatched,
      countsMatched,
      referentialOk,
      orphanChildren,
      orphanAutos,
      pragmaCheck,
      monotonicCheck,
      passed: digestMatched && countsMatched && referentialOk && pragmaOk && monotonicCheck.monotonic,
    };
  }

  // 6. tamper_tests: verify chunk tamper, AAD swap, manifest tamper, and signature tamper fail WITHOUT mutating live data
  if (action === 'tamper_tests') {
    const before = await computeSyntheticSnapshotSummary(db, runId);
    const rawManifest = await kv.get(kvManifestKey(runId), { consistent: true });
    const rawKeys = await kv.get(kvKeysBundleKey(runId), { consistent: true });
    if (!rawManifest || !rawKeys) {
      return {
        probe: 'BACKUP',
        suiteVersion: PROBE_SUITE_VERSION,
        action,
        runId,
        passed: false,
        error: { name: 'BackupStateError', code: 'ARCHIVE_MISSING', message: 'Export archive first.' },
      };
    }
    const signedManifest = JSON.parse(rawManifest);
    const keyBundle = JSON.parse(rawKeys);
    assertSyntheticKeyCustodyMetadata(keyBundle, 'ephemeral_key_bundle');
    assertSyntheticKeyCustodyMetadata(signedManifest.body, 'manifest_body');
    const chunk0Key = kvChunkKey(runId, 0);
    const rawChunk0 = await kv.get(chunk0Key, { consistent: true });
    const entry0 = signedManifest.body.chunks[0];

    const checks = {};
    let aadCryptographicFailurePath = 'NOT_EXECUTED';

    // 6a. Ciphertext bit flip -> MUST fail inside AES-GCM decryption
    try {
      const env = JSON.parse(rawChunk0);
      const ct = base64UrlToBytes(env.ciphertextB64);
      ct[0] ^= 0xff;
      env.ciphertextB64 = bytesToBase64Url(ct);
      const tamperedStr = canonicalJsonStringify(env);
      await decryptAndVerifyChunk({
        aesKeyB64: keyBundle.aesKeyB64,
        expectedRunId: runId,
        expectedEntry: { ...entry0, envelopeSha256: await sha256Hex(new TextEncoder().encode(tamperedStr)) },
        serializedEnvelope: tamperedStr,
      });
      checks.ciphertextTamperRejected = false;
    } catch {
      checks.ciphertextTamperRejected = true;
    }

    // 6b. Envelope hash tamper -> MUST fail before decryption
    try {
      await decryptAndVerifyChunk({
        aesKeyB64: keyBundle.aesKeyB64,
        expectedRunId: runId,
        expectedEntry: { ...entry0, envelopeSha256: '0'.repeat(64) },
        serializedEnvelope: rawChunk0,
      });
      checks.envelopeHashTamperRejected = false;
    } catch (err) {
      checks.envelopeHashTamperRejected = String(err?.message || '').includes('CHUNK_ENVELOPE_HASH_MISMATCH');
    }

    // 6c. Cryptographic AES-GCM AAD tamper: mutate authenticated metadata/AAD AND recompute envelopeSha256
    // so pre-decrypt envelope checks pass and failure MUST occur inside crypto.subtle.decrypt AES-GCM tag check.
    try {
      const env = JSON.parse(rawChunk0);
      const forgedChunkIndex = entry0.chunkIndex + 99;
      const forgedAad = `edge-stg-backup|v1|${runId}|${entry0.tableName}|${forgedChunkIndex}|${entry0.keyVersion}`;
      env.chunkIndex = forgedChunkIndex;
      env.aad = forgedAad;
      const forgedEnvelopeStr = canonicalJsonStringify(env);
      const forgedEnvelopeHash = await sha256Hex(new TextEncoder().encode(forgedEnvelopeStr));

      await decryptAndVerifyChunk({
        aesKeyB64: keyBundle.aesKeyB64,
        expectedRunId: runId,
        expectedEntry: {
          ...entry0,
          chunkIndex: forgedChunkIndex,
          envelopeSha256: forgedEnvelopeHash,
        },
        serializedEnvelope: forgedEnvelopeStr,
      });
      checks.aadSwapRejected = false;
      aadCryptographicFailurePath = 'UNEXPECTED_DECRYPT_SUCCESS';
    } catch (err) {
      const msg = String(err?.message || '');
      const isEarlyNonCryptoFailure =
        msg.includes('CHUNK_ENVELOPE_HASH_MISMATCH') ||
        msg.includes('CHUNK_METADATA_MISMATCH') ||
        msg.includes('CHUNK_AAD_MISMATCH') ||
        msg.includes('CHUNK_PLAINTEXT_HASH_MISMATCH');
      const isCryptoTagFailure = !isEarlyNonCryptoFailure && (err?.name === 'OperationError' || /auth|tag|decrypt|gcm/i.test(msg) || msg === '');
      aadCryptographicFailurePath = isCryptoTagFailure ? 'AES_GCM_TAG_REJECTED' : `UNEXPECTED_PATH:${err?.name || 'Error'}:${msg}`;
      checks.aadSwapRejected = isCryptoTagFailure;
    }

    // 6d. Manifest signature tamper -> MUST fail
    try {
      const badManifest = {
        ...signedManifest,
        body: { ...signedManifest.body, maxSeqId: signedManifest.body.maxSeqId + 1 },
      };
      await verifyManifestSignature(badManifest, keyBundle.edPublicSpkiB64);
      checks.manifestTamperRejected = false;
    } catch {
      checks.manifestTamperRejected = true;
    }

    // 6e. Oversized (> 25 KB) chunk rejected
    try {
      const hugeRows = [{ id: 'oversized', data: 'X'.repeat(BACKUP_MAX_CHUNK_BYTES + 1024) }];
      await encryptChunk({
        aesKeyB64: keyBundle.aesKeyB64,
        runId,
        tableName: 'stg_backup_parents',
        chunkIndex: 99,
        keyVersion: 'kv1',
        rows: hugeRows,
      });
      checks.oversizedChunkRejected = false;
    } catch (err) {
      checks.oversizedChunkRejected = String(err?.message || '').includes('BACKUP_CHUNK_TOO_LARGE');
    }

    const after = await computeSyntheticSnapshotSummary(db, runId);
    checks.liveSyntheticDataUntouched = before.snapshotSha256 === after.snapshotSha256;

    return {
      probe: 'BACKUP',
      suiteVersion: PROBE_SUITE_VERSION,
      action,
      runId,
      aadCryptographicFailurePath,
      checks,
      passed: Object.values(checks).every(Boolean) && aadCryptographicFailurePath === 'AES_GCM_TAG_REJECTED',
    };
  }

  // 7. key_rotation_test: encrypt with key_v1, re-encrypt with key_v2, confirm wrong key fails
  if (action === 'key_rotation_test') {
    const k1 = await generateEphemeralKeyBundle('kv1');
    const k2 = await generateEphemeralKeyBundle('kv2');
    const sampleRows = [{ id: `${runId}:rot_1`, runId, label: 'rotation_test' }];

    const enc1 = await encryptChunk({
      aesKeyB64: k1.aesKeyB64,
      runId,
      tableName: 'stg_backup_parents',
      chunkIndex: 0,
      keyVersion: 'kv1',
      rows: sampleRows,
    });
    const entry1 = {
      chunkIndex: 0,
      tableName: 'stg_backup_parents',
      keyVersion: 'kv1',
      rowCount: enc1.rowCount,
      plaintextSha256: enc1.plaintextSha256,
      envelopeSha256: enc1.envelopeSha256,
    };

    const dec1 = await decryptAndVerifyChunk({
      aesKeyB64: k1.aesKeyB64,
      expectedRunId: runId,
      expectedEntry: entry1,
      serializedEnvelope: enc1.serialized,
    });

    let wrongKeyRejected = false;
    try {
      await decryptAndVerifyChunk({
        aesKeyB64: k2.aesKeyB64,
        expectedRunId: runId,
        expectedEntry: entry1,
        serializedEnvelope: enc1.serialized,
      });
    } catch {
      wrongKeyRejected = true;
    }

    const enc2 = await encryptChunk({
      aesKeyB64: k2.aesKeyB64,
      runId,
      tableName: 'stg_backup_parents',
      chunkIndex: 0,
      keyVersion: 'kv2',
      rows: dec1,
    });
    const dec2 = await decryptAndVerifyChunk({
      aesKeyB64: k2.aesKeyB64,
      expectedRunId: runId,
      expectedEntry: {
        chunkIndex: 0,
        tableName: 'stg_backup_parents',
        keyVersion: 'kv2',
        rowCount: enc2.rowCount,
        plaintextSha256: enc2.plaintextSha256,
        envelopeSha256: enc2.envelopeSha256,
      },
      serializedEnvelope: enc2.serialized,
    });

    return {
      probe: 'BACKUP',
      suiteVersion: PROBE_SUITE_VERSION,
      action,
      runId,
      wrongKeyRejected,
      rotatedDecryptedCount: dec2.length,
      passed: wrongKeyRejected && dec2.length === 1 && dec2[0].id === sampleRows[0].id,
    };
  }

  // 8. unknown_table_check: reject production or unknown table names in archive entries
  const rejectedTargets = ['users', 'trial_activations', 'request_nonces', 'audit_logs', 'stg_unknown_table'];
  const results = {};
  for (const tbl of rejectedTargets) {
    try {
      assertSyntheticTableName(tbl);
      if (!Object.prototype.hasOwnProperty.call(TABLE_MAP, tbl)) {
        throw new Error(`UNKNOWN_BACKUP_TABLE:${tbl}`);
      }
      results[tbl] = false;
    } catch {
      results[tbl] = true;
    }
  }
  return {
    probe: 'BACKUP',
    suiteVersion: PROBE_SUITE_VERSION,
    action,
    runId,
    rejectedTargets: results,
    passed: Object.values(results).every(Boolean),
  };
}
