import { ChevronRight, Shield } from 'lucide-react';
import { shellDictionaries } from '../../i18n/dictionaries';
import type { AppLocale } from '../../i18n/locale';
import { SurfaceCard } from '../ui';

export interface LanguageOnboardingViewProps {
  onSelectLocale: (locale: AppLocale) => void;
  browserDevNotice?: string | null;
}

/**
 * First-Launch Language Selection Screen (Phase 1.8.3.1).
 * Explicitly prompts the user to choose between English (LTR) and فارسی (RTL)
 * when no valid persisted locale exists.
 */
export function LanguageOnboardingView({
  onSelectLocale,
  browserDevNotice,
}: LanguageOnboardingViewProps) {
  const en = shellDictionaries.en;
  const fa = shellDictionaries.fa;

  return (
    <div
      data-testid="language-onboarding"
      className="edge-viewport edge-safe-bottom-bar bg-[#F5F7FB] dark:bg-[#03060B] text-[var(--edge-text-primary)] flex flex-col"
    >
      {browserDevNotice ? (
        <div
          role="note"
          className="bg-[var(--edge-surface-2)] border-b border-[var(--edge-border-subtle)] text-[var(--edge-text-secondary)] text-xs"
        >
          <div className="w-full max-w-[1040px] mx-auto px-4 sm:px-6 py-2">
            <span className="truncate block">{browserDevNotice}</span>
          </div>
        </div>
      ) : null}

      <main className="flex-1 w-full max-w-md mx-auto px-5 py-10 flex flex-col justify-center">
        <div className="edge-view-transition space-y-6">
          {/* Brand Lockup */}
          <div className="flex flex-col items-center text-center space-y-3">
            <span
              className="w-12 h-12 rounded-2xl bg-[var(--edge-surface-2)] border border-[var(--edge-border-gold)] flex items-center justify-center"
              aria-hidden="true"
            >
              <Shield className="w-6 h-6 text-[var(--edge-gold)]" />
            </span>
            <div dir="ltr" className="text-sm font-semibold tracking-[0.08em] text-[var(--edge-gold)]">
              {en.brand.name}
            </div>
          </div>

          {/* Bilingual Prompt Card */}
          <SurfaceCard variant="hero" className="space-y-5 p-5 sm:p-6">
            <div className="space-y-3 text-center">
              <div dir="ltr" className="space-y-1">
                <h1 className="text-lg font-semibold text-[var(--edge-text-primary)] text-balance">
                  {en.onboarding.heading}
                </h1>
                <p className="text-xs text-[var(--edge-text-secondary)] leading-relaxed">
                  {en.onboarding.subtitle}
                </p>
              </div>

              <div className="h-px bg-[var(--edge-border-subtle)]" aria-hidden="true" />

              <div dir="rtl" className="space-y-1">
                <p className="text-lg font-semibold text-[var(--edge-text-primary)] text-balance">
                  {fa.onboarding.heading}
                </p>
                <p className="text-xs text-[var(--edge-text-secondary)] leading-relaxed">
                  {fa.onboarding.subtitle}
                </p>
              </div>
            </div>

            {/* Two Clear Language Options */}
            <div
              role="group"
              aria-label="Language selection / انتخاب زبان"
              className="space-y-3 pt-1"
            >
              <button
                type="button"
                dir="ltr"
                data-locale-option="en"
                onClick={() => onSelectLocale('en')}
                className="w-full min-h-[60px] px-4 py-3.5 rounded-2xl bg-[var(--edge-surface-2)] hover:bg-[var(--edge-surface-elevated)] border border-[var(--edge-border-strong)] hover:border-[var(--edge-border-gold)] flex items-center justify-between gap-3 text-start transition-[background-color,border-color,transform] duration-150 active:scale-[0.98]"
              >
                <div className="min-w-0">
                  <div className="text-base font-semibold text-[var(--edge-text-primary)]">
                    {en.onboarding.optionLabel}
                  </div>
                  <div className="text-xs text-[var(--edge-text-secondary)] mt-0.5">
                    {en.onboarding.optionHint}
                  </div>
                </div>
                <ChevronRight className="w-5 h-5 text-[var(--edge-gold)] shrink-0" aria-hidden="true" />
              </button>

              <button
                type="button"
                dir="rtl"
                data-locale-option="fa"
                onClick={() => onSelectLocale('fa')}
                className="w-full min-h-[60px] px-4 py-3.5 rounded-2xl bg-[var(--edge-surface-2)] hover:bg-[var(--edge-surface-elevated)] border border-[var(--edge-border-strong)] hover:border-[var(--edge-border-gold)] flex items-center justify-between gap-3 text-start transition-[background-color,border-color,transform] duration-150 active:scale-[0.98]"
              >
                <div className="min-w-0">
                  <div className="text-base font-semibold text-[var(--edge-text-primary)]">
                    {fa.onboarding.optionLabel}
                  </div>
                  <div className="text-xs text-[var(--edge-text-secondary)] mt-0.5">
                    {fa.onboarding.optionHint}
                  </div>
                </div>
                <ChevronRight
                  className="w-5 h-5 text-[var(--edge-gold)] shrink-0 rotate-180"
                  aria-hidden="true"
                />
              </button>
            </div>
          </SurfaceCard>

          {/* Bilingual Footer Note */}
          <div className="space-y-1 text-center text-xs text-[var(--edge-text-muted)]">
            <p dir="ltr">{en.onboarding.footnote}</p>
            <p dir="rtl">{fa.onboarding.footnote}</p>
          </div>
        </div>
      </main>
    </div>
  );
}
