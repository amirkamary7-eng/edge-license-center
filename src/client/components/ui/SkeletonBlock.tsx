export interface SkeletonBlockProps {
  variant?: 'hero' | 'card' | 'row' | 'text';
  count?: number;
  className?: string;
}

/**
 * Lightweight compositor-safe skeleton loader matching EDGE surface geometry.
 */
export function SkeletonBlock({
  variant = 'card',
  count = 1,
  className = '',
}: SkeletonBlockProps) {
  const items = Array.from({ length: Math.max(1, count) }, (_, i) => i);

  if (variant === 'hero') {
    return (
      <div
        aria-hidden="true"
        className={`rounded-2xl bg-[var(--edge-surface-1)] border border-[var(--edge-border-subtle)] p-5 space-y-4 edge-skeleton-pulse ${className}`.trim()}
      >
        <div className="h-3.5 w-28 rounded-md bg-[var(--edge-surface-elevated)]" />
        <div className="h-6 w-3/4 rounded-md bg-[var(--edge-surface-elevated)]" />
        <div className="h-4 w-full rounded-md bg-[var(--edge-surface-elevated)]" />
        <div className="h-11 w-40 rounded-xl bg-[var(--edge-surface-elevated)]" />
      </div>
    );
  }

  if (variant === 'row') {
    return (
      <div aria-hidden="true" className={`space-y-2.5 ${className}`.trim()}>
        {items.map((idx) => (
          <div
            key={idx}
            className="h-16 rounded-2xl bg-[var(--edge-surface-1)] border border-[var(--edge-border-subtle)] px-4 flex items-center justify-between gap-3 edge-skeleton-pulse"
          >
            <div className="space-y-2 flex-1">
              <div className="h-3.5 w-36 rounded bg-[var(--edge-surface-elevated)]" />
              <div className="h-3 w-24 rounded bg-[var(--edge-surface-elevated)]" />
            </div>
            <div className="h-4 w-16 rounded bg-[var(--edge-surface-elevated)]" />
          </div>
        ))}
      </div>
    );
  }

  if (variant === 'text') {
    return (
      <div aria-hidden="true" className={`space-y-2 ${className}`.trim()}>
        {items.map((idx) => (
          <div
            key={idx}
            className="h-3.5 w-full rounded bg-[var(--edge-surface-elevated)] edge-skeleton-pulse"
          />
        ))}
      </div>
    );
  }

  return (
    <div aria-hidden="true" className={`space-y-3 ${className}`.trim()}>
      {items.map((idx) => (
        <div
          key={idx}
          className="h-28 rounded-2xl bg-[var(--edge-surface-1)] border border-[var(--edge-border-subtle)] p-4 space-y-3 edge-skeleton-pulse"
        >
          <div className="h-3.5 w-32 rounded bg-[var(--edge-surface-elevated)]" />
          <div className="h-4 w-2/3 rounded bg-[var(--edge-surface-elevated)]" />
          <div className="h-3 w-1/2 rounded bg-[var(--edge-surface-elevated)]" />
        </div>
      ))}
    </div>
  );
}
