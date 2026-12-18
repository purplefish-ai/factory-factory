import { createLogger } from '@/backend/services/logger.service';
import { deferDelivery } from '@/backend/services/session/resources/human-prompt.accessor';
import { MissingConversationError } from '@/backend/services/session/service/acp/acp-runtime-errors';
import { sessionDomainService } from '@/backend/services/session/service/store/session-domain.service';
import type { QueuedMessage } from '@/shared/acp-protocol';

const logger = createLogger('chat-message-handlers');

export async function handleStartupFailure(
  dbSessionId: string,
  msg: QueuedMessage,
  error: unknown,
  retry: (delay: number) => void
) {
  const errorMessage = error instanceof Error ? error.message : String(error);
  logger.error('[Chat WS] Failed to auto-start client for queue dispatch', {
    dbSessionId,
    error: errorMessage,
  });
  if (msg.durable) {
    const failure = await deferDelivery(
      dbSessionId,
      msg,
      error instanceof MissingConversationError ? 'missing' : 'startup'
    );
    if (failure?.delay) {
      retry(failure.delay);
    }
    return;
  }
  sessionDomainService.markError(dbSessionId, `Failed to start agent: ${errorMessage}`);
  sessionDomainService.emitDelta(dbSessionId, {
    type: 'error',
    message: `Failed to start agent: ${errorMessage}`,
  });
}

export type DispatchGateResult =
  | { policy: 'allowed' }
  | { policy: 'manual_resume' }
  | { policy: 'blocked'; permanent: boolean; reason: string | null };

export function getPermanentBlockedDispatchReason(workspace: {
  status?: string | null;
  worktreePath?: string | null;
}): string | null {
  if (workspace.status === 'ARCHIVING' || workspace.status === 'ARCHIVED') {
    return 'Workspace is archived or archiving and cannot accept new messages.';
  }

  if (workspace.status === 'FAILED' && !workspace.worktreePath?.trim()) {
    return 'Workspace setup failed before worktree creation. Retry setup before sending messages.';
  }

  return null;
}
