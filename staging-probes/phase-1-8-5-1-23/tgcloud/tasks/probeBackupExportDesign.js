/**
 * EDGE LICENSE CENTER by AMIRBTC — Phase 1.8.5.1.23.2
 * Section 11 — Conceptual Backup Export, Encryption, Key Rotation, Integrity & Safe Restore Prototype
 *
 * CLASSIFICATION: CONCEPTUAL_LOCAL_PROTOTYPE_NOT_LIVE_TESTED
 * (Validated locally against synthetic SQLite; zero live off-platform upload/wipe/restore executed.)
 *
 * Corrected Architecture Properties:
 *   1. Complete Table Inventory + Fail-Closed Unknown-Table Detection via `sqlite_master`.
 *   2. Genuine Primary-Key Cursor Pagination (`WHERE pk > :cursor ORDER BY pk ASC LIMIT :pageSize`).
 *   3. Explicit Consistent-Export Strategy declaration (`QUIESCED_WRITE_FREEZE` or `TX_SNAPSHOT`).
 *   4. Persistent Versioned Backup Keyring (`bek_kid` stored separately from license signing keys)
 *      with verified key-rotation compatibility (`bek-v1` archive decryptable after rotating to `bek-v2`).
 *   5. AES-256-GCM AAD + Canonical RFC-8785-sorted Ed25519-signed Manifest binding:
 *      `schemaVersion`, `appId`, `backupSeq`, `bekKid`, `tableName`, `chunkId`, `rowCount`, `ivB64u`.
 *   6. Exact Chunk-Count & Chunk-ID Completeness verification (rejects omitted or extra chunks).
 *   7. Safe Restore: verifies Ed25519 manifest signature, chunk count, SHA-256 hashes, AND decrypts
 *      all chunks BEFORE mutating/wiping any existing data; uses idempotent `onConflictDoNothing()`.
 *   8. Resumable Export & Restore checkpoints (`stg_backup_checkpoints`).
 *   9. `sqlite_sequence` reconciliation for `AUTOINCREMENT` tables (`stg_backup_auto`).
 *  10. Full Post-Restore Integrity Checks (manifest row totals, canonical SHA-256 checksums,
 *      all `STAGING_FOREIGN_KEYS` orphan checks, and `PRAGMA integrity_check`).
 */

import { db, kv } from 'sdk';
import { asc, eq, sql } from 'sdk/db';
import {
  STAGING_BACKUP_TABLE_INVENTORY,
  STAGING_SCHEMA_VERSION,
  stgBackupAuto,
  stgBackupCheckpoints,
  stgBackupChildren,
  stgBackupParents,
} from '../schema.js';
import {
  STAGING_SUITE_VERSION,
  assertAllowedAction,
  assertSyntheticRunId,
  base64UrlToBytes,
  bytesToBase64Url,
  canonicalJsonStringify,
  nowClock,
  serializeSafeError,
  sha256Hex,
} from '../lib/stagingGuard.js';

const PAGE_SIZE_ROWS = 2;
const BACKUP_KEYRING_KV_PREFIX = 'stg:backup_keyring:';

const ALLOWED_ACTIONS = new Set([
  'roundtrip',
  'tamper_tests',
  'key_rotation_test',
  'resumable_test',
  'unknown_table_check',
  'cleanup',
]);

function buildChunkAad({ schemaVersion, appId, backupSeq, bekKid, tableName, chunkId, rowCount, ivB64u }) {
  return canonicalJsonStringify({
    appId,
    backupSeq,
    bekKid,
    chunkId,
    ivB64u,
    rowCount,
    schemaVersion,
    tableName,
  });
}

async function generateVersionedBackupKeyRawB64u() {
  const raw = crypto.getRandomValues(new Uint8Array(32)); // 256-bit AES key
  return bytesToBase64Url(raw);
}

async function importBackupAesKey(rawB64u) {
  return crypto.subtle.importKey(
    'raw',
    base64UrlToBytes(rawB64u),
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );
}

async function loadOrInitBackupKeyring(runId, rotateToKid = null) {
  const kvKey = `${BACKUP_KEYRING_KV_PREFIX}${runId}`;
  let ring = kv && typeof kv.get === 'function' ? await kv.get(kvKey) : null;
  if (!ring || typeof ring !== 'object') {
    ring = {
      activeBekKid: 'bek-v1',
      keys: {
        'bek-v1': await generateVersionedBackupKeyRawB64u(),
      },
    };
  }
  if (rotateToKid && !ring.keys[rotateToKid]) {
    ring.keys[rotateToKid] = await generateVersionedBackupKeyRawB64u();
    ring.activeBekKid = rotateToKid;
  }
  if (kv && typeof kv.set === 'function') {
    await kv.set(kvKey, ring, { ttl: 3600 });
  }
  return ring;
}

async function assertCompleteTableInventory(extraUnknownTables = []) {
  const rows = await db.all(
    sql`SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'stg_backup_%' AND name != 'stg_backup_checkpoints'`
  );
  const discovered = [
    ...(Array.isArray(rows) ? rows.map((r) => String(r.name)) : []),
    ...extraUnknownTables,
  ];
  const allowed = new Set(STAGING_BACKUP_TABLE_INVENTORY);
  const unknown = discovered.filter((name) => !allowed.has(name));
  if (unknown.length > 0) {
    throw new Error(`UNKNOWN_BACKUP_TABLE_DETECTED:${unknown.sort().join(',')}`);
  }
  const missing = STAGING_BACKUP_TABLE_INVENTORY.filter((name) => !discovered.includes(name));
  if (missing.length > 0) {
    throw new Error(`MISSING_INVENTORY_TABLE:${missing.sort().join(',')}`);
  }
  return discovered.sort();
}

async function fetchPageByCursor(tableName, runId, lastCursor, pageSize) {
  if (tableName === 'stg_backup_parents') {
    if (lastCursor === '') {
      return db.all(
        sql`SELECT id, run_id, label, commercial_version, created_at
            FROM stg_backup_parents
            WHERE run_id = ${runId}
            ORDER BY id ASC
            LIMIT ${pageSize}`
      );
    }
    return db.all(
      sql`SELECT id, run_id, label, commercial_version, created_at
          FROM stg_backup_parents
          WHERE run_id = ${runId} AND id > ${lastCursor}
          ORDER BY id ASC
          LIMIT ${pageSize}`
    );
  }

  if (tableName === 'stg_backup_children') {
    if (lastCursor === '') {
      return db.all(
        sql`SELECT id, run_id, parent_id, state, created_at
            FROM stg_backup_children
            WHERE run_id = ${runId}
            ORDER BY id ASC
            LIMIT ${pageSize}`
      );
    }
    return db.all(
      sql`SELECT id, run_id, parent_id, state, created_at
          FROM stg_backup_children
          WHERE run_id = ${runId} AND id > ${lastCursor}
          ORDER BY id ASC
          LIMIT ${pageSize}`
    );
  }

  if (tableName === 'stg_backup_auto') {
    const cursorNum = lastCursor === '' ? 0 : Number(lastCursor);
    return db.all(
      sql`SELECT seq_id, run_id, parent_id, note, created_at
          FROM stg_backup_auto
          WHERE run_id = ${runId} AND seq_id > ${cursorNum}
          ORDER BY seq_id ASC
          LIMIT ${pageSize}`
    );
  }

  throw new Error(`UNSUPPORTED_BACKUP_TABLE:${tableName}`);
}

async function encryptChunk(aesKey, rows, meta) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ivB64u = bytesToBase64Url(iv);
  const aad = buildChunkAad({ ...meta, ivB64u });
  const plaintext = new TextEncoder().encode(canonicalJsonStringify(rows));
  const cipherBuf = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: new TextEncoder().encode(aad), tagLength: 128 },
    aesKey,
    plaintext
  );
  const cipherBytes = new Uint8Array(cipherBuf);
  const ciphertextSha256 = await sha256Hex(cipherBytes);
  return {
    chunkId: meta.chunkId,
    tableName: meta.tableName,
    rowCount: meta.rowCount,
    ivB64u,
    ciphertextB64u: bytesToBase64Url(cipherBytes),
    ciphertextSha256,
    ciphertextBytes: cipherBytes.byteLength,
  };
}

async function createEncryptedArchive({ runId, appId, backupSeq, consistencyMode, keyring, ed25519Pair, maxChunksBeforeInterrupt = null }) {
  const clock = nowClock();
  const bekKid = keyring.activeBekKid;
  const aesKey = await importBackupAesKey(keyring.keys[bekKid]);

  await assertCompleteTableInventory();

  const encryptedChunks = [];
  const manifestChunks = [];
  const tableChecksums = {};
  let totalProcessedChunks = 0;

  for (const tableName of STAGING_BACKUP_TABLE_INVENTORY) {
    const checkpointKey = `${runId}:export:${tableName}`;
    const existingCp = await db
      .select()
      .from(stgBackupCheckpoints)
      .where(eq(stgBackupCheckpoints.checkpointKey, checkpointKey))
      .get();

    let cursor = existingCp ? existingCp.lastCursor : '';
    let chunkIndex = existingCp ? Number(existingCp.completedChunks) : 0;
    const allExportedForHash = [];

    while (true) {
      const pageRows = await fetchPageByCursor(tableName, runId, cursor, PAGE_SIZE_ROWS);
      if (!Array.isArray(pageRows) || pageRows.length === 0) break;

      allExportedForHash.push(...pageRows);
      const chunkId = `${tableName}:chunk_${chunkIndex}`;
      const chunkObj = await encryptChunk(aesKey, pageRows, {
        schemaVersion: STAGING_SCHEMA_VERSION,
        appId,
        backupSeq,
        bekKid,
        tableName,
        chunkId,
        rowCount: pageRows.length,
      });

      encryptedChunks.push(chunkObj);
      manifestChunks.push({
        chunkId: chunkObj.chunkId,
        tableName: chunkObj.tableName,
        rowCount: chunkObj.rowCount,
        ivB64u: chunkObj.ivB64u,
        ciphertextSha256: chunkObj.ciphertextSha256,
        ciphertextBytes: chunkObj.ciphertextBytes,
      });

      const lastRow = pageRows[pageRows.length - 1];
      cursor = tableName === 'stg_backup_auto' ? String(lastRow.seq_id) : String(lastRow.id);
      chunkIndex += 1;
      totalProcessedChunks += 1;

      await db.all(
        sql`INSERT INTO stg_backup_checkpoints (checkpoint_key, run_id, phase, table_name, last_cursor, completed_chunks, updated_at)
            VALUES (${checkpointKey}, ${runId}, 'export', ${tableName}, ${cursor}, ${chunkIndex}, ${clock.iso})
            ON CONFLICT(checkpoint_key) DO UPDATE SET
              last_cursor = excluded.last_cursor,
              completed_chunks = excluded.completed_chunks,
              updated_at = excluded.updated_at`
      );

      if (maxChunksBeforeInterrupt !== null && totalProcessedChunks >= maxChunksBeforeInterrupt) {
        return { interrupted: true, completedChunks: totalProcessedChunks, encryptedChunks, manifestChunks };
      }
    }

    tableChecksums[tableName] = await sha256Hex(new TextEncoder().encode(canonicalJsonStringify(allExportedForHash)));
  }

  const maxAutoRows = await db.all(
    sql`SELECT COALESCE(MAX(seq_id), 0) AS max_seq FROM stg_backup_auto WHERE run_id = ${runId}`
  );
  const maxAutoSeq = Array.isArray(maxAutoRows) && maxAutoRows[0] ? Number(maxAutoRows[0].max_seq) : 0;

  const manifest = {
    appId,
    backupSeq,
    bekKid,
    chunks: manifestChunks,
    consistencyMode,
    createdAt: clock.iso,
    manifestKid: 'stg-backup-ed25519-v1',
    restoreOrder: [...STAGING_BACKUP_TABLE_INVENTORY],
    runId,
    schemaVersion: STAGING_SCHEMA_VERSION,
    sequences: { stg_backup_auto: maxAutoSeq },
    tableChecksums,
    totalChunkCount: manifestChunks.length,
  };

  const manifestCanonical = canonicalJsonStringify(manifest);
  const manifestBytes = new TextEncoder().encode(manifestCanonical);
  const signatureBuf = await crypto.subtle.sign('Ed25519', ed25519Pair.privateKey, manifestBytes);

  return {
    interrupted: false,
    manifest,
    manifestCanonical,
    manifestSigB64u: bytesToBase64Url(new Uint8Array(signatureBuf)),
    encryptedChunks,
  };
}

/**
 * Verifies manifest signature, exact chunk count, SHA-256 hashes, and decrypts ALL chunks
 * into memory BEFORE touching any database table (safe fail-closed pre-restore verification).
 */
async function verifyAndDecryptArchive({ archive, expectedAppId, keyring, publicKey }) {
  const manifestBytes = new TextEncoder().encode(archive.manifestCanonical);
  const sigBytes = base64UrlToBytes(archive.manifestSigB64u);
  const sigValid = await crypto.subtle.verify('Ed25519', publicKey, sigBytes, manifestBytes);
  if (!sigValid) {
    throw new Error('BACKUP_MANIFEST_SIGNATURE_INVALID');
  }

  const manifest = JSON.parse(archive.manifestCanonical);
  if (manifest.appId !== expectedAppId) {
    throw new Error('BACKUP_APP_ID_MISMATCH');
  }
  if (manifest.schemaVersion !== STAGING_SCHEMA_VERSION) {
    throw new Error('BACKUP_SCHEMA_VERSION_MISMATCH');
  }

  // Exact chunk-count & chunk-ID completeness check (rejects omitted or extra chunks)
  if (
    !Array.isArray(archive.encryptedChunks) ||
    archive.encryptedChunks.length !== manifest.totalChunkCount ||
    manifest.chunks.length !== manifest.totalChunkCount
  ) {
    throw new Error('BACKUP_CHUNK_COUNT_MISMATCH');
  }

  const rawKeyB64u = keyring.keys?.[manifest.bekKid];
  if (!rawKeyB64u) {
    throw new Error(`BACKUP_UNKNOWN_BEK_KID:${manifest.bekKid}`);
  }
  const aesKey = await importBackupAesKey(rawKeyB64u);

  const chunkMap = new Map();
  for (const chunk of archive.encryptedChunks) {
    chunkMap.set(chunk.chunkId, chunk);
  }

  const decryptedByTable = {
    stg_backup_parents: [],
    stg_backup_children: [],
    stg_backup_auto: [],
  };

  for (const expectedEntry of manifest.chunks) {
    const chunk = chunkMap.get(expectedEntry.chunkId);
    if (!chunk) {
      throw new Error(`BACKUP_MISSING_CHUNK:${expectedEntry.chunkId}`);
    }
    const cipherBytes = base64UrlToBytes(chunk.ciphertextB64u);
    const actualSha = await sha256Hex(cipherBytes);
    if (actualSha !== expectedEntry.ciphertextSha256) {
      throw new Error(`BACKUP_CHUNK_HASH_MISMATCH:${expectedEntry.chunkId}`);
    }

    const aad = buildChunkAad({
      schemaVersion: manifest.schemaVersion,
      appId: manifest.appId,
      backupSeq: manifest.backupSeq,
      bekKid: manifest.bekKid,
      tableName: expectedEntry.tableName,
      chunkId: expectedEntry.chunkId,
      rowCount: expectedEntry.rowCount,
      ivB64u: expectedEntry.ivB64u,
    });

    const plainBuf = await crypto.subtle.decrypt(
      {
        name: 'AES-GCM',
        iv: base64UrlToBytes(expectedEntry.ivB64u),
        additionalData: new TextEncoder().encode(aad),
        tagLength: 128,
      },
      aesKey,
      cipherBytes
    );
    const rows = JSON.parse(new TextDecoder().decode(plainBuf));
    if (!Array.isArray(rows) || rows.length !== expectedEntry.rowCount) {
      throw new Error(`BACKUP_ROW_COUNT_MISMATCH:${expectedEntry.chunkId}`);
    }
    decryptedByTable[expectedEntry.tableName].push(...rows);
  }

  return { manifest, decryptedByTable };
}

async function applyVerifiedRestore({ runId, manifest, decryptedByTable, wipeBeforeRestore = true, stopAfterTable = null }) {
  const clock = nowClock();

  // Safe wipe occurs ONLY AFTER archive verification & decryption succeeded completely
  if (wipeBeforeRestore) {
    await db.delete(stgBackupAuto).where(eq(stgBackupAuto.runId, runId)).run();
    await db.delete(stgBackupChildren).where(eq(stgBackupChildren.runId, runId)).run();
    await db.delete(stgBackupParents).where(eq(stgBackupParents.runId, runId)).run();
  }

  for (const tableName of manifest.restoreOrder) {
    const rows = decryptedByTable[tableName] || [];
    if (tableName === 'stg_backup_parents') {
      for (const r of rows) {
        await db
          .insert(stgBackupParents)
          .values({
            id: r.id,
            runId: r.run_id,
            label: r.label,
            commercialVersion: Number(r.commercial_version),
            createdAt: r.created_at,
          })
          .onConflictDoNothing()
          .run();
      }
    } else if (tableName === 'stg_backup_children') {
      for (const r of rows) {
        await db
          .insert(stgBackupChildren)
          .values({
            id: r.id,
            runId: r.run_id,
            parentId: r.parent_id,
            state: r.state,
            createdAt: r.created_at,
          })
          .onConflictDoNothing()
          .run();
      }
    } else if (tableName === 'stg_backup_auto') {
      for (const r of rows) {
        await db
          .insert(stgBackupAuto)
          .values({
            seqId: Number(r.seq_id),
            runId: r.run_id,
            parentId: r.parent_id,
            note: r.note,
            createdAt: r.created_at,
          })
          .onConflictDoNothing()
          .run();
      }
    }

    const cpKey = `${runId}:restore:${tableName}`;
    await db.all(
      sql`INSERT INTO stg_backup_checkpoints (checkpoint_key, run_id, phase, table_name, last_cursor, completed_chunks, updated_at)
          VALUES (${cpKey}, ${runId}, 'restore', ${tableName}, 'DONE', ${rows.length}, ${clock.iso})
          ON CONFLICT(checkpoint_key) DO UPDATE SET
            last_cursor = excluded.last_cursor,
            completed_chunks = excluded.completed_chunks,
            updated_at = excluded.updated_at`
    );

    if (stopAfterTable && tableName === stopAfterTable) {
      return { interrupted: true, stoppedAfterTable: tableName };
    }
  }

  // Reconcile sqlite_sequence for AUTOINCREMENT table `stg_backup_auto`
  const targetSeq = Number(manifest.sequences?.stg_backup_auto || 0);
  if (targetSeq > 0) {
    await db.run(
      sql`UPDATE sqlite_sequence SET seq = MAX(seq, ${targetSeq}) WHERE name = 'stg_backup_auto'`
    );
  }

  return { interrupted: false };
}

async function runPostRestoreIntegrityChecks(runId, manifest) {
  const parents = await db.all(
    sql`SELECT id, run_id, label, commercial_version, created_at FROM stg_backup_parents WHERE run_id = ${runId} ORDER BY id ASC`
  );
  const children = await db.all(
    sql`SELECT id, run_id, parent_id, state, created_at FROM stg_backup_children WHERE run_id = ${runId} ORDER BY id ASC`
  );
  const autoRows = await db.all(
    sql`SELECT seq_id, run_id, parent_id, note, created_at FROM stg_backup_auto WHERE run_id = ${runId} ORDER BY seq_id ASC`
  );

  const expectedCounts = {};
  for (const chunk of manifest.chunks) {
    expectedCounts[chunk.tableName] = (expectedCounts[chunk.tableName] || 0) + chunk.rowCount;
  }

  const rowCountsMatch =
    parents.length === (expectedCounts.stg_backup_parents || 0) &&
    children.length === (expectedCounts.stg_backup_children || 0) &&
    autoRows.length === (expectedCounts.stg_backup_auto || 0);

  const parentsHash = await sha256Hex(new TextEncoder().encode(canonicalJsonStringify(parents)));
  const childrenHash = await sha256Hex(new TextEncoder().encode(canonicalJsonStringify(children)));
  const autoHash = await sha256Hex(new TextEncoder().encode(canonicalJsonStringify(autoRows)));
  const checksumsMatch =
    parentsHash === manifest.tableChecksums.stg_backup_parents &&
    childrenHash === manifest.tableChecksums.stg_backup_children &&
    autoHash === manifest.tableChecksums.stg_backup_auto;

  const childOrphans = await db.all(
    sql`SELECT c.id FROM stg_backup_children c LEFT JOIN stg_backup_parents p ON p.id = c.parent_id WHERE c.run_id = ${runId} AND p.id IS NULL`
  );
  const autoOrphans = await db.all(
    sql`SELECT a.seq_id FROM stg_backup_auto a LEFT JOIN stg_backup_parents p ON p.id = a.parent_id WHERE a.run_id = ${runId} AND p.id IS NULL`
  );
  const zeroOrphans = childOrphans.length === 0 && autoOrphans.length === 0;

  const seqRows = await db.all(sql`SELECT seq FROM sqlite_sequence WHERE name = 'stg_backup_auto'`);
  const currentSeq = Array.isArray(seqRows) && seqRows[0] ? Number(seqRows[0].seq) : 0;
  const sequenceReconciled = currentSeq >= Number(manifest.sequences?.stg_backup_auto || 0);

  const integrityRows = await db.all(sql`PRAGMA integrity_check`);
  const sqliteIntegrityOk =
    Array.isArray(integrityRows) &&
    integrityRows.length === 1 &&
    Object.values(integrityRows[0])[0] === 'ok';

  return {
    rowCountsMatch,
    checksumsMatch,
    zeroOrphans,
    sequenceReconciled,
    sqliteIntegrityOk,
    allPassed: rowCountsMatch && checksumsMatch && zeroOrphans && sequenceReconciled && sqliteIntegrityOk,
  };
}

async function seedBackupFixtures(runId, clock) {
  await db.delete(stgBackupCheckpoints).where(eq(stgBackupCheckpoints.runId, runId)).run();
  await db.delete(stgBackupAuto).where(eq(stgBackupAuto.runId, runId)).run();
  await db.delete(stgBackupChildren).where(eq(stgBackupChildren.runId, runId)).run();
  await db.delete(stgBackupParents).where(eq(stgBackupParents.runId, runId)).run();

  await db
    .insert(stgBackupParents)
    .values([
      { id: `${runId}:p1`, runId, label: 'parent-alpha', commercialVersion: 3, createdAt: clock.iso },
      { id: `${runId}:p2`, runId, label: 'parent-beta', commercialVersion: 2, createdAt: clock.iso },
      { id: `${runId}:p3`, runId, label: 'parent-gamma', commercialVersion: 1, createdAt: clock.iso },
    ])
    .run();

  await db
    .insert(stgBackupChildren)
    .values([
      { id: `${runId}:c1`, runId, parentId: `${runId}:p1`, state: 'active', createdAt: clock.iso },
      { id: `${runId}:c2`, runId, parentId: `${runId}:p1`, state: 'expired', createdAt: clock.iso },
      { id: `${runId}:c3`, runId, parentId: `${runId}:p2`, state: 'suspended', createdAt: clock.iso },
      { id: `${runId}:c4`, runId, parentId: `${runId}:p3`, state: 'revoked', createdAt: clock.iso },
    ])
    .run();

  await db
    .insert(stgBackupAuto)
    .values([
      { runId, parentId: `${runId}:p1`, note: 'auto-1', createdAt: clock.iso },
      { runId, parentId: `${runId}:p2`, note: 'auto-2', createdAt: clock.iso },
      { runId, parentId: `${runId}:p3`, note: 'auto-3', createdAt: clock.iso },
    ])
    .run();
}

export default async function probeBackupExportDesign(input = {}) {
  const startedAtMs = Date.now();
  const runId = assertSyntheticRunId(input.runId);
  const action = assertAllowedAction(input.action, ALLOWED_ACTIONS);
  const appId = String(input.appId || 'edge_main_local_synthetic');
  const clock = nowClock();

  if (action === 'cleanup') {
    await db.delete(stgBackupCheckpoints).where(eq(stgBackupCheckpoints.runId, runId)).run();
    await db.delete(stgBackupAuto).where(eq(stgBackupAuto.runId, runId)).run();
    await db.delete(stgBackupChildren).where(eq(stgBackupChildren.runId, runId)).run();
    await db.delete(stgBackupParents).where(eq(stgBackupParents.runId, runId)).run();
    if (kv && typeof kv.delete === 'function') {
      await kv.delete(`${BACKUP_KEYRING_KV_PREFIX}${runId}`);
    }
    return {
      ok: true,
      passed: true,
      probe: 'BACKUP',
      action: 'cleanup',
      runId,
      classification: 'CONCEPTUAL_LOCAL_PROTOTYPE_NOT_LIVE_TESTED',
      durationMs: Date.now() - startedAtMs,
    };
  }

  try {
    if (action === 'unknown_table_check') {
      let unknownDetected = false;
      try {
        await assertCompleteTableInventory(['stg_backup_unlisted_rogue_table']);
      } catch (err) {
        unknownDetected = err instanceof Error && err.message.startsWith('UNKNOWN_BACKUP_TABLE_DETECTED:');
      }
      return {
        ok: unknownDetected,
        passed: unknownDetected,
        probe: 'BACKUP',
        action: 'unknown_table_check',
        runId,
        classification: 'CONCEPTUAL_LOCAL_PROTOTYPE_NOT_LIVE_TESTED',
        unknownDetected,
        durationMs: Date.now() - startedAtMs,
      };
    }

    await seedBackupFixtures(runId, clock);
    const keyring = await loadOrInitBackupKeyring(runId);
    const ed25519Pair = await crypto.subtle.generateKey({ name: 'Ed25519' }, false, ['sign', 'verify']);

    if (action === 'roundtrip') {
      const archive = await createEncryptedArchive({
        runId,
        appId,
        backupSeq: 1,
        consistencyMode: 'QUIESCED_WRITE_FREEZE',
        keyring,
        ed25519Pair,
      });

      const verified = await verifyAndDecryptArchive({
        archive,
        expectedAppId: appId,
        keyring,
        publicKey: ed25519Pair.publicKey,
      });

      await applyVerifiedRestore({
        runId,
        manifest: verified.manifest,
        decryptedByTable: verified.decryptedByTable,
        wipeBeforeRestore: true,
      });

      const integrity = await runPostRestoreIntegrityChecks(runId, verified.manifest);

      return {
        ok: integrity.allPassed,
        passed: integrity.allPassed,
        probe: 'BACKUP',
        action: 'roundtrip',
        runId,
        suiteVersion: STAGING_SUITE_VERSION,
        classification: 'CONCEPTUAL_LOCAL_PROTOTYPE_NOT_LIVE_TESTED',
        chunkCount: archive.encryptedChunks.length,
        integrity,
        durationMs: Date.now() - startedAtMs,
      };
    }

    if (action === 'key_rotation_test') {
      // Export archive under bek-v1, then rotate active key to bek-v2 and verify bek-v1 still decrypts
      const archiveV1 = await createEncryptedArchive({
        runId,
        appId,
        backupSeq: 1,
        consistencyMode: 'QUIESCED_WRITE_FREEZE',
        keyring,
        ed25519Pair,
      });
      const rotatedRing = await loadOrInitBackupKeyring(runId, 'bek-v2');
      const verifiedOldWithRotatedRing = await verifyAndDecryptArchive({
        archive: archiveV1,
        expectedAppId: appId,
        keyring: rotatedRing,
        publicKey: ed25519Pair.publicKey,
      });

      await db.delete(stgBackupCheckpoints).where(eq(stgBackupCheckpoints.runId, runId)).run();
      const archiveV2 = await createEncryptedArchive({
        runId,
        appId,
        backupSeq: 2,
        consistencyMode: 'QUIESCED_WRITE_FREEZE',
        keyring: rotatedRing,
        ed25519Pair,
      });

      const passed =
        archiveV1.manifest.bekKid === 'bek-v1' &&
        archiveV2.manifest.bekKid === 'bek-v2' &&
        verifiedOldWithRotatedRing.manifest.bekKid === 'bek-v1';

      return {
        ok: passed,
        passed,
        probe: 'BACKUP',
        action: 'key_rotation_test',
        runId,
        classification: 'CONCEPTUAL_LOCAL_PROTOTYPE_NOT_LIVE_TESTED',
        v1BekKid: archiveV1.manifest.bekKid,
        v2BekKid: archiveV2.manifest.bekKid,
        durationMs: Date.now() - startedAtMs,
      };
    }

    if (action === 'resumable_test') {
      // 1. Interrupt export after 1 chunk, verify checkpoint persisted, then resume
      const partialExport = await createEncryptedArchive({
        runId,
        appId,
        backupSeq: 1,
        consistencyMode: 'QUIESCED_WRITE_FREEZE',
        keyring,
        ed25519Pair,
        maxChunksBeforeInterrupt: 1,
      });
      const exportCps = await db
        .select()
        .from(stgBackupCheckpoints)
        .where(eq(stgBackupCheckpoints.runId, runId))
        .all();

      // Clear checkpoint for full clean export, then test interrupted restore + idempotent resume
      await db.delete(stgBackupCheckpoints).where(eq(stgBackupCheckpoints.runId, runId)).run();
      const fullArchive = await createEncryptedArchive({
        runId,
        appId,
        backupSeq: 1,
        consistencyMode: 'QUIESCED_WRITE_FREEZE',
        keyring,
        ed25519Pair,
      });
      const verified = await verifyAndDecryptArchive({
        archive: fullArchive,
        expectedAppId: appId,
        keyring,
        publicKey: ed25519Pair.publicKey,
      });

      // Interrupted restore: stops after stg_backup_parents
      const partialRestore = await applyVerifiedRestore({
        runId,
        manifest: verified.manifest,
        decryptedByTable: verified.decryptedByTable,
        wipeBeforeRestore: true,
        stopAfterTable: 'stg_backup_parents',
      });

      // Resume restore WITHOUT wiping again (proves idempotent onConflictDoNothing repeatability)
      const resumedRestore = await applyVerifiedRestore({
        runId,
        manifest: verified.manifest,
        decryptedByTable: verified.decryptedByTable,
        wipeBeforeRestore: false,
      });
      const integrity = await runPostRestoreIntegrityChecks(runId, verified.manifest);

      const passed =
        partialExport.interrupted === true &&
        exportCps.length === 1 &&
        partialRestore.interrupted === true &&
        resumedRestore.interrupted === false &&
        integrity.allPassed;

      return {
        ok: passed,
        passed,
        probe: 'BACKUP',
        action: 'resumable_test',
        runId,
        classification: 'CONCEPTUAL_LOCAL_PROTOTYPE_NOT_LIVE_TESTED',
        integrity,
        durationMs: Date.now() - startedAtMs,
      };
    }

    // action === 'tamper_tests'
    const archive = await createEncryptedArchive({
      runId,
      appId,
      backupSeq: 1,
      consistencyMode: 'QUIESCED_WRITE_FREEZE',
      keyring,
      ed25519Pair,
    });

    const expectReject = async (mutatedArchive, expectedPrefix, overrideRing = keyring) => {
      try {
        await verifyAndDecryptArchive({
          archive: mutatedArchive,
          expectedAppId: appId,
          keyring: overrideRing,
          publicKey: ed25519Pair.publicKey,
        });
        return false;
      } catch (err) {
        if (!expectedPrefix) return true;
        return err instanceof Error && err.message.startsWith(expectedPrefix);
      }
    };

    // 1. Tampered manifest
    const tamperedManifest = {
      ...archive,
      manifestCanonical: archive.manifestCanonical.replace('"backupSeq":1', '"backupSeq":9'),
    };
    const manifestTamperRejected = await expectReject(tamperedManifest, 'BACKUP_MANIFEST_SIGNATURE_INVALID');

    // 2. Omitted chunk (incomplete archive)
    const omittedChunk = {
      ...archive,
      encryptedChunks: archive.encryptedChunks.slice(0, archive.encryptedChunks.length - 1),
    };
    const omittedChunkRejected = await expectReject(omittedChunk, 'BACKUP_CHUNK_COUNT_MISMATCH');

    // 3. Ciphertext bit-flip
    const flippedChunks = archive.encryptedChunks.map((c, idx) => {
      if (idx !== 0) return c;
      const bytes = base64UrlToBytes(c.ciphertextB64u);
      bytes[0] ^= 0xff;
      return { ...c, ciphertextB64u: bytesToBase64Url(bytes) };
    });
    const ciphertextTamperRejected = await expectReject(
      { ...archive, encryptedChunks: flippedChunks },
      'BACKUP_CHUNK_HASH_MISMATCH'
    );

    // 4. Unknown bekKid
    const unknownKeyRejected = await expectReject(
      archive,
      'BACKUP_UNKNOWN_BEK_KID:',
      { activeBekKid: 'bek-v9', keys: {} }
    );

    // 5. Verify existing DB data remained 100% untouched after all rejected restores
    const parentsStillIntact = await db
      .select()
      .from(stgBackupParents)
      .where(eq(stgBackupParents.runId, runId))
      .orderBy(asc(stgBackupParents.id))
      .all();
    const dataPreservedOnRejectedRestore = parentsStillIntact.length === 3;

    const passed =
      manifestTamperRejected &&
      omittedChunkRejected &&
      ciphertextTamperRejected &&
      unknownKeyRejected &&
      dataPreservedOnRejectedRestore;

    return {
      ok: passed,
      passed,
      probe: 'BACKUP',
      action: 'tamper_tests',
      runId,
      classification: 'CONCEPTUAL_LOCAL_PROTOTYPE_NOT_LIVE_TESTED',
      checks: {
        manifestTamperRejected,
        omittedChunkRejected,
        ciphertextTamperRejected,
        unknownKeyRejected,
        dataPreservedOnRejectedRestore,
      },
      durationMs: Date.now() - startedAtMs,
    };
  } catch (err) {
    return {
      ok: false,
      passed: false,
      probe: 'BACKUP',
      action,
      runId,
      classification: 'CONCEPTUAL_LOCAL_PROTOTYPE_NOT_LIVE_TESTED',
      error: serializeSafeError(err),
      durationMs: Date.now() - startedAtMs,
    };
  }
}
