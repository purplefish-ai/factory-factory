import { describe, expect, it, vi } from 'vitest';
import { sessionRouter } from './session.trpc';
import type { Context, RequestTrustInfo } from './trpc';

function createCaller(requestTrust: RequestTrustInfo, provider: 'CLAUDE' | 'CODEX' = 'CODEX') {
  const snapshot = {
    provider,
    status: 'available' as const,
    windows: [],
    updatedAt: '2026-10-27T12:00:00.000Z',
  };
  const getUsage = vi.fn(async () => snapshot);
  const caller = sessionRouter.createCaller({
    requestTrust,
    appContext: {
      services: {
        configService: {
          getCorsConfig: () => ({ allowedOrigins: ['http://localhost:3000'] }),
        },
        providerUsageService: { getUsage },
      },
    },
  } as unknown as Context);
  return { caller, getUsage, snapshot };
}

describe('session provider usage trust boundary', () => {
  it.each([
    { isLocal: false, remoteAddress: '203.0.113.10' },
    { isLocal: true, remoteAddress: '127.0.0.1', origin: 'https://untrusted.example' },
  ])('rejects untrusted callers without starting a provider read: %j', async (trust) => {
    const { caller, getUsage } = createCaller(trust);
    await expect(caller.getProviderUsage({ provider: 'CODEX' })).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
    expect(getUsage).not.toHaveBeenCalled();
  });

  it('returns provider usage to a trusted local client', async () => {
    const { caller, getUsage, snapshot } = createCaller({
      isLocal: true,
      remoteAddress: '127.0.0.1',
      origin: 'http://localhost:3000',
    });
    await expect(caller.getProviderUsage({ provider: 'CODEX' })).resolves.toEqual(snapshot);
    expect(getUsage).toHaveBeenCalledExactlyOnceWith('CODEX');
  });
});

// A bound conversation must read the quota of its saved account, independently of defaults.
it('forwards a saved Codex account to the quota service', async () => {
  const { caller, getUsage, snapshot } = createCaller({
    isLocal: true,
    remoteAddress: '127.0.0.1',
  });
  await expect(
    caller.getProviderUsage({ provider: 'CODEX', codexAccountId: 'account-b' })
  ).resolves.toEqual(snapshot);
  expect(getUsage).toHaveBeenCalledExactlyOnceWith('CODEX', 'account-b');
});

it('forwards a saved Claude profile to the quota service', async () => {
  const { caller, getUsage, snapshot } = createCaller(
    {
      isLocal: true,
      remoteAddress: '127.0.0.1',
    },
    'CLAUDE'
  );
  await expect(
    caller.getProviderUsage({ provider: 'CLAUDE', claudeAccountId: 'claude-work' })
  ).resolves.toEqual(snapshot);
  expect(getUsage).toHaveBeenCalledExactlyOnceWith('CLAUDE', 'claude-work');
});

it('rejects a Claude profile on Codex quota requests', async () => {
  const { caller, getUsage } = createCaller({
    isLocal: true,
    remoteAddress: '127.0.0.1',
  });
  await expect(
    caller.getProviderUsage({ provider: 'CODEX', claudeAccountId: 'claude-work' })
  ).rejects.toMatchObject({ code: 'BAD_REQUEST' });
  expect(getUsage).not.toHaveBeenCalled();
});

it.each([
  { provider: 'CODEX', claudeAccountId: 'work' },
  { provider: 'CLAUDE', codexAccountId: 'work' },
] as const)('rejects mismatched launch options %j', async (input) => {
  const { caller } = createCaller({ isLocal: true, remoteAddress: '127.0.0.1' });
  await expect(caller.getLaunchOptions(input)).rejects.toMatchObject({ code: 'BAD_REQUEST' });
});
