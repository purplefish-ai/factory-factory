import {
  codexAccountService,
  type CodexRuntimeContext,
  NATIVE_DEFAULT_CODEX_ACCOUNT_ID,
} from '@/backend/services/codex-accounts';
import type { AgentSessionRecord } from '@/backend/services/session/resources/agent-session.accessor';
import { claudeAccountService } from '@/backend/services/session/service/accounts/claude-account-composition';
import type { AcpClientOptions } from '@/backend/services/session/service/acp';

export type SessionCodexAccountPort = Pick<typeof codexAccountService, 'getRuntimeContext'>;
export type SessionClaudeAccountPort = Pick<typeof claudeAccountService, 'getRuntimeContext'>;

export async function resolveSessionProviderAccount(
  session: Pick<AgentSessionRecord, 'provider' | 'codexAccountId' | 'claudeAccountId'>,
  workingDir: string,
  codexAccounts: SessionCodexAccountPort = codexAccountService,
  claudeAccounts: SessionClaudeAccountPort = claudeAccountService
): Promise<{
  codexAccountContext?: CodexRuntimeContext;
  claudeAccountContext?: NonNullable<AcpClientOptions['claudeAccountContext']> & {
    configDir: string;
  };
}> {
  if (session.provider === 'CODEX') {
    return {
      codexAccountContext: await codexAccounts.getRuntimeContext(
        session.codexAccountId ?? NATIVE_DEFAULT_CODEX_ACCOUNT_ID
      ),
    };
  }
  if (!session.claudeAccountId) {
    return {};
  }
  const context = await claudeAccounts.getRuntimeContext(session.claudeAccountId, workingDir);
  const { accountId, configDir, env, email } = context;
  if (accountId === null) {
    return { claudeAccountContext: { accountId, configDir, env } };
  }
  return {
    claudeAccountContext: {
      accountId,
      configDir,
      env,
      email,
      async recheckIdentity() {
        // The adapter reports email but omits UUID and organization ID. Re-read
        // the native worktree identity against the persisted account binding.
        const current = await claudeAccounts.getRuntimeContext(accountId, workingDir);
        if (
          current.accountId !== accountId ||
          current.configDir !== configDir ||
          current.email?.toLowerCase() !== email?.toLowerCase()
        ) {
          throw new Error('The Claude profile identity changed during startup.');
        }
      },
    },
  };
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
