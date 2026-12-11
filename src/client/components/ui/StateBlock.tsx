import { AlertTriangle, Inbox, Lock, WifiOff } from 'lucide-react';
import type { ReactNode } from 'react';
import { ActionButton, type ActionButtonVariant } from './ActionButton';
import { SurfaceCard } from './SurfaceCard';

export type StateBlockKind = 'empty' | 'error' | 'offline' | 'unauthorized';

export interface StateBlockProps {
  kind: StateBlockKind;
  title: string;
  description: string;
  actionLabel?: string;
  onAction?: () => void;
  actionVariant?: ActionButtonVariant;
  actionLoading?: boolean;
  secondaryAction?: ReactNode;
  icon?: ReactNode;
  className?: string;
}

const KIND_META: Record<
  StateBlockKind,
  { Icon: typeof Inbox; iconColor: string; ringBg: string }
> = {
  empty: {
    Icon: Inbox,
    iconColor: 'text-[#9AA6BA]',
    ringBg: 'bg-white/[0.04] border-white/[0.08]',
  },
  error: {
    Icon: AlertTriangle,
    iconColor: 'text-[#F87171]',
    ringBg: 'bg-[#EF4444]/10 border-[#EF4444]/25',
  },
  offline: {
    Icon: WifiOff,
    iconColor: 'text-[#EAB308]',
    ringBg: 'bg-[#EAB308]/10 border-[#EAB308]/25',
  },
  unauthorized: {
    Icon: Lock,
    iconColor: 'text-[#F0D27A]',
    ringBg: 'bg-[#D4AF37]/10 border-[#D4AF37]/25',
  },
};

/**
 * Unified Empty, Error, Offline, and Unauthorized state presentation.
 * Guarantees no blank screens or cryptic developer stack traces.
 */
export function StateBlock({
  kind,
  title,
  description,
  actionLabel,
  onAction,
  actionVariant = 'secondary',
  actionLoading = false,
  secondaryAction,
  icon,
  className = '',
}: StateBlockProps) {
  const { Icon, iconColor, ringBg } = KIND_META[kind];

  return (
    <SurfaceCard
      variant="default"
      role={kind === 'error' || kind === 'offline' ? 'alert' : 'status'}
      className={`text-center py-8 px-5 ${className}`.trim()}
    >
      <div className="mx-auto max-w-sm flex flex-col items-center gap-3.5">
        <div
          className={`w-11 h-11 rounded-2xl border flex items-center justify-center ${ringBg}`}
          aria-hidden="true"
        >
          {icon ?? <Icon className={`w-5 h-5 ${iconColor}`} />}
        </div>

        <div className="space-y-1.5">
          <h2 className="text-base font-semibold text-[#F3F5F8] text-balance">{title}</h2>
          <p className="text-sm text-[#9AA6BA] leading-relaxed">{description}</p>
        </div>

        {actionLabel && onAction ? (
          <div className="pt-1 flex flex-wrap items-center justify-center gap-2.5 w-full">
            <ActionButton
              variant={actionVariant}
              loading={actionLoading}
              onClick={onAction}
            >
              {actionLabel}
            </ActionButton>
            {secondaryAction}
          </div>
        ) : secondaryAction ? (
          <div className="pt-1">{secondaryAction}</div>
        ) : null}
      </div>
    </SurfaceCard>
  );
}
