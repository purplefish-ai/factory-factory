import { useMutationState } from '@tanstack/react-query';
import { getMutationKey } from '@trpc/react-query';
import { useCallback, useEffect, useInsertionEffect, useRef } from 'react';
import { toast } from 'sonner';
import { trpc } from '@/client/data/trpc';
import { useLatestRef } from '@/client/hooks/use-stable-callback';
import { useWebSocketTransport, type WebSocketSend } from '@/hooks/use-websocket-transport';
import type {
  ChatMessage,
  ChatSettings,
  CommandInfo,
  MessageAttachment,
  QueuedMessage,
  TokenStats,
  WebSocketMessage,
} from '@/lib/chat-protocol';
import { PROMPT_CAPABILITY } from '@/lib/chat-protocol';
import { buildWebSocketUrl } from '@/lib/websocket-config';
import { SessionReplayAssembler } from '@/shared/acp-protocol/protocol/replay-framing';
import type { AcpPlanCollection } from '@/shared/acp-protocol/task-plan';
import type { ChatBarCapabilities } from '@/shared/chat-capabilities';
import type { SessionRuntimeState } from '@/shared/session-runtime';
import { chatCachedMetadata, type OfferedMetadata } from './chat-cached-metadata';
import { readChatFrame, reportInvalidReplayFrame } from './chat-frame-diagnostics';
import type { PromptReview } from './pending-submissions';
import type {
  AcpConfigOption,
  AcpPlanState,
  PendingMessageContent,
  PendingRequest,
  SessionStatus,
} from './reducer';
import type { SendMessageOptions } from './use-chat-actions';
import { useChatState } from './use-chat-state';
import {
  evaluateHydrationBatch,
  evaluateLoadSessionRetry,
  getHydrationBatch,
  parseHydrationLoadError,
  scheduleConnectLoadingStart,
} from './use-chat-websocket-hydration';
import { usePromptDelivery } from './use-prompt-delivery';
import { useTranscriptHistory, type TranscriptHistoryControls } from './use-transcript-history';

const LOAD_SESSION_RETRY_TIMEOUT_MS = 10_000;

/**
 * A load belongs to the connection that sent it: replayed on a later socket,
 * its metadata offer would no longer match what that connection resolves.
 */
function sendLoadSession(send: WebSocketSend, loadRequestId: string, offered: OfferedMetadata) {
  const cachedMetadata = offered.offer;
  send(
    {
      type: 'load_session',
      capability: PROMPT_CAPABILITY,
      loadRequestId,
      ...(cachedMetadata ? { cachedMetadata } : {}),
    },
    { queuePolicy: 'drop' }
  );
}

// =============================================================================
// Types
// =============================================================================

interface UseChatWebSocketOptions {
  /**
   * Database session ID (required).
   * This is the primary key for the agent session record.
   * Must be provided before connecting - the hook will not connect without it.
   */
  dbSessionId: string | null;
}

export interface UseChatWebSocketReturn {
  // State
  messages: ChatMessage[];
  transcriptHistory?: TranscriptHistoryControls;
  transcriptPageBoundaries?: ReadonlySet<string>;
  connected: boolean;
  // Session lifecycle status (replaces running, stopping, loadingSession, startingSession)
  sessionStatus: SessionStatus;
  // Claude process status (alive vs stopped)
  processStatus: ReturnType<typeof useChatState>['processStatus'];
  // Authoritative runtime snapshot for the selected session
  sessionRuntime: SessionRuntimeState;
  /**
   * The dbSessionId the current reducer state was hydrated for, or null
   * before the first hydration. On the render that selects another session it
   * still names the previous one; the switch then clears it until the new
   * session's hydration arrives, so consumers can tell whether sessionRuntime
   * describes dbSessionId yet.
   */
  runtimeSessionId: string | null;
  /** Current transport has accepted its own hydration, distinct from retained browsing state. */
  controlsHydrated: boolean;
  // Pending interactive request (permission or user question)
  pendingRequest: PendingRequest;
  // Chat settings
  chatSettings: ChatSettings;
  chatCapabilities: ChatBarCapabilities;
  chatCapabilitiesLoaded: boolean;
  // Input draft (preserved across tab switches)
  inputDraft: string;
  // Input attachments (for recovery on rejection)
  inputAttachments: MessageAttachment[];
  inputDraftGeneration: number;
  // Message queue state
  queuedMessages: QueuedMessage[];
  // Latest thinking content from extended thinking mode
  latestThinking: string | null;
  promptReview?: PromptReview;
  deliveryReady?: boolean;
  // Pending messages awaiting backend confirmation (Map from ID to content for recovery)
  pendingMessages: Map<string, PendingMessageContent>;
  // Context compaction state
  isCompacting: boolean;
  // Slash commands from CLI initialize response
  slashCommands: CommandInfo[];
  // Whether slash commands have finished loading for this session
  slashCommandsLoaded: boolean;
  // Accumulated token usage stats for the session
  tokenStats: TokenStats;
  // ACP agent plan state for structured task list rendering
  acpPlan: AcpPlanState | null;
  acpPlans: AcpPlanCollection | null;
  // ACP agent-provided config options for config selector UI
  acpConfigOptions: AcpConfigOption[] | null;
  // Actions
  sendMessage: (text: string, options?: SendMessageOptions) => void;
  stopChat: () => void;
  restartSession: () => void;
  // A restart of this session is in flight
  isRestartingSession: boolean;
  approvePermission: (requestId: string, allow: boolean, optionId?: string) => void;
  answerQuestion: (requestId: string, answers: Record<string, string | string[]>) => void;
  updateSettings: (settings: Partial<ChatSettings>) => void;
  setInputDraft: (draft: string) => void;
  setInputAttachments: ReturnType<typeof useChatState>['setInputAttachments'];
  removeQueuedMessage: (id: string) => void;
  pendingSteer: ReturnType<typeof useChatState>['pendingSteer'];
  steerQueuedMessage: (id: string) => void;
  resumeQueuedMessages: () => void;
  // ACP config option action
  setConfigOption: (configId: string, value: string) => void;
}

// =============================================================================
// Hook Implementation
// =============================================================================

/**
 * Chat WebSocket hook that composes transport and state management.
 *
 * This is a thin wrapper that:
 * 1. Uses useWebSocketTransport for connection management
 * 2. Uses useChatState for all chat state and actions
 * 3. Wires them together with the appropriate callbacks
 */
function restartedSessionId(variables: unknown): string | undefined {
  return typeof variables === 'object' &&
    variables !== null &&
    'id' in variables &&
    typeof variables.id === 'string'
    ? variables.id
    : undefined;
}

export function useChatWebSocket(options: UseChatWebSocketOptions): UseChatWebSocketReturn {
  const { dbSessionId } = options;

  // Unique connection ID for this browser window (stable across reconnects)
  const connectionIdRef = useRef<string>(
    `conn-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`
  );

  // Build WebSocket URL - null if no dbSessionId (transport won't connect)
  const url = dbSessionId
    ? buildWebSocketUrl('/chat', {
        sessionId: dbSessionId,
        connectionId: connectionIdRef.current,
      })
    : null;

  // Ref-wiring pattern to break circular dependency:
  // - useChatState needs a `send` function to send WebSocket messages
  // - useWebSocketTransport provides `send`, but needs `handleMessage` from chat state
  // Solution: Create a ref that starts as a no-op, pass a callback that uses the ref
  // to useChatState, then wire up the ref to transport.send after transport is created.
  // The ref is wired in an insertion effect, before any layout or passive effect
  // (including the transport's connect) can send.
  const replayAssembler = useRef(new SessionReplayAssembler(reportInvalidReplayFrame));
  const sendRef = useRef<WebSocketSend>(() => false);
  const currentLoadRequestIdRef = useRef<string | null>(null);
  const exhaustedLoadRequestIdRef = useRef<string | null>(null);
  const currentLoadGenerationRef = useRef(0);
  const loadTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cancelConnectLoadingRef = useRef<(() => void) | null>(null);
  // Metadata this connection offered in its loads; acknowledgements resolve against it.
  const offeredMetadataRef = useRef<OfferedMetadata | null>(null);

  const clearLoadTimeout = useCallback(() => {
    if (loadTimeoutRef.current) {
      clearTimeout(loadTimeoutRef.current);
      loadTimeoutRef.current = null;
    }
  }, []);

  const clearConnectLoadingTimeout = useCallback(() => {
    cancelConnectLoadingRef.current?.();
    cancelConnectLoadingRef.current = null;
  }, []);

  const {
    handoffRef,
    connect: connectDelivery,
    disconnect: disconnectDelivery,
    refresh,
    review: promptReview,
    ready: deliveryReady,
  } = usePromptDelivery(dbSessionId, sendRef);
  const chat = useChatState({
    handoffRef,
    onPromptChange: refresh,
    dbSessionId,
    send: useCallback<WebSocketSend>((message, options) => sendRef.current(message, options), []),
  });
  // The hydration markers are reducer state: SESSION_HYDRATED records one, and a
  // session switch (SESSION_SWITCH_START) clears both, so switching A -> B -> A
  // before B hydrates cannot treat the reset runtime as A's. Same-session
  // reconnects keep hydratedSessionId so hydrated state is not reported as loading.
  // Connect handlers read it through this ref, which admission also updates.
  const hydratedSessionIdRef = useLatestRef(chat.hydratedSessionId);

  const scheduleLoadRetry = useCallback(
    (loadGeneration: number, loadRequestId: string, offered: OfferedMetadata, retryAttempt = 1) => {
      clearLoadTimeout();
      loadTimeoutRef.current = setTimeout(() => {
        const decision = evaluateLoadSessionRetry({
          loadGeneration,
          currentLoadGeneration: currentLoadGenerationRef.current,
          loadRequestId,
          currentLoadRequestId: currentLoadRequestIdRef.current,
          retryAttempt,
        });
        loadTimeoutRef.current = null;
        if (decision === 'exhausted') {
          exhaustedLoadRequestIdRef.current = loadRequestId;
          currentLoadRequestIdRef.current = null;
          clearConnectLoadingTimeout();
          chat.dispatch({ type: 'SESSION_LOADING_END' });
          return;
        }
        if (decision !== 'retry') {
          return;
        }

        sendLoadSession(sendRef.current, loadRequestId, offered);
        scheduleLoadRetry(loadGeneration, loadRequestId, offered, retryAttempt + 1);
      }, LOAD_SESSION_RETRY_TIMEOUT_MS);
    },
    [chat.dispatch, clearConnectLoadingTimeout, clearLoadTimeout]
  );

  const handleLoadError = useCallback(
    (data: WebSocketMessage): boolean => {
      const loadError = parseHydrationLoadError(data);
      if (loadError) {
        if (loadError.loadRequestId !== currentLoadRequestIdRef.current) {
          return true;
        }
        currentLoadRequestIdRef.current = null;
        exhaustedLoadRequestIdRef.current = loadError.loadRequestId;
        clearLoadTimeout();
        clearConnectLoadingTimeout();
        chat.dispatch({ type: 'SESSION_LOADING_END' });
        chat.handleMessage(data);
        return true;
      }
      return false;
    },
    [chat.handleMessage, chat.dispatch, clearLoadTimeout, clearConnectLoadingTimeout]
  );

  /** Records hydration for snapshots and replay batches; false drops a stale one. */
  const admitHydrationBatch = useCallback(
    (data: WebSocketMessage): boolean => {
      const batch = getHydrationBatch(data);
      if (!batch) {
        return true;
      }
      const decision = evaluateHydrationBatch(
        batch,
        currentLoadRequestIdRef.current,
        exhaustedLoadRequestIdRef.current
      );
      if (decision === 'drop') {
        // A hydration response with a loadRequestId can arrive late (for example
        // from a prior reconnect attempt). Ignore it so stale replay batches
        // do not overwrite newer in-memory state.
        return false;
      }
      if (dbSessionId) {
        hydratedSessionIdRef.current = dbSessionId;
        chat.dispatch({ type: 'SESSION_HYDRATED', payload: { sessionId: dbSessionId } });
      }
      if (decision === 'match') {
        currentLoadRequestIdRef.current = null;
        exhaustedLoadRequestIdRef.current = null;
        clearLoadTimeout();
        clearConnectLoadingTimeout();
      } else {
        exhaustedLoadRequestIdRef.current = null;
      }
      return true;
    },
    [chat.dispatch, clearConnectLoadingTimeout, clearLoadTimeout, dbSessionId]
  );

  // Handle incoming messages: validate each reassembled frame once, then delegate
  const handleMessage = useCallback(
    (raw: unknown) => {
      const data = readChatFrame(replayAssembler.current.accept(raw));
      if (data === null || handleLoadError(data) || !admitHydrationBatch(data)) {
        return;
      }
      if (data.type === 'provider_notice') {
        const { severity, title, description } = data.notice;
        const method =
          severity === 'error' || severity === 'warning' || severity === 'info'
            ? severity
            : 'message';
        toast[method](title, { description: description ?? undefined });
        return;
      }
      const message = chatCachedMetadata.accept(data, offeredMetadataRef.current);
      if (message) {
        chat.handleMessage(message);
      }
    },
    [admitHydrationBatch, chat.handleMessage, handleLoadError]
  );

  // Handle connection established - request session data and available sessions.
  // The transport drops frames from a replaced socket, so resetting a partial
  // replay here also keeps one from carrying over to another session.
  const handleConnected = useCallback(() => {
    replayAssembler.current.reset();
    chat.dispatch({ type: 'CONNECTION_CHANGED' });
    connectDelivery(chat.dispatch);
    const hasHydratedSession = dbSessionId !== null && hydratedSessionIdRef.current === dbSessionId;
    clearConnectLoadingTimeout();
    cancelConnectLoadingRef.current = scheduleConnectLoadingStart({
      hasHydratedSession,
      onLoadingStart: () => {
        chat.dispatch({ type: 'SESSION_LOADING_START' });
      },
    });
    const loadGeneration = currentLoadGenerationRef.current + 1;
    currentLoadGenerationRef.current = loadGeneration;
    const loadRequestId = `load-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
    exhaustedLoadRequestIdRef.current = null;
    currentLoadRequestIdRef.current = loadRequestId;
    const offered = chatCachedMetadata.offer();
    offeredMetadataRef.current = offered;
    scheduleLoadRetry(loadGeneration, loadRequestId, offered);
    sendLoadSession(sendRef.current, loadRequestId, offered); // Hydrates via snapshot or replay batch
  }, [chat.dispatch, clearConnectLoadingTimeout, dbSessionId, scheduleLoadRetry, connectDelivery]);

  // Handle disconnection - clear loading state to avoid stuck spinner
  const handleDisconnected = useCallback(() => {
    replayAssembler.current.reset();
    offeredMetadataRef.current = null;
    chat.dispatch({ type: 'CONNECTION_CHANGED' });
    disconnectDelivery();
    chat.handleDisconnected();
    currentLoadRequestIdRef.current = null;
    exhaustedLoadRequestIdRef.current = null;
    currentLoadGenerationRef.current += 1;
    clearLoadTimeout();
    clearConnectLoadingTimeout();
    chat.dispatch({ type: 'SESSION_LOADING_END' });
  }, [
    chat.dispatch,
    chat.handleDisconnected,
    clearConnectLoadingTimeout,
    clearLoadTimeout,
    disconnectDelivery,
  ]);

  // Ensure pending load timers cannot fire after unmount.
  useEffect(() => {
    return () => {
      replayAssembler.current.reset();
      currentLoadRequestIdRef.current = null;
      exhaustedLoadRequestIdRef.current = null;
      currentLoadGenerationRef.current += 1;
      clearLoadTimeout();
      clearConnectLoadingTimeout();
    };
  }, [clearConnectLoadingTimeout, clearLoadTimeout]);

  // Set up transport with callbacks
  const transport = useWebSocketTransport({
    url,
    onMessage: handleMessage,
    onConnected: handleConnected,
    onDisconnected: handleDisconnected,
    announceConnectionLoss: true,
  });

  // Wire up the send function to the transport
  useInsertionEffect(() => {
    sendRef.current = transport.send;
  }, [transport.send]);

  const { mutate: restartSessionMutate } = trpc.session.restartSession.useMutation({
    onError: (error) => toast.error(`Couldn't restart session. ${error.message}`),
  });
  // Every in-flight restart, not just this observer's latest, so restarting a
  // second session cannot clear the first one's pending state early.
  const restartingSessionIds = useMutationState({
    filters: { mutationKey: getMutationKey(trpc.session.restartSession), status: 'pending' },
    select: (mutation) => restartedSessionId(mutation.state.variables),
  });
  const isRestartingSession = dbSessionId !== null && restartingSessionIds.includes(dbSessionId);
  const restartSession = useCallback(() => {
    if (!dbSessionId) {
      return;
    }
    restartSessionMutate({ id: dbSessionId });
  }, [dbSessionId, restartSessionMutate]);

  const controlsHydrated =
    transport.connected && dbSessionId !== null && chat.controlsHydratedSessionId === dbSessionId;
  const utils = trpc.useUtils();
  const transcriptHistory = useTranscriptHistory({
    sessionId: dbSessionId,
    enabled: controlsHydrated && chat.sessionStatus.phase !== 'loading',
    messages: chat.messages,
    history: chat.transcriptHistory,
    dispatch: chat.dispatch,
    fetchPage: useCallback(
      (input, signal) => utils.client.session.readTranscriptPage.query(input, { signal }),
      [utils.client]
    ),
  });

  return {
    // State from chat
    messages: chat.messages,
    transcriptHistory,
    transcriptPageBoundaries: chat.transcriptPageBoundaries,
    connected: transport.connected,
    runtimeSessionId: chat.hydratedSessionId,
    controlsHydrated,
    sessionStatus: chat.sessionStatus,
    processStatus: chat.processStatus,
    sessionRuntime: chat.sessionRuntime,
    pendingRequest: chat.pendingRequest,
    chatSettings: chat.chatSettings,
    chatCapabilities: chat.chatCapabilities,
    chatCapabilitiesLoaded: chat.chatCapabilitiesLoaded,
    inputDraft: chat.inputDraft,
    inputAttachments: chat.inputAttachments,
    inputDraftGeneration: chat.inputDraftGeneration,
    queuedMessages: chat.queuedMessages,
    latestThinking: chat.latestThinking,
    pendingMessages: chat.pendingMessages,
    promptReview,
    deliveryReady,
    isCompacting: chat.isCompacting,
    slashCommands: chat.slashCommands,
    slashCommandsLoaded: chat.slashCommandsLoaded,
    tokenStats: chat.tokenStats,
    acpPlan: chat.acpPlan,
    acpPlans: chat.acpPlans,
    acpConfigOptions: chat.acpConfigOptions,
    // Actions from chat
    sendMessage: chat.sendMessage,
    stopChat: chat.stopChat,
    restartSession,
    isRestartingSession,
    approvePermission: chat.approvePermission,
    answerQuestion: chat.answerQuestion,
    updateSettings: chat.updateSettings,
    setInputDraft: chat.setInputDraft,
    setInputAttachments: chat.setInputAttachments,
    removeQueuedMessage: chat.removeQueuedMessage,
    pendingSteer: chat.pendingSteer,
    steerQueuedMessage: chat.steerQueuedMessage,
    resumeQueuedMessages: chat.resumeQueuedMessages,
    setConfigOption: chat.setConfigOption,
  };
}
