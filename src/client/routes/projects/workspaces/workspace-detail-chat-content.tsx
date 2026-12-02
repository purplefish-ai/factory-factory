import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import type { useChatWebSocket } from '@/client/features/chat';
import {
  AgentErrorStrip,
  ChatInput,
  getChatPendingRequestType,
  PermissionPrompt,
  QuestionPrompt,
  useGroupedChatMessages,
  useTranscriptSend,
  ChatTranscript,
  type TranscriptScrollOptions,
} from '@/client/features/chat';
import { getLiveSessionControlId } from '@/client/features/session-controls';
import {
  SubagentList,
  type SubagentSelection,
  useSubagentTimelineMessages,
} from '@/client/features/subagents';
import { VoiceModeToggle } from '@/client/features/voice';
import { useLatestRef } from '@/client/hooks/use-stable-callback';
import { getPendingRequestPresentation } from '@/client/lib/pending-request-presentation';
import type { CommandInfo, TokenStats } from '@/lib/chat-protocol';
import type { PendingRequestType } from '@/shared/pending-request-types';
import type { SessionRuntimeState } from '@/shared/session-runtime';
import type { WorkspaceInitBanner } from '@/shared/workspace-init';
import type { WorkspaceRetryAvailability } from '@/shared/workspace-init-retry';
import { useAgentErrorRecovery } from './use-agent-error-recovery';
import { useRetryWorkspaceInit } from './use-retry-workspace-init';
import { InitStatusBanner, type InitStatusBannerProps } from './workspace-init-status-banner';

export interface ChatContentProps {
  retryAvailability?: WorkspaceRetryAvailability;
  workspaceId: string;
  onViewSetupOutput?: () => void;
  sessionId: string | null;
  codexAccountId?: string | null;
  resolveWorkspaceFileLink?: (href: string) => string | null;
  onWorkspaceFileLink?: (path: string) => void;
  onOpenSubagent?: (selection: SubagentSelection) => void;
  parentSessionName?: string | null;
  messages: ReturnType<typeof useChatWebSocket>['messages'];
  history?: ReturnType<typeof useChatWebSocket>['transcriptHistory'];
  transcriptPageBoundaries?: ReadonlySet<string>;
  acpPlan?: ReturnType<typeof useChatWebSocket>['acpPlan'];
  sessionStatus: ReturnType<typeof useChatWebSocket>['sessionStatus'];
  sessionRuntime: SessionRuntimeState;
  transcriptScroll: TranscriptScrollOptions;
  pendingRequest: ReturnType<typeof useChatWebSocket>['pendingRequest'];
  approvePermission: ReturnType<typeof useChatWebSocket>['approvePermission'];
  answerQuestion: ReturnType<typeof useChatWebSocket>['answerQuestion'];
  connected: boolean;
  controlsHydrated?: boolean;
  sendMessage: ReturnType<typeof useChatWebSocket>['sendMessage'];
  stopChat: ReturnType<typeof useChatWebSocket>['stopChat'];
  restartSession?: ReturnType<typeof useChatWebSocket>['restartSession'];
  isRestartingSession?: boolean;
  inputRef: ReturnType<typeof useChatWebSocket>['inputRef'];
  chatSettings: ReturnType<typeof useChatWebSocket>['chatSettings'];
  chatCapabilities: ReturnType<typeof useChatWebSocket>['chatCapabilities'];
  chatCapabilitiesLoaded?: boolean;
  updateSettings: ReturnType<typeof useChatWebSocket>['updateSettings'];
  inputDraft: ReturnType<typeof useChatWebSocket>['inputDraft'];
  setInputDraft: ReturnType<typeof useChatWebSocket>['setInputDraft'];
  inputAttachments: ReturnType<typeof useChatWebSocket>['inputAttachments'];
  inputDraftGeneration?: number;
  setInputAttachments: ReturnType<typeof useChatWebSocket>['setInputAttachments'];
  queuedMessages: ReturnType<typeof useChatWebSocket>['queuedMessages'];
  removeQueuedMessage: ReturnType<typeof useChatWebSocket>['removeQueuedMessage'];
  pendingSteer?: ReturnType<typeof useChatWebSocket>['pendingSteer'];
  steerQueuedMessage: ReturnType<typeof useChatWebSocket>['steerQueuedMessage'];
  resumeQueuedMessages: ReturnType<typeof useChatWebSocket>['resumeQueuedMessages'];
  latestThinking: ReturnType<typeof useChatWebSocket>['latestThinking'];
  pendingMessages: ReturnType<typeof useChatWebSocket>['pendingMessages'];
  isCompacting: ReturnType<typeof useChatWebSocket>['isCompacting'];
  slashCommands: CommandInfo[];
  slashCommandsLoaded: ReturnType<typeof useChatWebSocket>['slashCommandsLoaded'];
  tokenStats: TokenStats;
  acpConfigOptions: ReturnType<typeof useChatWebSocket>['acpConfigOptions'];
  setConfigOption: ReturnType<typeof useChatWebSocket>['setConfigOption'];
  autoStartPending?: boolean;
  initBanner: WorkspaceInitBanner | null;
  isScriptFailed: boolean;
  /** Runs a quick action in a new chat; the composer's menu offers it next to this chat. */
  onRunQuickActionInNewChat?: (name: string, prompt: string) => void;
  newChatUnavailableReason?: string | null;
}

function shouldShowStartingState(
  sessionPhase: ReturnType<typeof useChatWebSocket>['sessionStatus']['phase'],
  autoStartPending: boolean
): boolean {
  return sessionPhase === 'starting' || autoStartPending;
}

function getInputPlaceholder({
  loadingSession,
  stopping,
  displayStartingState,
  running,
  promptInFlight,
  pendingRequestType,
  sessionPhase,
  sessionRuntime,
  messageCount,
}: {
  loadingSession: boolean;
  stopping: boolean;
  displayStartingState: boolean;
  running: boolean;
  promptInFlight: boolean;
  pendingRequestType: PendingRequestType | null;
  sessionPhase: ReturnType<typeof useChatWebSocket>['sessionStatus']['phase'];
  sessionRuntime: SessionRuntimeState;
  messageCount: number;
}): string {
  if (loadingSession) {
    return 'Loading session…';
  }
  if (stopping) {
    return 'Stopping…';
  }
  if (displayStartingState && !running) {
    return 'Agent is starting…';
  }
  if (sessionRuntime.phase === 'error') {
    return "Couldn't continue this chat. Type a message to retry…";
  }
  if (pendingRequestType && sessionRuntime.phase === 'running') {
    return getPendingRequestPresentation(pendingRequestType).composerPlaceholder;
  }
  if (promptInFlight) {
    return 'Message will be queued…';
  }
  if (sessionPhase === 'ready' && messageCount === 0) {
    return 'Type a message to start the agent…';
  }
  return 'Type a message…';
}

function getVisibleInitBanner(
  banner: WorkspaceInitBanner | null | undefined,
  isScriptFailed: boolean | undefined
) {
  return banner && !isScriptFailed && banner.kind !== 'info' ? banner : null;
}

function createTranscriptHeader(
  initBanner: WorkspaceInitBanner | null,
  actions: Omit<InitStatusBannerProps, 'banner'>
) {
  return initBanner ? <InitStatusBanner banner={initBanner} {...actions} /> : undefined;
}

function useSubagentNavigation(
  props: Pick<ChatContentProps, 'sessionId' | 'parentSessionName' | 'onOpenSubagent'>,
  timeline: ReturnType<typeof useSubagentTimelineMessages>
) {
  const { sessionId, parentSessionName, onOpenSubagent } = props;
  const { subagents, subagentListState } = timeline;
  const handleOpenSubagent = useCallback(
    (subagentId: string) => {
      const subagent = subagents.find((agent) => agent.id === subagentId);
      if (sessionId && subagent) {
        onOpenSubagent?.({
          parentSessionId: sessionId,
          parentSessionName: parentSessionName?.trim() || 'Untitled session',
          subagent,
        });
      }
    },
    [sessionId, parentSessionName, onOpenSubagent, subagents]
  );
  const runningSubagents = subagents.filter((agent) => agent.status === 'running');
  const singleSubagentId = runningSubagents.length === 1 ? runningSubagents[0]?.id : undefined;
  const openSingleSubagent = useCallback(() => {
    if (singleSubagentId) {
      handleOpenSubagent(singleSubagentId);
    }
  }, [handleOpenSubagent, singleSubagentId]);
  const canOpen = Boolean(onOpenSubagent);
  // Stable identities let the memoized transcript skip composer-only renders.
  const runningSubagentList = useMemo(
    () =>
      canOpen ? (
        <SubagentList
          activeOnly
          state={subagentListState}
          onSelect={(subagent) => handleOpenSubagent(subagent.id)}
        />
      ) : undefined,
    [canOpen, subagentListState, handleOpenSubagent]
  );
  return {
    onOpenSubagent: canOpen ? handleOpenSubagent : undefined,
    onOpenSingleSubagent: canOpen && singleSubagentId ? openSingleSubagent : undefined,
    runningSubagentList,
  };
}

export const ChatContent = memo(function ChatContent(props: ChatContentProps) {
  const autoStartPending = props.autoStartPending ?? false;

  const { retry, retryInit } = useRetryWorkspaceInit(props.workspaceId, props.retryAvailability);
  const timeline = useSubagentTimelineMessages(
    props.messages,
    props.sessionId,
    props.connected,
    props.sessionStatus.phase === 'loading'
  );
  const groupedMessages = useGroupedChatMessages(timeline.messages, {
    filterDuplicateResults: true,
    groupBoundaries: props.transcriptPageBoundaries,
  });
  const subagentNavigation = useSubagentNavigation(props, timeline);
  const queuedMessageIds = useMemo(
    () => new Set(props.queuedMessages.map((msg) => msg.id)),
    [props.queuedMessages]
  );
  const { sendMessage, transcriptScroll } = useTranscriptSend(
    props.sendMessage,
    props.transcriptScroll
  );
  const handleCompact = useCallback(
    () => sendMessage('/compact', { preserveInput: true }),
    [sendMessage]
  );

  const running = props.sessionStatus.phase === 'running';
  const promptInFlight = props.sessionRuntime.work?.promptInFlight ?? running;
  const stopping = props.sessionStatus.phase === 'stopping';
  const displayStartingState = shouldShowStartingState(props.sessionStatus.phase, autoStartPending);
  const loadingSession = props.sessionStatus.phase === 'loading';
  const inputDisabled = !props.connected || loadingSession;
  const draftSessionId =
    !inputDisabled &&
    props.controlsHydrated === true &&
    props.transcriptScroll.active &&
    props.transcriptScroll.ready
      ? props.sessionId
      : null;
  // A widget action is valid only for the visit that rendered it.
  const draftTarget = useMemo(() => (draftSessionId ? { draftSessionId } : null), [draftSessionId]);
  const currentDraftTarget = useRef(draftTarget);
  const inputDraftRef = useLatestRef(props.inputDraft);
  const { setInputDraft } = props;
  useLayoutEffect(() => {
    currentDraftTarget.current = draftTarget;
    return () => {
      currentDraftTarget.current = null;
    };
  }, [draftTarget]);
  const onDraftFollowup = useCallback(
    (text: string) => {
      if (!draftTarget || currentDraftTarget.current !== draftTarget) {
        return;
      }
      const current = inputDraftRef.current;
      const separator =
        !current || current.endsWith('\n\n') ? '' : current.endsWith('\n') ? '\n' : '\n\n';
      const next = `${current}${separator}${text}`;
      inputDraftRef.current = next;
      setInputDraft(next);
    },
    [draftTarget, setInputDraft]
  );

  const permissionRequestId =
    props.pendingRequest.type === 'permission' ? props.pendingRequest.request.requestId : null;
  const pendingRequestType = getChatPendingRequestType(props.pendingRequest, props.sessionRuntime);
  const isPlanApproval = pendingRequestType === 'plan_approval';

  useEffect(() => {
    if (!(isPlanApproval && permissionRequestId)) {
      return;
    }
    const activeElement = document.activeElement;
    if (activeElement && activeElement !== document.body) {
      return;
    }
    props.inputRef?.current?.focus();
  }, [isPlanApproval, permissionRequestId, props.inputRef]);

  const placeholder = getInputPlaceholder({
    loadingSession,
    stopping,
    displayStartingState,
    running,
    promptInFlight,
    pendingRequestType,
    sessionPhase: props.sessionStatus.phase,
    sessionRuntime: props.sessionRuntime,
    messageCount: props.messages.length,
  });
  // The runtime error is pinned above the composer so it never scrolls away.
  const agentError = useAgentErrorRecovery({
    sessionId: props.sessionId,
    sessionRuntime: props.sessionRuntime,
    messages: props.messages,
    queuedMessageIds,
    connected: props.connected,
    hasPendingMessages: props.pendingMessages.size > 0,
    sendMessage,
    restartSession: props.restartSession,
    isRestartingSession: props.isRestartingSession,
  });
  const visibleInitBanner = getVisibleInitBanner(props.initBanner, props.isScriptFailed);
  const { retryAvailability, resumeQueuedMessages } = props;
  const header = useMemo(
    () =>
      createTranscriptHeader(visibleInitBanner, {
        retryAvailability,
        retryPending: retryInit.isPending,
        onRetry: retry,
        onPlay: resumeQueuedMessages,
      }),
    [visibleInitBanner, retryAvailability, retryInit.isPending, retry, resumeQueuedMessages]
  );

  // A stable element keeps the memoized composer from re-rendering on every streamed chunk.
  const voiceToggle = useMemo(
    () => (
      <VoiceModeToggle
        sessionId={props.sessionId}
        onFinalTranscript={sendMessage}
        running={running}
        disabled={inputDisabled}
      />
    ),
    [props.sessionId, sendMessage, running, inputDisabled]
  );

  return (
    <div className="relative flex h-full flex-col overflow-hidden">
      <ChatTranscript
        contentClassName="mx-auto w-full max-w-4xl"
        onViewSetupOutput={props.onViewSetupOutput}
        sessionId={props.sessionId}
        thinkingInFooter
        activeHook={props.sessionRuntime.activeHook}
        pendingRequestType={props.sessionRuntime.phase === 'running' ? pendingRequestType : null}
        header={header}
        workspaceId={props.workspaceId}
        messages={groupedMessages}
        pendingMessages={props.pendingMessages}
        history={props.history}
        subagentTimelineError={timeline.error}
        runningSubagentIconIndices={timeline.runningSubagentIconIndices}
        {...subagentNavigation}
        acpPlan={props.acpPlan}
        running={running}
        work={props.sessionRuntime.work}
        controlSessionId={getLiveSessionControlId(
          props.sessionId,
          props.connected && props.controlsHydrated === true,
          props.sessionRuntime
        )}
        startingSession={displayStartingState}
        loadingSession={loadingSession}
        latestThinking={props.latestThinking ?? null}
        scroll={transcriptScroll}
        pendingSteerMessageId={props.pendingSteer?.messageId}
        queuedMessageIds={queuedMessageIds}
        onRemoveQueuedMessage={props.removeQueuedMessage}
        onSteerQueuedMessage={
          props.connected && promptInFlight && !stopping && !props.isCompacting
            ? props.steerQueuedMessage
            : undefined
        }
        isCompacting={props.isCompacting}
        resolveWorkspaceFileLink={props.resolveWorkspaceFileLink}
        onWorkspaceFileLink={props.onWorkspaceFileLink}
        onDraftFollowup={draftTarget ? onDraftFollowup : undefined}
        initBanner={props.initBanner}
      />
      <div className="z-20 flex max-h-full min-h-0 flex-col border-t bg-background pb-safe">
        {agentError && <AgentErrorStrip className="shrink-0" {...agentError} />}
        <PermissionPrompt
          permission={
            props.pendingRequest.type === 'permission' ? props.pendingRequest.request : null
          }
          onApprove={props.approvePermission}
          className="min-h-0 shrink overflow-y-auto"
        />
        <div className="min-h-0 shrink overflow-y-auto">
          <QuestionPrompt
            question={
              props.pendingRequest.type === 'question' ? props.pendingRequest.request : null
            }
            onAnswer={props.answerQuestion}
          />
        </div>

        <div className="flex min-h-0 shrink items-stretch gap-2">
          <ChatInput
            leadingControls={voiceToggle}
            className="mx-auto w-full max-w-4xl flex-1 min-w-0"
            onSend={sendMessage}
            onCompact={handleCompact}
            onStop={props.stopChat}
            disabled={inputDisabled}
            running={running}
            promptInFlight={promptInFlight}
            stopping={stopping}
            isCompacting={props.isCompacting}
            inputRef={props.inputRef}
            placeholder={placeholder}
            settings={props.chatSettings}
            capabilities={props.chatCapabilities}
            capabilitiesLoaded={props.chatCapabilitiesLoaded}
            onSettingsChange={props.updateSettings}
            value={props.inputDraft}
            onChange={props.setInputDraft}
            attachments={props.inputAttachments}
            onAttachmentsChange={props.setInputAttachments}
            pendingMessageCount={props.pendingMessages.size}
            slashCommands={props.slashCommands}
            slashCommandsLoaded={props.slashCommandsLoaded}
            tokenStats={props.tokenStats}
            workspaceId={props.workspaceId}
            codexAccountId={props.codexAccountId}
            acpConfigOptions={props.acpConfigOptions}
            onSetConfigOption={props.setConfigOption}
            onRunQuickActionInNewChat={props.onRunQuickActionInNewChat}
            newChatUnavailableReason={props.newChatUnavailableReason}
          />
        </div>
      </div>
    </div>
  );
});
