import { useEffect, useReducer, useRef } from 'react';
import { trpc } from '@/client/data/trpc';
import { subscribeToSubagentChanges } from '@/client/lib/subagent-events';
import { createTrailingRefresh } from '@/client/lib/trailing-refresh';

export function useSubagentInvalidation(sessionId: string | null, enabled: boolean): boolean {
  const utils = trpc.useUtils();
  const listSubagents = utils.session.listSubagents;
  const previousStateRef = useRef({ sessionId, enabled });
  const [, finishReconnect] = useReducer((version: number) => version + 1, 0);
  const previous = previousStateRef.current;
  const reconnecting = Boolean(
    sessionId && enabled && previous.sessionId === sessionId && !previous.enabled
  );

  useEffect(() => {
    const previous = previousStateRef.current;
    if (!(sessionId && enabled && previous.sessionId === sessionId && !previous.enabled)) {
      previousStateRef.current = { sessionId, enabled };
      return;
    }

    let active = true;
    const complete = () => {
      if (!active) {
        return;
      }
      previousStateRef.current = { sessionId, enabled: true };
      finishReconnect();
    };
    void listSubagents.invalidate({ sessionId }).then(complete, complete);
    return () => {
      active = false;
    };
  }, [enabled, listSubagents, sessionId]);

  useEffect(() => {
    if (!sessionId) {
      return;
    }

    // Change bursts run one invalidation at a time plus one trailing invalidation.
    const refreshOnChange = createTrailingRefresh(() => listSubagents.invalidate({ sessionId }));
    const unsubscribe = subscribeToSubagentChanges((detail) => {
      if (detail.sessionId === sessionId) {
        refreshOnChange.trigger();
      }
    });
    return () => {
      unsubscribe();
      refreshOnChange.dispose();
    };
  }, [listSubagents, sessionId]);

  return enabled && !reconnecting;
}
