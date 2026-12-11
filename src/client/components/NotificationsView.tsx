import { Bell, CheckCheck, CreditCard, Headphones, Info, ShieldCheck, Smartphone } from 'lucide-react';
import { useMemo, useState } from 'react';
import type { AuthSessionResponse, NotificationRecord } from '../../shared/types';
import { getShellDictionary } from '../i18n/dictionaries';
import { formatLocalizedDate, formatLocalizedNumber, type AppLocale } from '../i18n/locale';
import type { PrimaryTab, SecondaryRoute } from '../navigation/router';
import {
  categorizeNotification,
  isNotificationUnread,
  type NotificationCategory,
} from '../utils/accountData';
import { ActionButton, StateBlock, SurfaceCard } from './ui';

export interface NotificationsViewProps {
  locale: AppLocale;
  session: AuthSessionResponse | null;
  notifications: NotificationRecord[];
  acknowledgedIds: readonly number[];
  loading?: boolean;
  error?: boolean;
  onAcknowledgeOne: (id: number) => void;
  onAcknowledgeAll: (ids: number[]) => void;
  onRetry?: () => void;
  onSelectTab: (tab: PrimaryTab) => void;
  onPushRoute: (route: SecondaryRoute) => void;
}

const CATEGORY_ICON: Record<Exclude<NotificationCategory, 'all'>, typeof Bell> = {
  subscription: CreditCard,
  payment: CreditCard,
  device: Smartphone,
  support: Headphones,
  system: ShieldCheck,
};

export function NotificationsView({
  locale,
  session,
  notifications,
  acknowledgedIds,
  loading = false,
  error = false,
  onAcknowledgeOne,
  onAcknowledgeAll,
  onRetry,
  onSelectTab,
  onPushRoute,
}: NotificationsViewProps) {
  const t = getShellDictionary(locale);
  const [category, setCategory] = useState<NotificationCategory>('all');

  const categories: Array<{ id: NotificationCategory; label: string }> = [
    { id: 'all', label: t.notifications.allTab },
    { id: 'subscription', label: t.notifications.subscriptionTab },
    { id: 'payment', label: t.notifications.paymentTab },
    { id: 'device', label: t.notifications.deviceTab },
    { id: 'support', label: t.notifications.supportTab },
    { id: 'system', label: t.notifications.systemTab },
  ];

  const filtered = useMemo(() => {
    if (category === 'all') return notifications;
    return notifications.filter((item) => categorizeNotification(item) === category);
  }, [notifications, category]);

  const unreadIds = useMemo(
    () =>
      notifications
        .filter((item) => isNotificationUnread(item, acknowledgedIds))
        .map((item) => item.id),
    [notifications, acknowledgedIds]
  );

  const handleOpenRelated = (cat: Exclude<NotificationCategory, 'all'>) => {
    switch (cat) {
      case 'subscription':
        onSelectTab('subscription');
        return;
      case 'payment':
        onPushRoute({ id: 'orders' });
        return;
      case 'device':
        onSelectTab('devices');
        return;
      case 'support':
        onSelectTab('support');
        return;
      case 'system':
        onSelectTab('home');
        return;
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="space-y-1">
          <h2 className="text-lg font-semibold text-[var(--edge-text-primary)]">
            {t.notifications.title}
          </h2>
          <p className="text-sm text-[var(--edge-text-secondary)]">
            {t.notifications.subtitle}
          </p>
        </div>

        {unreadIds.length > 0 ? (
          <ActionButton
            variant="secondary"
            size="sm"
            leadingIcon={<CheckCheck className="w-4 h-4" />}
            onClick={() => onAcknowledgeAll(unreadIds)}
          >
            {t.notifications.markAllReadLocal}
          </ActionButton>
        ) : null}
      </div>

      {/* Category Filter Strip with RTL/LTR horizontal scroll affordance */}
      <div className="relative">
        <div
          data-testid="notification-filter-strip"
          className="flex items-center gap-1.5 overflow-x-auto edge-no-scrollbar pb-1 pe-8"
        >
          {categories.map((cat) => {
            const isActive = category === cat.id;
            return (
              <button
                key={cat.id}
                type="button"
                data-filter-category={cat.id}
                onClick={() => setCategory(cat.id)}
                aria-pressed={isActive}
                className={`min-h-[36px] px-3 rounded-xl text-xs font-medium whitespace-nowrap shrink-0 transition-colors border ${
                  isActive
                    ? 'bg-[#D4AF37]/15 border-[var(--edge-border-gold)] text-[var(--edge-gold)]'
                    : 'bg-[var(--edge-surface-1)] border-[var(--edge-border-subtle)] text-[var(--edge-text-secondary)] hover:text-[var(--edge-text-primary)]'
                }`}
              >
                {cat.label}
              </button>
            );
          })}
        </div>
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-y-0 end-0 w-8 bg-gradient-to-l from-[var(--edge-bg-canvas)] to-transparent rtl:bg-gradient-to-r"
        />
      </div>

      {notifications.length > 0 ? (
        <div className="flex items-start gap-2 rounded-xl bg-[var(--edge-surface-2)] border border-[var(--edge-border-subtle)] px-3.5 py-2.5 text-xs text-[var(--edge-text-secondary)]">
          <Info className="w-4 h-4 text-[var(--edge-text-muted)] shrink-0 mt-0.5" aria-hidden="true" />
          <span>{t.notifications.localReadNotice}</span>
        </div>
      ) : null}

      {error ? (
        <StateBlock
          kind="error"
          title={t.common.errorTitle}
          description={t.common.errorDescription}
          actionLabel={onRetry ? t.common.retry : undefined}
          onAction={onRetry}
        />
      ) : !session?.authenticated || filtered.length === 0 ? (
        <StateBlock
          kind="empty"
          icon={<Bell className="w-5 h-5 text-[var(--edge-gold)]" />}
          title={t.notifications.emptyTitle}
          description={loading ? t.common.loading : t.notifications.emptyDescription}
        />
      ) : (
        <div className="space-y-3" data-testid="notifications-list">
          {filtered.map((item) => {
            const cat = categorizeNotification(item);
            const Icon = CATEGORY_ICON[cat];
            const unread = isNotificationUnread(item, acknowledgedIds);

            return (
              <SurfaceCard
                key={item.id}
                variant={unread ? 'accentGold' : 'default'}
                className="space-y-2.5"
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="flex items-start gap-3 min-w-0">
                    <span
                      className="w-9 h-9 rounded-xl bg-[var(--edge-surface-2)] border border-[var(--edge-border-subtle)] flex items-center justify-center text-[var(--edge-gold)] shrink-0 mt-0.5"
                      aria-hidden="true"
                    >
                      <Icon className="w-4 h-4" />
                    </span>
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <h3 className="text-sm font-semibold text-[var(--edge-text-primary)]">
                          {item.title}
                        </h3>
                        {unread ? (
                          <span className="text-[11px] font-semibold text-[var(--edge-gold)]">
                            · {t.notifications.unreadBadge}
                          </span>
                        ) : null}
                      </div>
                      <p className="text-xs text-[var(--edge-text-secondary)] leading-relaxed">
                        {item.body}
                      </p>
                    </div>
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-[var(--edge-border-subtle)] text-xs">
                  <span className="text-[var(--edge-text-muted)] tabular-nums">
                    {formatLocalizedDate(item.sent_at || item.created_at, locale)}
                    {item.attempts > 1 ? (
                      <> · #{formatLocalizedNumber(item.attempts, locale)}</>
                    ) : null}
                  </span>

                  <div className="flex items-center gap-3">
                    {unread ? (
                      <button
                        type="button"
                        onClick={() => onAcknowledgeOne(item.id)}
                        className="text-[var(--edge-text-secondary)] hover:text-[var(--edge-text-primary)] font-medium"
                      >
                        {t.notifications.markReadLocal}
                      </button>
                    ) : null}
                    <button
                      type="button"
                      onClick={() => handleOpenRelated(cat)}
                      className="text-[var(--edge-gold)] hover:underline font-medium"
                    >
                      {t.notifications.openAction}
                    </button>
                  </div>
                </div>
              </SurfaceCard>
            );
          })}
        </div>
      )}
    </div>
  );
}
