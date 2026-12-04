import { useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { toast } from 'sonner';
import { invalidateDeletedAutomationQueries } from '@/client/data/agent-query-cache';
import { trpcErrorCode } from '@/client/data/query-client';
import { trpc } from '@/client/data/trpc';
import { useMounted } from '@/client/hooks/use-mounted';
import { runInBackground } from '@/client/lib/background-task';
import type { EventAgent } from './types';

interface Failure {
  conflict: boolean;
  message: string;
  /** The revision the request was sent with; a conflict clears once a newer read arrives. */
  revision: number;
}

/**
 * The confirmation dialog and delete request for one saved event automation,
 * sent with the loaded management revision. A refusal stays in the dialog; a
 * conflict clears once a newer read arrives.
 */
export function useEventAgentDelete({
  agent,
  archived,
  onDeleted,
}: {
  agent: EventAgent;
  archived: boolean;
  onDeleted: (agentId: string) => void;
}) {
  const utils = trpc.useUtils();
  const queryClient = useQueryClient();
  const remove = trpc.automation.delete.useMutation({ meta: { errorToast: false } });
  // A failure after the dialog unmounts has nowhere to show inline, so it toasts.
  const mounted = useMounted();
  const submitting = useRef(false);
  const [open, setOpen] = useState(false);
  const [failure, setFailure] = useState<Failure | null>(null);
  const owner = { projectId: agent.projectId, agentId: agent.id };

  const deleteAgent = async () => {
    if (submitting.current || archived) {
      return;
    }
    const revision = agent.managementRevision;
    submitting.current = true;
    setFailure(null);
    try {
      await remove.mutateAsync({ ...owner, expectedManagementRevision: revision });
      setOpen(false);
      onDeleted(owner.agentId);
      runInBackground(
        invalidateDeletedAutomationQueries(utils, queryClient, owner.projectId, owner.agentId),
        "Couldn't refresh automations."
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Try again.';
      if (mounted.current) {
        setFailure({ conflict: trpcErrorCode(error) === 'CONFLICT', message, revision });
      } else {
        toast.error(`Couldn't delete automation. ${message}`);
      }
    } finally {
      submitting.current = false;
    }
  };

  return {
    open,
    /** Closing the dialog clears an earlier failure. */
    setOpen: (next: boolean) => {
      setOpen(next);
      if (!next) {
        setFailure(null);
      }
    },
    openDialog: () => {
      setFailure(null);
      setOpen(true);
    },
    failure: failure?.conflict && failure.revision !== agent.managementRevision ? null : failure,
    isPending: remove.isPending,
    deleteAgent,
    reload: () =>
      runInBackground(utils.automation.get.invalidate(owner), "Couldn't reload the automation."),
  };
}
