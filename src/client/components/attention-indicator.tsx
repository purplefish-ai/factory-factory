import { useUnreadAttention } from '@/client/hooks/use-attention-visit';
import { workspaceAction, type AttentionRow } from '@/client/lib/workspace-attention';
import { StatusIcon } from './status-indicators';

export function AttentionIndicator({
  workspace,
}: {
  workspace: AttentionRow & { isWorking?: boolean };
}) {
  const unread = useUnreadAttention(workspace);
  const { pendingRequestType, question } = workspaceAction(workspace);
  // Blocking prompts may themselves count as a running turn.
  const continuing = pendingRequestType ? question?.continuing : workspace.isWorking;
  return (
    <>
      {unread && (
        <span
          role="img"
          aria-label="Unread request"
          title="Unread request"
          className="size-1.5 shrink-0 self-center rounded-full bg-info"
        />
      )}
      {continuing && (
        <span
          role="img"
          aria-label="Still working"
          title="Still working"
          className="inline-flex shrink-0"
        >
          <StatusIcon tone="working" />
        </span>
      )}
    </>
  );
}
