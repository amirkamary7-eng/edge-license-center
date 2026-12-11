import { ChevronRight, Headphones, Info, Paperclip, Plus, Send } from 'lucide-react';
import { useState } from 'react';
import type {
  AuthSessionResponse,
  OrderRecord,
  SupportTicketRecord,
  TicketPriority,
  TicketStatus,
} from '../../shared/types';
import { apiClient } from '../api';
import { getShellDictionary } from '../i18n/dictionaries';
import { formatLocalizedDate, type AppLocale } from '../i18n/locale';
import { triggerHaptic } from '../telegram/webAppBridge';
import { ActionButton, StateBlock, StatusIndicator, SurfaceCard } from './ui';

export interface SupportCenterViewProps {
  locale: AppLocale;
  session: AuthSessionResponse | null;
  tickets: SupportTicketRecord[];
  orders: OrderRecord[];
  initialMode?: 'list' | 'create' | 'detail';
  initialTicketCode?: string;
  onRefreshData: () => Promise<void>;
}

type TicketCategory = 'subscription' | 'payment' | 'devices' | 'technical' | 'other';

function statusTone(status: TicketStatus) {
  switch (status) {
    case 'open':
      return 'gold' as const;
    case 'in_progress':
      return 'warning' as const;
    case 'resolved':
      return 'turquoise' as const;
    case 'closed':
      return 'neutral' as const;
  }
}

export function SupportCenterView({
  locale,
  session,
  tickets,
  orders,
  initialMode = 'list',
  initialTicketCode,
  onRefreshData,
}: SupportCenterViewProps) {
  const t = getShellDictionary(locale);
  const [mode, setMode] = useState<'list' | 'create' | 'detail'>(initialMode);
  const [selectedTicketCode, setSelectedTicketCode] = useState<string | null>(
    initialTicketCode ?? null
  );

  // Create Ticket Form state
  const [category, setCategory] = useState<TicketCategory>('subscription');
  const [priority, setPriority] = useState<TicketPriority>('normal');
  const [orderId, setOrderId] = useState<string>('');
  const [subject, setSubject] = useState('');
  const [message, setMessage] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [feedback, setFeedback] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);

  const selectedTicket =
    tickets.find((item) => item.ticket_code === selectedTicketCode) ?? null;

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    setFeedback(null);
    if (!session?.authenticated) {
      setFeedback({ kind: 'err', text: t.support.authRequiredText });
      return;
    }

    const cleanSubject = subject.trim();
    const cleanMessage = message.trim();
    if (!cleanSubject || !cleanMessage) return;

    const categoryPrefix = t.support.categories[category];
    const formattedSubject = `[${categoryPrefix}] ${cleanSubject}`;

    setSubmitting(true);
    try {
      const res = await apiClient.createTicket({
        subject: formattedSubject,
        message: cleanMessage,
        priority,
        orderId: orderId ? Number(orderId) : undefined,
      });
      setSubject('');
      setMessage('');
      setOrderId('');
      await onRefreshData();
      setSelectedTicketCode(res.ticket.ticket_code);
      setMode('detail');
      setFeedback({
        kind: 'ok',
        text: `${t.support.submitSuccess} (${res.ticket.ticket_code})`,
      });
      triggerHaptic('success');
    } catch (err) {
      setFeedback({ kind: 'err', text: (err as Error).message });
      triggerHaptic('error');
    } finally {
      setSubmitting(false);
    }
  };

  if (mode === 'detail' && selectedTicket) {
    return (
      <div className="space-y-4">
        <div className="flex items-center justify-between gap-3">
          <button
            type="button"
            onClick={() => setMode('list')}
            className="text-xs font-medium text-[var(--edge-gold)] hover:underline"
          >
            {t.secondaryShells.backToPrevious}
          </button>
          <StatusIndicator
            tone={statusTone(selectedTicket.status)}
            label={t.support.statuses[selectedTicket.status]}
            detail={selectedTicket.ticket_code}
          />
        </div>

        <SurfaceCard variant="hero" className="space-y-3">
          <div className="space-y-1">
            <h2 className="text-base font-semibold text-[var(--edge-text-primary)]">
              {selectedTicket.subject}
            </h2>
            <p className="text-xs text-[var(--edge-text-secondary)] tabular-nums">
              {t.support.priorityLabel}: {t.support.priorities[selectedTicket.priority]} ·{' '}
              {formatLocalizedDate(selectedTicket.created_at, locale)}
            </p>
          </div>
        </SurfaceCard>

        {/* Conversation Timeline (Strictly Real Message + Admin Reply) */}
        <div className="space-y-3" data-testid="ticket-timeline">
          <SurfaceCard variant="default" className="space-y-2">
            <div className="flex items-center justify-between text-xs text-[var(--edge-text-secondary)]">
              <span className="font-semibold text-[var(--edge-text-primary)]">
                {t.support.initialMessageHeading}
              </span>
              <span className="tabular-nums">
                {formatLocalizedDate(selectedTicket.created_at, locale)}
              </span>
            </div>
            <p className="text-sm text-[var(--edge-text-primary)] leading-relaxed whitespace-pre-wrap">
              {selectedTicket.message}
            </p>
          </SurfaceCard>

          {selectedTicket.admin_reply ? (
            <SurfaceCard variant="accentTurquoise" className="space-y-2">
              <div className="flex items-center justify-between text-xs">
                <span className="font-semibold text-[var(--edge-turquoise)]">
                  {t.support.adminReplyHeading}
                </span>
                <span className="text-[var(--edge-text-secondary)] tabular-nums">
                  {formatLocalizedDate(selectedTicket.updated_at, locale)}
                </span>
              </div>
              <p className="text-sm text-[var(--edge-text-primary)] leading-relaxed whitespace-pre-wrap">
                {selectedTicket.admin_reply}
              </p>
            </SurfaceCard>
          ) : (
            <SurfaceCard variant="elevated" className="text-xs text-[var(--edge-text-secondary)]">
              {t.support.awaitingReplyText}
            </SurfaceCard>
          )}

          {/* Truthful notice for unavailable multi-turn reply / reopen endpoints */}
          <div className="flex items-start gap-2 rounded-xl bg-[var(--edge-surface-2)] border border-[var(--edge-border-subtle)] px-3.5 py-2.5 text-xs text-[var(--edge-text-secondary)]">
            <Info className="w-4 h-4 text-[var(--edge-text-muted)] shrink-0 mt-0.5" aria-hidden="true" />
            <span>{t.support.followUpUnavailable}</span>
          </div>
        </div>
      </div>
    );
  }

  if (mode === 'create') {
    return (
      <div className="space-y-4">
        <div className="flex items-center justify-between gap-3">
          <h2 className="text-lg font-semibold text-[var(--edge-text-primary)]">
            {t.routes.ticketCreate}
          </h2>
          <button
            type="button"
            onClick={() => setMode('list')}
            className="text-xs font-medium text-[var(--edge-text-secondary)] hover:text-[var(--edge-text-primary)]"
          >
            {t.common.cancel}
          </button>
        </div>

        <SurfaceCard variant="default">
          <form onSubmit={handleSubmit} className="space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
              <div className="space-y-1.5">
                <label
                  htmlFor="ticketCategory"
                  className="block text-xs font-medium text-[var(--edge-text-primary)]"
                >
                  {t.support.categoryLabel}
                </label>
                <select
                  id="ticketCategory"
                  value={category}
                  onChange={(e) => setCategory(e.target.value as TicketCategory)}
                  className="w-full min-h-[44px] px-3 rounded-xl bg-[var(--edge-bg-canvas)] border border-[var(--edge-border-strong)] text-xs text-[var(--edge-text-primary)]"
                >
                  {(Object.keys(t.support.categories) as TicketCategory[]).map((key) => (
                    <option key={key} value={key}>
                      {t.support.categories[key]}
                    </option>
                  ))}
                </select>
                <p className="text-[11px] text-[var(--edge-text-muted)]">
                  {t.support.categoryNote}
                </p>
              </div>

              <div className="space-y-1.5">
                <label
                  htmlFor="ticketPriority"
                  className="block text-xs font-medium text-[var(--edge-text-primary)]"
                >
                  {t.support.priorityLabel}
                </label>
                <select
                  id="ticketPriority"
                  value={priority}
                  onChange={(e) => setPriority(e.target.value as TicketPriority)}
                  className="w-full min-h-[44px] px-3 rounded-xl bg-[var(--edge-bg-canvas)] border border-[var(--edge-border-strong)] text-xs text-[var(--edge-text-primary)]"
                >
                  {(['low', 'normal', 'high', 'urgent'] as TicketPriority[]).map((key) => (
                    <option key={key} value={key}>
                      {t.support.priorities[key]}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {orders.length > 0 ? (
              <div className="space-y-1.5">
                <label
                  htmlFor="ticketOrder"
                  className="block text-xs font-medium text-[var(--edge-text-primary)]"
                >
                  {t.support.relatedOrderLabel}
                </label>
                <select
                  id="ticketOrder"
                  value={orderId}
                  onChange={(e) => setOrderId(e.target.value)}
                  className="w-full min-h-[44px] px-3 rounded-xl bg-[var(--edge-bg-canvas)] border border-[var(--edge-border-strong)] text-xs text-[var(--edge-text-primary)]"
                >
                  <option value="">{t.support.noOrderOption}</option>
                  {orders.map((order) => (
                    <option key={order.id} value={String(order.id)}>
                      {order.order_code} · ${order.expected_amount_usd} USDC ({order.status})
                    </option>
                  ))}
                </select>
              </div>
            ) : null}

            <div className="space-y-1.5">
              <label
                htmlFor="ticketSubject"
                className="block text-xs font-medium text-[var(--edge-text-primary)]"
              >
                {t.support.subjectLabel}
              </label>
              <input
                id="ticketSubject"
                type="text"
                required
                minLength={3}
                maxLength={140}
                value={subject}
                onChange={(e) => setSubject(e.target.value)}
                placeholder={t.support.subjectPlaceholder}
                className="w-full min-h-[44px] px-3.5 py-2 rounded-xl bg-[var(--edge-bg-canvas)] border border-[var(--edge-border-strong)] focus:border-[var(--edge-gold-solid)] focus:outline-none text-xs text-[var(--edge-text-primary)]"
              />
            </div>

            <div className="space-y-1.5">
              <label
                htmlFor="ticketMessage"
                className="block text-xs font-medium text-[var(--edge-text-primary)]"
              >
                {t.support.messageLabel}
              </label>
              <textarea
                id="ticketMessage"
                required
                minLength={5}
                maxLength={4000}
                rows={4}
                value={message}
                onChange={(e) => setMessage(e.target.value)}
                placeholder={t.support.messagePlaceholder}
                className="w-full px-3.5 py-2.5 rounded-xl bg-[var(--edge-bg-canvas)] border border-[var(--edge-border-strong)] focus:border-[var(--edge-gold-solid)] focus:outline-none text-xs text-[var(--edge-text-primary)]"
              />
            </div>

            {/* Truthful Unavailable Attachments Box */}
            <div
              aria-disabled="true"
              className="rounded-xl border border-dashed border-[var(--edge-border-strong)] bg-[var(--edge-surface-2)]/60 px-3.5 py-3 flex items-center gap-2.5 text-xs text-[var(--edge-text-muted)]"
            >
              <Paperclip className="w-4 h-4 shrink-0" aria-hidden="true" />
              <span>
                {t.support.attachmentsLabel}: {t.support.attachmentsUnavailable}
              </span>
            </div>

            {feedback ? (
              <p
                role="alert"
                className={`text-xs ${
                  feedback.kind === 'ok'
                    ? 'text-[var(--edge-turquoise)]'
                    : 'text-[var(--edge-danger-text)]'
                }`}
              >
                {feedback.text}
              </p>
            ) : null}

            <ActionButton
              type="submit"
              variant="primary"
              fullWidth
              loading={submitting}
              leadingIcon={<Send className="w-4 h-4" />}
            >
              {submitting ? t.support.submitting : t.support.submitCta}
            </ActionButton>
          </form>
        </SurfaceCard>
      </div>
    );
  }

  const hasTickets = Boolean(session?.authenticated && tickets.length > 0);

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="space-y-1">
          <h2 className="text-lg font-semibold text-[var(--edge-text-primary)]">
            {t.support.title}
          </h2>
          <p className="text-sm text-[var(--edge-text-secondary)]">{t.support.subtitle}</p>
        </div>

        {hasTickets ? (
          <ActionButton
            variant="primary"
            size="sm"
            data-testid="support-header-new-btn"
            leadingIcon={<Plus className="w-4 h-4" />}
            onClick={() => {
              setFeedback(null);
              setMode('create');
            }}
          >
            {t.support.newRequestCta}
          </ActionButton>
        ) : null}
      </div>

      {!hasTickets ? (
        <StateBlock
          kind="empty"
          icon={<Headphones className="w-5 h-5 text-[var(--edge-gold)]" />}
          title={t.support.emptyTitle}
          description={t.support.emptyDescription}
          actionLabel={t.support.newRequestCta}
          actionVariant="primary"
          onAction={() => {
            setFeedback(null);
            setMode('create');
          }}
        />
      ) : (
        <div className="space-y-3" data-testid="support-ticket-list">
          {tickets.map((ticket) => (
            <button
              key={ticket.id}
              type="button"
              onClick={() => {
                setSelectedTicketCode(ticket.ticket_code);
                setMode('detail');
              }}
              className="w-full text-start rounded-2xl bg-[var(--edge-surface-1)] border border-[var(--edge-border-subtle)] hover:border-[var(--edge-border-gold)] p-4 transition-colors space-y-2"
            >
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0 space-y-0.5">
                  <div className="text-sm font-semibold text-[var(--edge-text-primary)] truncate">
                    {ticket.subject}
                  </div>
                  <div className="text-xs font-mono text-[var(--edge-text-muted)]" dir="ltr">
                    {ticket.ticket_code}
                  </div>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <StatusIndicator
                    tone={statusTone(ticket.status)}
                    label={t.support.statuses[ticket.status]}
                  />
                  <ChevronRight
                    className="w-4 h-4 text-[var(--edge-text-muted)] rtl:rotate-180"
                    aria-hidden="true"
                  />
                </div>
              </div>

              <p className="text-xs text-[var(--edge-text-secondary)] line-clamp-2">
                {ticket.admin_reply ? ticket.admin_reply : ticket.message}
              </p>

              <div className="text-[11px] text-[var(--edge-text-muted)] tabular-nums">
                {formatLocalizedDate(ticket.updated_at || ticket.created_at, locale)}
              </div>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
