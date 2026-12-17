import { useCallback, useLayoutEffect, useMemo } from 'react';
import type { TranscriptPosition } from '@/client/features/chat';
import { useMounted } from '@/client/hooks/use-mounted';
import { useWorkspacePanelScroll } from './workspace-panel-context';

interface UseChatTranscriptPersistenceOptions {
  workspaceId: string | null;
  sessionId: string | null;
  navigationKey?: string;
}

/** Private workspace adapter for any transcript tab using v1 scroll storage. */
export function useTranscriptPositionPersistence({
  workspaceId,
  tabId,
  navigationKey,
}: {
  workspaceId: string | null;
  tabId: string | null;
  navigationKey?: string;
}) {
  const { getScrollState, createScrollStateWriter, clearScrollState } = useWorkspacePanelScroll();
  const ready = workspaceId !== null && tabId !== null;
  // Closing a tab after unmount must not clear another workspace's saved scroll.
  const mounted = useMounted();
  // A workspace link can revisit the mounted chat. Refresh its snapshot once
  // per navigation so a position saved since mount takes precedence.
  const scope = useMemo(() => {
    const saved = ready && tabId ? getScrollState(tabId, 'chat') : null;
    const initialPosition: TranscriptPosition | null = saved
      ? (saved.chatPosition ?? {
          intent: saved.stickToBottom === true ? 'following' : 'reading',
          top: saved.top,
          left: saved.left,
        })
      : null;
    return {
      navigationKey,
      active: false,
      initialPosition,
      write: ready && tabId ? createScrollStateWriter(tabId, 'chat') : null,
    };
  }, [tabId, ready, getScrollState, createScrollStateWriter, navigationKey]);

  useLayoutEffect(() => {
    scope.active = true;
    return () => {
      scope.active = false;
    };
  }, [scope]);

  const onPositionChange = useCallback(
    (position: TranscriptPosition) => {
      if (scope.active) {
        scope.write?.({ top: position.top, left: position.left, chatPosition: position });
      }
    },
    [scope]
  );

  const clearTab = useCallback(
    (closedTabId: string) => {
      if (mounted.current && workspaceId !== null) {
        clearScrollState(closedTabId);
      }
    },
    [workspaceId, clearScrollState, mounted]
  );

  return { ready, initialPosition: scope.initialPosition, onPositionChange, clearTab };
}

/** Adapts committed chat snapshots while retaining the session-close capability. */
export function useChatTranscriptPersistence({
  workspaceId,
  sessionId,
  navigationKey,
}: UseChatTranscriptPersistenceOptions) {
  const { clearTab, ...persistence } = useTranscriptPositionPersistence({
    workspaceId,
    navigationKey,
    tabId: sessionId === null ? null : `chat-${sessionId}`,
  });
  const clearSession = useCallback(
    (closedSessionId: string) => {
      clearTab(`chat-${closedSessionId}`);
    },
    [clearTab]
  );
  return { ...persistence, clearSession };
}
