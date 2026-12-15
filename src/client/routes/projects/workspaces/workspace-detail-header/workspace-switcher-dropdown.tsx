import { CaretUpDownIcon } from '@phosphor-icons/react/dist/csr/CaretUpDown';
import { memo, useMemo, useRef } from 'react';
import { useNavigate } from 'react-router';
import { SectionLabel } from '@/client/components/section-label';
import { useProjectWorkspaceQuery } from '@/client/data/use-project-workspace-query';
import type { ServerWorkspace } from '@/client/layouts/app-shell/sidebar-workspace';
import { WorkspaceItemContent } from '@/client/layouts/app-shell/workspace-item-content';
import { getWorkspaceTarget, workspaceTargetPath } from '@/client/lib/workspace-navigation';
import { Badge } from '@/components/ui/badge';
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
} from '@/components/ui/select';
import { cn } from '@/lib/utils';
import { groupWorkspaceSwitcherItems } from './utils';

const workspaceDropdownItemClassName =
  'h-auto items-start py-1.5 data-[state=checked]:bg-accent data-[state=checked]:text-accent-foreground [&>span:first-child]:hidden [&>span:last-child]:block [&>span:last-child]:w-full';

// Radix renders closed Select items to collect their text, so every workspace
// item renders whenever the header does. Memoize so one changed workspace only
// re-renders its own item.
const WorkspaceSwitcherItem = memo(function WorkspaceSwitcherItem({
  workspace,
}: {
  workspace: ServerWorkspace;
}) {
  return (
    <SelectItem value={workspace.id} className={workspaceDropdownItemClassName}>
      <WorkspaceItemContent workspace={workspace} />
    </SelectItem>
  );
});

export function WorkspaceSwitcherDropdown({
  projectSlug,
  projectId,
  currentWorkspaceId,
  currentWorkspaceName,
  currentBranchName,
  compact = false,
}: {
  projectSlug: string;
  projectId: string;
  currentWorkspaceId: string;
  currentWorkspaceName: string;
  /** Shown on hover; the label is always the (renamable) workspace name. */
  currentBranchName?: string | null;
  compact?: boolean;
}) {
  const navigate = useNavigate();
  const { data: projectState } = useProjectWorkspaceQuery(projectId);

  const grouped = useMemo(
    () => groupWorkspaceSwitcherItems((projectState?.workspaces ?? []) as ServerWorkspace[]),
    [projectState?.workspaces]
  );
  const queueSummaryLabel = `Needs attention ${grouped.waiting.length} · Working ${grouped.working.length}`;

  const openingRequest = useRef(false);
  const handleValueChange = (workspaceId: string) => {
    const workspace = projectState?.workspaces.find((item) => item.id === workspaceId);
    if (workspace) {
      const target = getWorkspaceTarget(workspace);
      openingRequest.current = Boolean(target.requestId);
      void navigate(workspaceTargetPath(projectSlug, target));
    }
  };

  // Radix suppresses onValueChange when a selected item is picked again.
  // A request can point to another chat even in the current workspace.
  const canReselect = grouped.waiting.some(
    (item) => item.id === currentWorkspaceId && getWorkspaceTarget(item).sessionId
  );
  return (
    <Select value={canReselect ? '' : currentWorkspaceId} onValueChange={handleValueChange}>
      <SelectTrigger
        id="workspace-detail-workspace-select"
        title={currentBranchName || currentWorkspaceName}
        aria-label={`Open workspace menu (${queueSummaryLabel})`}
        className={cn(
          'h-7 min-w-0 w-auto max-w-full border-0 bg-transparent dark:bg-transparent px-0.5 text-xs font-normal text-muted-foreground shadow-none focus:ring-0 hover:[&>.workspace-switcher-label]:underline focus-visible:[&>.workspace-switcher-label]:underline md:max-w-[24rem] md:px-1 md:text-sm [&>svg:last-of-type]:hidden',
          compact && 'gap-1'
        )}
      >
        <span className="workspace-switcher-label flex-1 min-w-0 truncate text-foreground font-semibold">
          {currentWorkspaceName}
        </span>
        <span className={cn('shrink-0', compact && 'hidden')} aria-hidden>
          <span
            data-testid="workspace-switcher-counts"
            className="ml-1 hidden gap-1 @[72rem]/header:flex"
          >
            <Badge variant="warning" size="count">
              {grouped.waiting.length}
            </Badge>
            <Badge variant="secondary" size="count">
              {grouped.working.length}
            </Badge>
          </span>
        </span>
        <span
          className={cn(
            'ml-0.5 inline-flex shrink-0 items-center text-current',
            !compact && 'md:ml-2'
          )}
          aria-hidden
        >
          <CaretUpDownIcon className="size-3 shrink-0 opacity-70 md:size-3.5" />
        </span>
      </SelectTrigger>
      <SelectContent
        className="w-[min(95vw,34rem)]"
        onCloseAutoFocus={(event) => {
          // Don't take focus back from the linked question or permission card.
          if (openingRequest.current) {
            openingRequest.current = false;
            event.preventDefault();
          }
        }}
      >
        {(
          [
            ['waiting', 'Needs attention'],
            ['working', 'Working'],
            ['done', 'Done'],
          ] as const
        ).map(([group, label]) => (
          <SelectGroup key={group}>
            <SectionLabel asChild>
              <SelectLabel className="px-2 py-1">
                {label} · {grouped[group].length}
              </SelectLabel>
            </SectionLabel>
            {grouped[group].map((workspace) => (
              <WorkspaceSwitcherItem key={`${group}-${workspace.id}`} workspace={workspace} />
            ))}
          </SelectGroup>
        ))}
      </SelectContent>
    </Select>
  );
}
