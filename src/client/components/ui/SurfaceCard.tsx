import type { HTMLAttributes, ReactNode } from 'react';

export type SurfaceVariant = 'default' | 'hero' | 'elevated' | 'accentGold' | 'accentTurquoise';

export interface SurfaceCardProps extends HTMLAttributes<HTMLDivElement> {
  variant?: SurfaceVariant;
  padded?: boolean;
  as?: 'section' | 'div' | 'article';
  children: ReactNode;
}

const VARIANT_CLASSES: Record<SurfaceVariant, string> = {
  default: 'bg-[#080E18] border border-white/[0.08]',
  hero: 'edge-hero-surface border border-[#D4AF37]/25',
  elevated: 'bg-[#0D1522] border border-white/[0.09]',
  accentGold: 'bg-[#0D1522] border border-[#D4AF37]/30',
  accentTurquoise: 'bg-[#0D1522] border border-[#20B2AA]/30',
};

/**
 * Single-elevation structural surface.
 * Uses subtle hairline borders and whitespace rather than nested cards or heavy shadows.
 */
export function SurfaceCard({
  variant = 'default',
  padded = true,
  as = 'section',
  className = '',
  children,
  ...rest
}: SurfaceCardProps) {
  const Tag = as;
  const paddingClass = padded ? 'p-4 sm:p-5' : '';
  return (
    <Tag
      className={`rounded-2xl ${VARIANT_CLASSES[variant]} ${paddingClass} ${className}`.trim()}
      {...rest}
    >
      {children}
    </Tag>
  );
}
