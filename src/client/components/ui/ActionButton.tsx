import { Loader2 } from 'lucide-react';
import type { ButtonHTMLAttributes, ReactNode } from 'react';

export type ActionButtonVariant = 'primary' | 'secondary' | 'turquoise' | 'danger' | 'ghost';
export type ActionButtonSize = 'md' | 'sm';

export interface ActionButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ActionButtonVariant;
  size?: ActionButtonSize;
  fullWidth?: boolean;
  loading?: boolean;
  leadingIcon?: ReactNode;
  trailingIcon?: ReactNode;
}

const VARIANT_STYLES: Record<ActionButtonVariant, string> = {
  primary:
    'bg-[var(--edge-gold-solid)] text-[var(--edge-gold-on-solid)] hover:brightness-105 border border-transparent font-semibold',
  secondary:
    'bg-[var(--edge-surface-elevated)] text-[var(--edge-text-primary)] hover:brightness-110 border border-[var(--edge-border-strong)] font-medium',
  turquoise:
    'bg-[#20B2AA]/15 text-[var(--edge-turquoise-light)] hover:bg-[#20B2AA]/25 border border-[var(--edge-border-turquoise)] font-medium',
  danger:
    'bg-[#EF4444]/12 text-[var(--edge-danger-text)] hover:bg-[#EF4444]/20 border border-[#EF4444]/35 font-medium',
  ghost:
    'bg-transparent text-[var(--edge-text-secondary)] hover:text-[var(--edge-text-primary)] hover:bg-[var(--edge-surface-2)] border border-transparent font-medium',
};

const SIZE_STYLES: Record<ActionButtonSize, string> = {
  md: 'min-h-[44px] px-4 py-2.5 text-sm rounded-xl',
  sm: 'min-h-[44px] px-3.5 py-2 text-xs rounded-xl',
};

/**
 * Ergonomic touch-first action button (`>= 44px` height, compositor-only press scale,
 * built-in loading lock, single-line label discipline).
 */
export function ActionButton({
  variant = 'primary',
  size = 'md',
  fullWidth = false,
  loading = false,
  disabled = false,
  leadingIcon,
  trailingIcon,
  type = 'button',
  className = '',
  children,
  ...rest
}: ActionButtonProps) {
  const isDisabled = disabled || loading;

  return (
    <button
      type={type}
      disabled={isDisabled}
      aria-busy={loading || undefined}
      className={[
        'inline-flex items-center justify-center gap-2 whitespace-nowrap select-none',
        'transition-[background-color,border-color,color,transform,opacity,filter] duration-150',
        'active:scale-[0.98] disabled:opacity-50 disabled:pointer-events-none',
        VARIANT_STYLES[variant],
        SIZE_STYLES[size],
        fullWidth ? 'w-full' : 'shrink-0',
        className,
      ]
        .filter(Boolean)
        .join(' ')}
      {...rest}
    >
      {loading ? (
        <Loader2 className="w-4 h-4 shrink-0 animate-spin" aria-hidden="true" />
      ) : leadingIcon ? (
        <span className="shrink-0 flex items-center" aria-hidden="true">
          {leadingIcon}
        </span>
      ) : null}
      <span className="truncate">{children}</span>
      {!loading && trailingIcon ? (
        <span className="shrink-0 flex items-center" aria-hidden="true">
          {trailingIcon}
        </span>
      ) : null}
    </button>
  );
}
