import { ConfirmDialog } from '@/client/components/confirm-dialog';
import { StatusCallout } from '@/client/components/status-callout';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import type { ArchiveChildCount } from './use-child-workspaces';

const defaultDescription =
  'Running agents and processes will stop. Uncommitted changes will be committed before the worktree is removed. Chat history and the branch are kept. Worktree removal cannot be undone in the app.';

/**
 * An archive-incomplete workspace was snapshotted before its first removal
 * attempt, and archiving again deliberately skips the snapshot because the
 * worktree may be partly deleted.
 */
const archiveIncompleteDescription =
  'The last archive of this workspace stopped partway, so its worktree may be partly removed. Archiving again stops anything still running and finishes the removal. Its changes were committed when that archive started, so nothing is committed again. Chat history and the branch are kept.';

export type ArchiveWorkspaceDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onConfirm: () => void;
  description?: string;
  /** The workspace's last archive did not finish; see `isWorkspaceArchiveIncomplete`. */
  archiveIncomplete?: boolean;
  /**
   * Active (non-archived) child workspaces, from `useArchiveChildCount`.
   * Required, so no caller reads as childless while the count is unknown: the
   * dialog says when it is loading or failed. Archiving stays available either
   * way, since it never archives children.
   */
  childCount: ArchiveChildCount;
};

function ChildCountNotice({
  childCount: { activeChildCount: count, childCountStatus: status, retryChildCount },
}: {
  childCount: ArchiveChildCount;
}) {
  if (status === 'loading') {
    return (
      <StatusCallout
        role="status"
        tone="neutral"
        size="sm"
        icon={<Spinner aria-hidden="true" className="size-3.5" />}
      >
        Checking for child workspaces…
      </StatusCallout>
    );
  }
  if (status === 'error') {
    return (
      <StatusCallout
        role="alert"
        tone="warning"
        size="sm"
        action={
          <Button variant="ghost" size="xs" onClick={retryChildCount}>
            Retry
          </Button>
        }
      >
        Couldn't check for child workspaces. Archiving will not archive any it has.
      </StatusCallout>
    );
  }
  if (count === 0) {
    return null;
  }
  return (
    <StatusCallout tone="warning">
      This workspace has {count} active child workspace
      {count !== 1 ? 's' : ''}. Archiving will not automatically archive them.
    </StatusCallout>
  );
}

/**
 * Archiving is optimistic: confirming closes the dialog at once and the
 * workspace leaves the board (or the archive overlay covers it) while the
 * archive runs.
 */
export function ArchiveWorkspaceDialog({
  open,
  onOpenChange,
  onConfirm,
  description,
  archiveIncomplete = false,
  childCount,
}: ArchiveWorkspaceDialogProps) {
  return (
    <ConfirmDialog
      open={open}
      onOpenChange={onOpenChange}
      title={archiveIncomplete ? 'Finish archiving workspace?' : 'Archive workspace?'}
      description={
        description ?? (archiveIncomplete ? archiveIncompleteDescription : defaultDescription)
      }
      confirmText={archiveIncomplete ? 'Archive again' : 'Archive'}
      variant="destructive"
      onConfirm={() => {
        onConfirm();
        onOpenChange(false);
      }}
    >
      <ChildCountNotice childCount={childCount} />
    </ConfirmDialog>
  );
}
