/**
 * Chat action callbacks hook.
 *
 * This hook provides stable action callbacks for:
 * - Sending messages
 * - Stopping chat
 * - Approving permissions
 * - Answering questions
 * - Updating settings
 * - Removing queued messages
 */

import { useCallback, useRef } from 'react';
import { toast } from 'sonner';
import { materializeAttachments, sentChatImages } from '@/client/lib/chat-images';
import type { WebSocketSend, WebSocketSendOptions } from '@/hooks/use-websocket-transport';
import type { ChatSettings, MessageAttachment } from '@/lib/chat-protocol';
import { PROMPT_CAPABILITY, DEFAULT_THINKING_BUDGET } from '@/lib/chat-protocol';
import type {
  PermissionResponseMessage,
  QueueMessageInput,
  RemoveQueuedMessageInput,
  ResumeQueuedMessagesInput,
  SetConfigOptionMessage,
  SetModelMessage,
  StopMessage,
} from '@/shared/websocket';
import { persistSettings } from './chat-persistence';
import { clampChatSettingsForCapabilities, getConfigOptionSettings } from './chat-settings';
import type { PromptHandoff } from './pending-submissions';
import type { ChatAction, ChatState } from './reducer';
import { reduceSettingsSlice } from './reducer/slices/settings';
import type { ChatSessionVisit } from './use-chat-persistence';

// =============================================================================
// Types
// =============================================================================

type QueueMessageRequest = QueueMessageInput;
type RemoveQueuedMessageRequest = RemoveQueuedMessageInput;
type AcpPermissionOption = {
  optionId: string;
  name: string;
  kind: 'allow_once' | 'allow_always' | 'reject_once' | 'reject_always';
};

export interface UseChatActionsOptions {
  /** Send function from WebSocket transport */
  send: WebSocketSend;
  /** Dispatch function from reducer */
  dispatch: React.Dispatch<ChatAction>;
  /** State ref for stable callbacks */
  stateRef: React.MutableRefObject<ChatState>;
  /** Current selection, including revisits to the same session */
  visitRef: React.RefObject<ChatSessionVisit>;
  /** Input attachments ref for sendMessage */
  inputAttachmentsRef: React.MutableRefObject<MessageAttachment[]>;
  /** Callback to clear input draft and attachments */
  onClearInput: () => void;
  draftRevision?: React.RefObject<number>;
  handoffRef: React.RefObject<PromptHandoff | undefined>;
}

export interface SendMessageOptions {
  voiceMode?: boolean;
  /** Send a context command without consuming the next message draft or attachments. */
  preserveInput?: boolean;
  /** Send these attachments instead of the composer's, e.g. when resending a message. */
  attachments?: MessageAttachment[];
}

export interface UseChatActionsReturn {
  sendMessage: (text: string, options?: SendMessageOptions) => void;
  stopChat: () => void;
  approvePermission: (requestId: string, allow: boolean, optionId?: string) => void;
  answerQuestion: (requestId: string, answers: Record<string, string | string[]>) => void;
  updateSettings: (settings: Partial<ChatSettings>) => void;
  removeQueuedMessage: (id: string) => void;
  steerQueuedMessage: (id: string) => void;
  resumeQueuedMessages: () => void;
  setConfigOption: (configId: string, value: string) => void;
}

// =============================================================================
// Helper Functions
// =============================================================================

/** For settings rolled back when `send` returns false: never queue them for replay. */
const UNQUEUED_SEND: WebSocketSendOptions = { queuePolicy: 'drop' };

/** Shown in the transcript when a prompt answer could not be sent; the prompt stays open. */
const UNSENT_ANSWER_ERROR: ChatAction = {
  type: 'WS_ERROR',
  payload: { message: 'Your answer was not sent. Reconnect and answer again.' },
};

function maybeSendThinkingBudgetUpdate(
  send: WebSocketSend,
  settings: Partial<ChatSettings>,
  thinkingEnabled: boolean
): void {
  if (!('thinkingEnabled' in settings && thinkingEnabled)) {
    return;
  }
  const maxTokens = settings.thinkingEnabled ? DEFAULT_THINKING_BUDGET : null;
  send({ type: 'set_thinking_budget', max_tokens: maxTokens });
}

function maybeSendModelUpdate(
  send: WebSocketSend,
  settings: Partial<ChatSettings>,
  newSettings: ChatSettings,
  capabilities: ChatState['chatCapabilities'],
  requestId: string | undefined
): boolean {
  const modelChanged = 'selectedModel' in settings;
  const reasoningChanged = 'reasoningEffort' in settings;
  if (!((modelChanged || reasoningChanged) && capabilities.model.enabled)) {
    return true;
  }

  const modelMessage: SetModelMessage = {
    type: 'set_model',
    model: newSettings.selectedModel,
    ...(requestId ? { requestId } : {}),
  };

  if (capabilities.reasoning.enabled) {
    modelMessage.reasoningEffort = newSettings.reasoningEffort;
  }

  // The caller rolls back an unsent selection, so it must not be replayed after reconnecting.
  return send(modelMessage, UNQUEUED_SEND);
}

function getOutboundSettings(state: ChatState): QueueMessageRequest['settings'] {
  return !state.chatCapabilitiesLoaded && state.modelSelectionSource === 'bootstrap'
    ? undefined
    : {
        ...clampChatSettingsForCapabilities(
          state.chatSettings,
          state.chatCapabilitiesLoaded ? state.chatCapabilities : undefined
        ),
        selectedModel:
          state.modelSelectionSource === 'bootstrap' ? null : state.chatSettings.selectedModel,
      };
}

function findOptionIdByDecision(
  options: AcpPermissionOption[] | undefined,
  allow: boolean
): string | undefined {
  if (!options || options.length === 0) {
    return undefined;
  }

  const preferred = options.find((option) =>
    allow ? option.kind.startsWith('allow') : option.kind.startsWith('reject')
  );
  return preferred?.optionId ?? options[0]?.optionId;
}

function getLegacyPermissionOptionId(toolName: string, allow: boolean): string {
  // Claude ExitPlanMode uses "default" (approve) and "plan" (reject).
  if (toolName === 'ExitPlanMode') {
    return allow ? 'default' : 'plan';
  }
  // Generic ACP tools conventionally use "allow" / "reject".
  return allow ? 'allow' : 'reject';
}

function normalizeQuestionAnswers(
  answers: Record<string, string | string[]>
): Record<string, string[]> {
  const normalized: Record<string, string[]> = {};
  for (const [questionId, value] of Object.entries(answers)) {
    const values = (Array.isArray(value) ? value : [value])
      .map((entry) => entry.trim())
      .filter((entry) => entry.length > 0);
    if (values.length > 0) {
      normalized[questionId] = values;
    }
  }
  return normalized;
}

function isAllowOptionId(optionId: string, options: AcpPermissionOption[] | undefined): boolean {
  const matchedOption = options?.find((option) => option.optionId === optionId);
  if (matchedOption) {
    return matchedOption.kind.startsWith('allow');
  }
  return optionId === 'allow' || optionId === 'allow_once' || optionId === 'default';
}

// =============================================================================
// Hook Implementation
// =============================================================================

/**
 * Hook for chat action callbacks.
 * All callbacks are stable and use refs internally to avoid recreation on state changes.
 */
export function useChatActions(options: UseChatActionsOptions): UseChatActionsReturn {
  const { send, dispatch, stateRef, visitRef, inputAttachmentsRef, onClearInput } = options;
  const { draftRevision, handoffRef } = options;
  const preparing = useRef<{
    visit: ChatSessionVisit;
    revision: number | undefined;
    text: string;
  } | null>(null);

  // Keep sequential actions (for example selecting a model then immediately sending)
  // on the same settings even before React commits the reducer render.
  const applySettings = useCallback(
    (settings: Partial<ChatSettings>, requestId?: string) => {
      const action: ChatAction = { type: 'UPDATE_SETTINGS', payload: settings, requestId };
      stateRef.current = reduceSettingsSlice(stateRef.current, action);
      dispatch(action);
      persistSettings(visitRef.current.dbSessionId, stateRef.current.chatSettings);
    },
    [dispatch, stateRef, visitRef]
  );

  const rejectUnsentModelRequest = useCallback(
    (requestId: string | undefined) => {
      if (!requestId) {
        return;
      }
      const action: ChatAction = {
        type: 'WS_ERROR',
        payload: {
          requestId,
          message: 'Setting change was not sent. Reconnect and try again.',
        },
      };
      stateRef.current = reduceSettingsSlice(stateRef.current, action);
      dispatch(action);
      persistSettings(visitRef.current.dbSessionId, stateRef.current.chatSettings);
    },
    [dispatch, stateRef, visitRef]
  );

  const sendMessage = useCallback(
    (text: string, options?: SendMessageOptions) => {
      const trimmedText = text.trim();
      const attachments =
        options?.attachments ?? (options?.preserveInput ? [] : inputAttachmentsRef.current);
      if (!trimmedText && attachments.length === 0) {
        return;
      }

      const visit = visitRef.current;
      const sessionId = visit.dbSessionId;
      const handoff = handoffRef.current;
      if (!sessionId || handoff?.sessionId !== sessionId) {
        toast.error('Wait for this chat to reconnect before sending.');
        return;
      }
      const revision = draftRevision?.current;
      const active = preparing.current;
      if (active?.visit === visit && active.revision === revision && active.text === trimmedText) {
        return;
      }
      const pending = { visit, revision, text: trimmedText };
      preparing.current = pending;
      const preserve = options?.preserveInput;
      const id = crypto.randomUUID();
      const frame: QueueMessageRequest = {
        type: 'queue_message',
        id,
        text: trimmedText,
        voiceMode: options?.voiceMode,
        settings: getOutboundSettings(stateRef.current),
        generation: handoff.generation,
        capability: PROMPT_CAPABILITY,
      };
      const current = () => visitRef.current === visit && handoffRef.current === handoff;
      const submit = async () => {
        const outbound = attachments.some((attachment) => attachment.ref && !attachment.data)
          ? await materializeAttachments(attachments)
          : attachments;
        if (!current()) {
          return;
        }
        frame.attachments = outbound.length ? outbound : undefined;
        try {
          await handoff.save(frame);
        } catch {
          toast.error("Couldn't save this message. Check browser storage and try again.");
          return;
        }
        if (!current()) {
          return;
        }
        sentChatImages.remember(outbound);
        dispatch({
          type: 'MESSAGE_SENDING',
          payload: { id, text: trimmedText, attachments: frame.attachments, sessionId },
        });
        if (!preserve && draftRevision?.current === revision) {
          onClearInput();
        }
        if (!send(frame, UNQUEUED_SEND)) {
          await handoff.refresh();
        }
      };
      void submit()
        .catch((error: unknown) => {
          if (current()) {
            toast.error("Couldn't send the message", {
              description: error instanceof Error ? error.message : 'Check your attachments.',
            });
          }
        })
        .finally(() => {
          if (preparing.current === pending) {
            preparing.current = null;
          }
        });
    },
    [
      send,
      dispatch,
      visitRef,
      inputAttachmentsRef,
      stateRef,
      onClearInput,
      draftRevision,
      handoffRef,
    ]
  );

  const completePlanApproval = useCallback(() => {
    applySettings({ planModeEnabled: false });
  }, [applySettings]);

  const stopChat = useCallback(() => {
    const { sessionStatus } = stateRef.current;
    // Only allow stop when running (not already stopping or idle)
    if (sessionStatus.phase === 'running') {
      if (send({ type: 'stop' } as StopMessage, UNQUEUED_SEND)) {
        dispatch({ type: 'STOP_REQUESTED' });
      } else {
        toast.error('Stop was not sent. Reconnect and try again.');
      }
    }
  }, [send, dispatch, stateRef]);

  const approvePermission = useCallback(
    (requestId: string, allow: boolean, optionId?: string) => {
      // Validate requestId matches pending permission to prevent stale responses
      const state = stateRef.current;
      const { pendingRequest } = state;
      if (pendingRequest.type !== 'permission' || pendingRequest.request.requestId !== requestId) {
        return;
      }
      const resolvedOptionId =
        optionId ??
        findOptionIdByDecision(pendingRequest.request.acpOptions, allow) ??
        getLegacyPermissionOptionId(pendingRequest.request.toolName, allow);
      const msg: PermissionResponseMessage = {
        type: 'permission_response',
        requestId,
        optionId: resolvedOptionId,
      };
      // Like steering: the prompt closes only once the answer is sent, so a
      // refused send (disconnected) leaves it open to answer again.
      if (!send(msg, UNQUEUED_SEND)) {
        dispatch(UNSENT_ANSWER_ERROR);
        return;
      }
      dispatch({ type: 'PERMISSION_RESPONSE', payload: { allow } });

      if (allow && pendingRequest.request.toolName === 'ExitPlanMode') {
        completePlanApproval();
      }
    },
    [send, dispatch, stateRef, completePlanApproval]
  );

  const answerQuestion = useCallback(
    (requestId: string, answers: Record<string, string | string[]>) => {
      // Validate requestId matches pending question to prevent stale responses
      const state = stateRef.current;
      const { pendingRequest } = state;
      if (pendingRequest.type !== 'question' || pendingRequest.request.requestId !== requestId) {
        return;
      }
      const normalizedAnswers = normalizeQuestionAnswers(answers);
      const optionId = findOptionIdByDecision(pendingRequest.request.acpOptions, true) ?? 'allow';
      const msg: PermissionResponseMessage = {
        type: 'permission_response',
        requestId,
        optionId,
        ...(Object.keys(normalizedAnswers).length > 0 ? { answers: normalizedAnswers } : {}),
      };
      if (!send(msg, UNQUEUED_SEND)) {
        dispatch(UNSENT_ANSWER_ERROR);
        return;
      }
      dispatch({ type: 'QUESTION_RESPONSE' });

      if (
        pendingRequest.request.toolName === 'ExitPlanMode' &&
        isAllowOptionId(optionId, pendingRequest.request.acpOptions)
      ) {
        completePlanApproval();
      }
    },
    [send, dispatch, stateRef, completePlanApproval]
  );

  const updateSettings = useCallback(
    (settings: Partial<ChatSettings>) => {
      const requestId = settings.selectedModel !== undefined ? crypto.randomUUID() : undefined;
      applySettings(settings, requestId);
      // Persist capability-aware settings to avoid invalid provider combinations.
      const capabilities = stateRef.current.chatCapabilities;
      const newSettings = stateRef.current.chatSettings;
      maybeSendThinkingBudgetUpdate(send, settings, capabilities.thinking.enabled);
      if (!maybeSendModelUpdate(send, settings, newSettings, capabilities, requestId)) {
        rejectUnsentModelRequest(requestId);
      }
    },
    [send, applySettings, rejectUnsentModelRequest, stateRef]
  );

  const removeQueuedMessage = useCallback(
    (id: string) => {
      // Send removal request to backend
      const msg: RemoveQueuedMessageRequest = {
        type: 'remove_queued_message',
        messageId: id,
      };
      if (!send(msg, UNQUEUED_SEND)) {
        toast.error('Removal was not sent. Reconnect and try again.');
      }
    },
    [send]
  );

  const steerQueuedMessage = useCallback(
    (id: string) => {
      if (stateRef.current.pendingSteer) {
        return;
      }
      const requestId = crypto.randomUUID();
      const pendingSteer = { messageId: id, requestId };
      stateRef.current = { ...stateRef.current, pendingSteer };
      dispatch({ type: 'STEER_REQUESTED', ...pendingSteer });
      if (!send({ type: 'steer_queued_message', messageId: id, requestId }, UNQUEUED_SEND)) {
        stateRef.current = { ...stateRef.current, pendingSteer: null };
        dispatch({ type: 'STEER_SETTLED', requestId });
      }
      // Keep the message queued until the server confirms native delivery.
    },
    [send, dispatch, stateRef]
  );

  const resumeQueuedMessages = useCallback(() => {
    if (!send({ type: 'resume_queued_messages' } as ResumeQueuedMessagesInput, UNQUEUED_SEND)) {
      toast.error('Resume was not sent. Reconnect and try again.');
    }
  }, [send]);

  const setConfigOption = useCallback(
    (configId: string, value: string) => {
      const settings = getConfigOptionSettings(stateRef.current, configId, value);
      const requestId = crypto.randomUUID();
      const action: ChatAction = {
        type: 'CONFIG_OPTION_REQUESTED',
        payload: { configId, value, requestId },
      };
      stateRef.current = reduceSettingsSlice(stateRef.current, action);
      dispatch(action);
      if (Object.keys(settings).length > 0) {
        applySettings(settings, requestId);
      }
      const msg: SetConfigOptionMessage = {
        type: 'set_config_option',
        configId,
        value,
        ...(requestId ? { requestId } : {}),
      };
      if (!send(msg, UNQUEUED_SEND)) {
        rejectUnsentModelRequest(requestId);
      }
    },
    [send, applySettings, rejectUnsentModelRequest, stateRef, dispatch]
  );

  return {
    sendMessage,
    stopChat,
    approvePermission,
    answerQuestion,
    updateSettings,
    removeQueuedMessage,
    steerQueuedMessage,
    resumeQueuedMessages,
    setConfigOption,
  };
}
