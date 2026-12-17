import { RobotIcon } from '@phosphor-icons/react/dist/csr/Robot';
import { TreeStructureIcon } from '@phosphor-icons/react/dist/csr/TreeStructure';
import { Link } from 'react-router';
import { AttentionIndicator } from '@/client/components/attention-indicator';
import { MarkAttentionDone } from '@/client/components/mark-attention-done';
import { WorkspaceLinksRow } from '@/client/components/workspace-links-row';
import { UnreadMailBadge } from '@/client/features/inbox';
import type { ServerWorkspace } from '@/client/layouts/app-shell/sidebar-workspace';
import { WorkspaceStatusIcon } from '@/client/layouts/app-shell/workspace-status-icon';
import { DIFF_STAT_CLASS_NAMES } from '@/client/lib/status-tones';
import { workspaceAction } from '@/client/lib/workspace-attention';
import { getConversationSummaryTitle, hasWorkspaceLinks } from '@/client/lib/workspace-links';
import { WORKSPACE_SWITCH_STATE } from '@/client/lib/workspace-navigation';
import { cn } from '@/lib/utils';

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

/** The status icon a workspace row shows, shared by the sidebar and the switcher. */
export function WorkspaceStatus({ workspace }: { workspace: ServerWorkspace }) {
  const { question, pendingRequestType } = workspaceAction(workspace);
  return (
    <WorkspaceStatusIcon
      pendingRequestType={pendingRequestType}
      question={question}
      isWorking={workspace.isWorking}
      done={workspace.kanbanColumn === 'DONE'}
      needsUser={workspace.statusReason?.needsUser}
      sessionRuntimeErrorMessage={
        workspace.statusReason?.needsUser && workspace.statusReason.tone === 'danger'
          ? workspace.statusReason.label
          : null
      }
    />
  );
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
      state={WORKSPACE_SWITCH_STATE}
      title={name}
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
  const { text: action } = workspaceAction(workspace);
  const summary = action ? null : workspace.conversationSummary;
  const reason = workspace.statusReason;
  const fallback =
    reason?.code === 'IDLE' || reason?.code === 'SETTING_UP' ? undefined : reason?.label;
  const detail = action ?? summary?.sidebarSummary ?? fallback;
  const showLinks = hasWorkspaceLinks(workspace);
  const showStats =
    workspace.gitStats && (workspace.gitStats.additions > 0 || workspace.gitStats.deletions > 0);
  return (
    <div className="flex flex-col gap-0.5 min-w-0 w-full">
      <div className="flex items-center gap-2 min-w-0">
        <WorkspaceStatus workspace={workspace} />
        <CreationSourceIcon creationSource={workspace.creationSource} />
        <WorkspaceName name={workspace.name} to={to} isCurrent={isCurrent} />
        {workspace.kanbanColumn === 'WAITING' && <AttentionIndicator workspace={workspace} />}
        <UnreadMailBadge count={unreadCount} />
        {showLinks && (
          <WorkspaceLinksRow
            workspace={workspace}
            dense
            className="ml-auto shrink-0 flex-nowrap gap-x-2"
          />
        )}
      </div>
      {(detail || showStats) && (
        <div className="flex min-w-0 items-center gap-2 pl-5.5 text-xs text-muted-foreground">
          <p
            className={cn(
              'min-w-0 flex-1',
              action ? 'text-foreground [overflow-wrap:anywhere]' : 'truncate text-foreground/75'
            )}
            title={summary ? getConversationSummaryTitle(summary) : detail}
          >
            {summary && reason?.tone === 'waiting' && reason.label !== detail && (
              <span className="text-foreground">{reason.label} · </span>
            )}
            {detail}
          </p>
          {showStats && workspace.gitStats && (
            <span className="flex shrink-0 gap-1">
              <span className={DIFF_STAT_CLASS_NAMES.added}>+{workspace.gitStats.additions}</span>
              <span className={DIFF_STAT_CLASS_NAMES.removed}>-{workspace.gitStats.deletions}</span>
            </span>
          )}
          {/* Last, so the check keeps one position however wide the stats are. */}
          {to && <MarkAttentionDone workspace={workspace} variant="outline" />}
        </div>
      )}
    </div>
  );
}
