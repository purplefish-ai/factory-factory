import { toast } from 'sonner';
import { trpc } from '@/client/data/trpc';
import { runInBackground } from '@/client/lib/background-task';
import { describeBatchResult } from './child-review-status';

type RenameWorkspaceMutation = ReturnType<typeof trpc.workspace.rename.useMutation>;
type TriggerAdversarialReviewMutation = ReturnType<
  typeof trpc.adversarialReview.trigger.useMutation
>;

/**
 * Renames a workspace of `projectId`. The mutation stays pending until the
 * workspace detail and the project's list have refetched, so an inline editor
 * can keep the typed name until the new one is on screen.
 */
export function useRenameWorkspace(projectId: string): RenameWorkspaceMutation {
  const utils = trpc.useUtils();
  return trpc.workspace.rename.useMutation({
    onSuccess: (workspace) =>
      Promise.all([
        utils.workspace.get.invalidate({ id: workspace.id }),
        utils.workspace.listForProject.invalidate({ projectId }),
      ]),
    onError: (error) => {
      toast.error("Couldn't rename workspace.", { description: error.message });
    },
  });
}

/** Starts (or reports the already running) adversarial review of a workspace PR. */
export function useTriggerAdversarialReview(workspaceId: string): TriggerAdversarialReviewMutation {
  const utils = trpc.useUtils();
  return trpc.adversarialReview.trigger.useMutation({
    onSuccess: (result) => {
      runInBackground(utils.session.listSessions.invalidate({ workspaceId }));
      toast.success(
        result.status === 'already_active'
          ? 'Adversarial review is already running'
          : 'Adversarial review started'
      );
    },
    onError: (error) => {
      toast.error("Couldn't start adversarial review.", { description: error.message });
    },
  });
}

/** Queues reviews of the open PRs on a parent's children; outcomes arrive as mail. */
export function useTriggerChildReviews(parentWorkspaceId: string) {
  const utils = trpc.useUtils();
  return trpc.adversarialReview.triggerForChildren.useMutation({
    onSuccess: (result) => {
      runInBackground(utils.workspace.listChildren.invalidate({ parentWorkspaceId }));
      toast.success(describeBatchResult(result.rows));
    },
    onError: (error) => {
      toast.error("Couldn't queue the reviews.", { description: error.message });
    },
  });
}
