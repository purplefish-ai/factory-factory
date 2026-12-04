import { useParams } from 'react-router';
import { useProjectBySlug } from '@/client/data/project-queries';
import { AgentsPage } from '@/client/features/agents/agents-page';
import { ProjectHeader } from '@/client/layouts/app-shell/project-header';
import { EventAgentWorkspaceForm } from './event-agent-workspace-form';

export default function AgentsRoute() {
  const { slug = '' } = useParams<{ slug: string }>();
  const project = useProjectBySlug(slug);
  if (!project.data) {
    return null;
  } // ProjectLayout owns loading and error states.
  return (
    <>
      <ProjectHeader project={project.data} />
      <AgentsPage
        key={project.data.id}
        project={project.data}
        renderEventCreation={(onCancel) => (
          <EventAgentWorkspaceForm
            projectId={project.data.id}
            projectSlug={project.data.slug}
            onCancel={onCancel}
          />
        )}
      />
    </>
  );
}
