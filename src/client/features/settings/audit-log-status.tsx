import { CopyCommandButton } from '@/client/components/copy-command-button';
import { StatusCallout } from '@/client/components/status-callout';
import { isToolAuditUnhealthy } from '@/client/lib/tool-audit-status';
import type { ToolAuditStatus } from '@/shared/tool-audit';

function formatAge(seconds: number | null): string {
  if (seconds === null) {
    return 'none waiting';
  }
  if (seconds < 90) {
    return `${seconds}s`;
  }
  return seconds < 5400 ? `${Math.round(seconds / 60)} min` : `${Math.round(seconds / 3600)} h`;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) {
    return `${bytes} B`;
  }
  return bytes < 1024 * 1024
    ? `${(bytes / 1024).toFixed(1)} KB`
    : `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function Fact({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex justify-between gap-4 text-sm">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="text-right font-mono text-xs break-all">{value}</dd>
    </div>
  );
}

/** The status block of the Audit log section. */
export function AuditLogStatus({ status }: { status: ToolAuditStatus }) {
  if (!status.enabled) {
    return (
      <p className="text-sm text-muted-foreground">The audit log is off. Nothing is recorded.</p>
    );
  }
  return (
    <div className="space-y-3" data-testid="audit-log-status" data-code={status.code}>
      {isToolAuditUnhealthy(status) && status.message ? (
        <StatusCallout
          tone="warning"
          role="status"
          action={status.fixCommand ? <CopyCommandButton command={status.fixCommand} /> : undefined}
        >
          {status.message}
        </StatusCallout>
      ) : (
        <p className="text-sm">
          {status.code === 'starting' ? 'Checking the AWS login…' : 'Delivering to the bucket.'}
        </p>
      )}
      <dl className="space-y-1">
        <Fact
          label="Signed in as"
          value={status.identity ? status.identity.arn : 'not known yet'}
        />
        <Fact label="AWS account" value={status.identity?.account ?? 'not known yet'} />
        <Fact label="Last delivered" value={status.lastSuccessAt ?? 'never'} />
        <Fact label="Waiting in memory" value={String(status.queuedRecords)} />
        <Fact label="Waiting on disk" value={formatBytes(status.spooledBytes)} />
        <Fact label="Oldest waiting" value={formatAge(status.oldestUnsentAgeSec)} />
        <Fact label="Dropped" value={String(status.droppedRecords)} />
        {status.lastError ? <Fact label="Last error" value={status.lastError} /> : null}
      </dl>
    </div>
  );
}
