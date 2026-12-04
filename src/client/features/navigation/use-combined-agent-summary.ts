import { useState } from 'react';
import { POLL_INTERVAL_MS } from '@/client/data/query-options';
import { trpc } from '@/client/data/trpc';
import type { AgentsSummary } from './navigation-context';

/**
 * A refresh failure preserves one complete snapshot, never a partial fresh sum.
 * No stream pushes these counts. This device's own changes invalidate them
 * (`agent-query-cache.ts`), so the poll only catches runs that fail and
 * automations changed elsewhere, which nobody waits on: the slow tier suffices.
 */
export function useCombinedAgentSummary(projectId: string | undefined): AgentsSummary | undefined {
  const scheduled = trpc.periodicTask.navigationSummary.useQuery(
    { projectId: projectId ?? '' },
    { enabled: !!projectId, refetchInterval: POLL_INTERVAL_MS.background }
  );
  const event = trpc.automation.navigationSummary.useQuery(
    { projectId: projectId ?? '' },
    { enabled: !!projectId, refetchInterval: POLL_INTERVAL_MS.background }
  );
  // The last complete sum per project, adjusted while rendering. A summary
  // keeps its identity while its counts are unchanged, so a poll that finds
  // nothing new does not re-render the navigation.
  const [summaries, setSummaries] = useState<ReadonlyMap<string, AgentsSummary>>(() => new Map());
  if (
    projectId &&
    scheduled.isSuccess &&
    event.isSuccess &&
    !scheduled.isFetching &&
    !event.isFetching
  ) {
    const totalCount = scheduled.data.totalCount + event.data.totalCount;
    const failedCount = scheduled.data.failedCount + event.data.failedCount;
    const current = summaries.get(projectId);
    if (
      !(
        current &&
        Object.is(current.totalCount, totalCount) &&
        Object.is(current.failedCount, failedCount)
      )
    ) {
      setSummaries(new Map(summaries).set(projectId, { totalCount, failedCount }));
    }
  }
  return projectId ? summaries.get(projectId) : undefined;
}
