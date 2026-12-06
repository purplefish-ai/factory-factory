import { POLL_INTERVAL_MS, QUERY_RETRY } from './query-options';
import { trpc } from './trpc';

/**
 * Delivery status of the audit log, read by the app-wide banner and the Audit log
 * section. It is read once, and polled only while the response says the log is on,
 * so a user who never enables it costs one read per page load.
 */
export function useToolAuditStatus() {
  return trpc.toolAudit.getStatus.useQuery(undefined, {
    retry: QUERY_RETRY.nextPoll,
    refetchInterval: (query) => (query.state.data?.enabled ? POLL_INTERVAL_MS.localStatus : false),
  });
}
