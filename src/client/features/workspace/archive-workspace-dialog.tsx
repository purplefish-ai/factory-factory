import { StatusCallout } from '@/client/components/status-callout';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { Spinner } from '@/components/ui/spinner';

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
  /** Number of active (non-archived) child workspaces */
  activeChildCount?: number;
  /**
   * Whether `activeChildCount` is known. While it is loading or failed the
   * dialog says so, rather than reading as a workspace without children.
   * Archiving stays available either way, since it never archives children.
   */
  childCountStatus?: 'loading' | 'error' | 'ready';
  onRetryChildCount?: () => void;
};

function ChildCountNotice({
  status,
  count,
  onRetry,
}: {
  status: 'loading' | 'error' | 'ready';
  count: number;
  onRetry?: () => void;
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
          onRetry ? (
            <Button variant="ghost" size="xs" onClick={onRetry}>
              Retry
            </Button>
          ) : undefined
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
  activeChildCount = 0,
  childCountStatus = 'ready',
  onRetryChildCount,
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
      <ChildCountNotice
        status={childCountStatus}
        count={activeChildCount}
        onRetry={onRetryChildCount}
      />
    </ConfirmDialog>
  );
}
