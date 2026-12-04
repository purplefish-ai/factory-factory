import { useEffect } from 'react';
import { trpc } from '@/client/data/trpc';
import { getNextSubagentPageParam, getSubagentListError } from './subagent-pagination';

const PAGE_SIZE = 100;

/**
 * The only reader of `session.listSubagents`; `factory/query-owner` keeps
 * other files on this hook. Every reader shares one key and one policy:
 *
 * - It refetches on every mount (`refetchOnMount: 'always'`). Change events
 *   reach only mounted readers, so a cached list can miss changes made while
 *   nothing showed it.
 * - It loads every page. Icon indices follow creation order across the whole
 *   session, and a restored selection may sit on a later page. Loading stops
 *   at an error or a repeated cursor until a retry or refetch succeeds.
 */
export function useSubagentList(sessionId: string | null, enabled: boolean) {
  const query = trpc.session.listSubagents.useInfiniteQuery(
    { sessionId: sessionId ?? '', cursor: null, limit: PAGE_SIZE },
    {
      enabled,
      refetchOnMount: 'always',
      getNextPageParam: getNextSubagentPageParam,
    }
  );
  const { fetchNextPage, hasNextPage, isFetching } = query;
  const pageCount = query.data?.pages.length ?? 0;
  const stopped = Boolean(getSubagentListError(query));
  useEffect(() => {
    if (enabled && pageCount > 0 && hasNextPage && !isFetching && !stopped) {
      void fetchNextPage();
    }
  }, [enabled, pageCount, hasNextPage, isFetching, stopped, fetchNextPage]);
  return query;
}
