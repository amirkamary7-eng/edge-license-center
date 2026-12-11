import type { HTMLAttributes, ReactNode } from 'react';

export type SurfaceVariant = 'default' | 'hero' | 'elevated' | 'accentGold' | 'accentTurquoise';

export interface SurfaceCardProps extends HTMLAttributes<HTMLDivElement> {
  variant?: SurfaceVariant;
  padded?: boolean;
  as?: 'section' | 'div' | 'article';
  children: ReactNode;
}

const VARIANT_CLASSES: Record<SurfaceVariant, string> = {
  default: 'bg-[var(--edge-surface-1)] border border-[var(--edge-border-subtle)]',
  hero: 'edge-hero-surface border border-[var(--edge-border-gold)]',
  elevated: 'bg-[var(--edge-surface-2)] border border-[var(--edge-border-strong)]',
  accentGold: 'bg-[var(--edge-surface-2)] border border-[var(--edge-border-gold)]',
  accentTurquoise: 'bg-[var(--edge-surface-2)] border border-[var(--edge-border-turquoise)]',
};

/**
 * Single-elevation structural surface reacting cleanly to Light & Obsidian Dark themes.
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
