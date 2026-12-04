import { useMutationState } from '@tanstack/react-query';
import { getMutationKey } from '@trpc/react-query';
import { toast } from 'sonner';
import { trpc } from '@/client/data/trpc';
import { runInBackground } from '@/client/lib/background-task';

function stoppedSessionId(variables: unknown): string | undefined {
  return typeof variables === 'object' &&
    variables !== null &&
    'sessionId' in variables &&
    typeof variables.sessionId === 'string'
    ? variables.sessionId
    : undefined;
}

/**
 * Stops an agent session from the processes list. `isStopping(id)` reads every
 * pending stop, so stopping a second session cannot clear the first one's
 * pending state early.
 */
export function useStopSession() {
  const utils = trpc.useUtils();
  const { mutate } = trpc.admin.stopSession.useMutation({
    meta: { errorToast: false },
    onSuccess: (result) => {
      if (result.wasRunning) {
        toast.success('Session stopped');
      } else {
        toast.info('Session was already stopped');
      }
      runInBackground(utils.admin.getActiveProcesses.invalidate());
    },
    onError: (error) => {
      toast.error("Couldn't stop session.", { description: error.message });
    },
  });
  const stoppingSessionIds = useMutationState({
    filters: { mutationKey: getMutationKey(trpc.admin.stopSession), status: 'pending' },
    select: (mutation) => stoppedSessionId(mutation.state.variables),
  });
  return {
    stop: (sessionId: string) => mutate({ sessionId }),
    isStopping: (sessionId: string) => stoppingSessionIds.includes(sessionId),
  };
}
