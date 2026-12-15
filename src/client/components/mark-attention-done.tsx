import { CheckIcon } from '@phosphor-icons/react/dist/csr/Check';
import { toast } from 'sonner';
import { IconButton } from '@/client/components/icon-button';
import { trpc } from '@/client/data/trpc';
import { attentionDismissal, type AttentionRow } from '@/client/lib/workspace-attention';
import { DropdownMenuItem } from '@/components/ui/dropdown-menu';

type Workspace = AttentionRow & { projectId: string };
type Target = NonNullable<ReturnType<typeof attentionDismissal>>;

export function useMarkAttentionDone() {
  const utils = trpc.useUtils();
  const dismiss = trpc.session.markAttentionDone.useMutation({
    meta: { errorToast: "Couldn't mark this conversation done." },
  });
  function markDone(workspace: Workspace, target: Target, after?: () => void) {
    const refresh = () =>
      Promise.all([
        utils.workspace.get.invalidate({ id: workspace.id }),
        utils.workspace.listForProject.invalidate({ projectId: workspace.projectId }),
      ]);
    // The original row may unmount as soon as the live snapshot arrives.
    void dismiss
      .mutateAsync(target)
      .then((token) => {
        if (!token) {
          toast('The conversation has changed');
        } else {
          after?.();
          toast('Marked done', {
            action: {
              label: 'Undo',
              onClick: () => {
                void utils.client.session.undoAttentionDone
                  .mutate({ sessionId: target.sessionId, token })
                  .then((restored) => {
                    if (!restored) {
                      toast('The conversation has changed');
                    }
                    return refresh();
                  })
                  .catch(() => toast.error("Couldn't undo Mark done."));
              },
            },
          });
        }
        return refresh();
      })
      .catch(() => {
        // Mutation errors are reported by the shared error toast.
      });
  }
  return { markDone, pending: dismiss.isPending };
}

export function MarkAttentionDone({
  workspace,
  chat,
  menu = false,
}: {
  workspace: Workspace;
  chat?: string | null;
  menu?: boolean;
}) {
  const target = attentionDismissal(workspace, chat);
  return target ? <MarkDoneControl workspace={workspace} target={target} menu={menu} /> : null;
}

function MarkDoneControl({
  workspace,
  target,
  menu,
}: {
  workspace: Workspace;
  target: Target;
  menu: boolean;
}) {
  const { markDone, pending } = useMarkAttentionDone();
  if (menu) {
    return (
      <DropdownMenuItem disabled={pending} onSelect={() => markDone(workspace, target)}>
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
      disabled={pending}
      onClick={(e) => {
        e.preventDefault();
        e.stopPropagation();
        markDone(workspace, target);
      }}
    >
      <CheckIcon />
    </IconButton>
  );
}
