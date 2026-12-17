import { ArchiveIcon } from '@phosphor-icons/react/dist/csr/Archive';
import { GitBranchIcon } from '@phosphor-icons/react/dist/csr/GitBranch';
import { PlayIcon } from '@phosphor-icons/react/dist/csr/Play';
import { RobotIcon } from '@phosphor-icons/react/dist/csr/Robot';
import { WarningIcon } from '@phosphor-icons/react/dist/csr/Warning';
import { memo, useState } from 'react';
import { Link } from 'react-router';
import { AttentionIndicator } from '@/client/components/attention-indicator';
import { IconButton } from '@/client/components/icon-button';
import { MarkAttentionDone } from '@/client/components/mark-attention-done';
import { WorkspaceLinksRow } from '@/client/components/workspace-links-row';
import { UnreadMailBadge } from '@/client/features/inbox';
import {
  ArchiveWorkspaceDialog,
  RatchetToggleButton,
  useArchiveChildCount,
  WorkspaceFamilyMenu,
  WorkspaceParentLink,
} from '@/client/features/workspace';
import { getStatusToneStyle } from '@/client/lib/status-tones';
import {
  isWorkspaceArchiveIncomplete,
  isWorkspaceDoneOrMerged,
} from '@/client/lib/workspace-archive';
import { isTurnHandoff, workspaceAction } from '@/client/lib/workspace-attention';
import {
  getConversationSummaryTitle,
  getWorkspacePrLink,
  hasWorkspaceLinks,
} from '@/client/lib/workspace-links';
import { getWorkspacePath, WORKSPACE_SWITCH_STATE } from '@/client/lib/workspace-navigation';
import { Card, CardContent, CardTitle } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { cn } from '@/lib/utils';
import type { WorkspaceStatusReason } from '@/shared/workspace-status-reason';
import type { WorkspaceSummary } from '@/shared/workspace-summary';
import { CardActions, CardSummary } from './card-details';
import { deriveCardState } from './kanban-card-state';
import { KanbanStatusChip } from './kanban-card-status-chip';
import { useKanbanFamilyHighlight } from './kanban-family-highlight';

/**
 * A card renders one row of the shared project workspace list, so its props
 * follow that endpoint rather than the database row. Anything a card needs is
 * added to the list payload once, for every surface that reads it.
 *
 * Layout, top to bottom: the title, with its markers and actions at the
 * right of its first line; the summary; one status line, shown only when it
 * says something; and one metadata line with the issue, pull request, family
 * links and branch.
 */
export type WorkspaceWithKanban = WorkspaceSummary<Date>;

export interface KanbanCardProps {
  workspace: WorkspaceWithKanban;
  projectSlug: string;
  unreadCount?: number;
  onToggleRatcheting?: (workspaceId: string, enabled: boolean) => void;
  isTogglePending?: boolean;
  onArchive?: (workspaceId: string) => void;
  /**
   * Selection mode: the card shows a checkbox, hides its own actions, and a
   * click toggles selection instead of opening the workspace.
   */
  selectionMode?: boolean;
  selected?: boolean;
  /** `range` is true for a shift-click, which selects from the last toggled card. */
  onToggleSelected?: (workspaceId: string, range: boolean) => void;
}

/**
 * Render the reason once. Let requests wrap in full, including on narrow cards.
 */
function CardStatus({
  workspace,
  status,
  prose,
}: {
  workspace: WorkspaceWithKanban;
  status: WorkspaceStatusReason;
  prose: boolean;
}) {
  if (status.code === 'IDLE' || prIconShowsStatus(workspace, status)) {
    return null;
  }
  if (!prose) {
    return <KanbanStatusChip statusReason={status} />;
  }
  const tone = getStatusToneStyle(status.tone === 'danger' ? 'danger' : 'attention');
  const ToneIcon = tone.icon;
  return (
    <p
      data-testid="kanban-status-chip"
      data-status-tone={status.tone}
      className="flex min-w-0 flex-1 items-start gap-1.5 text-sm leading-snug text-foreground"
    >
      <ToneIcon aria-hidden="true" className={cn('mt-[0.2lh] size-3 shrink-0', tone.text)} />
      <span className="min-w-0 [overflow-wrap:anywhere]">{status.label}</span>
    </p>
  );
}

/** Statuses that only restate a pull request's state, which its icon already shows. */
const PR_STATE_STATUS_CODES: ReadonlySet<WorkspaceStatusReason['code']> = new Set([
  'MERGED',
  'PR_CLOSED',
]);

function prIconShowsStatus(workspace: WorkspaceWithKanban, status: WorkspaceStatusReason) {
  return (
    PR_STATE_STATUS_CODES.has(status.code) &&
    !status.dismissKey &&
    Boolean(workspace.prs?.length || getWorkspacePrLink(workspace))
  );
}

function hasFamilyLinks(workspace: WorkspaceWithKanban) {
  return Boolean(
    workspace.parentWorkspace ||
    workspace.childWorkspaceCount ||
    workspace.creationSource === 'CHILD_WORKSPACE'
  );
}

function CardFamilyLinks({
  workspace,
  projectSlug,
}: Pick<KanbanCardProps, 'workspace' | 'projectSlug'>) {
  if (!(workspace.parentWorkspace || workspace.childWorkspaceCount)) {
    return workspace.creationSource === 'CHILD_WORKSPACE' ? <span>Child workspace</span> : null;
  }
  return (
    <>
      {workspace.parentWorkspace && (
        <WorkspaceParentLink parent={workspace.parentWorkspace} projectId={workspace.projectId} />
      )}
      <WorkspaceFamilyMenu
        key={workspace.id}
        workspace={workspace}
        projectSlug={projectSlug}
        compact
      />
    </>
  );
}

/** A problem the card must spell out: a crashed session or a failed setup. */
function CardError({ message }: { message: string }) {
  return (
    <p className="flex min-w-0 items-start gap-1.5 text-xs text-destructive" title={message}>
      <WarningIcon className="mt-px size-3 shrink-0" />
      <span className="min-w-0 line-clamp-2 [overflow-wrap:anywhere]">{message}</span>
    </p>
  );
}

function DevServerRunning() {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span className="relative z-10 inline-flex">
          <PlayIcon
            aria-label="Dev server running"
            className="size-3 text-success animate-pulse motion-reduce:animate-none"
            weight="fill"
          />
        </span>
      </TooltipTrigger>
      <TooltipContent>Dev server running</TooltipContent>
    </Tooltip>
  );
}

/**
 * The branch without its owner prefix, which every card repeats ("owner/topic"
 * shows "topic"). The full name is the tooltip.
 */
export function shortBranchName(branchName: string) {
  const slash = branchName.indexOf('/');
  return slash > 0 && slash < branchName.length - 1 ? branchName.slice(slash + 1) : branchName;
}

function BranchName({ name }: { name: string }) {
  return (
    <span className="flex min-w-0 font-mono">
      <span className="truncate">{name.slice(0, -8)}</span>
      <span className="max-w-full shrink-0 truncate">{name.slice(-8)}</span>
    </span>
  );
}

/**
 * One metadata line: the issue, pull request and family links, then the
 * branch, which takes the rest of the line and truncates (or wraps below when
 * the links leave it too little room).
 */
function CardMetaLine({
  workspace,
  projectSlug,
  showBranch,
}: Pick<KanbanCardProps, 'workspace' | 'projectSlug'> & { showBranch: boolean }) {
  const devServer = workspace.runScriptStatus === 'RUNNING';
  const familyLinks = hasFamilyLinks(workspace);
  if (!(showBranch || devServer || familyLinks || hasWorkspaceLinks(workspace))) {
    return null;
  }
  return (
    <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-1 text-xs text-foreground/75">
      <WorkspaceLinksRow data-testid="issue-pr-row" workspace={workspace}>
        {familyLinks && <CardFamilyLinks workspace={workspace} projectSlug={projectSlug} />}
      </WorkspaceLinksRow>
      {showBranch ? (
        <span
          className="flex min-w-0 grow basis-20 items-center gap-1"
          title={workspace.branchName ?? undefined}
        >
          <GitBranchIcon className="size-3 shrink-0" />
          <BranchName name={shortBranchName(workspace.branchName ?? '')} />
          {devServer && <DevServerRunning />}
        </span>
      ) : (
        devServer && <DevServerRunning />
      )}
    </div>
  );
}

/**
 * The end of the title's first line: Archive, the passive markers, then the
 * wrench in the corner. Archive is often hidden until hover but keeps its
 * space, so it leads and the markers sit beside the always-visible wrench.
 * The line is one title line tall and the 24px buttons overflow it evenly, so
 * they center on the title's first line without making it taller; the
 * negative right margin puts the wrench's edge on the card's content edge.
 */
function CardTitleEnd({
  workspace,
  unreadCount,
  showActions,
  ratchetEnabled,
  isTogglePending,
  isArchived,
  onToggleRatcheting,
  onArchive,
}: {
  workspace: WorkspaceWithKanban;
  unreadCount?: number;
  showActions: boolean;
  ratchetEnabled: boolean;
  isTogglePending: boolean;
  isArchived: boolean;
  onToggleRatcheting?: (workspaceId: string, enabled: boolean) => void;
  onArchive?: (workspaceId: string) => void;
}) {
  return (
    <div className="flex h-[1lh] shrink-0 items-center gap-1.5 text-muted-foreground empty:hidden">
      {showActions && !isArchived && onArchive && (
        <span className="relative z-10 flex">
          <CardArchiveControl workspace={workspace} onArchive={onArchive} />
        </span>
      )}
      {workspace.kanbanColumn === 'WAITING' && <AttentionIndicator workspace={workspace} />}
      <UnreadMailBadge count={unreadCount} />
      {showActions && (
        <span className="relative z-10 -mr-1.5 flex">
          <RatchetToggleButton
            enabled={ratchetEnabled}
            state={workspace.ratchetState}
            animated={workspace.ratchetButtonAnimated ?? false}
            size="icon-xs"
            className="shrink-0"
            pending={isTogglePending}
            disabled={isArchived || !onToggleRatcheting}
            stopPropagation
            onToggle={(enabled) => {
              onToggleRatcheting?.(workspace.id, enabled);
            }}
          />
        </span>
      )}
    </div>
  );
}

/** The card's archive button; an incomplete archive keeps it visible and red. */
function CardArchiveButton({
  archiveIncomplete,
  requiresConfirmation,
  onClick,
}: {
  archiveIncomplete: boolean;
  requiresConfirmation: boolean;
  onClick: () => void;
}) {
  return (
    <IconButton
      label={archiveIncomplete ? 'Archive again' : 'Archive workspace'}
      size="icon-xs"
      className={cn(
        'hover:bg-destructive/10 hover:text-destructive shrink-0',
        archiveIncomplete
          ? 'text-destructive'
          : requiresConfirmation && 'hover-reveal transition-opacity'
      )}
      onClick={(e) => {
        e.preventDefault();
        e.stopPropagation();
        onClick();
      }}
    >
      <ArchiveIcon />
    </IconButton>
  );
}

/**
 * Git stats can be missing until the project cache warms. Only skip confirmation
 * for a completed PR with a known clean worktree.
 */
function CardArchiveControl({
  workspace,
  onArchive,
}: {
  workspace: WorkspaceWithKanban;
  onArchive: (workspaceId: string) => void;
}) {
  const [dialogOpen, setDialogOpen] = useState(false);
  const requiresConfirmation =
    workspace.gitStats?.hasUncommitted !== false || !isWorkspaceDoneOrMerged(workspace);
  // Archiving again is the only way forward, so the button stays visible.
  const archiveIncomplete = isWorkspaceArchiveIncomplete(workspace);
  const childCount = useArchiveChildCount(workspace, requiresConfirmation && dialogOpen);

  return (
    <>
      <CardArchiveButton
        archiveIncomplete={archiveIncomplete}
        requiresConfirmation={requiresConfirmation}
        onClick={() => (requiresConfirmation ? setDialogOpen(true) : onArchive(workspace.id))}
      />
      {requiresConfirmation && (
        <ArchiveWorkspaceDialog
          open={dialogOpen}
          onOpenChange={setDialogOpen}
          onConfirm={() => onArchive(workspace.id)}
          archiveIncomplete={archiveIncomplete}
          childCount={childCount}
        />
      )}
    </>
  );
}

function selectableCardClassName(selectionMode: boolean, selected: boolean) {
  if (!selectionMode) {
    return undefined;
  }
  // Shift-click selects a range, so it must not also select the card's text.
  return cn('select-none', selected && 'border-primary ring-2 ring-primary ring-inset');
}

/**
 * Whether a click on the card came from a control of its own (the parent
 * link, the family menu and its portaled items), which keeps its action
 * instead of toggling the card.
 */
function isCardControlClick(event: React.MouseEvent<HTMLElement>) {
  const target = event.target;
  return (
    !(target instanceof Node && event.currentTarget.contains(target)) ||
    (target instanceof Element && target.closest('a, button, input, [role="menuitem"]') !== null)
  );
}

/** In selection mode a click anywhere on the card toggles it; shift-click selects a range. */
function selectableCardProps(
  workspaceId: string,
  selectionMode: boolean,
  selected: boolean,
  onToggleSelected: KanbanCardProps['onToggleSelected']
) {
  if (!selectionMode) {
    return {};
  }
  return {
    'data-selected': selected,
    onClick: (event: React.MouseEvent<HTMLElement>) => {
      if (!isCardControlClick(event)) {
        onToggleSelected?.(workspaceId, event.shiftKey);
      }
    },
  };
}

/**
 * The card title: a link that covers the card, or in selection mode a
 * labelled checkbox beside the plain name.
 */
function CardName({
  workspace,
  projectSlug,
  selectionMode,
  selected,
  onToggleSelected,
}: Pick<KanbanCardProps, 'workspace' | 'projectSlug' | 'selected' | 'onToggleSelected'> & {
  selectionMode: boolean;
}) {
  return (
    <CardTitle className="flex flex-1 items-start gap-1.5 min-w-0 text-sm font-medium leading-snug">
      {workspace.creationSource === 'PERIODIC_TASK' && (
        <RobotIcon
          role="img"
          aria-label="Automation workspace"
          className="size-3 mt-[0.2lh] shrink-0 text-muted-foreground"
        />
      )}
      {selectionMode ? (
        <>
          <Checkbox
            data-board-selection-checkbox=""
            checked={selected}
            aria-label={`Select ${workspace.name}`}
            className="mt-px"
            onClick={(event) => {
              event.preventDefault();
              event.stopPropagation();
              onToggleSelected?.(workspace.id, event.shiftKey);
            }}
          />
          <span className="min-w-0 line-clamp-2 [overflow-wrap:anywhere]">{workspace.name}</span>
        </>
      ) : (
        <Link
          to={getWorkspacePath(projectSlug, workspace)}
          state={WORKSPACE_SWITCH_STATE}
          title={workspace.name}
          className="min-w-0 line-clamp-2 focus-visible:line-clamp-none [overflow-wrap:anywhere] after:absolute after:inset-0 after:rounded-xl focus-ring-stretched"
        >
          {workspace.name}
        </Link>
      )}
    </CardTitle>
  );
}

export const KanbanCard = memo(function KanbanCard({
  workspace,
  projectSlug,
  unreadCount,
  onToggleRatcheting,
  isTogglePending = false,
  onArchive,
  selectionMode = false,
  selected = false,
  onToggleSelected,
}: KanbanCardProps) {
  const { highlighted, ...familyEvents } = useKanbanFamilyHighlight(workspace);
  const { isArchived, ratchetEnabled, sessionRuntimeError, showBranch } =
    deriveCardState(workspace);

  const { text: action, question } = workspaceAction(workspace);
  const status = question
    ? { ...workspace.statusReason, label: question.label }
    : workspace.statusReason;
  const summary =
    question && action === workspace.statusReason.label
      ? null
      : (action ?? workspace.conversationSummary?.summary);
  // An incomplete archive explains itself; its stored error would only repeat it.
  const setupError =
    workspace.status === 'FAILED' && !isWorkspaceArchiveIncomplete(workspace)
      ? workspace.initErrorMessage
      : null;
  return (
    <Card
      {...familyEvents}
      data-workspace-id={workspace.id}
      data-family-highlighted={highlighted || undefined}
      {...selectableCardProps(workspace.id, selectionMode, selected, onToggleSelected)}
      className={cn(
        'group cursor-pointer hover:border-primary/50 transition-colors overflow-hidden relative',
        sessionRuntimeError && 'border-destructive/40 bg-destructive/5 hover:border-destructive/60',
        isArchived && 'opacity-60 border-dashed',
        highlighted && 'ring-2 ring-info/70 ring-inset',
        selectableCardClassName(selectionMode, selected)
      )}
    >
      <CardContent className="flex flex-col gap-1.5 p-3">
        <div className="flex min-w-0 items-start gap-1.5 text-sm leading-snug">
          <CardName
            workspace={workspace}
            projectSlug={projectSlug}
            selectionMode={selectionMode}
            selected={selected}
            onToggleSelected={onToggleSelected}
          />
          <CardTitleEnd
            workspace={workspace}
            unreadCount={unreadCount}
            showActions={!selectionMode}
            ratchetEnabled={ratchetEnabled}
            isTogglePending={isTogglePending}
            isArchived={isArchived}
            onToggleRatcheting={onToggleRatcheting}
            onArchive={onArchive}
          />
        </div>
        {summary &&
          summary !== status.label &&
          (action ? (
            <p className="text-sm [overflow-wrap:anywhere]">{summary}</p>
          ) : (
            <CardSummary
              key={summary}
              text={summary}
              title={
                workspace.conversationSummary
                  ? getConversationSummaryTitle(workspace.conversationSummary)
                  : summary
              }
            />
          ))}
        <CardStatus
          workspace={workspace}
          status={status}
          prose={Boolean(question) || isTurnHandoff(status.code)}
        />
        {isWorkspaceArchiveIncomplete(workspace) && (
          <p className="text-xs text-foreground/75">
            The last archive stopped partway. Archive again to finish.
          </p>
        )}
        {sessionRuntimeError && <CardError message={sessionRuntimeError} />}
        {setupError && <CardError message={setupError} />}
        {!selectionMode && <CardActions workspace={workspace} projectSlug={projectSlug} />}
        <div className="flex items-center justify-end gap-2 empty:hidden">
          <CardMetaLine workspace={workspace} projectSlug={projectSlug} showBranch={showBranch} />
          {!selectionMode && status.needsUser && (
            <MarkAttentionDone workspace={workspace} variant="outline" />
          )}
        </div>
      </CardContent>
    </Card>
  );
});
