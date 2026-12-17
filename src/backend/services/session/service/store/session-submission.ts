import { MessageState } from '@/shared/acp-protocol';
import type { RecentMessageRejection } from './session-store.types';
export function rejectionEvent(
  rejection: Pick<RecentMessageRejection, 'id' | 'state' | 'errorMessage' | 'userMessage'>
) {
  return {
    type: 'message_state_changed' as const,
    id: rejection.id,
    newState: rejection.state ?? MessageState.REJECTED,
    errorMessage: rejection.errorMessage,
    ...(rejection.userMessage ? { userMessage: rejection.userMessage } : {}),
  };
}
