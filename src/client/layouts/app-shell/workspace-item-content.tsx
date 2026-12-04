import { GitBranchIcon } from '@phosphor-icons/react/dist/csr/GitBranch';
import { RobotIcon } from '@phosphor-icons/react/dist/csr/Robot';
import { TreeStructureIcon } from '@phosphor-icons/react/dist/csr/TreeStructure';
import { Link } from 'react-router';
import { WorkspaceLinksRow } from '@/client/components/workspace-links-row';
import { UnreadMailBadge } from '@/client/features/inbox';
import type { ServerWorkspace } from '@/client/layouts/app-shell/sidebar-workspace';
import { WorkspaceStatusIcon } from '@/client/layouts/app-shell/workspace-status-icon';
import { DIFF_STAT_CLASS_NAMES } from '@/client/lib/status-tones';
import { getConversationSummaryTitle, hasWorkspaceLinks } from '@/client/lib/workspace-links';
import { getVisibleWorkspaceStatusReason } from '@/client/lib/workspace-status-reason-display';
import { cn } from '@/lib/utils';

/**
 * Indents detail rows past the status dot (size-2) and the name row's gap-2, so
 * they line up with the name when the dot is its only leading icon.
 */
const DETAIL_ROW_INDENT = 'pl-[calc(0.5rem+8px)]';

function ConversationFocus({ summary }: { summary: ServerWorkspace['conversationSummary'] }) {
  if (!summary) {
    return null;
  }
  return (
    <p
      className={cn(DETAIL_ROW_INDENT, 'truncate text-2xs text-muted-foreground')}
      title={getConversationSummaryTitle(summary)}
    >
      {summary.sidebarSummary}
    </p>
  );
}

function CreationSourceIcon({ creationSource }: { creationSource?: string | null }) {
  if (creationSource === 'PERIODIC_TASK') {
    return (
      <RobotIcon
        role="img"
        aria-label="Automation workspace"
        className="size-3 shrink-0 text-muted-foreground"
      />
    );
  }
  if (creationSource === 'CHILD_WORKSPACE') {
    return <TreeStructureIcon className="size-3 shrink-0 text-info" />;
  }
  return null;
}

/**
 * The workspace name. With `to` it is the row's link, stretched over the
 * nearest positioned ancestor, so the whole row opens the workspace while the
 * issue and PR links stay separate controls above it rather than inside it.
 */
function WorkspaceName({
  name,
  to,
  isCurrent,
}: {
  name: string;
  to?: string;
  isCurrent?: boolean;
}) {
  if (!to) {
    return <span className="truncate text-sm">{name}</span>;
  }
  return (
    <Link
      to={to}
      aria-current={isCurrent ? 'page' : undefined}
      // The stretched ring is inset: the menu button's overflow-hidden would clip an outer one.
      className="truncate text-sm after:absolute after:inset-0 after:rounded-md focus-ring-stretched"
    >
      {name}
    </Link>
  );
}

export function WorkspaceItemContent({
  workspace,
  to,
  isCurrent,
  unreadCount,
}: {
  unreadCount?: number;
  workspace: ServerWorkspace;
  /** Makes the name a link to this path covering the caller's positioned row. */
  to?: string;
  isCurrent?: boolean;
}) {
  const showBranch = Boolean(workspace.branchName);
  const showLinks = hasWorkspaceLinks(workspace);
  const showStats =
    workspace.gitStats && (workspace.gitStats.additions > 0 || workspace.gitStats.deletions > 0);
  const hasMetaRow = showBranch || showLinks || showStats;
  const statusReason = getVisibleWorkspaceStatusReason(workspace.statusReason);

  return (
    <div className="flex flex-col gap-0.5 min-w-0 w-full">
      <div className="flex items-center gap-2 min-w-0">
        <WorkspaceStatusIcon
          pendingRequestType={workspace.pendingRequestType}
          isWorking={workspace.isWorking}
        />
        <CreationSourceIcon creationSource={workspace.creationSource} />
        <WorkspaceName name={workspace.name} to={to} isCurrent={isCurrent} />
        <UnreadMailBadge count={unreadCount} />
      </div>
      <ConversationFocus summary={workspace.conversationSummary} />
      {hasMetaRow && (
        <div
          className={cn(
            DETAIL_ROW_INDENT,
            'grid grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-x-2 text-2xs text-muted-foreground min-w-0'
          )}
        >
          <span className="flex items-center gap-1 min-w-0 truncate">
            {showBranch && (
              <>
                <GitBranchIcon className="size-2.5 shrink-0" />
                <span className="font-mono truncate">{workspace.branchName}</span>
              </>
            )}
          </span>
          <span className="flex items-center gap-1 shrink-0 justify-end">
            {showStats && workspace.gitStats && (
              <>
                <span className={DIFF_STAT_CLASS_NAMES.added}>+{workspace.gitStats.additions}</span>
                <span className={DIFF_STAT_CLASS_NAMES.removed}>
                  -{workspace.gitStats.deletions}
                </span>
              </>
            )}
          </span>
          <WorkspaceLinksRow
            workspace={workspace}
            dense
            className="flex-nowrap gap-x-2 justify-self-end"
          />
        </div>
      )}
      {statusReason && (
        <div className={cn(DETAIL_ROW_INDENT, 'text-2xs text-muted-foreground truncate')}>
          {statusReason.label}
        </div>
      )}
    </div>
  );
}
