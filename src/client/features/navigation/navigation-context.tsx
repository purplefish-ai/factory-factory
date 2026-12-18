import type { inferRouterOutputs } from '@trpc/server';
import {
  type Context,
  createContext,
  type ReactNode,
  type RefObject,
  useContext,
  useMemo,
  useRef,
} from 'react';
import type { AppRouter } from '@/client/data/trpc';
import type { IssueProvider } from '@/shared/core';
import type { ProjectKind } from '@/shared/core/enums';
import type { WorkspaceSummary } from '@/shared/workspace-summary';

export type NavigationProject = inferRouterOutputs<AppRouter>['project']['list'][number];

/** The active projects and the global selection. */
export interface NavigationProjectsState {
  projects: NavigationProject[] | undefined;
  projectsError: { message: string } | null;
  selectedProjectSlug: string;
  selectedProjectId: string | undefined;
  issueProvider: IssueProvider;
  /** Absent means a code project. */
  projectKind?: ProjectKind;
}

/** Navigation commands. They keep one identity, so they never re-render a consumer. */
export interface NavigationActions {
  selectProjectSlug: (slug: string) => void;
  refetchProjects: () => Promise<unknown>;
}

export interface NavigationWorkspacesError {
  message: string;
  isRetrying: boolean;
  retry: () => void;
}

/** The selected project's live workspace list; it changes with every snapshot. */
export interface NavigationWorkspacesState {
  serverWorkspaces: WorkspaceSummary<Date>[] | undefined;
  /** Present only after a failed load, so the sidebar can tell it from an empty list. */
  serverWorkspacesError?: NavigationWorkspacesError;
  unreadMailCounts?: Record<string, number>;
  currentWorkspaceId: string | undefined;
}

export interface AgentsSummary {
  totalCount: number;
  failedCount: number;
}

export interface BoardCounts {
  working: number;
  waiting: number;
}

/** Badge counts, which change far less often than the workspaces they count. */
export interface NavigationSummary {
  reviewCount: number;
  agentsSummary: AgentsSummary | undefined;
  /** The selected project's Working and Waiting counts, once its workspaces have loaded. */
  boardCounts: BoardCounts | undefined;
}

/** Everything the navigation contexts serve, as one object for providers and fixtures. */
export type AppNavigationData = NavigationProjectsState &
  NavigationActions &
  NavigationWorkspacesState &
  Omit<NavigationSummary, 'boardCounts'>;

const ProjectsContext = createContext<NavigationProjectsState | null>(null);
const ActionsContext = createContext<NavigationActions | null>(null);
const WorkspacesContext = createContext<NavigationWorkspacesState | null>(null);
// Shortcuts need the visible chat at invocation time. A URL or stored tab can
// be stale, and changing chats shouldn't re-render the workspace list.
const ActiveChatContext = createContext<RefObject<string | null> | null>(null);

export function useActiveChatRef() {
  return useContext(ActiveChatContext);
}

const SummaryContext = createContext<NavigationSummary | null>(null);

function useRequiredContext<T>(context: Context<T | null>, hook: string): T {
  const value = useContext(context);
  if (!value) {
    throw new Error(`${hook} must be used within an AppNavigationProvider`);
  }
  return value;
}

/** Projects and the selection; workspace snapshots do not re-render the consumer. */
export function useNavigationProjects(): NavigationProjectsState {
  return useRequiredContext(ProjectsContext, 'useNavigationProjects');
}

export function useNavigationActions(): NavigationActions {
  return useRequiredContext(ActionsContext, 'useNavigationActions');
}

/** The selected project's workspaces; the consumer re-renders on every snapshot. */
export function useNavigationWorkspaces(): NavigationWorkspacesState {
  return useRequiredContext(WorkspacesContext, 'useNavigationWorkspaces');
}

export function useNavigationSummary(): NavigationSummary {
  return useRequiredContext(SummaryContext, 'useNavigationSummary');
}

function countBoard(workspaces: WorkspaceSummary<Date>[] | undefined) {
  if (workspaces === undefined) {
    return undefined;
  }
  let working = 0;
  let waiting = 0;
  for (const workspace of workspaces) {
    if (workspace.kanbanColumn === 'WORKING') {
      working += 1;
    } else if (workspace.kanbanColumn === 'WAITING') {
      waiting += 1;
    }
  }
  return { working, waiting };
}

/**
 * Serves navigation data through four contexts, each memoized on its own
 * fields, so a consumer re-renders only when the part it reads changes. The
 * app layout feeds it live data through `AppNavigationProvider`; stories and
 * tests pass a fixture.
 */
export function AppNavigationDataProvider({
  value,
  children,
}: {
  value: AppNavigationData;
  children?: ReactNode;
}) {
  const {
    projects,
    projectsError,
    selectedProjectSlug,
    selectedProjectId,
    issueProvider,
    projectKind,
    selectProjectSlug,
    refetchProjects,
    serverWorkspaces,
    serverWorkspacesError,
    unreadMailCounts,
    currentWorkspaceId,
    reviewCount,
    agentsSummary,
  } = value;
  const activeChat = useRef<string | null>(null);
  const projectsState = useMemo(
    () => ({
      projects,
      projectsError,
      selectedProjectSlug,
      selectedProjectId,
      issueProvider,
      projectKind,
    }),
    [projects, projectsError, selectedProjectSlug, selectedProjectId, issueProvider, projectKind]
  );
  const actions = useMemo(
    () => ({ selectProjectSlug, refetchProjects }),
    [selectProjectSlug, refetchProjects]
  );
  const workspacesErrorMessage = serverWorkspacesError?.message;
  const workspacesErrorRetrying = serverWorkspacesError?.isRetrying;
  const workspacesErrorRetry = serverWorkspacesError?.retry;
  const workspaces = useMemo(
    () => ({
      serverWorkspaces,
      ...(workspacesErrorMessage === undefined ||
      workspacesErrorRetrying === undefined ||
      workspacesErrorRetry === undefined
        ? {}
        : {
            serverWorkspacesError: {
              message: workspacesErrorMessage,
              isRetrying: workspacesErrorRetrying,
              retry: workspacesErrorRetry,
            },
          }),
      ...(unreadMailCounts ? { unreadMailCounts } : {}),
      currentWorkspaceId,
    }),
    [
      serverWorkspaces,
      workspacesErrorMessage,
      workspacesErrorRetrying,
      workspacesErrorRetry,
      unreadMailCounts,
      currentWorkspaceId,
    ]
  );
  const counts = countBoard(serverWorkspaces);
  const working = counts?.working;
  const waiting = counts?.waiting;
  const summary = useMemo(
    () => ({
      reviewCount,
      agentsSummary,
      boardCounts:
        working === undefined || waiting === undefined ? undefined : { working, waiting },
    }),
    [reviewCount, agentsSummary, working, waiting]
  );
  return (
    <ActionsContext value={actions}>
      <ProjectsContext value={projectsState}>
        <SummaryContext value={summary}>
          <WorkspacesContext value={workspaces}>
            <ActiveChatContext value={activeChat}>{children}</ActiveChatContext>
          </WorkspacesContext>
        </SummaryContext>
      </ProjectsContext>
    </ActionsContext>
  );
}
