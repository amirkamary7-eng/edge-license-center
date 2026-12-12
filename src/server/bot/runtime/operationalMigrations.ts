import crypto from 'crypto';
import type { SqliteDb } from '../../db/connection';

export interface BotOperationalMigrationDefinition {
  readonly version: string;
  readonly sql: string;
}

/**
 * Isolated SQLite schema strictly for Bot Operational State.
 *
 * Architectural Invariants:
 * - Zero Express commercial tables (`users`, `admins`, `plans`, `orders`, `payments`,
 *   `subscriptions`, `licenses`, `devices`, `support_tickets`, `license_history`).
 * - Zero canonical user profile/status fields in `bot_known_chats` or `bot_chat_locales`.
 * - Runs against a dedicated SQLite DB (`BOT_OPERATIONAL_DB_PATH`) separate from
 *   legacy Express SQLite (`SQLITE_DB_PATH`).
 */
export const BOT_OPERATIONAL_MIGRATIONS: readonly BotOperationalMigrationDefinition[] = [
  {
    version: '001_bot_operational_schema',
    sql: `
      PRAGMA foreign_keys = ON;

      -- 1. Telegram update_id replay deduplication
      CREATE TABLE IF NOT EXISTS bot_update_dedup (
        update_id INTEGER PRIMARY KEY,
        actor_telegram_id TEXT NOT NULL,
        claimed_at TEXT NOT NULL,
        expires_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_bot_update_dedup_expires
        ON bot_update_dedup(expires_at);

      -- 2. Single-use actor-bound callback/action nonces (e.g. broadcast confirmation)
      CREATE TABLE IF NOT EXISTS bot_action_nonces (
        scope TEXT NOT NULL,
        nonce TEXT NOT NULL,
        actor_telegram_id TEXT NOT NULL,
        payload_hash TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        created_at TEXT NOT NULL,
        PRIMARY KEY (scope, nonce)
      );
      CREATE INDEX IF NOT EXISTS idx_bot_action_nonces_expires
        ON bot_action_nonces(expires_at);
      CREATE INDEX IF NOT EXISTS idx_bot_action_nonces_actor
        ON bot_action_nonces(actor_telegram_id, scope);

      -- 3. Per-chat bot presentation locale only (not canonical user profile)
      CREATE TABLE IF NOT EXISTS bot_chat_locales (
        telegram_id TEXT PRIMARY KEY,
        locale TEXT NOT NULL CHECK (locale IN ('fa', 'en')),
        updated_at TEXT NOT NULL
      );

      -- 4. Short-TTL channel membership cache (@AMIR_BTC_2024 gate)
      CREATE TABLE IF NOT EXISTS bot_channel_membership_cache (
        telegram_id TEXT NOT NULL,
        channel TEXT NOT NULL,
        is_member INTEGER NOT NULL CHECK (is_member IN (0, 1)),
        checked_at TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        PRIMARY KEY (telegram_id, channel)
      );
      CREATE INDEX IF NOT EXISTS idx_bot_channel_cache_expires
        ON bot_channel_membership_cache(expires_at);

      -- 5. Bot operational flags (maintenance mode, etc.)
      CREATE TABLE IF NOT EXISTS bot_operational_flags (
        key TEXT PRIMARY KEY,
        value_json TEXT NOT NULL,
        updated_by TEXT,
        updated_at TEXT NOT NULL
      );

      -- 6. Known private chat routing IDs (strictly chat_id/telegram_id routing only)
      CREATE TABLE IF NOT EXISTS bot_known_chats (
        chat_id TEXT PRIMARY KEY,
        telegram_id TEXT NOT NULL,
        last_seen_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_bot_known_chats_last_seen
        ON bot_known_chats(last_seen_at);
      CREATE INDEX IF NOT EXISTS idx_bot_known_chats_telegram_id
        ON bot_known_chats(telegram_id);

      -- 7. Broadcast execution jobs & cursor progress
      CREATE TABLE IF NOT EXISTS bot_broadcast_jobs (
        job_id TEXT PRIMARY KEY,
        owner_telegram_id TEXT NOT NULL,
        message_text TEXT NOT NULL,
        status TEXT NOT NULL CHECK (
          status IN ('pending_confirm', 'running', 'completed', 'cancelled', 'failed')
        ),
        total_target_chats INTEGER NOT NULL DEFAULT 0 CHECK (total_target_chats >= 0),
        sent_count INTEGER NOT NULL DEFAULT 0 CHECK (sent_count >= 0),
        failed_count INTEGER NOT NULL DEFAULT 0 CHECK (failed_count >= 0),
        last_chat_cursor TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_bot_broadcast_jobs_status_updated
        ON bot_broadcast_jobs(status, updated_at);

      -- 8. Non-commercial bot operational & security audit logs
      CREATE TABLE IF NOT EXISTS bot_operational_audit_logs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        actor_type TEXT NOT NULL CHECK (actor_type IN ('bot', 'owner', 'system')),
        actor_id TEXT NOT NULL,
        action TEXT NOT NULL,
        entity_type TEXT NOT NULL,
        entity_id TEXT,
        severity TEXT NOT NULL DEFAULT 'info' CHECK (severity IN ('info', 'warning', 'critical')),
        metadata_json TEXT NOT NULL DEFAULT '{}',
        ip_address TEXT,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_bot_audit_created
        ON bot_operational_audit_logs(created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_bot_audit_severity_created
        ON bot_operational_audit_logs(severity, created_at DESC);
    `,
  },
  {
    version: '002_bot_update_processing_lifecycle',
    sql: `
      -- Phase 1.8.4.1.1: Bounded processing lease & recovery lifecycle on bot_update_dedup
      ALTER TABLE bot_update_dedup
        ADD COLUMN status TEXT NOT NULL DEFAULT 'completed'
        CHECK (status IN ('processing', 'completed'));

      ALTER TABLE bot_update_dedup
        ADD COLUMN lease_owner TEXT;

      ALTER TABLE bot_update_dedup
        ADD COLUMN lease_expires_at TEXT;

      ALTER TABLE bot_update_dedup
        ADD COLUMN completed_at TEXT;

      ALTER TABLE bot_update_dedup
        ADD COLUMN attempt_count INTEGER NOT NULL DEFAULT 1
        CHECK (attempt_count >= 1);

      ALTER TABLE bot_update_dedup
        ADD COLUMN last_error_code TEXT;

      ALTER TABLE bot_update_dedup
        ADD COLUMN updated_at TEXT;

      CREATE INDEX IF NOT EXISTS idx_bot_update_dedup_status_lease
        ON bot_update_dedup(status, lease_expires_at);
    `,
  },
];

export interface BotOperationalMigrationResult {
  applied: string[];
  skipped: string[];
  verifiedChecksums: number;
  totalAvailable: number;
}

export function computeBotMigrationChecksum(sql: string): string {
  return crypto.createHash('sha256').update(sql, 'utf8').digest('hex');
}

function ensureBotMigrationsTable(db: SqliteDb): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS bot_operational_migrations (
      version TEXT PRIMARY KEY,
      checksum TEXT NOT NULL,
      applied_at TEXT NOT NULL
    );
  `);
}

export function runBotOperationalMigrations(db: SqliteDb): BotOperationalMigrationResult {
  ensureBotMigrationsTable(db);

  const existingRows = db
    .prepare('SELECT version, checksum FROM bot_operational_migrations')
    .all() as Array<{ version: string; checksum: string }>;
  const existingMap = new Map(existingRows.map((r) => [r.version, r.checksum]));

  const applied: string[] = [];
  const skipped: string[] = [];
  let verifiedChecksums = 0;

  for (const migration of BOT_OPERATIONAL_MIGRATIONS) {
    const checksum = computeBotMigrationChecksum(migration.sql);
    const existingChecksum = existingMap.get(migration.version);

    if (existingChecksum !== undefined) {
      if (existingChecksum !== checksum) {
        throw new Error(
          `BOT_OPERATIONAL_MIGRATION_CHECKSUM_MISMATCH: "${migration.version}" was altered after application.`
        );
      }
      verifiedChecksums += 1;
      skipped.push(migration.version);
      continue;
    }

    const applyTx = db.transaction(() => {
      db.exec(migration.sql);
      db.prepare(
        `INSERT INTO bot_operational_migrations (version, checksum, applied_at)
         VALUES (?, ?, ?)`
      ).run(migration.version, checksum, new Date().toISOString());
    });
    applyTx.immediate();
    applied.push(migration.version);
  }

  return {
    applied,
    skipped,
    verifiedChecksums,
    totalAvailable: BOT_OPERATIONAL_MIGRATIONS.length,
  };
}
