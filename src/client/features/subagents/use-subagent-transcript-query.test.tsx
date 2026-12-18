// @vitest-environment jsdom
import { InfiniteQueryObserver, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { TRPCClientError } from '@trpc/client';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import type { SubagentReadResult } from '@/shared/acp-protocol/subagents';
import {
  transcriptQueryOptions,
  useSubagentTranscriptQuery,
} from './use-subagent-transcript-query';

const input = { sessionId: 'parent', subagentId: 'child' };
const client = new QueryClient();
afterEach(() => client.clear());

function page(cursor: string | null, historyRevision?: string): SubagentReadResult {
  const n = Number(cursor ?? 10);
  return {
    projectionBoundary: 'turn',
    historyRevision,
    updates: [{ sessionUpdate: 'user_message_chunk', content: { type: 'text', text: String(n) } }],
    nextCursor: n > 1 ? String(n - 1) : null,
  };
}

async function load(depth: number, revision?: string) {
  const read = vi.fn(async (cursor: string | null) => page(cursor, revision));
  const observer = new InfiniteQueryObserver(client, transcriptQueryOptions(client, input, read));
  await observer.refetch({ throwOnError: true });
  for (let i = 1; i < depth; i++) {
    await observer.fetchNextPage({ throwOnError: true });
  }
  read.mockClear();
  return { observer, read };
}

it.each([1, 5, 10])('reads only the changed head with %i pages loaded', async (depth) => {
  const { observer, read } = await load(depth, 'stable');
  const prior = observer.getCurrentResult().data;
  read.mockResolvedValueOnce({ ...page(null, 'stable'), updates: [] });
  const { data } = await observer.refetch({ throwOnError: true });
  expect(read).toHaveBeenCalledTimes(1);
  expect(data?.pages[0]?.updates).toEqual([]);
  expect(data?.pages).toHaveLength(depth);
  expect(data?.pageParams).toBe(prior?.pageParams);
  for (let i = 1; i < depth; i++) {
    expect(data?.pages[i]).toBe(prior?.pages[i]);
  }
});

it.each([undefined, 'previous'])(
  'reloads a complete chain without matching proof (%s)',
  async (revision) => {
    const { observer, read } = await load(5, revision);
    const next = revision ? 'replacement' : undefined;
    read.mockImplementation(async (cursor) => page(cursor, next));
    const { data } = await observer.refetch({ throwOnError: true });
    const cursors = [null, '9', '8', '7', '6'];
    expect(read.mock.calls.map(([cursor]) => cursor)).toEqual(cursors);
    expect(data?.pages).toEqual(cursors.map((cursor) => page(cursor, next)));
  }
);

it('uses the new boundary and publishes no partial chain when history changes mid-read', async () => {
  const { observer, read } = await load(3, 'original');
  const prior = observer.getCurrentResult().data;
  read
    .mockResolvedValueOnce({ ...page(null, 'original'), nextCursor: '5' })
    .mockResolvedValueOnce(page('5', 'replacement'));
  const result = await observer.refetch();
  expect(read.mock.calls.map(([cursor]) => cursor)).toEqual([null, '5']);
  expect(result.error?.message).toContain('Transcript changed');
  expect(result.data).toBe(prior);
});

const rpc = vi.hoisted(() => ({ session: { readSubagentTranscript: { query: vi.fn() } } }));
vi.mock('@/client/data/trpc', () => ({ trpc: { useUtils: () => ({ client: rpc }) } }));
it('waits for pagination before refreshing and drops queued changes on selection switch', async () => {
  let query!: ReturnType<typeof useSubagentTranscriptQuery>;
  function Harness({ child }: { child: string }) {
    query = useSubagentTranscriptQuery({ ...input, subagentId: child });
    return null;
  }
  const root = createRoot(document.createElement('div'));
  const select = (child: string) =>
    flushSync(() =>
      root.render(
        <QueryClientProvider client={client}>
          <Harness child={child} />
        </QueryClientProvider>
      )
    );
  const read = rpc.session.readSubagentTranscript.query;
  read.mockImplementation(async ({ cursor }: { cursor: string | null }) => page(cursor, 'stable'));
  try {
    const initial = Promise.withResolvers<SubagentReadResult>();
    read.mockReturnValueOnce(initial.promise);
    select('one');
    // Both operations are waiting on the same initial request.
    const refresh = query.refetch();
    const paginate = query.fetchNextPage();
    expect(read).toHaveBeenCalledTimes(1);
    initial.resolve(page(null, 'stable'));
    await Promise.all([refresh, paginate]);
    expect(read.mock.calls.map(([request]) => request.cursor)).toEqual([null, null, '9']);
    await vi.waitFor(() => expect(query.data?.pages).toHaveLength(2));
    read.mockClear();
    const older = Promise.withResolvers<SubagentReadResult>();
    read.mockReturnValueOnce(older.promise);
    const loading = query.fetchNextPage();
    const refreshing = query.refetch();
    expect(read).toHaveBeenCalledTimes(1);
    older.resolve(page('8', 'stable'));
    await Promise.all([loading, refreshing]);
    expect(read.mock.calls.map(([request]) => request.cursor)).toEqual(['8', null]);
    read.mockRejectedValueOnce(
      Object.assign(new TRPCClientError('Expired cursor'), { data: { code: 'BAD_REQUEST' } })
    );
    await query.fetchNextPage();
    expect(read.mock.calls.slice(-2).map(([request]) => request.cursor)).toEqual(['7', null]);
    read.mockClear();
    const delayed = Promise.withResolvers<SubagentReadResult>();
    read.mockReturnValueOnce(delayed.promise);
    const stale = query.fetchNextPage();
    const queued = query.refetch();
    select('two');
    delayed.resolve(page('7', 'stable'));
    await Promise.all([stale, queued]);
    await vi.waitFor(() => expect(query.data?.pages).toHaveLength(1));
    expect(read.mock.calls.map(([request]) => request.subagentId)).toEqual(['one', 'two']);
  } finally {
    root.unmount();
  }
});
