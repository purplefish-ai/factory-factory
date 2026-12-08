import { codexAccountService } from '@/backend/services/codex-accounts';
import { claudeAccountService } from '@/backend/services/session/service/accounts/claude-account-composition';
import { timeLaunchDiscovery } from '@/backend/services/session/service/acp/launch-discovery-timing';
import { fetchSessionLaunchOptionsFromAcp } from '@/backend/services/session/service/acp/session-launch-options-probe';

/** Admission and account selection stay outside the provider protocol implementation. */
export async function fetchAccountSessionLaunchOptions(
  input: {
    provider: 'CLAUDE' | 'CODEX';
    model?: string;
    codexAccountId?: string;
    claudeAccountId?: string;
  },
  signal?: AbortSignal,
  selectAdditionalModels?: (models: readonly string[]) => readonly string[]
) {
  signal?.throwIfAborted();
  const isCodex = input.provider === 'CODEX';
  const accountId = isCodex ? input.codexAccountId : input.claudeAccountId;
  const accounts = isCodex ? codexAccountService : claudeAccountService;
  const context = await timeLaunchDiscovery(
    'account resolution',
    input,
    async () => await accounts.getPreviewRuntimeContext({ accountId, model: input.model })
  );
  signal?.throwIfAborted();
  return fetchSessionLaunchOptionsFromAcp({
    ...(signal ? { signal } : {}),
    provider: input.provider,
    model: input.model,
    env: context.env,
    // A different model can select a different Auto profile.
    ...(selectAdditionalModels &&
    (input.provider === 'CODEX' || input.claudeAccountId || !context.accountId)
      ? { selectAdditionalModels }
      : {}),
  });
}
