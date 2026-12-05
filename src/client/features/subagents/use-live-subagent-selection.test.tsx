// @vitest-environment jsdom

import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { dispatchSubagentChange } from '@/client/lib/subagent-events';
import type { getNextSubagentPageParam } from './subagent-pagination';
import type { SubagentListResult, SubagentSelection } from './types';
import { useLiveSubagent, useLiveSubagentSelection } from './use-live-subagent-selection';

const mocks = vi.hoisted(() => ({
  fetchNextPage: vi.fn(() => Promise.resolve()),
  listRefetch: vi.fn(() =>
    Promise.resolve({ data: undefined as unknown, dataUpdatedAt: 0, isSuccess: false })
  ),
  listInfiniteQueryResult: {
    data: undefined as { pages: SubagentListResult[]; pageParams: unknown[] } | undefined,
    dataUpdatedAt: 0,
    isFetchedAfterMount: false,
    isFetching: false,
    isFetchingNextPage: false,
    isFetchNextPageError: false,
    isRefetching: false,
    isSuccess: true,
  },
  useListInfiniteQuery: vi.fn(),
}));

vi.mock('@/client/data/trpc', () => ({
  trpc: {
    session: {
      listSubagents: {
        useInfiniteQuery: (
          input: unknown,
          options: { getNextPageParam: typeof getNextSubagentPageParam }
        ) => {
          mocks.useListInfiniteQuery(input, options);
          const data = mocks.listInfiniteQueryResult.data;
          const lastPage = data?.pages.at(-1);
          return {
            ...mocks.listInfiniteQueryResult,
            hasNextPage:
              lastPage && data
                ? options.getNextPageParam(
                    lastPage,
                    data.pages,
                    data.pageParams.at(-1),
                    data.pageParams
                  ) !== undefined
                : false,
            fetchNextPage: mocks.fetchNextPage,
            refetch: mocks.listRefetch,
          };
        },
      },
    },
  },
}));

function selection(overrides: Partial<SubagentSelection['subagent']> = {}): SubagentSelection {
  return {
    parentSessionId: 'session-1',
    parentSessionName: 'Session 1',
    subagent: {
      id: 'child-1',
      name: 'Security review',
      status: 'running',
      createdAt: '2026-08-10T10:00:00.000Z',
      updatedAt: '2026-08-10T10:00:00.000Z',
      completedAt: null,
      latestActivity: 'Checking authentication boundaries',
      resultPreview: null,
      ...overrides,
    },
  };
}

function LiveSelectionProbe({ selected }: { selected: SubagentSelection }) {
  const current = useLiveSubagentSelection(selected);
  return createElement('output', null, JSON.stringify(current));
}

function LiveIconProbe({ selected }: { selected: SubagentSelection }) {
  return createElement('output', null, useLiveSubagent(selected).iconIndex);
}

function LiveResultCapture({
  selected,
  results,
}: {
  selected: SubagentSelection;
  results: ReturnType<typeof useLiveSubagent>[];
}) {
  results.push(useLiveSubagent(selected));
  return null;
}

describe('useLiveSubagentSelection', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', {
      configurable: true,
      writable: true,
      value: true,
    });
    mocks.listInfiniteQueryResult.data = undefined;
    mocks.listInfiniteQueryResult.dataUpdatedAt = 0;
    mocks.listInfiniteQueryResult.isFetchedAfterMount = false;
    mocks.listInfiniteQueryResult.isFetching = false;
    mocks.listInfiniteQueryResult.isFetchingNextPage = false;
    mocks.listInfiniteQueryResult.isFetchNextPageError = false;
    mocks.listInfiniteQueryResult.isRefetching = false;
    mocks.listInfiniteQueryResult.isSuccess = true;
    mocks.fetchNextPage.mockClear();
    mocks.listRefetch.mockReset();
    mocks.listRefetch.mockResolvedValue({
      data: undefined,
      dataUpdatedAt: 0,
      isSuccess: false,
    });
    mocks.useListInfiniteQuery.mockClear();
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    void act(() => root.unmount());
    document.body.innerHTML = '';
    vi.clearAllMocks();
  });

  function setPages(
    pages: Array<{
      supported: true;
      subagents: SubagentSelection['subagent'][];
      nextCursor: string | null;
    }>
  ) {
    mocks.listInfiniteQueryResult.data = {
      pages,
      pageParams: pages.map((_, index) =>
        index === 0 ? null : (pages[index - 1]?.nextCursor ?? null)
      ),
    };
  }

  function renderHookProbe(selected = selection()) {
    void act(() => root.render(createElement(LiveSelectionProbe, { selected })));
  }

  it('stops searching for a restored child when provider cursors cycle', () => {
    setPages([
      { supported: true, subagents: [], nextCursor: 'page-2' },
      { supported: true, subagents: [], nextCursor: 'page-3' },
      { supported: true, subagents: [], nextCursor: 'page-2' },
    ]);
    const stored = selection();
    renderHookProbe(stored);
    expect(mocks.fetchNextPage).not.toHaveBeenCalled();
    expect(JSON.parse(container.textContent ?? '')).toEqual(stored);
  });

  async function dispatchMatchingChange() {
    await act(async () => {
      dispatchSubagentChange({
        sessionId: 'session-1',
        subagentId: 'child-1',
        change: 'completed',
      });
      await Promise.resolve();
    });
  }

  it('returns the authoritative provider summary and refetches only matching invalidations', () => {
    const completed = {
      ...selection().subagent,
      name: 'Completed security review',
      status: 'completed' as const,
      completedAt: '2026-08-10T10:05:00.000Z',
    };
    setPages([{ supported: true, subagents: [completed], nextCursor: null }]);
    renderHookProbe();
    expect(JSON.parse(container.textContent ?? '')).toEqual({
      ...selection(),
      subagent: completed,
    });
    mocks.listRefetch.mockClear();

    void act(() =>
      dispatchSubagentChange({
        sessionId: 'another-session',
        subagentId: 'child-1',
        change: 'completed',
      })
    );
    expect(mocks.listRefetch).not.toHaveBeenCalled();

    void act(() =>
      dispatchSubagentChange({
        sessionId: 'session-1',
        subagentId: 'child-1',
        change: 'completed',
      })
    );
    expect(mocks.listRefetch).toHaveBeenCalledOnce();
  });

  it('does not replace a reopened tab selection with an older cached summary', () => {
    const reopened = selection({
      status: 'completed',
      updatedAt: '2026-08-10T10:05:00.000Z',
      completedAt: '2026-08-10T10:05:00.000Z',
      resultPreview: 'Review complete',
    });
    setPages([
      {
        supported: true,
        subagents: [
          selection({
            status: 'running',
            updatedAt: '2026-08-10T10:01:00.000Z',
            latestActivity: 'Still checking authentication boundaries',
          }).subagent,
        ],
        nextCursor: null,
      },
    ]);

    renderHookProbe(reopened);

    expect(JSON.parse(container.textContent ?? '')).toEqual(reopened);
  });

  it('refreshes a completed selection when the same Codex thread resumes', () => {
    const stored = selection({ status: 'completed', generation: 1 });
    const resumed = { ...stored.subagent, status: 'running' as const, generation: 2 };
    setPages([{ supported: true, subagents: [resumed], nextCursor: null }]);
    renderHookProbe(stored);
    expect(JSON.parse(container.textContent ?? '')).toEqual({ ...stored, subagent: resumed });
  });

  it('refreshes a persisted generation tab from canonical child notifications', async () => {
    const stored = selection({ id: 'child-1:generation:2', status: 'completed' });
    const resumed = {
      ...stored.subagent,
      id: 'child-1',
      generation: 3,
      status: 'running' as const,
    };
    setPages([{ supported: true, subagents: [resumed], nextCursor: null }]);
    renderHookProbe(stored);
    expect(JSON.parse(container.textContent ?? '')).toEqual({
      ...stored,
      subagent: { ...resumed, id: stored.subagent.id },
    });
    mocks.listRefetch.mockClear();
    await dispatchMatchingChange();
    expect(mocks.listRefetch).toHaveBeenCalled();
  });

  it.each([
    {
      storedGeneration: 4,
      candidateGeneration: 3,
      candidateTime: '2026-08-10T10:01:00.000Z',
      accepts: true,
    },
    {
      storedGeneration: 3,
      candidateGeneration: 4,
      candidateTime: '2026-08-10T09:59:00.000Z',
      accepts: false,
    },
  ])(
    'uses timestamps across runtime generation resets: $accepts',
    ({ storedGeneration, candidateGeneration, candidateTime, accepts }) => {
      const stored = selection({
        status: 'completed',
        generation: storedGeneration,
        updatedAt: '2026-08-10T10:00:00.000Z',
      });
      const candidate = {
        ...stored.subagent,
        status: 'running' as const,
        generation: candidateGeneration,
        updatedAt: candidateTime,
      };
      setPages([{ supported: true, subagents: [candidate], nextCursor: null }]);
      renderHookProbe(stored);
      expect(JSON.parse(container.textContent ?? '')).toEqual(
        accepts ? { ...stored, subagent: candidate } : stored
      );
    }
  );

  it('keeps generation-less providers terminal despite a newer running snapshot', () => {
    const stored = selection({ status: 'completed', updatedAt: '2026-08-10T10:00:00.000Z' });
    const candidate = selection({
      status: 'running',
      updatedAt: '2026-08-10T10:01:00.000Z',
    }).subagent;
    setPages([{ supported: true, subagents: [candidate], nextCursor: null }]);
    renderHookProbe(stored);
    expect(JSON.parse(container.textContent ?? '')).toEqual(stored);
  });

  it('does not regress a terminal selection at an equal timestamp', () => {
    const terminal = selection({
      status: 'completed',
      updatedAt: '2026-08-10T10:05:00.000Z',
      completedAt: '2026-08-10T10:05:00.000Z',
    });
    setPages([
      {
        supported: true,
        subagents: [
          selection({
            status: 'running',
            updatedAt: '2026-08-10T10:05:00.000Z',
          }).subagent,
        ],
        nextCursor: null,
      },
    ]);

    renderHookProbe(terminal);

    expect(JSON.parse(container.textContent ?? '')).toEqual(terminal);
  });

  it.each([
    ['an unknown stored timestamp', null, '2026-08-10T10:05:00.000Z'],
    ['an invalid stored timestamp', 'not-a-date', '2026-08-10T10:05:00.000Z'],
    ['an unknown cached timestamp', '2026-08-10T10:00:00.000Z', null],
    ['an invalid cached timestamp', '2026-08-10T10:00:00.000Z', 'not-a-date'],
  ] as const)(
    'keeps the stored selection from initial cache when freshness is unprovable from %s',
    (_case, storedUpdatedAt, cachedUpdatedAt) => {
      const stored = selection({ updatedAt: storedUpdatedAt });
      setPages([
        {
          supported: true,
          subagents: [
            selection({
              status: 'completed',
              updatedAt: cachedUpdatedAt,
              completedAt: '2026-08-10T10:05:00.000Z',
            }).subagent,
          ],
          nextCursor: null,
        },
      ]);

      renderHookProbe(stored);

      expect(JSON.parse(container.textContent ?? '')).toEqual(stored);
    }
  );

  it('accepts a terminal-safe null-timestamp summary after its mount refetch', () => {
    const stored = selection({
      name: 'Restored security review',
      status: 'running',
      updatedAt: null,
    });
    const fetched = selection({
      name: 'Provider-completed security review',
      status: 'completed',
      updatedAt: null,
      completedAt: '2026-08-10T10:05:00.000Z',
    }).subagent;
    setPages([{ supported: true, subagents: [fetched], nextCursor: null }]);
    mocks.listInfiniteQueryResult.dataUpdatedAt = Date.parse('2026-08-10T10:01:00.000Z');
    // A cached list refetches on mount, so the first render is already refetching.
    mocks.listInfiniteQueryResult.isRefetching = true;

    renderHookProbe(stored);
    expect(mocks.useListInfiniteQuery).toHaveBeenCalledWith(
      { sessionId: 'session-1', cursor: null, limit: 100 },
      expect.objectContaining({ enabled: true, refetchOnMount: 'always' })
    );
    expect(JSON.parse(container.textContent ?? '')).toEqual(stored);

    mocks.listInfiniteQueryResult.dataUpdatedAt = Date.parse('2026-08-10T10:05:00.000Z');
    mocks.listInfiniteQueryResult.isFetchedAfterMount = true;
    mocks.listInfiniteQueryResult.isRefetching = false;
    renderHookProbe(stored);

    expect(JSON.parse(container.textContent ?? '')).toEqual({ ...stored, subagent: fetched });
    expect(mocks.listRefetch).not.toHaveBeenCalled();
  });

  it('keeps a cached null-timestamp selection when its mount refetch fails', () => {
    const stored = selection({ status: 'running', updatedAt: null });
    const cached = selection({
      name: 'Cached completed security review',
      status: 'completed',
      updatedAt: null,
    }).subagent;
    setPages([{ supported: true, subagents: [cached], nextCursor: null }]);
    mocks.listInfiniteQueryResult.dataUpdatedAt = Date.parse('2026-08-10T10:01:00.000Z');
    mocks.listInfiniteQueryResult.isRefetching = true;
    renderHookProbe(stored);

    mocks.listInfiniteQueryResult.isRefetching = false;
    mocks.listInfiniteQueryResult.isSuccess = false;
    renderHookProbe(stored);

    expect(JSON.parse(container.textContent ?? '')).toEqual(stored);
  });

  it('keeps the same result while the list and selection are unchanged', () => {
    const results: ReturnType<typeof useLiveSubagent>[] = [];
    const stored = selection({ updatedAt: '2026-08-10T10:00:00.000Z' });
    setPages([
      {
        supported: true,
        subagents: [selection({ updatedAt: '2026-08-10T10:05:00.000Z' }).subagent],
        nextCursor: null,
      },
    ]);

    void act(() => root.render(createElement(LiveResultCapture, { selected: stored, results })));
    void act(() => root.render(createElement(LiveResultCapture, { selected: stored, results })));

    expect(results.length).toBeGreaterThanOrEqual(2);
    expect(results.at(-1)?.selection.subagent.updatedAt).toBe('2026-08-10T10:05:00.000Z');
    expect(new Set(results)).toHaveProperty('size', 1);
  });

  it('keeps a successful null-timestamp summary after a refetch error', async () => {
    const stored = selection({
      name: 'Restored security review',
      status: 'running',
      updatedAt: null,
    });
    const fetched = selection({
      name: 'Provider-completed security review',
      status: 'completed',
      updatedAt: null,
      completedAt: '2026-08-10T10:05:00.000Z',
    }).subagent;
    setPages([{ supported: true, subagents: [fetched], nextCursor: null }]);
    mocks.listInfiniteQueryResult.dataUpdatedAt = Date.parse('2026-08-10T10:01:00.000Z');

    renderHookProbe(stored);
    expect(JSON.parse(container.textContent ?? '')).toEqual(stored);

    mocks.listInfiniteQueryResult.dataUpdatedAt = Date.parse('2026-08-10T10:05:00.000Z');
    mocks.listInfiniteQueryResult.isFetchedAfterMount = true;
    mocks.listRefetch.mockResolvedValueOnce({
      data: mocks.listInfiniteQueryResult.data,
      dataUpdatedAt: mocks.listInfiniteQueryResult.dataUpdatedAt,
      isSuccess: true,
    });
    await dispatchMatchingChange();
    expect(JSON.parse(container.textContent ?? '')).toEqual({ ...stored, subagent: fetched });

    mocks.listInfiniteQueryResult.isSuccess = false;
    renderHookProbe(stored);

    expect(JSON.parse(container.textContent ?? '')).toEqual({ ...stored, subagent: fetched });
  });

  it('keeps a cached null-timestamp selection after another observer loads a page', () => {
    const stored = selection({
      name: 'Restored security review',
      status: 'running',
      updatedAt: null,
    });
    const cached = selection({
      name: 'Cached completed security review',
      status: 'completed',
      updatedAt: null,
      completedAt: '2026-08-10T10:05:00.000Z',
    }).subagent;
    setPages([{ supported: true, subagents: [cached], nextCursor: null }]);
    mocks.listInfiniteQueryResult.dataUpdatedAt = Date.parse('2026-08-10T10:01:00.000Z');

    renderHookProbe(stored);
    expect(JSON.parse(container.textContent ?? '')).toEqual(stored);

    setPages([
      { supported: true, subagents: [cached], nextCursor: 'page-2' },
      {
        supported: true,
        subagents: [selection({ id: 'child-200' }).subagent],
        nextCursor: null,
      },
    ]);
    mocks.listInfiniteQueryResult.dataUpdatedAt = Date.parse('2026-08-10T10:05:00.000Z');
    mocks.listInfiniteQueryResult.isFetchedAfterMount = true;
    renderHookProbe(stored);

    expect(JSON.parse(container.textContent ?? '')).toEqual(stored);
  });

  it('refetches once after a next-page fetch absorbs its mount refetch', async () => {
    const stored = selection({
      name: 'Restored security review',
      status: 'running',
      updatedAt: null,
    });
    const refreshed = selection({
      name: 'Refetched completed security review',
      status: 'completed',
      updatedAt: null,
      completedAt: '2026-08-10T10:05:00.000Z',
    }).subagent;
    setPages([
      { supported: true, subagents: [refreshed], nextCursor: 'page-2' },
      { supported: true, subagents: [], nextCursor: null },
    ]);
    mocks.listInfiniteQueryResult.dataUpdatedAt = Date.parse('2026-08-10T10:01:00.000Z');
    // Another reader is loading page 2, so the mount refetch joins that fetch.
    mocks.listInfiniteQueryResult.isFetching = true;
    mocks.listInfiniteQueryResult.isFetchingNextPage = true;
    renderHookProbe(stored);
    expect(mocks.listRefetch).not.toHaveBeenCalled();

    mocks.listInfiniteQueryResult.dataUpdatedAt = Date.parse('2026-08-10T10:02:00.000Z');
    mocks.listInfiniteQueryResult.isFetchedAfterMount = true;
    mocks.listInfiniteQueryResult.isFetching = false;
    mocks.listInfiniteQueryResult.isFetchingNextPage = false;
    mocks.listRefetch.mockResolvedValueOnce({
      data: mocks.listInfiniteQueryResult.data,
      dataUpdatedAt: Date.parse('2026-08-10T10:05:00.000Z'),
      isSuccess: true,
    });
    // The next page alone proves nothing about the cached first page.
    renderHookProbe(stored);
    expect(mocks.listRefetch).toHaveBeenCalledOnce();
    await act(() => Promise.resolve());

    expect(JSON.parse(container.textContent ?? '')).toEqual({ ...stored, subagent: refreshed });
    renderHookProbe(stored);
    expect(mocks.listRefetch).toHaveBeenCalledOnce();
  });

  it('does not refetch again when its mount refetch ran', () => {
    setPages([{ supported: true, subagents: [selection().subagent], nextCursor: null }]);
    mocks.listInfiniteQueryResult.isFetching = true;
    mocks.listInfiniteQueryResult.isRefetching = true;
    renderHookProbe();
    mocks.listInfiniteQueryResult.isFetching = false;
    mocks.listInfiniteQueryResult.isRefetching = false;
    renderHookProbe();
    expect(mocks.listRefetch).not.toHaveBeenCalled();
  });

  it('accepts a cached null-timestamp selection after an automatic refetch recovers', () => {
    const stored = selection({
      name: 'Restored security review',
      status: 'running',
      updatedAt: null,
    });
    const refreshed = selection({
      name: 'Refetched completed security review',
      status: 'completed',
      updatedAt: null,
      completedAt: '2026-08-10T10:05:00.000Z',
    }).subagent;
    setPages([{ supported: true, subagents: [refreshed], nextCursor: null }]);
    mocks.listInfiniteQueryResult.dataUpdatedAt = Date.parse('2026-08-10T10:01:00.000Z');

    renderHookProbe(stored);
    expect(JSON.parse(container.textContent ?? '')).toEqual(stored);

    mocks.listInfiniteQueryResult.isRefetching = true;
    renderHookProbe(stored);

    mocks.listInfiniteQueryResult.dataUpdatedAt = Date.parse('2026-08-10T10:05:00.000Z');
    mocks.listInfiniteQueryResult.isFetchedAfterMount = true;
    mocks.listInfiniteQueryResult.isRefetching = false;
    renderHookProbe(stored);

    expect(JSON.parse(container.textContent ?? '')).toEqual({ ...stored, subagent: refreshed });
  });

  it('uses the canonical child icon for a restored generation tab', () => {
    const selected = selection({ id: 'child-1:generation:2', status: 'completed' });
    setPages([
      {
        supported: true,
        subagents: [
          selection({ id: 'earlier-child', createdAt: '2026-08-10T09:00:00.000Z' }).subagent,
          selection({ generation: 3 }).subagent,
        ],
        nextCursor: null,
      },
    ]);
    void act(() => root.render(createElement(LiveIconProbe, { selected })));
    expect(container.textContent).toBe('1');
  });

  it('loads remaining summaries after finding the selected agent so earlier agents get their icons', () => {
    const selected = selection();
    const firstPage = {
      supported: true as const,
      subagents: [selected.subagent],
      nextCursor: 'page-2',
    };
    setPages([firstPage]);
    void act(() => root.render(createElement(LiveIconProbe, { selected })));
    expect(mocks.fetchNextPage).toHaveBeenCalledOnce();

    setPages([
      firstPage,
      {
        supported: true,
        subagents: [
          selection({
            id: 'earlier-child',
            createdAt: '2026-08-10T09:00:00.000Z',
          }).subagent,
        ],
        nextCursor: null,
      },
    ]);
    void act(() => root.render(createElement(LiveIconProbe, { selected })));
    expect(container.textContent).toBe('1');
    expect(mocks.fetchNextPage).toHaveBeenCalledOnce();
  });

  it('fetches successive pages until it refreshes a restored later-page child', () => {
    const stored = selection();
    const completed = selection({
      status: 'completed',
      updatedAt: '2026-08-10T10:05:00.000Z',
      completedAt: '2026-08-10T10:05:00.000Z',
      resultPreview: 'Review complete',
    }).subagent;
    const firstPage = {
      supported: true as const,
      subagents: [selection({ id: 'child-100' }).subagent],
      nextCursor: 'page-2',
    };
    const secondPage = {
      supported: true as const,
      subagents: [selection({ id: 'child-200' }).subagent],
      nextCursor: 'page-3',
    };
    setPages([firstPage]);

    renderHookProbe(stored);
    expect(mocks.fetchNextPage).toHaveBeenCalledOnce();

    setPages([firstPage, secondPage]);
    renderHookProbe(stored);
    expect(mocks.fetchNextPage).toHaveBeenCalledTimes(2);

    setPages([
      firstPage,
      secondPage,
      { supported: true, subagents: [completed], nextCursor: null },
    ]);
    mocks.listInfiniteQueryResult.dataUpdatedAt = Date.parse('2026-08-10T10:05:00.000Z');
    mocks.listInfiniteQueryResult.isFetchedAfterMount = true;
    renderHookProbe(stored);

    expect(JSON.parse(container.textContent ?? '')).toEqual({
      ...stored,
      subagent: completed,
    });
  });
});
