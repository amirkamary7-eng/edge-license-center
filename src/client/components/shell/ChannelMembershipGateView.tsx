import { AlertTriangle, CheckCircle2, ExternalLink, RefreshCw, ShieldAlert } from 'lucide-react';
import { OFFICIAL_CHANNEL_HANDLE, OFFICIAL_CHANNEL_URL } from '../../../shared/constants';
import { shellDictionaries } from '../../i18n/dictionaries';
import type { AppLocale } from '../../i18n/locale';
import { ActionButton, SkeletonBlock, SurfaceCard } from '../ui';

export type ClientChannelGateState =
  | 'checking'
  | 'not_member'
  | 'verification_unavailable'
  | 'verified_member';

export interface ChannelMembershipGateViewProps {
  state: Exclude<ClientChannelGateState, 'verified_member'>;
  locale: AppLocale | null;
  verifying?: boolean;
  feedbackKind?: 'none' | 'still_not_member' | 'unavailable';
  onVerifyMembership: () => void;
  onSelectLocale?: (next: AppLocale) => void;
  channelHandle?: string;
  channelUrl?: string;
}

/**
 * Phase 1.8.4.3 Server-Driven Mandatory Channel Membership Gate UI.
 * Prevents access to all protected Mini App screens, Trial, Pairing, deep links,
 * and onboarding until the backend verifies `@AMIR_BTC_2024` membership.
 */
export function ChannelMembershipGateView({
  state,
  locale,
  verifying = false,
  feedbackKind = 'none',
  onVerifyMembership,
  onSelectLocale,
  channelHandle = OFFICIAL_CHANNEL_HANDLE,
  channelUrl = OFFICIAL_CHANNEL_URL,
}: ChannelMembershipGateViewProps) {
  const en = shellDictionaries.en;
  const fa = shellDictionaries.fa;
  const activeDict = locale ? shellDictionaries[locale] : null;
  const dir = locale === 'en' ? 'ltr' : 'rtl';

  const openChannelLink = () => {
    const webApp =
      typeof window !== 'undefined'
        ? (window.Telegram?.WebApp as { openTelegramLink?: (url: string) => void } | undefined)
        : undefined;
    if (typeof webApp?.openTelegramLink === 'function') {
      webApp.openTelegramLink(channelUrl);
    }
  };

  if (state === 'checking') {
    return (
      <div
        dir={dir}
        data-testid="channel-membership-gate"
        data-gate-state="checking"
        className="edge-viewport edge-safe-bottom-bar bg-[#F5F7FB] dark:bg-[#03060B] text-[var(--edge-text-primary)] flex flex-col"
      >
        <main className="flex-1 w-full max-w-md mx-auto px-5 py-10 flex flex-col justify-center">
          <SurfaceCard variant="hero" className="space-y-4 p-6 text-center">
            <span
              className="w-12 h-12 mx-auto rounded-2xl bg-[var(--edge-surface-2)] border border-[var(--edge-border-gold)] flex items-center justify-center"
              aria-hidden="true"
            >
              <RefreshCw className="w-6 h-6 text-[var(--edge-gold)] animate-spin" />
            </span>
            {activeDict ? (
              <div className="space-y-2">
                <h1 className="text-lg font-semibold text-[var(--edge-text-primary)]">
                  {activeDict.channelGate.checkingTitle}
                </h1>
                <p className="text-xs text-[var(--edge-text-secondary)] leading-relaxed">
                  {activeDict.channelGate.checkingDescription}
                </p>
              </div>
            ) : (
              <div className="space-y-3">
                <div dir="ltr" className="space-y-1">
                  <h1 className="text-base font-semibold text-[var(--edge-text-primary)]">
                    {en.channelGate.checkingTitle}
                  </h1>
                  <p className="text-xs text-[var(--edge-text-secondary)]">
                    {en.channelGate.checkingDescription}
                  </p>
                </div>
                <div className="h-px bg-[var(--edge-border-subtle)]" aria-hidden="true" />
                <div dir="rtl" className="space-y-1">
                  <p className="text-base font-semibold text-[var(--edge-text-primary)]">
                    {fa.channelGate.checkingTitle}
                  </p>
                  <p className="text-xs text-[var(--edge-text-secondary)]">
                    {fa.channelGate.checkingDescription}
                  </p>
                </div>
              </div>
            )}
            <SkeletonBlock variant="card" count={1} />
          </SurfaceCard>
        </main>
      </div>
    );
  }

  const isUnavailable = state === 'verification_unavailable';

  return (
    <div
      dir={dir}
      data-testid="channel-membership-gate"
      data-gate-state={state}
      className="edge-viewport edge-safe-bottom-bar bg-[#F5F7FB] dark:bg-[#03060B] text-[var(--edge-text-primary)] flex flex-col"
    >
      <main className="flex-1 w-full max-w-md mx-auto px-5 py-8 flex flex-col justify-center">
        <div className="edge-view-transition space-y-5">
          {/* Top Brand + Optional Locale Toggle */}
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-2.5 min-w-0">
              <span
                className="w-10 h-10 rounded-xl bg-[var(--edge-surface-2)] border border-[var(--edge-border-gold)] flex items-center justify-center shrink-0"
                aria-hidden="true"
              >
                {isUnavailable ? (
                  <AlertTriangle className="w-5 h-5 text-amber-400" />
                ) : (
                  <ShieldAlert className="w-5 h-5 text-[var(--edge-gold)]" />
                )}
              </span>
              <span dir="ltr" className="text-xs font-semibold tracking-[0.06em] text-[var(--edge-gold)] truncate">
                {en.brand.name}
              </span>
            </div>

            {onSelectLocale ? (
              <div className="flex items-center gap-1 shrink-0" role="group" aria-label="Language">
                <button
                  type="button"
                  onClick={() => onSelectLocale('fa')}
                  className={`px-2.5 py-1 rounded-lg text-xs font-medium border transition-colors ${
                    locale === 'fa'
                      ? 'bg-[var(--edge-surface-elevated)] border-[var(--edge-border-gold)] text-[var(--edge-gold)]'
                      : 'bg-[var(--edge-surface-2)] border-[var(--edge-border-subtle)] text-[var(--edge-text-secondary)]'
                  }`}
                >
                  فا
                </button>
                <button
                  type="button"
                  onClick={() => onSelectLocale('en')}
                  className={`px-2.5 py-1 rounded-lg text-xs font-medium border transition-colors ${
                    locale === 'en'
                      ? 'bg-[var(--edge-surface-elevated)] border-[var(--edge-border-gold)] text-[var(--edge-gold)]'
                      : 'bg-[var(--edge-surface-2)] border-[var(--edge-border-subtle)] text-[var(--edge-text-secondary)]'
                  }`}
                >
                  EN
                </button>
              </div>
            ) : null}
          </div>

          <SurfaceCard variant="hero" className="space-y-5 p-5 sm:p-6">
            {/* Gate Explanation (Localized or Bilingual when no locale chosen yet) */}
            {activeDict ? (
              <div className="space-y-2.5">
                <div className="inline-flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-[var(--edge-gold)]">
                  <span>
                    {isUnavailable
                      ? activeDict.channelGate.unavailableTitle
                      : activeDict.channelGate.requiredBadge}
                  </span>
                </div>
                <h1 className="text-lg font-semibold text-[var(--edge-text-primary)] leading-snug">
                  {isUnavailable ? activeDict.channelGate.unavailableTitle : activeDict.channelGate.title}
                </h1>
                <p className="text-xs text-[var(--edge-text-secondary)] leading-relaxed">
                  {isUnavailable
                    ? activeDict.channelGate.unavailableDescription
                    : activeDict.channelGate.description}
                </p>
              </div>
            ) : (
              <div className="space-y-3">
                <div dir="rtl" className="space-y-1">
                  <h1 className="text-base font-semibold text-[var(--edge-text-primary)]">
                    {isUnavailable ? fa.channelGate.unavailableTitle : fa.channelGate.title}
                  </h1>
                  <p className="text-xs text-[var(--edge-text-secondary)] leading-relaxed">
                    {isUnavailable ? fa.channelGate.unavailableDescription : fa.channelGate.description}
                  </p>
                </div>
                <div className="h-px bg-[var(--edge-border-subtle)]" aria-hidden="true" />
                <div dir="ltr" className="space-y-1">
                  <p className="text-base font-semibold text-[var(--edge-text-primary)]">
                    {isUnavailable ? en.channelGate.unavailableTitle : en.channelGate.title}
                  </p>
                  <p className="text-xs text-[var(--edge-text-secondary)] leading-relaxed">
                    {isUnavailable ? en.channelGate.unavailableDescription : en.channelGate.description}
                  </p>
                </div>
              </div>
            )}

            {/* Channel Box */}
            <div className="rounded-2xl bg-[var(--edge-surface-2)] border border-[var(--edge-border-subtle)] px-4 py-3 flex items-center justify-between gap-3">
              <div className="min-w-0">
                <div className="text-[11px] text-[var(--edge-text-muted)]">
                  {activeDict ? activeDict.channelGate.channelLabel : `${fa.channelGate.channelLabel} / ${en.channelGate.channelLabel}`}
                </div>
                <div dir="ltr" className="text-sm font-mono font-semibold text-[var(--edge-text-primary)] truncate mt-0.5">
                  {channelHandle}
                </div>
              </div>
              <a
                href={channelUrl}
                target="_blank"
                rel="noopener noreferrer"
                onClick={openChannelLink}
                data-testid="channel-gate-join-link"
                className="shrink-0 inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold bg-[var(--edge-gold)] text-[#070B12] hover:opacity-90 transition-opacity"
              >
                <span>{activeDict ? activeDict.channelGate.joinChannelCta : `${fa.channelGate.joinChannelCta}`}</span>
                <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
              </a>
            </div>

            {/* Inline Honest Feedback After Verify Attempt */}
            {feedbackKind !== 'none' ? (
              <div
                role="status"
                data-testid="channel-gate-feedback"
                className={`rounded-xl border px-3.5 py-2.5 text-xs leading-relaxed ${
                  feedbackKind === 'unavailable'
                    ? 'border-amber-500/35 bg-amber-500/10 text-amber-300'
                    : 'border-rose-500/35 bg-rose-500/10 text-rose-300'
                }`}
              >
                {activeDict ? (
                  feedbackKind === 'unavailable'
                    ? activeDict.channelGate.unavailableFeedback
                    : activeDict.channelGate.stillNotMemberFeedback
                ) : (
                  <div className="space-y-1">
                    <p dir="rtl">
                      {feedbackKind === 'unavailable'
                        ? fa.channelGate.unavailableFeedback
                        : fa.channelGate.stillNotMemberFeedback}
                    </p>
                    <p dir="ltr">
                      {feedbackKind === 'unavailable'
                        ? en.channelGate.unavailableFeedback
                        : en.channelGate.stillNotMemberFeedback}
                    </p>
                  </div>
                )}
              </div>
            ) : null}

            {/* Actions */}
            <div className="space-y-2.5">
              <ActionButton
                type="button"
                variant="primary"
                fullWidth
                disabled={verifying}
                onClick={onVerifyMembership}
                data-testid="channel-gate-verify-btn"
              >
                {verifying ? (
                  <span className="inline-flex items-center gap-2">
                    <RefreshCw className="w-4 h-4 animate-spin" aria-hidden="true" />
                    <span>
                      {activeDict
                        ? activeDict.channelGate.verifyingLabel
                        : `${fa.channelGate.verifyingLabel} / ${en.channelGate.verifyingLabel}`}
                    </span>
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-2">
                    <CheckCircle2 className="w-4 h-4" aria-hidden="true" />
                    <span>
                      {activeDict
                        ? isUnavailable
                          ? activeDict.channelGate.retryVerifyCta
                          : activeDict.channelGate.verifyCta
                        : isUnavailable
                          ? `${fa.channelGate.retryVerifyCta} / ${en.channelGate.retryVerifyCta}`
                          : `${fa.channelGate.verifyCta} / ${en.channelGate.verifyCta}`}
                    </span>
                  </span>
                )}
              </ActionButton>
            </div>
          </SurfaceCard>

          <p className="text-center text-[11px] text-[var(--edge-text-muted)]">
            {activeDict
              ? activeDict.channelGate.footnote
              : `${fa.channelGate.footnote} · ${en.channelGate.footnote}`}
          </p>
        </div>
      </main>
    </div>
  );
}
