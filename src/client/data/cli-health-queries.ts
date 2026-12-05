import { QUERY_RETRY, STALE_TIME_MS } from '@/client/data/query-options';
import { trpc } from '@/client/data/trpc';

/**
 * The only reader of `admin.checkCLIHealth`; `factory/query-owner` keeps other
 * files on it. The app banner, the warning under a provider select and
 * onboarding share one cached check: a check starts the CLIs, so it does not
 * poll, is not retried and is not repeated within the external stale time. Recheck
 * (`useCLIHealthRefresh`) forces a fresh one; `syncGitHubCLIHealth`
 * (`./cli-health-cache.ts`) patches it from the GitHub issues response.
 */
export function useCLIHealth({
  recheckOnReconnect = false,
}: {
  /** Onboarding, where the user is fixing the CLIs, also checks after a reconnect. */
  recheckOnReconnect?: boolean;
} = {}) {
  return trpc.admin.checkCLIHealth.useQuery(
    { forceRefresh: false },
    {
      refetchOnReconnect: recheckOnReconnect,
      retry: QUERY_RETRY.costlyRead,
      staleTime: STALE_TIME_MS.external,
    }
  );
}
