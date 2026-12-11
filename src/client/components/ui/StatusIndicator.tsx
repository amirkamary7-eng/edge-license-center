import {
  AlertCircle,
  CheckCircle2,
  Clock,
  Info,
  Link2Off,
  Lock,
  ShieldCheck,
} from 'lucide-react';

export type StatusTone =
  | 'neutral'
  | 'gold'
  | 'turquoise'
  | 'warning'
  | 'danger'
  | 'guest'
  | 'verified';

export interface StatusIndicatorProps {
  tone: StatusTone;
  label: string;
  detail?: string;
  className?: string;
}

const TONE_CONFIG: Record<
  StatusTone,
  { colorClass: string; Icon: typeof Info }
> = {
  neutral: { colorClass: 'text-[var(--edge-text-secondary)]', Icon: Info },
  gold: { colorClass: 'text-[var(--edge-gold-light)]', Icon: ShieldCheck },
  turquoise: { colorClass: 'text-[var(--edge-turquoise-light)]', Icon: CheckCircle2 },
  verified: { colorClass: 'text-[var(--edge-turquoise)]', Icon: CheckCircle2 },
  warning: { colorClass: 'text-[var(--edge-warning)]', Icon: Clock },
  danger: { colorClass: 'text-[var(--edge-danger-text)]', Icon: AlertCircle },
  guest: { colorClass: 'text-[var(--edge-text-secondary)]', Icon: Link2Off },
};

/**
 * Unboxed, zero-pill semantic status indicator.
 * Always pairs an explicit icon + color + human label (never color alone, never pulsing dots).
 */
export function StatusIndicator({
  tone,
  label,
  detail,
  className = '',
}: StatusIndicatorProps) {
  const { colorClass, Icon } = TONE_CONFIG[tone];
  const ResolvedIcon = tone === 'danger' ? Lock : Icon;

  return (
    <div
      className={`inline-flex items-center gap-2 text-xs font-medium leading-tight ${className}`.trim()}
    >
      <ResolvedIcon className={`w-3.5 h-3.5 shrink-0 ${colorClass}`} aria-hidden="true" />
      <span className={`${colorClass} whitespace-nowrap`}>{label}</span>
      {detail ? (
        <>
          <span className="text-[var(--edge-text-muted)]" aria-hidden="true">
            ·
          </span>
          <span className="text-[var(--edge-text-secondary)] truncate">{detail}</span>
        </>
      ) : null}
    </div>
  );
}
