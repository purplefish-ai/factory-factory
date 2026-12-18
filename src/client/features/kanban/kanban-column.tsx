import { ArchiveIcon } from '@phosphor-icons/react/dist/csr/Archive';
import { PendingRequestIndicator } from '@/client/components/pending-request-icon';
import { summarizePendingRequests } from '@/client/lib/pending-request-presentation';
import { isChiefOfStaffKind } from '@/client/lib/project-kind';
import { visiblePendingRequestType } from '@/client/lib/workspace-attention';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import type { KanbanColumn as KanbanColumnType } from '@/shared/core';
import type { ColumnSelectionState } from './board-selection';
import { KANBAN_COLUMN_CLASS_NAME, type WaitingSortOrder } from './board-view';
import { KanbanCard, type WorkspaceWithKanban } from './kanban-card';
import { KanbanColumnHeader } from './kanban-column-header';
import { WaitingSortMenu } from './waiting-sort-menu';

// UI column IDs include ISSUES (UI-only) plus the database enum values
export type UIKanbanColumnId = 'ISSUES' | KanbanColumnType;

export interface ColumnConfig {
  id: UIKanbanColumnId;
  label: string;
  /** Shorter label used in mobile section navigation */
  shortLabel?: string;
  description: string;
}

export function getKanbanColumns(issueProvider: string, projectKind?: string): ColumnConfig[] {
  // The Chief of Staff has no issue tracker; its first column only starts conversations.
  const first: ColumnConfig = isChiefOfStaffKind(projectKind)
    ? { id: 'ISSUES', label: 'Todo', shortLabel: 'Todo', description: 'No assigned issues' }
    : {
        id: 'ISSUES',
        label: issueProvider === 'LINEAR' ? 'Todo · My Linear Issues' : 'Todo · My GitHub Issues',
        shortLabel: 'Todo',
        description: 'No assigned issues',
      };
  return [
    first,
    {
      id: 'WAITING',
      label: 'Needs attention',
      shortLabel: 'Attention',
      description: 'Nothing needs attention',
    },
    { id: 'WORKING', label: 'Working', description: 'No active workspaces' },
    { id: 'DONE', label: 'Done', description: 'No completed workspaces' },
  ];
}

interface KanbanColumnProps {
  column: ColumnConfig;
  workspaces: WorkspaceWithKanban[];
  projectSlug: string;
  filtered?: boolean;
  waitingSortOrder?: WaitingSortOrder;
  onWaitingSortOrderChange?: (order: WaitingSortOrder) => void;
  unreadMailCounts?: Record<string, number>;
  onToggleRatcheting?: (workspaceId: string, enabled: boolean) => void;
  togglingWorkspaceIds?: readonly string[];
  onArchive?: (workspaceId: string) => void;
  onBulkArchive?: () => void;
  isBulkArchiving?: boolean;
  /** Present in selection mode; see `KanbanCard`. */
  selection?: ColumnSelectionProps;
}

export interface ColumnSelectionProps {
  selectedIds: ReadonlySet<string>;
  state: ColumnSelectionState;
  onToggle: (workspaceId: string, range: boolean) => void;
  onToggleAll: () => void;
}

export function KanbanColumn({
  column,
  workspaces,
  projectSlug,
  filtered,
  waitingSortOrder,
  onWaitingSortOrderChange,
  unreadMailCounts,
  onToggleRatcheting,
  togglingWorkspaceIds,
  onArchive,
  onBulkArchive,
  isBulkArchiving,
  selection,
}: KanbanColumnProps) {
  const showSortMenu = column.id === 'WAITING' && waitingSortOrder && onWaitingSortOrderChange;
  const isEmpty = workspaces.length === 0;
  const showBulkArchiveButton = column.id === 'DONE' && !isEmpty && !selection;

  return (
    <div className={KANBAN_COLUMN_CLASS_NAME}>
      <KanbanColumnHeader
        label={column.label}
        count={workspaces.length}
        indicator={
          // Phones mark the sticky section link instead, so it is announced once.
          column.id === 'WAITING' && (
            <span className="hidden md:inline-flex">
              <PendingRequestIndicator
                pending={summarizePendingRequests(workspaces.map(visiblePendingRequestType))}
              />
            </span>
          )
        }
        leading={
          selection &&
          !isEmpty && (
            <Checkbox
              aria-label={`Select all in ${column.label}`}
              className="relative [@media(any-pointer:coarse)]:after:absolute [@media(any-pointer:coarse)]:after:-inset-[11px]"
              checked={
                selection.state === 'all' ? true : selection.state === 'some' && 'indeterminate'
              }
              onClick={(event) => {
                event.preventDefault();
                selection.onToggleAll();
              }}
            />
          )
        }
        actions={
          <>
            {showSortMenu && (
              <WaitingSortMenu value={waitingSortOrder} onChange={onWaitingSortOrderChange} />
            )}
            {showBulkArchiveButton && (
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    variant="ghost"
                    size="compact"
                    onClick={onBulkArchive}
                    pending={isBulkArchiving}
                  >
                    <ArchiveIcon />
                    <span className="ml-1 text-xs">Archive All</span>
                  </Button>
                </TooltipTrigger>
                <TooltipContent>Archive all workspaces in this column</TooltipContent>
              </Tooltip>
            )}
          </>
        }
      />

      {/* Column Content */}
      <div className="flex flex-col gap-3 flex-1 md:overflow-y-auto p-3 min-h-0 rounded-b-lg bg-muted/50">
        {isEmpty ? (
          <div className="flex items-center justify-center h-[60px] md:h-[150px] text-muted-foreground text-sm">
            {filtered ? 'No matching workspaces' : column.description}
          </div>
        ) : (
          workspaces.map((workspace) => (
            <div key={workspace.id} className="shrink-0 space-y-1">
              <KanbanCard
                workspace={workspace}
                projectSlug={projectSlug}
                unreadCount={unreadMailCounts?.[workspace.id]}
                onToggleRatcheting={onToggleRatcheting}
                isTogglePending={togglingWorkspaceIds?.includes(workspace.id) ?? false}
                onArchive={onArchive}
                selectionMode={selection !== undefined}
                selected={selection?.selectedIds.has(workspace.id) ?? false}
                onToggleSelected={selection?.onToggle}
              />
            </div>
          ))
        )}
      </div>
    </div>
  );
}
