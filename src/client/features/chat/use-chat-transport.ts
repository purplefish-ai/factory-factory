import { useCallback } from 'react';
import { dispatchSubagentChange } from '@/client/lib/subagent-events';
import { forwardWorkspaceNotificationRequest } from '@/client/lib/workspace-notification-events';
import type { WebSocketMessage } from '@/lib/chat-protocol';
import type { ChatAction } from './reducer';
import { createActionFromWebSocketMessage } from './reducer';
import {
  clearToolInputAccumulator,
  handleToolInputStreaming,
  type ToolInputAccumulatorState,
} from './streaming-utils';

// =============================================================================
// Types
// =============================================================================

export interface UseChatTransportOptions {
  dispatch: React.Dispatch<ChatAction>;
  onPromptChange?: (reason?: 'stopping') => void;
  toolInputAccumulatorRef: React.MutableRefObject<ToolInputAccumulatorState>;
}

export interface UseChatTransportReturn {
  /** Handles a frame already validated by `parseChatServerMessage`. */
  handleMessage: (message: WebSocketMessage) => void;
}

function dispatchEphemeralBrowserEvent(wsMessage: WebSocketMessage): boolean {
  if (wsMessage.type === 'subagents_changed') {
    dispatchSubagentChange({
      sessionId: wsMessage.sessionId,
      subagentId: wsMessage.subagentId,
      change: wsMessage.change,
    });
    return true;
  }

  if (wsMessage.type === 'workspace_notification_request') {
    forwardWorkspaceNotificationRequest({
      workspaceId: wsMessage.workspaceId,
      workspaceName: wsMessage.workspaceName,
      sessionCount: wsMessage.sessionCount,
      finishedAt: wsMessage.finishedAt,
    });
    return true;
  }

  return false;
}

// =============================================================================
// Hook Implementation
// =============================================================================

export function useChatTransport(options: UseChatTransportOptions): UseChatTransportReturn {
  const { dispatch, toolInputAccumulatorRef, onPromptChange } = options;

  const handleMessage = useCallback(
    (wsMessage: WebSocketMessage) => {
      // session_delta wraps an inner websocket event from the SessionStore stream
      if (wsMessage.type === 'session_delta') {
        handleMessage(wsMessage.data);
        return;
      }

      if (wsMessage.type === 'session_snapshot' || wsMessage.type === 'session_replay_batch') {
        clearToolInputAccumulator(toolInputAccumulatorRef.current);
      }

      if (
        wsMessage.type === 'session_runtime_updated' &&
        wsMessage.sessionRuntime.phase === 'stopping'
      ) {
        onPromptChange?.('stopping');
      } else if (
        wsMessage.type === 'message_state_changed' ||
        wsMessage.type === 'queue_updated' ||
        (wsMessage.type === 'session_runtime_snapshot' &&
          wsMessage.sessionRuntime.phase !== 'running') ||
        wsMessage.type === 'transcript_message_committed' ||
        wsMessage.type === 'error'
      ) {
        onPromptChange?.();
      }
      if (dispatchEphemeralBrowserEvent(wsMessage)) {
        return;
      }

      // Apply a completed input before forwarding the stream event.
      if (wsMessage.type === 'agent_message') {
        const input = handleToolInputStreaming(wsMessage.data, toolInputAccumulatorRef);
        if (input) {
          dispatch(input);
        }
      }

      // Convert WebSocket message to action and dispatch
      const action = createActionFromWebSocketMessage(wsMessage);
      if (action) {
        dispatch(action);
      }
    },
    [dispatch, toolInputAccumulatorRef, onPromptChange]
  );

  return { handleMessage };
}
