import type { ClaudeRuntimeContext } from '@/backend/services/claude-accounts';
import {
  codexAccountService,
  type CodexRuntimeContext,
  NATIVE_DEFAULT_CODEX_ACCOUNT_ID,
} from '@/backend/services/codex-accounts';
import type { AgentSessionRecord } from '@/backend/services/session/resources/agent-session.accessor';
import { claudeAccountService } from '@/backend/services/session/service/accounts/claude-account-composition';

export type SessionCodexAccountPort = Pick<typeof codexAccountService, 'getRuntimeContext'>;
export type SessionClaudeAccountPort = Pick<typeof claudeAccountService, 'getRuntimeContext'>;

export async function resolveSessionProviderAccount(
  session: AgentSessionRecord,
  workingDir: string,
  codexAccounts: SessionCodexAccountPort = codexAccountService,
  claudeAccounts: SessionClaudeAccountPort = claudeAccountService
): Promise<{
  codexAccountContext?: CodexRuntimeContext;
  claudeAccountContext?: ClaudeRuntimeContext;
}> {
  if (session.provider === 'CODEX') {
    return {
      codexAccountContext: await codexAccounts.getRuntimeContext(
        session.codexAccountId ?? NATIVE_DEFAULT_CODEX_ACCOUNT_ID
      ),
    };
  }
  return session.claudeAccountId
    ? {
        claudeAccountContext: await claudeAccounts.getRuntimeContext(
          session.claudeAccountId,
          workingDir
        ),
      }
    : {};
}

export function assertSessionAccountBinding(
  session: AgentSessionRecord,
  latest: AgentSessionRecord
): void {
  if (
    latest.provider !== session.provider ||
    latest.codexAccountId !== session.codexAccountId ||
    latest.claudeAccountId !== session.claudeAccountId
  ) {
    throw new Error('Session account binding changed during startup');
  }
}
