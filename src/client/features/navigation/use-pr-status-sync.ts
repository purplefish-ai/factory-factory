import { useEffect, useRef } from 'react';
import { toast } from 'sonner';
import { trpc } from '@/client/data/trpc';

/**
 * Syncs PR statuses when the app loads or the project changes. This sweep is
 * automatic, so it is unforced: the server skips merged PRs, recently closed
 * PRs, and PRs observed in the last 90 seconds. The scheduler's first pass runs
 * three minutes after startup, so this keeps launch data fresh without a burst.
 *
 * An effect is the right tool: the selection changes without an event this
 * code owns (a typed URL, back and forward, the first-project fallback once
 * projects load), and the request syncs with GitHub outside React.
 */
export function usePRStatusSync(selectedProjectId: string | undefined) {
  const { mutate } = trpc.workspace.syncAllPRStatuses.useMutation({
    onError: (error) => toast.error(`Couldn't sync PR statuses. ${error.message}`),
  });
  const lastSyncedProjectRef = useRef<string | null>(null);

  useEffect(() => {
    if (selectedProjectId && selectedProjectId !== lastSyncedProjectRef.current) {
      lastSyncedProjectRef.current = selectedProjectId;
      mutate({ projectId: selectedProjectId, force: false });
    }
  }, [selectedProjectId, mutate]);
}
