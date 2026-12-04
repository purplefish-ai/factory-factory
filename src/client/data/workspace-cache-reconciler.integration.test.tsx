// @vitest-environment jsdom
import type { Server } from 'node:http';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createTRPCClient, httpLink } from '@trpc/client';
import { createTRPCQueryUtils } from '@trpc/react-query';
import { initTRPC } from '@trpc/server';
import { createHTTPServer } from '@trpc/server/adapters/standalone';
import { flushSync } from 'react-dom';
import { createRoot, type Root } from 'react-dom/client';
import superjson from 'superjson';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { projectSnapshotToWorkspace } from '@/client/data/snapshot-to-workspace';
import { useProjectSnapshotSync } from '@/client/data/use-project-snapshot-sync';
import { useProjectWorkspaceQuery } from '@/client/data/use-project-workspace-query';
import { projectWorkspaceQueryOptions } from '@/client/data/workspace-cache-reconciler';
import type { UseWebSocketTransportOptions } from '@/hooks/use-websocket-transport';
import { createTestEventLog } from '@/test-utils/test-event-log';
import { makeWorkspaceSnapshotEntry as entry } from '@/test-utils/workspace-snapshot';

let channel: UseWebSocketTransportOptions;
vi.mock('@/hooks/use-websocket-transport', () => ({
  useWebSocketTransport: (options: UseWebSocketTransportOptions) => {
    channel = options;
    return { connected: true, send: vi.fn(), reconnect: vi.fn() };
  },
}));
vi.mock('@/client/data/trpc', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/client/data/trpc')>();
  return { ...actual, trpc: { workspace: actual.trpc.workspace, useUtils: () => context } };
});

const list = (name = 'http', projectId = 'proj-1') => ({
  workspaces: [
    {
      ...projectSnapshotToWorkspace(entry({ name, projectId })),
      worktreePath: '/actual/worktree',
      githubIssueNumber: 42,
    },
  ],
  reviewCount: 99,
});
type ListRequest = { projectId: string; resolve: (value: ReturnType<typeof list>) => void };
let requests = createTestEventLog<ListRequest>();
const t = initTRPC.create({ transformer: superjson });
const router = t.router({
  workspace: t.router({
    listForProject: t.procedure.input(z.object({ projectId: z.string() })).query(
      ({ input }) =>
        new Promise<ReturnType<typeof list>>((resolve) => {
          requests.record({ ...input, resolve });
        })
    ),
    get: t.procedure.input(z.object({ id: z.string() })).query(() => list().workspaces[0]!),
  }),
});
type FixtureRouter = typeof router;
let client: ReturnType<typeof createTRPCClient<FixtureRouter>>;
let utils: ReturnType<typeof createTRPCQueryUtils<FixtureRouter>>;
let context: { workspace: typeof utils.workspace; client: typeof client };
let queryClient: QueryClient;
let server: Server | undefined;
let root: Root | undefined;

function Harness({ projectId }: { projectId: string }) {
  useProjectWorkspaceQuery(projectId);
  useProjectSnapshotSync(projectId);
  return null;
}
function render(projectId = 'proj-1') {
  flushSync(() =>
    root!.render(
      <QueryClientProvider client={queryClient}>
        <Harness projectId={projectId} />
      </QueryClientProvider>
    )
  );
}
async function fixture() {
  requests = createTestEventLog<ListRequest>();
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  server = createHTTPServer({ router });
  await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') {
    throw new Error('Expected TCP fixture');
  }
  client = createTRPCClient<FixtureRouter>({
    links: [httpLink({ url: `http://127.0.0.1:${address.port}`, transformer: superjson })],
  });
  utils = createTRPCQueryUtils({ client, queryClient });
  context = { workspace: utils.workspace, client };
  root = createRoot(document.createElement('div'));
  render();
  channel.onConnected?.();
  await requests.waitForCount(1);
  expect(requests.events).toHaveLength(1);
}
async function waitForRequests(count: number) {
  await requests.waitForCount(count);
  expect(requests.events).toHaveLength(count);
}
afterEach(async () => {
  flushSync(() => root?.unmount());
  root = undefined;
  await queryClient?.cancelQueries();
  queryClient?.clear();
  for (const request of requests.events) {
    request.resolve(list('cleanup', request.projectId));
  }
  if (server) {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) =>
      server!.close((error) => (error ? reject(error) : resolve()))
    );
    server = undefined;
  }
});

describe('shared project query and live connection lifecycle', () => {
  it('repairs legacy rows from the initial HTTP response arriving after full and changed snapshots', async () => {
    await fixture();
    channel.onMessage?.({
      type: 'snapshot_full',
      projectId: 'proj-1',
      entries: [entry({ name: 'full' })],
      reviewCount: 3,
    });
    channel.onMessage?.({
      type: 'snapshot_changed',
      workspaceId: 'ws-1',
      entry: entry({ name: 'newest' }),
      reviewCount: 4,
    });
    // The board's own initial read already carries the legacy rows' metadata.
    requests.events[0]!.resolve(list('old bootstrap'));
    await vi.waitFor(() =>
      expect(utils.workspace.listForProject.getData({ projectId: 'proj-1' })).toMatchObject({
        workspaces: [{ name: 'newest', githubIssueNumber: 42 }],
        reviewCount: 4,
      })
    );
    await vi.waitFor(() => expect(queryClient.isFetching()).toBe(0));
    expect(requests.events).toHaveLength(1);
  });

  it('repairs once more when the initial HTTP response predates a workspace the full snapshot introduces', async () => {
    await fixture();
    channel.onMessage?.({
      type: 'snapshot_full',
      projectId: 'proj-1',
      entries: [entry(), entry({ workspaceId: 'ws-2', name: 'created during read' })],
    });
    requests.events[0]!.resolve(list());
    await waitForRequests(2);
    requests.events[1]!.resolve({
      workspaces: [
        ...list().workspaces,
        {
          ...projectSnapshotToWorkspace(entry({ workspaceId: 'ws-2' })),
          worktreePath: '/actual/worktree-2',
          githubIssueNumber: 7,
        },
      ],
      reviewCount: 99,
    });
    await vi.waitFor(() =>
      expect(utils.workspace.listForProject.getData({ projectId: 'proj-1' })).toMatchObject({
        workspaces: [
          { id: 'ws-1', githubIssueNumber: 42 },
          { id: 'ws-2', name: 'created during read', githubIssueNumber: 7 },
        ],
      })
    );
    await vi.waitFor(() => expect(queryClient.isFetching()).toBe(0));
    expect(requests.events).toHaveLength(2);
  });

  it('protects an empty full against late HTTP membership', async () => {
    await fixture();
    channel.onMessage?.({
      type: 'snapshot_full',
      projectId: 'proj-1',
      entries: [],
      reviewCount: 0,
    });
    requests.events[0]!.resolve(list());
    await vi.waitFor(() => expect(queryClient.isFetching()).toBe(0));
    expect(utils.workspace.listForProject.getData({ projectId: 'proj-1' })).toEqual({
      workspaces: [],
      reviewCount: 0,
    });
  });

  it('falls back once when the reconnect attempt fails and rejects retired callbacks before a lower-version baseline', async () => {
    await fixture();
    requests.events[0]!.resolve(list());
    await vi.waitFor(() => expect(queryClient.isFetching()).toBe(0));
    channel.onMessage?.({
      type: 'snapshot_full',
      projectId: 'proj-1',
      entries: [entry({ name: 'old', version: 99 })],
    });
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries');
    // The drop leaves idle cached data for the next baseline.
    channel.onDisconnected?.();
    expect(invalidate).not.toHaveBeenCalled();
    // The failed reconnect attempt falls back to HTTP for detail and list, once.
    channel.onDisconnected?.();
    channel.onDisconnected?.();
    expect(invalidate).toHaveBeenCalledTimes(2);
    channel.onMessage?.({ type: 'snapshot_full', projectId: 'proj-1', entries: [] });
    await waitForRequests(2);
    requests.events[1]!.resolve(list('fallback'));
    await vi.waitFor(() =>
      expect(
        utils.workspace.listForProject.getData({ projectId: 'proj-1' })?.workspaces[0]?.name
      ).toBe('fallback')
    );
    channel.onConnected?.();
    // Reconnect starts a distinct generation. Nothing is in flight, so the
    // cached fallback result waits for the baseline instead of being read again.
    expect(invalidate).toHaveBeenCalledTimes(2);
    channel.onMessage?.({
      type: 'snapshot_full',
      projectId: 'proj-1',
      entries: [entry({ name: 'restarted', version: 1 })],
      reviewCount: 1,
    });
    expect(
      utils.workspace.listForProject.getData({ projectId: 'proj-1' })?.workspaces[0]?.name
    ).toBe('restarted');
  });

  it('retires A callbacks through A→B→A, without losing a new A HTTP seed', async () => {
    await fixture();
    requests.events[0]!.resolve(list());
    await vi.waitFor(() => expect(queryClient.isFetching()).toBe(0));
    channel.onMessage?.({ type: 'snapshot_full', projectId: 'proj-1', entries: [entry()] });
    const oldA = channel;
    render('proj-2');
    channel.onConnected?.();
    await waitForRequests(2);
    requests.events[1]!.resolve(list('B', 'proj-2'));
    await vi.waitFor(() => expect(queryClient.isFetching()).toBe(0));
    render('proj-1');
    channel.onConnected?.();
    await waitForRequests(3);
    oldA.onMessage?.({ type: 'snapshot_full', projectId: 'proj-1', entries: [] });
    oldA.onDisconnected?.();
    oldA.onConnected?.();
    requests.events[2]!.resolve(list('new A'));
    await vi.waitFor(() =>
      expect(
        utils.workspace.listForProject.getData({ projectId: 'proj-1' })?.workspaces[0]?.name
      ).toBe('new A')
    );
    expect(
      utils.workspace.listForProject.getData({ projectId: 'proj-2' })?.workspaces[0]?.name
    ).toBe('B');
  });

  it('shares the original tRPC query key with imperative invalidation and cached fetches', async () => {
    await fixture();
    requests.events[0]!.resolve(list());
    await vi.waitFor(() => expect(queryClient.isFetching()).toBe(0));
    const fetch = vi.fn(() => Promise.resolve(list('unexpected')));
    const cached = await queryClient.fetchQuery(
      projectWorkspaceQueryOptions(queryClient, 'proj-1', fetch)
    );
    expect(cached.workspaces[0]?.name).toBe('http');
    expect(fetch).not.toHaveBeenCalled();
    expect(queryClient.getQueryCache().findAll()).toHaveLength(1);
  });
});
