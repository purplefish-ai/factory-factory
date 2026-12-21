import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { TRPCClientError } from '@trpc/client';
import { observable } from '@trpc/server/observable';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router';
import { AppHeaderProvider, useAppHeader } from '@/client/components/app-header-context';
import { useProjectList } from '@/client/data/project-queries';
import { trpc } from '@/client/data/trpc';
import { hostLoadWindowResponse } from '@/client/features/host-metrics/host-load.story-fixtures';
import { AppNavigationDataProvider, type AppNavigationData } from '@/client/features/navigation';
import { WorkspacePanelProvider } from '@/client/features/workspace';
import { AppHeader } from '@/client/layouts/app-shell/app-header';
import { ProjectHeader } from '@/client/layouts/app-shell/project-header';
import { SidebarProvider } from '@/components/ui/sidebar';
import { TooltipProvider } from '@/components/ui/tooltip';
import { WorkspaceDetailHeaderSlot } from './projects/workspaces/workspace-detail-header.js';
import type { WorkspaceHeaderWorkspace } from './projects/workspaces/workspace-detail-header/types';

const project = {
  id: 'header-project',
  slug: 'header-project',
  name: 'Factory Factory with an exceptionally long project name',
};
const workspace: Partial<WorkspaceHeaderWorkspace> & { id: string } = {
  id: 'header-workspace',
  projectId: project.id,
  childWorkspaceCount: 0,
  name: 'A deliberately long workspace title for responsive header regression coverage',
  branchName: 'purplefish-ai/our-projects-page-long-workspace-branch',
  status: 'READY',
  worktreePath: '/fixture/worktree',
  description: 'Frontend-only header fixture.',
  initialPrompt: null,
  defaultSessionProvider: 'WORKSPACE_DEFAULT',
  ratchetEnabled: true,
  ratchetState: 'IDLE',
  prs: [
    {
      id: 'header-pr',
      url: 'https://github.com/example/repo/pull/2643',
      number: 2643,
      title: 'Compact workspace header',
      headRefName: 'fixture-previous-branch',
      baseRefName: 'main',
      state: 'MERGED',
      reviewState: null,
      ciStatus: 'SUCCESS',
      hasMergeConflict: false,
      syncedAt: null,
    },
  ],
  prState: 'MERGED',
  prSummary: {
    totalCount: 1,
    openCount: 0,
    hasNonterminal: false,
    state: 'MERGED',
    ciStatus: 'SUCCESS',
    hasMergeConflict: false,
    ratchetState: 'MERGED',
  },
  sidebarStatus: { activityState: 'IDLE', ciState: 'MERGED' },
  prMonitoring: {
    deliveryMode: 'MAIN',
    enabled: true,
    recipientSessionId: null,
    bindingRevision: 1,
    pauseReason: null,
    pendingEventCount: 0,
  },
  githubIssueNumber: 3456,
  githubIssueUrl: 'https://github.com/example/repo/issues/3456',
};
const familyParent = {
  id: 'family-parent',
  name: 'Authentication refactor across several projects',
  projectId: 'api',
  projectName: 'API',
  projectSlug: 'api',
};
const navigation: AppNavigationData = {
  projects: undefined,
  projectsError: null,
  refetchProjects: () => Promise.reject(new Error('Static fixture')),
  selectedProjectSlug: project.slug,
  selectProjectSlug: () => undefined,
  selectedProjectId: project.id,
  issueProvider: 'GITHUB',
  serverWorkspaces: [],
  reviewCount: 0,
  agentsSummary: undefined,
  currentWorkspaceId: workspace.id,
};
function FixtureNavigation({
  projectsError,
  listedKind,
  children,
}: {
  projectsError: boolean;
  /** When set, the project list names the fixture project with this kind. */
  listedKind?: string;
  children: ReactNode;
}) {
  const [retryCount, setRetryCount] = useState(0);
  const projects = useProjectList({ isArchived: false }, { enabled: false });
  return (
    <AppNavigationDataProvider
      value={{
        ...navigation,
        ...(listedKind
          ? {
              projects: [
                { ...project, kind: listedKind },
              ] as unknown as AppNavigationData['projects'],
            }
          : {}),
        projectsError:
          projectsError && retryCount === 0
            ? TRPCClientError.from(new Error('Project refresh unavailable'))
            : null,
        refetchProjects: () => {
          setRetryCount((count) => count + 1);
          return projects.refetch();
        },
      }}
    >
      {children}
      <output aria-label="Project retry count" className="sr-only">
        {retryCount}
      </output>
    </AppNavigationDataProvider>
  );
}
function GenericHeader() {
  useAppHeader({ title: 'Application settings with an exceptionally long page title' });
  return null;
}
function FixtureHeader({
  variant,
  pendingActions,
}: {
  variant: string | null;
  pendingActions: boolean;
}) {
  if (variant === 'generic') {
    return <GenericHeader />;
  }
  if (variant === 'project') {
    return <ProjectHeader project={project} />;
  }
  return (
    <WorkspaceDetailHeaderSlot
      workspace={
        {
          ...workspace,
          ...(variant === 'family' ? { parentWorkspace: familyParent } : {}),
        } as WorkspaceHeaderWorkspace
      }
      workspaceId={workspace.id}
      availableIdes={[{ id: 'vscode', name: 'VS Code' }]}
      preferredIde="vscode"
      openInIde={{ mutate: () => undefined, isPending: pendingActions }}
      archivePending={pendingActions}
      onArchiveRequest={() => undefined}
      handleQuickAction={async () => undefined}
      running={false}
      isCreatingSession={false}
      hasChanges
    />
  );
}

/** Actual portal/header composition with isolated static reads and no backend writes. */
export function WorkspaceHeaderFixture({
  variant: storyVariant,
  projectsError = false,
  pendingActions = false,
  chiefOfStaff = false,
  projectPending = false,
}: {
  variant?: string;
  projectsError?: boolean;
  pendingActions?: boolean;
  /** The workspace belongs to the built-in Chief of Staff project. */
  chiefOfStaff?: boolean;
  /** The route project's own query never answers; the project list still names its kind. */
  projectPending?: boolean;
} = {}) {
  const [params] = useSearchParams();
  const chiefOfStaffRef = useRef(chiefOfStaff);
  const pendingActionsRef = useRef(pendingActions);
  useEffect(() => {
    pendingActionsRef.current = pendingActions;
  }, [pendingActions]);
  const [queryClient] = useState(
    () => new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } })
  );
  const [client] = useState(() =>
    trpc.createClient({
      links: [
        () =>
          ({ op }) =>
            observable((observer) => {
              if (op.type !== 'query') {
                if (pendingActionsRef.current) {
                  return;
                }
                observer.error(
                  TRPCClientError.from(
                    new Error('Header fixture does not execute workspace actions.')
                  )
                );
                return;
              }
              const data = (() => {
                switch (op.path) {
                  case 'project.getBySlug':
                    if (projectPending) {
                      return new Promise(() => undefined);
                    }
                    return chiefOfStaffRef.current
                      ? { ...project, kind: 'CHIEF_OF_STAFF' }
                      : project;
                  case 'project.getById':
                    return chiefOfStaffRef.current
                      ? { ...project, githubOwner: null, githubRepo: null }
                      : { ...project, githubOwner: 'example', githubRepo: 'repo' };
                  case 'workspace.getRunScriptStatus':
                    return {
                      hasRunScript: true,
                      status: 'RUNNING',
                      port: 5184,
                      runScriptCommand: 'pnpm dev',
                    };
                  case 'workspace.listForProject':
                    return { workspaces: [], reviewCount: 0 };
                  case 'workspace.get':
                    return { ...familyParent, status: 'READY', kanbanColumn: 'WAITING' };
                  case 'workspace.listChildren':
                    return [
                      {
                        ...workspace,
                        projectName: project.name,
                        projectSlug: project.slug,
                        kanbanColumn: 'WORKING',
                      },
                    ];
                  case 'userSettings.get':
                    return { defaultSessionProvider: 'CLAUDE' };
                  case 'admin.checkCLIHealth':
                    return {
                      claude: { isInstalled: true },
                      codex: { isInstalled: true, isAuthenticated: true },
                    };
                  case 'session.listQuickActions':
                    return [
                      {
                        id: 'create-pr',
                        name: 'Create Pull Request',
                        description: 'Open a pull request for this branch',
                        type: 'agent',
                        content: 'Create a pull request for the current branch.',
                      },
                    ];
                  case 'search.githubIssues':
                    return { results: [], errors: [] };
                  case 'admin.getHostMetrics':
                    return hostLoadWindowResponse(24, 43);
                  default:
                    return [];
                }
              })();
              observer.next({ result: { data } });
              observer.complete();
            }),
      ],
    })
  );
  useEffect(() => {
    // The route project's kind decides the header; refetch when the story switches it.
    if (chiefOfStaffRef.current !== chiefOfStaff) {
      chiefOfStaffRef.current = chiefOfStaff;
      void queryClient.invalidateQueries();
    }
  }, [chiefOfStaff, queryClient]);
  useEffect(() => () => queryClient.clear(), [queryClient]);
  return (
    <trpc.Provider client={client} queryClient={queryClient}>
      <QueryClientProvider client={queryClient}>
        <FixtureNavigation
          projectsError={projectsError || params.get('projectsError') === '1'}
          listedKind={chiefOfStaff && projectPending ? 'CHIEF_OF_STAFF' : undefined}
        >
          <SidebarProvider className="h-dvh min-h-0 w-full flex-col">
            <TooltipProvider>
              <AppHeaderProvider>
                <AppHeader />
                <WorkspacePanelProvider workspaceId={workspace.id}>
                  <FixtureHeader
                    variant={storyVariant ?? params.get('header')}
                    pendingActions={pendingActions}
                  />
                </WorkspacePanelProvider>
                <main className="p-4 text-sm text-muted-foreground">Responsive header fixture</main>
              </AppHeaderProvider>
            </TooltipProvider>
          </SidebarProvider>
        </FixtureNavigation>
      </QueryClientProvider>
    </trpc.Provider>
  );
}
