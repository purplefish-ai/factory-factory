import { ShieldWarningIcon } from '@phosphor-icons/react/dist/csr/ShieldWarning';
import { useState } from 'react';
import { ConfirmDialog } from '@/client/components/confirm-dialog';
import { IconButton } from '@/client/components/icon-button';
import { useUserSettings } from '@/client/data/user-settings-queries';
import { formatModelLabel } from '@/shared/session-option-labels';
import { type ChildWorkspaceRow, countReviewablePrs } from './child-review-status';
import { useTriggerChildReviews } from './use-workspace-mutations';

interface ReviewChildrenButtonProps {
  parentWorkspaceId: string;
  childWorkspaces: readonly ChildWorkspaceRow[];
}

/** "Review children": asks first, then queues a review of every open PR on every child. */
export function ReviewChildrenButton({
  parentWorkspaceId,
  childWorkspaces,
}: ReviewChildrenButtonProps) {
  const [open, setOpen] = useState(false);
  const { data: settings } = useUserSettings();
  const trigger = useTriggerChildReviews(parentWorkspaceId);
  const { prs, children: childCount } = countReviewablePrs(childWorkspaces);
  if (prs === 0) {
    return null;
  }
  const reviewer = settings
    ? {
        CLAUDE: `Claude · ${settings.reviewerClaudeModel ?? 'sonnet'}`,
        CODEX: `Codex · ${formatModelLabel(settings.reviewerCodexModel ?? 'default')}`,
      }[settings.reviewerSessionProvider]
    : 'the Admin-configured reviewer';
  const posting = settings
    ? settings.postReviewToGitHub
      ? 'are posted to each PR'
      : 'stay in the app'
    : 'follow the Admin posting setting';
  const pace = settings
    ? `run ${settings.maxConcurrentChildReviews} at a time`
    : 'run up to the Admin concurrency limit at a time';
  return (
    <>
      <IconButton label="Review children" size="icon-xs" onClick={() => setOpen(true)}>
        <ShieldWarningIcon />
      </IconButton>
      <ConfirmDialog
        open={open}
        onOpenChange={setOpen}
        title="Review child workspaces?"
        description={`Review ${prs} open ${prs === 1 ? 'PR' : 'PRs'} across ${childCount} child ${childCount === 1 ? 'workspace' : 'workspaces'}? Reviews use ${reviewer}, ${pace}, and ${posting}.`}
        confirmText="Review"
        pendingText="Queueing…"
        isPending={trigger.isPending}
        onConfirm={() => trigger.mutate({ parentWorkspaceId }, { onSuccess: () => setOpen(false) })}
      />
    </>
  );
}
