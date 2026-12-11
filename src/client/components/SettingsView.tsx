import { Globe, Info, Monitor, Moon, Sun } from 'lucide-react';
import { TELEGRAM_BOT_HANDLE } from '../../shared/constants';
import { getShellDictionary } from '../i18n/dictionaries';
import type { AppLocale } from '../i18n/locale';
import type { ThemeMode } from '../theme/theme';
import { SurfaceCard } from './ui';

export interface SettingsViewProps {
  locale: AppLocale;
  themeMode: ThemeMode;
  onLocaleChange: (next: AppLocale) => void;
  onThemeChange: (next: ThemeMode) => void;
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

export function SettingsView({
  locale,
  themeMode,
  onLocaleChange,
  onThemeChange,
}: SettingsViewProps) {
  const t = getShellDictionary(locale);

  return (
    <div className="space-y-5" data-testid="settings-view">
      {/* Appearance Theme: Light / Dark / System */}
      <SurfaceCard variant="default" className="space-y-3.5">
        <div className="space-y-0.5">
          <h2 className="text-sm font-semibold text-[var(--edge-text-primary)]">
            {t.account.themeTitle}
          </h2>
          <p className="text-xs text-[var(--edge-text-secondary)] leading-relaxed">
            {t.account.themeSubtitle}
          </p>
        </div>

        <div
          role="group"
          aria-label={t.account.themeTitle}
          className="grid grid-cols-3 gap-1.5 p-1 rounded-xl bg-[var(--edge-bg-canvas)] border border-[var(--edge-border-subtle)]"
        >
          {(
            [
              { id: 'dark', Icon: Moon },
              { id: 'light', Icon: Sun },
              { id: 'system', Icon: Monitor },
            ] as const
          ).map(({ id, Icon }) => {
            const active = themeMode === id;
            return (
              <button
                key={id}
                type="button"
                data-theme-option={id}
                aria-pressed={active}
                onClick={() => onThemeChange(id)}
                className={`min-h-[44px] px-2 rounded-lg text-xs font-medium flex items-center justify-center gap-1.5 transition-colors ${
                  active
                    ? 'bg-[var(--edge-surface-elevated)] text-[var(--edge-gold)] border border-[var(--edge-border-gold)]'
                    : 'text-[var(--edge-text-secondary)] hover:text-[var(--edge-text-primary)]'
                }`}
              >
                <Icon className="w-3.5 h-3.5" aria-hidden="true" />
                <span>{t.account.themes[id]}</span>
              </button>
            );
          })}
        </div>
      </SurfaceCard>

      {/* Interface Language: Persian / English */}
      <SurfaceCard variant="default" className="space-y-3.5">
        <div className="flex items-start gap-3">
          <span
            className="w-9 h-9 rounded-xl bg-[var(--edge-surface-2)] border border-[var(--edge-border-subtle)] flex items-center justify-center text-[var(--edge-gold)] shrink-0"
            aria-hidden="true"
          >
            <Globe className="w-4 h-4" />
          </span>
          <div className="space-y-0.5 min-w-0">
            <h2 className="text-sm font-semibold text-[var(--edge-text-primary)]">
              {t.account.languageTitle}
            </h2>
            <p className="text-xs text-[var(--edge-text-secondary)] leading-relaxed">
              {t.account.languageSubtitle}
            </p>
          </div>
        </div>

        <div
          role="group"
          aria-label={t.account.languageTitle}
          className="grid grid-cols-2 gap-1.5 p-1 rounded-xl bg-[var(--edge-bg-canvas)] border border-[var(--edge-border-subtle)]"
        >
          <button
            type="button"
            data-settings-locale="fa"
            onClick={() => onLocaleChange('fa')}
            aria-pressed={locale === 'fa'}
            className={`min-h-[44px] rounded-lg text-sm font-medium transition-colors ${
              locale === 'fa'
                ? 'bg-[var(--edge-surface-elevated)] text-[var(--edge-gold)] border border-[var(--edge-border-gold)]'
                : 'text-[var(--edge-text-secondary)] hover:text-[var(--edge-text-primary)]'
            }`}
          >
            {t.account.languageFa}
          </button>
          <button
            type="button"
            data-settings-locale="en"
            onClick={() => onLocaleChange('en')}
            aria-pressed={locale === 'en'}
            className={`min-h-[44px] rounded-lg text-sm font-medium transition-colors ${
              locale === 'en'
                ? 'bg-[var(--edge-surface-elevated)] text-[var(--edge-gold)] border border-[var(--edge-border-gold)]'
                : 'text-[var(--edge-text-secondary)] hover:text-[var(--edge-text-primary)]'
            }`}
          >
            {t.account.languageEn}
          </button>
        </div>
      </SurfaceCard>

      {/* Terms, Privacy, About, Contact & Version */}
      <SurfaceCard variant="default" className="space-y-3">
        <div className="flex items-center gap-2">
          <Info className="w-4 h-4 text-[var(--edge-turquoise)]" aria-hidden="true" />
          <h2 className="text-sm font-semibold text-[var(--edge-text-primary)]">
            {t.account.legalTitle}
          </h2>
        </div>

        <div className="space-y-2.5 text-xs">
          <div className="rounded-xl bg-[var(--edge-surface-2)] border border-[var(--edge-border-subtle)] p-3.5 space-y-1">
            <h3 className="font-semibold text-[var(--edge-text-primary)]">
              {t.account.termsTitle}
            </h3>
            <p className="text-[var(--edge-text-secondary)] leading-relaxed">
              {t.account.termsBody}
            </p>
          </div>

          <div className="rounded-xl bg-[var(--edge-surface-2)] border border-[var(--edge-border-subtle)] p-3.5 space-y-1">
            <h3 className="font-semibold text-[var(--edge-text-primary)]">
              {t.account.privacyTitle}
            </h3>
            <p className="text-[var(--edge-text-secondary)] leading-relaxed">
              {t.account.privacyBody}
            </p>
          </div>

          <div className="rounded-xl bg-[var(--edge-surface-2)] border border-[var(--edge-border-subtle)] p-3.5 space-y-1">
            <h3 className="font-semibold text-[var(--edge-text-primary)]">
              {t.account.aboutTitle}
            </h3>
            <p className="text-[var(--edge-text-secondary)] leading-relaxed">
              {t.account.aboutBody}
            </p>
            <p className="text-[var(--edge-turquoise)] pt-1">
              {renderWithTelegramHandle(t.account.contactBody)}
            </p>
          </div>
        </div>

        <div className="flex items-center justify-between pt-2 border-t border-[var(--edge-border-subtle)] text-xs text-[var(--edge-text-muted)]">
          <span>{t.account.appVersionLabel}</span>
          <span dir="ltr" className="font-mono">
            {t.account.appVersionValue}
          </span>
        </div>
      </SurfaceCard>
    </div>
  );
}
