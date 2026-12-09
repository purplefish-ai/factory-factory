import { beforeEach, describe, expect, it, vi } from 'vitest';
import { listAcpProviderHistory } from './acp-provider-history';

const mocks = vi.hoisted(() => ({
  capabilities: {} as Record<string, unknown>,
  extMethod: vi.fn(),
}));

vi.mock('./acp-discovery-connection', () => ({
  withAcpDiscoveryConnection: (
    _input: unknown,
    operation: (
      connection: { extMethod: typeof mocks.extMethod },
      capabilities: Record<string, unknown>,
      run: (promise: Promise<unknown>) => Promise<unknown>
    ) => Promise<unknown>
  ) => operation({ extMethod: mocks.extMethod }, mocks.capabilities, (promise) => promise),
}));

describe('ACP provider history', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.capabilities = { loadSession: true, sessionCapabilities: { list: {} } };
  });

  it('lists one scoped page and excludes other root and child directories', async () => {
    mocks.extMethod.mockResolvedValueOnce({
      sessions: [
        { sessionId: 'other', cwd: '/workspace/other' },
        { sessionId: 'child', cwd: '/workspace/project/subdir' },
        { sessionId: 'expected', cwd: '/workspace/project', title: 'Continue here' },
      ],
      nextCursor: 'next',
    });
    await expect(
      listAcpProviderHistory({ provider: 'CLAUDE', cwd: '/workspace/project', cursor: 'cursor' })
    ).resolves.toEqual({
      supported: true,
      sessions: [{ sessionId: 'expected', title: 'Continue here', updatedAt: null }],
      nextCursor: 'next',
    });
    expect(mocks.extMethod).toHaveBeenCalledExactlyOnceWith('session/list', {
      cwd: '/workspace/project',
      cursor: 'cursor',
    });
  });

  it.each([
    { loadSession: true, sessionCapabilities: { list: null } },
    { loadSession: false, sessionCapabilities: { list: {} } },
  ])('reports unsupported without calling the provider for %j', async (capabilities) => {
    mocks.capabilities = capabilities;
    await expect(
      listAcpProviderHistory({ provider: 'CODEX', cwd: '/workspace/project' })
    ).resolves.toEqual({ supported: false, sessions: [], nextCursor: null });
    expect(mocks.extMethod).not.toHaveBeenCalled();
  });

  it('rejects relative provider paths', async () => {
    mocks.extMethod.mockResolvedValueOnce({
      sessions: [{ sessionId: 'ambiguous', cwd: 'project' }],
    });
    await expect(
      listAcpProviderHistory({ provider: 'CLAUDE', cwd: '/workspace/project' })
    ).rejects.toThrow();
  });

  it('stops pagination when the provider repeats the cursor', async () => {
    mocks.extMethod.mockResolvedValueOnce({ sessions: [], nextCursor: 'cursor' });
    await expect(
      listAcpProviderHistory({ provider: 'CODEX', cwd: '/workspace/project', cursor: 'cursor' })
    ).resolves.toMatchObject({ nextCursor: null });
  });
});
