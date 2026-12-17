import { vi } from 'vitest';
import type { codexAccountService } from '@/backend/services/codex-accounts';

const defaultAccountId = 'codex-native-default';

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
    NATIVE_DEFAULT_CODEX_ACCOUNT_ID: defaultAccountId,
    codexAccountService: {
      getRuntimeContext: vi.fn(async (accountId = defaultAccountId) => runtimeContext(accountId)),
      getPreviewRuntimeContext: vi.fn(async ({ accountId = defaultAccountId } = {}) =>
        runtimeContext(accountId)
      ),
      withAccountReservation: vi.fn(async (input, create) =>
        create(input.accountId ?? defaultAccountId)
      ),
      getUsage: vi.fn<typeof codexAccountService.getUsage>(),
    },
  };
}
