import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ProviderCliWarning } from './provider-cli-warning';

const state = vi.hoisted(() => ({
  accounts: [] as Array<{
    id: string;
    enabled: boolean;
    authenticated: boolean;
    kind?: 'MANAGED' | 'NATIVE_DEFAULT';
  }>,
  claudeAccounts: [] as { id: string; enabled: boolean; authenticated: boolean }[],
  accountQuery: vi.fn(),
  health: {
    claude: { isInstalled: true, isAuthenticated: true, isOutdated: false },
    codex: {
      isInstalled: true,
      isAuthenticated: true,
      isOutdated: true,
      error: undefined as string | undefined,
    },
  },
}));
vi.mock('@/client/data/trpc', () => ({
  trpc: {
    useUtils: () => ({ admin: { checkCLIHealth: { invalidate: vi.fn(), setData: vi.fn() } } }),
    claudeAccounts: {
      list: {
        useQuery: (_input: unknown, options: { enabled: boolean }) => ({
          data: options.enabled ? state.claudeAccounts : undefined,
        }),
      },
    },
    codexAccounts: {
      list: {
        useQuery: (_input: unknown, options: { enabled: boolean }) => {
          state.accountQuery(options);
          return { data: options.enabled ? state.accounts : undefined };
        },
      },
    },
    admin: {
      upgradeProviderCLI: { useMutation: () => ({ isPending: false, mutate: vi.fn() }) },
      checkCLIHealth: { useQuery: () => ({ data: state.health, isRefetching: false }) },
    },
  },
}));

beforeEach(() => {
  state.accounts = [];
  state.claudeAccounts = [];
  state.health.claude = { isInstalled: true, isAuthenticated: true, isOutdated: false };
  state.health.codex = {
    isInstalled: true,
    isAuthenticated: true,
    isOutdated: true,
    error: undefined,
  };
});

describe('ProviderCliWarning', () => {
  it('ignores stale npm upgrade state for the managed Codex runtime', () => {
    // Catches offering a global upgrade that cannot change the bundled runtime.
    expect(renderToStaticMarkup(<ProviderCliWarning provider="CODEX" />)).toBe('');
  });

  it('offers the bundled login command when Codex is unauthenticated', () => {
    state.health.codex.isAuthenticated = false;
    const markup = renderToStaticMarkup(<ProviderCliWarning provider="CODEX" />);
    expect(markup).toContain('ff codex login');
    expect(markup).not.toContain('Upgrade');
  });

  it('explains app repair when the bundled runtime is missing', () => {
    state.health.codex.isInstalled = false;
    const markup = renderToStaticMarkup(<ProviderCliWarning provider="CODEX" />);
    expect(markup).toContain('Update or reinstall Factory Factory');
    expect(markup).not.toContain('href=');
  });

  it('ignores stale upgrade state for the managed Claude runtime', () => {
    state.health.claude.isOutdated = true;
    expect(renderToStaticMarkup(<ProviderCliWarning provider="CLAUDE" />)).toBe('');
  });

  it('offers managed Claude login when unauthenticated', () => {
    state.health.claude.isAuthenticated = false;
    expect(renderToStaticMarkup(<ProviderCliWarning provider="CLAUDE" />)).toContain(
      'ff claude auth login'
    );
  });

  it('offers app repair for a missing Claude runtime without a global install link', () => {
    state.health.claude.isInstalled = false;
    const markup = renderToStaticMarkup(<ProviderCliWarning provider="CLAUDE" />);
    expect(markup).toContain('Update or reinstall Factory Factory');
    expect(markup).not.toContain('href=');
  });
});

it('does not ask for native login when Auto can use an authenticated managed account', () => {
  state.health.codex.isAuthenticated = false;
  state.accounts = [
    { id: 'native', enabled: true, authenticated: false },
    { id: 'work', enabled: true, authenticated: true },
  ];
  expect(renderToStaticMarkup(<ProviderCliWarning provider="CODEX" />)).toBe('');
});
it('does not suppress the native login warning when every account is signed out or excluded from Auto', () => {
  state.health.codex.isAuthenticated = false;
  state.accounts = [
    { id: 'native', enabled: true, authenticated: false },
    { id: 'work', enabled: false, authenticated: true },
  ];
  expect(renderToStaticMarkup(<ProviderCliWarning provider="CODEX" />)).toContain('ff codex login');
});
it('keeps the missing-runtime warning even with a usable managed account', () => {
  state.health.codex.isInstalled = false;
  state.accounts = [{ id: 'work', enabled: true, authenticated: true }];
  expect(renderToStaticMarkup(<ProviderCliWarning provider="CODEX" />)).toContain(
    'Update or reinstall Factory Factory'
  );
});

it('allows a manually selected authenticated account that is disabled for Auto', () => {
  state.health.codex.isAuthenticated = false;
  state.accounts = [{ id: 'work', enabled: false, authenticated: true }];
  expect(renderToStaticMarkup(<ProviderCliWarning provider="CODEX" codexAccountId="work" />)).toBe(
    ''
  );
});
it('does not use another account to clear the warning for an unauthenticated manual selection', () => {
  state.health.codex.isAuthenticated = false;
  state.accounts = [
    { id: 'work', enabled: false, authenticated: false },
    { id: 'personal', enabled: true, authenticated: true },
  ];
  expect(
    renderToStaticMarkup(<ProviderCliWarning provider="CODEX" codexAccountId="work" />)
  ).toContain('ff codex login');
});

it('warns for a signed-out managed selection even when the native profile is authenticated', () => {
  state.accounts = [{ id: 'work', enabled: true, authenticated: false, kind: 'MANAGED' }];
  const markup = renderToStaticMarkup(
    <ProviderCliWarning provider="CODEX" codexAccountId="work" />
  );
  expect(state.accountQuery).toHaveBeenLastCalledWith(expect.objectContaining({ enabled: true }));
  expect(markup).toContain('Sign in to this account from Settings');
});

it('shows server retry guidance instead of repair advice when a runtime check fails', () => {
  state.health.codex.isInstalled = false;
  state.health.codex.error =
    'Please try again in a few moments. If this continues, try restarting Factory Factory.';
  const markup = renderToStaticMarkup(<ProviderCliWarning provider="CODEX" />);
  expect(markup).toContain('Please try again in a few moments');
  expect(markup).not.toContain('reinstall');
});

it('accepts an available managed Claude profile when the default chat uses Auto', () => {
  state.health.claude.isAuthenticated = false;
  state.claudeAccounts = [{ id: 'work', enabled: true, authenticated: true }];
  expect(renderToStaticMarkup(<ProviderCliWarning provider="CLAUDE" allowManagedClaude />)).toBe(
    ''
  );
  expect(renderToStaticMarkup(<ProviderCliWarning provider="CLAUDE" />)).toContain(
    'ff claude auth login'
  );
});

it.each([
  ['disabled', { enabled: false, authenticated: true }],
  ['signed out', { enabled: true, authenticated: false }],
] as const)('offers managed Claude login when the only profile is %s', (_label, profile) => {
  state.health.claude.isAuthenticated = false;
  state.claudeAccounts = [{ id: 'work', ...profile }];
  expect(
    renderToStaticMarkup(<ProviderCliWarning provider="CLAUDE" allowManagedClaude />)
  ).toContain('ff claude auth login');
});
