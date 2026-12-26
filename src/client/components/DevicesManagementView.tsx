import { KeyRound, Link2, ShieldAlert, Smartphone } from 'lucide-react';
import type { AuthSessionResponse } from '../../shared/types';
import { getShellDictionary } from '../i18n/dictionaries';
import { formatLocalizedDate, formatLocalizedNumber, type AppLocale } from '../i18n/locale';
import type { SecondaryRoute } from '../navigation/router';
import { maskFingerprint, type DerivedAccountSummary } from '../utils/accountData';
import { StateBlock, StatusIndicator, SurfaceCard } from './ui';

export interface DevicesManagementViewProps {
  locale: AppLocale;
  session: AuthSessionResponse | null;
  summary: DerivedAccountSummary;
  loading?: boolean;
  onRefreshData: () => Promise<void>;
  onPushRoute: (route: SecondaryRoute) => void;
}

export function DevicesManagementView({
  locale,
  session,
  summary,
  loading = false,
  onPushRoute,
}: DevicesManagementViewProps) {
  const t = getShellDictionary(locale);

  const quotaMax = Math.max(summary.deviceLimit, summary.activeDevicesCount);

  return (
    <div className="space-y-5">
      <div className="flex items-end justify-between gap-3">
        <div className="space-y-1">
          <h2 className="text-lg font-semibold text-[var(--edge-text-primary)]">
            {t.devices.title}
          </h2>
          <p className="text-sm text-[var(--edge-text-secondary)]">{t.devices.subtitle}</p>
        </div>

        {summary.boundDevices.length > 0 || quotaMax > 0 ? (
          <div className="text-end shrink-0">
            <div className="text-[11px] text-[var(--edge-text-secondary)]">
              {t.devices.slotsUsedLabel}
            </div>
            <div
              dir="ltr"
              className="text-sm font-mono font-semibold tabular-nums text-[var(--edge-turquoise)]"
            >
              {formatLocalizedNumber(summary.activeDevicesCount, locale)} /{' '}
              {formatLocalizedNumber(quotaMax, locale)}
            </div>
          </div>
        ) : null}
      </div>

      <SurfaceCard variant="accentTurquoise" className="flex items-start gap-2.5 text-xs leading-relaxed">
        <ShieldAlert
          className="w-4 h-4 text-[var(--edge-gold)] shrink-0 mt-0.5"
          aria-hidden="true"
        />
        <span className="text-[var(--edge-text-secondary)]">
          {locale === 'fa'
            ? 'تمام پلن‌ها محدود به یک دستگاه فعال هستند. جداسازی خودکار غیرفعال است و تعویض دستگاه صرفاً از طریق تیکت پشتیبانی انجام می‌شود.'
            : 'All plans are limited to 1 active device. Self-service unbinding is disabled; device replacement requires an official support ticket.'}
        </span>
      </SurfaceCard>

      {!session?.authenticated || summary.boundDevices.length === 0 ? (
        <StateBlock
          kind="empty"
          icon={<Smartphone className="w-5 h-5 text-[var(--edge-turquoise)]" />}
          title={t.devices.emptyTitle}
          description={
            loading ? t.common.loading : `${t.devices.emptyDescription} ${t.devices.pairNotice}`
          }
          actionLabel={t.devices.connectCta}
          actionVariant="primary"
          onAction={() => onPushRoute({ id: 'account_pairing' })}
        />
      ) : (
        <div className="space-y-3">
          {summary.boundDevices.map((device) => {
            const isActive = device.status === 'active';
            const displayModel = device.device_model ?? 'EDGE Android Device';

            return (
              <SurfaceCard
                key={device.id}
                variant={isActive ? 'default' : 'elevated'}
                className="space-y-3"
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="flex items-center gap-3 min-w-0">
                    <span
                      className="w-10 h-10 rounded-xl bg-[var(--edge-surface-2)] border border-[var(--edge-border-subtle)] flex items-center justify-center text-[var(--edge-turquoise)] shrink-0"
                      aria-hidden="true"
                    >
                      <Smartphone className="w-5 h-5" />
                    </span>
                    <div className="min-w-0 space-y-0.5">
                      <h3 className="text-sm font-semibold text-[var(--edge-text-primary)] truncate">
                        {displayModel}
                      </h3>
                      <div
                        dir="ltr"
                        className="text-xs font-mono text-[var(--edge-text-secondary)] truncate"
                      >
                        {maskFingerprint(device.device_fingerprint)}
                      </div>
                    </div>
                  </div>

                  <StatusIndicator
                    tone={isActive ? 'turquoise' : 'neutral'}
                    label={isActive ? t.devices.activeStatus : t.devices.inactiveStatus}
                  />
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 pt-2.5 border-t border-[var(--edge-border-subtle)] text-xs">
                  <div>
                    <div className="text-[var(--edge-text-muted)]">{t.devices.lastSeenLabel}</div>
                    <div className="text-[var(--edge-text-primary)] tabular-nums mt-0.5">
                      {formatLocalizedDate(device.last_seen_at, locale)}
                    </div>
                  </div>
                  <div>
                    <div className="text-[var(--edge-text-muted)]">{t.devices.androidLabel}</div>
                    <div dir="ltr" className="font-mono text-[var(--edge-text-primary)] mt-0.5">
                      {device.android_version ?? '—'}
                    </div>
                  </div>
                  <div>
                    <div className="text-[var(--edge-text-muted)]">
                      {t.devices.appVersionLabel}
                    </div>
                    <div dir="ltr" className="font-mono text-[var(--edge-text-primary)] mt-0.5">
                      {device.app_version ?? '—'}
                    </div>
                  </div>
                </div>

                {isActive ? (
                  <div className="flex items-center justify-between gap-3 pt-1">
                    <span className="inline-flex items-center gap-1.5 text-[11px] text-[var(--edge-text-muted)]">
                      <KeyRound className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                      <span dir="ltr" className="font-mono">
                        {device.licenseKey.slice(0, 12)}...
                      </span>
                    </span>

                    <button
                      type="button"
                      onClick={() => onPushRoute({ id: 'ticket_create' })}
                      className="text-[11px] font-medium text-[var(--edge-gold)] hover:underline whitespace-nowrap shrink-0"
                    >
                      {locale === 'fa' ? 'درخواست تعویض از پشتیبانی' : 'Request via Support'}
                    </button>
                  </div>
                ) : null}
              </SurfaceCard>
            );
          })}

          <div className="flex items-center justify-between gap-3 px-1 text-xs text-[var(--edge-text-muted)]">
            <span>{t.devices.currentDeviceNote}</span>
            <button
              type="button"
              onClick={() => onPushRoute({ id: 'account_pairing' })}
              className="inline-flex items-center gap-1 text-[var(--edge-gold)] hover:underline whitespace-nowrap shrink-0"
            >
              <Link2 className="w-3.5 h-3.5" aria-hidden="true" />
              <span>{t.devices.connectCta}</span>
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
