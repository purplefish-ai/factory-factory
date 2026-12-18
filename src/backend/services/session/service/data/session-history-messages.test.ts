import { beforeEach, expect, it, vi } from 'vitest';

const claude = vi.hoisted(() => vi.fn());
const codex = vi.hoisted(() => vi.fn());
vi.mock('@/backend/services/session/service/data/session-history-loader.service', () => ({
  claudeSessionHistoryLoaderService: { loadSessionHistory: claude },
}));
vi.mock('@/backend/services/session/service/data/codex-session-history-loader.service', () => ({
  codexSessionHistoryLoaderService: { loadSessionHistory: codex },
}));

import { loadSessionHistoryMessages } from './session-history-messages';

const history = [{ type: 'user', content: 'hi', timestamp: '2026-01-01T00:00:00Z' }];
beforeEach(() => {
  claude.mockReset().mockResolvedValue({ status: 'loaded', history });
  codex.mockReset().mockResolvedValue({ status: 'loaded', history });
});

it('loads Claude history for the session account and Codex history for its account', async () => {
  const base = { providerSessionId: 'p1', claudeAccountId: 'ca', codexAccountId: 'xa' };
  await expect(
    loadSessionHistoryMessages({ ...base, provider: 'CLAUDE' }, '/tree')
  ).resolves.toEqual(history);
  expect(claude).toHaveBeenCalledWith({
    providerSessionId: 'p1',
    workingDir: '/tree',
    accountId: 'ca',
  });
  await loadSessionHistoryMessages({ ...base, provider: 'CODEX' }, null);
  expect(codex).toHaveBeenCalledWith({
    providerSessionId: 'p1',
    workingDir: '',
    codexAccountId: 'xa',
  });
});

it('returns null when the session never started or the provider files are gone', async () => {
  const session = { provider: 'CLAUDE', claudeAccountId: null, codexAccountId: null } as const;
  await expect(
    loadSessionHistoryMessages({ ...session, providerSessionId: null }, '/t')
  ).resolves.toBeNull();
  claude.mockResolvedValue({ status: 'not_found' });
  await expect(
    loadSessionHistoryMessages({ ...session, providerSessionId: 'p' }, '/t')
  ).resolves.toBeNull();
});

it('treats a failed read as an error to retry, not as missing history', async () => {
  claude.mockResolvedValue({ status: 'error', reason: 'read_failed', filePath: '/x' });
  await expect(
    loadSessionHistoryMessages(
      { provider: 'CLAUDE', providerSessionId: 'p', claudeAccountId: null, codexAccountId: null },
      '/t'
    )
  ).rejects.toThrow('could not be read');
});

it('drops entries that carry no timestamp of their own (the loader stamps them with the read time)', async () => {
  const future = new Date(Date.now() + 60_000).toISOString();
  claude.mockResolvedValue({
    status: 'loaded',
    history: [
      { type: 'user', content: 'real', timestamp: '2026-01-01T00:00:00Z' },
      { type: 'user', content: 'stamped by the loader', timestamp: future },
    ],
  });
  const loaded = await loadSessionHistoryMessages(
    { provider: 'CLAUDE', providerSessionId: 'p', claudeAccountId: null, codexAccountId: null },
    '/t'
  );
  expect(loaded?.map((m) => m.content)).toEqual(['real']);
});
