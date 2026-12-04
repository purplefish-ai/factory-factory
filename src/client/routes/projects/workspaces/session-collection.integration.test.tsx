// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { TRPCClientError } from '@trpc/client';
import { getQueryKey } from '@trpc/react-query';
import { observable } from '@trpc/server/observable';
import { act, startTransition, Suspense, useLayoutEffect, useRef } from 'react';
import { flushSync } from 'react-dom';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router';
import { toast } from 'sonner';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { trpc } from '@/client/data/trpc';
import { useQuickChat } from '@/client/features/kanban/use-quick-chat';
import { useSelectedSessionId } from '@/client/routes/projects/workspaces/use-selected-session-id';
import { useSessionManagement } from '@/client/routes/projects/workspaces/use-workspace-detail';
import { waitForCheck } from '@/test-utils/react-act';

vi.mock('@/client/features/chat/use-chat-websocket', () => ({ useChatWebSocket: () => ({}) }));
vi.mock('sonner', () => ({ toast: { error: vi.fn() } }));

type Surface = 'full' | 'quick';
interface Commands {
  selected: string | null;
  newChat: () => void;
  quickAction: () => void | Promise<void>;
  close: (id: string) => void | Promise<void>;
  select: (id: string) => void;
  pending: boolean;
}
const roots: Root[] = [];
const clients: QueryClient[] = [];

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
});

afterEach(() => {
  roots.splice(0).forEach((root) => act(() => root.unmount()));
  clients.splice(0).forEach((client) => client.clear());
  localStorage.clear();
  document.body.innerHTML = '';
  vi.restoreAllMocks();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

function runCommand<T>(command: () => T): T {
  let result!: T;
  act(() => {
    result = command();
  });
  return result;
}

function readWorkspaceId(input: unknown): string {
  return typeof input === 'object' && input && 'workspaceId' in input
    ? String(input.workspaceId)
    : '';
}

type RosterSession = { id: string; name: string; provider?: 'CLAUDE' | 'CODEX'; model?: string };

interface SuspendedWorkspace {
  workspaceId: string;
  onAttempt: () => void;
  gate: Promise<void>;
}

function SuspendWorkspace({
  workspaceId,
  suspended,
}: {
  workspaceId: string;
  suspended?: SuspendedWorkspace;
}) {
  if (suspended?.workspaceId === workspaceId) {
    suspended.onAttempt();
    throw suspended.gate;
  }
  return null;
}

interface SurfaceProps {
  workspaceId: string;
  onResult: (commands: Commands) => void;
  suspended?: SuspendedWorkspace;
}
function Full({ workspaceId, onResult, suspended }: SurfaceProps) {
  const { data: sessions } = trpc.session.listSessions.useQuery({ workspaceId });
  const { selectedDbSessionId, setSelectedDbSessionId } = useSelectedSessionId(
    workspaceId,
    sessions?.[0]?.id ?? null,
    (sessions ?? []).map((s) => s.id)
  );
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const management = useSessionManagement({
    workspaceId,
    slug: 'project',
    sessions,
    // The container defers this until the chat can take input; this chat always can.
    requestComposerFocus: () => inputRef.current?.focus(),
    selectedDbSessionId,
    setSelectedDbSessionId,
    onArchiveGitIndexLocked: vi.fn(),
  });
  useLayoutEffect(() => {
    onResult({
      selected: selectedDbSessionId,
      newChat: management.handleNewChat,
      quickAction: () => management.handleQuickAction('Review', 'Review prompt'),
      close: management.handleCloseSession,
      select: management.handleSelectSession,
      pending: management.createSession.isPending,
    });
  });
  return (
    <>
      <textarea ref={inputRef} />
      <SuspendWorkspace workspaceId={workspaceId} suspended={suspended} />
    </>
  );
}
function Quick({ workspaceId, onResult, suspended }: SurfaceProps) {
  const chat = useQuickChat(workspaceId);
  useLayoutEffect(() => {
    onResult({
      selected: chat.selectedSessionId,
      newChat: chat.handleNewChat,
      quickAction: () => chat.handleQuickAction('Review', 'Review prompt'),
      close: chat.handleCloseSession,
      select: chat.setSelectedSessionId,
      pending: chat.isCreatingSession,
    });
  });
  return <SuspendWorkspace workspaceId={workspaceId} suspended={suspended} />;
}

function queryResponse(
  path: string,
  input: unknown,
  rosters: ReadonlyMap<string, RosterSession[]>
): unknown {
  switch (path) {
    case 'session.listSessions':
      return rosters.get(readWorkspaceId(input)) ?? [];
    default:
      return { ides: [], preferredIde: 'cursor' };
  }
}

function renderSurface(surface: Surface) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  clients.push(queryClient);
  const rosters = new Map<string, RosterSession[]>([
    [
      'a',
      [
        { id: 'a1', name: 'Chat 2' },
        { id: 'a2', name: 'Chat 7' },
      ],
    ],
    ['b', [{ id: 'b1', name: 'Other' }]],
  ]);
  const requests: Array<{ path: string; input: unknown }> = [];
  const pending: Array<{ resolve: (value: unknown) => void; reject: (error: Error) => void }> = [];
  const client = trpc.createClient({
    links: [
      () =>
        ({ op }) =>
          observable((observer) => {
            requests.push({ path: op.path, input: op.input });
            const respond = (data: unknown) => {
              observer.next({ result: { data } });
              observer.complete();
            };
            if (op.type === 'mutation') {
              pending.push({
                resolve: (value) => runCommand(() => respond(value)),
                reject: (error) => runCommand(() => observer.error(TRPCClientError.from(error))),
              });
            } else {
              respond(queryResponse(op.path, op.input, rosters));
            }
          }),
    ],
  });
  let result: Commands | undefined;
  let committedWorkspaceId: string | undefined;
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  roots.push(root);
  const SurfaceComponent = surface === 'full' ? Full : Quick;
  const renderTree = (workspaceId: string, suspended?: SuspendedWorkspace) => (
    <QueryClientProvider client={queryClient}>
      <trpc.Provider client={client} queryClient={queryClient}>
        <MemoryRouter>
          <Suspense fallback={<div data-testid="pending-workspace" />}>
            <SurfaceComponent
              workspaceId={workspaceId}
              suspended={suspended}
              onResult={(commands) => {
                result = {
                  ...commands,
                  newChat: () => runCommand(commands.newChat),
                  quickAction: () => runCommand(commands.quickAction),
                  close: async (id) => {
                    await act(async () => {
                      await commands.close(id);
                      await new Promise((resolve) => setTimeout(resolve, 0));
                    });
                  },
                  select: (id) => runCommand(() => commands.select(id)),
                };
                committedWorkspaceId = workspaceId;
              }}
            />
          </Suspense>
        </MemoryRouter>
      </trpc.Provider>
    </QueryClientProvider>
  );
  const render = (workspaceId: string) =>
    runCommand(() => flushSync(() => root.render(renderTree(workspaceId))));
  render('a');
  return {
    get: () => {
      if (!result) {
        throw new Error('Missing surface result');
      }
      return result;
    },
    render,
    transitionToSuspended: (workspaceId: string, onAttempt: () => void) => {
      const gate = new Promise<void>(() => {
        // Keep this render suspended until a synchronous render abandons the transition.
      });
      runCommand(() =>
        startTransition(() =>
          root.render(renderTree(workspaceId, { workspaceId, onAttempt, gate }))
        )
      );
    },
    committedWorkspace: () => committedWorkspaceId,
    requests,
    pending,
    queryClient,
    rosters,
    cache: (workspaceId: string) =>
      queryClient.getQueryData(getQueryKey(trpc.session.listSessions, { workspaceId }, 'query')),
    setRoster: (workspaceId: string, value: RosterSession[]) => {
      rosters.set(workspaceId, value);
      runCommand(() =>
        queryClient.setQueryData(
          getQueryKey(trpc.session.listSessions, { workspaceId }, 'query'),
          value
        )
      );
    },
  };
}

describe.each<Surface>(['full', 'quick'])('%s chat session collection', (surface) => {
  it.each(['chat', 'action'])(
    'keeps a late %s completion in its originating workspace',
    async (kind) => {
      const view = renderSurface(surface);
      await waitForCheck(() => expect(view.get().selected).toBe('a1'));
      const operation = kind === 'chat' ? view.get().newChat() : view.get().quickAction();
      await waitForCheck(() => expect(view.pending).toHaveLength(1));
      view.render('b');
      await waitForCheck(() => expect(view.get().selected).toBe('b1'));
      view.pending[0]?.resolve({ id: 'created-a' });
      await act(async () => {
        await operation;
      });
      await waitForCheck(() =>
        expect(
          view.queryClient.getQueryState(
            getQueryKey(trpc.session.listSessions, { workspaceId: 'a' }, 'query')
          )?.isInvalidated
        ).toBe(true)
      );
      expect(view.get().selected).toBe('b1');
      expect(localStorage.getItem('workspace-selected-session-a')).not.toBe('created-a');
      expect(view.requests.filter((r) => r.path === 'session.createAndStartSession')).toHaveLength(
        1
      );
    }
  );

  it.each(['chat', 'action'])(
    'selects a completed %s in the committed workspace during an interrupted workspace transition',
    async (kind) => {
      const view = renderSurface(surface);
      await waitForCheck(() => expect(view.get().selected).toBe('a1'));
      const operation = kind === 'chat' ? view.get().newChat() : view.get().quickAction();
      await waitForCheck(() => expect(view.get().pending).toBe(true));
      const attempted = vi.fn();
      view.transitionToSuspended('b', attempted);
      await waitForCheck(() => expect(attempted).toHaveBeenCalled());
      expect(view.committedWorkspace()).toBe('a');
      expect(document.querySelector('[data-testid="pending-workspace"]')).toBeNull();

      view.pending[0]?.resolve({ id: 'created-a' });
      await act(async () => {
        await operation;
      });
      await waitForCheck(() => expect(view.get().selected).toBe('created-a'));
      expect(view.committedWorkspace()).toBe('a');
      expect(localStorage.getItem('workspace-selected-session-a')).toBe(
        surface === 'full' ? 'created-a' : null
      );
      expect(localStorage.getItem('workspace-selected-session-b')).toBeNull();

      // Interrupt the suspended transition and keep the original workspace committed.
      view.render('a');
      expect(view.committedWorkspace()).toBe('a');
      expect(view.get().selected).toBe('created-a');
      expect(
        view.requests.filter((request) => request.path === 'session.createAndStartSession')
      ).toHaveLength(1);
    }
  );

  it.each(['chat', 'action'])(
    'preserves defaults, naming, prompt scheduling and loading for a %s',
    async (kind) => {
      const view = renderSurface(surface);
      await waitForCheck(() => expect(view.get().selected).toBe('a1'));
      const operation = kind === 'chat' ? view.get().newChat() : view.get().quickAction();
      await waitForCheck(() => expect(view.get().pending).toBe(true));
      expect(view.requests.filter((r) => r.path === 'session.createAndStartSession')).toEqual([
        {
          path: 'session.createAndStartSession',
          input: {
            workspaceId: 'a',
            workflow: 'followup',
            initialPrompt: '',
            ...(kind === 'chat'
              ? { name: 'Chat 8' }
              : { name: 'Review', initialMessage: 'Review prompt' }),
          },
        },
      ]);
      view.pending[0]?.resolve({ id: 'created-a' });
      await act(async () => {
        await operation;
      });
      await waitForCheck(() => expect(view.get().selected).toBe('created-a'));
      await waitForCheck(() => expect(view.get().pending).toBe(false));
      expect(localStorage.getItem('workspace-selected-session-a')).toBe(
        surface === 'full' ? 'created-a' : null
      );
      if (surface === 'full' && kind === 'chat') {
        await waitForCheck(() => expect(document.activeElement?.tagName).toBe('TEXTAREA'));
      } else {
        expect(document.activeElement?.tagName).not.toBe('TEXTAREA');
      }
    }
  );

  it.each(['chat', 'action'])(
    'reports a failed %s once without changing selection or retrying creation',
    async (kind) => {
      const view = renderSurface(surface);
      await waitForCheck(() => expect(view.get().selected).toBe('a1'));
      const operation = kind === 'chat' ? view.get().newChat() : view.get().quickAction();
      await waitForCheck(() => expect(view.pending).toHaveLength(1));
      view.pending[0]?.reject(new Error('Provider unavailable'));
      await act(async () => {
        await operation;
      });
      await waitForCheck(() =>
        expect(toast.error).toHaveBeenCalledExactlyOnceWith('Provider unavailable')
      );
      expect(view.get().selected).toBe('a1');
      expect(view.requests.filter((r) => r.path === 'session.createAndStartSession')).toHaveLength(
        1
      );
      expect(view.cache('a')).toEqual([
        { id: 'a1', name: 'Chat 2' },
        { id: 'a2', name: 'Chat 7' },
      ]);
    }
  );

  it('keeps the surface-specific pending selection fallback while the roster is delayed', async () => {
    const clock = vi.spyOn(Date, 'now').mockReturnValue(1000);
    const view = renderSurface(surface);
    await waitForCheck(() => expect(view.get().selected).toBe('a1'));
    view.get().newChat();
    await waitForCheck(() => expect(view.pending).toHaveLength(1));
    view.pending[0]?.resolve({ id: 'created-a' });
    await waitForCheck(() => expect(view.get().selected).toBe('created-a'));
    clock.mockReturnValue(7000);
    view.render('a');
    await waitForCheck(() =>
      expect(view.get().selected).toBe(surface === 'full' ? 'a1' : 'created-a')
    );
    if (surface === 'quick') {
      view.setRoster('a', [{ id: 'created-a', name: 'Chat 8' }]);
      await waitForCheck(() =>
        expect(view.cache('a')).toEqual([{ id: 'created-a', name: 'Chat 8' }])
      );
      view.render('a');
      // Once confirmed by the roster, the pending exception no longer applies.
      view.setRoster('a', [{ id: 'a1', name: 'Chat 2' }]);
      await waitForCheck(() => expect(view.get().selected).toBe('a1'));
    }
  });

  it('issues one request per rapid command while the roster stays stale', async () => {
    const view = renderSurface(surface);
    await waitForCheck(() => expect(view.get().selected).toBe('a1'));
    view.get().newChat();
    view.get().newChat();
    await waitForCheck(() => expect(view.pending).toHaveLength(2));
    view.pending[0]?.resolve({ id: 'first' });
    view.pending[1]?.resolve({ id: 'second' });
    await waitForCheck(() => expect(view.get().selected).toBe('second'));
    expect(view.requests.filter((r) => r.path === 'session.createAndStartSession')).toHaveLength(2);
  });

  it.each(['chat', 'action'])(
    "starts a %s with the workspace's first provider and model, without thinking or Plan",
    async (kind) => {
      const view = renderSurface(surface);
      await waitForCheck(() => expect(view.get().selected).toBe('a1'));
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      try {
        view.setRoster('a', [
          { id: 'a1', name: 'Chat 2', provider: 'CODEX', model: 'gpt-sol' },
          { id: 'a2', name: 'Chat 7', provider: 'CLAUDE', model: 'opus' },
        ]);
        // React Query schedules cache notifications with setTimeout(0).
        await act(() => vi.advanceTimersByTimeAsync(0));
      } finally {
        vi.useRealTimers();
      }
      const operation = kind === 'chat' ? view.get().newChat() : view.get().quickAction();
      await waitForCheck(() => expect(view.pending).toHaveLength(1));
      const input = view.requests.find((r) => r.path === 'session.createAndStartSession')?.input;
      expect(input).toMatchObject({ workspaceId: 'a', provider: 'CODEX', model: 'gpt-sol' });
      expect(input).not.toHaveProperty('reasoningEffort');
      expect(input).not.toHaveProperty('planModeEnabled');
      view.pending[0]?.resolve({ id: 'created-a' });
      await act(async () => {
        await operation;
      });
    }
  );

  it('keeps selection when another tab closes and ignores unknown tabs', async () => {
    const view = renderSurface(surface);
    await waitForCheck(() => expect(view.get().selected).toBe('a1'));
    await view.get().close('unknown');
    await view.get().close('a2');
    await waitForCheck(() => expect(view.pending).toHaveLength(1));
    expect(view.get().selected).toBe('a1');
    view.rosters.set('a', [{ id: 'a1', name: 'Chat 2' }]);
    view.pending[0]?.resolve({ success: true });
    await waitForCheck(() => expect(view.queryClient.isMutating()).toBe(0));
    await waitForCheck(() => expect(view.queryClient.isFetching()).toBe(0));
    expect(
      view.requests.filter(
        (request) =>
          request.path === 'session.listSessions' && readWorkspaceId(request.input) === 'a'
      )
    ).toHaveLength(2);
    await waitForCheck(() => expect(view.cache('a')).toEqual([{ id: 'a1', name: 'Chat 2' }]));
    view.render('a');
    expect(toast.error).not.toHaveBeenCalled();
    await view.get().close('a1');
    await waitForCheck(() => expect(view.get().selected).toBeNull());
    expect(view.requests.filter((r) => r.path === 'session.deleteSession')).toHaveLength(2);
  });

  it("refreshes the closing workspace's closed sessions once the close lands", async () => {
    const view = renderSurface(surface);
    await waitForCheck(() => expect(view.get().selected).toBe('a1'));
    const closedKey = (workspaceId: string) =>
      getQueryKey(trpc.closedSessions.list, { workspaceId, limit: 20 }, 'query');
    const closedListInvalidated = (workspaceId: string) =>
      view.queryClient.getQueryState(closedKey(workspaceId))?.isInvalidated;
    runCommand(() => {
      view.queryClient.setQueryData(closedKey('a'), []);
      view.queryClient.setQueryData(closedKey('b'), []);
    });
    await view.get().close('a2');
    await waitForCheck(() => expect(view.pending).toHaveLength(1));
    // The server writes the closed session before it answers.
    expect(closedListInvalidated('a')).toBe(false);
    view.render('b');
    await waitForCheck(() => expect(view.get().selected).toBe('b1'));
    view.pending[0]?.resolve({ success: true });
    await waitForCheck(() => expect(closedListInvalidated('a')).toBe(true));
    expect(closedListInvalidated('b')).toBe(false);
  });

  it('selects the previous tab when the selected last tab closes', async () => {
    const view = renderSurface(surface);
    await waitForCheck(() => expect(view.get().selected).toBe('a1'));
    flushSync(() => view.get().select('a2'));
    await view.get().close('a2');
    await waitForCheck(() => expect(view.get().selected).toBe('a1'));
    await waitForCheck(() => expect(view.pending).toHaveLength(1));
    expect(view.requests.filter((request) => request.path === 'session.deleteSession')).toEqual([
      { path: 'session.deleteSession', input: { id: 'a2' } },
    ]);
  });

  it.each([
    { message: 'Delete failed', notification: 'Delete failed' },
    { message: '', notification: "Couldn't delete session." },
  ])(
    'reports deletion failure and rolls back the originating cache after navigation: $notification',
    async ({ message, notification }) => {
      const view = renderSurface(surface);
      await waitForCheck(() => expect(view.get().selected).toBe('a1'));
      await view.get().close('a1');
      await waitForCheck(() => expect(view.cache('a')).toEqual([{ id: 'a2', name: 'Chat 7' }]));
      expect(view.get().selected).toBe('a2');
      view.render('b');
      await waitForCheck(() => expect(view.get().selected).toBe('b1'));
      view.pending[0]?.reject(new Error(message));
      await waitForCheck(() =>
        expect(view.cache('a')).toEqual([
          { id: 'a1', name: 'Chat 2' },
          { id: 'a2', name: 'Chat 7' },
        ])
      );
      await waitForCheck(() =>
        expect(
          view.queryClient.getQueryState(
            getQueryKey(trpc.session.listSessions, { workspaceId: 'a' }, 'query')
          )?.isInvalidated
        ).toBe(true)
      );
      expect(
        view.queryClient.getQueryState(
          getQueryKey(trpc.session.listSessions, { workspaceId: 'b' }, 'query')
        )?.isInvalidated
      ).toBe(false);
      expect(toast.error).toHaveBeenCalledExactlyOnceWith(notification);
      expect(view.cache('b')).toEqual([{ id: 'b1', name: 'Other' }]);
      expect(view.get().selected).toBe('b1');
      expect(view.requests.filter((r) => r.path === 'session.deleteSession')).toEqual([
        { path: 'session.deleteSession', input: { id: 'a1' } },
      ]);
    }
  );
});
