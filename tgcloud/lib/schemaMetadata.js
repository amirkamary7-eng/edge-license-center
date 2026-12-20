/**
 * EDGE LICENSE CENTER by AMIRBTC (@EDGE_LicenceBot)
 * Non-Table Schema Metadata & Synthetic Inventory (`tgcloud/lib/schemaMetadata.js`)
 *
 * Extracted from `tgcloud/schema.js` so `tgcloud/schema.js` exports strictly the
 * 16 real `table(...)` definitions compatible with `@tgcloud/cli@0.3.0` (`sdk/db`).
 */

import {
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
  plans,
  orders,
  payments,
  subscriptions,
  licenses,
  licenseHistory,
  commercialIdempotency,
  subscriptionOrderApplications,
  entityFences,
  refunds,
} from '../schema.js';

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

// ============================================================================
// Phase 57.2.2 — Canonical Commercial Schema Metadata & Foreign-Key Manifest
// Kept strictly outside `tgcloud/schema.js` so `schema.js` exports only `table()`.
// ============================================================================

export const COMMERCIAL_SCHEMA_VERSION = 'phase-57.2.2-commercial-10t-v1';

export const COMMERCIAL_TABLES = Object.freeze([
  plans,
  orders,
  payments,
  subscriptions,
  licenses,
  licenseHistory,
  commercialIdempotency,
  subscriptionOrderApplications,
  entityFences,
  refunds,
]);

export const COMMERCIAL_TABLE_NAMES = Object.freeze([
  'plans',
  'orders',
  'payments',
  'subscriptions',
  'licenses',
  'license_history',
  'commercial_idempotency',
  'subscription_order_applications',
  'entity_fences',
  'refunds',
]);

export const COMMERCIAL_FOREIGN_KEYS = Object.freeze([
  {
    childTable: 'orders',
    childColumn: 'user_id',
    parentTable: 'users',
    parentColumn: 'id',
    onDelete: 'RESTRICT',
    onUpdate: 'RESTRICT',
  },
  {
    childTable: 'orders',
    childColumn: 'plan_id',
    parentTable: 'plans',
    parentColumn: 'id',
    onDelete: 'RESTRICT',
    onUpdate: 'RESTRICT',
  },
  {
    childTable: 'payments',
    childColumn: 'order_id',
    parentTable: 'orders',
    parentColumn: 'id',
    onDelete: 'RESTRICT',
    onUpdate: 'RESTRICT',
  },
  {
    childTable: 'payments',
    childColumn: 'user_id',
    parentTable: 'users',
    parentColumn: 'id',
    onDelete: 'RESTRICT',
    onUpdate: 'RESTRICT',
  },
  {
    childTable: 'subscriptions',
    childColumn: 'user_id',
    parentTable: 'users',
    parentColumn: 'id',
    onDelete: 'RESTRICT',
    onUpdate: 'RESTRICT',
  },
  {
    childTable: 'subscriptions',
    childColumn: 'plan_id',
    parentTable: 'plans',
    parentColumn: 'id',
    onDelete: 'RESTRICT',
    onUpdate: 'RESTRICT',
  },
  {
    childTable: 'subscriptions',
    childColumn: 'order_id',
    parentTable: 'orders',
    parentColumn: 'id',
    onDelete: 'RESTRICT',
    onUpdate: 'RESTRICT',
  },
  {
    childTable: 'licenses',
    childColumn: 'subscription_id',
    parentTable: 'subscriptions',
    parentColumn: 'id',
    onDelete: 'RESTRICT',
    onUpdate: 'RESTRICT',
  },
  {
    childTable: 'licenses',
    childColumn: 'user_id',
    parentTable: 'users',
    parentColumn: 'id',
    onDelete: 'RESTRICT',
    onUpdate: 'RESTRICT',
  },
  {
    childTable: 'license_history',
    childColumn: 'license_id',
    parentTable: 'licenses',
    parentColumn: 'id',
    onDelete: 'RESTRICT',
    onUpdate: 'RESTRICT',
  },
  {
    childTable: 'subscription_order_applications',
    childColumn: 'subscription_id',
    parentTable: 'subscriptions',
    parentColumn: 'id',
    onDelete: 'RESTRICT',
    onUpdate: 'RESTRICT',
  },
  {
    childTable: 'refunds',
    childColumn: 'user_id',
    parentTable: 'users',
    parentColumn: 'id',
    onDelete: 'RESTRICT',
    onUpdate: 'RESTRICT',
  },
  {
    childTable: 'refunds',
    childColumn: 'payment_id',
    parentTable: 'payments',
    parentColumn: 'id',
    onDelete: 'RESTRICT',
    onUpdate: 'RESTRICT',
  },
]);
