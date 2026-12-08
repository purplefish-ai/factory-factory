import { QUERY_RETRY, STALE_TIME_MS } from '@/client/data/query-options';
import { trpc } from '@/client/data/trpc';

export function useClaudeAccounts({ enabled = true }: { enabled?: boolean } = {}) {
  return trpc.claudeAccounts.list.useQuery(undefined, {
    enabled,
    staleTime: STALE_TIME_MS.background,
    retry: QUERY_RETRY.costlyRead,
  });
}
