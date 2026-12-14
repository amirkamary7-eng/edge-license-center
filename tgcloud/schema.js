/**
 * EDGE LICENSE CENTER by AMIRBTC (@EDGE_LicenceBot)
 * Telegram Serverless SQLite Schema (`tgcloud/schema.js`) — Phase 1.7.1 Step 1.1
 *
 * Official `@tgcloud/cli@0.3.0` (`sdk/db`) compatibility notes:
 * - Official Telegram Serverless runs with `PRAGMA foreign_keys = OFF` and throws if
 *   `.references()` or `foreignKey()` is called in `schema.js`.
 * - Single-column uniqueness is declared via `.unique()` on each column to avoid
 *   duplicate SQLite B-tree indexes; composite uniqueness uses `unique(...).on(...)`.
 * - Intended foreign-key relationships are explicitly exported in `SCHEMA_FOREIGN_KEYS`
 *   so the local SQLite verification runtime (`PRAGMA foreign_keys = ON`) enforces
 *   strict database-level referential integrity alongside application-level cleanup.
 */

import { table, integer, text, unique, uniqueIndex, index, sql } from 'sdk/db';

/**
 * 1. Authoritative Internal Users (`users`)
 * Maps verified Telegram user IDs (`ctx.initData.user.id`) to an internal user ID.
 */
export const users = table('users', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  telegramId: text('telegram_id').notNull().unique(),
  username: text('username'),
  firstName: text('first_name'),
  status: text('status').notNull().default('active'), // active | suspended | banned
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
});

/**
 * 2. Registered Android Devices (`devices`)
 * Foreign-key relationship: `devices.user_id -> users.id` (ON DELETE RESTRICT).
 * Inserted ONLY after `trial_activations` succeeds (or recovers) and rolled back if
 * receipt signing fails, preventing orphan device records.
 */
export const devices = table(
  'devices',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    userId: integer('user_id').notNull(),
    deviceFingerprint: text('device_fingerprint').notNull().unique(),
    publicKeySpki: text('public_key_spki'),
    status: text('status').notNull().default('active'), // active | blocked
    createdAt: text('created_at').notNull(),
    lastSeenAt: text('last_seen_at').notNull(),
  },
  (t) => ({
    userIdx: index('devices_user_idx').on(t.userId),
  })
);

/**
 * 3. Authoritative One-Time Trial Activations (`trial_activations`)
 * Foreign-key relationship: `trial_activations.user_id -> users.id` (ON DELETE RESTRICT).
 * Enforces all three mandatory uniqueness invariants on a single table:
 * - `UNIQUE(user_id)`: 1:1 binding to internal `users.id`
 * - `UNIQUE(telegram_id)`: defense-in-depth 1:1 binding to Telegram account ID
 * - `UNIQUE(device_fingerprint)`: 1:1 binding to Android Keystore public-key fingerprint (`fp160`)
 * - `UNIQUE(activation_id)`: unique activation UUID
 */
export const trialActivations = table('trial_activations', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  activationId: text('activation_id').notNull().unique(),
  userId: integer('user_id').notNull().unique(),
  telegramId: text('telegram_id').notNull().unique(),
  deviceFingerprint: text('device_fingerprint').notNull().unique(),
  publicKeySpki: text('public_key_spki'),
  status: text('status').notNull().default('active'), // active | expired | revoked
  trialStartsAt: text('trial_starts_at').notNull(),
  trialExpiresAt: text('trial_expires_at').notNull(),
  createdAt: text('created_at').notNull(),
});

/**
 * 4. Durable Handoff Challenge Nonce Store (`request_nonces`)
 * Composite unique constraint: `UNIQUE(scope, nonce)`.
 */
export const requestNonces = table(
  'request_nonces',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    scope: text('scope').notNull(),
    nonce: text('nonce').notNull(),
    actorKey: text('actor_key').notNull(),
    expiresAt: text('expires_at').notNull(),
    createdAt: text('created_at').notNull(),
  },
  (t) => ({
    scopeNonceUq: unique('request_nonces_scope_nonce_uq').on(t.scope, t.nonce),
    expiresIdx: index('request_nonces_expires_idx').on(t.expiresAt),
  })
);

/**
 * 5. Immutable Trial & Security Audit Trail (`audit_logs`)
 */
export const auditLogs = table(
  'audit_logs',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    actorType: text('actor_type').notNull(), // user | system | gateway
    actorId: text('actor_id').notNull(),
    action: text('action').notNull(),
    entityType: text('entity_type').notNull(),
    entityId: text('entity_id').notNull(),
    metadataJson: text('metadata_json').notNull(),
    createdAt: text('created_at').notNull(),
  },
  (t) => ({
    actionIdx: index('audit_logs_action_idx').on(t.action),
    actorIdx: index('audit_logs_actor_idx').on(t.actorType, t.actorId),
  })
);

/**
 * Declarative Foreign-Key Manifest enforced under `PRAGMA foreign_keys = ON`
 * in the local SQLite verification runtime (`tgcloud/testing/tgcloudSqliteRuntime.ts`).
 */
export const SCHEMA_FOREIGN_KEYS = Object.freeze([
  {
    childTable: 'devices',
    childColumn: 'user_id',
    parentTable: 'users',
    parentColumn: 'id',
    onDelete: 'RESTRICT',
    onUpdate: 'RESTRICT',
  },
  {
    childTable: 'trial_activations',
    childColumn: 'user_id',
    parentTable: 'users',
    parentColumn: 'id',
    onDelete: 'RESTRICT',
    onUpdate: 'RESTRICT',
  },
]);

// ============================================================================
// Phase 1.8.5.1.23.5 — Consolidated Synthetic Probe Schema (11 `stg_*` Tables)
//
// Strictly isolated synthetic test tables ONLY:
// - Zero references to or modifications of production tables (`users`, `devices`,
//   `trial_activations`, `request_nonces`, `audit_logs`).
// - All rows are scoped by synthetic `run_id` matching `/^stg_[a-z0-9_-]{4,48}$/`.
// - Consolidates the prior 21-table proposal into 11 tables with zero loss of
//   SQLite transactional, CAS, partial-unique, fencing, or backup/restore semantics.
// ============================================================================

/**
 * S1. Synthetic Probe Control, Challenges, Run Summaries, P4 Claims/Nonces,
 *     P6 Outbox & Backup Checkpoints (`stg_probe_control`)
 */
export const stgProbeControl = table(
  'stg_probe_control',
  {
    id: text('id').primaryKey(),
    runId: text('run_id').notNull(),
    kind: text('kind').notNull(), // challenge | batch_challenge | worker_slot | run_summary | p4_claim | p4_nonce | p6_outbox | backup_checkpoint
    itemKey: text('item_key').notNull(),
    ownerTelegramId: text('owner_telegram_id'),
    probe: text('probe'),
    action: text('action'),
    status: text('status').notNull(),
    leaseOwner: text('lease_owner'),
    leaseExpiresAtSec: integer('lease_expires_at_sec').notNull().default(0),
    attemptCount: integer('attempt_count').notNull().default(0),
    usesRemaining: integer('uses_remaining').notNull().default(0),
    maxUses: integer('max_uses').notNull().default(0),
    payloadJson: text('payload_json').notNull().default('{}'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (t) => ({
    scopeUq: unique('stg_probe_control_scope_uq').on(t.runId, t.kind, t.itemKey),
    runKindIdx: index('stg_probe_control_run_kind_idx').on(t.runId, t.kind),
    expiresIdx: index('stg_probe_control_expires_idx').on(t.kind, t.leaseExpiresAtSec),
  })
);

/**
 * S2. Synthetic Probe Events (`stg_probe_events`)
 * Shared append-only table for P1 transaction boundaries (`kind='p1_tx'`),
 * P6E disjoint contention writes (`kind='p6e_write'`), and P6D cron ticks (`kind='p6d_cron'`).
 */
export const stgProbeEvents = table(
  'stg_probe_events',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    runId: text('run_id').notNull(),
    kind: text('kind').notNull(), // p1_tx | p6e_write | p6d_cron
    stepKey: text('step_key').notNull(),
    slotNum: integer('slot_num').notNull().default(0),
    metricMs: integer('metric_ms').notNull().default(0),
    auxCount: integer('aux_count').notNull().default(0),
    payloadJson: text('payload_json').notNull().default('{}'),
    createdAt: text('created_at').notNull(),
  },
  (t) => ({
    runKindStepUq: unique('stg_probe_events_run_kind_step_uq').on(t.runId, t.kind, t.stepKey),
    runKindIdx: index('stg_probe_events_run_kind_idx').on(t.runId, t.kind),
  })
);

/**
 * S3. Synthetic Probe CAS & Hot-Row Target (`stg_probe_cas`)
 * Shared keyed-row atomic `UPDATE ... RETURNING *` target for P2 CAS (`kind='p2_cas'`)
 * and P6E 20-way hot-row contention (`kind='p6e_hot'`).
 */
export const stgProbeCas = table(
  'stg_probe_cas',
  {
    id: text('id').primaryKey(),
    runId: text('run_id').notNull(),
    kind: text('kind').notNull(), // p2_cas | p6e_hot
    status: text('status').notNull(),
    version: integer('version').notNull().default(1),
    counter: integer('counter').notNull().default(0),
    leaseOwner: text('lease_owner').notNull().default(''),
    appliedBy: text('applied_by'),
    lastWorkerSlot: integer('last_worker_slot').notNull().default(-1),
    updatedAt: text('updated_at').notNull(),
  },
  (t) => ({
    runKindIdx: index('stg_probe_cas_run_kind_idx').on(t.runId, t.kind),
  })
);

/**
 * S4. Synthetic P5 Users (`stg_p5_users`)
 */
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

/**
 * S5. Synthetic P3 + P5 Subscriptions (`stg_p5_subs`)
 * Shared partial unique index (`WHERE status = 'active'`) enforcing the E2 single-active-
 * subscription invariant for both Probe P3 and Probe P5.
 */
export const stgP5Subs = table(
  'stg_p5_subs',
  {
    id: text('id').primaryKey(),
    runId: text('run_id').notNull(),
    userId: text('user_id').notNull(),
    planCode: text('plan_code').notNull().default('EDGE_1M'),
    status: text('status').notNull(), // active | expired | suspended | revoked
    commercialVersion: integer('commercial_version').notNull().default(1),
    clearedRestrictionEpoch: integer('cleared_restriction_epoch').notNull().default(0),
    expiresAtSec: integer('expires_at_sec').notNull().default(0),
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

/**
 * S6. Synthetic P5 Orders (`stg_p5_orders`)
 */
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

/**
 * S7. Synthetic P5 Subscription Order Applications / Causal Markers (`stg_p5_soas`)
 */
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

/**
 * S8. Synthetic P5 Administrative Locks & Reserved Mutations (`stg_p5_fences`)
 * Consolidates `stg_p5_locks` (`fence_kind='lock'`) and `stg_p5_mutations`
 * (`fence_kind='mutation'`) while preserving partial lock uniqueness and multi-row mutation history.
 */
export const stgP5Fences = table(
  'stg_p5_fences',
  {
    id: text('id').primaryKey(),
    runId: text('run_id').notNull(),
    fenceKind: text('fence_kind').notNull(), // lock | mutation
    entityType: text('entity_type').notNull(), // user | subscription | order
    entityId: text('entity_id').notNull(),
    lockHolder: text('lock_holder'),
    state: text('state').notNull(), // active | reserved | committed | aborted
    expiresAtSec: integer('expires_at_sec').notNull().default(0),
    createdAt: text('created_at').notNull(),
  },
  (t) => ({
    activeLockUq: uniqueIndex('stg_p5_fences_lock_uq')
      .on(t.runId, t.entityType, t.entityId)
      .where(sql`fence_kind = 'lock'`),
    lookupIdx: index('stg_p5_fences_lookup_idx').on(
      t.runId,
      t.fenceKind,
      t.entityType,
      t.entityId,
      t.state
    ),
  })
);

/**
 * S9. Synthetic Backup Parents (`stg_backup_parents`)
 */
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

/**
 * S10. Synthetic Backup Children (`stg_backup_children`)
 */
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

/**
 * S11. Synthetic Backup AUTOINCREMENT Table (`stg_backup_auto`)
 */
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

export const SYNTHETIC_SCHEMA_VERSION = 'phase-1.8.5.1.23.5-consolidated-11t-v1';

export const SYNTHETIC_PROBE_TABLES = Object.freeze([
  stgProbeControl,
  stgProbeEvents,
  stgProbeCas,
  stgP5Users,
  stgP5Subs,
  stgP5Orders,
  stgP5Soas,
  stgP5Fences,
  stgBackupParents,
  stgBackupChildren,
  stgBackupAuto,
]);

export const SYNTHETIC_PROBE_TABLE_NAMES = Object.freeze([
  'stg_probe_control',
  'stg_probe_events',
  'stg_probe_cas',
  'stg_p5_users',
  'stg_p5_subs',
  'stg_p5_orders',
  'stg_p5_soas',
  'stg_p5_fences',
  'stg_backup_parents',
  'stg_backup_children',
  'stg_backup_auto',
]);

export const SYNTHETIC_BACKUP_TABLE_INVENTORY = Object.freeze([
  'stg_backup_parents',
  'stg_backup_children',
  'stg_backup_auto',
]);

export const SYNTHETIC_FOREIGN_KEYS = Object.freeze([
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

