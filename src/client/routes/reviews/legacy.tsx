import { Navigate, useLocation, useSearchParams } from 'react-router';
import { Loading } from '@/client/components/loading';
import { useProjectList } from '@/client/data/project-queries';
import { useNavigationActions, useNavigationProjects } from '@/client/features/navigation';
import { ReviewRouteState } from '@/client/features/reviews/review-route-state';
import { getReviewRepository } from '@/client/features/reviews/use-project-review-requests';
import { getProjectSectionPath } from '@/client/lib/project-navigation';
import { resolveSelectedProjectSlug } from '@/client/lib/project-selection';
import { githubPRPreviewInputSchema } from '@/shared/github-pr-preview';

/** Resolve old repository links before mounting any review details or actions. */
export default function LegacyReviewsRoute() {
  const { projects, projectsError, selectedProjectSlug } = useNavigationProjects();
  const { refetchProjects } = useNavigationActions();
  const [params] = useSearchParams();
  const location = useLocation();
  const repo = params.get('repo');
  if (projectsError) {
    return (
      <ReviewRouteState
        title="Couldn't load projects"
        error={projectsError.message}
        onRetry={() => {
          void refetchProjects();
        }}
      />
    );
  }
  if (!projects) {
    return <Loading message="Loading projects…" />;
  }
  if (repo !== null) {
    return <LegacyRepositoryReviews repo={repo} />;
  }
  const selected = projects.find((project) => project.slug === selectedProjectSlug);
  const slug = selected?.slug ?? resolveSelectedProjectSlug(projects);
  return (
    <Navigate
      replace
      to={slug ? getProjectSectionPath(slug, 'reviews') + location.search : '/projects/new'}
    />
  );
}

function LegacyRepositoryReviews({ repo }: { repo: string }) {
  const { projects, selectedProjectSlug } = useNavigationProjects();
  const location = useLocation();
  const parsed = githubPRPreviewInputSchema.shape.repo.safeParse(repo);
  const repository = parsed.success ? parsed.data.toLowerCase() : null;
  const selected = projects?.find((project) => project.slug === selectedProjectSlug);
  const activeOwner = repository
    ? [selected, ...(projects ?? [])].find(
        (project) => project && getReviewRepository(project) === repository
      )
    : undefined;
  const needsArchived = !!repository && !activeOwner;
  const archived = useProjectList({ isArchived: true }, { enabled: needsArchived });
  if (!repository) {
    return <ReviewRouteState error="Invalid GitHub repository in review link" />;
  }
  if (needsArchived && archived.error) {
    return (
      <ReviewRouteState
        title="Couldn't load archived projects"
        error={archived.error.message}
        onRetry={() => {
          void archived.refetch();
        }}
        isRetrying={archived.isRefetching}
      />
    );
  }
  if (needsArchived && !archived.data) {
    return <Loading message="Loading review project…" />;
  }
  const owner =
    activeOwner ?? archived.data?.find((project) => getReviewRepository(project) === repository);
  return owner ? (
    <Navigate replace to={getProjectSectionPath(owner.slug, 'reviews') + location.search} />
  ) : (
    <ReviewRouteState error="No configured project owns this review repository" />
  );
}
