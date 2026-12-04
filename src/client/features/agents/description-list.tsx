import type { ReactNode } from 'react';
import { cn } from '@/lib/utils';

/** Label and value pairs in two aligned columns; values wrap within theirs. */
export function DescriptionList({
  rows,
  className,
  valueClassName,
}: {
  rows: ReadonlyArray<readonly [label: string, value: ReactNode]>;
  className?: string;
  valueClassName?: string;
}) {
  return (
    <dl className={cn('grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1', className)}>
      {rows.map(([label, value]) => (
        <div key={label} className="contents">
          <dt className="text-muted-foreground">{label}</dt>
          <dd className={cn('break-words', valueClassName)}>{value}</dd>
        </div>
      ))}
    </dl>
  );
}
