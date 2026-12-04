import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { STALE_TIME_MS } from '@/client/data/query-options';
import { trpc } from '@/client/data/trpc';
import { useChatWebSocket, useSessionCollectionCommands } from '@/client/features/chat';
import { type QuickChatScrollMemory, useQuickChatScroll } from './use-quick-chat-scroll';

function isPendingCreatedSelection(
  pendingSession: { id: string; workspaceId: string } | null,
  workspaceId: string,
  selectedSessionId: string | null
) {
  return pendingSession?.workspaceId === workspaceId && pendingSession.id === selectedSessionId;
}

export function useQuickChat(
  workspaceId: string | null,
  workspaceProvider?: 'CLAUDE' | 'CODEX',
  scrollMemory?: QuickChatScrollMemory
) {
  const {
    data: sessions,
    error: sessionsError,
    refetch: refetchSessions,
    isFetching: isFetchingSessions,
  } = trpc.session.listSessions.useQuery(
    { workspaceId: workspaceId ?? '' },
    { enabled: !!workspaceId, staleTime: STALE_TIME_MS.none }
  );

  const [selectedSessionId, setSelectedSessionId] = useState<string | null>(null);
  const pendingCreatedSessionRef = useRef<{
    id: string;
    workspaceId: string;
    codexAccountId?: string | null;
  } | null>(null);

  // Auto-select first session; reset when workspace changes
  useEffect(() => {
    if (!workspaceId) {
      pendingCreatedSessionRef.current = null;
      setSelectedSessionId(null);
      return;
    }
    if (!sessions) {
      return;
    }

    const currentValid = sessions.some((session) => session.id === selectedSessionId);
    const pendingCreatedSession = pendingCreatedSessionRef.current;
    const currentIsPending = isPendingCreatedSelection(
      pendingCreatedSession,
      workspaceId,
      selectedSessionId
    );

    if (currentValid && currentIsPending) {
      pendingCreatedSessionRef.current = null;
    }
    if (currentValid) {
      return;
    }
    if (currentIsPending) {
      return;
    }
    if (sessions.length === 0) {
      setSelectedSessionId(null);
      return;
    }

    const firstSession = sessions[0];
    if (firstSession) {
      setSelectedSessionId(firstSession.id);
    }
  }, [workspaceId, sessions, selectedSessionId]);

  const chatState = useChatWebSocket({
    dbSessionId: workspaceId ? selectedSessionId : null,
  });

  const {
    transcriptScroll,
    clearSession: clearScrollSession,
    revokeSession: revokeScrollSession,
  } = useQuickChatScroll(workspaceId, selectedSessionId, chatState.runtimeSessionId, scrollMemory);

  const activeWorkspaceRef = useRef(workspaceId);
  useLayoutEffect(() => {
    activeWorkspaceRef.current = workspaceId;
  }, [workspaceId]);
  const {
    createSession,
    deleteSession,
    createChat: handleNewChat,
    createQuickAction: handleQuickAction,
  } = useSessionCollectionCommands({
    workspaceId,
    workspaceProvider,
    sessions,
    onCreated: (session, originatingWorkspaceId) => {
      if (activeWorkspaceRef.current !== originatingWorkspaceId) {
        return;
      }
      pendingCreatedSessionRef.current = {
        id: session.id,
        workspaceId: originatingWorkspaceId,
        codexAccountId: session.codexAccountId,
      };
      setSelectedSessionId(session.id);
    },
  });

  const handleCloseSession = useCallback(
    (dbSessionId: string) => {
      if (!sessions || sessions.length === 0) {
        return;
      }
      const sessionIndex = sessions.findIndex((s) => s.id === dbSessionId);
      if (sessionIndex === -1) {
        return;
      }
      // Revoke outgoing callbacks immediately; retain the position if deletion rolls back.
      revokeScrollSession(dbSessionId);
      const isSelectedSession = dbSessionId === selectedSessionId;
      deleteSession.mutate(
        { id: dbSessionId },
        { onSuccess: () => clearScrollSession(dbSessionId) }
      );

      if (isSelectedSession && sessions.length > 1) {
        const nextSession = sessions[sessionIndex + 1] ?? sessions[sessionIndex - 1];
        setSelectedSessionId(nextSession?.id ?? null);
      } else if (sessions.length === 1) {
        setSelectedSessionId(null);
      }
    },
    [sessions, selectedSessionId, deleteSession, clearScrollSession, revokeScrollSession]
  );

  const selectedSession = sessions?.find((session) => session.id === selectedSessionId);
  return {
    sessions: sessions ?? [],
    sessionsLoaded: sessions !== undefined,
    sessionsError,
    refetchSessions,
    isFetchingSessions,
    selectedSessionId,
    selectedCodexAccountId: selectedSession
      ? selectedSession.codexAccountId
      : workspaceId &&
          isPendingCreatedSelection(
            pendingCreatedSessionRef.current,
            workspaceId,
            selectedSessionId
          )
        ? pendingCreatedSessionRef.current?.codexAccountId
        : undefined,
    setSelectedSessionId,
    chatState,
    transcriptScroll,
    handleNewChat,
    handleCloseSession,
    handleQuickAction,
    isCreatingSession: createSession.isPending,
    isDeletingSession: deleteSession.isPending,
  };
}
