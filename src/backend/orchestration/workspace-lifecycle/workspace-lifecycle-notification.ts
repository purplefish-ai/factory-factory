import { workspaceDataService } from '@/backend/services/workspace';
import type { WorkspaceMailKind } from '@/shared/workspace-mail';
import { deliverWorkspaceNotification } from './workspace-notification-delivery.orchestrator';

/**
 * Fire a lifecycle notification from a child workspace to its parent.
 * Used by orchestration layer for automatic events (PR opened/merged, archived).
 * No-op if the child has no parent.
 */
export async function fireLifecycleNotification(
  childWorkspaceId: string,
  message: string,
  kind: WorkspaceMailKind = 'COMPLETION'
): Promise<void> {
  const child = await workspaceDataService.findByIdWithProject(childWorkspaceId);
  if (!child?.parentWorkspaceId) {
    return;
  }

  await deliverWorkspaceNotification({
    direction: 'CHILD_TO_PARENT',
    targetWorkspaceId: child.parentWorkspaceId,
    sourceWorkspace: { id: child.id, name: child.name, projectName: child.project.name },
    message,
    kind,
    subject: 'Workspace lifecycle update',
    buildUiEvent: ({ timestamp }) => ({
      type: 'child_workspace_update',
      childWorkspaceId: child.id,
      childWorkspaceName: child.name,
      childProjectName: child.project.name,
      text: message,
      timestamp,
    }),
  });
}
