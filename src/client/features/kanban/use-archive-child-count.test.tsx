// @vitest-environment jsdom

import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import type { WorkspaceSummary } from '@/shared/workspace-summary';
import { type ArchiveChildCount, useArchiveChildCount } from './use-archive-child-count';

interface QueryState {
  data?: unknown[];
  isError: boolean;
  isFetching: boolean;
}

const query = vi.hoisted(() => ({
  state: { isError: false, isFetching: false } as QueryState,
  enabled: [] as boolean[],
  refetch: vi.fn(),
}));

vi.mock('@/client/lib/trpc', () => ({
  trpc: {
    workspace: {
      listChildren: {
        useQuery: (_input: unknown, options: { enabled: boolean }) => {
          query.enabled.push(options.enabled);
          return { ...query.state, refetch: query.refetch };
        },
      },
    },
  },
}));

let result: ArchiveChildCount | undefined;

type CreationSource = WorkspaceSummary<Date>['creationSource'];

function Probe({
  creationSource,
  confirming,
}: {
  creationSource: CreationSource;
  confirming: boolean;
}) {
  result = useArchiveChildCount({ id: 'parent', creationSource }, confirming);
  return null;
}

function read(state: QueryState, confirming = true, creationSource: CreationSource = 'MANUAL') {
  query.state = state;
  query.enabled = [];
  const root = createRoot(document.createElement('div'));
  flushSync(() => root.render(<Probe creationSource={creationSource} confirming={confirming} />));
  flushSync(() => root.unmount());
  return { ...result!, enabled: query.enabled.at(-1) };
}

afterEach(() => {
  vi.clearAllMocks();
  result = undefined;
});

it('counts nothing and fetches nothing until the confirmation opens', () => {
  expect(read({ isError: false, isFetching: false }, false)).toMatchObject({
    activeChildCount: 0,
    childCountStatus: 'ready',
    enabled: false,
  });
});

it('never fetches for a child workspace', () => {
  expect(read({ isError: false, isFetching: false }, true, 'CHILD_WORKSPACE')).toMatchObject({
    childCountStatus: 'ready',
    enabled: false,
  });
});

it('is loading until the children arrive, then counts them', () => {
  expect(read({ isError: false, isFetching: true })).toMatchObject({
    activeChildCount: 0,
    childCountStatus: 'loading',
    enabled: true,
  });
  expect(read({ data: [{}, {}], isError: false, isFetching: false })).toMatchObject({
    activeChildCount: 2,
    childCountStatus: 'ready',
  });
});

it('reports a failure, retries it, and shows loading while the retry runs', () => {
  const failed = read({ isError: true, isFetching: false });
  expect(failed.childCountStatus).toBe('error');
  failed.retryChildCount();
  expect(query.refetch).toHaveBeenCalledOnce();
  expect(read({ isError: true, isFetching: true }).childCountStatus).toBe('loading');
});
