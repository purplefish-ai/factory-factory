import { useRef, useState } from 'react';
import { toast } from 'sonner';
import { invalidateAutomationActivationQueries } from '@/client/data/agent-query-cache';
import { trpcErrorCode } from '@/client/data/query-client';
import { trpc } from '@/client/data/trpc';
import { useMounted } from '@/client/hooks/use-mounted';
import { runInBackground } from '@/client/lib/background-task';
import { isTriggerRunning } from './event-trigger-status';
import type { EventAgent } from './types';

type ActivationAction = 'enable' | 'pause';
interface Failure {
  action: ActivationAction;
  conflict: boolean;
  message: string;
  /** The revision the request was sent with; a newer read clears the failure. */
  revision: number;
}

/**
 * Enable and Pause for one saved event automation, sent with the loaded
 * management revision. The result replaces the cached automation unless a
 * newer revision is already cached. A failure is kept for the revision it was
 * sent with; a conflict asks the user to reload.
 */
export function useEventAgentActivation(agent: EventAgent, archived: boolean) {
  const utils = trpc.useUtils();
  const enable = trpc.automation.enable.useMutation({ meta: { errorToast: false } });
  const pause = trpc.automation.pause.useMutation({ meta: { errorToast: false } });
  // A failure after the row unmounts has nowhere to show inline, so it toasts.
  const mounted = useMounted();
  const [pending, setPending] = useState<ActivationAction | null>(null);
  const pendingRef = useRef(false);
  const [failure, setFailure] = useState<Failure | null>(null);
  const owner = { projectId: agent.projectId, agentId: agent.id };

  const perform = async (action: ActivationAction) => {
    if (pendingRef.current || archived) {
      return;
    }
    const revision = agent.managementRevision;
    pendingRef.current = true;
    setPending(action);
    setFailure(null);
    try {
      const mutation = action === 'enable' ? enable : pause;
      const result = await mutation.mutateAsync({ ...owner, expectedManagementRevision: revision });
      utils.automation.get.setData(owner, (cached) =>
        cached && cached.managementRevision > result.managementRevision ? cached : result
      );
      runInBackground(
        invalidateAutomationActivationQueries(utils, owner.projectId, owner.agentId),
        "Couldn't refresh automations."
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Try again.';
      if (mounted.current) {
        setFailure({ action, conflict: trpcErrorCode(error) === 'CONFLICT', message, revision });
      } else {
        toast.error(`Couldn't ${action} automation. ${message}`);
      }
    } finally {
      pendingRef.current = false;
      setPending(null);
    }
  };

  const reload = () =>
    runInBackground(utils.automation.get.invalidate(owner), "Couldn't reload the automation.");

  return {
    running: agent.configuredTriggers.some(isTriggerRunning),
    startable: agent.configuredTriggers.some(
      (trigger) => trigger.capability.status === 'SUPPORTED' && !isTriggerRunning(trigger)
    ),
    pending,
    failure: failure?.revision === agent.managementRevision ? failure : null,
    perform,
    reload,
  };
}
