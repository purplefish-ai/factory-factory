import { type RefObject, useMemo } from 'react';
import {
  type TranscriptPosition,
  type TranscriptScrollOptions,
  type UseChatWebSocketReturn,
  useChatSessionState,
} from '@/client/features/chat';
import { WorkspaceChatImageDropZone } from './workspace-chat-image-drop-zone';
import type {
  ChatComposerView,
  ChatPendingRequestView,
  ChatQueueView,
  ChatSessionView,
  ChatTranscriptView,
  ChatWorkspaceView,
} from './workspace-chat-view-model';
import { ChatContent } from './workspace-detail-chat-content';
import { hasUserMessageWithoutAgentMessage } from './workspace-detail-container.utils';

export interface WorkspaceChatProps {
  /** Built by the container and memoized, so a layout render does not re-render the chat. */
  workspace: ChatWorkspaceView;
  sessionId: string | null;
  sessionName?: string | null;
  navigationKey?: string;
  requestId?: string | null;
  messageId?: string | null;
  claudeAccountId?: string | null;
  codexAccountId?: string | null;
  inputRef: RefObject<HTMLTextAreaElement | null>;
  /** The workspace was created from a GitHub issue, whose first prompt starts the agent. */
  issueAutoStart: boolean;
  /** The chat is the visible main pane. */
  active: boolean;
  /** The transcript position saved for this session. */
  position: {
    ready: boolean;
    initialPosition: TranscriptPosition | null;
    onPositionChange: (position: TranscriptPosition) => void;
  };
}

function useSessionView(
  session: UseChatWebSocketReturn,
  { sessionId, sessionName, claudeAccountId, codexAccountId, issueAutoStart }: WorkspaceChatProps
): ChatSessionView {
  const phase = session.sessionStatus.phase;
  const autoStartPending =
    issueAutoStart &&
    sessionId !== null &&
    (phase === 'loading' || phase === 'ready') &&
    session.processStatus.state === 'unknown' &&
    hasUserMessageWithoutAgentMessage(session.messages);
  const {
    sessionStatus,
    sessionRuntime,
    connected,
    controlsHydrated,
    isCompacting,
    restartSession,
    isRestartingSession,
  } = session;
  return useMemo(
    () => ({
      sessionId,
      name: sessionName,
      claudeAccountId,
      codexAccountId,
      status: sessionStatus,
      runtime: sessionRuntime,
      connected,
      controlsHydrated,
      autoStartPending,
      isCompacting,
      restart: restartSession,
      isRestarting: isRestartingSession,
    }),
    [
      sessionId,
      sessionName,
      claudeAccountId,
      codexAccountId,
      sessionStatus,
      sessionRuntime,
      connected,
      controlsHydrated,
      autoStartPending,
      isCompacting,
      restartSession,
      isRestartingSession,
    ]
  );
}

function useTranscriptView(
  session: UseChatWebSocketReturn,
  scroll: TranscriptScrollOptions
): ChatTranscriptView {
  const {
    messages,
    transcriptHistory,
    transcriptPageBoundaries,
    acpPlan,
    acpPlans,
    latestThinking,
    pendingMessages,
  } = session;
  return useMemo(
    () => ({
      messages,
      history: transcriptHistory,
      pageBoundaries: transcriptPageBoundaries,
      acpPlan,
      acpPlans,
      latestThinking,
      pendingMessages,
      scroll,
    }),
    [
      messages,
      transcriptHistory,
      transcriptPageBoundaries,
      acpPlan,
      acpPlans,
      latestThinking,
      pendingMessages,
      scroll,
    ]
  );
}

function useQueueView(session: UseChatWebSocketReturn): ChatQueueView {
  const {
    queuedMessages,
    removeQueuedMessage,
    steerQueuedMessage,
    resumeQueuedMessages,
    pendingSteer,
  } = session;
  const pendingSteerMessageId = pendingSteer?.messageId;
  return useMemo(
    () => ({
      messages: queuedMessages,
      pendingSteerMessageId,
      remove: removeQueuedMessage,
      steer: steerQueuedMessage,
      resume: resumeQueuedMessages,
    }),
    [
      queuedMessages,
      pendingSteerMessageId,
      removeQueuedMessage,
      steerQueuedMessage,
      resumeQueuedMessages,
    ]
  );
}

function useComposerView(
  session: UseChatWebSocketReturn,
  inputRef: RefObject<HTMLTextAreaElement | null>
): ChatComposerView {
  const {
    inputDraft,
    setInputDraft,
    inputAttachments,
    setInputAttachments,
    inputDraftGeneration,
    chatSettings,
    updateSettings,
    chatCapabilities,
    chatCapabilitiesLoaded,
    slashCommands,
    slashCommandsLoaded,
    tokenStats,
    acpConfigOptions,
    setConfigOption,
    sendMessage,
    stopChat,
  } = session;
  return useMemo(
    () => ({
      inputRef,
      draft: inputDraft,
      setDraft: setInputDraft,
      attachments: inputAttachments,
      setAttachments: setInputAttachments,
      draftGeneration: inputDraftGeneration,
      settings: chatSettings,
      updateSettings,
      capabilities: chatCapabilities,
      capabilitiesLoaded: chatCapabilitiesLoaded,
      slashCommands,
      slashCommandsLoaded,
      tokenStats,
      acpConfigOptions,
      setConfigOption,
      send: sendMessage,
      stop: stopChat,
    }),
    [
      inputRef,
      inputDraft,
      setInputDraft,
      inputAttachments,
      setInputAttachments,
      inputDraftGeneration,
      chatSettings,
      updateSettings,
      chatCapabilities,
      chatCapabilitiesLoaded,
      slashCommands,
      slashCommandsLoaded,
      tokenStats,
      acpConfigOptions,
      setConfigOption,
      sendMessage,
      stopChat,
    ]
  );
}

function usePendingRequestView(session: UseChatWebSocketReturn): ChatPendingRequestView {
  const { pendingRequest, approvePermission, answerQuestion } = session;
  return useMemo(
    () => ({ request: pendingRequest, approvePermission, answerQuestion }),
    [pendingRequest, approvePermission, answerQuestion]
  );
}

/**
 * The selected session's chat. It reads the session from `ChatSessionProvider`,
 * so a streamed event re-renders this component and not the workspace layout
 * around it. Each view model keeps its identity until a field it carries
 * changes.
 */
export function WorkspaceChat(props: WorkspaceChatProps) {
  const { workspace, sessionId, inputRef, active, position } = props;
  const session = useChatSessionState();
  const { workspaceId } = workspace;

  // The chat state can still describe the previous session for a render after a
  // switch, so the transcript waits for the selected session's hydration.
  const ready = position.ready && sessionId !== null && session.runtimeSessionId === sessionId;
  const { initialPosition, onPositionChange } = position;
  const { requestId, messageId, navigationKey } = props;
  const pending = session.pendingRequest;
  const toolUseId =
    requestId && pending.type !== 'none' && pending.request.requestId === requestId
      ? pending.request.toolUseId
      : undefined;
  const scroll = useMemo(
    () => ({
      identity: `${workspaceId}/main/${sessionId ?? 'none'}`,
      active,
      ready,
      initialIntent: 'following' as const,
      initialPosition,
      requestAnchor:
        navigationKey && requestId
          ? { navigationKey, requestId, toolUseId }
          : navigationKey && messageId
            ? { navigationKey, messageId }
            : undefined,
      onPositionChange,
    }),
    [
      workspaceId,
      sessionId,
      active,
      ready,
      initialPosition,
      onPositionChange,
      requestId,
      messageId,
      navigationKey,
      toolUseId,
    ]
  );

  const sessionView = useSessionView(session, props);
  const transcript = useTranscriptView(session, scroll);
  const queue = useQueueView(session);
  const composer = useComposerView(session, inputRef);
  const pendingRequest = usePendingRequestView(session);

  return (
    <WorkspaceChatImageDropZone
      workspaceId={workspaceId}
      sessionId={sessionId}
      connected={session.connected}
      sessionStatus={session.sessionStatus}
      chatCapabilities={session.chatCapabilities}
      inputDraftGeneration={session.inputDraftGeneration}
      setInputAttachments={session.setInputAttachments}
      inputRef={inputRef}
    >
      <ChatContent
        workspace={workspace}
        session={sessionView}
        transcript={transcript}
        queue={queue}
        composer={composer}
        pendingRequest={pendingRequest}
      />
    </WorkspaceChatImageDropZone>
  );
}
