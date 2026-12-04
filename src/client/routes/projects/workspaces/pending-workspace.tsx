import { Link, Navigate } from 'react-router';
import { HeaderLeftStartSlot } from '@/client/components/app-header-context';
import { Loading } from '@/client/components/loading';
import { StatusCallout } from '@/client/components/status-callout';
import { usePendingWorkspace } from '@/client/data/pending-workspace';
import { useProjectBySlug } from '@/client/data/project-queries';
import { ProjectHeaderNavigation } from '@/client/layouts/app-shell/project-header';
import { getProjectNewWorkspacePath, getProjectSectionPath } from '@/client/lib/project-navigation';

/** A selected launch stays local until the server has persisted a real workspace. */
export function PendingWorkspace({ id, slug }: { id: string; slug: string }) {
  const workspace = usePendingWorkspace(id);
  const { data: project } = useProjectBySlug(slug);
  if (workspace?.status === 'creating' || workspace?.status === 'created') {
    return (
      <>
        <HeaderLeftStartSlot>
          <nav aria-label="Breadcrumb" className="flex min-w-0 flex-1 items-center gap-0.5">
            {project && (
              <div className="min-w-[calc(3rem+26px)] max-w-[30%] shrink md:min-w-0 md:max-w-[40%]">
                <ProjectHeaderNavigation project={project} showTrailingSlash />
              </div>
            )}
            <span aria-current="page" className="min-w-0 truncate text-sm font-medium">
              {workspace.name}
            </span>
          </nav>
        </HeaderLeftStartSlot>
        {workspace.status === 'created' ? (
          <Navigate
            to={`${getProjectSectionPath(slug, 'workspaces')}/${encodeURIComponent(workspace.workspaceId)}`}
            replace
          />
        ) : (
          <Loading message={`Creating ${workspace.name}…`} />
        )}
      </>
    );
  }
  return (
    <div className="flex h-full flex-col items-center justify-center gap-3 p-6">
      <StatusCallout
        tone={workspace ? 'danger' : 'warning'}
        role="alert"
        className="w-full max-w-md"
      >
        {workspace?.message ??
          'This launch is no longer available. Check the board for your workspace.'}
      </StatusCallout>
      <Link className="text-sm underline" to={getProjectNewWorkspacePath(slug)}>
        Return to workspace form
      </Link>
    </div>
  );
}
