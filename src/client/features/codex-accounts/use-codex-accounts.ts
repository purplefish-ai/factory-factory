import { QUERY_RETRY, STALE_TIME_MS } from '@/client/data/query-options';
import { trpc } from '@/client/data/trpc';

/**
 * The only reader of `codexAccounts.list`; `factory/query-owner` keeps other
 * files on this hook. Listing observes every account's sign-in, models and
 * usage, so all readers share one stale time and a failure is not retried
 * automatically; readers retry from their UI or the next mount.
 */
export function useCodexAccounts({ enabled = true }: { enabled?: boolean } = {}) {
  return trpc.codexAccounts.list.useQuery(undefined, {
    enabled,
    staleTime: STALE_TIME_MS.background,
    retry: QUERY_RETRY.costlyRead,
  });
}
