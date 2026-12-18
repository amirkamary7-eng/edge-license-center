import {
  Check,
  Clock,
  Copy,
  CreditCard,
  ExternalLink,
  Headphones,
  RefreshCw,
  ShieldCheck,
  Smartphone,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  OFFICIAL_CHANNEL_HANDLE,
  OFFICIAL_CHANNEL_URL,
  TELEGRAM_BOT_HANDLE,
} from '../../shared/constants';
import type { AuthSessionResponse } from '../../shared/types';
import { getShellDictionary } from '../i18n/dictionaries';
import { formatLocalizedDate, type AppLocale } from '../i18n/locale';
import type { PrimaryTab, SecondaryRoute } from '../navigation/router';
import {
  triggerHaptic,
  type TelegramRuntimeSnapshot,
} from '../telegram/webAppBridge';
import {
  type ActivateTrialOptions,
  type ActivateTrialResult,
  type ActivateTrialSuccessResult,
} from '../trialActivation';
import {
  buildTelegramBotDeepLink,
  createTrialActivationController,
  hasGenuineTrialTelegramContext,
  resolveInitialTrialUiState,
  type TrialActivationController,
  type TrialHandoffUiState,
} from './trial/trialHandoffController';
import { ActionButton, StateBlock, StatusIndicator, SurfaceCard } from './ui';

export interface TrialHandoffViewProps {
  locale: AppLocale;
  runtime: TelegramRuntimeSnapshot;
  session?: AuthSessionResponse | null;
  handoffToken?: string;
  isOffline?: boolean;
  /** Optional controlled test hooks / initial render states */
  initialUiState?: TrialHandoffUiState;
  initialResult?: ActivateTrialResult | null;
  activateTrialFn?: (opts?: ActivateTrialOptions) => Promise<ActivateTrialResult>;
  onRecheckChannelMembership?: () => Promise<void>;
  onSelectTab?: (tab: PrimaryTab) => void;
  onPushRoute?: (route: SecondaryRoute) => void;
  onGoBack: () => void;
}

export function TrialHandoffView({
  locale,
  runtime,
  session,
  handoffToken,
  isOffline = false,
  initialUiState,
  initialResult = null,
  activateTrialFn,
  onRecheckChannelMembership,
  onSelectTab,
  onPushRoute,
  onGoBack,
}: TrialHandoffViewProps) {
  const t = getShellDictionary(locale);
  const canRunInTelegram = hasGenuineTrialTelegramContext(runtime);

  const [uiState, setUiState] = useState<TrialHandoffUiState>(() => {
    if (initialUiState) return initialUiState;
    return resolveInitialTrialUiState({ runtime, isOffline });
  });
  const [result, setResult] = useState<ActivateTrialResult | null>(initialResult);
  const [copiedReceipt, setCopiedReceipt] = useState(false);

  const inFlightRef = useRef(false);
  const controllerRef = useRef<TrialActivationController | null>(null);
  if (!controllerRef.current) {
    controllerRef.current = createTrialActivationController(activateTrialFn);
  }

  useEffect(() => {
    if (initialUiState) return;
    if (!canRunInTelegram) {
      setUiState('outside_telegram');
      return;
    }
    if (isOffline && uiState === 'ready') {
      setUiState('service_unavailable');
    } else if (!isOffline && uiState === 'service_unavailable' && !result) {
      setUiState('ready');
    }
  }, [canRunInTelegram, initialUiState, isOffline, result, uiState]);

  const effectiveToken = handoffToken ?? runtime.startParam ?? undefined;
  const botDeepLink = useMemo(
    () => buildTelegramBotDeepLink(effectiveToken),
    [effectiveToken]
  );

  const handleActivate = async () => {
    if (!canRunInTelegram || inFlightRef.current || uiState === 'activating') {
      return;
    }

    inFlightRef.current = true;
    setCopiedReceipt(false);
    setUiState('activating');

    try {
      const outcome = await controllerRef.current!.trigger({
        runtime,
        isOnline: !isOffline,
      });
      setResult(outcome.result);
      setUiState(outcome.uiState);
      if (outcome.result.ok) {
        triggerHaptic('success');
      } else if (outcome.uiState === 'already_used' || outcome.uiState === 'channel_required') {
        triggerHaptic('warning');
      } else {
        triggerHaptic('error');
      }
    } finally {
      inFlightRef.current = false;
    }
  };

  const handleRecheckChannel = async () => {
    if (inFlightRef.current) return;
    if (onRecheckChannelMembership) {
      await onRecheckChannelMembership();
    }
    await handleActivate();
  };

  const handleCopyReceipt = async (receiptToken: string) => {
    if (typeof navigator === 'undefined' || !navigator.clipboard?.writeText) {
      return;
    }
    try {
      await navigator.clipboard.writeText(receiptToken);
      setCopiedReceipt(true);
      triggerHaptic('selection');
      setTimeout(() => setCopiedReceipt(false), 2400);
    } catch {
      // Clipboard write might be blocked by WebView permissions
    }
  };

  if (uiState === 'outside_telegram') {
    return (
      <div data-testid="trial-state-outside-telegram" className="space-y-4">
        <StateBlock
          kind="unauthorized"
          title={t.trial.outsideTelegramTitle}
          description={t.trial.outsideTelegramDescription}
          secondaryAction={
            <div className="flex flex-wrap items-center justify-center gap-2.5">
              <a
                href={botDeepLink}
                target="_blank"
                rel="noopener noreferrer"
                className="min-h-[44px] px-4 py-2.5 rounded-xl bg-[var(--edge-gold-solid)] text-[var(--edge-gold-on-solid)] text-sm font-semibold inline-flex items-center justify-center gap-2 hover:brightness-105 transition-[filter]"
              >
                <span>{t.trial.outsideTelegramAction}</span>
                <ExternalLink className="w-4 h-4 shrink-0" aria-hidden="true" />
              </a>
              <ActionButton variant="secondary" onClick={onGoBack}>
                {t.secondaryShells.backToPrevious}
              </ActionButton>
            </div>
          }
        />
      </div>
    );
  }

  if (uiState === 'success' && result?.ok) {
    const success: ActivateTrialSuccessResult = result;
    return (
      <div data-testid="trial-state-success" className="space-y-4">
        <SurfaceCard variant="accentTurquoise" className="space-y-4">
          <StatusIndicator
            tone="verified"
            label={
              success.recovered ? t.trial.recoveredStatus : t.trial.successStatus
            }
          />

          <div className="space-y-1.5">
            <h2 className="text-lg sm:text-xl font-semibold text-[var(--edge-text-primary)] tracking-tight">
              {t.trial.successTitle}
            </h2>
            {success.recovered ? (
              <p
                data-testid="trial-recovered-notice"
                className="text-sm text-[var(--edge-turquoise-light)] leading-relaxed"
              >
                {t.trial.recoveredNotice}
              </p>
            ) : null}
          </div>

          <dl className="divide-y divide-[var(--edge-border-subtle)] text-sm">
            <div className="py-2.5 flex items-center justify-between gap-3">
              <dt className="text-[var(--edge-text-secondary)]">{t.trial.activationIdLabel}</dt>
              <dd dir="ltr" className="font-mono text-xs text-[var(--edge-text-primary)] truncate">
                {success.activationId}
              </dd>
            </div>
            <div className="py-2.5 flex items-center justify-between gap-3">
              <dt className="text-[var(--edge-text-secondary)]">{t.trial.startsAtLabel}</dt>
              <dd className="tabular-nums text-[var(--edge-text-primary)]">
                {formatLocalizedDate(success.trialStartsAt, locale, { includeTime: true })}
              </dd>
            </div>
            <div className="py-2.5 flex items-center justify-between gap-3">
              <dt className="text-[var(--edge-text-secondary)]">{t.trial.expiresAtLabel}</dt>
              <dd className="tabular-nums font-medium text-[var(--edge-turquoise-light)]">
                {formatLocalizedDate(success.trialExpiresAt, locale, { includeTime: true })}
              </dd>
            </div>
            {success.deviceFingerprint ? (
              <div className="py-2.5 flex items-center justify-between gap-3">
                <dt className="text-[var(--edge-text-secondary)]">{t.trial.deviceLabel}</dt>
                <dd dir="ltr" className="font-mono text-xs text-[var(--edge-text-secondary)]">
                  {success.deviceFingerprint.slice(0, 12)}...{success.deviceFingerprint.slice(-8)}
                </dd>
              </div>
            ) : null}
          </dl>
        </SurfaceCard>

        <SurfaceCard variant="default" className="space-y-3">
          <div className="space-y-1">
            <h3 className="text-sm font-semibold text-[var(--edge-text-primary)]">
              {t.trial.receiptTitle}
            </h3>
            <p className="text-xs text-[var(--edge-text-secondary)] leading-relaxed">
              {t.trial.receiptHint}
            </p>
          </div>

          <div
            dir="ltr"
            data-testid="trial-receipt-token"
            className="p-3 rounded-xl bg-[var(--edge-bg)] border border-[var(--edge-border-subtle)] font-mono text-[11px] text-[var(--edge-text-primary)] break-all max-h-28 overflow-y-auto select-all"
          >
            {success.receiptToken}
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <ActionButton
              variant="primary"
              data-testid="trial-copy-receipt-btn"
              leadingIcon={
                copiedReceipt ? (
                  <Check className="w-4 h-4" />
                ) : (
                  <Copy className="w-4 h-4" />
                )
              }
              onClick={() => void handleCopyReceipt(success.receiptToken)}
            >
              {copiedReceipt ? t.common.copied : t.trial.copyReceiptCta}
            </ActionButton>
            {onSelectTab ? (
              <ActionButton
                variant="secondary"
                leadingIcon={<CreditCard className="w-4 h-4" />}
                onClick={() => onSelectTab('subscription')}
              >
                {t.trial.viewPlansCta}
              </ActionButton>
            ) : (
              <ActionButton variant="secondary" onClick={onGoBack}>
                {t.secondaryShells.backToPrevious}
              </ActionButton>
            )}
          </div>

          {copiedReceipt ? (
            <p role="status" className="text-xs text-[var(--edge-turquoise-light)]">
              {t.trial.copiedReceiptFeedback}
            </p>
          ) : null}
        </SurfaceCard>
      </div>
    );
  }

  if (uiState === 'already_used') {
    return (
      <div data-testid="trial-state-already-used" className="space-y-4">
        <StateBlock
          kind="unauthorized"
          title={t.trial.alreadyUsedTitle}
          description={t.trial.alreadyUsedDescription}
          actionLabel={onSelectTab ? t.trial.viewPlansCta : t.secondaryShells.backToPrevious}
          actionVariant="primary"
          onAction={onSelectTab ? () => onSelectTab('subscription') : onGoBack}
          secondaryAction={
            <div className="flex flex-wrap items-center justify-center gap-2">
              {onPushRoute ? (
                <ActionButton
                  variant="secondary"
                  leadingIcon={<Headphones className="w-4 h-4" />}
                  onClick={() => onPushRoute({ id: 'ticket_create' })}
                >
                  {t.trial.contactSupportCta}
                </ActionButton>
              ) : null}
              <ActionButton variant="ghost" onClick={onGoBack}>
                {t.secondaryShells.backToPrevious}
              </ActionButton>
            </div>
          }
        />
      </div>
    );
  }

  if (uiState === 'handoff_invalid') {
    return (
      <div data-testid="trial-state-handoff-invalid" className="space-y-4">
        <StateBlock
          kind="error"
          icon={<Smartphone className="w-5 h-5 text-[var(--edge-danger-text)]" />}
          title={t.trial.handoffInvalidTitle}
          description={t.trial.handoffInvalidDescription}
          actionLabel={t.secondaryShells.backToPrevious}
          actionVariant="primary"
          onAction={onGoBack}
        />
      </div>
    );
  }

  if (uiState === 'channel_required') {
    return (
      <div data-testid="trial-state-channel-required" className="space-y-4">
        <StateBlock
          kind="unauthorized"
          title={t.trial.channelRequiredTitle}
          description={t.trial.channelRequiredDescription}
          actionLabel={t.trial.recheckMembershipCta}
          actionVariant="primary"
          onAction={() => void handleRecheckChannel()}
          secondaryAction={
            <a
              href={OFFICIAL_CHANNEL_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="min-h-[44px] px-4 py-2 rounded-xl bg-[var(--edge-surface-elevated)] border border-[var(--edge-border-strong)] text-xs font-medium text-[var(--edge-text-primary)] inline-flex items-center justify-center gap-2 hover:brightness-110"
            >
              <span>{t.channelGate.joinChannelCta}</span>
              <ExternalLink className="w-4 h-4 shrink-0" aria-hidden="true" />
            </a>
          }
        />
      </div>
    );
  }

  if (uiState === 'auth_or_rpc_error') {
    const safeDetail = !result?.ok && result?.message ? result.message : null;
    return (
      <div data-testid="trial-state-auth-error" className="space-y-4">
        <StateBlock
          kind="error"
          title={t.trial.authErrorTitle}
          description={
            <>
              <span>{t.trial.authErrorDescription}</span>
              {safeDetail ? (
                <span className="block mt-2 text-xs text-[var(--edge-text-muted)]">
                  {safeDetail}
                </span>
              ) : null}
            </>
          }
          actionLabel={t.trial.retryCta}
          actionVariant="primary"
          onAction={() => void handleActivate()}
          secondaryAction={
            <ActionButton variant="secondary" onClick={onGoBack}>
              {t.secondaryShells.backToPrevious}
            </ActionButton>
          }
        />
      </div>
    );
  }

  if (uiState === 'service_unavailable') {
    return (
      <div data-testid="trial-state-service-unavailable" className="space-y-4">
        <StateBlock
          kind={isOffline ? 'offline' : 'error'}
          title={t.trial.serviceUnavailableTitle}
          description={t.trial.serviceUnavailableDescription}
          actionLabel={t.trial.retryCta}
          actionVariant="primary"
          onAction={() => void handleActivate()}
          secondaryAction={
            <ActionButton variant="secondary" onClick={onGoBack}>
              {t.secondaryShells.backToPrevious}
            </ActionButton>
          }
        />
      </div>
    );
  }

  const isActivating = uiState === 'activating';

  return (
    <div
      data-testid={isActivating ? 'trial-state-activating' : 'trial-state-ready'}
      className="space-y-4"
    >
      <SurfaceCard variant="hero" className="space-y-4">
        <StatusIndicator
          tone="turquoise"
          label={effectiveToken ? t.trial.tokenDetected : t.trial.heroLabel}
        />

        <div className="space-y-1.5">
          <h2 className="text-lg sm:text-xl font-semibold text-[var(--edge-text-primary)] tracking-tight text-balance">
            {t.trial.heroTitle}
          </h2>
          <p className="text-sm text-[var(--edge-text-secondary)] leading-relaxed">
            {t.trial.heroSubtitle}
          </p>
        </div>

        <div className="rounded-xl bg-[var(--edge-surface-1)]/75 border border-[var(--edge-border-subtle)] p-3.5 space-y-2 text-xs text-[var(--edge-text-secondary)]">
          <div className="flex items-center gap-2 text-[var(--edge-text-primary)]">
            <ShieldCheck className="w-4 h-4 text-[var(--edge-turquoise)] shrink-0" aria-hidden="true" />
            <span>
              {t.trial.channelRequirement.replace(
                OFFICIAL_CHANNEL_HANDLE,
                ''
              ).trim()}{' '}
              <span dir="ltr" className="font-mono text-[var(--edge-gold)]">
                {OFFICIAL_CHANNEL_HANDLE}
              </span>
            </span>
          </div>
          <div className="flex items-start gap-2">
            <Clock className="w-4 h-4 text-[var(--edge-gold)] shrink-0 mt-0.5" aria-hidden="true" />
            <span className="leading-relaxed">{t.trial.policyNote}</span>
          </div>
          {session?.authenticated && session.user ? (
            <div className="pt-1 border-t border-[var(--edge-border-subtle)] flex items-center justify-between gap-2">
              <span>{t.common.verifiedViaTelegram}</span>
              <span dir="ltr" className="font-mono text-[var(--edge-text-primary)]">
                {session.user.username
                  ? `@${session.user.username}`
                  : session.user.telegram_id}
              </span>
            </div>
          ) : null}
        </div>

        {!effectiveToken ? (
          <p className="text-xs text-[var(--edge-warning)] leading-relaxed">
            {t.trial.missingStartParamHint}
          </p>
        ) : null}

        {isActivating ? (
          <p
            role="status"
            aria-live="polite"
            className="text-xs text-[var(--edge-turquoise-light)] leading-relaxed"
          >
            {t.trial.activatingHint}
          </p>
        ) : null}

        <div className="space-y-2.5 pt-1">
          <ActionButton
            variant="primary"
            fullWidth
            loading={isActivating}
            disabled={isActivating}
            data-testid="trial-activate-btn"
            leadingIcon={<RefreshCw className="w-4 h-4" />}
            onClick={() => void handleActivate()}
          >
            {isActivating ? t.trial.activatingCta : t.trial.activateCta}
          </ActionButton>

          <ActionButton
            variant="ghost"
            fullWidth
            disabled={isActivating}
            onClick={onGoBack}
          >
            {t.secondaryShells.backToPrevious}
          </ActionButton>
        </div>

        <p className="text-[11px] text-center text-[var(--edge-text-muted)]">
          <span dir="ltr" className="font-mono">
            {TELEGRAM_BOT_HANDLE}
          </span>
        </p>
      </SurfaceCard>
    </div>
  );
}
