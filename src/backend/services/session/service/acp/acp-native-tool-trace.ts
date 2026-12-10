import { createLogger } from '@/backend/services/logger.service';

const logger = createLogger('acp-native-session-tracker');

type NativeToolCompletionOutcome =
  | 'abandoned_session'
  | 'unassociated_child'
  | 'invalid_update'
  | 'history_suppressed'
  | 'forwarded';

type NativeToolCompletionScope = {
  provider: 'CLAUDE' | 'CODEX';
  rootSessionId?: string;
  sessionId: string;
  subagentId?: string;
};

function boundedId(value: unknown): string | undefined {
  return typeof value === 'string' ? value.slice(0, 128).replace(/[^\w:-]/g, '_') : undefined;
}

/** Record only the dispatch decision and the bounded wire identity. */
export function traceNativeToolCompletion(
  scope: NativeToolCompletionScope,
  update: Record<string, unknown>,
  outcome: NativeToolCompletionOutcome
): void {
  if (
    (update.sessionUpdate === 'tool_call' || update.sessionUpdate === 'tool_call_update') &&
    (update.status === 'completed' || update.status === 'failed')
  ) {
    logger.debug('Native ACP tool completion', {
      provider: scope.provider,
      rootSessionId: boundedId(scope.rootSessionId),
      sessionId: boundedId(scope.sessionId),
      subagentId: boundedId(scope.subagentId),
      toolCallId: boundedId(update.toolCallId),
      outcome,
    });
  }
}
