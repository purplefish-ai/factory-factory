import { CheckIcon } from '@phosphor-icons/react/dist/csr/Check';
import { IconButton } from '@/client/components/icon-button';
import { trpc } from '@/client/data/trpc';
import type { AttentionRow } from '@/client/lib/workspace-attention';
import { DropdownMenuItem } from '@/components/ui/dropdown-menu';
import { selectActionSession } from '@/shared/session-runtime';

type Props = {
  workspace: AttentionRow & { projectId: string };
  /** The header menu applies only to the chat being read. */
  chat?: string | null;
};

export function MarkAttentionDone({ workspace, chat }: Props) {
  if (
    workspace.kanbanColumn !== 'WAITING' ||
    workspace.pendingRequestType ||
    workspace.statusReason?.code !== 'TURN_ACTION'
  ) {
    return null;
  }
  const sessions = workspace.sessionSummaries ?? [];
  const session =
    chat === undefined ? selectActionSession(sessions) : sessions.find((s) => s.sessionId === chat);
  const turnId = session?.inferredAction?.turnId;
  if (!session || !turnId) {
    return null;
  }
  return (
    <MarkDoneControl
      workspace={workspace}
      menu={chat !== undefined}
      sessionId={session.sessionId}
      turnId={turnId}
    />
  );
}

function MarkDoneControl({
  workspace,
  menu,
  sessionId,
  turnId,
}: Pick<Props, 'workspace'> & { menu: boolean; sessionId: string; turnId: string }) {
  const utils = trpc.useUtils();
  const dismiss = trpc.session.dismissInferredAction.useMutation({
    meta: { errorToast: "Couldn't mark this request done." },
    onSuccess: () =>
      Promise.all([
        utils.workspace.get.invalidate({ id: workspace.id }),
        utils.workspace.listForProject.invalidate({ projectId: workspace.projectId }),
      ]),
  });
  const markDone = () => dismiss.mutate({ sessionId, turnId });
  if (menu) {
    return (
      <DropdownMenuItem disabled={dismiss.isPending} onSelect={markDone}>
        <CheckIcon className="size-4" />
        Mark done
      </DropdownMenuItem>
    );
  }
  return (
    <IconButton
      label="Mark done"
      size="icon-xs"
      className="relative z-10 shrink-0 text-muted-foreground"
      disabled={dismiss.isPending}
      onClick={(e) => {
        e.preventDefault();
        e.stopPropagation();
        markDone();
      }}
    >
      <CheckIcon />
    </IconButton>
  );
}
