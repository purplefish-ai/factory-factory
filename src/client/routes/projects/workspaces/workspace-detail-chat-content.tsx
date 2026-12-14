import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import {
  AgentErrorStrip,
  ChatInput,
  getChatPendingRequestType,
  PermissionPrompt,
  QuestionPrompt,
  useGroupedChatMessages,
  useTranscriptSend,
  ChatTranscript,
} from '@/client/features/chat';
import { getLiveSessionControlId } from '@/client/features/session-controls';
import { SubagentList, useSubagentTimelineMessages } from '@/client/features/subagents';
import { VoiceModeToggle } from '@/client/features/voice';
import { useLatestRef } from '@/client/hooks/use-stable-callback';
import { getPendingRequestPresentation } from '@/client/lib/pending-request-presentation';
import type { PendingRequestType } from '@/shared/pending-request-types';
import type { SessionRuntimeState } from '@/shared/session-runtime';
import type { WorkspaceInitBanner } from '@/shared/workspace-init';
import { useAgentErrorRecovery } from './use-agent-error-recovery';
import { useRetryWorkspaceInit } from './use-retry-workspace-init';
import type {
  ChatComposerView,
  ChatPendingRequestView,
  ChatQueueView,
  ChatSessionView,
  ChatTranscriptView,
  ChatWorkspaceView,
} from './workspace-chat-view-model';
import { InitStatusBanner, type InitStatusBannerProps } from './workspace-init-status-banner';

export interface ChatContentProps {
  workspace: ChatWorkspaceView;
  session: ChatSessionView;
  transcript: ChatTranscriptView;
  queue: ChatQueueView;
  composer: ChatComposerView;
  pendingRequest: ChatPendingRequestView;
}

type SessionPhase = ChatSessionView['status']['phase'];

function shouldShowStartingState(sessionPhase: SessionPhase, autoStartPending: boolean): boolean {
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
  sessionPhase: SessionPhase;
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
  session: Pick<ChatSessionView, 'sessionId' | 'name'>,
  onOpenSubagent: ChatWorkspaceView['onOpenSubagent'],
  timeline: ReturnType<typeof useSubagentTimelineMessages>
) {
  const { sessionId, name: parentSessionName } = session;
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

/**
 * Appends a transcript widget's follow-up to the draft, or undefined while the
 * chat cannot take input. A widget action is valid only for the visit that
 * rendered it.
 */
function useDraftFollowup(
  draftSessionId: string | null,
  draft: string,
  setDraft: ChatComposerView['setDraft']
) {
  const draftTarget = useMemo(() => (draftSessionId ? { draftSessionId } : null), [draftSessionId]);
  const currentDraftTarget = useRef(draftTarget);
  const draftRef = useLatestRef(draft);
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
      const current = draftRef.current;
      const separator =
        !current || current.endsWith('\n\n') ? '' : current.endsWith('\n') ? '\n' : '\n\n';
      const next = `${current}${separator}${text}`;
      draftRef.current = next;
      setDraft(next);
    },
    [draftTarget, setDraft, draftRef]
  );
  return draftTarget ? onDraftFollowup : undefined;
}

export const ChatContent = memo(function ChatContent({
  workspace,
  session,
  transcript,
  queue,
  composer,
  pendingRequest,
}: ChatContentProps) {
  const { sessionId, status, runtime, connected } = session;
  const autoStartPending = session.autoStartPending ?? false;

  const { retry, retryInit } = useRetryWorkspaceInit(
    workspace.workspaceId,
    workspace.retryAvailability
  );
  const timeline = useSubagentTimelineMessages(
    transcript.messages,
    sessionId,
    connected,
    status.phase === 'loading'
  );
  const groupedMessages = useGroupedChatMessages(timeline.messages, {
    filterDuplicateResults: true,
    groupBoundaries: transcript.pageBoundaries,
  });
  const subagentNavigation = useSubagentNavigation(session, workspace.onOpenSubagent, timeline);
  const queuedMessageIds = useMemo(
    () => new Set(queue.messages.map((msg) => msg.id)),
    [queue.messages]
  );
  const { sendMessage, transcriptScroll } = useTranscriptSend(composer.send, transcript.scroll);
  const handleCompact = useCallback(
    () => sendMessage('/compact', { preserveInput: true }),
    [sendMessage]
  );

  const running = status.phase === 'running';
  const promptInFlight = runtime.work?.promptInFlight ?? running;
  const stopping = status.phase === 'stopping';
  const displayStartingState = shouldShowStartingState(status.phase, autoStartPending);
  const loadingSession = status.phase === 'loading';
  const inputDisabled = !connected || loadingSession;
  const onDraftFollowup = useDraftFollowup(
    !inputDisabled &&
      session.controlsHydrated === true &&
      transcript.scroll.active &&
      transcript.scroll.ready
      ? sessionId
      : null,
    composer.draft,
    composer.setDraft
  );

  const request = pendingRequest.request;
  const permissionRequestId = request.type === 'permission' ? request.request.requestId : null;
  const pendingRequestType = getChatPendingRequestType(request, runtime);
  const asyncQuestion =
    request.type === 'question' &&
    request.request.delivery === 'async' &&
    pendingRequestType === 'user_question';
  const isPlanApproval = pendingRequestType === 'plan_approval';

  const { inputRef } = composer;
  const promptArea = useRef<HTMLDivElement>(null);
  const focusedNavigation = useRef<string | null>(null);
  const { requestAnchor, ready, active } = transcript.scroll;
  const presentedId = request.type === 'none' ? null : request.request.requestId;
  useEffect(() => {
    if (
      !active ||
      !ready ||
      loadingSession ||
      !requestAnchor ||
      requestAnchor.requestId !== presentedId ||
      focusedNavigation.current === requestAnchor.navigationKey
    ) {
      return;
    }
    // Focus the card itself. A subsequent Enter must never approve a tool.
    const frame = requestAnimationFrame(() => {
      const card = promptArea.current?.querySelector<HTMLElement>(
        '[role="form"], [role="alertdialog"]'
      );
      if (card) {
        focusedNavigation.current = requestAnchor.navigationKey;
        card.focus({ preventScroll: true });
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [active, ready, loadingSession, requestAnchor, presentedId]);

  useEffect(() => {
    if (!(isPlanApproval && permissionRequestId)) {
      return;
    }
    const activeElement = document.activeElement;
    if (activeElement && activeElement !== document.body) {
      return;
    }
    inputRef.current?.focus();
  }, [isPlanApproval, permissionRequestId, inputRef]);

  const placeholder = getInputPlaceholder({
    loadingSession,
    stopping,
    displayStartingState,
    running,
    promptInFlight,
    pendingRequestType: asyncQuestion ? null : pendingRequestType,
    sessionPhase: status.phase,
    sessionRuntime: runtime,
    messageCount: transcript.messages.length,
  });
  // The runtime error is pinned above the composer so it never scrolls away.
  const agentError = useAgentErrorRecovery({
    sessionId,
    sessionRuntime: runtime,
    messages: transcript.messages,
    queuedMessageIds,
    connected,
    hasPendingMessages: transcript.pendingMessages.size > 0,
    sendMessage,
    restartSession: session.restart,
    isRestartingSession: session.isRestarting,
  });
  const visibleInitBanner = getVisibleInitBanner(workspace.initBanner, workspace.isScriptFailed);
  const { retryAvailability } = workspace;
  const resumeQueuedMessages = queue.resume;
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
        sessionId={sessionId}
        onFinalTranscript={sendMessage}
        running={running}
        disabled={inputDisabled}
      />
    ),
    [sessionId, sendMessage, running, inputDisabled]
  );

  return (
    <div className="relative flex h-full flex-col overflow-hidden">
      <ChatTranscript
        contentClassName="mx-auto w-full max-w-4xl"
        onViewSetupOutput={workspace.onViewSetupOutput}
        sessionId={sessionId}
        thinkingInFooter
        activeHook={runtime.activeHook}
        asyncQuestion={asyncQuestion}
        pendingRequestType={runtime.phase === 'running' ? pendingRequestType : null}
        header={header}
        workspaceId={workspace.workspaceId}
        messages={groupedMessages}
        pendingMessages={transcript.pendingMessages}
        history={transcript.history}
        subagentTimelineError={timeline.error}
        runningSubagentIconIndices={timeline.runningSubagentIconIndices}
        {...subagentNavigation}
        acpPlan={transcript.acpPlan}
        acpPlans={transcript.acpPlans}
        running={running}
        work={runtime.work}
        controlSessionId={getLiveSessionControlId(
          sessionId,
          connected && session.controlsHydrated === true,
          runtime
        )}
        startingSession={displayStartingState}
        loadingSession={loadingSession}
        latestThinking={transcript.latestThinking ?? null}
        scroll={transcriptScroll}
        pendingSteerMessageId={queue.pendingSteerMessageId}
        queuedMessageIds={queuedMessageIds}
        onRemoveQueuedMessage={queue.remove}
        onSteerQueuedMessage={
          connected && promptInFlight && !stopping && !session.isCompacting
            ? queue.steer
            : undefined
        }
        isCompacting={session.isCompacting}
        resolveWorkspaceFileLink={workspace.resolveFileLink}
        onWorkspaceFileLink={workspace.onFileLink}
        onDraftFollowup={onDraftFollowup}
        initBanner={workspace.initBanner}
      />
      <div
        ref={promptArea}
        className="z-20 flex max-h-full min-h-0 flex-col border-t bg-background pb-safe"
      >
        {agentError && <AgentErrorStrip className="shrink-0" {...agentError} />}
        <PermissionPrompt
          permission={request.type === 'permission' ? request.request : null}
          onApprove={pendingRequest.approvePermission}
          className="min-h-0 shrink overflow-y-auto"
        />
        <div className="min-h-0 shrink overflow-y-auto">
          <QuestionPrompt
            question={request.type === 'question' ? request.request : null}
            onAnswer={pendingRequest.answerQuestion}
          />
        </div>

        <div className="flex min-h-0 shrink items-stretch gap-2">
          <ChatInput
            leadingControls={voiceToggle}
            className="mx-auto w-full max-w-4xl flex-1 min-w-0"
            onSend={sendMessage}
            onCompact={handleCompact}
            onStop={composer.stop}
            disabled={inputDisabled}
            running={running}
            promptInFlight={promptInFlight}
            stopping={stopping}
            isCompacting={session.isCompacting}
            inputRef={inputRef}
            placeholder={placeholder}
            settings={composer.settings}
            capabilities={composer.capabilities}
            capabilitiesLoaded={composer.capabilitiesLoaded}
            onSettingsChange={composer.updateSettings}
            value={composer.draft}
            onChange={composer.setDraft}
            attachments={composer.attachments}
            onAttachmentsChange={composer.setAttachments}
            pendingMessageCount={transcript.pendingMessages.size}
            slashCommands={composer.slashCommands}
            slashCommandsLoaded={composer.slashCommandsLoaded}
            tokenStats={composer.tokenStats}
            workspaceId={workspace.workspaceId}
            claudeAccountId={session.claudeAccountId}
            codexAccountId={session.codexAccountId}
            acpConfigOptions={composer.acpConfigOptions}
            onSetConfigOption={composer.setConfigOption}
            onRunQuickActionInNewChat={workspace.onRunQuickActionInNewChat}
            newChatUnavailableReason={workspace.newChatUnavailableReason}
          />
        </div>
      </div>
    </div>
  );
});
