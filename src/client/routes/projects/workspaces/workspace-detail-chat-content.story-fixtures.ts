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
  session: {
    sessionId: 'session-1',
    status: { phase: 'ready' },
    runtime: createInitialSessionRuntimeState(),
    connected: true,
    isCompacting: false,
  },
  transcript: {
    messages: [],
    latestThinking: null,
    pendingMessages: new Map(),
    scroll: {
      identity: 'workspace-1/main/session-1',
      active: true,
      ready: true,
      initialIntent: 'following',
      initialPosition: null,
    },
  },
  queue: { messages: [], remove: noop, steer: noop, resume: noop },
  composer: {
    inputRef: createRef(),
    draft: '',
    setDraft: noop,
    attachments: [],
    setAttachments: noop,
    settings: DEFAULT_CHAT_SETTINGS,
    updateSettings: noop,
    capabilities: EMPTY_CHAT_BAR_CAPABILITIES,
    slashCommands: [],
    slashCommandsLoaded: true,
    tokenStats: createEmptyTokenStats(),
    acpConfigOptions: null,
    setConfigOption: noop,
    send: noop,
    stop: noop,
  },
  pendingRequest: {
    request: { type: 'none' },
    approvePermission: noop,
    answerQuestion: noop,
  },
};

export type ChatContentOverrides = {
  [Group in keyof ChatContentProps]?: Partial<ChatContentProps[Group]>;
};

/**
 * Chat content props with some fields replaced. A group without overrides
 * keeps the base's object.
 */
export function chatContentProps(
  overrides: ChatContentOverrides = {},
  base: ChatContentProps = CHAT_CONTENT_DEFAULTS
): ChatContentProps {
  return {
    workspace: overrides.workspace ? { ...base.workspace, ...overrides.workspace } : base.workspace,
    session: overrides.session ? { ...base.session, ...overrides.session } : base.session,
    transcript: overrides.transcript
      ? { ...base.transcript, ...overrides.transcript }
      : base.transcript,
    queue: overrides.queue ? { ...base.queue, ...overrides.queue } : base.queue,
    composer: overrides.composer ? { ...base.composer, ...overrides.composer } : base.composer,
    pendingRequest: overrides.pendingRequest
      ? { ...base.pendingRequest, ...overrides.pendingRequest }
      : base.pendingRequest,
  };
}
