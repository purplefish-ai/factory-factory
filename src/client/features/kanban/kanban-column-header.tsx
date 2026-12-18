import type { ReactNode } from 'react';
import { Badge } from '@/components/ui/badge';
import { Skeleton } from '@/components/ui/skeleton';
import { cn } from '@/lib/utils';

/** The header's box, shared with its skeleton so the board doesn't jump when it loads. */
const COLUMN_HEADER_BOX = 'h-13 shrink-0 rounded-t-lg';

interface KanbanColumnHeaderProps {
  label: string;
  /** Omit to show no count, as the Chief of Staff's Todo column does. */
  count?: number;
  /** After the count, such as the Waiting column's needs-you icon. */
  indicator?: ReactNode;
  /** Before the label, such as selection mode's "Select all" checkbox. */
  leading?: ReactNode;
  /** At the trailing edge, such as the Waiting sort menu or Archive All. */
  actions?: ReactNode;
}

/**
 * The top of a board column: its name and count on the column's own muted
 * surface, with no rule under it. It is not a `PanelHeader`, which separates a
 * panel's bar from its content. It stays visible as the section heading in the
 * stacked phone list.
 */
export function KanbanColumnHeader({
  label,
  count,
  indicator,
  leading,
  actions,
}: KanbanColumnHeaderProps) {
  return (
    <div
      data-slot="kanban-column-header"
      className={cn(COLUMN_HEADER_BOX, 'flex items-center justify-between bg-muted/50 px-3 py-3')}
    >
      <div className="flex items-center gap-2">
        {leading}
        <h3 className="text-sm font-semibold">{label}</h3>
        {count === undefined ? null : (
          <Badge variant="secondary" size="count">
            {count}
          </Badge>
        )}
        {indicator}
      </div>
      {actions}
    </div>
  );
}

/** Holds a {@link KanbanColumnHeader}'s place while the board loads. */
export function KanbanColumnHeaderSkeleton() {
  return <Skeleton className={cn(COLUMN_HEADER_BOX, 'w-full rounded-b-none')} />;
}
