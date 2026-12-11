import {
  ChevronRight,
  Link2,
  LogOut,
  ReceiptText,
  Settings,
  ShieldCheck,
  Sparkles,
} from 'lucide-react';
import { useState } from 'react';
import { TELEGRAM_BOT_HANDLE } from '../../shared/constants';
import type { AuthSessionResponse } from '../../shared/types';
import { getShellDictionary } from '../i18n/dictionaries';
import type { AppLocale } from '../i18n/locale';
import type { SecondaryRoute } from '../navigation/router';
import {
  closeTelegramMiniApp,
  type TelegramRuntimeSnapshot,
} from '../telegram/webAppBridge';
import type { ThemeMode } from '../theme/theme';
import type { DerivedAccountSummary } from '../utils/accountData';
import {
  ActionButton,
  ConfirmDialog,
  StateBlock,
  StatusIndicator,
  SurfaceCard,
} from './ui';

export interface AccountSettingsViewProps {
  locale: AppLocale;
  themeMode: ThemeMode;
  session: AuthSessionResponse | null;
  runtime: TelegramRuntimeSnapshot;
  summary: DerivedAccountSummary;
  onPushRoute: (route: SecondaryRoute) => void;
}

function getInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return 'E';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0] ?? ''}${parts[1][0] ?? ''}`.toUpperCase();
}

function renderWithTelegramHandle(text: string) {
  const parts = text.split(TELEGRAM_BOT_HANDLE);
  if (parts.length === 1) return text;
  return parts.map((part, idx) => (
    <span key={idx}>
      {part}
      {idx < parts.length - 1 ? (
        <span dir="ltr" className="inline-block font-mono">
          {TELEGRAM_BOT_HANDLE}
        </span>
      ) : null}
    </span>
  ));
}

export function AccountSettingsView({
  locale,
  themeMode,
  session,
  runtime,
  summary,
  onPushRoute,
}: AccountSettingsViewProps) {
  const t = getShellDictionary(locale);
  const [closeDialogOpen, setCloseDialogOpen] = useState(false);
  const [closeFeedback, setCloseFeedback] = useState<string | null>(null);

  const firstName = session?.user.first_name ?? runtime.displayUserHint.firstName;
  const lastName = session?.user.last_name ?? runtime.displayUserHint.lastName;
  const fullName = [firstName, lastName].filter(Boolean).join(' ').trim();
  const username = session?.user.username ?? runtime.displayUserHint.username;
  const photoUrl = runtime.displayUserHint.photoUrl;
  const languageCode = session?.user.language_code ?? runtime.displayUserHint.languageCode;
  const isTelegramPremium = runtime.displayUserHint.isPremium;
  const isPro = summary.tier === 'PRO';

  const handleConfirmClose = () => {
    setCloseDialogOpen(false);
    const closed = closeTelegramMiniApp();
    if (!closed) {
      setCloseFeedback(t.account.browserCloseUnsupported);
    }
  };

  return (
    <div className="space-y-5">
      <div className="space-y-1">
        <h2 className="text-lg font-semibold text-[var(--edge-text-primary)]">
          {t.account.title}
        </h2>
      </div>

      {/* Focused Telegram Profile Card ONLY (no duplicated subscription details) */}
      <SurfaceCard variant="hero" className="relative pt-14 pb-5 px-5">
        {/* Upper-left (LTR) / Upper-right (RTL) start: PRO / FREE Status */}
        <span
          data-testid="account-tier-badge"
          className={`absolute top-4 start-4 px-2.5 py-1 rounded-lg text-[11px] font-bold tracking-[0.08em] border ${
            isPro
              ? 'bg-[#D4AF37]/15 border-[var(--edge-border-gold)] text-[var(--edge-gold)]'
              : 'bg-[var(--edge-surface-2)] border-[var(--edge-border-strong)] text-[var(--edge-text-secondary)]'
          }`}
        >
          <span dir="ltr" className="inline-block">
            {isPro ? t.home.proBadge : t.home.freeBadge}
          </span>
        </span>

        {/* Upper-right (LTR) / Upper-left (RTL) end: Settings Gear Button */}
        <button
          type="button"
          data-testid="account-settings-gear"
          aria-label={t.account.settingsButtonLabel}
          onClick={() => onPushRoute({ id: 'settings' })}
          className="absolute top-3 end-3 min-w-[44px] min-h-[44px] rounded-xl flex items-center justify-center text-[var(--edge-text-secondary)] hover:text-[var(--edge-text-primary)] hover:bg-[var(--edge-surface-2)] transition-colors"
        >
          <Settings className="w-5 h-5" aria-hidden="true" />
        </button>

        {/* Centered Profile Identity */}
        <div className="flex flex-col items-center text-center space-y-2.5">
          {photoUrl ? (
            <img
              src={photoUrl}
              alt={fullName || t.brand.shortName}
              referrerPolicy="no-referrer"
              className="w-16 h-16 rounded-2xl object-cover border border-[var(--edge-border-gold)]"
            />
          ) : (
            <span
              aria-hidden="true"
              className="w-16 h-16 rounded-2xl bg-[var(--edge-surface-elevated)] border border-[var(--edge-border-gold)] text-[var(--edge-gold)] text-lg font-bold flex items-center justify-center"
            >
              {getInitials(fullName || 'EDGE')}
            </span>
          )}

          <div className="space-y-1">
            <div className="flex items-center justify-center gap-1.5">
              <h3 className="text-base font-semibold text-[var(--edge-text-primary)]">
                {fullName || t.brand.shortName}
              </h3>
              {isTelegramPremium ? (
                <Sparkles
                  className="w-4 h-4 text-[var(--edge-gold)]"
                  aria-label={t.home.telegramPremiumLabel}
                />
              ) : null}
            </div>

            {username ? (
              <div dir="ltr" className="text-xs font-mono text-[var(--edge-text-secondary)]">
                @{username}
              </div>
            ) : null}

            <div className="pt-1 flex justify-center">
              <StatusIndicator
                tone={session?.authenticated ? 'verified' : 'guest'}
                label={
                  session?.authenticated
                    ? t.common.verifiedViaTelegram
                    : t.common.unauthenticatedStatus
                }
                detail={languageCode ? languageCode.toUpperCase() : undefined}
              />
            </div>
          </div>
        </div>

        {session ? (
          <dl className="mt-4 pt-3 border-t border-[var(--edge-border-subtle)] grid grid-cols-2 gap-3 text-xs">
            <div>
              <dt className="text-[var(--edge-text-muted)]">{t.account.telegramIdLabel}</dt>
              <dd dir="ltr" className="font-mono tabular-nums text-[var(--edge-text-primary)] mt-0.5">
                {session.user.telegram_id}
              </dd>
            </div>
            <div className="text-end">
              <dt className="text-[var(--edge-text-muted)]">{t.account.statusLabel}</dt>
              <dd className="text-[var(--edge-turquoise)] mt-0.5">{session.user.status}</dd>
            </div>
          </dl>
        ) : null}
      </SurfaceCard>

      {!session ? (
        <StateBlock
          kind="unauthorized"
          title={t.common.telegramOnlyTitle}
          description={renderWithTelegramHandle(t.common.telegramOnlyDescription)}
        />
      ) : null}

      {/* Account Actions & Verified Owner Console */}
      <SurfaceCard
        variant="default"
        padded={false}
        className="divide-y divide-[var(--edge-border-subtle)] overflow-hidden"
      >
        <button
          type="button"
          onClick={() => onPushRoute({ id: 'account_pairing' })}
          className="w-full min-h-[54px] px-4 py-3 flex items-center justify-between gap-3 text-start hover:bg-[var(--edge-surface-2)] transition-colors"
        >
          <div className="flex items-center gap-3 min-w-0">
            <span
              className="w-9 h-9 rounded-xl bg-[var(--edge-surface-2)] border border-[var(--edge-border-subtle)] flex items-center justify-center text-[var(--edge-turquoise)] shrink-0"
              aria-hidden="true"
            >
              <Link2 className="w-4 h-4" />
            </span>
            <div className="min-w-0">
              <div className="text-sm font-medium text-[var(--edge-text-primary)] truncate">
                {t.account.connectionTitle}
              </div>
              <div className="text-xs text-[var(--edge-text-secondary)] truncate">
                {summary.isAppConnected
                  ? t.home.connectedBannerTitle
                  : t.account.connectionNotLinked}
              </div>
            </div>
          </div>
          <ChevronRight
            className="w-4 h-4 text-[var(--edge-text-muted)] shrink-0 rtl:rotate-180"
            aria-hidden="true"
          />
        </button>

        <button
          type="button"
          onClick={() => onPushRoute({ id: 'orders' })}
          className="w-full min-h-[54px] px-4 py-3 flex items-center justify-between gap-3 text-start hover:bg-[var(--edge-surface-2)] transition-colors"
        >
          <div className="flex items-center gap-3 min-w-0">
            <span
              className="w-9 h-9 rounded-xl bg-[var(--edge-surface-2)] border border-[var(--edge-border-subtle)] flex items-center justify-center text-[var(--edge-gold)] shrink-0"
              aria-hidden="true"
            >
              <ReceiptText className="w-4 h-4" />
            </span>
            <div className="min-w-0">
              <div className="text-sm font-medium text-[var(--edge-text-primary)] truncate">
                {t.account.ordersShortcut}
              </div>
              <div className="text-xs text-[var(--edge-text-secondary)] truncate">
                {renderWithTelegramHandle(TELEGRAM_BOT_HANDLE)}
              </div>
            </div>
          </div>
          <ChevronRight
            className="w-4 h-4 text-[var(--edge-text-muted)] shrink-0 rtl:rotate-180"
            aria-hidden="true"
          />
        </button>

        <button
          type="button"
          onClick={() => onPushRoute({ id: 'settings' })}
          className="w-full min-h-[54px] px-4 py-3 flex items-center justify-between gap-3 text-start hover:bg-[var(--edge-surface-2)] transition-colors"
        >
          <div className="flex items-center gap-3 min-w-0">
            <span
              className="w-9 h-9 rounded-xl bg-[var(--edge-surface-2)] border border-[var(--edge-border-subtle)] flex items-center justify-center text-[var(--edge-gold)] shrink-0"
              aria-hidden="true"
            >
              <Settings className="w-4 h-4" />
            </span>
            <div className="min-w-0">
              <div className="text-sm font-medium text-[var(--edge-text-primary)] truncate">
                {t.account.settingsTitle}
              </div>
              <div className="text-xs text-[var(--edge-text-secondary)] truncate">
                {t.account.themes[themeMode]} · {locale === 'fa' ? t.account.languageFa : t.account.languageEn}
              </div>
            </div>
          </div>
          <ChevronRight
            className="w-4 h-4 text-[var(--edge-text-muted)] shrink-0 rtl:rotate-180"
            aria-hidden="true"
          />
        </button>

        {session?.adminRole ? (
          <button
            type="button"
            onClick={() => onPushRoute({ id: 'owner' })}
            className="w-full min-h-[54px] px-4 py-3 flex items-center justify-between gap-3 text-start hover:bg-[var(--edge-surface-2)] transition-colors"
          >
            <div className="flex items-center gap-3 min-w-0">
              <span
                className="w-9 h-9 rounded-xl bg-[#D4AF37]/10 border border-[var(--edge-border-gold)] flex items-center justify-center text-[var(--edge-gold)] shrink-0"
                aria-hidden="true"
              >
                <ShieldCheck className="w-4 h-4" />
              </span>
              <div className="min-w-0">
                <div className="text-sm font-medium text-[var(--edge-text-primary)] truncate">
                  {t.account.ownerConsoleShortcut}
                </div>
                <div className="text-xs text-[var(--edge-text-secondary)] truncate">
                  {t.account.ownerConsoleHint}
                </div>
              </div>
            </div>
            <ChevronRight
              className="w-4 h-4 text-[var(--edge-text-muted)] shrink-0 rtl:rotate-180"
              aria-hidden="true"
            />
          </button>
        ) : null}
      </SurfaceCard>

      {/* Close Mini App */}
      <div className="space-y-2">
        <ActionButton
          variant="ghost"
          fullWidth
          leadingIcon={<LogOut className="w-4 h-4" />}
          onClick={() => {
            setCloseFeedback(null);
            setCloseDialogOpen(true);
          }}
        >
          {t.account.closeMiniAppCta}
        </ActionButton>
        {closeFeedback ? (
          <p className="text-xs text-center text-[var(--edge-text-secondary)]" role="status">
            {closeFeedback}
          </p>
        ) : null}
      </div>

      <ConfirmDialog
        open={closeDialogOpen}
        onClose={() => setCloseDialogOpen(false)}
        onConfirm={handleConfirmClose}
        title={t.account.closeConfirmTitle}
        description={t.account.closeConfirmDescription}
        confirmLabel={t.common.confirm}
        cancelLabel={t.common.cancel}
        closeLabel={t.common.close}
        confirmVariant="primary"
      />
    </div>
  );
}
