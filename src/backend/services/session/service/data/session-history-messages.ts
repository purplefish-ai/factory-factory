import { codexSessionHistoryLoaderService } from '@/backend/services/session/service/data/codex-session-history-loader.service';
import { claudeSessionHistoryLoaderService } from '@/backend/services/session/service/data/session-history-loader.service';
import type { HistoryMessage } from '@/shared/acp-protocol';

export interface SessionHistoryIdentity {
  provider: 'CLAUDE' | 'CODEX';
  providerSessionId: string | null;
  claudeAccountId: string | null;
  codexAccountId: string | null;
}

/**
 * A session's provider history through the account-aware loaders, for read-only analysis. Null
 * when the session never started, or the provider's files are gone or unreadable.
 */
export async function loadSessionHistoryMessages(
  session: SessionHistoryIdentity,
  worktreePath: string | null
): Promise<HistoryMessage[] | null> {
  if (!session.providerSessionId) {
    return null;
  }
  const input = { providerSessionId: session.providerSessionId, workingDir: worktreePath ?? '' };
  const loaders = {
    CLAUDE: () =>
      claudeSessionHistoryLoaderService.loadSessionHistory({
        ...input,
        ...(session.claudeAccountId ? { accountId: session.claudeAccountId } : {}),
      }),
    CODEX: () =>
      codexSessionHistoryLoaderService.loadSessionHistory({
        ...input,
        ...(session.codexAccountId ? { codexAccountId: session.codexAccountId } : {}),
      }),
  } as const;
  const loaded = await loaders[session.provider]();
  return loaded.status === 'loaded' ? loaded.history : null;
}
