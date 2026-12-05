import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useLatestRef } from '@/client/hooks/use-stable-callback';
import { subscribeToSubagentChanges } from '@/client/lib/subagent-events';
import { getSubagentIconIndices } from '@/client/lib/subagent-icon-indices';
import { createTrailingRefresh } from '@/client/lib/trailing-refresh';
import { getSubagentThreadId } from '@/shared/acp-protocol/subagents';
import { isProvenAtLeastAsFresh } from './subagent-freshness';
import type { SubagentSelection } from './types';
import { useSubagentList } from './use-subagent-list';

export function useLiveSubagentSelection(selection: SubagentSelection): SubagentSelection {
  return useLiveSubagent(selection).selection;
}

/**
 * A stored selection refreshed from its session's subagent list once the list
 * proves at least as fresh, and the child's icon index. The result keeps its
 * identity while neither changes.
 */
export function useLiveSubagent(selection: SubagentSelection): {
  selection: SubagentSelection;
  iconIndex: number;
} {
  const query = useSubagentList(selection.parentSessionId, true);
  const mountDataUpdatedAt = useRef(query.dataUpdatedAt);
  const [successfulRefetchDataUpdatedAt, setSuccessfulRefetchDataUpdatedAt] = useState(0);

  const pages = query.data?.pages;
  const subagents = useMemo(
    () => pages?.filter((page) => page.supported).flatMap((page) => page.subagents) ?? [],
    [pages]
  );
  const candidate = subagents.find(
    (candidate) =>
      candidate.id === selection.subagent.id ||
      (candidate.generation !== undefined &&
        candidate.id === getSubagentThreadId(selection.subagent.id))
  );
  // Keep persisted generation tab identities stable for the panel's tab lookup.
  const refreshed = useMemo(
    () =>
      candidate && candidate.id !== selection.subagent.id
        ? { ...candidate, id: selection.subagent.id }
        : candidate,
    [candidate, selection.subagent.id]
  );
  const iconIndex =
    getSubagentIconIndices(candidate ? subagents : [...subagents, selection.subagent]).get(
      candidate?.id ?? selection.subagent.id
    ) ?? 0;
  const candidateWasCachedAtMount = useRef(refreshed !== undefined);
  const querySnapshot = useLatestRef({
    dataUpdatedAt: query.dataUpdatedAt,
    loadedPageCount: pages?.length ?? 0,
  });
  const automaticRefetchSnapshot = useRef<{
    dataUpdatedAt: number;
    loadedPageCount: number;
  } | null>(null);

  const refetch = useCallback(async () => {
    const before = querySnapshot.current;
    const result = await query.refetch();
    const resultPageCount = result.data?.pages.length ?? 0;
    // The query cache is shared, so a next-page fetch can advance dataUpdatedAt
    // without refreshing a candidate that was already cached.
    if (
      result.isSuccess &&
      result.dataUpdatedAt > before.dataUpdatedAt &&
      resultPageCount === before.loadedPageCount
    ) {
      setSuccessfulRefetchDataUpdatedAt((current) => Math.max(current, result.dataUpdatedAt));
    }
  }, [query.refetch]);

  // Refetches this hook did not start: the mount refetch of a cached list and
  // invalidations from other readers of the same session.
  useEffect(() => {
    if (query.isRefetching) {
      automaticRefetchSnapshot.current ??= querySnapshot.current;
      return;
    }
    const before = automaticRefetchSnapshot.current;
    if (before === null) {
      return;
    }
    automaticRefetchSnapshot.current = null;
    const current = querySnapshot.current;
    if (
      query.isSuccess &&
      current.dataUpdatedAt > before.dataUpdatedAt &&
      current.loadedPageCount === before.loadedPageCount
    ) {
      setSuccessfulRefetchDataUpdatedAt((timestamp) => Math.max(timestamp, current.dataUpdatedAt));
    }
  }, [query.isRefetching, query.isSuccess]);

  // A mount refetch joins a next-page fetch another reader already started, so
  // the loaded pages stay as they were; refetch them once that fetch settles.
  const pendingMountRefetch = useRef<boolean | null>(null);
  pendingMountRefetch.current ??= query.isFetchingNextPage;
  useEffect(() => {
    if (pendingMountRefetch.current && !query.isFetching) {
      pendingMountRefetch.current = false;
      void refetch();
    }
  }, [query.isFetching, refetch]);

  useEffect(() => {
    // Change bursts run one refetch at a time plus one trailing refetch.
    const refreshOnChange = createTrailingRefresh(refetch);
    const unsubscribe = subscribeToSubagentChanges((detail) => {
      if (
        detail.sessionId === selection.parentSessionId &&
        getSubagentThreadId(detail.subagentId) === getSubagentThreadId(selection.subagent.id)
      ) {
        refreshOnChange.trigger();
      }
    });
    return () => {
      unsubscribe();
      refreshOnChange.dispose();
    };
  }, [refetch, selection.parentSessionId, selection.subagent.id]);

  const hasSuccessfulPostMountFetch = candidateWasCachedAtMount.current
    ? successfulRefetchDataUpdatedAt > mountDataUpdatedAt.current
    : query.isFetchedAfterMount && query.dataUpdatedAt > mountDataUpdatedAt.current;
  const fresh =
    refreshed !== undefined &&
    isProvenAtLeastAsFresh(selection.subagent, refreshed, hasSuccessfulPostMountFetch);

  return useMemo(
    () => ({
      selection: fresh && refreshed ? { ...selection, subagent: refreshed } : selection,
      iconIndex,
    }),
    [fresh, refreshed, selection, iconIndex]
  );
}
