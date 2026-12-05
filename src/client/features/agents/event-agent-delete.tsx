import { ConfirmDialog } from '@/client/components/confirm-dialog';
import { StatusCallout } from '@/client/components/status-callout';
import { Button } from '@/components/ui/button';
import type { EventAgent } from './types';
import { useEventAgentDelete } from './use-event-agent-delete';

/**
 * Delete for one saved event automation, confirmed through a dialog. The
 * server pauses the automation and cancels its queued runs, and refuses while
 * a started run is unfinished; that refusal stays in the dialog with the
 * server's reason. A stale revision offers a reload.
 */
export function EventAgentDelete({
  agent,
  archived,
  onDeleted,
}: {
  agent: EventAgent;
  archived: boolean;
  /** Closes the detail and returns to the list. */
  onDeleted: (agentId: string) => void;
}) {
  const {
    open,
    setOpen,
    openDialog,
    failure: shownFailure,
    isPending,
    deleteAgent,
    reload,
  } = useEventAgentDelete({ agent, archived, onDeleted });

  return (
    <>
      <Button
        variant="ghost"
        size="sm"
        className="text-destructive hover:text-destructive"
        disabled={archived}
        onClick={openDialog}
      >
        Delete
      </Button>
      <ConfirmDialog
        open={open}
        onOpenChange={setOpen}
        title={`Delete ${agent.name}?`}
        description="This permanently deletes the automation with its triggers, its run and event history, and the saved proposal in the chat that created it. This cannot be undone."
        confirmText="Delete automation"
        pendingText="Deleting…"
        variant="destructive"
        isPending={isPending}
        onConfirm={() => void deleteAgent()}
      >
        <div className="space-y-2 text-sm text-muted-foreground">
          <p>Workspaces its runs started are kept, with their chats and pull requests.</p>
          <p>
            Queued runs are cancelled. While a started run is unfinished, the automation can't be
            deleted: let the run finish, or stop it first.
          </p>
          {shownFailure?.conflict && (
            <StatusCallout
              tone="warning"
              role="status"
              title="This automation changed since it was loaded."
              action={
                <Button variant="outline" size="sm" onClick={reload}>
                  Reload automation
                </Button>
              }
            >
              Reload it to see the latest version, then delete again.
            </StatusCallout>
          )}
          {shownFailure && !shownFailure.conflict && (
            <StatusCallout tone="danger" role="alert" title="Couldn't delete this automation.">
              {shownFailure.message}
            </StatusCallout>
          )}
        </div>
      </ConfirmDialog>
    </>
  );
}
