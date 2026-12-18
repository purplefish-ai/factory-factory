import {
  type InfiniteData,
  infiniteQueryOptions,
  type QueryClient,
  useInfiniteQuery,
  useQueryClient,
} from '@tanstack/react-query';
import { isTRPCClientError } from '@trpc/client';
import { useCallback, useEffect, useMemo } from 'react';
import { type AppRouter, trpc } from '@/client/data/trpc';
import type { SubagentReadResult } from '@/shared/acp-protocol/subagents';

type Selection = { sessionId: string; subagentId: string };
type Page = { cursor: string; revision?: string; index: number } | null;
type Read = (cursor: string | null, signal: AbortSignal) => Promise<SubagentReadResult>;
class HistoryChanged extends Error {}

export function transcriptQueryOptions(client: QueryClient, input: Selection, read: Read) {
  const queryKey = ['subagent-transcript', input];
  // TanStack refreshes from page zero and only publishes the rebuilt chain
  // once complete. Pass its new head revision down that chain, never trusting
  // a cursor alone (late edits can leave every cursor intact).
  return infiniteQueryOptions({
    queryKey,
    initialPageParam: null as Page,
    getNextPageParam: (last: SubagentReadResult, pages): Page | undefined =>
      last.nextCursor == null
        ? undefined
        : { cursor: last.nextCursor, revision: pages[0]?.historyRevision, index: pages.length },
    queryFn: async ({ pageParam, signal }) => {
      if (pageParam?.revision) {
        const cached = client.getQueryData<InfiniteData<SubagentReadResult, Page>>(queryKey);
        const page = cached?.pages[pageParam.index];
        if (
          page?.historyRevision === pageParam.revision &&
          cached?.pageParams[pageParam.index]?.cursor === pageParam.cursor
        ) {
          return page;
        }
      }
      const result = await read(pageParam?.cursor ?? null, signal).catch((error: unknown) => {
        // A retained cursor may have expired while the view was idle.
        if (
          pageParam &&
          isTRPCClientError<AppRouter>(error) &&
          error.data?.code === 'BAD_REQUEST'
        ) {
          throw new HistoryChanged(error.message, { cause: error });
        }
        throw error;
      });
      if (pageParam && pageParam.revision !== result.historyRevision) {
        throw new HistoryChanged('Transcript changed while reading history. Refresh to retry.');
      }
      return result;
    },
    retry: (failures, error) => !(error instanceof HistoryChanged) && failures < 1,
  });
}

export function useSubagentTranscriptQuery({ sessionId, subagentId }: Selection) {
  const client = useQueryClient();
  const { client: rpc } = trpc.useUtils();
  const options = useMemo(
    () =>
      transcriptQueryOptions(client, { sessionId, subagentId }, (cursor, signal) =>
        rpc.session.readSubagentTranscript.query(
          { sessionId, subagentId, cursor, limit: 10 },
          { signal }
        )
      ),
    [client, rpc, sessionId, subagentId]
  );
  const query = useInfiniteQuery(options);
  const { refetch, fetchNextPage } = query;
  const scope = useMemo(() => ({ active: true, queryKey: options.queryKey }), [options]);
  useEffect(() => {
    scope.active = true;
    return () => {
      scope.active = false;
    };
  }, [scope]);

  // Let an in-flight load finish before processing a change notification,
  // or vice versa. The observer can switch children while we wait.
  const run = useCallback(
    async (older: boolean) => {
      // Several callers can wake up from the same fetch. Recheck after each
      // wait so the next caller sees the request started by the first.
      while (scope.active) {
        const current = client.getQueryCache().find({ queryKey: scope.queryKey });
        if (!current?.promise || current.state.fetchStatus === 'idle') {
          break;
        }
        await current.promise.catch(() => undefined);
      }
      if (!scope.active) {
        return;
      }
      const result = await (older
        ? fetchNextPage({ cancelRefetch: false })
        : refetch({ cancelRefetch: false }));
      if (scope.active && result.error instanceof HistoryChanged) {
        await refetch({ cancelRefetch: false });
      }
    },
    [client, scope, refetch, fetchNextPage]
  );
  return {
    ...query,
    refetch: useCallback(() => run(false), [run]),
    fetchNextPage: useCallback(() => run(true), [run]),
  };
}
