import { useCallback, useEffect, useRef, useState } from 'react';
import { trpc } from '@/client/data/trpc';
import { useLatestRef } from '@/client/hooks/use-stable-callback';
import type { WebSocketSend } from '@/hooks/use-websocket-transport';
import { pendingStore } from './pending-submission-storage';
import { PendingSession, type PromptHandoff, type PromptReview } from './pending-submissions';
import type { ChatAction } from './reducer';

export function usePromptDelivery(sessionId: string | null, send: React.RefObject<WebSocketSend>) {
  const { client } = trpc.useUtils();
  const api = useLatestRef(client);
  const active = useRef<PendingSession | null>(null);
  const handoffRef = useRef<PromptHandoff | undefined>(undefined);
  const [review, setReview] = useState<{ sessionId: string; view: PromptReview }>();
  const poll = useRef<ReturnType<typeof setInterval> | undefined>(undefined);
  const disconnect = useCallback(() => {
    clearInterval(poll.current);
    active.current?.close();
    active.current = null;
    setReview(undefined);
    handoffRef.current = undefined;
  }, []);
  useEffect(() => disconnect, [sessionId, disconnect]);

  const connect = useCallback(
    (dispatch: React.Dispatch<ChatAction>) => {
      disconnect();
      if (!sessionId) {
        return;
      }
      const session = new PendingSession({
        sessionId,
        store: pendingStore,
        lookup: (input) => api.current.session.promptStatus.query(input),
        resume: (input) => api.current.session.resumePrompts.mutate(input),
        resolve: (input) => api.current.session.resolvePrompt.mutate(input),
        send: (message, opts) => send.current(message, opts),
        settled: (ids) => dispatch({ type: 'PENDING_RECONCILED', ids }),
        onChange: () => {
          handoffRef.current = session.handoff;
          setReview({ sessionId, view: session.view });
        },
      });
      active.current = session;
      void session.refresh();
      // Lookup is also the fallback for missing deltas and decisions made in another tab.
      poll.current = setInterval(() => void session.refresh(), 5000);
    },
    [api, disconnect, send, sessionId]
  );
  const refresh = useCallback((reason?: 'stopping') => {
    void active.current?.refresh(reason);
  }, []);
  return {
    handoffRef,
    connect,
    disconnect,
    refresh,
    review: review?.sessionId === sessionId ? review.view : undefined,
    ready: handoffRef.current?.sessionId === sessionId,
  };
}
