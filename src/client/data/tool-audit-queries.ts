import { POLL_INTERVAL_MS, QUERY_RETRY } from './query-options';
import { trpc } from './trpc';

/**
 * How often to read the status again: often while the log is on, slowly after a
 * failed read, and never while it is off, so a user who never enables it costs one
 * read per page load.
 */
export function toolAuditStatusInterval(state: {
  data?: { enabled: boolean };
  status: string;
}): number | false {
  if (state.data?.enabled) {
    return POLL_INTERVAL_MS.localStatus;
  }
  return state.status === 'error' ? POLL_INTERVAL_MS.background : false;
}

/**
 * Delivery status of the audit log, read by the app-wide banner and the Audit log
 * section. It is read once, and polled only while the response says the log is on,
 * so a user who never enables it costs one read per page load.
 */
export function useToolAuditStatus() {
  return trpc.toolAudit.getStatus.useQuery(undefined, {
    retry: QUERY_RETRY.nextPoll,
    // Polled while the log is on, and slowly after a failed read, so a status that was
    // unreachable at load or since is found again instead of staying blank or stale.
    refetchInterval: (query) => toolAuditStatusInterval(query.state),
  });
}
