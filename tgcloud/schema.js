/**
 * EDGE LICENSE CENTER by AMIRBTC (@EDGE_LicenceBot)
 * Telegram Serverless SQLite Schema (`tgcloud/schema.js`) — Phase 1.7.1 Step 1.1
 *
 * Official `@tgcloud/cli@0.3.0` (`sdk/db`) compatibility notes:
 * - Official Telegram Serverless runs with `PRAGMA foreign_keys = OFF` and throws if
 *   `.references()` or `foreignKey()` is called in `schema.js`.
 * - Single-column uniqueness is declared via `.unique()` on each column to avoid
 *   duplicate SQLite B-tree indexes; composite uniqueness uses `unique(...).on(...)`.
 * - Intended foreign-key relationships are exported in `tgcloud/lib/schemaMetadata.js`
 *   (`SCHEMA_FOREIGN_KEYS`) so the local SQLite verification runtime (`PRAGMA foreign_keys = ON`)
 *   enforces strict database-level referential integrity alongside application-level cleanup.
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

// ============================================================================
// Phase 57.2.2 — Canonical Commercial Schema (10 Additive Production Tables)
//
// Compatibility & isolation rules:
// - Strictly additive: ZERO changes to the 5 Trial tables or 11 `stg_*` tables.
// - NO `.references()` or `foreignKey()` calls (unsupported in `@tgcloud/cli@0.3.0`).
// - NO partial unique indexes (`uniqueIndex(...).where(...)`) — avoids unverified
//   cloud SQLite behavior by using explicit deterministic slot-key columns inside
//   standard `unique(...).on(...)` constraints (`'OPEN'` / `'CLOSED:<orderCode>'`,
//   `'ACTIVE'` / `'CLOSED:<id>'`, `'LOCK'` / `'MUT:<id>'`).
// - Declarative foreign-key relationships live exclusively in
//   `tgcloud/lib/schemaMetadata.js` (`COMMERCIAL_FOREIGN_KEYS`).
// ============================================================================

/**
 * C1. Authoritative Commercial Subscription Plans (`plans`)
 * Server-side source of truth for plan pricing, duration, and max devices.
 */
export const plans = table(
  'plans',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    code: text('code').notNull().unique(), // EDGE_1M | EDGE_3M | EDGE_6M | EDGE_12M
    nameEn: text('name_en').notNull(),
    nameFa: text('name_fa').notNull(),
    durationMonths: integer('duration_months').notNull(),
    durationDays: integer('duration_days').notNull(),
    priceUsdcMicro: integer('price_usdc_micro').notNull(),
    priceUsdDisplay: text('price_usd_display').notNull(),
    maxDevices: integer('max_devices').notNull(),
    isActive: integer('is_active').notNull().default(1), // 1 = active | 0 = inactive
    sortOrder: integer('sort_order').notNull().default(0),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (t) => ({
    activeSortIdx: index('plans_active_sort_idx').on(t.isActive, t.sortOrder),
  })
);

/**
 * C2. Canonical Commercial Orders (`orders`)
 * Enforces open-order dedupe per (user_id, plan_code) and payable-amount uniqueness
 * via standard UNIQUE constraints on slot keys (`open_slot_key`, `payable_slot_key`)
 * without partial unique indexes.
 * Stores immutable payment snapshot fields + `snapshot_hash` (SHA-256 hex).
 */
export const orders = table(
  'orders',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    orderCode: text('order_code').notNull().unique(),
    userId: integer('user_id').notNull(),
    telegramId: text('telegram_id').notNull(),
    planId: integer('plan_id').notNull(),
    planCode: text('plan_code').notNull(),
    orderType: text('order_type').notNull().default('new'), // new | renewal | upgrade
    targetSubscriptionId: integer('target_subscription_id'),
    status: text('status').notNull(), // draft_phase0 | pending_payment | tx_submitted | verifying | confirmed | cancelled | expired | rejected
    paymentMode: text('payment_mode').notNull().default('DRY_RUN'), // DRY_RUN (Phase 57.2.2 mandatory) | LIVE (blocked)
    openSlotKey: text('open_slot_key').notNull(), // 'OPEN' while active/open | 'CLOSED:<orderCode>' when terminal
    payableSlotKey: text('payable_slot_key').notNull().unique(), // '<payableAmountUsdcMicro>' while held | 'CLOSED:<orderCode>' when released
    chainId: integer('chain_id').notNull(),
    network: text('network').notNull(),
    tokenContract: text('token_contract').notNull(),
    tokenDecimals: integer('token_decimals').notNull(),
    receiverWallet: text('receiver_wallet').notNull(),
    expectedSenderWallet: text('expected_sender_wallet'),
    baseAmountUsdcMicro: integer('base_amount_usdc_micro').notNull(),
    uniqueOffsetMicro: integer('unique_offset_micro').notNull(),
    payableAmountUsdcMicro: integer('payable_amount_usdc_micro').notNull(),
    baseAmountUsd: text('base_amount_usd').notNull(),
    configVersion: integer('config_version').notNull(),
    snapshotHash: text('snapshot_hash').notNull(),
    version: integer('version').notNull().default(1),
    cancelReason: text('cancel_reason'),
    cancelledAt: text('cancelled_at'),
    expiresAt: text('expires_at').notNull(),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (t) => ({
    openUserPlanUq: unique('orders_open_user_plan_uq').on(t.userId, t.planCode, t.openSlotKey),
    userStatusIdx: index('orders_user_status_idx').on(t.userId, t.status),
    statusExpiresIdx: index('orders_status_expires_idx').on(t.status, t.expiresAt),
    telegramStatusIdx: index('orders_telegram_status_idx').on(t.telegramId, t.status),
  })
);

/**
 * C3. On-Chain Payments (`payments`)
 * One active payment per order via `UNIQUE(order_id, active_slot_key)` and
 * global transaction hash uniqueness via `tx_hash`.
 */
export const payments = table(
  'payments',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    orderId: integer('order_id').notNull(),
    orderCode: text('order_code').notNull(),
    userId: integer('user_id').notNull(),
    telegramId: text('telegram_id').notNull(),
    txHash: text('tx_hash').notNull().unique(),
    activeSlotKey: text('active_slot_key').notNull(), // 'ACTIVE' | 'REJECTED:<txHash>'
    chainId: integer('chain_id').notNull(),
    network: text('network').notNull(),
    tokenContract: text('token_contract').notNull(),
    senderAddress: text('sender_address').notNull(),
    receiverAddress: text('receiver_address').notNull(),
    amountUsdcMicro: integer('amount_usdc_micro').notNull(),
    blockNumber: integer('block_number'),
    confirmations: integer('confirmations').notNull().default(0),
    status: text('status').notNull(), // submitted | verifying | confirmed | rejected
    verificationNote: text('verification_note'),
    verifiedAt: text('verified_at'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (t) => ({
    orderActiveUq: unique('payments_order_active_uq').on(t.orderId, t.activeSlotKey),
    userStatusIdx: index('payments_user_status_idx').on(t.userId, t.status),
    orderCodeIdx: index('payments_order_code_idx').on(t.orderCode),
  })
);

/**
 * C4. Authoritative Commercial Subscriptions (`subscriptions`)
 * At most one active subscription per user via `UNIQUE(user_id, active_slot_key)`.
 */
export const subscriptions = table(
  'subscriptions',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    userId: integer('user_id').notNull(),
    telegramId: text('telegram_id').notNull(),
    planId: integer('plan_id').notNull(),
    planCode: text('plan_code').notNull(),
    orderId: integer('order_id').notNull().unique(),
    activeSlotKey: text('active_slot_key').notNull(), // 'ACTIVE' | 'CLOSED:<orderId>'
    status: text('status').notNull(), // active | expired | suspended | revoked
    commercialVersion: integer('commercial_version').notNull().default(1),
    clearedRestrictionEpoch: integer('cleared_restriction_epoch').notNull().default(0),
    startsAt: text('starts_at').notNull(),
    expiresAt: text('expires_at').notNull(),
    lastAppliedOrderCode: text('last_applied_order_code'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (t) => ({
    userActiveUq: unique('subscriptions_user_active_uq').on(t.userId, t.activeSlotKey),
    userStatusIdx: index('subscriptions_user_status_idx').on(t.userId, t.status),
    expiresIdx: index('subscriptions_expires_idx').on(t.status, t.expiresAt),
  })
);

/**
 * C5. Issued Commercial Licenses (`licenses`)
 */
export const licenses = table(
  'licenses',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    licenseKey: text('license_key').notNull().unique(),
    subscriptionId: integer('subscription_id').notNull().unique(),
    userId: integer('user_id').notNull(),
    telegramId: text('telegram_id').notNull(),
    rsaKeyId: text('rsa_key_id').notNull(),
    payloadJson: text('payload_json').notNull(),
    signatureBase64: text('signature_base64').notNull(),
    status: text('status').notNull(), // active | expired | suspended | revoked
    maxDevices: integer('max_devices').notNull(),
    issuedAt: text('issued_at').notNull(),
    expiresAt: text('expires_at').notNull(),
    revokedAt: text('revoked_at'),
    revokeReason: text('revoke_reason'),
    lastValidatedAt: text('last_validated_at'),
    updatedAt: text('updated_at').notNull(),
  },
  (t) => ({
    userStatusIdx: index('licenses_user_status_idx').on(t.userId, t.status),
  })
);

/**
 * C6. License State Transition History (`license_history`)
 */
export const licenseHistory = table(
  'license_history',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    licenseId: integer('license_id').notNull(),
    action: text('action').notNull(),
    previousStatus: text('previous_status'),
    newStatus: text('new_status').notNull(),
    actorType: text('actor_type').notNull(), // system | user | admin
    actorId: text('actor_id').notNull(),
    reason: text('reason'),
    metadataJson: text('metadata_json').notNull().default('{}'),
    createdAt: text('created_at').notNull(),
  },
  (t) => ({
    licenseCreatedIdx: index('license_history_license_created_idx').on(t.licenseId, t.createdAt),
  })
);

/**
 * C7. Commercial Request Idempotency Store (`commercial_idempotency`)
 * Supports atomic claim, conflict detection via `request_hash`, exact response
 * replay, and stale-lease recovery (`lease_owner`, `lease_expires_at`).
 */
export const commercialIdempotency = table(
  'commercial_idempotency',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    scope: text('scope').notNull(),
    idempotencyKey: text('idempotency_key').notNull(),
    actorId: text('actor_id').notNull(),
    requestHash: text('request_hash').notNull(),
    status: text('status').notNull(), // in_progress | completed | failed
    responseCode: integer('response_code'),
    responseBodyJson: text('response_body_json'),
    leaseOwner: text('lease_owner'),
    leaseExpiresAt: text('lease_expires_at').notNull(),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
    expiresAt: text('expires_at').notNull(),
  },
  (t) => ({
    scopeKeyUq: unique('commercial_idempotency_scope_key_uq').on(t.scope, t.idempotencyKey),
    expiresIdx: index('commercial_idempotency_expires_idx').on(t.expiresAt),
  })
);

/**
 * C8. Subscription Order Applications / Causal Markers (`subscription_order_applications`)
 * Guarantees each confirmed order is applied at most once and strictly advances
 * `commercial_version` on the target subscription.
 */
export const subscriptionOrderApplications = table(
  'subscription_order_applications',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    orderCode: text('order_code').notNull().unique(),
    subscriptionId: integer('subscription_id').notNull(),
    baseCommercialVersion: integer('base_commercial_version').notNull(),
    targetCommercialVersion: integer('target_commercial_version').notNull(),
    targetStatus: text('target_status').notNull(),
    targetExpiresAt: text('target_expires_at').notNull(),
    appliedAt: text('applied_at').notNull(),
  },
  (t) => ({
    subTargetVerUq: unique('sub_order_apps_sub_target_ver_uq').on(
      t.subscriptionId,
      t.targetCommercialVersion
    ),
  })
);

/**
 * C9. Commercial Entity Fences (`entity_fences`)
 * Single-active-lock semantics via `UNIQUE(fence_kind, entity_type, entity_id, lock_slot_key)`
 * (`lock_slot_key='LOCK'` for locks; unique slot IDs for mutation records).
 */
export const entityFences = table(
  'entity_fences',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    fenceKind: text('fence_kind').notNull(), // lock | mutation
    entityType: text('entity_type').notNull(), // user | subscription | order | license
    entityId: text('entity_id').notNull(),
    lockSlotKey: text('lock_slot_key').notNull(), // 'LOCK' | 'MUT:<unique>' | 'RELEASED:<unique>'
    lockHolder: text('lock_holder'),
    state: text('state').notNull(), // active | reserved | committed | aborted | released
    expiresAt: text('expires_at').notNull(),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (t) => ({
    fenceSlotUq: unique('entity_fences_slot_uq').on(
      t.fenceKind,
      t.entityType,
      t.entityId,
      t.lockSlotKey
    ),
    lookupIdx: index('entity_fences_lookup_idx').on(
      t.fenceKind,
      t.entityType,
      t.entityId,
      t.state
    ),
  })
);

/**
 * C10. Commercial Refunds Ledger (`refunds`)
 */
export const refunds = table(
  'refunds',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    refundCode: text('refund_code').notNull().unique(),
    orderCode: text('order_code').notNull(),
    paymentId: integer('payment_id'),
    userId: integer('user_id').notNull(),
    amountUsdcMicro: integer('amount_usdc_micro').notNull(),
    tokenContract: text('token_contract').notNull(),
    chainId: integer('chain_id').notNull(),
    status: text('status').notNull(), // requested | approved | rejected | executed | failed
    reason: text('reason').notNull(),
    refundTxHash: text('refund_tx_hash'),
    requestedBy: text('requested_by').notNull(),
    approvedBy: text('approved_by'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (t) => ({
    orderIdx: index('refunds_order_code_idx').on(t.orderCode),
    userStatusIdx: index('refunds_user_status_idx').on(t.userId, t.status),
  })
);
