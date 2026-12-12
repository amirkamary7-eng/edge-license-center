export type BotLocale = 'fa' | 'en';

export type GateMembershipStatus =
  | 'member'
  | 'non_member'
  | 'verification_unavailable';

export interface BotMaintenanceState {
  enabled: boolean;
  notice: string | null;
  updatedBy: string | null;
  updatedAtIso: string | null;
}

export type BroadcastJobStatus =
  | 'pending_confirm'
  | 'running'
  | 'completed'
  | 'cancelled'
  | 'failed';

export interface BroadcastJobRecord {
  jobId: string;
  ownerTelegramId: string;
  messageText: string;
  status: BroadcastJobStatus;
  totalTargetChats: number;
  sentCount: number;
  failedCount: number;
  lastChatCursor: string | null;
  createdAtIso: string;
  updatedAtIso: string;
}

export interface BotOperationalAuditEvent {
  actorType: 'bot' | 'owner' | 'system';
  actorId: string;
  action: string;
  entityType: string;
  entityId?: string | null;
  severity: 'info' | 'warning' | 'critical';
  metadata?: Record<string, unknown>;
  ipAddress?: string | null;
}

export interface ChannelMembershipCacheEntry {
  isMember: boolean;
  checkedAtIso: string;
  expiresAtIso: string;
}

export interface OperationalPurgeResult {
  updateDedups: number;
  nonces: number;
  channelCache: number;
  auditEvents: number;
  broadcastJobs: number;
  knownChats: number;
}

export type UpdateProcessingStatus = 'processing' | 'completed';

export type UpdateClaimOutcome =
  | {
      status: 'acquired';
      attemptCount: number;
      leaseOwner: string;
      leaseExpiresAtIso: string;
    }
  | { status: 'already_completed' }
  | { status: 'in_progress'; leaseExpiresAtIso: string };

/**
 * Operational state strictly owned by the Bot runtime.
 * Keyed strictly by `update_id`, `telegram_id`, or private `chat_id` — NEVER
 * acts as canonical user identity or commercial entitlement storage.
 */
export interface BotOperationalStateStore {
  /**
   * Atomically claims an update for processing under a bounded lease.
   * Allows safe recovery if a prior processing attempt failed or its lease expired.
   */
  beginUpdateProcessing(params: {
    updateId: number;
    actorTelegramId: string;
    leaseOwner: string;
    leaseSeconds?: number;
    completionTtlSeconds?: number;
  }): Promise<UpdateClaimOutcome>;

  /**
   * Transitions an active `processing` lease owned by `leaseOwner` to `completed`.
   */
  completeUpdateProcessing(params: {
    updateId: number;
    leaseOwner: string;
    completionTtlSeconds?: number;
  }): Promise<boolean>;

  /**
   * Releases a `processing` lease on failure:
   * - Transient failures (`retryable !== false`) release the active lease (optionally after `retryAfterSeconds`)
   *   while retaining `attempt_count` and `last_error_code` for safe retry.
   * - Permanent failures (`retryable === false`) mark `completed` so unprocessable updates are not retried infinitely.
   */
  releaseUpdateProcessing(params: {
    updateId: number;
    leaseOwner: string;
    errorCode?: string;
    retryable?: boolean;
    retryAfterSeconds?: number;
    completionTtlSeconds?: number;
  }): Promise<'released' | 'completed_permanent' | 'ignored'>;

  /**
   * Legacy boolean lease-claim wrapper backed by `beginUpdateProcessing`.
   */
  claimUpdateOnce(params: {
    updateId: number;
    actorTelegramId: string;
    ttlSeconds?: number;
  }): Promise<boolean>;

  issueActionNonce(params: {
    scope: string;
    actorTelegramId: string;
    payloadHash: string;
    ttlSeconds?: number;
  }): Promise<{ nonce: string; expiresAtIso: string }>;

  consumeActionNonce(params: {
    scope: string;
    nonce: string;
    actorTelegramId: string;
  }): Promise<{ payloadHash: string } | null>;

  getChatLocale(telegramId: string): Promise<BotLocale | null>;
  setChatLocale(telegramId: string, locale: BotLocale): Promise<void>;

  getCachedChannelMembership(
    telegramId: string,
    channel: string
  ): Promise<ChannelMembershipCacheEntry | null>;

  setCachedChannelMembership(
    telegramId: string,
    channel: string,
    isMember: boolean,
    ttlSeconds?: number
  ): Promise<void>;

  getMaintenanceState(): Promise<BotMaintenanceState>;
  setMaintenanceState(params: {
    enabled: boolean;
    actorTelegramId: string;
    notice?: string | null;
  }): Promise<BotMaintenanceState>;

  recordKnownChat(params: { chatId: string; telegramId: string }): Promise<void>;
  listKnownChatIds(params?: { limit?: number; afterChatId?: string }): Promise<string[]>;

  createBroadcastJob(params: {
    ownerTelegramId: string;
    messageText: string;
    totalTargetChats?: number;
  }): Promise<BroadcastJobRecord>;

  getBroadcastJob(jobId: string): Promise<BroadcastJobRecord | null>;

  updateBroadcastProgress(params: {
    jobId: string;
    status: BroadcastJobStatus;
    sentCount?: number;
    failedCount?: number;
    lastChatCursor?: string | null;
  }): Promise<BroadcastJobRecord>;

  purgeExpiredOperationalState(nowIso?: string): Promise<OperationalPurgeResult>;
}

export interface ChannelMembershipCheckOptions {
  bypassCache?: boolean;
}

export interface ChannelGateDecision {
  allowed: boolean;
  status: GateMembershipStatus;
  ownerBypass: boolean;
  channel: string;
  checkedAtIso: string;
}

export interface ChannelMembershipVerifier {
  checkMembership(
    telegramId: string,
    channelUsername: string,
    options?: ChannelMembershipCheckOptions
  ): Promise<GateMembershipStatus>;
}

export interface BotAuditEventSink {
  record(event: BotOperationalAuditEvent): Promise<void>;
  listRecent?(limit?: number): Promise<Array<BotOperationalAuditEvent & { id: number; createdAtIso: string }>>;
}

export type CommercialUnavailableReason = 'SERVERLESS_COMMERCIAL_MIGRATION_PENDING';

export type CommercialReadResult<T> =
  | { available: false; reason: CommercialUnavailableReason }
  | { available: true; data: T };

export type CommercialWriteResult<T> =
  | { ok: false; code: 'COMMERCIAL_BACKEND_UNAVAILABLE'; reason: CommercialUnavailableReason }
  | { ok: true; data: T };

export interface UserCommercialSummary {
  userStatus: 'active' | 'suspended' | 'banned';
  activeSubscriptionCount: number;
  activeLicenseCount: number;
  trialStatus: 'none' | 'active' | 'expired' | 'revoked';
}

export interface CommercialPlanSummary {
  code: string;
  nameEn: string;
  nameFa: string;
  priceUsdDisplay: string;
  maxDevices: number;
}

export interface AuthoritativeCommercialReader {
  getUserCommercialSummary(telegramId: string): Promise<CommercialReadResult<UserCommercialSummary>>;
  listPlans(): Promise<CommercialReadResult<CommercialPlanSummary[]>>;
  listOrders(telegramId: string): Promise<CommercialReadResult<unknown[]>>;
  listLicenses(telegramId: string): Promise<CommercialReadResult<unknown[]>>;
}

export interface AuthoritativeCommercialWriter {
  createOrder(input: {
    telegramId: string;
    planCode: string;
    orderType: 'new' | 'renew' | 'upgrade';
  }): Promise<CommercialWriteResult<{ orderCode: string }>>;

  submitTxHash(input: {
    telegramId: string;
    orderCode: string;
    txHash: string;
  }): Promise<CommercialWriteResult<{ paymentStatus: string }>>;

  createSupportTicket(input: {
    telegramId: string;
    subject: string;
    message: string;
  }): Promise<CommercialWriteResult<{ ticketCode: string }>>;
}

export interface BotDataStore {
  readonly operational: BotOperationalStateStore;
  readonly channelGate: ChannelMembershipVerifier;
  readonly audit: BotAuditEventSink;
  readonly commercialRead: AuthoritativeCommercialReader;
  readonly commercialWrite: AuthoritativeCommercialWriter;
}
