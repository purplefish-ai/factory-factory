/**
 * What the workspace chat shows, grouped by the part of the view that uses it.
 * The container builds `workspace`; `WorkspaceChat` builds the other groups
 * from the chat session. Each group is memoized and is a new object only when
 * one of its fields changes. `ChatContent` is memoized too, so it re-renders
 * only when a group it receives changes, not on every render of the layout.
 */
import type { Dispatch, RefObject, SetStateAction } from 'react';
import type { TranscriptScrollOptions } from '@/client/features/chat';
import type {
  AcpConfigOption,
  AcpPlanState,
  PendingMessageContent,
  PendingRequest,
  SessionStatus,
} from '@/client/features/chat/reducer';
import type { SendMessageOptions } from '@/client/features/chat/use-chat-actions';
import type { TranscriptHistoryControls } from '@/client/features/chat/use-transcript-history';
import type { SubagentSelection } from '@/client/features/subagents';
import type {
  ChatMessage,
  ChatSettings,
  CommandInfo,
  MessageAttachment,
  QueuedMessage,
  TokenStats,
} from '@/lib/chat-protocol';
import type { AcpPlanCollection } from '@/shared/acp-protocol/task-plan';
import type { ChatBarCapabilities } from '@/shared/chat-capabilities';
import type { SessionRuntimeState } from '@/shared/session-runtime';
import type { WorkspaceInitBanner } from '@/shared/workspace-init';
import type { WorkspaceRetryAvailability } from '@/shared/workspace-init-retry';

export type SendChatMessage = (text: string, options?: SendMessageOptions) => void;

/** What the chat takes from the workspace around it. */
export interface ChatWorkspaceView {
  workspaceId: string;
  retryAvailability?: WorkspaceRetryAvailability;
  /** The setup banner to show above the transcript, already filtered for dismissal. */
  initBanner: WorkspaceInitBanner | null;
  /** The workspace banner owns a failed setup script's warning. */
  isScriptFailed: boolean;
  onViewSetupOutput?: () => void;
  resolveFileLink?: (href: string) => string | null;
  onFileLink?: (path: string) => void;
  onOpenSubagent?: (selection: SubagentSelection) => void;
  /** Runs a quick action in a new chat; the composer's menu offers it next to this chat. */
  onRunQuickActionInNewChat?: (name: string, prompt: string) => void;
  newChatUnavailableReason?: string | null;
}

/** The selected session and its lifecycle. */
export interface ChatSessionView {
  sessionId: string | null;
  /** The session's name, given to sub-agent tabs opened from it. */
  name?: string | null;
  claudeAccountId?: string | null;
  codexAccountId?: string | null;
  status: SessionStatus;
  runtime: SessionRuntimeState;
  connected: boolean;
  /** The connection has accepted its own hydration, so session controls act on it. */
  controlsHydrated?: boolean;
  /** An issue workspace's first prompt has not started the agent yet. */
  autoStartPending?: boolean;
  isCompacting: boolean;
  restart?: () => void;
  isRestarting?: boolean;
}

export interface ChatTranscriptView {
  messages: ChatMessage[];
  history?: TranscriptHistoryControls;
  /** Message ids where an older history page begins; grouping does not cross them. */
  pageBoundaries?: ReadonlySet<string>;
  acpPlan?: AcpPlanState | null;
  acpPlans?: AcpPlanCollection | null;
  latestThinking: string | null;
  /** Local sends awaiting server confirmation. */
  pendingMessages: ReadonlyMap<string, PendingMessageContent>;
  scroll: TranscriptScrollOptions;
}

/** Messages sent while the agent works, waiting for its turn to end. */
export interface ChatQueueView {
  messages: QueuedMessage[];
  pendingSteerMessageId?: string;
  remove: (id: string) => void;
  steer: (id: string) => void;
  resume: () => void;
}

export interface ChatComposerView {
  inputRef: RefObject<HTMLTextAreaElement | null>;
  draft: string;
  setDraft: (draft: string) => void;
  attachments: MessageAttachment[];
  setAttachments: Dispatch<SetStateAction<MessageAttachment[]>>;
  /** Changes when the draft is replaced rather than edited, such as after a send. */
  draftGeneration?: number;
  settings: ChatSettings;
  updateSettings: (settings: Partial<ChatSettings>) => void;
  capabilities: ChatBarCapabilities;
  capabilitiesLoaded?: boolean;
  slashCommands: CommandInfo[];
  slashCommandsLoaded: boolean;
  tokenStats: TokenStats;
  acpConfigOptions: AcpConfigOption[] | null;
  setConfigOption: (configId: string, value: string) => void;
  send: SendChatMessage;
  stop: () => void;
}

/** A permission or question the agent is waiting on. */
export interface ChatPendingRequestView {
  request: PendingRequest;
  approvePermission: (requestId: string, allow: boolean, optionId?: string) => void;
  answerQuestion: (requestId: string, answers: Record<string, string | string[]>) => void;
}
