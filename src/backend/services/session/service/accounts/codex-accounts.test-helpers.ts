import { vi } from 'vitest';
import type { codexAccountService } from '@/backend/services/codex-accounts';
import { NATIVE_DEFAULT_CODEX_ACCOUNT_ID } from '@/shared/codex-accounts';

function runtimeContext(accountId: string) {
  return {
    accountId,
    homeDir: '/test/codex',
    sessionsDir: '/test/codex/sessions',
    env: { CODEX_HOME: '/test/codex' },
  };
}

export function createCodexAccountsMock() {
  return {
    NATIVE_DEFAULT_CODEX_ACCOUNT_ID,
    codexAccountService: {
      getRuntimeContext: vi.fn(async (accountId = NATIVE_DEFAULT_CODEX_ACCOUNT_ID) =>
        runtimeContext(accountId)
      ),
      getPreviewRuntimeContext: vi.fn(
        async ({ accountId = NATIVE_DEFAULT_CODEX_ACCOUNT_ID } = {}) => runtimeContext(accountId)
      ),
      withAccountReservation: vi.fn(async (input, create) =>
        create(input.accountId ?? NATIVE_DEFAULT_CODEX_ACCOUNT_ID)
      ),
      getUsage: vi.fn<typeof codexAccountService.getUsage>(),
    },
  };
}
