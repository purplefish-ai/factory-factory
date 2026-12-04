import { type ReactNode, useEffect, useRef } from 'react';
import { useLocation } from 'react-router';
import { useWorkspaceUnreadCounts } from '@/client/features/inbox';
import {
  getReviewRepository,
  type ReviewProject,
  useProjectReviewRequests,
} from '@/client/hooks/use-project-review-requests';
import { useProjectSnapshotSync } from '@/client/hooks/use-project-snapshot-sync';
import { useProjectWorkspaceQuery } from '@/client/hooks/use-project-workspace-query';
import { useStableCallback } from '@/client/hooks/use-stable-callback';
import { getProjectSlugFromPath } from '@/client/lib/project-navigation';
import { useProjectBySlug, useProjectList } from '@/client/lib/project-queries';
import { trpc } from '@/client/lib/trpc';
import { AppNavigationDataProvider, type NavigationProject } from './navigation-context';
import { useCombinedAgentSummary } from './use-combined-agent-summary';
import { usePRStatusSync } from './use-pr-status-sync';
import { useProjectSelection } from './use-project-selection';
import { useWorkspaceAttention } from './use-workspace-attention';

/**
 * Review requests for the URL project, or the selected one off project routes.
 * A repository change on the same project resets its cached requests, which
 * belong to the previous repository.
 */
function useReviewCount(reviewProject: ReviewProject | undefined) {
  const reviews = useProjectReviewRequests(reviewProject);
  const utils = trpc.useUtils();
  const previousReviewScope = useRef<{ id: string; repository: string | null } | null>(null);
  useEffect(() => {
    if (!reviewProject) {
      return;
    }
    const next = { id: reviewProject.id, repository: getReviewRepository(reviewProject) };
    const previous = previousReviewScope.current;
    previousReviewScope.current = next;
    if (previous && previous.id === next.id && previous.repository !== next.repository) {
      void utils.prReview.listReviewRequests.reset({ projectId: next.id });
    }
  }, [reviewProject, utils]);
  return reviews.prs.filter((pr) => pr.reviewDecision !== 'APPROVED').length;
}

/** The project a project route names, once its metadata matches the URL. */
function useUrlProject(urlSlug: string | null, selectedProject: NavigationProject | undefined) {
  const urlProject = useProjectBySlug(urlSlug);
  return {
    reviewProject: urlSlug ? urlProject.data : selectedProject,
    agentProject: urlSlug
      ? urlProject.data?.slug === urlSlug
        ? urlProject.data
        : undefined
      : selectedProject,
  };
}

/**
 * Owns the app-wide navigation data: the project list and selection, the
 * selected project's live workspaces, and the sidebar badges. It wraps the
 * layout as `children`, so a snapshot re-renders this provider and the
 * consumers of the part that changed, not the layout.
 */
export function AppNavigationProvider({ children }: { children?: ReactNode }) {
  const { pathname } = useLocation();
  const {
    data: projects,
    error: projectsError,
    refetch: refetchProjectList,
  } = useProjectList({ isArchived: false });
  const { selectedProjectSlug, selectProjectSlug } = useProjectSelection(pathname, projects);
  const selectedProject = projects?.find((project) => project.slug === selectedProjectSlug);
  const selectedProjectId = selectedProject?.id;

  const unreadMailCounts = useWorkspaceUnreadCounts(selectedProjectId);
  const { reviewProject, agentProject } = useUrlProject(
    getProjectSlugFromPath(pathname),
    selectedProject
  );
  const reviewCount = useReviewCount(reviewProject);
  const agentsSummary = useCombinedAgentSummary(agentProject?.id);

  const {
    data: projectState,
    error: workspacesError,
    isFetching: isFetchingWorkspaces,
    refetch: refetchWorkspaces,
  } = useProjectWorkspaceQuery(selectedProjectId);
  usePRStatusSync(selectedProjectId);
  // Sync workspace snapshots from WebSocket to React Query cache
  useProjectSnapshotSync(selectedProjectId);

  const currentWorkspaceId = pathname.match(/\/workspaces\/([^/]+)/)?.[1];
  const needsAttention = useWorkspaceAttention(currentWorkspaceId);

  const refetchProjects = useStableCallback(() => refetchProjectList());
  const retryWorkspaces = useStableCallback(() => {
    void refetchWorkspaces();
  });

  return (
    <AppNavigationDataProvider
      value={{
        projects,
        projectsError,
        selectedProjectSlug,
        selectedProjectId,
        issueProvider: selectedProject?.issueProvider ?? 'GITHUB',
        selectProjectSlug,
        refetchProjects,
        serverWorkspaces: projectState?.workspaces,
        ...(workspacesError
          ? {
              serverWorkspacesError: {
                message: workspacesError.message,
                isRetrying: isFetchingWorkspaces,
                retry: retryWorkspaces,
              },
            }
          : {}),
        ...(unreadMailCounts.data ? { unreadMailCounts: unreadMailCounts.data } : {}),
        currentWorkspaceId,
        needsAttention,
        reviewCount,
        agentsSummary,
      }}
    >
      {children}
    </AppNavigationDataProvider>
  );
}
