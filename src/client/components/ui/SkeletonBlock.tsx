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
        className={`rounded-2xl bg-[#080E18] border border-white/[0.08] p-5 space-y-4 edge-skeleton-pulse ${className}`.trim()}
      >
        <div className="h-3.5 w-28 rounded-md bg-[#121C2B]" />
        <div className="h-6 w-3/4 rounded-md bg-[#121C2B]" />
        <div className="h-4 w-full rounded-md bg-[#121C2B]" />
        <div className="h-11 w-40 rounded-xl bg-[#121C2B]" />
      </div>
    );
  }

  if (variant === 'row') {
    return (
      <div aria-hidden="true" className={`space-y-2.5 ${className}`.trim()}>
        {items.map((idx) => (
          <div
            key={idx}
            className="h-16 rounded-2xl bg-[#080E18] border border-white/[0.08] px-4 flex items-center justify-between gap-3 edge-skeleton-pulse"
          >
            <div className="space-y-2 flex-1">
              <div className="h-3.5 w-36 rounded bg-[#121C2B]" />
              <div className="h-3 w-24 rounded bg-[#121C2B]" />
            </div>
            <div className="h-4 w-16 rounded bg-[#121C2B]" />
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
            className="h-3.5 w-full rounded bg-[#121C2B] edge-skeleton-pulse"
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
          className="h-28 rounded-2xl bg-[#080E18] border border-white/[0.08] p-4 space-y-3 edge-skeleton-pulse"
        >
          <div className="h-3.5 w-32 rounded bg-[#121C2B]" />
          <div className="h-4 w-2/3 rounded bg-[#121C2B]" />
          <div className="h-3 w-1/2 rounded bg-[#121C2B]" />
        </div>
      ))}
    </div>
  );
}
