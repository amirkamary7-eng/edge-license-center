import type { SqliteDb } from '../../db/connection';
import type { TelegramBotTransport } from '../telegramClient';
import {
  SqliteBotAuditEventSink,
  SqliteBotOperationalStore,
  type SqliteBotOperationalStoreOptions,
} from './sqliteOperationalStore';
import type {
  AuthoritativeCommercialReader,
  AuthoritativeCommercialWriter,
  BotAuditEventSink,
  BotDataStore,
  BotOperationalStateStore,
  ChannelMembershipCheckOptions,
  ChannelMembershipVerifier,
  CommercialPlanSummary,
  CommercialReadResult,
  CommercialWriteResult,
  GateMembershipStatus,
  UserCommercialSummary,
} from './types';

export interface TelegramChannelMembershipVerifierOptions {
  cacheTtlSeconds?: number;
}

/**
 * Verifies channel membership (e.g. `@AMIR_BTC_2024`) via Telegram Bot API `getChatMember`,
 * using short-TTL caching in `BotOperationalStateStore`.
 *
 * Fail-safe contract:
 * - Definitive `member` / `non_member` responses are cached for `cacheTtlSeconds` (default 180s, max 180s).
 * - Passing `{ bypassCache: true }` forces a fresh live check against Telegram Bot API
 *   and overwrites any prior positive/negative cache entry on valid response.
 * - Network/API failures or missing bot inspection permissions NEVER cache and return
 *   `'verification_unavailable'` instead of fabricating membership.
 */
export class TelegramChannelMembershipVerifier implements ChannelMembershipVerifier {
  private readonly cacheTtlSeconds: number;

  constructor(
    private readonly operational: BotOperationalStateStore,
    private readonly botClient?: Pick<TelegramBotTransport, 'getChatMember'>,
    private readonly audit?: BotAuditEventSink,
    options?: TelegramChannelMembershipVerifierOptions
  ) {
    this.cacheTtlSeconds = Math.max(1, Math.min(180, options?.cacheTtlSeconds ?? 180));
  }

  async checkMembership(
    telegramId: string,
    channelUsername: string,
    options?: ChannelMembershipCheckOptions
  ): Promise<GateMembershipStatus> {
    const cleanId = telegramId.trim();
    const cleanChannel = channelUsername.trim();
    if (!cleanId || !cleanChannel) {
      return 'verification_unavailable';
    }

    if (!options?.bypassCache) {
      const cached = await this.operational.getCachedChannelMembership(cleanId, cleanChannel);
      if (cached) {
        return cached.isMember ? 'member' : 'non_member';
      }
    }

    if (!this.botClient || typeof this.botClient.getChatMember !== 'function') {
      return 'verification_unavailable';
    }

    try {
      const result = await this.botClient.getChatMember({
        chatId: cleanChannel,
        userId: cleanId,
      });

      if (!result || typeof result !== 'object' || result.ok !== true) {
        await this.audit
          ?.record({
            actorType: 'system',
            actorId: 'channel_membership_verifier',
            action: 'CHANNEL_MEMBERSHIP_MALFORMED_RESPONSE',
            entityType: 'telegram_channel',
            entityId: cleanChannel,
            severity: 'warning',
          })
          .catch(() => {});
        return 'verification_unavailable';
      }

      let resolved: GateMembershipStatus;
      switch (result.status) {
        case 'creator':
        case 'administrator':
        case 'member':
          resolved = 'member';
          break;
        case 'restricted':
          if (result.isMember === true) {
            resolved = 'member';
          } else if (result.isMember === false) {
            resolved = 'non_member';
          } else {
            await this.audit
              ?.record({
                actorType: 'system',
                actorId: 'channel_membership_verifier',
                action: 'CHANNEL_MEMBERSHIP_MALFORMED_RESPONSE',
                entityType: 'telegram_channel',
                entityId: cleanChannel,
                severity: 'warning',
                metadata: { status: 'restricted', reason: 'MISSING_IS_MEMBER_FLAG' },
              })
              .catch(() => {});
            return 'verification_unavailable';
          }
          break;
        case 'left':
        case 'kicked':
          resolved = 'non_member';
          break;
        default:
          await this.audit
            ?.record({
              actorType: 'system',
              actorId: 'channel_membership_verifier',
              action: 'CHANNEL_MEMBERSHIP_UNKNOWN_STATUS',
              entityType: 'telegram_channel',
              entityId: cleanChannel,
              severity: 'warning',
              metadata: { status: String((result as { status?: unknown }).status ?? 'missing') },
            })
            .catch(() => {});
          return 'verification_unavailable';
      }

      // Never cache verification_unavailable; cache only verified member / non_member outcomes.
      await this.operational.setCachedChannelMembership(
        cleanId,
        cleanChannel,
        resolved === 'member',
        this.cacheTtlSeconds
      );

      return resolved;
    } catch (err) {
      await this.audit
        ?.record({
          actorType: 'system',
          actorId: 'channel_membership_verifier',
          action: 'CHANNEL_MEMBERSHIP_CHECK_UNAVAILABLE',
          entityType: 'telegram_channel',
          entityId: cleanChannel,
          severity: 'warning',
          metadata: {
            reason: err instanceof Error ? err.message : 'BOT_API_UNAVAILABLE',
          },
        })
        .catch(() => {});
      return 'verification_unavailable';
    }
  }
}

/**
 * Explicit fail-closed reader until canonical Telegram Serverless SQLite commercial
 * schemas and authenticated transport are implemented.
 * Never falls back silently to legacy Express SQLite repositories.
 */
export class UnavailableServerlessCommercialReader implements AuthoritativeCommercialReader {
  async getUserCommercialSummary(
    _telegramId: string
  ): Promise<CommercialReadResult<UserCommercialSummary>> {
    return { available: false, reason: 'SERVERLESS_COMMERCIAL_MIGRATION_PENDING' };
  }

  async listPlans(): Promise<CommercialReadResult<CommercialPlanSummary[]>> {
    return { available: false, reason: 'SERVERLESS_COMMERCIAL_MIGRATION_PENDING' };
  }

  async listOrders(_telegramId: string): Promise<CommercialReadResult<unknown[]>> {
    return { available: false, reason: 'SERVERLESS_COMMERCIAL_MIGRATION_PENDING' };
  }

  async listLicenses(_telegramId: string): Promise<CommercialReadResult<unknown[]>> {
    return { available: false, reason: 'SERVERLESS_COMMERCIAL_MIGRATION_PENDING' };
  }
}

/**
 * Explicit fail-closed writer until canonical Telegram Serverless SQLite commercial
 * endpoints and authenticated transport are implemented.
 * Never writes commercial rows to Express SQLite or Bot Operational SQLite.
 */
export class UnavailableServerlessCommercialWriter implements AuthoritativeCommercialWriter {
  async createOrder(_input: {
    telegramId: string;
    planCode: string;
    orderType: 'new' | 'renew' | 'upgrade';
  }): Promise<CommercialWriteResult<{ orderCode: string }>> {
    return {
      ok: false,
      code: 'COMMERCIAL_BACKEND_UNAVAILABLE',
      reason: 'SERVERLESS_COMMERCIAL_MIGRATION_PENDING',
    };
  }

  async submitTxHash(_input: {
    telegramId: string;
    orderCode: string;
    txHash: string;
  }): Promise<CommercialWriteResult<{ paymentStatus: string }>> {
    return {
      ok: false,
      code: 'COMMERCIAL_BACKEND_UNAVAILABLE',
      reason: 'SERVERLESS_COMMERCIAL_MIGRATION_PENDING',
    };
  }

  async createSupportTicket(_input: {
    telegramId: string;
    subject: string;
    message: string;
  }): Promise<CommercialWriteResult<{ ticketCode: string }>> {
    return {
      ok: false,
      code: 'COMMERCIAL_BACKEND_UNAVAILABLE',
      reason: 'SERVERLESS_COMMERCIAL_MIGRATION_PENDING',
    };
  }
}

export function createOperationalBotDataStore(params: {
  operationalDb: SqliteDb;
  botClient?: Pick<TelegramBotTransport, 'getChatMember'>;
  storeOptions?: SqliteBotOperationalStoreOptions;
  verifierOptions?: TelegramChannelMembershipVerifierOptions;
}): BotDataStore {
  const operational = new SqliteBotOperationalStore(params.operationalDb, params.storeOptions);
  const audit = new SqliteBotAuditEventSink(params.operationalDb, {
    now: params.storeOptions?.now,
  });
  const channelGate = new TelegramChannelMembershipVerifier(
    operational,
    params.botClient,
    audit,
    params.verifierOptions
  );

  return {
    operational,
    channelGate,
    audit,
    commercialRead: new UnavailableServerlessCommercialReader(),
    commercialWrite: new UnavailableServerlessCommercialWriter(),
  };
}
