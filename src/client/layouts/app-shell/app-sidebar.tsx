import { ArrowSquareOutIcon } from '@phosphor-icons/react/dist/csr/ArrowSquareOut';
import { CaretRightIcon } from '@phosphor-icons/react/dist/csr/CaretRight';
import { DotOutlineIcon } from '@phosphor-icons/react/dist/csr/DotOutline';
import { GearIcon } from '@phosphor-icons/react/dist/csr/Gear';
import { GitPullRequestIcon } from '@phosphor-icons/react/dist/csr/GitPullRequest';
import { KanbanIcon } from '@phosphor-icons/react/dist/csr/Kanban';
import { PlusIcon } from '@phosphor-icons/react/dist/csr/Plus';
import { RobotIcon } from '@phosphor-icons/react/dist/csr/Robot';
import { WarningIcon } from '@phosphor-icons/react/dist/csr/Warning';
import { XIcon } from '@phosphor-icons/react/dist/csr/X';
import {
  lazy,
  memo,
  type ReactNode,
  Suspense,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from 'react';
import { Link, useLocation, useNavigate } from 'react-router';
import { z } from 'zod';
import { Loading } from '@/client/components/loading';
import {
  PendingRequestIcon,
  PendingRequestIndicator,
} from '@/client/components/pending-request-icon';
import { QueryErrorState, QueryRefreshError } from '@/client/components/query-error-state';
import { ErrorBoundary } from '@/client/error-boundary';
import { WorkspaceCreationImageDropZone } from '@/client/features/kanban/workspace-creation-image-drop-zone';
import {
  type AgentsSummary,
  type NavigationSummary,
  type NavigationWorkspacesState,
  useNavigationProjects,
  useNavigationSummary,
  useNavigationWorkspaces,
} from '@/client/features/navigation';
import {
  ProjectIssuesState,
  type ProjectIssuesStatus,
  useProjectIssues,
} from '@/client/features/project-issues';
import { usePersistedState } from '@/client/hooks/use-persisted-state';
import type { ServerWorkspace } from '@/client/layouts/app-shell/sidebar-workspace';
import type { NormalizedIssue } from '@/client/lib/issue-normalization';
import {
  getPendingRequestPresentation,
  summarizePendingRequests,
} from '@/client/lib/pending-request-presentation';
import {
  getProjectSection,
  getProjectSectionPath,
  getProjectSlugFromPath,
  isProjectBoardPath,
  type ProjectSection,
} from '@/client/lib/project-navigation';
import { captureSidebarArrows } from '@/client/lib/shortcut-registry';
import { visiblePendingRequestType } from '@/client/lib/workspace-attention';
import { getWorkspacePath } from '@/client/lib/workspace-navigation';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet';
import {
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarSeparator,
  useSidebar,
} from '@/components/ui/sidebar';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { cn } from '@/lib/utils';
import { Logo } from './logo';
import { ThemeToggle } from './theme-toggle';
import { useSidebarResize } from './use-sidebar-resize';
import { WorkspaceItemContent } from './workspace-item-content';
import { groupWorkspacesForSidebar } from './workspace-sidebar-grouping';

// The creation form pulls in launch controls, draft storage and the composer;
// load it on the first "+" click or image drop instead of at startup.
const InlineWorkspaceForm = lazy(() =>
  import('@/client/features/kanban/inline-workspace-form').then((module) => ({
    default: module.InlineWorkspaceForm,
  }))
);

const IssueLaunchSheet = lazy(() =>
  import('@/client/features/kanban/issue-launch-sheet').then((module) => ({
    default: module.IssueLaunchSheet,
  }))
);

// =============================================================================
// Workspace item component
// =============================================================================

// Memoized: a snapshot for one workspace keeps the other rows' objects, so only
// the changed row re-renders.
const SidebarWorkspaceItem = memo(function SidebarWorkspaceItem({
  workspace,
  projectSlug,
  activePosition,
  unreadCount,
}: {
  unreadCount?: number;
  workspace: ServerWorkspace;
  projectSlug: string;
  activePosition?: number;
}) {
  const isActive = activePosition !== undefined;
  const row = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (activePosition !== undefined) {
      row.current?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
    }
  }, [activePosition]);
  return (
    <SidebarMenuItem>
      {/* The row is styled as a menu button, but its link is the stretched
          workspace name, so the issue and PR links are not nested inside it. */}
      <SidebarMenuButton asChild isActive={isActive} className="relative h-auto py-1.5 px-2">
        <div ref={row}>
          <WorkspaceItemContent
            workspace={workspace}
            unreadCount={unreadCount}
            to={getWorkspacePath(projectSlug, workspace)}
            isCurrent={isActive}
          />
        </div>
      </SidebarMenuButton>
    </SidebarMenuItem>
  );
});

// =============================================================================
// Issue item component
// =============================================================================

function SidebarIssueItem({ issue, onLaunch }: { issue: NormalizedIssue; onLaunch: () => void }) {
  return (
    <SidebarMenuItem>
      <div className="flex items-center">
        <SidebarMenuButton
          onClick={onLaunch}
          className="h-auto py-1.5 px-2"
          aria-label={`Start ${issue.title}`}
        >
          <div className="flex items-center gap-2 min-w-0">
            <DotOutlineIcon className="size-3 shrink-0 text-muted-foreground" />
            <span className="truncate text-sm">{issue.title}</span>
            <span className="text-xs font-medium text-muted-foreground shrink-0 ml-auto">
              {issue.displayId}
            </span>
          </div>
        </SidebarMenuButton>
        <a
          href={issue.url}
          target="_blank"
          rel="noopener noreferrer"
          aria-label={`Open ${issue.displayId} externally`}
          className="p-2"
        >
          <ArrowSquareOutIcon className="size-3" />
        </a>
      </div>
    </SidebarMenuItem>
  );
}

// =============================================================================
// Sidebar groups
// =============================================================================

function EmptyPlaceholder({ text }: { text: string }) {
  return <p className="px-4 py-1.5 text-xs text-muted-foreground/50">{text}</p>;
}

const DONE_EXPANDED_STORAGE_PREFIX = 'sidebar-done-expanded:';

function WorkspaceGroup({
  collapsible = false,
  expandedStorageKey = null,
  offset,
  label,
  indicator,
  workspaces,
  projectSlug,
  currentWorkspaceId,
  emptyText,
  unreadMailCounts,
}: {
  unreadMailCounts?: Record<string, number>;
  label: string;
  collapsible?: boolean;
  /** Where a collapsible group remembers whether it is expanded; `null` keeps it in memory. */
  expandedStorageKey?: string | null;
  /** Beside the label, such as Waiting's needs-you icon. */
  indicator?: ReactNode;
  workspaces: ServerWorkspace[];
  projectSlug: string;
  currentWorkspaceId: string | undefined;
  offset: number;
  emptyText: string;
}) {
  const [expanded, setExpanded] = usePersistedState(expandedStorageKey, z.boolean(), false);
  const open = !collapsible || expanded || workspaces.length === 0;
  // Keep the current workspace reachable without expanding the whole history.
  const rows = open ? workspaces : workspaces.filter((ws) => ws.id === currentWorkspaceId);
  return (
    <SidebarGroup>
      {collapsible && workspaces.length > 0 ? (
        <SidebarGroupLabel asChild>
          <button
            type="button"
            aria-expanded={open}
            onClick={() => setExpanded(!expanded)}
            className="gap-1.5 hover:bg-sidebar-accent"
          >
            {label}
            <CaretRightIcon
              aria-hidden
              className={cn('transition-transform', open && 'rotate-90')}
            />
          </button>
        </SidebarGroupLabel>
      ) : (
        <SidebarGroupLabel className="gap-1.5">
          {label}
          {indicator}
        </SidebarGroupLabel>
      )}
      {(open || rows.length > 0) && (
        <SidebarGroupContent>
          {workspaces.length === 0 ? (
            <EmptyPlaceholder text={emptyText} />
          ) : (
            <SidebarMenu>
              {rows.map((ws, index) => (
                <SidebarWorkspaceItem
                  key={ws.id}
                  workspace={ws}
                  unreadCount={unreadMailCounts?.[ws.id]}
                  projectSlug={projectSlug}
                  activePosition={ws.id === currentWorkspaceId ? offset + index : undefined}
                />
              ))}
            </SidebarMenu>
          )}
        </SidebarGroupContent>
      )}
    </SidebarGroup>
  );
}

/** A failed list load must not read as three empty groups. */
function WorkspaceGroups({
  workspaces,
  selectedProjectId,
  selectedProjectSlug,
  working,
  waiting,
  waitingPending,
  done,
}: {
  workspaces: NavigationWorkspacesState;
  selectedProjectId: string | undefined;
  selectedProjectSlug: string;
  working: ServerWorkspace[];
  waiting: ServerWorkspace[];
  /** From `summarizePendingRequests`, marking the group when a workspace needs the user. */
  waitingPending: string | null;
  done: ServerWorkspace[];
}) {
  const error = workspaces.serverWorkspacesError;
  // Without a selected project the list is not requested, so its groups stay empty.
  if (workspaces.serverWorkspaces === undefined && selectedProjectId) {
    return error ? (
      <QueryErrorState
        title="Couldn't load workspaces"
        error={error}
        onRetry={error.retry}
        isRetrying={error.isRetrying}
        className="p-2"
      />
    ) : (
      <Loading size="compact" message="Loading workspaces…" />
    );
  }
  const groupProps = {
    projectSlug: selectedProjectSlug,
    currentWorkspaceId: workspaces.currentWorkspaceId,
    unreadMailCounts: workspaces.unreadMailCounts,
  };
  return (
    <>
      {error ? (
        <QueryRefreshError
          title="Couldn't refresh workspaces"
          error={error}
          onRetry={error.retry}
          isRetrying={error.isRetrying}
        />
      ) : null}
      <WorkspaceGroup
        label="Needs attention"
        indicator={<PendingRequestIndicator pending={waitingPending} />}
        offset={0}
        workspaces={waiting}
        emptyText="Nothing needs attention"
        {...groupProps}
      />
      <WorkspaceGroup
        label="Working"
        offset={waiting.length}
        workspaces={working}
        emptyText="No active workspaces"
        {...groupProps}
      />
      <WorkspaceGroup
        key={selectedProjectSlug}
        label="Done"
        collapsible
        expandedStorageKey={
          selectedProjectId ? `${DONE_EXPANDED_STORAGE_PREFIX}${selectedProjectId}` : null
        }
        offset={waiting.length + working.length}
        workspaces={done}
        emptyText="No completed workspaces"
        {...groupProps}
      />
    </>
  );
}

function IssueGroup({
  issues,
  status,
  error,
  projectSlug,
  onRetry,
  isRetrying,
  onLaunch,
}: {
  issues: NormalizedIssue[] | undefined;
  status: ProjectIssuesStatus | undefined;
  error?: string | null;
  projectSlug: string;
  onRetry: () => void;
  isRetrying?: boolean;
  onLaunch: (issue: NormalizedIssue) => void;
}) {
  if (!issues?.length) {
    return null;
  }

  return (
    <SidebarGroup>
      <SidebarGroupLabel>Todo</SidebarGroupLabel>
      <SidebarGroupContent>
        {status === 'error' && (
          <ProjectIssuesState
            status={status}
            error={error}
            projectSlug={projectSlug}
            onRetry={onRetry}
            isRetrying={isRetrying}
          />
        )}
        <SidebarMenu>
          {issues.map((issue) => (
            <SidebarIssueItem key={issue.id} issue={issue} onLaunch={() => onLaunch(issue)} />
          ))}
        </SidebarMenu>
      </SidebarGroupContent>
    </SidebarGroup>
  );
}

// =============================================================================
// Sidebar content (shared between desktop and mobile)
// =============================================================================

function AgentNavigationBadge({
  summary,
  descriptionId,
}: {
  summary: AgentsSummary | undefined;
  descriptionId: string;
}) {
  if (!summary) {
    return null;
  }
  const description = `${summary.totalCount} ${summary.totalCount === 1 ? 'automation' : 'automations'}${summary.failedCount > 0 ? `, ${summary.failedCount} with a failed last completed run` : ''}`;
  return (
    <>
      <Badge
        data-agent-count
        aria-hidden="true"
        variant={summary.failedCount > 0 ? 'danger' : 'secondary'}
        size="count"
        className="ml-auto"
      >
        {summary.failedCount > 0 ? <WarningIcon className="size-3" /> : null}
        {summary.totalCount}
      </Badge>
      <span id={descriptionId} className="sr-only">
        {description}
      </span>
    </>
  );
}

function ProjectFooterLinks({
  selectedProjectId,
  selectedProjectSlug,
  navigationSummary,
  workingCount,
  waitingCount,
  waitingPending,
  onNavigate,
}: {
  selectedProjectId: string | undefined;
  selectedProjectSlug: string;
  navigationSummary: NavigationSummary;
  workingCount: number;
  waitingCount: number;
  /** From `summarizePendingRequests`, so a question shows from any page. */
  waitingPending: string | null;
  onNavigate?: () => void;
}) {
  const { pathname } = useLocation();
  const projectSlug =
    getProjectSlugFromPath(pathname) ?? (selectedProjectId ? selectedProjectSlug : '');
  const activeSection = getProjectSection(pathname);
  const descriptionId = useId();
  const boardDescriptionId = useId();
  const summary = projectSlug ? navigationSummary.agentsSummary : undefined;
  const showBoardCounts =
    Boolean(projectSlug) &&
    projectSlug === selectedProjectSlug &&
    navigationSummary.boardCounts !== undefined;

  // Board is active only on the board itself; on workspace detail routes the
  // workspace row carries the active state instead.
  const boardCountParts = [`Needs attention ${waitingCount}`, `Working ${workingCount}`];
  if (waitingPending) {
    boardCountParts.push(getPendingRequestPresentation(waitingPending).label);
  }

  const isActive = (section: ProjectSection) =>
    section === 'workspaces' ? isProjectBoardPath(pathname) : activeSection === section;
  const badges: Partial<Record<ProjectSection, ReactNode>> = {
    workspaces: showBoardCounts ? (
      <>
        <span className="ml-auto flex shrink-0 gap-1">
          <Badge
            aria-hidden="true"
            variant={waitingPending ? 'attention' : 'secondary'}
            size="count"
          >
            {waitingPending ? (
              <PendingRequestIcon type={waitingPending} className="size-3" />
            ) : null}
            {waitingCount}
          </Badge>
          <Badge aria-hidden="true" variant="secondary" size="count">
            {workingCount}
          </Badge>
        </span>
        <span id={boardDescriptionId} className="sr-only">
          {boardCountParts.join(' ')}
        </span>
      </>
    ) : null,
    agents: <AgentNavigationBadge summary={summary} descriptionId={descriptionId} />,
    reviews:
      projectSlug && navigationSummary.reviewCount > 0 ? (
        <Badge variant="attention" size="count" className="ml-auto">
          {navigationSummary.reviewCount}
        </Badge>
      ) : null,
  };

  const descriptions: Partial<Record<ProjectSection, string>> = {
    workspaces: showBoardCounts ? boardDescriptionId : undefined,
    agents: summary ? descriptionId : undefined,
  };

  return (
    [
      { section: 'workspaces', label: 'Board', Icon: KanbanIcon },
      { section: 'agents', label: 'Automations', Icon: RobotIcon },
      { section: 'reviews', label: 'Reviews', Icon: GitPullRequestIcon },
    ] as const
  ).map(({ section, label, Icon }) => {
    const active = isActive(section);
    const content = (
      <>
        <Icon className="size-4" />
        <span>{label}</span>
        {badges[section]}
      </>
    );
    const button = (
      <SidebarMenuButton asChild={!!projectSlug} disabled={!projectSlug} isActive={active}>
        {projectSlug ? (
          <Link
            to={getProjectSectionPath(projectSlug, section)}
            onClick={onNavigate}
            aria-current={active ? 'page' : undefined}
            aria-label={section === 'agents' || section === 'workspaces' ? label : undefined}
            aria-describedby={descriptions[section]}
          >
            {content}
          </Link>
        ) : (
          content
        )}
      </SidebarMenuButton>
    );
    return (
      <SidebarMenuItem key={section}>
        {section === 'workspaces' && showBoardCounts ? (
          <Tooltip disableHoverableContent>
            <TooltipTrigger asChild>{button}</TooltipTrigger>
            <TooltipContent>{boardCountParts.join(' · ')}</TooltipContent>
          </Tooltip>
        ) : (
          button
        )}
      </SidebarMenuItem>
    );
  });
}

function SidebarInner({
  workspaces,
  navigationSummary,
  selectedProjectSlug,
  issues,
  issuesStatus,
  issuesError,
  isFetchingIssues,
  refetchIssues,
  waiting,
  working,
  done,
  selectedProjectId,
  existingWorkspaceNames,
  showNewWorkspaceForm,
  onShowNewWorkspaceFormChange,
  canCreateWorkspace,
  onNavigate,
  showCloseButton,
}: {
  workspaces: NavigationWorkspacesState;
  navigationSummary: NavigationSummary;
  selectedProjectSlug: string;
  issues: NormalizedIssue[] | undefined;
  issuesStatus: ProjectIssuesStatus | undefined;
  issuesError?: string | null;
  isFetchingIssues?: boolean;
  refetchIssues: () => void;
  waiting: ServerWorkspace[];
  working: ServerWorkspace[];
  done: ServerWorkspace[];
  selectedProjectId: string | undefined;
  existingWorkspaceNames: string[];
  showNewWorkspaceForm: boolean;
  onShowNewWorkspaceFormChange: (show: boolean) => void;
  canCreateWorkspace: boolean;
  onNavigate?: () => void;
  showCloseButton: boolean;
}) {
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const [launchIssue, setLaunchIssue] = useState<NormalizedIssue | null>(null);
  const waitingPending = summarizePendingRequests(waiting.map(visiblePendingRequestType));

  return (
    <WorkspaceCreationImageDropZone
      projectId={selectedProjectId}
      disabled={!canCreateWorkspace}
      className="flex flex-col"
      onDropAccepted={() => onShowNewWorkspaceFormChange(true)}
    >
      {showCloseButton && (
        <header className="flex shrink-0 items-center justify-between border-b px-4 min-h-12 pt-[env(safe-area-inset-top)]">
          <span className="text-sm font-semibold">Workspaces</span>
          <Button variant="ghost" size="icon" aria-label="Close sidebar" onClick={onNavigate}>
            <XIcon />
          </Button>
        </header>
      )}

      <SidebarContent className={showCloseButton ? undefined : 'pt-2'}>
        <SidebarGroup className="pb-0">
          <SidebarGroupContent>
            {showNewWorkspaceForm && selectedProjectId ? (
              <div className="px-1">
                <ErrorBoundary variant="compact" title="Couldn't load the new workspace form">
                  <Suspense
                    fallback={<Loading size="compact" message="Loading new workspace form…" />}
                  >
                    <InlineWorkspaceForm
                      projectId={selectedProjectId}
                      existingNames={existingWorkspaceNames}
                      onCancel={() => onShowNewWorkspaceFormChange(false)}
                      onLaunching={(workspaceId) => {
                        onShowNewWorkspaceFormChange(false);
                        if (selectedProjectSlug) {
                          void navigate(
                            `${getProjectSectionPath(selectedProjectSlug, 'workspaces')}/${encodeURIComponent(workspaceId)}`
                          );
                        }
                        onNavigate?.();
                      }}
                      onCreated={(workspaceId) => {
                        onShowNewWorkspaceFormChange(false);
                        if (selectedProjectSlug) {
                          void navigate(
                            `${getProjectSectionPath(selectedProjectSlug, 'workspaces')}/${encodeURIComponent(workspaceId)}`
                          );
                        }
                        onNavigate?.();
                      }}
                    />
                  </Suspense>
                </ErrorBoundary>
              </div>
            ) : (
              <SidebarMenu>
                <SidebarMenuItem>
                  <SidebarMenuButton
                    onClick={() => onShowNewWorkspaceFormChange(true)}
                    disabled={!canCreateWorkspace}
                    className="h-9"
                  >
                    <PlusIcon className="size-4" />
                    <span>New workspace</span>
                  </SidebarMenuButton>
                </SidebarMenuItem>
              </SidebarMenu>
            )}
          </SidebarGroupContent>
        </SidebarGroup>

        <WorkspaceGroups
          workspaces={workspaces}
          selectedProjectId={selectedProjectId}
          selectedProjectSlug={selectedProjectSlug}
          working={working}
          waiting={waiting}
          waitingPending={waitingPending}
          done={done}
        />
        <IssueGroup
          issues={issues}
          status={issuesStatus}
          error={issuesError}
          projectSlug={selectedProjectSlug}
          onRetry={refetchIssues}
          isRetrying={isFetchingIssues}
          onLaunch={setLaunchIssue}
        />
      </SidebarContent>

      {launchIssue && selectedProjectId && (
        <ErrorBoundary variant="compact" title="Couldn't load the issue launch form">
          <Suspense fallback={<Loading size="compact" message="Loading issue launch form…" />}>
            <IssueLaunchSheet
              issue={launchIssue}
              projectId={selectedProjectId}
              open
              onOpenChange={(open) => {
                if (!open) {
                  setLaunchIssue(null);
                }
              }}
            />
          </Suspense>
        </ErrorBoundary>
      )}
      <SidebarSeparator />

      <SidebarFooter>
        <SidebarMenu>
          <ProjectFooterLinks
            selectedProjectId={selectedProjectId}
            selectedProjectSlug={selectedProjectSlug}
            navigationSummary={navigationSummary}
            workingCount={working.length}
            waitingCount={waiting.length}
            waitingPending={waitingPending}
            onNavigate={onNavigate}
          />
          <SidebarMenuItem>
            <div className="flex items-center gap-1">
              <SidebarMenuButton
                asChild
                isActive={pathname === '/admin' || pathname?.startsWith('/admin/')}
                className="flex-1"
              >
                <Link to="/admin" onClick={onNavigate}>
                  <GearIcon className="size-4" />
                  <span>Settings</span>
                </Link>
              </SidebarMenuButton>
              <ThemeToggle />
            </div>
          </SidebarMenuItem>
        </SidebarMenu>

        <div className="pb-2" />

        <SidebarSeparator />

        <div className="flex justify-center px-3 pb-2 pt-1">
          <Logo iconClassName="size-8" textClassName="text-base" />
        </div>
      </SidebarFooter>
    </WorkspaceCreationImageDropZone>
  );
}

// =============================================================================
// Main sidebar component
// =============================================================================

// Memoized: it takes no props, so it re-renders for the navigation contexts it
// reads and its own state, never with the shell around it.
export const AppSidebar = memo(function AppSidebar() {
  const { selectedProjectId, selectedProjectSlug, issueProvider } = useNavigationProjects();
  const workspaces = useNavigationWorkspaces();
  const navigationSummary = useNavigationSummary();
  const { serverWorkspaces } = workspaces;
  const { key: navigationKey } = useLocation();
  const previousNavigation = useRef(navigationKey);
  const { open, openMobile, setOpenMobile, isMobile } = useSidebar();
  const visible = isMobile ? openMobile : open;
  useEffect(() => (visible ? captureSidebarArrows() : undefined), [visible]);
  const { width: sidebarWidth, isResizing, onResizePointerDown } = useSidebarResize(open);

  // The new workspace form belongs to the selected project.
  const [formProjectId, setFormProjectId] = useState(selectedProjectId);
  const [showNewWorkspaceForm, setShowNewWorkspaceForm] = useState(false);
  if (formProjectId !== selectedProjectId) {
    setFormProjectId(selectedProjectId);
    setShowNewWorkspaceForm(false);
  }

  // Auto-close the mobile sheet on route navigation. The sheet's state belongs
  // to SidebarProvider, so this cannot happen while rendering.
  useEffect(() => {
    if (navigationKey !== previousNavigation.current) {
      setOpenMobile(false);
    }
    previousNavigation.current = navigationKey;
  }, [navigationKey, setOpenMobile]);

  // Fetch issues for the Todo section
  const {
    issues,
    status: issuesStatus,
    error: issuesError,
    isFetching: isFetchingIssues,
    refetch: refetchIssues,
  } = useProjectIssues(selectedProjectId, issueProvider, {
    workspaceIssueLinks: serverWorkspaces,
  });

  // Share group order across the desktop sidebar and mobile sheet.
  const { waiting, working, done } = useMemo(() => {
    return groupWorkspacesForSidebar(serverWorkspaces ?? []);
  }, [serverWorkspaces]);

  const sharedProps = {
    workspaces,
    navigationSummary,
    selectedProjectSlug,
    issues,
    issuesStatus,
    issuesError,
    isFetchingIssues,
    refetchIssues: () => {
      void refetchIssues();
    },
    waiting,
    working,
    done,
    selectedProjectId,
    existingWorkspaceNames: serverWorkspaces?.map((workspace) => workspace.name) ?? [],
    showNewWorkspaceForm,
    onShowNewWorkspaceFormChange: setShowNewWorkspaceForm,
    canCreateWorkspace: Boolean(selectedProjectId && selectedProjectSlug),
  };

  // Mobile: Sheet overlay
  if (isMobile) {
    return (
      <Sheet open={openMobile} onOpenChange={setOpenMobile}>
        <SheetContent
          data-workspace-sidebar=""
          side="left"
          className="w-screen max-w-none p-0 bg-sidebar text-sidebar-foreground [&>button]:hidden"
        >
          <SheetHeader className="sr-only">
            <SheetTitle>Navigation</SheetTitle>
            <SheetDescription>App navigation sidebar</SheetDescription>
          </SheetHeader>
          <div className="flex h-full flex-col">
            <SidebarInner
              {...sharedProps}
              showCloseButton
              onNavigate={() => setOpenMobile(false)}
            />
          </div>
        </SheetContent>
      </Sheet>
    );
  }

  // Desktop: animated div that pushes content via flex layout
  return (
    <div
      className={cn(
        'shrink-0 overflow-hidden transition-[width] duration-150 ease-out motion-reduce:transition-none',
        isResizing && 'duration-0'
      )}
      style={{ width: open ? `${sidebarWidth}px` : '0px' }}
    >
      <div
        className="relative flex h-full flex-col border-r bg-sidebar text-sidebar-foreground"
        style={{ width: `${sidebarWidth}px` }}
      >
        <SidebarInner {...sharedProps} showCloseButton={false} />
        {open && (
          <button
            type="button"
            aria-label="Resize sidebar"
            className="absolute inset-y-0 right-0 z-30 w-3 cursor-col-resize touch-none bg-transparent hover:bg-sidebar-border/40 [--touch-target-size:0px]"
            onPointerDown={onResizePointerDown}
          />
        )}
      </div>
    </div>
  );
});
