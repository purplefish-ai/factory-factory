import { useParams } from 'react-router';
import { Loading } from '@/client/components/loading';
import { useProjectBySlug } from '@/client/data/project-queries';
import { ReviewDashboard } from '@/client/features/reviews/review-dashboard';
import { ReviewRouteState } from '@/client/features/reviews/review-route-state';
import { getReviewRepository } from '@/client/features/reviews/use-project-review-requests';
import { ProjectHeader } from '@/client/layouts/app-shell/project-header';

export default function ReviewsPage() {
  const { slug = '' } = useParams<{ slug: string }>();
  const project = useProjectBySlug(slug);
  if (slug && project.data === undefined && !project.error) {
    return <Loading message="Loading project…" />;
  }
  if (!project.data) {
    return (
      <ReviewRouteState
        title="Couldn't load project"
        error={project.error?.message}
        onRetry={() => {
          void project.refetch();
        }}
        isRetrying={project.isRefetching}
        message="Project not found"
      />
    );
  }
  const repository = getReviewRepository(project.data);
  return (
    <>
      <ProjectHeader project={project.data} />
      {repository ? (
        <ReviewDashboard key={`${project.data.id}:${repository}`} project={project.data} />
      ) : (
        <ReviewRouteState
          hideTitle
          message={
            project.data.githubOwner && project.data.githubRepo
              ? 'Invalid GitHub repository'
              : 'This project has no linked GitHub repository'
          }
        />
      )}
    </>
  );
}
