import { createLogger } from '@/backend/services/logger.service';

const logger = createLogger('acp-native-session-tracker');

type NativeToolCompletionOutcome =
  | 'abandoned_session'
  | 'unassociated_child'
  | 'invalid_update'
  | 'history_suppressed'
  | 'forwarded';

/** Record only the dispatch decision and the bounded wire identity. */
export function traceNativeToolCompletion(
  provider: 'CLAUDE' | 'CODEX',
  update: Record<string, unknown>,
  outcome: NativeToolCompletionOutcome
): void {
  if (
    (update.sessionUpdate === 'tool_call' || update.sessionUpdate === 'tool_call_update') &&
    (update.status === 'completed' || update.status === 'failed')
  ) {
    logger.debug('Native ACP tool completion', {
      provider,
      toolCallId:
        typeof update.toolCallId === 'string'
          ? update.toolCallId.slice(0, 128).replace(/[^\w:-]/g, '_')
          : undefined,
      outcome,
    });
  }
}
