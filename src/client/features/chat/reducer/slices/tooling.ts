import { handleToolInputUpdate } from '@/client/features/chat/reducer/helpers';
import type { ChatAction, ChatState } from '@/client/features/chat/reducer/types';
import { applyAcpPlanOperation, allowLegacyAcpChecklist } from '@/shared/acp-protocol/task-plan';

export function reduceToolingSlice(state: ChatState, action: ChatAction): ChatState {
  switch (action.type) {
    case 'TOOL_INPUT_UPDATE':
      return handleToolInputUpdate(state, action.payload.toolUseId, action.payload.input);
    case 'TOOL_USE_INDEXED': {
      const newToolUseIdToIndex = new Map(state.toolUseIdToIndex);
      newToolUseIdToIndex.set(action.payload.toolUseId, action.payload.index);
      return { ...state, toolUseIdToIndex: newToolUseIdToIndex };
    }
    case 'SDK_TOOL_PROGRESS': {
      const { toolUseId, toolName, elapsedSeconds, acpLocations, acpKind } = action.payload;
      const newToolProgress = new Map(state.toolProgress);
      newToolProgress.set(toolUseId, {
        toolName,
        elapsedSeconds,
        ...(acpLocations && { acpLocations }),
        ...(acpKind && { acpKind }),
      });
      return { ...state, toolProgress: newToolProgress };
    }
    case 'SDK_COMPACTING_START':
      return { ...state, isCompacting: true };
    case 'SDK_COMPACTING_END':
      return { ...state, isCompacting: false };
    case 'ACP_PLAN_OPERATION': {
      const acpPlans = applyAcpPlanOperation(state.acpPlans, action.payload);
      return acpPlans === state.acpPlans ? state : { ...state, acpPlans };
    }
    case 'ACP_PLAN_SNAPSHOT':
      return { ...state, acpPlans: action.payload };
    case 'ACP_PLAN_UPDATE':
      return {
        ...state,
        acpPlans: allowLegacyAcpChecklist(state.acpPlans),
        acpPlan: {
          entries: action.payload.entries,
          updatedAt: new Date().toISOString(),
        },
      };
    default:
      return state;
  }
}
