import { userSettingsService } from '@/backend/services/settings';
import { createChildReviewBatchRunner } from './adversarial-review-batch.orchestrator';
import { startAdversarialReview } from './adversarial-review.orchestrator';
import type { DeliverWorkspaceNotificationInput } from './workspace-lifecycle/workspace-notification-delivery.orchestrator';

interface ChildRow {
  id: string;
  name: string;
  project: { name: string };
  prs: Array<{ id: string; url: string; number: number | null; state: string }>;
}

interface ChildReviewServices {
  workspaceRelationshipsService: {
    findChildrenWithStatus(parentWorkspaceId: string): Promise<ChildRow[]>;
  };
  deliverWorkspaceNotification(input: DeliverWorkspaceNotificationInput): Promise<unknown>;
}

const runners = new WeakMap<object, ReturnType<typeof createChildReviewBatchRunner>>();

/** The batch runner for one application's services; its queue lives as long as they do. */
export function getChildReviewRunner(services: ChildReviewServices) {
  const existing = runners.get(services);
  if (existing) {
    return existing;
  }
  const runner = createChildReviewBatchRunner({
    findChildren: async (parentWorkspaceId) =>
      (await services.workspaceRelationshipsService.findChildrenWithStatus(parentWorkspaceId)).map(
        (child) => ({
          id: child.id,
          name: child.name,
          projectName: child.project.name,
          prs: child.prs.map(({ id, url, number, state }) => ({ id, url, number, state })),
        })
      ),
    startReview: startAdversarialReview,
    getConcurrencyLimit: async () => (await userSettingsService.get()).maxConcurrentChildReviews,
    sendParentMail: async ({ parentWorkspaceId, source, message, ...metadata }) => {
      await services.deliverWorkspaceNotification({
        direction: 'CHILD_TO_PARENT',
        targetWorkspaceId: parentWorkspaceId,
        sourceWorkspace: source,
        message,
        ...metadata,
        buildUiEvent: ({ sourceWorkspace, message: text, timestamp }) => ({
          type: 'child_workspace_update',
          childWorkspaceId: sourceWorkspace.id,
          childWorkspaceName: sourceWorkspace.name,
          childProjectName: sourceWorkspace.projectName,
          text,
          timestamp,
        }),
      });
    },
  });
  runners.set(services, runner);
  return runner;
}
