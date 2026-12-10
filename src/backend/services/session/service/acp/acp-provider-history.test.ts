import { beforeEach, describe, expect, it, vi } from 'vitest';
import { listAcpProviderHistory, readAcpProviderHistoryPreview } from './acp-provider-history';

const mocks = vi.hoisted(() => ({
  capabilities: {} as Record<string, unknown>,
  extMethod: vi.fn(),
  metadata: {} as Record<string, unknown>,
  sessionUpdate: undefined as ((params: unknown) => Promise<void>) | undefined,
}));

vi.mock('./acp-discovery-connection', () => ({
  withAcpDiscoveryConnection: (
    input: { sessionUpdate?: (params: unknown) => Promise<void> },
    operation: (
      connection: { extMethod: typeof mocks.extMethod },
      capabilities: Record<string, unknown>,
      run: (promise: Promise<unknown>) => Promise<unknown>,
      metadata: unknown
    ) => Promise<unknown>
  ) => {
    mocks.sessionUpdate = input.sessionUpdate;
    return operation(
      { extMethod: mocks.extMethod },
      mocks.capabilities,
      (promise) => promise,
      mocks.metadata
    );
  },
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

describe('ACP provider history preview', () => {
  const selection = {
    provider: 'CLAUDE' as const,
    providerSessionId: 'root',
    cwd: '/workspace/project',
    cursor: 'second-page',
  };
  const update = (text: string, sessionId = selection.providerSessionId) => ({
    sessionId,
    update: {
      sessionUpdate: 'agent_message_chunk',
      content: { type: 'text', text, _meta: { private: true } },
    },
  });
  const scopedPage = { sessions: [{ sessionId: 'root', cwd: selection.cwd }] };

  beforeEach(() => {
    vi.resetAllMocks();
    mocks.capabilities = { loadSession: true, sessionCapabilities: { list: {} } };
    mocks.metadata = { sessionRead: { supported: true } };
  });

  it('skips the extension on the current Codex pin, which does not advertise read capability', async () => {
    mocks.metadata = {};
    await expect(
      readAcpProviderHistoryPreview({ ...selection, provider: 'CODEX' })
    ).resolves.toEqual({
      outcome: 'unsupported',
    });
    expect(mocks.extMethod).not.toHaveBeenCalled();
  });

  it('revalidates the exact worktree page and collects only root conversation text during the read', async () => {
    mocks.extMethod.mockImplementationOnce(async () => {
      await mocks.sessionUpdate?.(update('unsolicited before read'));
      return scopedPage;
    });
    mocks.extMethod.mockImplementationOnce(async () => {
      await mocks.sessionUpdate?.(update('unrelated child', 'child'));
      await mocks.sessionUpdate?.({ sessionId: 'root', update: { sessionUpdate: 'plan' } });
      await mocks.sessionUpdate?.(update('Preview response'));
      return {};
    });
    await expect(readAcpProviderHistoryPreview(selection)).resolves.toEqual({
      outcome: 'ready',
      truncated: false,
      updates: [
        {
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text: 'Preview response' },
        },
      ],
    });
    expect(mocks.extMethod.mock.calls).toEqual([
      ['session/list', { cwd: selection.cwd, cursor: selection.cursor }],
      ['_session/read', { sessionId: selection.providerSessionId, cwd: selection.cwd }],
    ]);
  });

  it('will not send a read for a record from another worktree', async () => {
    mocks.extMethod.mockResolvedValueOnce({ sessions: [{ sessionId: 'root', cwd: '/other' }] });
    await expect(readAcpProviderHistoryPreview(selection)).resolves.toEqual({ outcome: 'missing' });
    expect(mocks.extMethod).toHaveBeenCalledOnce();
  });

  it('discards staged updates if replay fails', async () => {
    mocks.extMethod.mockResolvedValueOnce(scopedPage).mockImplementationOnce(async () => {
      await mocks.sessionUpdate?.(update('incomplete'));
      throw new Error('read failed');
    });
    await expect(readAcpProviderHistoryPreview(selection)).rejects.toThrow('read failed');
  });

  it('rejects a malformed read result instead of showing staged messages', async () => {
    mocks.extMethod.mockResolvedValueOnce(scopedPage).mockImplementationOnce(async () => {
      await mocks.sessionUpdate?.(update('incomplete'));
      return null;
    });
    await expect(readAcpProviderHistoryPreview(selection)).rejects.toThrow();
  });

  it('retains a bounded tail rather than returning arbitrarily long history', async () => {
    mocks.extMethod.mockResolvedValueOnce(scopedPage).mockImplementationOnce(async () => {
      for (let index = 0; index < 300; index += 1) {
        await mocks.sessionUpdate?.(update(`chunk ${index}`));
      }
      return {};
    });
    const preview = await readAcpProviderHistoryPreview(selection);
    expect(preview).toMatchObject({ outcome: 'ready', truncated: true });
    if (preview.outcome === 'ready') {
      expect(preview.updates).toHaveLength(100);
      expect(preview.updates[0]?.content.text).toBe('chunk 200');
      expect(preview.updates.at(-1)?.content.text).toBe('chunk 299');
    }
  });

  it('caps each chunk at 16,000 UTF-16 units and the retained text at 128,000', async () => {
    const oversized = 'x'.repeat(20_000);
    mocks.extMethod.mockResolvedValueOnce(scopedPage).mockImplementationOnce(async () => {
      for (let index = 0; index < 9; index += 1) {
        await mocks.sessionUpdate?.(update(String(index) + oversized));
      }
      return {};
    });
    const preview = await readAcpProviderHistoryPreview(selection);
    expect(preview).toMatchObject({ outcome: 'ready', truncated: true });
    if (preview.outcome === 'ready') {
      const chunks = preview.updates.map(({ content }) => content.text);
      expect(chunks.map((chunk) => chunk.length)).toEqual(Array<number>(8).fill(16_000));
      expect(chunks.reduce((total, chunk) => total + chunk.length, 0)).toBe(128_000);
      expect(chunks[0]?.startsWith('1')).toBe(true);
      expect(chunks.at(-1)?.startsWith('8')).toBe(true);
      expect(chunks.at(-1)?.endsWith('…')).toBe(true);
    }
  });
});
