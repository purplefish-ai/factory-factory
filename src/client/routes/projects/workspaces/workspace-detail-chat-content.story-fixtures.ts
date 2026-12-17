import { createRef } from 'react';
import { createEmptyTokenStats, DEFAULT_CHAT_SETTINGS } from '@/lib/chat-protocol';
import { EMPTY_CHAT_BAR_CAPABILITIES } from '@/shared/chat-capabilities';
import { createInitialSessionRuntimeState } from '@/shared/session-runtime';
import type { ChatContentProps } from './workspace-detail-chat-content';

const noop = () => undefined;

/**
 * A ready, connected, empty chat with inert commands. Every value is created
 * once, so memoized children see the same references across renders.
 */
export const CHAT_CONTENT_DEFAULTS: ChatContentProps = {
  workspace: {
    workspaceId: 'workspace-1',
    initBanner: null,
    isScriptFailed: false,
  },
  sessionId: 'session-1',
  sessionStatus: { phase: 'ready' },
  sessionRuntime: createInitialSessionRuntimeState(),
  connected: true,
  controlsHydrated: false,
  restartSession: noop,
  isRestartingSession: false,
  isCompacting: false,
  messages: [],
  acpPlan: null,
  acpPlans: null,
  latestThinking: null,
  pendingMessages: new Map(),
  scroll: {
    identity: 'workspace-1/main/session-1',
    active: true,
    ready: true,
    initialIntent: 'following',
    initialPosition: null,
  },
  queuedMessages: [],
  removeQueuedMessage: noop,
  steerQueuedMessage: noop,
  resumeQueuedMessages: noop,
  inputRef: createRef(),
  inputDraft: '',
  setInputDraft: noop,
  inputAttachments: [],
  setInputAttachments: noop,
  chatSettings: DEFAULT_CHAT_SETTINGS,
  updateSettings: noop,
  chatCapabilities: EMPTY_CHAT_BAR_CAPABILITIES,
  chatCapabilitiesLoaded: false,
  slashCommands: [],
  slashCommandsLoaded: true,
  tokenStats: createEmptyTokenStats(),
  acpConfigOptions: null,
  setConfigOption: noop,
  sendMessage: noop,
  stopChat: noop,
  pendingRequest: { type: 'none' },
  approvePermission: noop,
  answerQuestion: noop,
};

export type ChatContentOverrides = Partial<Omit<ChatContentProps, 'workspace'>> & {
  workspace?: Partial<ChatContentProps['workspace']>;
};

export function chatContentProps(
  overrides: ChatContentOverrides = {},
  base: ChatContentProps = CHAT_CONTENT_DEFAULTS
): ChatContentProps {
  return {
    ...base,
    ...overrides,
    workspace: overrides.workspace ? { ...base.workspace, ...overrides.workspace } : base.workspace,
  };
}
