// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { projectSnapshotToWorkspace } from '@/client/data/snapshot-to-workspace';
import { settle } from '@/test-utils/react-act';
import { makeWorkspaceSnapshotEntry as entry } from '@/test-utils/workspace-snapshot';
import { useProjectWorkspaceQueries } from './use-project-workspace-query';

const listForProject = vi.hoisted(() => vi.fn());
// The real proxy still builds query keys; only the transport is replaced.
vi.mock('@/client/data/trpc', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/client/data/trpc')>();
  const client = { workspace: { listForProject: { query: listForProject } } };
  return {
    ...actual,
    trpc: new Proxy(actual.trpc, {
      get: (target, key, receiver) =>
        key === 'useUtils' ? () => ({ client }) : Reflect.get(target, key, receiver),
    }),
  };
});

function Probe({ projectIds, enabled }: { projectIds: string[]; enabled: boolean }) {
  const results = useProjectWorkspaceQueries(projectIds, { enabled, staleTime: 10_000 });
  return (
    <ul>
      {results.map((result, index) => (
        <li key={projectIds[index]}>{result.data?.workspaces.map(({ name }) => name).join()}</li>
      ))}
    </ul>
  );
}

let queryClient: QueryClient;
let container: HTMLDivElement;
let root: Root;

async function render(enabled: boolean) {
  await act(async () => {
    root.render(
      <QueryClientProvider client={queryClient}>
        <Probe projectIds={['p1', 'p2']} enabled={enabled} />
      </QueryClientProvider>
    );
  });
  await settle();
}

const rows = () => [...container.querySelectorAll('li')].map((item) => item.textContent);

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  listForProject.mockReset();
  listForProject.mockImplementation(({ projectId }: { projectId: string }) =>
    Promise.resolve({
      workspaces: [
        projectSnapshotToWorkspace(
          entry({ workspaceId: `${projectId}-ws`, name: `${projectId} work` })
        ),
      ],
      reviewCount: 0,
    })
  );
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  container = document.createElement('div');
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  queryClient.clear();
  vi.unstubAllGlobals();
});

describe('useProjectWorkspaceQueries', () => {
  it('fetches nothing until enabled, then each project’s list once', async () => {
    await render(false);
    expect(listForProject).not.toHaveBeenCalled();
    expect(rows()).toEqual(['', '']);

    await render(true);
    expect(listForProject.mock.calls.map(([input]) => input)).toEqual([
      { projectId: 'p1' },
      { projectId: 'p2' },
    ]);
    expect(rows()).toEqual(['p1 work', 'p2 work']);
  });

  it('observes every list with the given stale time', async () => {
    await render(true);
    const staleTimes = queryClient
      .getQueryCache()
      .findAll()
      .map((query) => query.observers.map((observer) => observer.options.staleTime));
    expect(staleTimes).toEqual([[10_000], [10_000]]);
  });
});
