/**
 * EDGE LICENSE CENTER by AMIRBTC — Phase 1.8.5.1.23.5
 * Probe P5: Frozen Commercial Policies, 3-Entity Lock Fencing, SOA Causality & Race Patterns
 * (`tgcloud/lib/probes/probeP5FencingPolicies.js`)
 *
 * Uses consolidated synthetic tables:
 *   `stg_p5_users`, `stg_p5_subs`, `stg_p5_orders`, `stg_p5_soas`, `stg_p5_fences`.
 * Zero access to production tables or production KV keys.
 */

import { db as defaultSdkDb } from 'sdk';
import { eq, and, sql } from 'sdk/db';
import {
  stgP5Users,
  stgP5Subs,
  stgP5Orders,
  stgP5Soas,
  stgP5Fences,
} from '../../schema.js';
import {
  PROBE_SUITE_VERSION,
  assertAllowedAction,
  assertSyntheticRunId,
  isSqliteUniqueConstraintError,
  nowClock,
  serializeSafeError,
} from './stagingGuard.js';

const ALLOWED_ACTIONS = new Set([
  'run',
  'race_seed',
  'race_admin_lock',
  'race_renewal',
  'race_ban_user',
  'race_settle_order',
  'race_worker_claim',
  'cleanup',
]);

async function cleanupRun(db, runId) {
  await db.delete(stgP5Soas).where(eq(stgP5Soas.runId, runId));
  await db.delete(stgP5Orders).where(eq(stgP5Orders.runId, runId));
  await db.delete(stgP5Subs).where(eq(stgP5Subs.runId, runId));
  await db.delete(stgP5Fences).where(eq(stgP5Fences.runId, runId));
  await db.delete(stgP5Users).where(eq(stgP5Users.runId, runId));
}

async function runSql6AppliedRestricted(db, runId, orderId, workerOwner, nowSec, nowIso) {
  return db.all(
    sql`UPDATE stg_p5_orders
        SET status = 'applied_restricted', version = version + 1, updated_at = ${nowIso}
        WHERE id = ${orderId}
          AND run_id = ${runId}
          AND status = 'applying'
          AND worker_lease_owner = ${workerOwner}
          AND worker_lease_expires_at_sec > ${nowSec}
          AND EXISTS (
            SELECT 1 FROM stg_p5_users u
            WHERE u.id = stg_p5_orders.user_id AND u.run_id = ${runId} AND u.status IN ('banned', 'suspended')
          )
          AND NOT EXISTS (
            SELECT 1 FROM stg_p5_fences l
            WHERE l.run_id = ${runId} AND l.fence_kind = 'lock' AND l.expires_at_sec > ${nowSec}
              AND ((l.entity_type = 'order' AND l.entity_id = stg_p5_orders.id)
                OR (l.entity_type = 'subscription' AND l.entity_id = stg_p5_orders.subscription_id)
                OR (l.entity_type = 'user' AND l.entity_id = stg_p5_orders.user_id))
          )
          AND NOT EXISTS (
            SELECT 1 FROM stg_p5_fences m
            WHERE m.run_id = ${runId} AND m.fence_kind = 'mutation' AND m.state = 'reserved'
              AND ((m.entity_type = 'order' AND m.entity_id = stg_p5_orders.id)
                OR (m.entity_type = 'subscription' AND m.entity_id = stg_p5_orders.subscription_id)
                OR (m.entity_type = 'user' AND m.entity_id = stg_p5_orders.user_id))
          )
        RETURNING *`
  );
}

export async function runProbeP5(input = {}, deps = {}) {
  const db = deps.db || defaultSdkDb;
  const startedAtMs = Date.now();
  const runId = assertSyntheticRunId(input.runId);
  const action = assertAllowedAction(input.action, ALLOWED_ACTIONS);
  const clock = nowClock();

  if (action === 'cleanup') {
    await cleanupRun(db, runId);
    const remaining = await db.select().from(stgP5Users).where(eq(stgP5Users.runId, runId));
    return {
      ok: true,
      passed: remaining.length === 0,
      cleaned: remaining.length === 0,
      remainingRows: remaining.length,
      probe: 'P5',
      suiteVersion: PROBE_SUITE_VERSION,
      action: 'cleanup',
      runId,
      durationMs: Date.now() - startedAtMs,
    };
  }

  // --- Concurrent Race Actions ---
  const raceUserId = `${runId}:race_usr`;
  const raceSubId = `${runId}:race_sub`;
  const raceOrderId = `${runId}:race_ord`;

  if (action === 'race_seed') {
    await cleanupRun(db, runId);
    await db.insert(stgP5Users).values({
      id: raceUserId,
      runId,
      status: 'active',
      restrictionEpoch: 0,
      updatedAt: clock.iso,
    });
    await db.insert(stgP5Subs).values({
      id: raceSubId,
      runId,
      userId: raceUserId,
      planCode: 'EDGE_1M',
      status: 'expired',
      commercialVersion: 1,
      clearedRestrictionEpoch: 0,
      expiresAtSec: clock.sec - 3600,
      updatedAt: clock.iso,
    });
    await db.insert(stgP5Orders).values({
      id: raceOrderId,
      runId,
      userId: raceUserId,
      subscriptionId: raceSubId,
      orderType: 'renewal',
      targetPlanCode: 'EDGE_1M',
      status: 'confirmed',
      durationSec: 30 * 86400,
      workerLeaseOwner: null,
      workerLeaseExpiresAtSec: 0,
      version: 1,
      updatedAt: clock.iso,
    });
    return {
      ok: true,
      passed: true,
      probe: 'P5',
      suiteVersion: PROBE_SUITE_VERSION,
      action: 'race_seed',
      runId,
      durationMs: Date.now() - startedAtMs,
    };
  }

  if (action === 'race_admin_lock') {
    const lockId = `${runId}:race_lock_sub`;
    const inserted = await db.all(
      sql`INSERT INTO stg_p5_fences (
            id,
            run_id,
            fence_kind,
            entity_type,
            entity_id,
            lock_holder,
            state,
            expires_at_sec,
            created_at
          ) VALUES (
            ${lockId},
            ${runId},
            ${'lock'},
            ${'subscription'},
            ${raceSubId},
            ${'admin_race'},
            ${'active'},
            ${clock.sec + 300},
            ${clock.iso}
          )
          ON CONFLICT DO NOTHING
          RETURNING *`
    );
    return {
      ok: true,
      probe: 'P5',
      suiteVersion: PROBE_SUITE_VERSION,
      action: 'race_admin_lock',
      runId,
      acquired: Array.isArray(inserted) && inserted.length === 1,
      durationMs: Date.now() - startedAtMs,
    };
  }

  if (action === 'race_renewal') {
    const updated = await db.all(
      sql`UPDATE stg_p5_subs
          SET status = 'active',
              expires_at_sec = MAX(${clock.sec}, expires_at_sec) + ${30 * 86400},
              commercial_version = commercial_version + 1,
              updated_at = ${clock.iso}
          WHERE id = ${raceSubId}
            AND run_id = ${runId}
            AND status = 'expired'
            AND EXISTS (
              SELECT 1 FROM stg_p5_users u
              WHERE u.id = stg_p5_subs.user_id AND u.run_id = ${runId} AND u.status = 'active'
            )
            AND NOT EXISTS (
              SELECT 1 FROM stg_p5_fences l
              WHERE l.run_id = ${runId} AND l.fence_kind = 'lock' AND l.expires_at_sec > ${clock.sec}
                AND ((l.entity_type = 'subscription' AND l.entity_id = stg_p5_subs.id)
                  OR (l.entity_type = 'user' AND l.entity_id = stg_p5_subs.user_id))
            )
          RETURNING *`
    );
    return {
      ok: true,
      probe: 'P5',
      suiteVersion: PROBE_SUITE_VERSION,
      action: 'race_renewal',
      runId,
      renewed: Array.isArray(updated) && updated.length === 1,
      durationMs: Date.now() - startedAtMs,
    };
  }

  if (action === 'race_ban_user') {
    const banned = await db.all(
      sql`UPDATE stg_p5_users
          SET status = 'banned', restriction_epoch = restriction_epoch + 1, updated_at = ${clock.iso}
          WHERE id = ${raceUserId} AND run_id = ${runId} AND status = 'active'
          RETURNING *`
    );
    return {
      ok: true,
      probe: 'P5',
      suiteVersion: PROBE_SUITE_VERSION,
      action: 'race_ban_user',
      runId,
      banned: Array.isArray(banned) && banned.length === 1,
      durationMs: Date.now() - startedAtMs,
    };
  }

  if (action === 'race_settle_order') {
    const settled = await db.all(
      sql`UPDATE stg_p5_orders
          SET status = 'applied', version = version + 1, updated_at = ${clock.iso}
          WHERE id = ${raceOrderId}
            AND run_id = ${runId}
            AND status = 'confirmed'
            AND EXISTS (
              SELECT 1 FROM stg_p5_users u
              WHERE u.id = stg_p5_orders.user_id AND u.run_id = ${runId} AND u.status = 'active'
            )
          RETURNING *`
    );
    return {
      ok: true,
      probe: 'P5',
      suiteVersion: PROBE_SUITE_VERSION,
      action: 'race_settle_order',
      runId,
      settled: Array.isArray(settled) && settled.length === 1,
      durationMs: Date.now() - startedAtMs,
    };
  }

  if (action === 'race_worker_claim') {
    const workerId =
      typeof input.workerId === 'string' && /^[a-zA-Z0-9_.:-]{1,64}$/.test(input.workerId)
        ? input.workerId
        : 'worker_x';
    const claimed = await db.all(
      sql`UPDATE stg_p5_orders
          SET status = 'applying',
              worker_lease_owner = ${workerId},
              worker_lease_expires_at_sec = ${clock.sec + 120},
              version = version + 1,
              updated_at = ${clock.iso}
          WHERE id = ${raceOrderId}
            AND run_id = ${runId}
            AND status = 'confirmed'
            AND version = 1
          RETURNING *`
    );
    return {
      ok: true,
      probe: 'P5',
      suiteVersion: PROBE_SUITE_VERSION,
      action: 'race_worker_claim',
      runId,
      workerId,
      won: Array.isArray(claimed) && claimed.length === 1,
      durationMs: Date.now() - startedAtMs,
    };
  }

  // --- action === 'run' (Comprehensive 17-Check Policy & 3-Entity Guard Verification) ---
  await cleanupRun(db, runId);

  const checks = {
    u2BanPreservesPreBanExpiredAndSuspendsActive: false,
    lockOrderBlocksSql6Restricted: false,
    lockSubscriptionBlocksSql6Restricted: false,
    lockUserBlocksSql6Restricted: false,
    reservedMutOrderBlocksSql6Restricted: false,
    reservedMutSubscriptionBlocksSql6Restricted: false,
    reservedMutUserBlocksSql6Restricted: false,
    expiredLockAndNonReservedMutationsDoNotBlock: false,
    positiveSql6AppliedRestrictedSucceeded: false,
    staleWrongOwnerLeaseRejected: false,
    staleExpiredLeaseRejected: false,
    b2SuspendedSubBlockedPostUnbanWithoutClearance: false,
    e1DelayedRenewalAnchoredAtMaxNow: false,
    b2PostUnbanPreBanExpiredSyncsClearedEpoch: false,
    soaCausalMarkerRecordedAndDuplicateVersionRejected: false,
    e2ActiveCollisionRejectedWithUniqueError: false,
    e1ActiveRenewalAndUpgradeAnchoredAtExistingExpiry: false,
    errors: [],
  };

  const userId = `${runId}:usr_1`;
  const expiredSubId = `${runId}:sub_expired`;
  const activeSubId = `${runId}:sub_active`;
  const secondExpiredSubId = `${runId}:sub_expired_2`;
  const orderId = `${runId}:ord_1`;
  const order2Id = `${runId}:ord_2`;
  const orderUpgradeId = `${runId}:ord_3_upgrade`;
  const durationSec = 30 * 86400;
  const upgradeDurationSec = 90 * 86400;
  const pastExpirySec = clock.sec - 86400 * 10;
  const futureExpirySec = clock.sec + 86400 * 15;

  try {
    await db.insert(stgP5Users).values({
      id: userId,
      runId,
      status: 'active',
      restrictionEpoch: 0,
      updatedAt: clock.iso,
    });

    await db.insert(stgP5Subs).values([
      {
        id: expiredSubId,
        runId,
        userId,
        planCode: 'EDGE_1M',
        status: 'expired',
        commercialVersion: 1,
        clearedRestrictionEpoch: 0,
        expiresAtSec: pastExpirySec,
        updatedAt: clock.iso,
      },
      {
        id: activeSubId,
        runId,
        userId,
        planCode: 'EDGE_1M',
        status: 'active',
        commercialVersion: 1,
        clearedRestrictionEpoch: 0,
        expiresAtSec: futureExpirySec,
        updatedAt: clock.iso,
      },
    ]);

    // 1. U2 + B2-A: Ban user, suspend active subs only, preserve pre-ban expired sub
    await db.all(
      sql`UPDATE stg_p5_users
          SET status = 'banned', restriction_epoch = restriction_epoch + 1, updated_at = ${clock.iso}
          WHERE id = ${userId} AND run_id = ${runId}
          RETURNING *`
    );
    await db.all(
      sql`UPDATE stg_p5_subs
          SET status = 'suspended', commercial_version = commercial_version + 1, updated_at = ${clock.iso}
          WHERE run_id = ${runId} AND user_id = ${userId} AND status = 'active'
          RETURNING *`
    );

    const subsAfterBan = await db.select().from(stgP5Subs).where(eq(stgP5Subs.runId, runId));
    const expiredAfterBan = subsAfterBan.find((s) => s.id === expiredSubId);
    const activeAfterBan = subsAfterBan.find((s) => s.id === activeSubId);
    checks.u2BanPreservesPreBanExpiredAndSuspendsActive = Boolean(
      expiredAfterBan &&
        expiredAfterBan.status === 'expired' &&
        expiredAfterBan.expiresAtSec === pastExpirySec &&
        activeAfterBan &&
        activeAfterBan.status === 'suspended'
    );

    // 2. Seed applying order & test ALL 6 entity lock / reserved-mutation combinations
    await db.insert(stgP5Orders).values({
      id: orderId,
      runId,
      userId,
      subscriptionId: expiredSubId,
      orderType: 'renewal',
      targetPlanCode: 'EDGE_1M',
      status: 'applying',
      durationSec,
      workerLeaseOwner: 'worker_valid',
      workerLeaseExpiresAtSec: clock.sec + 120,
      version: 1,
      updatedAt: clock.iso,
    });

    const entityTargets = [
      { key: 'Order', entityType: 'order', entityId: orderId },
      { key: 'Subscription', entityType: 'subscription', entityId: expiredSubId },
      { key: 'User', entityType: 'user', entityId: userId },
    ];

    for (const target of entityTargets) {
      await db.delete(stgP5Fences).where(eq(stgP5Fences.runId, runId));
      await db.insert(stgP5Fences).values({
        id: `${runId}:lock_${target.entityType}`,
        runId,
        fenceKind: 'lock',
        entityType: target.entityType,
        entityId: target.entityId,
        lockHolder: 'admin_1',
        state: 'active',
        expiresAtSec: clock.sec + 300,
        createdAt: clock.iso,
      });
      const res = await runSql6AppliedRestricted(db, runId, orderId, 'worker_valid', clock.sec, clock.iso);
      checks[`lock${target.key}BlocksSql6Restricted`] = Array.isArray(res) && res.length === 0;
    }

    for (const target of entityTargets) {
      await db.delete(stgP5Fences).where(eq(stgP5Fences.runId, runId));
      await db.insert(stgP5Fences).values({
        id: `${runId}:mut_${target.entityType}`,
        runId,
        fenceKind: 'mutation',
        entityType: target.entityType,
        entityId: target.entityId,
        lockHolder: null,
        state: 'reserved',
        expiresAtSec: 0,
        createdAt: clock.iso,
      });
      const res = await runSql6AppliedRestricted(db, runId, orderId, 'worker_valid', clock.sec, clock.iso);
      checks[`reservedMut${target.key}BlocksSql6Restricted`] =
        Array.isArray(res) && res.length === 0;
    }

    // 3. Stale worker leases (wrong owner AND expired valid owner)
    await db.delete(stgP5Fences).where(eq(stgP5Fences.runId, runId));

    const wrongOwnerAttempt = await runSql6AppliedRestricted(
      db,
      runId,
      orderId,
      'worker_stale',
      clock.sec,
      clock.iso
    );
    checks.staleWrongOwnerLeaseRejected =
      Array.isArray(wrongOwnerAttempt) && wrongOwnerAttempt.length === 0;

    const expiredLeaseAttempt = await runSql6AppliedRestricted(
      db,
      runId,
      orderId,
      'worker_valid',
      clock.sec + 300,
      clock.iso
    );
    checks.staleExpiredLeaseRejected =
      Array.isArray(expiredLeaseAttempt) && expiredLeaseAttempt.length === 0;

    // 4. Expired lock + committed/aborted mutations do NOT block positive SQL-6-APPLIED-RESTRICTED
    await db.insert(stgP5Fences).values([
      {
        id: `${runId}:lock_expired`,
        runId,
        fenceKind: 'lock',
        entityType: 'user',
        entityId: userId,
        lockHolder: 'admin_old',
        state: 'active',
        expiresAtSec: clock.sec - 10,
        createdAt: clock.iso,
      },
      {
        id: `${runId}:mut_committed`,
        runId,
        fenceKind: 'mutation',
        entityType: 'subscription',
        entityId: expiredSubId,
        lockHolder: null,
        state: 'committed',
        expiresAtSec: 0,
        createdAt: clock.iso,
      },
      {
        id: `${runId}:mut_aborted`,
        runId,
        fenceKind: 'mutation',
        entityType: 'order',
        entityId: orderId,
        lockHolder: null,
        state: 'aborted',
        expiresAtSec: 0,
        createdAt: clock.iso,
      },
    ]);

    const positiveRestricted = await runSql6AppliedRestricted(
      db,
      runId,
      orderId,
      'worker_valid',
      clock.sec,
      clock.iso
    );
    checks.positiveSql6AppliedRestrictedSucceeded =
      Array.isArray(positiveRestricted) &&
      positiveRestricted.length === 1 &&
      positiveRestricted[0].status === 'applied_restricted';
    checks.expiredLockAndNonReservedMutationsDoNotBlock =
      checks.positiveSql6AppliedRestrictedSucceeded;

    // 5. Unban user (status = 'active', restriction_epoch remains 1)
    await db.all(
      sql`UPDATE stg_p5_users
          SET status = 'active', updated_at = ${clock.iso}
          WHERE id = ${userId} AND run_id = ${runId}
          RETURNING *`
    );

    // 5a. B2 Negative: suspended (pre-ban active) sub blocked from ordinary E1 renewal without clearance
    const blockedSuspendedRenewal = await db.all(
      sql`UPDATE stg_p5_subs
          SET status = 'active',
              expires_at_sec = MAX(${clock.sec}, expires_at_sec) + ${durationSec},
              commercial_version = commercial_version + 1,
              updated_at = ${clock.iso}
          WHERE id = ${activeSubId}
            AND run_id = ${runId}
            AND (
              status = 'expired'
              OR (status = 'active' AND cleared_restriction_epoch >= (
                SELECT u.restriction_epoch FROM stg_p5_users u
                WHERE u.id = stg_p5_subs.user_id AND u.run_id = ${runId}
              ))
            )
            AND EXISTS (
              SELECT 1 FROM stg_p5_users u
              WHERE u.id = stg_p5_subs.user_id AND u.run_id = ${runId} AND u.status = 'active'
            )
          RETURNING *`
    );
    checks.b2SuspendedSubBlockedPostUnbanWithoutClearance =
      Array.isArray(blockedSuspendedRenewal) && blockedSuspendedRenewal.length === 0;

    // 5b. B2 Positive + E1 Delayed Renewal + SOA #1 causal marker
    const soa1Id = `${runId}:soa_1`;
    const targetExpires1 = Math.max(clock.sec, pastExpirySec) + durationSec;
    await db.insert(stgP5Orders).values({
      id: order2Id,
      runId,
      userId,
      subscriptionId: expiredSubId,
      orderType: 'renewal',
      targetPlanCode: 'EDGE_1M',
      status: 'applying',
      durationSec,
      workerLeaseOwner: 'worker_valid',
      workerLeaseExpiresAtSec: clock.sec + 120,
      version: 1,
      updatedAt: clock.iso,
    });

    await db.insert(stgP5Soas).values({
      id: soa1Id,
      runId,
      orderId: order2Id,
      subscriptionId: expiredSubId,
      baseCommercialVersion: 1,
      targetCommercialVersion: 2,
      targetStatus: 'active',
      targetExpiresAtSec: targetExpires1,
      appliedAt: clock.iso,
    });

    const renewedRows = await db.all(
      sql`UPDATE stg_p5_subs
          SET status = 'active',
              expires_at_sec = MAX(${clock.sec}, expires_at_sec) + ${durationSec},
              commercial_version = commercial_version + 1,
              cleared_restriction_epoch = (
                SELECT u.restriction_epoch FROM stg_p5_users u
                WHERE u.id = stg_p5_subs.user_id AND u.run_id = ${runId}
              ),
              last_applied_order_id = ${order2Id},
              last_applied_soa_id = ${soa1Id},
              updated_at = ${clock.iso}
          WHERE id = ${expiredSubId}
            AND run_id = ${runId}
            AND status = 'expired'
            AND commercial_version = 1
            AND EXISTS (
              SELECT 1 FROM stg_p5_users u
              WHERE u.id = stg_p5_subs.user_id AND u.run_id = ${runId} AND u.status = 'active'
            )
            AND NOT EXISTS (
              SELECT 1 FROM stg_p5_fences l
              WHERE l.run_id = ${runId} AND l.fence_kind = 'lock' AND l.expires_at_sec > ${clock.sec}
                AND ((l.entity_type = 'subscription' AND l.entity_id = stg_p5_subs.id)
                  OR (l.entity_type = 'user' AND l.entity_id = stg_p5_subs.user_id))
            )
            AND NOT EXISTS (
              SELECT 1 FROM stg_p5_fences m
              WHERE m.run_id = ${runId} AND m.fence_kind = 'mutation' AND m.state = 'reserved'
                AND ((m.entity_type = 'subscription' AND m.entity_id = stg_p5_subs.id)
                  OR (m.entity_type = 'user' AND m.entity_id = stg_p5_subs.user_id))
            )
          RETURNING *`
    );

    const renewed = Array.isArray(renewedRows) ? renewedRows[0] : null;
    checks.e1DelayedRenewalAnchoredAtMaxNow = Boolean(
      renewed &&
        renewed.status === 'active' &&
        Number(renewed.expires_at_sec) === clock.sec + durationSec
    );
    checks.b2PostUnbanPreBanExpiredSyncsClearedEpoch = Boolean(
      renewed &&
        Number(renewed.cleared_restriction_epoch) === 1 &&
        Number(renewed.commercial_version) === 2 &&
        renewed.last_applied_order_id === order2Id &&
        renewed.last_applied_soa_id === soa1Id
    );

    // 6. SOA duplicate target_commercial_version rejected with UNIQUE error
    let duplicateSoaRejected = false;
    try {
      await db.insert(stgP5Soas).values({
        id: `${runId}:soa_dup_ver`,
        runId,
        orderId: `${runId}:ord_fake_dup`,
        subscriptionId: expiredSubId,
        baseCommercialVersion: 1,
        targetCommercialVersion: 2,
        targetStatus: 'active',
        targetExpiresAtSec: targetExpires1,
        appliedAt: clock.iso,
      });
    } catch (err) {
      duplicateSoaRejected = isSqliteUniqueConstraintError(err);
    }
    checks.soaCausalMarkerRecordedAndDuplicateVersionRejected = Boolean(
      renewed && renewed.last_applied_soa_id === soa1Id && duplicateSoaRejected
    );

    // 7. E2 Active Collision rejected via shared partial unique index `stg_p5_subs_active_user_uq`
    await db.insert(stgP5Subs).values({
      id: secondExpiredSubId,
      runId,
      userId,
      planCode: 'EDGE_1M',
      status: 'expired',
      commercialVersion: 1,
      clearedRestrictionEpoch: 1,
      expiresAtSec: pastExpirySec,
      updatedAt: clock.iso,
    });

    try {
      await db
        .update(stgP5Subs)
        .set({ status: 'active', commercialVersion: 2, updatedAt: clock.iso })
        .where(and(eq(stgP5Subs.id, secondExpiredSubId), eq(stgP5Subs.runId, runId)));
    } catch (err) {
      checks.e2ActiveCollisionRejectedWithUniqueError = isSqliteUniqueConstraintError(err);
    }

    // 8. E1 Active Renewal + Plan Upgrade (`EDGE_1M` -> `EDGE_3M`) anchored at existing future expiry
    const soa2Id = `${runId}:soa_2_upgrade`;
    const expectedUpgradeExpiry = targetExpires1 + upgradeDurationSec;
    await db.insert(stgP5Orders).values({
      id: orderUpgradeId,
      runId,
      userId,
      subscriptionId: expiredSubId,
      orderType: 'upgrade',
      targetPlanCode: 'EDGE_3M',
      status: 'applying',
      durationSec: upgradeDurationSec,
      workerLeaseOwner: 'worker_valid',
      workerLeaseExpiresAtSec: clock.sec + 120,
      version: 1,
      updatedAt: clock.iso,
    });

    await db.insert(stgP5Soas).values({
      id: soa2Id,
      runId,
      orderId: orderUpgradeId,
      subscriptionId: expiredSubId,
      baseCommercialVersion: 2,
      targetCommercialVersion: 3,
      targetStatus: 'active',
      targetExpiresAtSec: expectedUpgradeExpiry,
      appliedAt: clock.iso,
    });

    const upgradedRows = await db.all(
      sql`UPDATE stg_p5_subs
          SET plan_code = 'EDGE_3M',
              expires_at_sec = MAX(${clock.sec}, expires_at_sec) + ${upgradeDurationSec},
              commercial_version = commercial_version + 1,
              last_applied_order_id = ${orderUpgradeId},
              last_applied_soa_id = ${soa2Id},
              updated_at = ${clock.iso}
          WHERE id = ${expiredSubId}
            AND run_id = ${runId}
            AND status = 'active'
            AND commercial_version = 2
            AND cleared_restriction_epoch >= (
              SELECT u.restriction_epoch FROM stg_p5_users u
              WHERE u.id = stg_p5_subs.user_id AND u.run_id = ${runId}
            )
          RETURNING *`
    );

    const upgraded = Array.isArray(upgradedRows) ? upgradedRows[0] : null;
    checks.e1ActiveRenewalAndUpgradeAnchoredAtExistingExpiry = Boolean(
      upgraded &&
        upgraded.plan_code === 'EDGE_3M' &&
        Number(upgraded.expires_at_sec) === expectedUpgradeExpiry &&
        Number(upgraded.commercial_version) === 3 &&
        upgraded.last_applied_order_id === orderUpgradeId &&
        upgraded.last_applied_soa_id === soa2Id
    );
  } catch (err) {
    checks.errors.push(serializeSafeError(err));
  }

  const { errors, ...booleanChecks } = checks;
  const passed = Object.values(booleanChecks).every(Boolean) && errors.length === 0;

  return {
    ok: passed,
    passed,
    probe: 'P5',
    suiteVersion: PROBE_SUITE_VERSION,
    action: 'run',
    runId,
    checks,
    durationMs: Date.now() - startedAtMs,
  };
}
