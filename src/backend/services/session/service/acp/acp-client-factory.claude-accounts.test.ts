import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  AcpClientFactory,
  createMockChildProcess,
  createParams,
  defaultOptions,
  mocks,
  resetAcpClientFactoryMocks,
  setupSuccessfulSpawn,
} from './acp-client-factory.test-harness';

describe('AcpClientFactory Claude accounts', () => {
  beforeEach(resetAcpClientFactoryMocks);

  it('spawns a saved Claude profile without inheriting default credentials', async () => {
    setupSuccessfulSpawn();
    const recheckIdentity = vi.fn().mockResolvedValue(undefined);
    mocks.extMethod.mockResolvedValue({
      state: 'authenticated',
      accounts: [
        {
          active: true,
          email: 'Work@Example.test',
          _meta: { claudeCode: { kind: 'account' } },
        },
      ],
    });
    const factory = new AcpClientFactory();
    factory.configureEnvironment({
      childProcessEnvProvider: () => ({
        ANTHROPIC_API_KEY: 'wrong',
        CLAUDE_CONFIG_DIR: '/default',
      }),
    });
    await factory.createClient(
      createParams({
        options: defaultOptions({
          provider: 'CLAUDE',
          claudeAccountContext: {
            accountId: 'managed',
            env: { CLAUDE_CONFIG_DIR: '/work-profile' },
            email: 'work@example.test',
            recheckIdentity,
          },
        }),
      })
    );
    expect(mocks.spawn.mock.calls[0]?.[2].env).toMatchObject({
      CLAUDE_CONFIG_DIR: '/work-profile',
    });
    expect(mocks.spawn.mock.calls[0]?.[2].env).not.toHaveProperty('ANTHROPIC_API_KEY');
    expect(recheckIdentity).toHaveBeenCalledOnce();
  });

  it('keeps the Native default compatible with Claude API-key authentication', async () => {
    setupSuccessfulSpawn(createMockChildProcess({ exitAfterSigterm: true }));
    await new AcpClientFactory().createClient(
      createParams({
        options: defaultOptions({
          provider: 'CLAUDE',
          claudeAccountContext: { accountId: null, env: { ANTHROPIC_API_KEY: 'test-key' } },
        }),
      })
    );
    expect(mocks.extMethod).not.toHaveBeenCalledWith('auth/status', {});
    expect(mocks.spawn.mock.calls[0]?.[2].env).toMatchObject({ ANTHROPIC_API_KEY: 'test-key' });
  });
  it.each([
    { email: 'work@example.test', kind: 'api_key' },
    { email: 'other@example.test', kind: 'account' },
    { email: undefined, kind: 'account' },
    { email: 'other@example.test', kind: 'account', expectedEmail: null },
  ])(
    'rejects managed Claude startup without a matching subscription identity (%j)',
    async ({ email, kind, expectedEmail = 'work@example.test' }) => {
      const child = setupSuccessfulSpawn(createMockChildProcess({ exitAfterSigterm: true }));
      mocks.extMethod.mockResolvedValue({
        state: 'authenticated',
        accounts: [{ active: true, email, _meta: { claudeCode: { kind } } }],
      });
      await expect(
        new AcpClientFactory().createClient(
          createParams({
            options: defaultOptions({
              provider: 'CLAUDE',
              claudeAccountContext: {
                accountId: 'managed',
                env: { CLAUDE_CONFIG_DIR: '/work-profile' },
                email: expectedEmail,
                recheckIdentity: vi.fn(),
              },
            }),
          })
        )
      ).rejects.toThrow('Claude Code could not verify the selected profile for this workspace');
      expect(mocks.extMethod).toHaveBeenCalledExactlyOnceWith('auth/status', {});
      expect(child.kill).toHaveBeenCalledWith('SIGTERM');
    }
  );
  it('rejects managed startup if the pinned identity changes after adapter authentication', async () => {
    const child = setupSuccessfulSpawn(createMockChildProcess({ exitAfterSigterm: true }));
    mocks.extMethod.mockResolvedValue({
      state: 'authenticated',
      accounts: [
        {
          active: true,
          email: 'work@example.test',
          _meta: { claudeCode: { kind: 'account' } },
        },
      ],
    });
    await expect(
      new AcpClientFactory().createClient(
        createParams({
          options: defaultOptions({
            provider: 'CLAUDE',
            claudeAccountContext: {
              accountId: 'managed',
              env: { CLAUDE_CONFIG_DIR: '/work-profile' },
              email: 'work@example.test',
              recheckIdentity: vi.fn().mockRejectedValue(new Error('Pinned identity changed')),
            },
          }),
        })
      )
    ).rejects.toThrow('Pinned identity changed');
    expect(child.kill).toHaveBeenCalledWith('SIGTERM');
  });
});
