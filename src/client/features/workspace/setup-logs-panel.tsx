import { PanelHeader } from '@/client/components/panel-header';
import { StatusDot } from '@/client/components/status-indicators';
import { useFollowOutput } from '@/client/hooks/use-follow-output';
import { POLL_INTERVAL_MS } from '@/client/lib/query-options';
import { trpc } from '@/client/lib/trpc';
import { cn } from '@/lib/utils';
import { countWorkspacesAhead } from '@/shared/workspace-init-queue-copy';

interface SetupLogsPanelProps {
  workspaceId: string;
  className?: string;
}

function waitingText(queuePosition: number): string {
  const ahead =
    queuePosition === 0
      ? 'This workspace is next.'
      : `${countWorkspacesAhead(queuePosition)} ahead of this one.`;
  return `Waiting for another workspace to finish setting up. ${ahead}`;
}

type InitStatusSummary =
  | { status?: string; initQueuePosition?: number | null; initPending?: boolean }
  | undefined;

const SETTLED_STATUSES = new Set(['READY', 'FAILED', 'ARCHIVING', 'ARCHIVED']);

/**
 * Poll while setup runs, or while an initialization is queued or running even if
 * the status is settled: a READY retry leaves the queue before it turns PROVISIONING.
 */
function initStatusRefetchInterval(data: InitStatusSummary): number | false {
  if (data?.initPending || data?.initQueuePosition != null) {
    return POLL_INTERVAL_MS.progress;
  }
  return data?.status && SETTLED_STATUSES.has(data.status) ? false : POLL_INTERVAL_MS.progress;
}

/** The banner above the log, or null; a queue position wins over the lifecycle status. */
function statusBanner(
  status: string | undefined,
  waiting: boolean
): { label: string; tone: 'neutral' | 'working' | 'danger' } | null {
  if (waiting) {
    return { label: 'Waiting for a setup slot', tone: 'neutral' };
  }
  if (status === 'PROVISIONING') {
    return { label: 'Running…', tone: 'working' };
  }
  if (status === 'FAILED') {
    return { label: 'Failed', tone: 'danger' };
  }
  return null;
}

export function SetupLogsPanel({ workspaceId, className }: SetupLogsPanelProps) {
  const followOutputRef = useFollowOutput();

  const { data: initStatus } = trpc.workspace.getInitStatus.useQuery(
    { id: workspaceId },
    {
      refetchInterval: (query) => initStatusRefetchInterval(query.state.data),
    }
  );

  const output = initStatus?.initOutput ?? '';
  const status = initStatus?.status;
  // A retry can wait while already PROVISIONING or READY; the position says so.
  const queuePosition = initStatus?.initQueuePosition ?? null;
  const banner = statusBanner(status, queuePosition !== null);
  // Archive drops the setup log, keeping only the end of a failed setup's log.
  const archived = status === 'ARCHIVED';
  const emptyText = archived
    ? 'Setup logs are not kept for archived workspaces.'
    : queuePosition !== null
      ? waitingText(queuePosition)
      : 'No setup logs yet.';

  return (
    <div className={cn('h-full bg-background flex flex-col', className)}>
      {archived && output && (
        <PanelHeader
          variant="toolbar"
          description="Archived workspaces keep only the end of a failed setup log."
        />
      )}
      {banner && (
        <PanelHeader
          variant="toolbar"
          icon={<StatusDot tone={banner.tone} size="xs" />}
          description={`Startup script: ${banner.label}`}
        />
      )}
      <div
        ref={followOutputRef}
        className="flex-1 overflow-y-auto overflow-x-auto scroll-smooth font-mono text-xs p-4 bg-background text-foreground"
      >
        <pre className="whitespace-pre-wrap break-words">{output || emptyText}</pre>
      </div>
    </div>
  );
}
