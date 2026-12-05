import type * as React from 'react';
import { cn } from '@/lib/utils';

interface ProgressProps extends Omit<React.ComponentProps<'div'>, 'children'> {
  /** From 0 to `max`; leave unset for an indeterminate bar. */
  value?: number | null;
  max?: number;
}

/**
 * A determinate bar: `role="progressbar"` with its value and percentage. The
 * indicator is the root's only child, so callers can color it with
 * `[&>div]:bg-current`.
 */
function Progress({ className, value, max = 100, ...props }: ProgressProps) {
  const known = typeof value === 'number' && Number.isFinite(value) && max > 0;
  const percent = known ? Math.min(100, Math.max(0, (value / max) * 100)) : 0;
  const state = known ? (value >= max ? 'complete' : 'loading') : 'indeterminate';
  return (
    <div
      role="progressbar"
      aria-valuemin={0}
      aria-valuemax={max}
      aria-valuenow={known ? value : undefined}
      aria-valuetext={known ? `${Math.round(percent)}%` : undefined}
      data-state={state}
      data-value={known ? value : undefined}
      data-max={max}
      data-slot="progress"
      className={cn('relative h-2 w-full overflow-hidden rounded-full bg-primary/20', className)}
      {...props}
    >
      <div
        data-state={state}
        data-slot="progress-indicator"
        className="h-full w-full flex-1 bg-primary transition-all"
        style={{ transform: `translateX(-${100 - percent}%)` }}
      />
    </div>
  );
}

export { Progress };
