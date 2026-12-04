import { useParams } from 'react-router';
import { Loading } from '@/client/components/loading';
import { ProjectHeader } from '@/client/components/project-header';
import { ReviewDashboard } from '@/client/features/reviews/review-dashboard';
import { ReviewRouteState } from '@/client/features/reviews/review-route-state';
import { getReviewRepository } from '@/client/hooks/use-project-review-requests';
import { trpc } from '@/client/lib/trpc';

export default function ReviewsPage() {
  const { slug = '' } = useParams<{ slug: string }>();
  const project = trpc.project.getBySlug.useQuery({ slug }, { enabled: !!slug });
  if (slug && project.data === undefined && !project.error) {
    return <Loading message="Loading project…" />;
  }
  if (!project.data) {
    return (
      <ReviewRouteState
        error={project.error?.message}
        onRetry={() => {
          void project.refetch();
        }}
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
