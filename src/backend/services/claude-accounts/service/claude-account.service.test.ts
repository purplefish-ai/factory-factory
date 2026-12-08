import { describe, expect, it, vi } from 'vitest';
import { NATIVE_DEFAULT_CLAUDE_ACCOUNT_ID } from '@/shared/claude-accounts';
import { type ClaudeAuthStatus, subscriptionIdentity } from './claude-account-profile';
import { ClaudeAccountService, type ClaudeAccountRow } from './claude-account.service';

const emails = new Map([
  ['a', 'work@example.com'],
  ['b', 'personal@example.com'],
]);

function identityKey(email: string) {
  const key = subscriptionIdentity({
    loggedIn: true,
    authMethod: 'claude.ai',
    email,
    orgId: 'org',
  });
  if (!key) {
    throw new Error('Expected a subscription identity');
  }
  return key;
}

const rows: ClaudeAccountRow[] = [
  {
    id: 'a',
    label: 'Work',
    enabled: true,
    configDir: '/profiles/a',
    identityKey: identityKey('work@example.com'),
  },
  {
    id: 'b',
    label: 'Personal',
    enabled: true,
    configDir: '/profiles/b',
    identityKey: identityKey('personal@example.com'),
  },
];

function setup(registered = rows) {
  const readIdentity = vi.fn(
    async (
      { accountId }: { accountId: string | null },
      _workingDir?: string
    ): Promise<ClaudeAuthStatus> => {
      const row = registered.find(({ id }) => id === accountId);
      return {
        loggedIn: row !== undefined,
        authMethod: row ? 'claude.ai' : 'none',
        email: accountId ? emails.get(accountId) : undefined,
        orgId: 'org',
        configDirectory: row?.configDir ?? '/profiles/native',
      };
    }
  );
  const canonicalize = vi.fn(async (path: string) => path);
  const service = new ClaudeAccountService({
    list: async () => registered,
    get: async (id) => registered.find((row) => row.id === id) ?? null,
    register: vi.fn(),
    update: vi.fn(),
    getNativeConfigDir: () => '/profiles/native',
    getChildProcessEnv: () => ({
      ANTHROPIC_API_KEY: 'wrong-account',
      CLAUDE_SECURESTORAGE_CONFIG_DIR: '/other',
      CLAUDE_CODE_USE_BEDROCK: '1',
      PATH: '/bin',
    }),
    canonicalize,
    readIdentity,
  });
  const readUsage = vi.fn(async ({ accountId }: { accountId: string | null }) => ({
    status: 'available' as const,
    windows: [
      {
        id: 'five_hour',
        label: '5 hours',
        usedPercent: accountId === 'a' ? 41 : 42,
        resetsAt: null,
      },
    ],
  }));
  service.configureProbes({ readUsage, readModels: async () => [{ id: 'sonnet' }] });
  return { service, readIdentity, readUsage };
}

describe('Claude accounts', () => {
  it('preserves native credentials when no profiles are configured', async () => {
    const { service, readIdentity } = setup([]);
    await expect(service.withAccountReservation({}, async (id) => id)).resolves.toBeNull();
    await expect(
      service.getRuntimeContext(NATIVE_DEFAULT_CLAUDE_ACCOUNT_ID)
    ).resolves.toMatchObject({
      accountId: null,
      configDir: '/profiles/native',
      env: { ANTHROPIC_API_KEY: 'wrong-account' },
    });
    expect(readIdentity).not.toHaveBeenCalled();
  });

  it('reports Native default outside quota-aware Auto in account pickers', async () => {
    const { service } = setup();
    const [native, managed] = await service.getAccounts();
    expect(native).toMatchObject({ kind: 'NATIVE_DEFAULT', enabled: false });
    expect(managed).toMatchObject({ kind: 'MANAGED', enabled: true });
  });

  it('reports enabled profiles awaiting relink without allowing a Native fallback', async () => {
    const { service } = setup([
      ...rows.map((row) =>
        row.id === 'a' ? { ...row, configDir: null } : { ...row, enabled: false }
      ),
    ]);
    await expect(service.getEnabledProfileIds()).resolves.toEqual(['a']);
    await expect(service.validateLaunch({})).rejects.toThrow(/link an enabled Claude account/i);
  });

  it('rejects a sign-in without an email even when an account UUID is present', async () => {
    const { service, readIdentity } = setup();
    readIdentity.mockResolvedValue({
      loggedIn: true,
      authMethod: 'claude.ai',
      orgId: 'org',
      accountUuid: 'some-uuid',
      configDirectory: '/profiles/new',
    });
    await expect(
      service.registerAccount({ label: 'Work', configDir: '/profiles/new' })
    ).rejects.toThrow(/Sign in to this directory/);
  });

  it('scopes the managed environment and rejects an identity change', async () => {
    const { service, readIdentity } = setup();
    await expect(service.getRuntimeContext('a')).resolves.toMatchObject({
      configDir: '/profiles/a',
      env: { CLAUDE_CONFIG_DIR: '/profiles/a', PATH: '/bin' },
    });
    const { env } = await service.getRuntimeContext('a');
    expect(env).not.toHaveProperty('ANTHROPIC_API_KEY');
    expect(env).not.toHaveProperty('CLAUDE_SECURESTORAGE_CONFIG_DIR');
    expect(env).not.toHaveProperty('CLAUDE_CODE_USE_BEDROCK');
    readIdentity.mockResolvedValue({
      loggedIn: true,
      authMethod: 'claude.ai',
      email: 'wrong@example.com',
      orgId: 'org',
      configDirectory: '/profiles/a',
    });
    await expect(service.getRuntimeContext('a')).rejects.toThrow(/identity changed/i);
  });

  it('probes and caches usage separately per account', async () => {
    const { service, readUsage } = setup();
    const [a, b, again] = await Promise.all([
      service.getUsage('a'),
      service.getUsage('b'),
      service.getUsage('a'),
    ]);
    expect(a.windows[0]?.usedPercent).toBe(41);
    expect(b.windows[0]?.usedPercent).toBe(42);
    expect(again).toEqual(a);
    expect(readUsage).toHaveBeenCalledTimes(2);
  });

  it('balances overlapping launches in the same pressure band', async () => {
    const { service } = setup();
    let releaseA!: () => void;
    const waiting = new Promise<void>((resolve) => {
      releaseA = resolve;
    });
    const chosen: Array<string | null> = [];
    await Promise.all([
      service.withAccountReservation({ model: 'sonnet' }, async (id) => {
        chosen.push(id);
        await waiting;
      }),
      service.withAccountReservation({ model: 'sonnet' }, async (id) => {
        chosen.push(id);
        if (chosen.length === 1) {
          await waiting;
        }
      }),
      vi.waitFor(() => expect(chosen).toHaveLength(2)).finally(releaseA),
    ]);
    expect(new Set(chosen)).toEqual(new Set(['a', 'b']));
  });

  it('ignores other model limits and prefers observed capacity to unknown quota', async () => {
    const { service } = setup();
    service.configureProbes({
      readModels: async () => [{ id: 'sonnet' }],
      readUsage: async ({ accountId }) =>
        accountId === 'a'
          ? { status: 'unavailable', windows: [] }
          : {
              status: 'available',
              windows: [
                { id: 'five_hour', label: '5 hours', usedPercent: 25, resetsAt: null },
                { id: 'seven_day_opus', label: 'Weekly · Opus', usedPercent: 100, resetsAt: null },
              ],
            },
    });
    await expect(
      service.withAccountReservation({ model: 'sonnet' }, async (id) => id)
    ).resolves.toBe('b');
  });

  it('does not assume model support when the catalog probe fails', async () => {
    const { service } = setup();
    service.configureProbes({
      readModels: async ({ accountId }) => {
        if (accountId === 'a') {
          throw new Error('catalog unavailable');
        }
        return [{ id: 'sonnet' }];
      },
      readUsage: async () => ({ status: 'unavailable', windows: [] }),
    });
    await expect(
      service.withAccountReservation({ model: 'sonnet' }, async (id) => id)
    ).resolves.toBe('b');
  });

  it('uses the selected model and effort to check quota and eligibility', async () => {
    const { service } = setup();
    service.configureProbes({
      readModels: async ({ accountId }) => [
        {
          id: 'default',
          model: 'claude-opus-5-5',
          isDefault: true,
          reasoningEfforts: accountId === 'a' ? ['high'] : ['low'],
        },
      ],
      readUsage: async () => ({
        status: 'available',
        windows: [
          { id: 'five_hour', label: '5 hours', usedPercent: 25, resetsAt: null },
          { id: 'model_0', label: 'Weekly · Opus 5.5', usedPercent: 100, resetsAt: null },
        ],
      }),
    });
    await expect(
      service.withAccountReservation(
        { model: 'default', reasoningEffort: 'high' },
        async (id) => id
      )
    ).rejects.toThrow(/reached a plan limit/);
    await expect(
      service.withAccountReservation({ model: 'default', reasoningEffort: 'max' }, async (id) => id)
    ).rejects.toThrow(/supports the requested model or effort/);
  });

  it('refreshes an exhausted cached window when its reset time passes', async () => {
    const { service } = setup();
    const resetsAt = (Date.now() + 1000) / 1000;
    const readUsage = vi.fn(async () => ({
      status: 'available' as const,
      windows: [{ id: 'five_hour', label: '5 hours', usedPercent: 100, resetsAt }],
    }));
    service.configureProbes({ readUsage, readModels: async () => [{ id: 'sonnet' }] });
    try {
      await expect(service.getUsage('a')).resolves.toMatchObject({
        windows: [{ usedPercent: 100 }],
      });
      vi.setSystemTime(resetsAt * 1000);
      readUsage.mockResolvedValueOnce({
        status: 'available',
        windows: [{ id: 'five_hour', label: '5 hours', usedPercent: 5, resetsAt: resetsAt + 3600 }],
      });
      await expect(service.getUsage('a')).resolves.toMatchObject({
        windows: [{ usedPercent: 5 }],
      });
      expect(readUsage).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('reads pinned history after a profile signs out without starting an auth probe', async () => {
    const { service, readIdentity } = setup();
    readIdentity.mockResolvedValue({
      loggedIn: false,
      authMethod: 'none',
      orgId: 'org',
      email: undefined,
      configDirectory: '/profiles/a',
    });
    await expect(service.getHistoryContext('a')).resolves.toMatchObject({
      configDir: '/profiles/a',
    });
    expect(readIdentity).not.toHaveBeenCalled();
    await expect(service.getRuntimeContext('a')).rejects.toThrow(/sign in/i);
  });

  it('allows a disabled explicit profile and checks its model without consulting quota', async () => {
    const { service, readUsage } = setup(rows.map((row) => ({ ...row, enabled: false })));
    await expect(
      service.withAccountReservation({ accountId: 'a', model: 'sonnet' }, async (id) => id)
    ).resolves.toBe('a');
    await expect(
      service.withAccountReservation({ accountId: 'a', model: 'opus' }, async (id) => id)
    ).rejects.toThrow(/does not support/);
    expect(readUsage).not.toHaveBeenCalled();
  });

  it('verifies account identity in the actual worktree for live launch', async () => {
    const { service, readIdentity } = setup();
    const original = readIdentity.getMockImplementation();
    readIdentity.mockImplementation(async (context, workingDir) =>
      workingDir === '/projects/override'
        ? {
            loggedIn: true,
            authMethod: 'api_key',
            email: undefined,
            orgId: 'org',
            configDirectory: '/profiles/a',
          }
        : ((await original?.(context, workingDir)) ?? {
            loggedIn: false,
            authMethod: 'none',
            email: undefined,
            orgId: 'org',
            configDirectory: '/profiles/a',
          })
    );
    const [ordinary, override] = await Promise.allSettled([
      service.getRuntimeContext('a', '/projects/ordinary'),
      service.getRuntimeContext('a', '/projects/override'),
    ]);
    expect(ordinary.status).toBe('fulfilled');
    expect(override).toMatchObject({ status: 'rejected', reason: { code: 'PRECONDITION_FAILED' } });
    expect(readIdentity.mock.calls.map(([, cwd]) => cwd)).toEqual([
      '/projects/ordinary',
      '/projects/override',
    ]);
  });

  it('uses a model alias for an exact canonical model request', async () => {
    const { service } = setup();
    service.configureProbes({
      readModels: async () => [{ id: 'opus', model: 'Opus 5.5' }],
      readUsage: async () => ({ status: 'unavailable', windows: [] }),
    });
    await expect(
      service.withAccountReservation({ model: 'claude-opus-5-5' }, async (id) => id)
    ).resolves.toBe('a');
    await expect(service.validateLaunch({ model: 'claude-opus-4-8' })).rejects.toThrow(
      /supports the requested model/
    );
  });

  it('falls back to native when all actual profiles are disabled', async () => {
    const { service, readIdentity } = setup(rows.map((row) => ({ ...row, enabled: false })));
    await expect(service.withAccountReservation({}, async (id) => id)).resolves.toBe(null);
    expect(readIdentity).not.toHaveBeenCalled();
  });

  it('does not fall back to Native default when an enabled imported account needs linking', async () => {
    const { service } = setup([{ ...rows[0]!, configDir: null }]);
    await expect(service.validateLaunch({})).rejects.toThrow(/link an enabled Claude account/i);
  });

  it.each([
    { apiProvider: 'bedrock' },
    { apiKeySource: 'apiKeyHelper' },
    { projectsDirectory: '/profiles/native/projects' },
  ])('rejects overrides even when the subscription is also present: %j', async (override) => {
    const { service, readIdentity } = setup();
    readIdentity.mockResolvedValue({
      loggedIn: true,
      authMethod: 'claude.ai',
      email: 'work@example.com',
      orgId: 'org',
      configDirectory: '/profiles/a',
      ...override,
    });
    await expect(service.getRuntimeContext('a')).rejects.toMatchObject({
      code: 'PRECONDITION_FAILED',
    });
  });

  it('accepts a missing optional projects directory and an explicitly absent API key source', async () => {
    const { service, readIdentity } = setup();
    readIdentity.mockResolvedValue({
      loggedIn: true,
      authMethod: 'claude.ai',
      email: 'work@example.com',
      orgId: 'org',
      configDirectory: '/profiles/a',
      projectsDirectory: null,
      apiKeySource: 'none',
    });
    await expect(service.getRuntimeContext('a')).resolves.toMatchObject({
      email: 'work@example.com',
    });
  });
});
