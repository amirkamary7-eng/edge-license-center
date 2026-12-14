/**
 * EDGE LICENSE CENTER by AMIRBTC — Phase 1.8.5.1.23.2
 * Isolated Synthetic Probe Schema (`staging-probes/phase-1-8-5-1-23/tgcloud/schema.js`)
 *
 * Strictly synthetic `stg_*` tables only. Zero production commercial tables are defined
 * or modified (`users`, `devices`, `trial_activations`, `orders`, `subscriptions`, `licenses`,
 * `audit_logs` are completely untouched).
 *
 * Compatibility:
 * - Official `tgcloud` SQLite runs with `PRAGMA foreign_keys = OFF` and rejects
 *   `.references()` / `foreignKey()`.
 * - Intended parent-child relationships are declared in `STAGING_FOREIGN_KEYS`
 *   for topological restore ordering and post-restore orphan checks.
 */

import { table, integer, text, unique, uniqueIndex, index, sql } from 'sdk/db';

// P1: Transaction boundary probe table
export const stgP1Tx = table(
  'stg_p1_tx',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    runId: text('run_id').notNull(),
    stepKey: text('step_key').notNull(),
    payload: text('payload').notNull(),
    createdAt: text('created_at').notNull(),
  },
  (t) => ({
    runStepUq: unique('stg_p1_tx_run_step_uq').on(t.runId, t.stepKey),
  })
);

// P2: Single-statement CAS concurrency probe table
export const stgP2Cas = table(
  'stg_p2_cas',
  {
    id: text('id').primaryKey(),
    runId: text('run_id').notNull(),
    status: text('status').notNull(), // pending | applied
    version: integer('version').notNull().default(1),
    leaseOwner: text('lease_owner').notNull(),
    appliedBy: text('applied_by'),
    updatedAt: text('updated_at').notNull(),
  },
  (t) => ({
    runIdx: index('stg_p2_cas_run_idx').on(t.runId),
  })
);

// P3: Partial unique index probe table (E2 single active subscription invariant)
export const stgP3Subs = table(
  'stg_p3_subs',
  {
    id: text('id').primaryKey(),
    runId: text('run_id').notNull(),
    userId: text('user_id').notNull(),
    status: text('status').notNull(), // active | expired | revoked | suspended
    createdAt: text('created_at').notNull(),
  },
  (t) => ({
    activeUserPartialUq: uniqueIndex('stg_p3_uq_active_user')
      .on(t.runId, t.userId)
      .where(sql`status = 'active'`),
    runUserIdx: index('stg_p3_subs_run_user_idx').on(t.runId, t.userId),
  })
);

// P4: Atomic upsert/claim/lease/nonce tables
export const stgP4Claims = table(
  'stg_p4_claims',
  {
    claimKey: text('claim_key').primaryKey(),
    runId: text('run_id').notNull(),
    status: text('status').notNull(), // processing | completed | released
    leaseOwner: text('lease_owner').notNull(),
    leaseExpiresAtSec: integer('lease_expires_at_sec').notNull(),
    attemptCount: integer('attempt_count').notNull().default(1),
    updatedAt: text('updated_at').notNull(),
  },
  (t) => ({
    runIdx: index('stg_p4_claims_run_idx').on(t.runId),
  })
);

export const stgP4Nonces = table(
  'stg_p4_nonces',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    runId: text('run_id').notNull(),
    scope: text('scope').notNull(),
    nonce: text('nonce').notNull(),
    actorId: text('actor_id').notNull(),
    createdAt: text('created_at').notNull(),
  },
  (t) => ({
    scopeNonceUq: unique('stg_p4_nonces_scope_nonce_uq').on(t.runId, t.scope, t.nonce),
  })
);

// P5: Frozen canonical commercial policy & lock fencing probe tables
export const stgP5Users = table(
  'stg_p5_users',
  {
    id: text('id').primaryKey(),
    runId: text('run_id').notNull(),
    status: text('status').notNull(), // active | suspended | banned
    restrictionEpoch: integer('restriction_epoch').notNull().default(0),
    updatedAt: text('updated_at').notNull(),
  },
  (t) => ({
    runIdx: index('stg_p5_users_run_idx').on(t.runId),
  })
);

export const stgP5Subs = table(
  'stg_p5_subs',
  {
    id: text('id').primaryKey(),
    runId: text('run_id').notNull(),
    userId: text('user_id').notNull(),
    planCode: text('plan_code').notNull(),
    status: text('status').notNull(), // active | expired | suspended | revoked
    commercialVersion: integer('commercial_version').notNull().default(1),
    clearedRestrictionEpoch: integer('cleared_restriction_epoch').notNull().default(0),
    expiresAtSec: integer('expires_at_sec').notNull(),
    lastAppliedOrderId: text('last_applied_order_id'),
    lastAppliedSoaId: text('last_applied_soa_id'),
    updatedAt: text('updated_at').notNull(),
  },
  (t) => ({
    activePerUserUq: uniqueIndex('stg_p5_subs_active_user_uq')
      .on(t.runId, t.userId)
      .where(sql`status = 'active'`),
    runUserIdx: index('stg_p5_subs_run_user_idx').on(t.runId, t.userId),
  })
);

export const stgP5Orders = table(
  'stg_p5_orders',
  {
    id: text('id').primaryKey(),
    runId: text('run_id').notNull(),
    userId: text('user_id').notNull(),
    subscriptionId: text('subscription_id').notNull(),
    orderType: text('order_type').notNull(), // renewal | upgrade | new
    targetPlanCode: text('target_plan_code').notNull().default('EDGE_1M'),
    status: text('status').notNull(), // confirmed | applying | applied | applied_restricted | rejected
    durationSec: integer('duration_sec').notNull(),
    workerLeaseOwner: text('worker_lease_owner'),
    workerLeaseExpiresAtSec: integer('worker_lease_expires_at_sec').notNull().default(0),
    version: integer('version').notNull().default(1),
    updatedAt: text('updated_at').notNull(),
  },
  (t) => ({
    runIdx: index('stg_p5_orders_run_idx').on(t.runId),
  })
);

export const stgP5Soas = table(
  'stg_p5_soas',
  {
    id: text('id').primaryKey(),
    runId: text('run_id').notNull(),
    orderId: text('order_id').notNull().unique(),
    subscriptionId: text('subscription_id').notNull(),
    baseCommercialVersion: integer('base_commercial_version').notNull(),
    targetCommercialVersion: integer('target_commercial_version').notNull(),
    targetStatus: text('target_status').notNull(),
    targetExpiresAtSec: integer('target_expires_at_sec').notNull(),
    appliedAt: text('applied_at').notNull(),
  },
  (t) => ({
    subTargetVerUq: unique('stg_p5_soas_sub_ver_uq').on(
      t.runId,
      t.subscriptionId,
      t.targetCommercialVersion
    ),
  })
);

export const stgP5Locks = table(
  'stg_p5_locks',
  {
    id: text('id').primaryKey(),
    runId: text('run_id').notNull(),
    entityType: text('entity_type').notNull(), // user | subscription | order
    entityId: text('entity_id').notNull(),
    lockHolder: text('lock_holder').notNull(),
    expiresAtSec: integer('expires_at_sec').notNull(),
    createdAt: text('created_at').notNull(),
  },
  (t) => ({
    entityUq: unique('stg_p5_locks_entity_uq').on(t.runId, t.entityType, t.entityId),
  })
);

export const stgP5Mutations = table(
  'stg_p5_mutations',
  {
    id: text('id').primaryKey(),
    runId: text('run_id').notNull(),
    entityType: text('entity_type').notNull(), // user | subscription | order
    entityId: text('entity_id').notNull(),
    state: text('state').notNull(), // reserved | committed | aborted
    createdAt: text('created_at').notNull(),
  },
  (t) => ({
    runEntityStateIdx: index('stg_p5_mut_entity_state_idx').on(
      t.runId,
      t.entityType,
      t.entityId,
      t.state
    ),
  })
);

// P6: Runtime contention (disjoint + hot-row UPDATE), run-scoped cron jitter, and durable outbox tables
export const stgP6Contention = table(
  'stg_p6_contention',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    runId: text('run_id').notNull(),
    workerSlot: integer('worker_slot').notNull(),
    attempt: integer('attempt').notNull(),
    durationMs: integer('duration_ms').notNull(),
    createdAt: text('created_at').notNull(),
  },
  (t) => ({
    runSlotUq: unique('stg_p6_contention_run_slot_uq').on(t.runId, t.workerSlot),
  })
);

export const stgP6HotRow = table('stg_p6_hot_row', {
  runId: text('run_id').primaryKey(),
  counter: integer('counter').notNull().default(0),
  lastWorkerSlot: integer('last_worker_slot').notNull().default(-1),
  updatedAt: text('updated_at').notNull(),
});

export const stgP6CronRuns = table(
  'stg_p6_cron_runs',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    runId: text('run_id').notNull(),
    scheduledMinuteUtc: text('scheduled_minute_utc').notNull(),
    firedAtMs: integer('fired_at_ms').notNull(),
    jitterMs: integer('jitter_ms').notNull(),
    sweptOutboxCount: integer('swept_outbox_count').notNull().default(0),
    createdAt: text('created_at').notNull(),
  },
  (t) => ({
    runFiredIdx: index('stg_p6_cron_runs_run_fired_idx').on(t.runId, t.firedAtMs),
  })
);

export const stgP6Outbox = table(
  'stg_p6_outbox',
  {
    id: text('id').primaryKey(),
    runId: text('run_id').notNull(),
    status: text('status').notNull(), // pending | leased | completed
    leaseOwner: text('lease_owner'),
    leaseExpiresAtSec: integer('lease_expires_at_sec').notNull().default(0),
    attempts: integer('attempts').notNull().default(0),
    payloadJson: text('payload_json').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (t) => ({
    runStatusIdx: index('stg_p6_outbox_run_status_idx').on(t.runId, t.status),
  })
);

// Section 11: Synthetic parent/child + AUTOINCREMENT + checkpoint tables for Backup/Restore
export const stgBackupParents = table(
  'stg_backup_parents',
  {
    id: text('id').primaryKey(),
    runId: text('run_id').notNull(),
    label: text('label').notNull(),
    commercialVersion: integer('commercial_version').notNull().default(1),
    createdAt: text('created_at').notNull(),
  },
  (t) => ({
    runIdx: index('stg_backup_parents_run_idx').on(t.runId),
  })
);

export const stgBackupChildren = table(
  'stg_backup_children',
  {
    id: text('id').primaryKey(),
    runId: text('run_id').notNull(),
    parentId: text('parent_id').notNull(),
    state: text('state').notNull(),
    createdAt: text('created_at').notNull(),
  },
  (t) => ({
    runParentIdx: index('stg_backup_children_run_parent_idx').on(t.runId, t.parentId),
  })
);

export const stgBackupAuto = table(
  'stg_backup_auto',
  {
    seqId: integer('seq_id').primaryKey({ autoIncrement: true }),
    runId: text('run_id').notNull(),
    parentId: text('parent_id').notNull(),
    note: text('note').notNull(),
    createdAt: text('created_at').notNull(),
  },
  (t) => ({
    runIdx: index('stg_backup_auto_run_idx').on(t.runId),
  })
);

export const stgBackupCheckpoints = table('stg_backup_checkpoints', {
  checkpointKey: text('checkpoint_key').primaryKey(),
  runId: text('run_id').notNull(),
  phase: text('phase').notNull(), // export | restore
  tableName: text('table_name').notNull(),
  lastCursor: text('last_cursor').notNull(),
  completedChunks: integer('completed_chunks').notNull().default(0),
  updatedAt: text('updated_at').notNull(),
});

export const STAGING_SCHEMA_VERSION = 'phase-1.8.5.1.23.2-staging-v2';

export const STAGING_BACKUP_TABLE_INVENTORY = Object.freeze([
  'stg_backup_parents',
  'stg_backup_children',
  'stg_backup_auto',
]);

export const STAGING_FOREIGN_KEYS = Object.freeze([
  {
    childTable: 'stg_p5_subs',
    childColumn: 'user_id',
    parentTable: 'stg_p5_users',
    parentColumn: 'id',
  },
  {
    childTable: 'stg_p5_orders',
    childColumn: 'user_id',
    parentTable: 'stg_p5_users',
    parentColumn: 'id',
  },
  {
    childTable: 'stg_p5_orders',
    childColumn: 'subscription_id',
    parentTable: 'stg_p5_subs',
    parentColumn: 'id',
  },
  {
    childTable: 'stg_p5_soas',
    childColumn: 'order_id',
    parentTable: 'stg_p5_orders',
    parentColumn: 'id',
  },
  {
    childTable: 'stg_p5_soas',
    childColumn: 'subscription_id',
    parentTable: 'stg_p5_subs',
    parentColumn: 'id',
  },
  {
    childTable: 'stg_backup_children',
    childColumn: 'parent_id',
    parentTable: 'stg_backup_parents',
    parentColumn: 'id',
  },
  {
    childTable: 'stg_backup_auto',
    childColumn: 'parent_id',
    parentTable: 'stg_backup_parents',
    parentColumn: 'id',
  },
]);
