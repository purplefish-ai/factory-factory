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
  await expect(loadSessionHistoryMessages({ ...base, provider: 'CLAUDE' }, '/tree')).resolves.toBe(
    history
  );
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
