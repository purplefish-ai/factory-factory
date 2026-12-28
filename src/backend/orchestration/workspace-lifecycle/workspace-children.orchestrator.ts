import { ApplicationError } from '@/backend/lib/application-error';
import { createLogger } from '@/backend/services/logger.service';
import type { projectManagementService } from '@/backend/services/workspace';
import { ProjectKind } from '@/shared/core/enums';
import type { UserSettings } from '@prisma-gen/client';
import type {
  ChildWorkspaceLaunchSource,
  WorkspaceLauncher,
} from './workspace-launch.orchestrator';
export { fireLifecycleNotification } from './workspace-lifecycle-notification';
export {
  persistChildNotification,
  persistParentNotification,
} from './workspace-notification-persistence.orchestrator';

const logger = createLogger('workspace-children-orchestrator');

export interface ChildWorkspaceLaunchPorts {
  getSettings: () => Promise<Pick<UserSettings, 'childWorkspacesEnabled'>>;
  findProject: typeof projectManagementService.findById;
  launchWorkspace: WorkspaceLauncher<ChildWorkspaceLaunchSource>;
}

export interface CreateChildWorkspaceInput {
  parentWorkspaceId: string;
  projectId: string;
  name: string;
  description?: string;
  initialPrompt?: string;
  reportBackOn?: string;
}

/**
 * Create a child workspace under a parent workspace, optionally in a different project.
 * Validates the parent/child relationship then delegates to WorkspaceCreationService
 * and fires workspace initialization in the background.
 */
export async function createChildWorkspace(
  input: CreateChildWorkspaceInput,
  ports: ChildWorkspaceLaunchPorts
): Promise<string> {
  const settings = await ports.getSettings();
  if (!settings.childWorkspacesEnabled) {
    throw new ApplicationError('PRECONDITION_FAILED', 'Child workspaces are disabled in Settings');
  }

  logger.debug('Creating child workspace', {
    parentWorkspaceId: input.parentWorkspaceId,
    projectId: input.projectId,
  });

  // Validate that the target project is available for new child workspaces
  const project = await ports.findProject(input.projectId);
  if (!project) {
    throw new ApplicationError('NOT_FOUND', `Project not found: ${input.projectId}`);
  }

  if (project.isArchived) {
    throw new ApplicationError(
      'PRECONDITION_FAILED',
      'Cannot create a child workspace in an archived project'
    );
  }

  // Its workspaces hold cross-project tools; only the user opens them.
  if (project.kind === ProjectKind.CHIEF_OF_STAFF) {
    throw new ApplicationError(
      'PRECONDITION_FAILED',
      'Cannot create a child workspace in the Chief of Staff project'
    );
  }

  // WorkspaceCreationService validates parent existence, status, and depth
  const { workspace } = await ports.launchWorkspace({
    type: 'CHILD_WORKSPACE',
    parentWorkspaceId: input.parentWorkspaceId,
    projectId: input.projectId,
    name: input.name,
    description: input.description,
    initialPrompt: input.initialPrompt,
    reportBackOn: input.reportBackOn,
  });

  return workspace.id;
}
