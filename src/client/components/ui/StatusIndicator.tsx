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
  neutral: { colorClass: 'text-[#9AA6BA]', Icon: Info },
  gold: { colorClass: 'text-[#F0D27A]', Icon: ShieldCheck },
  turquoise: { colorClass: 'text-[#55D6C8]', Icon: CheckCircle2 },
  verified: { colorClass: 'text-[#20B2AA]', Icon: CheckCircle2 },
  warning: { colorClass: 'text-[#EAB308]', Icon: Clock },
  danger: { colorClass: 'text-[#F87171]', Icon: AlertCircle },
  guest: { colorClass: 'text-[#9AA6BA]', Icon: Link2Off },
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
          <span className="text-[#475569]" aria-hidden="true">
            ·
          </span>
          <span className="text-[#9AA6BA] truncate">{detail}</span>
        </>
      ) : null}
    </div>
  );
}
