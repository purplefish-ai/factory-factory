import { STALE_TIME_MS } from '@/client/data/query-options';
import { trpc } from '@/client/data/trpc';

/**
 * The only reader of `session.listQuickActions`; `factory/query-owner` keeps
 * other files on it. The catalog ships with the server in
 * `prompts/quick-actions/`, so the composer's quick actions menu and the
 * header's Create PR action share one read that stays fresh until invalidated.
 */
export function useQuickActions() {
  return trpc.session.listQuickActions.useQuery(undefined, {
    staleTime: STALE_TIME_MS.untilInvalidated,
  });
}
