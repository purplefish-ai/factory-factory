import { Link } from 'react-router';
import { CopyCommandButton } from '@/client/components/copy-command-button';
import { StatusCallout } from '@/client/components/status-callout';
import { useToolAuditStatus } from '@/client/data/tool-audit-queries';
import { isToolAuditUnhealthy } from '@/client/lib/tool-audit-status';
import { Button } from '@/components/ui/button';
import type { ToolAuditStatus } from '@/shared/tool-audit';

/**
 * An audit that silently stops is the failure compliance cares about, so this is
 * app-wide and cannot be dismissed. It shows only while the log is on and delivery
 * is unhealthy. The status is read once at load and polled only while the log is on.
 */
export function ToolAuditBannerContent({
  status,
  stale = false,
}: {
  status: ToolAuditStatus;
  /** The last read failed, so `status` may be out of date. */
  stale?: boolean;
}) {
  if (stale && status.enabled && !isToolAuditUnhealthy(status)) {
    return (
      <StatusCallout
        tone="warning"
        variant="strip"
        size="sm"
        role="status"
        data-testid="tool-audit-banner"
        data-code="stale"
      >
        Audit log: its delivery status could not be refreshed, so it may be failing.
      </StatusCallout>
    );
  }
  if (!(isToolAuditUnhealthy(status) && status.message)) {
    return null;
  }
  const waiting =
    status.queuedRecords > 0 || status.spooledBytes > 0
      ? ' Records are waiting on this computer.'
      : '';
  return (
    <StatusCallout
      tone="warning"
      variant="strip"
      size="sm"
      role="alert"
      data-testid="tool-audit-banner"
      data-code={status.code}
      action={
        <>
          {status.fixCommand ? <CopyCommandButton command={status.fixCommand} /> : null}
          <Button asChild variant="outline" size="xs">
            <Link to="/admin/audit">Audit log settings</Link>
          </Button>
        </>
      }
    >
      Audit log: {status.message}
      {waiting}
    </StatusCallout>
  );
}

export function ToolAuditBanner() {
  const { data, isError } = useToolAuditStatus();
  return data ? <ToolAuditBannerContent status={data} stale={isError} /> : null;
}
