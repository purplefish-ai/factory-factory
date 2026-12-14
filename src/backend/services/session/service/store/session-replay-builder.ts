import {
  type ChatMessage,
  DEFAULT_CHAT_SETTINGS,
  MessageState,
  QUEUED_MESSAGE_ORDER_BASE,
  type SessionDeltaEvent as ReplayEventMessage,
  resolveSelectedModel,
  trimTranscriptForRenderer,
} from '@/shared/acp-protocol';
import {
  isAsyncQuestionForm,
  getAskUserQuestions,
  isUserQuestionRequest,
} from '@/shared/pending-request-types';
import { visibleQueue } from './session-queue';
import type { SessionStore } from './session-store.types';
import { rejectionEvent } from './session-submission';
import { messageSort } from './session-transcript';

function selectRendererTranscriptWindow(store: SessionStore): ChatMessage[] {
  return trimTranscriptForRenderer(store.transcript);
}

export function buildSnapshotMessages(store: SessionStore): ChatMessage[] {
  const snapshot = [...selectRendererTranscriptWindow(store)];
  visibleQueue(store).forEach((queued, index) => {
    snapshot.push({
      id: queued.id,
      source: 'user',
      text: queued.text,
      attachments: queued.attachments,
      timestamp: queued.timestamp,
      order: QUEUED_MESSAGE_ORDER_BASE + index,
    });
  });
  snapshot.sort(messageSort);
  return snapshot;
}

function appendRecentRejectionEvents(
  replayEvents: ReplayEventMessage[],
  store: SessionStore,
  transcript: ChatMessage[]
): void {
  const activeMessageIds = new Set([
    ...transcript.map((message) => message.id),
    ...visibleQueue(store).map((message) => message.id),
  ]);
  const now = Date.now();
  for (const rejection of store.recentRejections) {
    if (rejection.expiresAt <= now || activeMessageIds.has(rejection.id)) {
      continue;
    }

    replayEvents.push(rejectionEvent(rejection));
  }
}

function appendLiveSlashCommands(replayEvents: ReplayEventMessage[], store: SessionStore): void {
  if (store.runtime.processState === 'alive' && store.liveSlashCommands) {
    replayEvents.push({
      type: 'slash_commands',
      slashCommands: structuredClone(store.liveSlashCommands),
    });
  }
}

export function buildReplayEvents(store: SessionStore): ReplayEventMessage[] {
  const replayEvents: ReplayEventMessage[] = [
    {
      type: 'session_runtime_snapshot',
      sessionRuntime: store.runtime,
    },
  ];

  appendLiveSlashCommands(replayEvents, store);
  if (store.taskPlan) {
    replayEvents.push({ type: 'task_notification', message: JSON.stringify(store.taskPlan) });
  }
  // The identified snapshot has the authoritative fallback decision for the legacy state above.
  if (store.acpPlans) {
    replayEvents.push({ type: 'acp_plan_snapshot', acpPlans: store.acpPlans });
  }
  const transcript = selectRendererTranscriptWindow(store);
  appendRecentRejectionEvents(replayEvents, store, transcript);

  for (const message of transcript) {
    if (message.source === 'user') {
      replayEvents.push({
        type: 'message_state_changed',
        id: message.id,
        newState: MessageState.ACCEPTED,
        userMessage: {
          text: message.text ?? '',
          timestamp: message.timestamp,
          attachments: message.attachments,
          settings: {
            selectedModel: resolveSelectedModel(DEFAULT_CHAT_SETTINGS.selectedModel),
            reasoningEffort: DEFAULT_CHAT_SETTINGS.reasoningEffort,
            thinkingEnabled: DEFAULT_CHAT_SETTINGS.thinkingEnabled,
            planModeEnabled: DEFAULT_CHAT_SETTINGS.planModeEnabled,
          },
          order: message.order,
        },
      });
      replayEvents.push({
        type: 'message_state_changed',
        id: message.id,
        newState: MessageState.COMMITTED,
      });
      continue;
    }

    if (message.message) {
      replayEvents.push({
        type: 'agent_message',
        data: message.message,
        messageId: message.id,
        order: message.order,
      });
    }
  }

  for (const [queuePosition, queued] of visibleQueue(store).entries()) {
    replayEvents.push({
      type: 'message_state_changed',
      id: queued.id,
      newState: MessageState.ACCEPTED,
      queuePosition,
      userMessage: {
        text: queued.text,
        timestamp: queued.timestamp,
        attachments: queued.attachments,
        settings: {
          selectedModel: resolveSelectedModel(queued.settings.selectedModel),
          reasoningEffort: queued.settings.reasoningEffort,
          thinkingEnabled: queued.settings.thinkingEnabled,
          planModeEnabled: queued.settings.planModeEnabled,
        },
      },
    });
  }

  if (store.pendingInteractiveRequest) {
    if (isUserQuestionRequest(store.pendingInteractiveRequest)) {
      replayEvents.push({
        type: 'user_question',
        ...(isAsyncQuestionForm(
          store.pendingInteractiveRequest.elicitation,
          store.pendingInteractiveRequest.input
        )
          ? { delivery: 'async' as const }
          : {}),
        requestId: store.pendingInteractiveRequest.requestId,
        toolUseId: store.pendingInteractiveRequest.toolUseId,
        toolName: store.pendingInteractiveRequest.toolName,
        questions: getAskUserQuestions(store.pendingInteractiveRequest.input),
        acpOptions: store.pendingInteractiveRequest.acpOptions,
      });
    } else {
      replayEvents.push({
        type: 'permission_request',
        requestId: store.pendingInteractiveRequest.requestId,
        toolUseId: store.pendingInteractiveRequest.toolUseId,
        toolName: store.pendingInteractiveRequest.toolName,
        rawToolName: store.pendingInteractiveRequest.rawToolName,
        toolInput: store.pendingInteractiveRequest.input,
        ...(store.pendingInteractiveRequest.elicitation
          ? { elicitation: store.pendingInteractiveRequest.elicitation }
          : {}),
        planContent: store.pendingInteractiveRequest.planContent,
        acpOptions: store.pendingInteractiveRequest.acpOptions,
      });
    }
  }

  return replayEvents;
}
