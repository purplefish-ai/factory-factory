// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { TRPCClientError } from '@trpc/client';
import { observable } from '@trpc/server/observable';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { usePendingWorkspace } from '@/client/data/pending-workspace';
import { trpc } from '@/client/data/trpc';
import type { CreatedWorkspace } from '@/client/data/workspace-cache-helpers';
import { getProjectWorkspaceCacheReconciler } from '@/client/data/workspace-cache-reconciler';
import {
  getCachedWorkspaceDetails,
  setProjectWorkspaceList,
} from '@/client/data/workspace-queries';
import { createOptimisticWorkspaceSummary } from '@/client/lib/workspace-summary';
import { waitForReact } from '@/test-utils/react-act';
import { unsafeCoerce } from '@/test-utils/unsafe-coerce';
import { makeCompleteWorkspaceSnapshotEntry } from '@/test-utils/workspace-snapshot';
import { useCreateWorkspace } from './use-create-workspace';
import type { ProjectWorkspaceList } from './workspace-create-cache';

const projectId = 'project-1';
const input = { type: 'MANUAL' as const, projectId, name: 'Fix the bug', ratchetEnabled: false };
const created = unsafeCoerce<CreatedWorkspace>({
  id: 'real-id',
  projectId,
  name: 'Fix the bug',
  status: 'NEW',
  createdAt: new Date('2026-12-01'),
  ratchetEnabled: false,
  creationMetadata: null,
});

let container: HTMLDivElement;
let root: Root;
let queryClient: QueryClient;
let requests: string[];
let response: Promise<CreatedWorkspace>;
let respond: { resolve: (value: CreatedWorkspace) => void; reject: (error: Error) => void };
let create: ((value: typeof input, meta: string) => void) | undefined;

type Options = Parameters<typeof useCreateWorkspace<string>>[0];

function Harness({ options }: { options: Options }) {
  create = useCreateWorkspace<string>(options).create;
  return null;
}

function PendingProbe({ id }: { id: string }) {
  return <output>{JSON.stringify(usePendingWorkspace(id) ?? null)}</output>;
}

function row(id: string) {
  return createOptimisticWorkspaceSummary({ id, projectId, name: id, ratchetEnabled: false });
}

function list() {
  return queryClient.getQueryData<ProjectWorkspaceList>(
    getProjectWorkspaceCacheReconciler(queryClient, projectId).queryKey
  );
}

const ids = () => list()?.workspaces.map((workspace) => workspace.id);

function render(children: React.ReactNode) {
  const client = trpc.createClient({
    links: [
      () =>
        ({ op }) =>
          observable((observer) => {
            requests.push(op.path);
            if (op.path !== 'workspace.create') {
              observer.error(new TRPCClientError(`Unexpected ${op.path}`));
              return;
            }
            response.then(
              (data) => {
                observer.next({ result: { data } });
                observer.complete();
              },
              (error: unknown) =>
                observer.error(
                  error instanceof TRPCClientError ? error : new TRPCClientError(String(error))
                )
            );
          }),
    ],
  });
  return act(() =>
    root.render(
      <trpc.Provider client={client} queryClient={queryClient}>
        <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
      </trpc.Provider>
    )
  );
}

async function launch(options: Options) {
  await render(<Harness options={options} />);
  await act(() => create?.(input, 'meta-1'));
  await waitForReact(() => expect(requests).toContain('workspace.create'));
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  requests = [];
  create = undefined;
  response = new Promise((resolve, reject) => {
    respond = { resolve, reject };
  });
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  setProjectWorkspaceList(queryClient, projectId, () => ({
    workspaces: [row('existing')],
    reviewCount: 3,
  }));
});

afterEach(async () => {
  await act(() => root.unmount());
  queryClient.clear();
  container.remove();
  vi.unstubAllGlobals();
});

it('shows and announces an optimistic launch before the request is sent', async () => {
  const sentWhenAnnounced: boolean[] = [];
  const onLaunching = vi.fn((_id: string) =>
    sentWhenAnnounced.push(requests.includes('workspace.create'))
  );
  await launch({ optimistic: true, onLaunching });

  expect(onLaunching).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(/^optimistic-/));
  expect(sentWhenAnnounced).toEqual([false]);
  const optimisticId = onLaunching.mock.calls[0]![0];
  expect(ids()).toEqual([optimisticId, 'existing']);
  expect(list()?.workspaces[0]).toMatchObject({ name: 'Fix the bug', ratchetEnabled: false });
  expect(list()?.reviewCount).toBe(3);
  await render(<PendingProbe id={optimisticId} />);
  expect(JSON.parse(container.textContent ?? '')).toEqual({
    status: 'creating',
    name: 'Fix the bug',
  });
});

it('replaces the optimistic row, seeds detail and reports the workspace after the caller unmounts', async () => {
  const onLaunching = vi.fn();
  const onCreated = vi.fn();
  await launch({ optimistic: true, onLaunching, onCreated });
  const optimisticId = onLaunching.mock.calls[0]![0];
  // A snapshot delta for another workspace lands while the request runs.
  setProjectWorkspaceList(queryClient, projectId, (current) =>
    current ? { ...current, workspaces: [...current.workspaces, row('live')] } : current
  );
  // Navigating to the pending route unmounts the composer.
  await act(() => root.render(null));

  await act(() => respond.resolve(created));
  await waitForReact(() => expect(onCreated).toHaveBeenCalledExactlyOnceWith(created, 'meta-1'));
  expect(ids()).toEqual(['real-id', 'existing', 'live']);
  expect(list()?.reviewCount).toBe(3);
  expect(
    queryClient.getQueryState(getProjectWorkspaceCacheReconciler(queryClient, projectId).queryKey)
      ?.isInvalidated
  ).toBe(true);
  expect(getCachedWorkspaceDetails(queryClient)).toEqual([
    expect.objectContaining({ id: 'real-id', agentSessions: [], terminalSessions: [] }),
  ]);
  await render(<PendingProbe id={optimisticId} />);
  expect(JSON.parse(container.textContent ?? '')).toEqual({
    status: 'created',
    workspaceId: 'real-id',
    name: 'Fix the bug',
  });
});

it('drops the optimistic row as soon as a snapshot delivers the workspace', async () => {
  const onLaunching = vi.fn();
  const onCreated = vi.fn();
  await launch({ optimistic: true, onLaunching, onCreated });
  const optimisticId = onLaunching.mock.calls[0]![0];
  expect(ids()).toEqual([optimisticId, 'existing']);

  // The server publishes the new workspace before the create response arrives.
  const owner = getProjectWorkspaceCacheReconciler(queryClient, projectId);
  const connection = owner.beginConnection();
  await act(() => {
    owner.apply(connection, {
      type: 'snapshot_changed',
      workspaceId: 'real-id',
      entry: makeCompleteWorkspaceSnapshotEntry({
        workspaceId: 'real-id',
        projectId,
        name: 'Fix the bug',
      }),
    });
  });
  expect(onCreated).not.toHaveBeenCalled();
  expect(ids()).toEqual(['existing', 'real-id']);

  await act(() => respond.resolve(created));
  await waitForReact(() => expect(onCreated).toHaveBeenCalledExactlyOnceWith(created, 'meta-1'));
  expect(ids()).toEqual(['real-id', 'existing']);
});

it('drops only the optimistic row on failure and reports it after the caller unmounts', async () => {
  const onLaunching = vi.fn();
  const onCreated = vi.fn();
  const onFailed = vi.fn();
  await launch({ optimistic: true, onLaunching, onCreated, onFailed });
  const optimisticId = onLaunching.mock.calls[0]![0];
  // Restoring the list from before the request would also revert this delta.
  setProjectWorkspaceList(queryClient, projectId, (current) =>
    current ? { ...current, workspaces: [...current.workspaces, row('live')] } : current
  );
  await act(() => root.render(null));

  await act(() => respond.reject(new TRPCClientError('Git is unavailable')));
  await waitForReact(() =>
    expect(onFailed).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ message: 'Git is unavailable' }),
      'meta-1'
    )
  );
  expect(onCreated).not.toHaveBeenCalled();
  expect(ids()).toEqual(['existing', 'live']);
  expect(list()?.reviewCount).toBe(3);
  expect(getCachedWorkspaceDetails(queryClient)).toEqual([]);
  await render(<PendingProbe id={optimisticId} />);
  expect(JSON.parse(container.textContent ?? '')).toEqual({
    status: 'failed',
    message: "Couldn't create workspace. Git is unavailable",
  });
});

it('leaves the list to the refetch when the launch is not optimistic', async () => {
  const onCreated = vi.fn();
  const before = list();
  await launch({ onCreated });
  expect(list()).toBe(before);

  await act(() => respond.resolve(created));
  await waitForReact(() => expect(onCreated).toHaveBeenCalledExactlyOnceWith(created, 'meta-1'));
  expect(list()).toBe(before);
  expect(
    queryClient.getQueryState(getProjectWorkspaceCacheReconciler(queryClient, projectId).queryKey)
      ?.isInvalidated
  ).toBe(true);
  expect(getCachedWorkspaceDetails(queryClient)).toEqual([
    expect.objectContaining({ id: 'real-id' }),
  ]);
});
