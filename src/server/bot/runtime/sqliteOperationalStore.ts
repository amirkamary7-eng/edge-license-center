import crypto from 'crypto';
import { runImmediateTransaction, type SqliteDb } from '../../db/connection';
import { runBotOperationalMigrations } from './operationalMigrations';
import type {
  BotAuditEventSink,
  BotLocale,
  BotMaintenanceState,
  BotOperationalAuditEvent,
  BotOperationalStateStore,
  BroadcastJobRecord,
  BroadcastJobStatus,
  ChannelMembershipCacheEntry,
  OperationalPurgeResult,
  UpdateClaimOutcome,
} from './types';

export interface SqliteBotOperationalStoreOptions {
  now?: () => number;
  defaultUpdateDedupTtlSeconds?: number;
  defaultProcessingLeaseSeconds?: number;
  defaultNonceTtlSeconds?: number;
  defaultChannelCacheTtlSeconds?: number;
  maxAuditRows?: number;
  auditRetentionDays?: number;
  broadcastRetentionDays?: number;
  knownChatRetentionDays?: number;
  maxKnownChats?: number;
}

const SENSITIVE_META_KEY_REGEX = /(token|secret|password|private_key|signing_key|authorization)/i;

function sanitizeAuditMetadata(
  raw: Record<string, unknown> | undefined
): Record<string, unknown> {
  if (!raw || typeof raw !== 'object') return {};
  const clean: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (SENSITIVE_META_KEY_REGEX.test(k)) {
      clean[k] = '[REDACTED]';
    } else if (typeof v === 'string' && v.length > 512) {
      clean[k] = `${v.slice(0, 512)}…`;
    } else {
      clean[k] = v;
    }
  }
  return clean;
}

export class SqliteBotOperationalStore implements BotOperationalStateStore {
  private readonly nowFn: () => number;
  private readonly defaultUpdateDedupTtlSeconds: number;
  private readonly defaultProcessingLeaseSeconds: number;
  private readonly defaultNonceTtlSeconds: number;
  private readonly defaultChannelCacheTtlSeconds: number;
  private readonly maxAuditRows: number;
  private readonly auditRetentionDays: number;
  private readonly broadcastRetentionDays: number;
  private readonly knownChatRetentionDays: number;
  private readonly maxKnownChats: number;

  constructor(
    private readonly db: SqliteDb,
    options?: SqliteBotOperationalStoreOptions
  ) {
    runBotOperationalMigrations(db);
    this.nowFn = options?.now ?? (() => Date.now());
    this.defaultUpdateDedupTtlSeconds = options?.defaultUpdateDedupTtlSeconds ?? 86_400;
    this.defaultProcessingLeaseSeconds = options?.defaultProcessingLeaseSeconds ?? 30;
    this.defaultNonceTtlSeconds = options?.defaultNonceTtlSeconds ?? 120;
    this.defaultChannelCacheTtlSeconds = Math.max(
      1,
      Math.min(180, options?.defaultChannelCacheTtlSeconds ?? 180)
    );
    this.maxAuditRows = options?.maxAuditRows ?? 50_000;
    this.auditRetentionDays = options?.auditRetentionDays ?? 30;
    this.broadcastRetentionDays = options?.broadcastRetentionDays ?? 30;
    this.knownChatRetentionDays = options?.knownChatRetentionDays ?? 180;
    this.maxKnownChats = options?.maxKnownChats ?? 100_000;
  }

  private nowIso(): string {
    return new Date(this.nowFn()).toISOString();
  }

  async beginUpdateProcessing(params: {
    updateId: number;
    actorTelegramId: string;
    leaseOwner: string;
    leaseSeconds?: number;
    completionTtlSeconds?: number;
  }): Promise<UpdateClaimOutcome> {
    if (!Number.isSafeInteger(params.updateId) || params.updateId <= 0) {
      throw new Error('INVALID_UPDATE_ID');
    }
    const leaseOwner = params.leaseOwner.trim();
    if (!leaseOwner) {
      throw new Error('INVALID_LEASE_OWNER');
    }

    const leaseSeconds = Math.max(
      1,
      Math.min(600, params.leaseSeconds ?? this.defaultProcessingLeaseSeconds)
    );
    const retentionSeconds = Math.max(
      60,
      Math.min(604_800, params.completionTtlSeconds ?? this.defaultUpdateDedupTtlSeconds)
    );
    const nowMs = this.nowFn();
    const nowIso = new Date(nowMs).toISOString();
    const leaseExpiresAtIso = new Date(nowMs + leaseSeconds * 1000).toISOString();
    const retentionExpiresAtIso = new Date(
      nowMs + Math.max(retentionSeconds, leaseSeconds * 2) * 1000
    ).toISOString();

    return runImmediateTransaction(this.db, () => {
      const existing = this.db
        .prepare(
          `SELECT status, lease_expires_at, expires_at, attempt_count
           FROM bot_update_dedup
           WHERE update_id = ?`
        )
        .get(params.updateId) as
        | {
            status: 'processing' | 'completed';
            lease_expires_at: string | null;
            expires_at: string;
            attempt_count: number;
          }
        | undefined;

      if (!existing) {
        this.db
          .prepare(
            `INSERT INTO bot_update_dedup (
               update_id, actor_telegram_id, claimed_at, expires_at,
               status, lease_owner, lease_expires_at, completed_at,
               attempt_count, last_error_code, updated_at
             ) VALUES (?, ?, ?, ?, 'processing', ?, ?, NULL, 1, NULL, ?)`
          )
          .run(
            params.updateId,
            params.actorTelegramId,
            nowIso,
            retentionExpiresAtIso,
            leaseOwner,
            leaseExpiresAtIso,
            nowIso
          );

        return {
          status: 'acquired',
          attemptCount: 1,
          leaseOwner,
          leaseExpiresAtIso,
        };
      }

      if (existing.status === 'completed') {
        if (existing.expires_at > nowIso) {
          return { status: 'already_completed' };
        }

        // Previous completion record exceeded retention TTL -> fresh claim allowed
        this.db
          .prepare(
            `UPDATE bot_update_dedup
             SET actor_telegram_id = ?,
                 claimed_at = ?,
                 expires_at = ?,
                 status = 'processing',
                 lease_owner = ?,
                 lease_expires_at = ?,
                 completed_at = NULL,
                 attempt_count = 1,
                 last_error_code = NULL,
                 updated_at = ?
             WHERE update_id = ?`
          )
          .run(
            params.actorTelegramId,
            nowIso,
            retentionExpiresAtIso,
            leaseOwner,
            leaseExpiresAtIso,
            nowIso,
            params.updateId
          );

        return {
          status: 'acquired',
          attemptCount: 1,
          leaseOwner,
          leaseExpiresAtIso,
        };
      }

      // existing.status === 'processing'
      if (existing.lease_expires_at && existing.lease_expires_at > nowIso) {
        return {
          status: 'in_progress',
          leaseExpiresAtIso: existing.lease_expires_at,
        };
      }

      // Expired lease or explicitly released transient failure -> recover atomically
      const nextAttempt = existing.attempt_count + 1;
      this.db
        .prepare(
          `UPDATE bot_update_dedup
           SET actor_telegram_id = ?,
               claimed_at = ?,
               expires_at = ?,
               status = 'processing',
               lease_owner = ?,
               lease_expires_at = ?,
               completed_at = NULL,
               attempt_count = ?,
               updated_at = ?
           WHERE update_id = ?`
        )
        .run(
          params.actorTelegramId,
          nowIso,
          retentionExpiresAtIso,
          leaseOwner,
          leaseExpiresAtIso,
          nextAttempt,
          nowIso,
          params.updateId
        );

      return {
        status: 'acquired',
        attemptCount: nextAttempt,
        leaseOwner,
        leaseExpiresAtIso,
      };
    });
  }

  async completeUpdateProcessing(params: {
    updateId: number;
    leaseOwner: string;
    completionTtlSeconds?: number;
  }): Promise<boolean> {
    const retentionSeconds = Math.max(
      60,
      Math.min(604_800, params.completionTtlSeconds ?? this.defaultUpdateDedupTtlSeconds)
    );
    const nowMs = this.nowFn();
    const nowIso = new Date(nowMs).toISOString();
    const expiresAtIso = new Date(nowMs + retentionSeconds * 1000).toISOString();

    return runImmediateTransaction(this.db, () => {
      const res = this.db
        .prepare(
          `UPDATE bot_update_dedup
           SET status = 'completed',
               lease_expires_at = NULL,
               completed_at = ?,
               expires_at = ?,
               last_error_code = NULL,
               updated_at = ?
           WHERE update_id = ?
             AND status = 'processing'
             AND lease_owner = ?`
        )
        .run(nowIso, expiresAtIso, nowIso, params.updateId, params.leaseOwner.trim());

      return res.changes === 1;
    });
  }

  async releaseUpdateProcessing(params: {
    updateId: number;
    leaseOwner: string;
    errorCode?: string;
    retryable?: boolean;
    retryAfterSeconds?: number;
    completionTtlSeconds?: number;
  }): Promise<'released' | 'completed_permanent' | 'ignored'> {
    const nowMs = this.nowFn();
    const nowIso = new Date(nowMs).toISOString();
    const cleanErrorCode = params.errorCode ? params.errorCode.slice(0, 64) : null;
    const leaseOwner = params.leaseOwner.trim();

    return runImmediateTransaction(this.db, () => {
      if (params.retryable === false) {
        const retentionSeconds = Math.max(
          60,
          Math.min(604_800, params.completionTtlSeconds ?? this.defaultUpdateDedupTtlSeconds)
        );
        const expiresAtIso = new Date(nowMs + retentionSeconds * 1000).toISOString();
        const res = this.db
          .prepare(
            `UPDATE bot_update_dedup
             SET status = 'completed',
                 lease_expires_at = NULL,
                 completed_at = ?,
                 expires_at = ?,
                 last_error_code = ?,
                 updated_at = ?
             WHERE update_id = ?
               AND status = 'processing'
               AND lease_owner = ?`
          )
          .run(nowIso, expiresAtIso, cleanErrorCode, nowIso, params.updateId, leaseOwner);

        return res.changes === 1 ? 'completed_permanent' : 'ignored';
      }

      const backoffSeconds = Math.max(0, Math.min(300, params.retryAfterSeconds ?? 0));
      const nextRetryIso = new Date(nowMs + backoffSeconds * 1000).toISOString();
      const res = this.db
        .prepare(
          `UPDATE bot_update_dedup
           SET lease_owner = NULL,
               lease_expires_at = ?,
               last_error_code = ?,
               updated_at = ?
           WHERE update_id = ?
             AND status = 'processing'
             AND lease_owner = ?`
        )
        .run(nextRetryIso, cleanErrorCode, nowIso, params.updateId, leaseOwner);

      return res.changes === 1 ? 'released' : 'ignored';
    });
  }

  async claimUpdateOnce(params: {
    updateId: number;
    actorTelegramId: string;
    ttlSeconds?: number;
  }): Promise<boolean> {
    const outcome = await this.beginUpdateProcessing({
      updateId: params.updateId,
      actorTelegramId: params.actorTelegramId,
      leaseOwner: `legacy_${crypto.randomBytes(8).toString('hex')}`,
      leaseSeconds: params.ttlSeconds ?? this.defaultProcessingLeaseSeconds,
      completionTtlSeconds: params.ttlSeconds ?? this.defaultUpdateDedupTtlSeconds,
    });
    return outcome.status === 'acquired';
  }

  async issueActionNonce(params: {
    scope: string;
    actorTelegramId: string;
    payloadHash: string;
    ttlSeconds?: number;
  }): Promise<{ nonce: string; expiresAtIso: string }> {
    const scope = params.scope.trim();
    const actor = params.actorTelegramId.trim();
    if (!scope || !actor) {
      throw new Error('INVALID_NONCE_INPUT');
    }

    const ttl = Math.max(5, Math.min(3_600, params.ttlSeconds ?? this.defaultNonceTtlSeconds));
    const nowMs = this.nowFn();
    const nowIso = new Date(nowMs).toISOString();
    const expiresAtIso = new Date(nowMs + ttl * 1000).toISOString();
    const nonce = crypto.randomBytes(32).toString('hex');

    runImmediateTransaction(this.db, () => {
      this.db
        .prepare(`DELETE FROM bot_action_nonces WHERE expires_at <= ?`)
        .run(nowIso);

      this.db
        .prepare(
          `INSERT INTO bot_action_nonces (
             scope, nonce, actor_telegram_id, payload_hash, expires_at, created_at
           ) VALUES (?, ?, ?, ?, ?, ?)`
        )
        .run(scope, nonce, actor, params.payloadHash, expiresAtIso, nowIso);
    });

    return { nonce, expiresAtIso };
  }

  async consumeActionNonce(params: {
    scope: string;
    nonce: string;
    actorTelegramId: string;
  }): Promise<{ payloadHash: string } | null> {
    const scope = params.scope.trim();
    const nonce = params.nonce.trim();
    const actor = params.actorTelegramId.trim();
    if (!scope || !nonce || !actor) return null;

    const nowIso = this.nowIso();

    return runImmediateTransaction(this.db, () => {
      this.db
        .prepare(`DELETE FROM bot_action_nonces WHERE expires_at <= ?`)
        .run(nowIso);

      const deleted = this.db
        .prepare(
          `DELETE FROM bot_action_nonces
           WHERE scope = ?
             AND nonce = ?
             AND actor_telegram_id = ?
             AND expires_at > ?
           RETURNING payload_hash`
        )
        .get(scope, nonce, actor, nowIso) as { payload_hash: string } | undefined;

      if (!deleted) {
        return null;
      }
      return { payloadHash: deleted.payload_hash };
    });
  }

  async getChatLocale(telegramId: string): Promise<BotLocale | null> {
    const row = this.db
      .prepare(`SELECT locale FROM bot_chat_locales WHERE telegram_id = ?`)
      .get(telegramId.trim()) as { locale: BotLocale } | undefined;
    return row?.locale ?? null;
  }

  async setChatLocale(telegramId: string, locale: BotLocale): Promise<void> {
    if (locale !== 'fa' && locale !== 'en') {
      throw new Error('UNSUPPORTED_BOT_LOCALE');
    }
    const cleanId = telegramId.trim();
    if (!cleanId) {
      throw new Error('INVALID_TELEGRAM_ID');
    }
    const nowIso = this.nowIso();
    this.db
      .prepare(
        `INSERT INTO bot_chat_locales (telegram_id, locale, updated_at)
         VALUES (?, ?, ?)
         ON CONFLICT(telegram_id) DO UPDATE SET
           locale = excluded.locale,
           updated_at = excluded.updated_at`
      )
      .run(cleanId, locale, nowIso);
  }

  async getCachedChannelMembership(
    telegramId: string,
    channel: string
  ): Promise<ChannelMembershipCacheEntry | null> {
    const cleanId = telegramId.trim();
    const cleanChannel = channel.trim().toLowerCase();
    const nowIso = this.nowIso();

    const row = this.db
      .prepare(
        `SELECT is_member, checked_at, expires_at
         FROM bot_channel_membership_cache
         WHERE telegram_id = ? AND channel = ?`
      )
      .get(cleanId, cleanChannel) as
      | { is_member: number; checked_at: string; expires_at: string }
      | undefined;

    if (!row) return null;

    if (row.expires_at <= nowIso) {
      this.db
        .prepare(
          `DELETE FROM bot_channel_membership_cache
           WHERE telegram_id = ? AND channel = ? AND expires_at <= ?`
        )
        .run(cleanId, cleanChannel, nowIso);
      return null;
    }

    return {
      isMember: row.is_member === 1,
      checkedAtIso: row.checked_at,
      expiresAtIso: row.expires_at,
    };
  }

  async setCachedChannelMembership(
    telegramId: string,
    channel: string,
    isMember: boolean,
    ttlSeconds?: number
  ): Promise<void> {
    const cleanId = telegramId.trim();
    const cleanChannel = channel.trim().toLowerCase();
    // Enforce strictly short TTL (1s .. 180s) for channel membership cache
    const ttl = Math.max(1, Math.min(180, ttlSeconds ?? this.defaultChannelCacheTtlSeconds));
    const nowMs = this.nowFn();
    const checkedAt = new Date(nowMs).toISOString();
    const expiresAt = new Date(nowMs + ttl * 1000).toISOString();

    this.db
      .prepare(
        `INSERT INTO bot_channel_membership_cache (
           telegram_id, channel, is_member, checked_at, expires_at
         ) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(telegram_id, channel) DO UPDATE SET
           is_member = excluded.is_member,
           checked_at = excluded.checked_at,
           expires_at = excluded.expires_at`
      )
      .run(cleanId, cleanChannel, isMember ? 1 : 0, checkedAt, expiresAt);
  }

  async getMaintenanceState(): Promise<BotMaintenanceState> {
    const row = this.db
      .prepare(`SELECT value_json, updated_by, updated_at FROM bot_operational_flags WHERE key = 'bot_maintenance_state'`)
      .get() as { value_json: string; updated_by: string | null; updated_at: string } | undefined;

    if (!row) {
      return { enabled: false, notice: null, updatedBy: null, updatedAtIso: null };
    }

    try {
      const parsed = JSON.parse(row.value_json) as { enabled?: unknown; notice?: unknown };
      return {
        enabled: parsed.enabled === true,
        notice: typeof parsed.notice === 'string' && parsed.notice.trim() ? parsed.notice : null,
        updatedBy: row.updated_by,
        updatedAtIso: row.updated_at,
      };
    } catch {
      return { enabled: false, notice: null, updatedBy: row.updated_by, updatedAtIso: row.updated_at };
    }
  }

  async setMaintenanceState(params: {
    enabled: boolean;
    actorTelegramId: string;
    notice?: string | null;
  }): Promise<BotMaintenanceState> {
    const nowIso = this.nowIso();
    const notice = params.notice?.trim() ? params.notice.trim().slice(0, 500) : null;
    const valueJson = JSON.stringify({ enabled: Boolean(params.enabled), notice });

    this.db
      .prepare(
        `INSERT INTO bot_operational_flags (key, value_json, updated_by, updated_at)
         VALUES ('bot_maintenance_state', ?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET
           value_json = excluded.value_json,
           updated_by = excluded.updated_by,
           updated_at = excluded.updated_at`
      )
      .run(valueJson, params.actorTelegramId.trim(), nowIso);

    return {
      enabled: Boolean(params.enabled),
      notice,
      updatedBy: params.actorTelegramId.trim(),
      updatedAtIso: nowIso,
    };
  }

  async recordKnownChat(params: { chatId: string; telegramId: string }): Promise<void> {
    const chatId = params.chatId.trim();
    const telegramId = params.telegramId.trim();
    if (!chatId || !telegramId) return;
    const nowIso = this.nowIso();

    this.db
      .prepare(
        `INSERT INTO bot_known_chats (chat_id, telegram_id, last_seen_at)
         VALUES (?, ?, ?)
         ON CONFLICT(chat_id) DO UPDATE SET
           telegram_id = excluded.telegram_id,
           last_seen_at = excluded.last_seen_at`
      )
      .run(chatId, telegramId, nowIso);
  }

  async listKnownChatIds(params?: { limit?: number; afterChatId?: string }): Promise<string[]> {
    const limit = Math.max(1, Math.min(1000, params?.limit ?? 100));
    const after = params?.afterChatId?.trim();
    if (after) {
      const rows = this.db
        .prepare(
          `SELECT chat_id FROM bot_known_chats
           WHERE chat_id > ?
           ORDER BY chat_id ASC
           LIMIT ?`
        )
        .all(after, limit) as Array<{ chat_id: string }>;
      return rows.map((r) => r.chat_id);
    }

    const rows = this.db
      .prepare(
        `SELECT chat_id FROM bot_known_chats
         ORDER BY chat_id ASC
         LIMIT ?`
      )
      .all(limit) as Array<{ chat_id: string }>;
    return rows.map((r) => r.chat_id);
  }

  async createBroadcastJob(params: {
    ownerTelegramId: string;
    messageText: string;
    totalTargetChats?: number;
  }): Promise<BroadcastJobRecord> {
    const jobId = `brd_${crypto.randomBytes(12).toString('hex')}`;
    const nowIso = this.nowIso();
    const total = Math.max(0, Math.trunc(params.totalTargetChats ?? 0));

    this.db
      .prepare(
        `INSERT INTO bot_broadcast_jobs (
           job_id, owner_telegram_id, message_text, status, total_target_chats,
           sent_count, failed_count, last_chat_cursor, created_at, updated_at
         ) VALUES (?, ?, ?, 'pending_confirm', ?, 0, 0, NULL, ?, ?)`
      )
      .run(jobId, params.ownerTelegramId.trim(), params.messageText, total, nowIso, nowIso);

    return (await this.getBroadcastJob(jobId))!;
  }

  async getBroadcastJob(jobId: string): Promise<BroadcastJobRecord | null> {
    const row = this.db
      .prepare(`SELECT * FROM bot_broadcast_jobs WHERE job_id = ?`)
      .get(jobId.trim()) as
      | {
          job_id: string;
          owner_telegram_id: string;
          message_text: string;
          status: BroadcastJobStatus;
          total_target_chats: number;
          sent_count: number;
          failed_count: number;
          last_chat_cursor: string | null;
          created_at: string;
          updated_at: string;
        }
      | undefined;

    if (!row) return null;
    return {
      jobId: row.job_id,
      ownerTelegramId: row.owner_telegram_id,
      messageText: row.message_text,
      status: row.status,
      totalTargetChats: row.total_target_chats,
      sentCount: row.sent_count,
      failedCount: row.failed_count,
      lastChatCursor: row.last_chat_cursor,
      createdAtIso: row.created_at,
      updatedAtIso: row.updated_at,
    };
  }

  async updateBroadcastProgress(params: {
    jobId: string;
    status: BroadcastJobStatus;
    sentCount?: number;
    failedCount?: number;
    lastChatCursor?: string | null;
  }): Promise<BroadcastJobRecord> {
    const nowIso = this.nowIso();
    const existing = await this.getBroadcastJob(params.jobId);
    if (!existing) {
      throw new Error('BROADCAST_JOB_NOT_FOUND');
    }

    this.db
      .prepare(
        `UPDATE bot_broadcast_jobs
         SET status = ?,
             sent_count = COALESCE(?, sent_count),
             failed_count = COALESCE(?, failed_count),
             last_chat_cursor = CASE WHEN ? THEN ? ELSE last_chat_cursor END,
             updated_at = ?
         WHERE job_id = ?`
      )
      .run(
        params.status,
        params.sentCount ?? null,
        params.failedCount ?? null,
        params.lastChatCursor !== undefined ? 1 : 0,
        params.lastChatCursor ?? null,
        nowIso,
        params.jobId.trim()
      );

    return (await this.getBroadcastJob(params.jobId))!;
  }

  async purgeExpiredOperationalState(explicitNowIso?: string): Promise<OperationalPurgeResult> {
    const nowMs = explicitNowIso ? Date.parse(explicitNowIso) : this.nowFn();
    const nowIso = new Date(nowMs).toISOString();
    const auditCutoffIso = new Date(nowMs - this.auditRetentionDays * 86_400_000).toISOString();
    const broadcastCutoffIso = new Date(nowMs - this.broadcastRetentionDays * 86_400_000).toISOString();
    const knownChatCutoffIso = new Date(nowMs - this.knownChatRetentionDays * 86_400_000).toISOString();

    return runImmediateTransaction(this.db, () => {
      const updateDedups = this.db
        .prepare(`DELETE FROM bot_update_dedup WHERE expires_at <= ?`)
        .run(nowIso).changes;

      const nonces = this.db
        .prepare(`DELETE FROM bot_action_nonces WHERE expires_at <= ?`)
        .run(nowIso).changes;

      const channelCache = this.db
        .prepare(`DELETE FROM bot_channel_membership_cache WHERE expires_at <= ?`)
        .run(nowIso).changes;

      const broadcastJobs = this.db
        .prepare(
          `DELETE FROM bot_broadcast_jobs
           WHERE status IN ('completed', 'cancelled', 'failed')
             AND updated_at <= ?`
        )
        .run(broadcastCutoffIso).changes;

      let auditEvents = this.db
        .prepare(`DELETE FROM bot_operational_audit_logs WHERE created_at <= ?`)
        .run(auditCutoffIso).changes;

      const auditCount = (
        this.db.prepare(`SELECT COUNT(*) AS cnt FROM bot_operational_audit_logs`).get() as { cnt: number }
      ).cnt;
      if (auditCount > this.maxAuditRows) {
        const overflow = auditCount - this.maxAuditRows;
        auditEvents += this.db
          .prepare(
            `DELETE FROM bot_operational_audit_logs
             WHERE id IN (
               SELECT id FROM bot_operational_audit_logs ORDER BY id ASC LIMIT ?
             )`
          )
          .run(overflow).changes;
      }

      let knownChats = this.db
        .prepare(`DELETE FROM bot_known_chats WHERE last_seen_at <= ?`)
        .run(knownChatCutoffIso).changes;

      const knownCount = (
        this.db.prepare(`SELECT COUNT(*) AS cnt FROM bot_known_chats`).get() as { cnt: number }
      ).cnt;
      if (knownCount > this.maxKnownChats) {
        const overflow = knownCount - this.maxKnownChats;
        knownChats += this.db
          .prepare(
            `DELETE FROM bot_known_chats
             WHERE chat_id IN (
               SELECT chat_id FROM bot_known_chats ORDER BY last_seen_at ASC LIMIT ?
             )`
          )
          .run(overflow).changes;
      }

      return {
        updateDedups,
        nonces,
        channelCache,
        auditEvents,
        broadcastJobs,
        knownChats,
      };
    });
  }
}

export class SqliteBotAuditEventSink implements BotAuditEventSink {
  private readonly nowFn: () => number;

  constructor(
    private readonly db: SqliteDb,
    options?: { now?: () => number }
  ) {
    runBotOperationalMigrations(db);
    this.nowFn = options?.now ?? (() => Date.now());
  }

  async record(event: BotOperationalAuditEvent): Promise<void> {
    const createdAt = new Date(this.nowFn()).toISOString();
    const cleanMeta = sanitizeAuditMetadata(event.metadata);

    this.db
      .prepare(
        `INSERT INTO bot_operational_audit_logs (
           actor_type, actor_id, action, entity_type, entity_id, severity, metadata_json, ip_address, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        event.actorType,
        event.actorId,
        event.action,
        event.entityType,
        event.entityId ?? null,
        event.severity,
        JSON.stringify(cleanMeta),
        event.ipAddress ?? null,
        createdAt
      );
  }

  async listRecent(
    limit = 50
  ): Promise<Array<BotOperationalAuditEvent & { id: number; createdAtIso: string }>> {
    const safeLimit = Math.max(1, Math.min(200, limit));
    const rows = this.db
      .prepare(
        `SELECT id, actor_type, actor_id, action, entity_type, entity_id, severity, metadata_json, ip_address, created_at
         FROM bot_operational_audit_logs
         ORDER BY id DESC
         LIMIT ?`
      )
      .all(safeLimit) as Array<{
      id: number;
      actor_type: BotOperationalAuditEvent['actorType'];
      actor_id: string;
      action: string;
      entity_type: string;
      entity_id: string | null;
      severity: BotOperationalAuditEvent['severity'];
      metadata_json: string;
      ip_address: string | null;
      created_at: string;
    }>;

    return rows.map((r) => ({
      id: r.id,
      actorType: r.actor_type,
      actorId: r.actor_id,
      action: r.action,
      entityType: r.entity_type,
      entityId: r.entity_id,
      severity: r.severity,
      metadata: JSON.parse(r.metadata_json) as Record<string, unknown>,
      ipAddress: r.ip_address,
      createdAtIso: r.created_at,
    }));
  }
}
