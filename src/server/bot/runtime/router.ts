import { TELEGRAM_BOT_USERNAME } from '../../../shared/constants';
import type { TelegramInlineKeyboardButton } from '../telegramClient';
import {
  classifyBotInteraction,
  evaluateMandatoryChannelGate,
} from './channelGate';
import {
  buildMiniAppWebAppUrl,
  buildTelegramStartAppUrl,
  parseStartPayload,
} from './deepLinks';
import {
  normalizeBotCommand,
  validateSafeTelegramButtonUrl,
} from './htmlEscape';
import { OFFICIAL_CHANNEL_URL, t } from './i18n';
import type { BotDataStore, BotLocale, GateMembershipStatus } from './types';

export interface RuntimeIncomingUpdate {
  updateId: number;
  kind: 'message' | 'callback_query';
  chatId: number;
  chatType: 'private';
  actorTelegramId: string;
  actorFirstName: string;
  rawTextOrData: string;
  callbackQueryId?: string;
  callbackMessageId?: number;
}

export interface RuntimeBotReply {
  chatId: number;
  text: string;
  parseMode: 'HTML';
  disableWebPagePreview?: boolean;
  callbackQueryId?: string;
  callbackToast?: string;
  editMessageId?: number;
  inlineKeyboard: TelegramInlineKeyboardButton[][];
}

const COMMERCIAL_READ_COMMANDS = new Set([
  '/plans',
  '/orders',
  '/status',
  '/license',
  '/licenses',
  '/profile',
  '/users',
  '/stats',
  '/admin',
]);

const COMMERCIAL_WRITE_COMMANDS = new Set([
  '/buy',
  '/renew',
  '/upgrade',
  '/tx',
  '/pay',
  '/ticket',
]);

const CALLBACK_LANG_SET_RE = /^lang:set:(fa|en)(?::(\d{1,24}))?$/;

/**
 * Phase 1.8.4.2 Bilingual Bot UX Router:
 * - Depends exclusively on `BotDataStore` (never Express SQLite or commercial modules).
 * - Enforces explicit first-run language onboarding (never silently persists Telegram language_code).
 * - Stores chat locale solely in `bot_chat_locales`.
 * - Enforces actor-bound callbacks and HTML-escaped centralized i18n strings.
 * - Routes deep links & commercial handoffs safely to the official EDGE Mini App.
 */
export class BotRuntimeRouter {
  private readonly safeMiniAppUrl: string | null;
  private readonly botUsername: string;

  constructor(
    private readonly store: BotDataStore,
    options?: { miniAppUrl?: string; botUsername?: string }
  ) {
    this.botUsername = options?.botUsername?.trim() || TELEGRAM_BOT_USERNAME;
    const candidate = options?.miniAppUrl?.trim();
    if (candidate) {
      try {
        this.safeMiniAppUrl = validateSafeTelegramButtonUrl(candidate);
      } catch {
        this.safeMiniAppUrl = null;
      }
    } else {
      this.safeMiniAppUrl = null;
    }
  }

  private buildMiniAppButton(
    label: string,
    startParam?: string | null
  ): TelegramInlineKeyboardButton {
    if (this.safeMiniAppUrl) {
      return {
        text: label,
        web_app: {
          url: buildMiniAppWebAppUrl(this.safeMiniAppUrl, startParam),
        },
      };
    }

    return {
      text: label,
      url: buildTelegramStartAppUrl({
        botUsername: this.botUsername,
        startParam,
      }),
    };
  }

  private buildLanguageButtons(
    actorTelegramId: string,
    includeBackHome = false,
    localeForBack: BotLocale = 'fa'
  ): TelegramInlineKeyboardButton[][] {
    const rows: TelegramInlineKeyboardButton[][] = [
      [
        {
          text: t('fa', 'onboarding.buttonFa'),
          callback_data: `lang:set:fa:${actorTelegramId}`,
        },
        {
          text: t('en', 'onboarding.buttonEn'),
          callback_data: `lang:set:en:${actorTelegramId}`,
        },
      ],
    ];
    if (includeBackHome) {
      rows.push([{ text: t(localeForBack, 'menu.btnBackHome'), callback_data: 'menu:home' }]);
    }
    return rows;
  }

  private buildMainMenuKeyboard(locale: BotLocale): TelegramInlineKeyboardButton[][] {
    return [
      [this.buildMiniAppButton(t(locale, 'menu.btnOpenMiniApp'))],
      [
        { text: t(locale, 'menu.btnPlans'), callback_data: 'menu:plans' },
        { text: t(locale, 'menu.btnStatus'), callback_data: 'menu:status' },
      ],
      [
        { text: t(locale, 'menu.btnSupport'), callback_data: 'menu:support' },
        { text: t(locale, 'menu.btnLanguage'), callback_data: 'menu:language' },
      ],
      [{ text: t(locale, 'menu.btnHelp'), callback_data: 'menu:help' }],
    ];
  }

  private buildHandoffKeyboard(
    locale: BotLocale,
    opts?: {
      appButtonLabel?: string;
      startParam?: string | null;
      includeChannel?: boolean;
    }
  ): TelegramInlineKeyboardButton[][] {
    const rows: TelegramInlineKeyboardButton[][] = [
      [
        this.buildMiniAppButton(
          opts?.appButtonLabel ?? t(locale, 'menu.btnOpenMiniApp'),
          opts?.startParam
        ),
      ],
    ];
    if (opts?.includeChannel) {
      rows.push([
        {
          text: t(locale, 'menu.btnOfficialChannel'),
          url: validateSafeTelegramButtonUrl(OFFICIAL_CHANNEL_URL),
        },
      ]);
    }
    rows.push([{ text: t(locale, 'menu.btnBackHome'), callback_data: 'menu:home' }]);
    return rows;
  }

  private buildChannelGateKeyboard(
    locale: BotLocale,
    status: Exclude<GateMembershipStatus, 'member'>,
    actorTelegramId: string
  ): TelegramInlineKeyboardButton[][] {
    return [
      [
        {
          text: t(locale, 'gate.btnJoinChannel'),
          url: validateSafeTelegramButtonUrl(OFFICIAL_CHANNEL_URL),
        },
      ],
      [
        {
          text:
            status === 'verification_unavailable'
              ? t(locale, 'gate.btnRetryVerify')
              : t(locale, 'gate.btnVerify'),
          callback_data: `gate:verify:${actorTelegramId}`,
        },
      ],
      [{ text: t(locale, 'menu.btnLanguage'), callback_data: 'menu:language' }],
    ];
  }

  private buildChannelGateReply(params: {
    locale: BotLocale;
    chatId: number;
    actorTelegramId: string;
    firstName: string;
    status: Exclude<GateMembershipStatus, 'member'>;
    isAfterVerifyAttempt?: boolean;
    callbackQueryId?: string;
    callbackToast?: string;
    editMessageId?: number;
  }): RuntimeBotReply {
    const bodyKey =
      params.status === 'verification_unavailable'
        ? 'gate.unavailableBody'
        : params.isAfterVerifyAttempt
          ? 'gate.stillNotMemberBody'
          : 'gate.requiredBody';

    return {
      chatId: params.chatId,
      parseMode: 'HTML',
      disableWebPagePreview: true,
      callbackQueryId: params.callbackQueryId,
      callbackToast: params.callbackToast,
      editMessageId: params.editMessageId,
      text: t(params.locale, bodyKey, { firstName: params.firstName }),
      inlineKeyboard: this.buildChannelGateKeyboard(
        params.locale,
        params.status,
        params.actorTelegramId
      ),
    };
  }

  private isMalformedRawInput(raw: string): boolean {
    if (!raw) return false;
    if (/[\0\u0001-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(raw)) {
      return true;
    }
    return false;
  }

  async handlePrivateUpdate(update: RuntimeIncomingUpdate): Promise<RuntimeBotReply> {
    await this.store.operational.recordKnownChat({
      chatId: String(update.chatId),
      telegramId: update.actorTelegramId,
    });

    const savedLocale = await this.store.operational.getChatLocale(update.actorTelegramId);
    const effectiveLocale: BotLocale = savedLocale ?? 'fa';

    // Strict private-chat actor binding: prevent cross-account callback/chat spoofing
    if (String(update.chatId) !== update.actorTelegramId) {
      await this.store.audit.record({
        actorType: 'bot',
        actorId: update.actorTelegramId,
        action: 'BOT_CALLBACK_ACTOR_MISMATCH',
        entityType: 'telegram_update',
        entityId: String(update.updateId),
        severity: 'warning',
        metadata: {
          kind: update.kind,
          reason: 'CHAT_ACTOR_ID_MISMATCH',
        },
      });
      return {
        chatId: update.chatId,
        parseMode: 'HTML',
        callbackQueryId: update.callbackQueryId,
        callbackToast:
          update.kind === 'callback_query'
            ? t(effectiveLocale, 'error.callbackActorMismatchToast')
            : undefined,
        text: t(effectiveLocale, 'error.callbackActorMismatch'),
        inlineKeyboard: [],
      };
    }

    const maintenance = await this.store.operational.getMaintenanceState();
    const rawInput = update.rawTextOrData.trim();

    if (maintenance.enabled) {
      await this.store.audit.record({
        actorType: 'bot',
        actorId: update.actorTelegramId,
        action: 'BOT_MAINTENANCE_NOTICE_SENT',
        entityType: 'telegram_update',
        entityId: String(update.updateId),
        severity: 'info',
        metadata: {
          kind: update.kind,
          locale: effectiveLocale,
        },
      });
      const text = maintenance.notice
        ? t(effectiveLocale, 'maintenance.notice', { notice: maintenance.notice })
        : t(effectiveLocale, 'maintenance.notice', {
            notice: t(effectiveLocale, 'maintenance.defaultNotice'),
          });

      return {
        chatId: update.chatId,
        parseMode: 'HTML',
        disableWebPagePreview: true,
        callbackQueryId: update.callbackQueryId,
        text,
        // Phase 1.8.4.3.3: Never expose Mini App web_app or protected navigation buttons during maintenance
        inlineKeyboard: [],
      };
    }

    // 1. Handle actor-bound language selection callbacks (available on first launch & /language)
    if (update.kind === 'callback_query') {
      const langMatch = CALLBACK_LANG_SET_RE.exec(rawInput);
      if (langMatch) {
        const targetLocale = langMatch[1] as BotLocale;
        const boundActorId = langMatch[2];

        if (boundActorId && boundActorId !== update.actorTelegramId) {
          await this.store.audit.record({
            actorType: 'bot',
            actorId: update.actorTelegramId,
            action: 'BOT_CALLBACK_ACTOR_MISMATCH',
            entityType: 'telegram_update',
            entityId: String(update.updateId),
            severity: 'warning',
            metadata: {
              kind: update.kind,
              reason: 'BOUND_ACTOR_CALLBACK_REPLAY',
            },
          });
          return {
            chatId: update.chatId,
            parseMode: 'HTML',
            callbackQueryId: update.callbackQueryId,
            callbackToast: t(effectiveLocale, 'error.callbackActorMismatchToast'),
            text: t(effectiveLocale, 'error.callbackActorMismatch'),
            // Phase 1.8.4.3.3: Never leak Main Menu keyboard on actor-mismatch replay before gate verification
            inlineKeyboard: [],
          };
        }

        await this.store.operational.setChatLocale(update.actorTelegramId, targetLocale);
        await this.store.audit.record({
          actorType: 'bot',
          actorId: update.actorTelegramId,
          action: 'BOT_LOCALE_SELECTED',
          entityType: 'bot_chat_locale',
          entityId: update.actorTelegramId,
          severity: 'info',
          metadata: {
            locale: targetLocale,
            previousLocale: savedLocale,
          },
        });

        const gateDecision = await evaluateMandatoryChannelGate({
          telegramId: update.actorTelegramId,
          channelGate: this.store.channelGate,
          audit: this.store.audit,
          bypassCache: false,
          surface: 'bot',
        });

        if (!gateDecision.allowed) {
          return this.buildChannelGateReply({
            locale: targetLocale,
            chatId: update.chatId,
            actorTelegramId: update.actorTelegramId,
            firstName: update.actorFirstName,
            status: gateDecision.status === 'non_member' ? 'non_member' : 'verification_unavailable',
            callbackQueryId: update.callbackQueryId,
            callbackToast: t(targetLocale, 'language.savedToast'),
            editMessageId: update.callbackMessageId,
          });
        }

        return {
          chatId: update.chatId,
          parseMode: 'HTML',
          disableWebPagePreview: true,
          callbackQueryId: update.callbackQueryId,
          callbackToast: t(targetLocale, 'language.savedToast'),
          editMessageId: update.callbackMessageId,
          text: t(targetLocale, 'menu.welcome', { firstName: update.actorFirstName }),
          inlineKeyboard: this.buildMainMenuKeyboard(targetLocale),
        };
      }
    }

    // 2. First-interaction onboarding gate: NO locale saved yet -> ask explicitly without auto-saving
    if (savedLocale === null) {
      const isStart = update.kind === 'message' && normalizeBotCommand(rawInput.split(/\s+/)[0] ?? '') === '/start';
      await this.store.audit.record({
        actorType: 'bot',
        actorId: update.actorTelegramId,
        action: 'BOT_LANGUAGE_ONBOARDING_PROMPTED',
        entityType: 'telegram_update',
        entityId: String(update.updateId),
        severity: 'info',
        metadata: {
          kind: update.kind,
          isStart,
        },
      });

      return {
        chatId: update.chatId,
        parseMode: 'HTML',
        disableWebPagePreview: true,
        callbackQueryId: update.callbackQueryId,
        editMessageId: update.kind === 'callback_query' ? update.callbackMessageId : undefined,
        text: t('fa', 'onboarding.prompt', { firstName: update.actorFirstName }),
        inlineKeyboard: this.buildLanguageButtons(update.actorTelegramId),
      };
    }

    const locale: BotLocale = savedLocale;

    // 3. Reject malformed control characters cleanly WITHOUT exposing protected navigation to unverified users
    if (this.isMalformedRawInput(rawInput)) {
      await this.store.audit.record({
        actorType: 'bot',
        actorId: update.actorTelegramId,
        action: 'BOT_MALFORMED_INPUT_REJECTED',
        entityType: 'telegram_update',
        entityId: String(update.updateId),
        severity: 'warning',
        metadata: { kind: update.kind },
      });

      const malformedGateDecision = await evaluateMandatoryChannelGate({
        telegramId: update.actorTelegramId,
        channelGate: this.store.channelGate,
        audit: this.store.audit,
        bypassCache: false,
        surface: 'bot',
      });

      return {
        chatId: update.chatId,
        parseMode: 'HTML',
        disableWebPagePreview: true,
        callbackQueryId: update.callbackQueryId,
        callbackToast:
          update.kind === 'callback_query' ? t(locale, 'error.invalidCallbackToast') : undefined,
        text: t(locale, 'error.malformedInput'),
        inlineKeyboard: malformedGateDecision.allowed
          ? this.buildMainMenuKeyboard(locale)
          : this.buildChannelGateKeyboard(
              locale,
              malformedGateDecision.status === 'non_member'
                ? 'non_member'
                : 'verification_unavailable',
              update.actorTelegramId
            ),
      };
    }

    // 4. Centralized channel membership gate check before routing callbacks or commands
    const tokens = update.kind === 'message' ? rawInput.split(/\s+/).filter(Boolean) : [];
    const rawCommand = update.kind === 'message' ? (tokens[0] ?? '') : '';
    const command = update.kind === 'message' ? normalizeBotCommand(rawCommand) : '';
    const hasMentionForAnotherBot =
      update.kind === 'message' &&
      rawCommand.startsWith('/') &&
      rawCommand.includes('@') &&
      command.includes('@');

    const interactionClass = classifyBotInteraction({
      kind: update.kind,
      normalizedCommand: hasMentionForAnotherBot ? '__other_bot__' : command,
      rawInput,
    });

    if (interactionClass.kind === 'verify_membership') {
      if (interactionClass.actorId && interactionClass.actorId !== update.actorTelegramId) {
        await this.store.audit.record({
          actorType: 'bot',
          actorId: update.actorTelegramId,
          action: 'BOT_CALLBACK_ACTOR_MISMATCH',
          entityType: 'telegram_update',
          entityId: String(update.updateId),
          severity: 'warning',
          metadata: {
            kind: update.kind,
            reason: 'GATE_VERIFY_ACTOR_REPLAY',
          },
        });
        return {
          chatId: update.chatId,
          parseMode: 'HTML',
          callbackQueryId: update.callbackQueryId,
          callbackToast: t(locale, 'error.callbackActorMismatchToast'),
          text: t(locale, 'error.callbackActorMismatch'),
          inlineKeyboard: [],
        };
      }

      const verifyDecision = await evaluateMandatoryChannelGate({
        telegramId: update.actorTelegramId,
        channelGate: this.store.channelGate,
        audit: this.store.audit,
        bypassCache: true,
        surface: 'bot',
      });

      if (verifyDecision.allowed) {
        return {
          chatId: update.chatId,
          parseMode: 'HTML',
          disableWebPagePreview: true,
          callbackQueryId: update.callbackQueryId,
          callbackToast: t(locale, 'gate.verifySuccessToast'),
          editMessageId: update.callbackMessageId,
          text: t(locale, 'menu.welcome', { firstName: update.actorFirstName }),
          inlineKeyboard: this.buildMainMenuKeyboard(locale),
        };
      }

      const failStatus =
        verifyDecision.status === 'non_member' ? 'non_member' : 'verification_unavailable';

      return this.buildChannelGateReply({
        locale,
        chatId: update.chatId,
        actorTelegramId: update.actorTelegramId,
        firstName: update.actorFirstName,
        status: failStatus,
        isAfterVerifyAttempt: true,
        callbackQueryId: update.callbackQueryId,
        callbackToast:
          failStatus === 'non_member'
            ? t(locale, 'gate.stillNotMemberToast')
            : t(locale, 'gate.unavailableToast'),
        editMessageId: update.callbackMessageId,
      });
    }

    const gateDecision = await evaluateMandatoryChannelGate({
      telegramId: update.actorTelegramId,
      channelGate: this.store.channelGate,
      audit: this.store.audit,
      bypassCache: false,
      surface: 'bot',
    });

    if (interactionClass.kind === 'protected' && !gateDecision.allowed) {
      const failStatus =
        gateDecision.status === 'non_member' ? 'non_member' : 'verification_unavailable';

      return this.buildChannelGateReply({
        locale,
        chatId: update.chatId,
        actorTelegramId: update.actorTelegramId,
        firstName: update.actorFirstName,
        status: failStatus,
        callbackQueryId: update.callbackQueryId,
        callbackToast:
          update.kind === 'callback_query'
            ? failStatus === 'non_member'
              ? t(locale, 'gate.stillNotMemberToast')
              : t(locale, 'gate.unavailableToast')
            : undefined,
        editMessageId: update.kind === 'callback_query' ? update.callbackMessageId : undefined,
      });
    }

    // 5. Route callback navigation actions
    if (update.kind === 'callback_query') {
      await this.store.audit.record({
        actorType: 'bot',
        actorId: update.actorTelegramId,
        action: 'BOT_RUNTIME_CALLBACK_RECEIVED',
        entityType: 'telegram_update',
        entityId: String(update.updateId),
        severity: 'info',
        metadata: {
          callbackAction: rawInput.slice(0, 32),
          locale,
        },
      });

      switch (rawInput) {
        case 'menu:home':
          return {
            chatId: update.chatId,
            parseMode: 'HTML',
            disableWebPagePreview: true,
            callbackQueryId: update.callbackQueryId,
            editMessageId: update.callbackMessageId,
            text: t(locale, 'menu.welcome', { firstName: update.actorFirstName }),
            inlineKeyboard: this.buildMainMenuKeyboard(locale),
          };
        case 'menu:plans': {
          await this.store.commercialRead.listPlans();
          return {
            chatId: update.chatId,
            parseMode: 'HTML',
            disableWebPagePreview: true,
            callbackQueryId: update.callbackQueryId,
            editMessageId: update.callbackMessageId,
            text: t(locale, 'commercial.plansHandoff'),
            inlineKeyboard: this.buildHandoffKeyboard(locale, {
              appButtonLabel: t(locale, 'menu.btnOpenPlansApp'),
              startParam: 'plan_EDGE_6M',
            }),
          };
        }
        case 'menu:status': {
          await this.store.commercialRead.getUserCommercialSummary(update.actorTelegramId);
          return {
            chatId: update.chatId,
            parseMode: 'HTML',
            disableWebPagePreview: true,
            callbackQueryId: update.callbackQueryId,
            editMessageId: update.callbackMessageId,
            text: t(locale, 'commercial.statusHandoff'),
            inlineKeyboard: this.buildHandoffKeyboard(locale, {
              appButtonLabel: t(locale, 'menu.btnOpenStatusApp'),
            }),
          };
        }
        case 'menu:support':
          return {
            chatId: update.chatId,
            parseMode: 'HTML',
            disableWebPagePreview: true,
            callbackQueryId: update.callbackQueryId,
            editMessageId: update.callbackMessageId,
            text: t(locale, 'commercial.supportHandoff'),
            inlineKeyboard: this.buildHandoffKeyboard(locale, {
              appButtonLabel: t(locale, 'menu.btnOpenSupportApp'),
              startParam: 'support',
              includeChannel: true,
            }),
          };
        case 'menu:language': {
          const currentLanguageLabel =
            locale === 'fa'
              ? t(locale, 'language.currentLabelFa')
              : t(locale, 'language.currentLabelEn');
          return {
            chatId: update.chatId,
            parseMode: 'HTML',
            disableWebPagePreview: true,
            callbackQueryId: update.callbackQueryId,
            editMessageId: update.callbackMessageId,
            text: t(locale, 'language.menuTitle', { currentLanguageLabel }),
            inlineKeyboard: this.buildLanguageButtons(
              update.actorTelegramId,
              gateDecision.allowed,
              locale
            ),
          };
        }
        case 'menu:help':
          return {
            chatId: update.chatId,
            parseMode: 'HTML',
            disableWebPagePreview: true,
            callbackQueryId: update.callbackQueryId,
            editMessageId: update.callbackMessageId,
            text: t(locale, 'help.body'),
            inlineKeyboard: gateDecision.allowed
              ? this.buildHandoffKeyboard(locale, {
                  includeChannel: true,
                })
              : this.buildChannelGateKeyboard(
                  locale,
                  gateDecision.status === 'non_member' ? 'non_member' : 'verification_unavailable',
                  update.actorTelegramId
                ),
          };
        default:
          return {
            chatId: update.chatId,
            parseMode: 'HTML',
            disableWebPagePreview: true,
            callbackQueryId: update.callbackQueryId,
            callbackToast: t(locale, 'error.invalidCallbackToast'),
            editMessageId: update.callbackMessageId,
            text: t(locale, 'error.invalidCallback'),
            inlineKeyboard: gateDecision.allowed
              ? this.buildMainMenuKeyboard(locale)
              : this.buildChannelGateKeyboard(
                  locale,
                  gateDecision.status === 'non_member'
                    ? 'non_member'
                    : 'verification_unavailable',
                  update.actorTelegramId
                ),
          };
      }
    }

    // 6. Route slash commands & message inputs
    await this.store.audit.record({
      actorType: 'bot',
      actorId: update.actorTelegramId,
      action: 'BOT_RUNTIME_COMMAND_RECEIVED',
      entityType: 'telegram_update',
      entityId: String(update.updateId),
      severity: 'info',
      metadata: {
        command: command.startsWith('/') ? command.slice(0, 32) : 'text_input',
        kind: update.kind,
        locale,
      },
    });

    if (hasMentionForAnotherBot) {
      return {
        chatId: update.chatId,
        parseMode: 'HTML',
        disableWebPagePreview: true,
        text: t(locale, 'error.unknownCommand', { firstName: update.actorFirstName }),
        inlineKeyboard: this.buildMainMenuKeyboard(locale),
      };
    }

    if (command === '/start') {
      const payloadArg = tokens.length <= 2 ? (tokens[1] ?? '') : rawInput.slice(rawCommand.length).trim();
      const parsedPayload = parseStartPayload(payloadArg);

      if (parsedPayload.kind === 'empty') {
        return {
          chatId: update.chatId,
          parseMode: 'HTML',
          disableWebPagePreview: true,
          text: t(locale, 'menu.welcome', { firstName: update.actorFirstName }),
          inlineKeyboard: this.buildMainMenuKeyboard(locale),
        };
      }

      await this.store.audit.record({
        actorType: 'bot',
        actorId: update.actorTelegramId,
        action:
          parsedPayload.kind === 'invalid'
            ? 'BOT_INVALID_START_PAYLOAD'
            : 'BOT_VALID_START_PAYLOAD',
        entityType: 'telegram_start_param',
        entityId: String(update.updateId),
        severity: parsedPayload.kind === 'invalid' ? 'warning' : 'info',
        metadata: {
          namespace: parsedPayload.kind,
          reason: parsedPayload.kind === 'invalid' ? parsedPayload.reason : undefined,
        },
      });

      switch (parsedPayload.kind) {
        case 'trial':
          return {
            chatId: update.chatId,
            parseMode: 'HTML',
            disableWebPagePreview: true,
            text: t(locale, 'deeplink.trialReady'),
            inlineKeyboard: this.buildHandoffKeyboard(locale, {
              appButtonLabel: t(locale, 'menu.btnOpenTrialApp'),
              startParam: parsedPayload.startParam,
            }),
          };
        case 'pairing':
          return {
            chatId: update.chatId,
            parseMode: 'HTML',
            disableWebPagePreview: true,
            text: t(locale, 'deeplink.pairingReady'),
            inlineKeyboard: this.buildHandoffKeyboard(locale, {
              appButtonLabel: t(locale, 'menu.btnOpenPairingApp'),
              startParam: parsedPayload.startParam,
            }),
          };
        case 'plan':
          return {
            chatId: update.chatId,
            parseMode: 'HTML',
            disableWebPagePreview: true,
            text: t(locale, 'deeplink.planReady', { planCode: parsedPayload.planCode }),
            inlineKeyboard: this.buildHandoffKeyboard(locale, {
              appButtonLabel: t(locale, 'menu.btnOpenPlansApp'),
              startParam: parsedPayload.startParam,
            }),
          };
        case 'order':
          return {
            chatId: update.chatId,
            parseMode: 'HTML',
            disableWebPagePreview: true,
            text: t(locale, 'deeplink.orderReady', { orderCode: parsedPayload.orderCode }),
            inlineKeyboard: this.buildHandoffKeyboard(locale, {
              appButtonLabel: t(locale, 'menu.btnOpenOrderApp'),
              startParam: parsedPayload.startParam,
            }),
          };
        case 'support':
          return {
            chatId: update.chatId,
            parseMode: 'HTML',
            disableWebPagePreview: true,
            text: t(locale, 'deeplink.supportReady'),
            inlineKeyboard: this.buildHandoffKeyboard(locale, {
              appButtonLabel: t(locale, 'menu.btnOpenSupportApp'),
              startParam: 'support',
            }),
          };
        case 'invalid':
          return {
            chatId: update.chatId,
            parseMode: 'HTML',
            disableWebPagePreview: true,
            text: t(locale, 'deeplink.invalid'),
            inlineKeyboard: this.buildMainMenuKeyboard(locale),
          };
      }
    }

    if (command === '/menu') {
      return {
        chatId: update.chatId,
        parseMode: 'HTML',
        disableWebPagePreview: true,
        text: t(locale, 'menu.welcome', { firstName: update.actorFirstName }),
        inlineKeyboard: this.buildMainMenuKeyboard(locale),
      };
    }

    if (command === '/help') {
      return {
        chatId: update.chatId,
        parseMode: 'HTML',
        disableWebPagePreview: true,
        text: t(locale, 'help.body'),
        inlineKeyboard: gateDecision.allowed
          ? this.buildHandoffKeyboard(locale, { includeChannel: true })
          : this.buildChannelGateKeyboard(
              locale,
              gateDecision.status === 'non_member' ? 'non_member' : 'verification_unavailable',
              update.actorTelegramId
            ),
      };
    }

    if (command === '/language') {
      const currentLanguageLabel =
        locale === 'fa' ? t(locale, 'language.currentLabelFa') : t(locale, 'language.currentLabelEn');
      return {
        chatId: update.chatId,
        parseMode: 'HTML',
        disableWebPagePreview: true,
        text: t(locale, 'language.menuTitle', { currentLanguageLabel }),
        inlineKeyboard: this.buildLanguageButtons(
          update.actorTelegramId,
          gateDecision.allowed,
          locale
        ),
      };
    }

    if (command === '/terms') {
      return {
        chatId: update.chatId,
        parseMode: 'HTML',
        disableWebPagePreview: true,
        text: t(locale, 'terms.body'),
        inlineKeyboard: gateDecision.allowed
          ? this.buildHandoffKeyboard(locale)
          : this.buildChannelGateKeyboard(
              locale,
              gateDecision.status === 'non_member' ? 'non_member' : 'verification_unavailable',
              update.actorTelegramId
            ),
      };
    }

    if (command === '/privacy') {
      return {
        chatId: update.chatId,
        parseMode: 'HTML',
        disableWebPagePreview: true,
        text: t(locale, 'privacy.body'),
        inlineKeyboard: gateDecision.allowed
          ? this.buildHandoffKeyboard(locale)
          : this.buildChannelGateKeyboard(
              locale,
              gateDecision.status === 'non_member' ? 'non_member' : 'verification_unavailable',
              update.actorTelegramId
            ),
      };
    }

    if (command === '/support') {
      return {
        chatId: update.chatId,
        parseMode: 'HTML',
        disableWebPagePreview: true,
        text: t(locale, 'commercial.supportHandoff'),
        inlineKeyboard: this.buildHandoffKeyboard(locale, {
          appButtonLabel: t(locale, 'menu.btnOpenSupportApp'),
          startParam: 'support',
          includeChannel: true,
        }),
      };
    }

    if (COMMERCIAL_READ_COMMANDS.has(command)) {
      if (command === '/plans') {
        await this.store.commercialRead.listPlans();
        return {
          chatId: update.chatId,
          parseMode: 'HTML',
          disableWebPagePreview: true,
          text: t(locale, 'commercial.plansHandoff'),
          inlineKeyboard: this.buildHandoffKeyboard(locale, {
            appButtonLabel: t(locale, 'menu.btnOpenPlansApp'),
            startParam: 'plan_EDGE_6M',
          }),
        };
      }

      if (command === '/admin' || command === '/users' || command === '/stats') {
        await this.store.commercialRead.getUserCommercialSummary(update.actorTelegramId);
        return {
          chatId: update.chatId,
          parseMode: 'HTML',
          disableWebPagePreview: true,
          text: t(locale, 'commercial.adminUnavailable'),
          inlineKeyboard: this.buildHandoffKeyboard(locale),
        };
      }

      if (command === '/orders' || command === '/status') {
        await this.store.commercialRead.listOrders(update.actorTelegramId);
      } else if (command === '/license' || command === '/licenses') {
        await this.store.commercialRead.listLicenses(update.actorTelegramId);
      } else {
        await this.store.commercialRead.getUserCommercialSummary(update.actorTelegramId);
      }

      return {
        chatId: update.chatId,
        parseMode: 'HTML',
        disableWebPagePreview: true,
        text: t(locale, 'commercial.statusHandoff'),
        inlineKeyboard: this.buildHandoffKeyboard(locale, {
          appButtonLabel: t(locale, 'menu.btnOpenStatusApp'),
        }),
      };
    }

    if (COMMERCIAL_WRITE_COMMANDS.has(command)) {
      if (command === '/ticket') {
        await this.store.commercialWrite.createSupportTicket({
          telegramId: update.actorTelegramId,
          subject: 'runtime_check',
          message: 'runtime_check',
        });
        return {
          chatId: update.chatId,
          parseMode: 'HTML',
          disableWebPagePreview: true,
          text: t(locale, 'commercial.supportHandoff'),
          inlineKeyboard: this.buildHandoffKeyboard(locale, {
            appButtonLabel: t(locale, 'menu.btnOpenSupportApp'),
            startParam: 'support',
            includeChannel: true,
          }),
        };
      }

      if (command === '/tx' || command === '/pay') {
        await this.store.commercialWrite.submitTxHash({
          telegramId: update.actorTelegramId,
          orderCode: 'UNAVAILABLE',
          txHash: 'UNAVAILABLE',
        });
      } else {
        await this.store.commercialWrite.createOrder({
          telegramId: update.actorTelegramId,
          planCode: 'UNAVAILABLE',
          orderType: 'new',
        });
      }

      return {
        chatId: update.chatId,
        parseMode: 'HTML',
        disableWebPagePreview: true,
        text: t(locale, 'commercial.writeHandoff'),
        inlineKeyboard: this.buildHandoffKeyboard(locale),
      };
    }

    return {
      chatId: update.chatId,
      parseMode: 'HTML',
      disableWebPagePreview: true,
      text: t(locale, 'error.unknownCommand', { firstName: update.actorFirstName }),
      inlineKeyboard: gateDecision.allowed
        ? this.buildMainMenuKeyboard(locale)
        : this.buildChannelGateKeyboard(
            locale,
            gateDecision.status === 'non_member' ? 'non_member' : 'verification_unavailable',
            update.actorTelegramId
          ),
    };
  }
}
