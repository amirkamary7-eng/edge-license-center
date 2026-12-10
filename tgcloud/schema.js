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

import { table, integer, text, unique, index } from 'sdk/db';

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
