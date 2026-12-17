import type { ChatAction, ChatState } from '@/client/features/chat/reducer/types';

export function reduceSystemSlice(state: ChatState, action: ChatAction): ChatState {
  if (action.type !== 'WS_SLASH_COMMANDS') {
    return state;
  }
  return { ...state, slashCommands: action.payload.commands, slashCommandsLoaded: true };
}
