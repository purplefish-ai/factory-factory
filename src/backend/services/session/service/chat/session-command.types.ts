import type { SessionConfigMutations } from '@/backend/services/session/service/config/session-config-mutations';
import type { SessionConfigReader } from '@/backend/services/session/service/config/session-config-projection';
import type { SessionBackgroundDeliveryService } from '@/backend/services/session/service/delivery/session-background-delivery.service';
import type { SessionLifecycleService } from '@/backend/services/session/service/lifecycle/session.lifecycle.service';
import type { SessionDomainService } from '@/backend/services/session/service/store/session-domain.service';
import type { AgentContentItem, WebSocketMessage } from '@/shared/acp-protocol';
import type { ChatBarCapabilities } from '@/shared/chat-capabilities';
import type { ChatMessageInput } from '@/shared/websocket';

export interface SessionCommandContext {
  sessionId: string;
  workingDir: string;
  /** Later requester-only replies remain bound to the connection that submitted this command. */
  onAsyncOutcome?: (outcome: SessionCommandOutcome) => void | Promise<void>;
}

export type SessionCommandError =
  | {
      kind:
        | 'no_session'
        | 'permission_not_pending'
        | 'session_not_found'
        | 'workspace_archived'
        | 'no_active_session'
        | 'background_monitoring_required'
        | 'message_not_queued';
    }
  | { kind: 'queue_input_invalid'; reason: string }
  | {
      kind: 'user_input_failed';
      sessionId: string;
      content: string | unknown[];
      cause: unknown;
    }
  | {
      kind:
        | 'set_model_failed'
        | 'set_config_option_failed'
        | 'set_thinking_budget_failed'
        | 'permission_response_failed'
        | 'start_failed'
        | 'steer_failed';
      cause: unknown;
    };

export type SessionCommandReply =
  | Extract<WebSocketMessage, { type: 'message_state_changed' | 'session_delta' }>
  | { type: 'chat_capabilities'; capabilities: ChatBarCapabilities }
  | { type: 'steer_settled'; requestId: string }
  | { type: 'config_option_applied'; requestId: string }
  | { type: 'error'; error: SessionCommandError; requestId?: string };

export interface SessionCommandOutcome {
  replies: SessionCommandReply[];
}

export type SessionCommandHandler<T extends ChatMessageInput> = (
  context: SessionCommandContext,
  message: T
) => SessionCommandOutcome | Promise<SessionCommandOutcome>;

export interface SessionPermissionCommandService {
  respondToPermission(
    sessionId: string,
    requestId: string,
    optionId: string,
    answers?: Record<string, string[]>
  ): boolean | Promise<boolean>;
}

export interface SessionCommandConfigService {
  reader: Pick<SessionConfigReader, 'getChatBarCapabilities'>;
  mutations: Pick<
    SessionConfigMutations,
    | 'setSessionModel'
    | 'setSessionReasoningEffort'
    | 'setSessionThinkingBudget'
    | 'setSessionConfigOption'
  >;
}

/** Execution capabilities; leaf commands neither own the runtime graph nor its transports. */
type SubmitHuman =
  typeof import('@/backend/services/session/service/store/human-submission.service').submitHuman;
export interface SessionExecutionCommandServices {
  submitHuman?: (input: Parameters<SubmitHuman>[0]) => ReturnType<SubmitHuman>;

  humanMessageAccepted?: (sessionId: string, acceptedAt: Date) => Promise<void>;
  domain: Pick<
    SessionDomainService,
    | 'markError'
    | 'existingSubmission'
    | 'rejectQueuedAdmission'
    | 'rejectMessage'
    | 'enqueue'
    | 'emitDelta'
    | 'removeQueuedMessage'
    | 'holdMessageForAdmission'
    | 'waitForMessageAdmission'
    | 'hasQueuedMessage'
  >;
  lifecycle: Pick<SessionLifecycleService, 'getSessionOptions' | 'stopSession'>;
  backgroundDelivery: Pick<SessionBackgroundDeliveryService, 'captureResumeGuard' | 'userResume'>;
  clearPendingRequest(sessionId: string): void;
}

export interface SessionCommandRuntimeManager {
  isSessionRunning(sessionId: string): boolean;
}
export interface SessionCommandPromptService {
  sendSessionMessage(sessionId: string, content: string | AgentContentItem[]): Promise<void>;
}
export type { SessionDispatchStartupService as SessionCommandStartupService } from '@/backend/services/session/service/dispatch/session-dispatch.types';
