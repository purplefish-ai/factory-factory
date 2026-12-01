import type { SessionLifecycleEventKind, SessionLifecycleEventReason } from '@/shared/core';
import type { PRUpdateDeliveryState } from '@/shared/pr-monitoring';
import type {
  AgentContentItem,
  AgentStreamEvent,
  AgentUsage,
  ModelUsage,
  ToolDefinition,
} from './content';
import type { ProviderSessionNotice } from './provider-session-notice';
import type { QuestionResponse, QuestionToolDetails } from './question-response';
import type { WidgetPublication } from './widget-surface';

export interface SessionLifecycleMessage {
  eventId: string;
  kind: SessionLifecycleEventKind;
  reason: SessionLifecycleEventReason;
  message: string;
  timestamp: string;
}

/**
 * Top-level message types received from the WebSocket.
 * These are the messages forwarded from the ACP runtime.
 */
type AgentMessageType =
  | 'system'
  | 'assistant'
  | 'user'
  | 'stream_event'
  | 'result'
  | 'error'
  | 'session_lifecycle'
  | 'session_notice'
  | 'question_response'
  | 'widget_surface'
  | 'child_workspace_update'
  | 'parent_workspace_update'
  | 'pr_update';

interface AgentMessageCommon {
  /** Delivery outcome for backend-owned PR update cards. */
  prDeliveryState?: PRUpdateDeliveryState;
  timestamp?: string;
  // child_workspace_update fields (only present when type === 'child_workspace_update')
  childWorkspaceId?: string;
  childWorkspaceName?: string;
  childProjectName?: string;
  // parent_workspace_update fields (only present when type === 'parent_workspace_update')
  parentWorkspaceId?: string;
  parentWorkspaceName?: string;
  parentProjectName?: string;
  /** Plain text message body for child_workspace_update notifications */
  text?: string;
  session_id?: string;
  parent_tool_use_id?: string; // For subagent tracking (Phase 10)
  message?: {
    role: 'assistant' | 'user';
    content: AgentContentItem[] | string;
  };
  event?: AgentStreamEvent;
  // Result fields
  usage?: AgentUsage;
  duration_ms?: number;
  duration_api_ms?: number;
  total_cost_usd?: number;
  num_turns?: number;
  is_error?: boolean;
  error?: string;
  result?: unknown;
  /** Model-specific usage stats including context window (keyed by model name) */
  model_usage?: Record<string, ModelUsage>;
  // System fields
  subtype?: string;
  tools?: ToolDefinition[];
  model?: string;
  // Additional system fields
  cwd?: string;
  apiKeySource?: string;
  status?: string;
}

export type AgentMessage =
  | (AgentMessageCommon & {
      type: 'session_lifecycle';
      lifecycle: SessionLifecycleMessage;
    })
  | (AgentMessageCommon & {
      type: 'session_notice';
      notice: ProviderSessionNotice;
      lifecycle?: never;
    })
  | (AgentMessageCommon & {
      type: 'question_response';
      questionResponse: QuestionResponse;
      questionToolDetails?: QuestionToolDetails;
      lifecycle?: never;
    })
  | (AgentMessageCommon & {
      type: 'widget_surface';
      widget: WidgetPublication;
      lifecycle?: never;
    })
  | (AgentMessageCommon & {
      type: Exclude<
        AgentMessageType,
        'session_lifecycle' | 'session_notice' | 'question_response' | 'widget_surface'
      >;
      lifecycle?: never;
    });

const AGENT_MESSAGE_TYPE_MAP: Record<AgentMessage['type'], true> = {
  system: true,
  assistant: true,
  user: true,
  stream_event: true,
  result: true,
  error: true,
  session_lifecycle: true,
  session_notice: true,
  question_response: true,
  widget_surface: true,
  child_workspace_update: true,
  parent_workspace_update: true,
  pr_update: true,
};

/**
 * Canonical list of valid payload types nested in agent_message events.
 */
export const AGENT_MESSAGE_TYPES = Object.keys(AGENT_MESSAGE_TYPE_MAP) as AgentMessage['type'][];

/**
 * UI chat message representation.
 */
export interface ChatMessage {
  /** Provider identity for direct navigation from projected sub-agent lifecycle rows. */
  subagentId?: string;
  /** Presentation-only index for projected provider sub-agent lifecycle rows. */
  subagentIconIndex?: number;
  id: string;
  source: 'user' | 'agent';
  text?: string; // For user messages
  message?: AgentMessage; // For agent messages
  timestamp: string;
  attachments?: import('./queued').MessageAttachment[]; // For user uploaded images/files
  /** Backend-assigned order for reliable sorting (monotonically increasing per session) */
  order: number;
}

/**
 * Session status - a discriminated union that makes invalid states unrepresentable.
 *
 * State transitions:
 *   idle → loading → starting → ready ↔ running → stopping → ready
 */
export type SessionStatus =
  | { phase: 'idle' }
  | { phase: 'loading' }
  | { phase: 'starting' }
  | { phase: 'ready' }
  | { phase: 'running' }
  | { phase: 'stopping' };
