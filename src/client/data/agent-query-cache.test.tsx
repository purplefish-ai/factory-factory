// @vitest-environment jsdom
import {
  QueryClient,
  QueryClientProvider,
  QueryObserver,
  type QueryKey,
} from '@tanstack/react-query';
import { getQueryKey } from '@trpc/react-query';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createStoryTrpcClient } from '@/client/testing/storybook-trpc';
import {
  invalidateAgentProjectQueries,
  invalidateAllAutomationQueries,
  invalidateAutomationActivationQueries,
  invalidateDeletedAutomationQueries,
  invalidateEventHistoryQueries,
  invalidateRunRecoveryQueries,
} from './agent-query-cache';
import { trpc } from './trpc';

type Utils = ReturnType<typeof trpc.useUtils>;

/** One cached read per procedure and owner, labelled for readable assertions. */
const cached: Record<string, QueryKey> = {
  'periodicTask.list p': getQueryKey(trpc.periodicTask.list, { projectId: 'p' }, 'query'),
  'periodicTask.list other': getQueryKey(trpc.periodicTask.list, { projectId: 'other' }, 'query'),
  'periodicTask.navigationSummary p': getQueryKey(
    trpc.periodicTask.navigationSummary,
    { projectId: 'p' },
    'query'
  ),
  'periodicTask.navigationSummary other': getQueryKey(
    trpc.periodicTask.navigationSummary,
    { projectId: 'other' },
    'query'
  ),
  // The automations page reads its list as keyset pages.
  'automation.list p': getQueryKey(trpc.automation.list, { projectId: 'p' }, 'infinite'),
  'automation.list other': getQueryKey(trpc.automation.list, { projectId: 'other' }, 'infinite'),
  'automation.navigationSummary p': getQueryKey(
    trpc.automation.navigationSummary,
    { projectId: 'p' },
    'query'
  ),
  'automation.navigationSummary other': getQueryKey(
    trpc.automation.navigationSummary,
    { projectId: 'other' },
    'query'
  ),
  'automation.get p/a': getQueryKey(
    trpc.automation.get,
    { projectId: 'p', agentId: 'a', retainedCursor: 'cursor' },
    'query'
  ),
  'automation.get p/b': getQueryKey(trpc.automation.get, { projectId: 'p', agentId: 'b' }, 'query'),
  'automation.runs p/a': getQueryKey(
    trpc.automation.runs,
    { projectId: 'p', agentId: 'a' },
    'infinite'
  ),
  'automation.runs p/b': getQueryKey(
    trpc.automation.runs,
    { projectId: 'p', agentId: 'b' },
    'infinite'
  ),
  'automation.evaluations p/a': getQueryKey(
    trpc.automation.evaluations,
    { projectId: 'p', agentId: 'a' },
    'infinite'
  ),
  'automation.evaluations p/b': getQueryKey(
    trpc.automation.evaluations,
    { projectId: 'p', agentId: 'b' },
    'infinite'
  ),
  'automation.workspaceOrigin p': getQueryKey(
    trpc.automation.workspaceOrigin,
    { projectId: 'p', workspaceId: 'w' },
    'query'
  ),
  'automation.workspaceOrigin other': getQueryKey(
    trpc.automation.workspaceOrigin,
    { projectId: 'other', workspaceId: 'w' },
    'query'
  ),
};

let container: HTMLDivElement;
let root: Root;
let queryClient: QueryClient;
let utils: Utils;

function Probe() {
  utils = trpc.useUtils();
  return null;
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  for (const key of Object.values(cached)) {
    queryClient.setQueryData(key, { seeded: true });
  }
  container = document.createElement('div');
  root = createRoot(container);
  act(() =>
    root.render(
      <trpc.Provider client={createStoryTrpcClient()} queryClient={queryClient}>
        <QueryClientProvider client={queryClient}>
          <Probe />
        </QueryClientProvider>
      </trpc.Provider>
    )
  );
});

afterEach(() => {
  act(() => root.unmount());
  queryClient.clear();
  vi.unstubAllGlobals();
});

function invalidated() {
  return Object.entries(cached)
    .filter(([, key]) => queryClient.getQueryState(key)?.isInvalidated)
    .map(([label]) => label);
}

const activation = [
  'automation.list p',
  'automation.navigationSummary p',
  'automation.get p/a',
  'automation.runs p/a',
  'automation.evaluations p/a',
  'automation.workspaceOrigin p',
];

describe('agent query invalidation scopes', () => {
  it("refreshes only the completed mutation's project lists after a create", async () => {
    await invalidateAgentProjectQueries(utils, 'p');
    expect(invalidated()).toEqual([
      'periodicTask.list p',
      'periodicTask.navigationSummary p',
      'automation.list p',
      'automation.navigationSummary p',
    ]);
  });

  it('refreshes one automation, its rail entry, its history and its workspace origins after Enable or Pause', async () => {
    await invalidateAutomationActivationQueries(utils, 'p', 'a');
    expect(invalidated()).toEqual(activation);
  });

  it('refreshes the same reads as Enable and Pause after a run recovery', async () => {
    await invalidateRunRecoveryQueries(utils, 'p', 'a');
    expect(invalidated()).toEqual(activation);
  });

  it("refreshes one automation's history pages and its project's workspace origins", async () => {
    await invalidateEventHistoryQueries(utils, 'p', 'a');
    expect(invalidated()).toEqual([
      'automation.runs p/a',
      'automation.evaluations p/a',
      'automation.workspaceOrigin p',
    ]);
  });

  it('refreshes every event automation read in every project after a source reset', async () => {
    await invalidateAllAutomationQueries(utils);
    expect(invalidated()).toEqual(
      Object.keys(cached).filter((label) => label.startsWith('automation.'))
    );
  });
});

describe('invalidateDeletedAutomationQueries', () => {
  it("marks the deleted automation's own reads stale without refetching them", async () => {
    const fetched: string[] = [];
    const observed = [
      'automation.list p',
      'automation.get p/a',
      'automation.runs p/a',
      'automation.workspaceOrigin p',
    ];
    const unsubscribes = observed.map((label) =>
      new QueryObserver(queryClient, {
        queryKey: cached[label] as QueryKey,
        queryFn: () => {
          fetched.push(label);
          return { refetched: true };
        },
        staleTime: Number.POSITIVE_INFINITY,
      }).subscribe(() => undefined)
    );
    try {
      await invalidateDeletedAutomationQueries(utils, queryClient, 'p', 'a');
      // The observed list and origin refetch, which clears their stale mark.
      expect(fetched.sort()).toEqual(['automation.list p', 'automation.workspaceOrigin p']);
      expect(invalidated()).toEqual([
        'automation.navigationSummary p',
        'automation.get p/a',
        'automation.runs p/a',
        'automation.evaluations p/a',
      ]);
    } finally {
      for (const unsubscribe of unsubscribes) {
        unsubscribe();
      }
    }
  });
});

it("drops all project event pages and only the deleted automation's run details", async () => {
  const keys = (projectId: string) => [
    getQueryKey(trpc.automation.listEvents, { projectId, provider: 'SLACK' }, 'infinite'),
    getQueryKey(trpc.automation.listEvents, { projectId, repositoryId: 'repo' }, 'infinite'),
    getQueryKey(trpc.automation.eventDetail, { projectId, eventId: 'e' }, 'infinite'),
    getQueryKey(trpc.automation.eventDetail, { projectId, eventId: 'e2' }, 'infinite'),
    getQueryKey(trpc.automation.runDetail, { projectId, agentId: 'a', runId: 'r' }, 'query'),
  ];
  const retained = [
    ...keys('other'),
    getQueryKey(trpc.automation.runDetail, { projectId: 'p', agentId: 'b', runId: 'r2' }, 'query'),
  ];
  for (const key of [...keys('p'), ...retained]) {
    queryClient.setQueryData(key, { seeded: true });
  }
  await invalidateDeletedAutomationQueries(utils, queryClient, 'p', 'a');
  for (const key of keys('p')) {
    expect(queryClient.getQueryData(key)).toBeUndefined();
  }
  for (const key of retained) {
    expect(queryClient.getQueryData(key)).toEqual({ seeded: true });
  }
});
