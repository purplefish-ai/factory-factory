import { useMemo } from 'react';
import {
  HeaderLeftExtraSlot,
  HeaderLeftStartSlot,
  HeaderRightSlot,
  HeaderRightEndSlot,
  useAppHeader,
} from '@/client/components/app-header-context';
import { MarkAttentionDone } from '@/client/components/mark-attention-done';
import { useProjectBySlug } from '@/client/data/project-queries';
import { useProjectWorkspaceQuery } from '@/client/data/use-project-workspace-query';
import {
  RunScriptButton,
  RunScriptPortBadge,
  WorkspaceParentLink,
  WorkspaceFamilyMenu,
} from '@/client/features/workspace';
import { ProjectHeaderNavigation } from '@/client/layouts/app-shell/project-header';
import { runInBackground } from '@/client/lib/background-task';
import { isChiefOfStaffKind } from '@/client/lib/project-kind';
import { useIsMobile } from '@/hooks/use-mobile';
import { useWorkspaceProjectNavigation } from './use-workspace-project-navigation';
import {
  ToggleRightPanelButton,
  WorkspaceHeaderOverflowMenu,
  type WorkspaceHeaderProps,
  WorkspaceIssueLink,
  WorkspacePrAction,
  WorkspacePrChip,
  WorkspaceSwitcherDropdown,
} from './workspace-detail-header/index';

/**
 * The workspace's project's Needs attention and Working counts, from the same
 * list the workspace switcher groups, so they also show for archived projects.
 */
function useProjectBoardCounts(projectId: string) {
  const { data } = useProjectWorkspaceQuery(projectId);
  return useMemo(() => {
    if (!data) {
      return undefined;
    }
    let working = 0;
    let waiting = 0;
    for (const workspace of data.workspaces) {
      if (workspace.kanbanColumn === 'WORKING') {
        working += 1;
      } else if (workspace.kanbanColumn === 'WAITING') {
        waiting += 1;
      }
    }
    return { working, waiting };
  }, [data]);
}

/**
 * Component that injects workspace header content into the app-level header
 * via portal slots. Rendered inside WorkspaceDetailContainer.
 *
 * Inline controls are the ones used on most visits: the dev server, the PR chip
 * (with Create PR before a PR exists), and at wide widths the issue and port.
 * Everything else, including rename, details, provider settings, the GitHub
 * branch and archive, lives in "More actions" at every width. Controls
 * that collapse into that menu carry `data-header-inline` so the menu only
 * repeats them when they are hidden. The IDE action stays in the menu at every
 * width.
 */
export function WorkspaceDetailHeaderSlot({
  attentionChatId,
  workspace,
  workspaceId,
  availableIdes,
  preferredIde,
  openInIde,
  archivePending,
  onArchiveRequest,
  handleQuickAction,
  running,
  isCreatingSession,
  hasChanges,
}: WorkspaceHeaderProps) {
  const isMobile = useIsMobile();
  const { slug, projects } = useWorkspaceProjectNavigation();
  const routeProject = useProjectBySlug(slug);
  const boardCounts = useProjectBoardCounts(workspace.projectId);
  // The Chief of Staff repository is private and local: no PRs, issues or remote.
  const isChiefOfStaff = isChiefOfStaffKind(
    (routeProject.data ?? projects?.find((candidate) => candidate.slug === slug))?.kind
  );

  const isArchived = workspace.status === 'ARCHIVED' || workspace.status === 'ARCHIVING';
  const hasFamily = Boolean(workspace.parentWorkspace || workspace.childWorkspaceCount);
  const runQuickAction = (name: string, prompt: string) => {
    runInBackground(handleQuickAction(name, prompt), "Couldn't run quick action.");
  };
  const prAction = (renderAsMenuItem: boolean) => (
    <WorkspacePrAction
      renderAsMenuItem={renderAsMenuItem}
      workspace={workspace}
      hasChanges={hasChanges}
      running={running}
      isCreatingSession={isCreatingSession}
      handleQuickAction={runQuickAction}
    />
  );

  useAppHeader({ title: '' });

  return (
    <>
      <HeaderLeftStartSlot>
        <div data-workspace-header className="flex min-w-0 flex-1 items-center gap-0.5">
          <div
            className={
              hasFamily
                ? 'min-w-[calc(3rem+26px)] max-w-[25%] shrink md:min-w-0'
                : 'min-w-[calc(3rem+26px)] max-w-[30%] shrink md:min-w-0 md:max-w-[40%]'
            }
          >
            <ProjectHeaderNavigation
              showTrailingSlash={!(hasFamily && isMobile)}
              triggerId="workspace-detail-project-select"
              boardCounts={boardCounts}
              project={
                routeProject.data ??
                projects?.find((candidate) => candidate.slug === slug) ?? {
                  id: workspace.projectId,
                  slug,
                  name: slug,
                }
              }
            />
          </div>
          {workspace.parentWorkspace && (
            <WorkspaceParentLink
              parent={workspace.parentWorkspace}
              projectId={workspace.projectId}
              breadcrumb
            />
          )}
          <div className="flex min-w-0 flex-1 items-center gap-0.5">
            <WorkspaceSwitcherDropdown
              projectSlug={slug}
              projectId={workspace.projectId}
              currentWorkspaceId={workspaceId}
              compact={hasFamily}
              currentWorkspaceName={workspace.name}
              currentBranchName={workspace.branchName}
            />
          </div>
          {hasFamily && !isMobile && (
            <WorkspaceFamilyMenu
              key={workspaceId}
              workspace={workspace}
              projectSlug={slug}
              iconOnly={isMobile}
            />
          )}
        </div>
      </HeaderLeftStartSlot>
      <HeaderLeftExtraSlot>
        {hasFamily && isMobile && (
          <WorkspaceFamilyMenu
            key={workspaceId}
            workspace={workspace}
            projectSlug={slug}
            iconOnly
          />
        )}
        <div className="hidden @[72rem]/header:flex shrink-0 items-center gap-2">
          {isChiefOfStaff ? null : (
            <div data-header-inline="issue" className="flex">
              <WorkspaceIssueLink workspace={workspace} />
            </div>
          )}
          <RunScriptPortBadge workspaceId={workspaceId} />
        </div>
      </HeaderLeftExtraSlot>
      <HeaderRightSlot>
        <div className="flex shrink-0 items-center gap-0.5">
          {!isMobile && attentionChatId && (
            <MarkAttentionDone workspace={workspace} chat={attentionChatId} />
          )}
          {isChiefOfStaff ? null : <RunScriptButton workspaceId={workspaceId} />}
          {isChiefOfStaff ? null : (
            <>
              <div data-header-inline="create-pr" className="hidden @[48rem]/header:flex">
                {prAction(false)}
              </div>
              <WorkspacePrChip workspace={workspace} workspaceId={workspaceId} />
            </>
          )}
          <WorkspaceHeaderOverflowMenu
            isArchived={isArchived}
            workspace={workspace}
            workspaceId={workspaceId}
            availableIdes={availableIdes}
            preferredIde={preferredIde}
            openInIde={openInIde}
            archivePending={archivePending}
            onArchiveRequest={onArchiveRequest}
            statusContent={(isInline) => (
              <>
                {isMobile && attentionChatId && (
                  <MarkAttentionDone workspace={workspace} chat={attentionChatId} variant="menu" />
                )}
                {!(isChiefOfStaff || isInline('create-pr')) && prAction(true)}
                {!(isChiefOfStaff || isInline('issue')) && (
                  <WorkspaceIssueLink workspace={workspace} renderAsMenuItem />
                )}
              </>
            )}
          />
        </div>
      </HeaderRightSlot>
      <HeaderRightEndSlot>
        <ToggleRightPanelButton />
      </HeaderRightEndSlot>
    </>
  );
}
