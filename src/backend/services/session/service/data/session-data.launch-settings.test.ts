import { beforeEach, describe, expect, it, vi } from 'vitest';
import { codexAccountService } from '@/backend/services/codex-accounts';
import { agentSessionAccessor } from '@/backend/services/session/resources/agent-session.accessor';
import { createLifecycleTestSession } from '@/backend/services/session/service/lifecycle/session-lifecycle.test-helpers';
import { sessionDomainService } from '@/backend/services/session/service/store/session-domain.service';
import { deferred } from '@/test-utils/deferred';
import { sessionDataService } from './session-data.service';
vi.mock('@/backend/services/session/resources/agent-session.accessor', () => ({
  agentSessionAccessor: {
    create: vi.fn(),
    createWithinWorkspaceLimit: vi.fn(),
    acquireProviderHistorySession: vi.fn(),
  },
}));
vi.mock('./session-provider-resolver.service', () => ({
  sessionProviderResolverService: {
    resolveSessionDefaults: vi.fn().mockResolvedValue({ provider: 'CODEX', model: 'model' }),
  },
}));
describe('durable session launch settings', () => {
  beforeEach(() => {
    vi.mocked(agentSessionAccessor.create).mockResolvedValue(createLifecycleTestSession());
    vi.mocked(agentSessionAccessor.createWithinWorkspaceLimit).mockResolvedValue({
      outcome: 'created',
      session: createLifecycleTestSession(),
    });
  });
  it('checks a selected history account without checking the unrelated workspace default model', async () => {
    vi.mocked(agentSessionAccessor.acquireProviderHistorySession).mockResolvedValueOnce({
      outcome: 'created',
      session: createLifecycleTestSession(),
    });
    await sessionDataService.acquireProviderHistorySession({
      workspaceId: 'workspace',
      provider: 'CODEX',
      accountId: 'manual-account',
      providerSessionId: 'original-conversation',
      cwd: '/workspace',
      title: null,
      maxSessions: 3,
    });
    expect(codexAccountService.withAccountReservation).toHaveBeenLastCalledWith(
      { accountId: 'manual-account' },
      expect.any(Function)
    );
    expect(agentSessionAccessor.acquireProviderHistorySession).toHaveBeenCalledWith(
      expect.objectContaining({
        codexAccountId: 'manual-account',
        providerSessionId: 'original-conversation',
      })
    );
  });

  it('forgets a retired history reservation only after the replacement commits', async () => {
    const committed =
      deferred<Awaited<ReturnType<typeof agentSessionAccessor.acquireProviderHistorySession>>>();
    vi.mocked(agentSessionAccessor.acquireProviderHistorySession).mockReturnValueOnce(
      committed.promise
    );
    const clear = vi.spyOn(sessionDomainService, 'clearSession');
    const opening = sessionDataService.acquireProviderHistorySession({
      workspaceId: 'workspace',
      provider: 'CODEX',
      providerSessionId: 'original-conversation',
      cwd: '/workspace',
      title: null,
      maxSessions: 3,
    });
    try {
      expect(clear).not.toHaveBeenCalled();
      committed.resolve({
        outcome: 'created',
        session: createLifecycleTestSession(),
        retiredSessionId: 'retired-session',
      });
      const result = await opening;
      expect(clear).toHaveBeenCalledExactlyOnceWith('retired-session', {
        permanentlyDeleted: true,
      });
      expect(result).not.toHaveProperty('retiredSessionId');
    } finally {
      clear.mockRestore();
    }
  });

  it.each(['ordinary', 'limited'] as const)(
    'persists native-default and Plan-off intent atomically via %s creation',
    async (kind) => {
      const input = {
        workspaceId: 'workspace',
        workflow: 'followup',
        accessMode: 'agent',
        reasoningEffort: null,
        planModeEnabled: false,
      };
      if (kind === 'ordinary') {
        await sessionDataService.createAgentSession(input);
      } else {
        await sessionDataService.createAgentSessionWithinWorkspaceLimit({
          ...input,
          maxSessions: 2,
        });
      }
      const writer =
        kind === 'ordinary'
          ? agentSessionAccessor.create
          : agentSessionAccessor.createWithinWorkspaceLimit;
      expect(writer).toHaveBeenCalledWith(
        expect.objectContaining({
          providerMetadata: {
            launchSettings: {
              accessMode: 'agent',
              reasoningEffort: null,
              planModeEnabled: false,
              applied: false,
            },
          },
        })
      );
    }
  );
});

vi.mock('@/backend/services/codex-accounts', () => ({
  NATIVE_DEFAULT_CODEX_ACCOUNT_ID: 'codex-native-default',
  codexAccountService: {
    getRuntimeContext: vi.fn(async (accountId = 'codex-native-default') => ({
      accountId,
      homeDir: '/test/codex',
      sessionsDir: '/test/codex/sessions',
      env: { CODEX_HOME: '/test/codex' },
    })),
    getPreviewRuntimeContext: vi.fn(async ({ accountId = 'codex-native-default' } = {}) => ({
      accountId,
      homeDir: '/test/codex',
      sessionsDir: '/test/codex/sessions',
      env: { CODEX_HOME: '/test/codex' },
    })),
    withAccountReservation: vi.fn(async (input, create) =>
      create(input.accountId ?? 'codex-native-default')
    ),
    getUsage: vi.fn(),
  },
}));
