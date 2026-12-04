import { useCallback, useMemo } from 'react';
import { useLocation, useNavigate } from 'react-router';
import {
  getProjectSectionPath,
  getProjectSlugFromPath,
  getProjectSwitchPath,
} from '@/client/lib/project-navigation';
import { trpc } from '@/client/lib/trpc';
import {
  useNavigationActions,
  useNavigationProjects,
  useNavigationSummary,
} from './navigation-context';

export function useProjectHeaderNavigation() {
  const { pathname, search } = useLocation();
  const navigate = useNavigate();
  const {
    projects,
    projectsError,
    selectedProjectSlug: workspaceProjectSlug,
  } = useNavigationProjects();
  const { selectProjectSlug, refetchProjects } = useNavigationActions();
  const { boardCounts: liveBoardCounts } = useNavigationSummary();
  // Every project's counts cost the server a board read, so the menu asks for
  // them only when it opens.
  const {
    data: projectsWithBoardCounts,
    error: boardCountsError,
    refetch: refetchBoardCounts,
  } = trpc.project.list.useQuery(
    { isArchived: false, includeBoardCounts: true },
    { enabled: false }
  );
  const currentProjectSlug = getProjectSlugFromPath(pathname) ?? workspaceProjectSlug;

  const navigateToProject = useCallback(
    (slug: string) => {
      selectProjectSlug(slug);
      void navigate(getProjectSwitchPath(slug, pathname, search));
    },
    [navigate, pathname, search, selectProjectSlug]
  );

  const handleProjectChange = useCallback(
    (value: string) => {
      if (value === '__manage__') {
        void navigate('/projects');
        return;
      }
      if (value === '__create__') {
        void navigate('/projects/new');
        return;
      }
      navigateToProject(value);
    },
    [navigate, navigateToProject]
  );

  const handleCurrentProjectSelect = useCallback(() => {
    if (!currentProjectSlug) {
      return;
    }
    selectProjectSlug(currentProjectSlug);
    void navigate(getProjectSectionPath(currentProjectSlug, 'workspaces'));
  }, [currentProjectSlug, navigate, selectProjectSlug]);

  const handleProjectMenuOpen = useCallback(() => {
    if (!projectsError) {
      // Query errors appear through the existing retry item, including failed refreshes.
      void Promise.all([refetchProjects(), refetchBoardCounts()]).catch(() => undefined);
    }
  }, [projectsError, refetchProjects, refetchBoardCounts]);

  // The selected project's counts come from its live workspace list; the
  // others from the last menu refresh, hidden once a refresh fails.
  const projectsWithCounts = useMemo(
    () =>
      projects?.map((project) => {
        const boardCounts =
          project.slug === workspaceProjectSlug && liveBoardCounts
            ? liveBoardCounts
            : boardCountsError
              ? undefined
              : projectsWithBoardCounts?.find((candidate) => candidate.id === project.id)
                  ?.boardCounts;
        return boardCounts ? { ...project, boardCounts } : project;
      }),
    [projects, projectsWithBoardCounts, boardCountsError, liveBoardCounts, workspaceProjectSlug]
  );

  return {
    selectedProjectSlug: currentProjectSlug,
    projects: projectsWithCounts,
    handleProjectMenuOpen,
    projectsError,
    refetchProjects,
    handleProjectChange,
    handleCurrentProjectSelect,
  };
}
