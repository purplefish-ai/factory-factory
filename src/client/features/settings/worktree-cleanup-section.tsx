import { BroomIcon } from '@phosphor-icons/react/dist/csr/Broom';
import { useState } from 'react';
import { toast } from 'sonner';
import { ConfirmDialog } from '@/client/components/confirm-dialog';
import type { QueryStateQuery } from '@/client/components/query-state';
import { SettingsSection } from '@/client/components/settings-section';
import { trpc } from '@/client/data/trpc';
import { runInBackground } from '@/client/lib/background-task';
import { Button } from '@/components/ui/button';

function pluralizeWorktrees(count: number): string {
  return `${count} orphaned worktree${count === 1 ? '' : 's'}`;
}

interface OrphanedWorktree {
  projectName: string;
  path: string;
}

interface WorktreeCleanupViewProps {
  query: QueryStateQuery<readonly OrphanedWorktree[]>;
  /** Whether the removal confirmation is open. */
  confirmOpen: boolean;
  onConfirmOpenChange: (open: boolean) => void;
  /** Removes every orphan; the caller closes the confirmation when it settles. */
  onRemove: () => void;
  isRemoving: boolean;
}

export function WorktreeCleanupView({
  query,
  confirmOpen,
  onConfirmOpenChange,
  onRemove,
  isRemoving,
}: WorktreeCleanupViewProps) {
  const count = query.data?.length ?? 0;

  return (
    <>
      <SettingsSection
        title="Worktree cleanup"
        icon={<BroomIcon className="size-5" />}
        description="Remove worktree folders left behind by archived, deleted, or failed workspaces"
        query={query}
        errorTitle="Couldn't scan for orphaned worktrees"
      >
        {(orphans) => (
          <>
            <p className="text-sm text-muted-foreground">
              {orphans.length === 0
                ? 'No orphaned worktrees found.'
                : `Found ${pluralizeWorktrees(orphans.length)} not used by any active workspace.`}
            </p>
            {orphans.length > 0 && (
              <ul className="max-h-40 overflow-y-auto rounded-md border bg-muted/50 p-2 font-mono text-xs">
                {orphans.map((orphan) => (
                  <li key={orphan.path} className="truncate" title={orphan.path}>
                    <span className="text-muted-foreground">{orphan.projectName}:</span>{' '}
                    {orphan.path}
                  </li>
                ))}
              </ul>
            )}
            <Button
              variant="outline"
              className="w-full sm:w-auto"
              disabled={orphans.length === 0 || isRemoving}
              onClick={() => onConfirmOpenChange(true)}
            >
              <BroomIcon />
              Remove orphaned worktrees
            </Button>
          </>
        )}
      </SettingsSection>
      <ConfirmDialog
        open={confirmOpen}
        onOpenChange={onConfirmOpenChange}
        title="Remove orphaned worktrees?"
        description={`Permanently delete ${pluralizeWorktrees(count)}, including any uncommitted files in them. Committed work stays on its branch. Worktree removal cannot be undone.`}
        confirmText="Remove"
        variant="destructive"
        isPending={isRemoving}
        onConfirm={onRemove}
      />
    </>
  );
}

export function WorktreeCleanupSection() {
  const [confirmOpen, setConfirmOpen] = useState(false);
  const utils = trpc.useUtils();
  const orphansQuery = trpc.admin.listOrphanedWorktrees.useQuery();
  const removeOrphans = trpc.admin.removeOrphanedWorktrees.useMutation({
    onSuccess: ({ removed, failed }) => {
      if (failed.length > 0) {
        toast.error("Couldn't remove all worktrees.", {
          description: `Removed ${removed.length}; failed to remove ${failed.length}. ${failed[0]?.error}`,
        });
      } else {
        toast.success(`Removed ${pluralizeWorktrees(removed.length)}`);
      }
    },
    onError: (error) => {
      toast.error("Couldn't remove orphaned worktrees.", { description: error.message });
    },
    onSettled: () => {
      setConfirmOpen(false);
      runInBackground(
        utils.admin.listOrphanedWorktrees.invalidate(),
        "Couldn't refresh orphaned worktrees."
      );
    },
  });

  return (
    <WorktreeCleanupView
      query={orphansQuery}
      confirmOpen={confirmOpen}
      onConfirmOpenChange={setConfirmOpen}
      onRemove={() => removeOrphans.mutate()}
      isRemoving={removeOrphans.isPending}
    />
  );
}
