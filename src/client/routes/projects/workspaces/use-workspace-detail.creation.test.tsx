// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createElement } from 'react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, vi } from 'vitest';
import { useSessionManagement } from './use-workspace-detail';

const mocks = vi.hoisted(() => ({
  mutate: vi.fn(),
  mutateAsync: vi.fn().mockResolvedValue({ id: 'new' }),
  requestComposerFocus: vi.fn(),
  setSelected: vi.fn(),
}));
vi.mock('react-router', () => ({ useNavigate: () => vi.fn() }));
vi.mock('@/client/data/trpc', () => ({
  trpc: {
    useUtils: () => ({}),
    session: {
      createAndStartSession: {
        useMutation: () => ({
          mutate: mocks.mutate,
          mutateAsync: mocks.mutateAsync,
          isPending: false,
        }),
      },
      deleteSession: { useMutation: () => ({ mutate: vi.fn(), isPending: false }) },
    },
    workspace: {
      archive: { useMutation: () => ({ mutate: vi.fn(), isPending: false }) },
      archiveMany: { useMutation: () => ({ mutateAsync: vi.fn(), isPending: false }) },
      openInIde: { useMutation: () => ({ mutate: vi.fn(), isPending: false }) },
      getAvailableIdes: { useQuery: () => ({}) },
    },
  },
}));

function SessionManagementHarness({
  onResult,
  workspaceProvider,
}: {
  onResult: (result: ReturnType<typeof useSessionManagement>) => void;
  workspaceProvider?: 'CLAUDE' | 'CODEX';
}) {
  onResult(
    useSessionManagement({
      workspaceId: 'workspace',
      slug: 'project',
      sessions: [],
      workspaceProvider,
      requestComposerFocus: mocks.requestComposerFocus,
      selectedDbSessionId: 'active-codex',
      setSelectedDbSessionId: mocks.setSelected,
      onArchiveGitIndexLocked: vi.fn(),
    })
  );
  return null;
}

describe('new session provider boundary', () => {
  it('preserves an explicit Claude profile for the first chat in a Claude workspace', () => {
    mocks.mutate.mockClear();
    let result: ReturnType<typeof useSessionManagement> | undefined;
    const queryClient = new QueryClient();
    const root = createRoot(document.createElement('div'));
    try {
      flushSync(() =>
        root.render(
          createElement(
            QueryClientProvider,
            { client: queryClient },
            createElement(SessionManagementHarness, {
              workspaceProvider: 'CLAUDE',
              onResult: (next) => {
                result = next;
              },
            })
          )
        )
      );
      result?.handleNewChat({ claudeAccountId: 'work' });
      expect(mocks.mutate).toHaveBeenCalledOnce();
      expect(mocks.mutate.mock.calls[0]?.[0]).toMatchObject({
        provider: 'CLAUDE',
        claudeAccountId: 'work',
      });
    } finally {
      flushSync(() => root.unmount());
      queryClient.clear();
    }
  });

  it.each(['chat', 'quick action'])(
    'leaves provider and model to the workspace for a new %s without sessions',
    async (kind) => {
      mocks.mutate.mockClear();
      mocks.mutateAsync.mockClear();
      let result: ReturnType<typeof useSessionManagement> | undefined;
      const queryClient = new QueryClient();
      const root = createRoot(document.createElement('div'));
      try {
        flushSync(() =>
          root.render(
            createElement(
              QueryClientProvider,
              { client: queryClient },
              createElement(SessionManagementHarness, {
                onResult: (next) => {
                  result = next;
                },
              })
            )
          )
        );
        if (kind === 'chat') {
          result?.handleNewChat();
          expect(mocks.mutate).toHaveBeenCalledOnce();
          expect(mocks.mutate.mock.calls[0]?.[0]).not.toHaveProperty('provider');
          expect(mocks.mutate.mock.calls[0]?.[0]).not.toHaveProperty('model');
        } else {
          await result?.handleQuickAction('Review', 'Review this');
          expect(mocks.mutateAsync).toHaveBeenCalledOnce();
          expect(mocks.mutateAsync.mock.calls[0]?.[0]).not.toHaveProperty('provider');
          expect(mocks.mutateAsync.mock.calls[0]?.[0]).not.toHaveProperty('model');
        }
      } finally {
        flushSync(() => root.unmount());
        queryClient.clear();
      }
    }
  );
});

describe('chat selection focus', () => {
  it('asks the container to focus the composer instead of scheduling its own timer', () => {
    vi.useFakeTimers();
    mocks.requestComposerFocus.mockClear();
    mocks.setSelected.mockClear();
    let result: ReturnType<typeof useSessionManagement> | undefined;
    const queryClient = new QueryClient();
    const root = createRoot(document.createElement('div'));
    try {
      flushSync(() =>
        root.render(
          createElement(
            QueryClientProvider,
            { client: queryClient },
            createElement(SessionManagementHarness, {
              onResult: (next) => {
                result = next;
              },
            })
          )
        )
      );
      result?.handleSelectSession('other-chat');
      expect(mocks.setSelected).toHaveBeenCalledWith('other-chat');
      expect(mocks.requestComposerFocus).toHaveBeenCalledOnce();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      flushSync(() => root.unmount());
      queryClient.clear();
      vi.useRealTimers();
    }
  });
});
