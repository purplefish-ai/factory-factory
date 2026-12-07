// @vitest-environment jsdom

import {
  QueryClient,
  QueryClientProvider,
  QueryObserver,
  type RefetchOptions,
} from '@tanstack/react-query';
import { createElement } from 'react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { toast } from 'sonner';
import { describe, expect, it, vi } from 'vitest';
import { CLIHealthBanner, CLIHealthBannerContent, collectIssues } from './cli-health-banner';

const mocks = vi.hoisted(() => ({
  refetch: vi.fn<(options?: RefetchOptions) => Promise<unknown>>(),
}));
vi.mock('@/client/data/trpc', () => ({
  trpc: {
    claudeAccounts: { list: { useQuery: () => ({ data: [] }) } },
    useUtils: () => ({ admin: { checkCLIHealth: { setData: vi.fn(), cancel: vi.fn() } } }),
    admin: {
      upgradeProviderCLI: { useMutation: () => ({ mutate: vi.fn(), isPending: false }) },
      checkCLIHealth: {
        useQuery: () => ({
          data: {
            claude: { isInstalled: true },
            codex: { isInstalled: true, isAuthenticated: true },
            github: { isInstalled: false, isAuthenticated: false },
          },
          isLoading: false,
          isRefetching: false,
          refetch: mocks.refetch,
        }),
      },
    },
  },
}));

describe('CLI health recheck', () => {
  it('reports failed rechecks using the real query refetch contract', async () => {
    localStorage.clear();
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const observer = new QueryObserver(client, {
      queryKey: ['health-recheck'],
      enabled: false,
      queryFn: () => Promise.reject(new Error('Provider status unavailable')),
    });
    mocks.refetch.mockImplementation(observer.refetch);
    const container = document.createElement('div');
    const root = createRoot(container);
    try {
      // The banner's terminal close refresh is a TanStack mutation.
      flushSync(() =>
        root.render(createElement(QueryClientProvider, { client }, createElement(CLIHealthBanner)))
      );
      const button = [...container.querySelectorAll('button')].find((element) =>
        element.textContent?.includes('Recheck')
      );
      expect(button).toBeDefined();
      flushSync(() => button?.dispatchEvent(new MouseEvent('click', { bubbles: true })));
      await vi.waitFor(() => {
        expect(toast.getHistory()).toContainEqual(
          expect.objectContaining({
            title: "Couldn't check provider status.",
            description: 'Provider status unavailable',
          })
        );
      });
    } finally {
      flushSync(() => root.unmount());
      client.clear();
    }
  });
});

describe('CLI warning accessibility', () => {
  it('preserves list-item semantics while announcing warning contents', () => {
    const container = document.createElement('div');
    const root = createRoot(container);
    try {
      flushSync(() =>
        root.render(
          createElement(CLIHealthBannerContent, {
            issues: collectIssues({
              claude: { isInstalled: true },
              codex: { isInstalled: true, isAuthenticated: true },
              github: { isInstalled: true, isAuthenticated: false },
            }),
            isRefetching: false,
            onRecheck: vi.fn(),
            onDismiss: vi.fn(),
          })
        )
      );
      const item = container.querySelector('ul > li');
      expect(item).not.toBeNull();
      expect(item?.getAttribute('role')).toBeNull();
      const alert = container.querySelector('[role="alert"]');
      expect(alert?.contains(item ?? null)).toBe(true);
      expect(alert?.textContent).toContain('GitHub sign-in required');
    } finally {
      flushSync(() => root.unmount());
    }
  });
});
