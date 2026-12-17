import { createEmptyTokenStats, DEFAULT_CHAT_SETTINGS } from '@/lib/chat-protocol';
import { EMPTY_CHAT_BAR_CAPABILITIES } from '@/shared/chat-capabilities';
import { createInitialSessionRuntimeState } from '@/shared/session-runtime';
import type { ChatState } from './types';

export function createBaseResetState(): Pick<
  ChatState,
  | 'messages'
  | 'transcriptHistory'
  | 'transcriptPageBoundaries'
  | 'gitBranch'
  | 'pendingRequest'
  | 'toolUseIdToIndex'
  | 'agentMessageOrderToIndex'
  | 'openThinkingBlocks'
  | 'latestThinking'
  | 'latestThinkingOrder'
  | 'latestThinkingDeltaOrder'
  | 'pendingMessages'
  | 'pendingSteer'
  | 'lastRejectedMessage'
  | 'isCompacting'
  | 'toolProgress'
  | 'hasCompactBoundary'
  | 'taskNotifications'
  | 'tokenStats'
  | 'countedResultOrders'
  | 'acpPlan'
  | 'acpPlans'
  | 'acpConfigOptions'
> {
  return {
    messages: [],
    transcriptHistory: { status: 'idle' },
    transcriptPageBoundaries: new Set(),
    gitBranch: null,
    pendingRequest: { type: 'none' },
    toolUseIdToIndex: new Map(),
    agentMessageOrderToIndex: new Map(),
    openThinkingBlocks: new Map(),
    latestThinking: null,
    latestThinkingOrder: null,
    latestThinkingDeltaOrder: null,
    pendingMessages: new Map(),
    pendingSteer: null,
    lastRejectedMessage: null,
    isCompacting: false,
    toolProgress: new Map(),
    hasCompactBoundary: false,
    taskNotifications: [],
    tokenStats: createEmptyTokenStats(),
    countedResultOrders: new Set(),
    acpPlan: null,
    acpPlans: null,
    acpConfigOptions: null,
  };
}

export function createInitialChatState(overrides?: Partial<ChatState>): ChatState {
  return {
    ...createBaseResetState(),
    rendererTranscriptLimit: undefined,
    sessionStatus: { phase: 'loading' },
    processStatus: { state: 'unknown' },
    sessionRuntime: createInitialSessionRuntimeState(),
    hydratedSessionId: null,
    controlsHydratedSessionId: null,
    chatSettings: DEFAULT_CHAT_SETTINGS,
    chatCapabilities: EMPTY_CHAT_BAR_CAPABILITIES,
    chatCapabilitiesLoaded: false,
    modelSelectionSource: 'bootstrap',
    pendingModelRequestId: null,
    pendingConfigOptions: new Map(),
    needsConfigReconciliation: false,
    queuedMessages: new Map(),
    slashCommands: [],
    slashCommandsLoaded: false,
    ...overrides,
  };
}
