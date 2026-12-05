import type { ReactNode } from 'react';
import { Badge } from '@/components/ui/badge';

interface KanbanColumnHeaderProps {
  label: string;
  count: number;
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
export function KanbanColumnHeader({ label, count, leading, actions }: KanbanColumnHeaderProps) {
  return (
    <div className="flex h-13 shrink-0 items-center justify-between rounded-t-lg bg-muted/50 px-3 py-3">
      <div className="flex items-center gap-2">
        {leading}
        <h3 className="text-sm font-semibold">{label}</h3>
        <Badge variant="secondary" size="count">
          {count}
        </Badge>
      </div>
      {actions}
    </div>
  );
}
