import { type RefObject, useMemo } from 'react';
import { type TranscriptPosition, useChatSessionState } from '@/client/features/chat';
import { WorkspaceChatImageDropZone } from './workspace-chat-image-drop-zone';
import type { ChatWorkspaceView } from './workspace-chat-view-model';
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

// Pass individual fields to memo(ChatContent) so a fresh context object
// with the same visible values does not re-render the transcript or composer.
export function WorkspaceChat(props: WorkspaceChatProps) {
  const { workspace, sessionId, inputRef, active, position } = props;
  const { runtimeSessionId, processStatus, pendingSteer, inputDraftGeneration, ...session } =
    useChatSessionState();
  const { workspaceId } = workspace;

  // The chat state can still describe the previous session for a render after a
  // switch, so the transcript waits for the selected session's hydration.
  const ready = position.ready && sessionId !== null && runtimeSessionId === sessionId;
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

  const phase = session.sessionStatus.phase;
  const autoStartPending =
    props.issueAutoStart &&
    sessionId !== null &&
    (phase === 'loading' || phase === 'ready') &&
    processStatus.state === 'unknown' &&
    hasUserMessageWithoutAgentMessage(session.messages);

  return (
    <WorkspaceChatImageDropZone
      workspaceId={workspaceId}
      sessionId={sessionId}
      connected={session.connected}
      sessionStatus={session.sessionStatus}
      chatCapabilities={session.chatCapabilities}
      inputDraftGeneration={inputDraftGeneration}
      setInputAttachments={session.setInputAttachments}
      inputRef={inputRef}
    >
      <ChatContent
        {...session}
        workspace={workspace}
        inputRef={inputRef}
        sessionId={sessionId}
        sessionName={props.sessionName}
        claudeAccountId={props.claudeAccountId}
        codexAccountId={props.codexAccountId}
        autoStartPending={autoStartPending}
        pendingSteerMessageId={pendingSteer?.messageId}
        scroll={scroll}
      />
    </WorkspaceChatImageDropZone>
  );
}
