import { CheckIcon } from '@phosphor-icons/react/dist/csr/Check';
import type { MouseEvent } from 'react';
import { toast } from 'sonner';
import { IconButton } from '@/client/components/icon-button';
import { trpc } from '@/client/data/trpc';
import { attentionDismissal, type AttentionRow } from '@/client/lib/workspace-attention';
import { Button } from '@/components/ui/button';
import { DropdownMenuItem } from '@/components/ui/dropdown-menu';
import { cn } from '@/lib/utils';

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

/**
 * `icon` is a bare check for dense rows and toolbars, `outline` a bordered
 * check that reads as a button on roomier surfaces such as the board card, and
 * `menu` an item for an overflow menu.
 */
type MarkDoneVariant = 'icon' | 'outline' | 'menu' | 'label';

export function MarkAttentionDone({
  workspace,
  chat,
  variant = 'icon',
}: {
  workspace: Workspace;
  chat?: string | null;
  variant?: MarkDoneVariant;
}) {
  const target = attentionDismissal(workspace, chat);
  return target ? (
    <MarkDoneControl workspace={workspace} target={target} variant={variant} />
  ) : null;
}

function MarkDoneControl({
  workspace,
  target,
  variant,
}: {
  workspace: Workspace;
  target: Target;
  variant: MarkDoneVariant;
}) {
  const { markDone, pending } = useMarkAttentionDone();
  const onClick = (e: MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    markDone(workspace, target);
  };
  if (variant === 'label') {
    return (
      <Button
        size="xs"
        variant="outline"
        className="relative z-10 ml-auto"
        disabled={pending}
        onClick={onClick}
      >
        <CheckIcon /> Mark done
      </Button>
    );
  }
  if (variant === 'menu') {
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
      variant={variant === 'outline' ? 'outline' : 'ghost'}
      className={cn('relative z-10 shrink-0', variant === 'icon' && 'text-muted-foreground')}
      disabled={pending}
      onClick={onClick}
    >
      <CheckIcon />
    </IconButton>
  );
}
