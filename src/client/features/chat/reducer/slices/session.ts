import { createInitialChatState } from '@/client/features/chat/reducer/state';
import type { ChatAction, ChatState } from '@/client/features/chat/reducer/types';
import { deriveSessionUiStatusKind } from '@/shared/session-runtime';

function deriveSessionStatus(runtime: ChatState['sessionRuntime']): ChatState['sessionStatus'] {
  switch (deriveSessionUiStatusKind(runtime)) {
    case 'loading':
      return { phase: 'loading' };
    case 'starting':
      return { phase: 'starting' };
    case 'stopping':
      return { phase: 'stopping' };
    case 'working':
      return { phase: 'running' };
    default:
      return { phase: 'ready' };
  }
}

function deriveProcessStatus(runtime: ChatState['sessionRuntime']): ChatState['processStatus'] {
  if (runtime.processState === 'alive') {
    return { state: 'alive' };
  }
  if (runtime.processState === 'stopped') {
    return runtime.lastExit
      ? {
          state: 'stopped',
          lastExit: {
            code: runtime.lastExit.code,
            exitedAt: runtime.lastExit.timestamp,
            unexpected: runtime.lastExit.unexpected,
          },
        }
      : { state: 'stopped' };
  }
  return { state: 'unknown' };
}

function withRuntime(state: ChatState, runtime: ChatState['sessionRuntime']): ChatState {
  return {
    ...state,
    sessionRuntime: runtime,
    sessionStatus: deriveSessionStatus(runtime),
    processStatus: deriveProcessStatus(runtime),
  };
}

function shouldResetRuntimeTransientState(runtime: ChatState['sessionRuntime']): boolean {
  return runtime.processState === 'stopped' || runtime.phase === 'error';
}

function applyRuntime(state: ChatState, runtime: ChatState['sessionRuntime']): ChatState {
  const next = withRuntime(state, runtime);
  if (
    state.openThinkingBlocks.size > 0 &&
    (runtime.phase === 'idle' ||
      runtime.phase === 'error' ||
      runtime.phase === 'stopping' ||
      runtime.processState === 'stopped' ||
      (state.sessionRuntime.work?.promptInFlight && runtime.work?.promptInFlight === false))
  ) {
    next.openThinkingBlocks = new Map();
  }
  if (!shouldResetRuntimeTransientState(runtime)) {
    return next;
  }

  return {
    ...next,
    toolProgress: new Map(),
    isCompacting: false,
  };
}

export function reduceSessionSlice(state: ChatState, action: ChatAction): ChatState {
  switch (action.type) {
    case 'SESSION_SNAPSHOT':
      return applyRuntime(state, action.payload.sessionRuntime);
    case 'SESSION_RUNTIME_SNAPSHOT':
      return applyRuntime(state, action.payload.sessionRuntime);
    case 'SESSION_RUNTIME_UPDATED':
      return applyRuntime(state, action.payload.sessionRuntime);
    case 'SESSION_SWITCH_START': {
      const initial = createInitialChatState({
        chatSettings: state.chatSettings,
        // Keep the queue visible until replay replaces it.
        queuedMessages: state.queuedMessages,
      });
      return { ...initial, sessionRuntime: { ...initial.sessionRuntime, phase: 'loading' } };
    }
    case 'SESSION_LOADING_START': {
      const loadingRuntime = {
        ...state.sessionRuntime,
        phase: 'loading' as const,
        updatedAt: new Date().toISOString(),
      };
      return {
        ...state,
        sessionRuntime: loadingRuntime,
        sessionStatus: deriveSessionStatus(loadingRuntime),
        // Preserve processStatus — SESSION_LOADING_START only signals a UI loading
        // transition and should not re-derive processStatus from the runtime defaults.
        // This keeps the initial 'unknown' state until SESSION_SNAPSHOT arrives.
      };
    }
    case 'SESSION_LOADING_END':
      return state.sessionRuntime.phase === 'loading'
        ? withRuntime(state, {
            ...state.sessionRuntime,
            phase: 'idle',
            updatedAt: new Date().toISOString(),
          })
        : state;
    case 'SESSION_HYDRATED':
      return state.hydratedSessionId === action.payload.sessionId &&
        state.controlsHydratedSessionId === action.payload.sessionId
        ? state
        : {
            ...state,
            hydratedSessionId: action.payload.sessionId,
            controlsHydratedSessionId: action.payload.sessionId,
          };
    case 'CONNECTION_CHANGED':
      return state.controlsHydratedSessionId === null
        ? state
        : { ...state, controlsHydratedSessionId: null };
    case 'STOP_REQUESTED':
      return applyRuntime(state, {
        ...state.sessionRuntime,
        phase: 'stopping',
        activity: 'IDLE',
        updatedAt: new Date().toISOString(),
      });
    default:
      return state;
  }
}
