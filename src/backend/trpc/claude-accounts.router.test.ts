import { describe, expect, it, vi } from 'vitest';
import { unsafeCoerce } from '@/test-utils/unsafe-coerce';
import { claudeAccountsRouter } from './claude-accounts.trpc';
import type { Context, RequestTrustInfo } from './trpc';

const usage = {
  provider: 'CLAUDE',
  status: 'unavailable',
  windows: [],
  updatedAt: '2026-12-07T20:00:00.000Z',
};
const account = {
  id: 'a',
  label: 'Work',
  kind: 'MANAGED',
  enabled: true,
  authenticated: true,
  email: 'work@example.com',
  usage,
};

function setup(requestTrust?: RequestTrustInfo) {
  const service = {
    getAccounts: vi.fn(async () => [
      {
        ...account,
        env: { SECRET: 'redacted' },
        configDir: '/private/profile',
        identityKey: 'private',
      },
    ]),
    registerAccount: vi.fn(async () => account),
    updateAccount: vi.fn(async () => account),
    refreshAccount: vi.fn(async () => account),
    getUsage: vi.fn(async () => usage),
  };
  const caller = claudeAccountsRouter.createCaller(
    unsafeCoerce<Context>({
      requestTrust,
      appContext: {
        services: {
          claudeAccountService: service,
          configService: {
            getCorsConfig: () => ({
              allowedOrigins: ['http://localhost:3000'],
              trustedLocalCidrs: [],
              disableCorsChecks: false,
            }),
          },
        },
      },
    })
  );
  return { caller, service };
}

describe('Claude account transport', () => {
  it.each([
    { isLocal: false, remoteAddress: '203.0.113.3' },
    { isLocal: true, remoteAddress: '127.0.0.1', origin: 'https://untrusted.example' },
  ])('rejects operations from an untrusted request: %j', async (trust) => {
    const { caller, service } = setup(trust);
    for (const call of [
      () => caller.list(),
      () => caller.register({ label: 'Work', configDir: '/profiles/work' }),
      () => caller.update({ id: account.id, enabled: false }),
      () => caller.refresh({ id: account.id }),
      () => caller.getUsage({ id: account.id }),
    ]) {
      await expect(call()).rejects.toMatchObject({ code: 'FORBIDDEN' });
    }
    for (const method of Object.values(service)) {
      expect(method).not.toHaveBeenCalled();
    }
  });

  it('returns only public account metadata and forwards a trimmed registration', async () => {
    const { caller, service } = setup();
    await expect(caller.list()).resolves.toEqual([account]);
    await expect(
      caller.register({ label: ' Work ', configDir: ' /profiles/work ' })
    ).resolves.toEqual(account);
    expect(service.registerAccount).toHaveBeenCalledExactlyOnceWith({
      label: 'Work',
      configDir: '/profiles/work',
    });
  });
  it('forwards account updates, refresh and usage reads', async () => {
    const { caller, service } = setup();
    await expect(
      caller.update({ id: account.id, label: 'Work laptop', enabled: false })
    ).resolves.toEqual(account);
    expect(service.updateAccount).toHaveBeenCalledExactlyOnceWith(account.id, {
      label: 'Work laptop',
      enabled: false,
    });
    await expect(caller.refresh({ id: account.id })).resolves.toEqual(account);
    expect(service.refreshAccount).toHaveBeenCalledExactlyOnceWith(account.id);
    await expect(caller.getUsage({ id: account.id })).resolves.toEqual(usage);
    expect(service.getUsage).toHaveBeenCalledExactlyOnceWith(account.id);
  });
});
