import { toast } from 'sonner';
import { Loading } from '@/client/components/loading';
import { QueryErrorState } from '@/client/components/query-error-state';
import { POLL_INTERVAL_MS } from '@/client/data/query-options';
import { trpc } from '@/client/data/trpc';
import { runInBackground } from '@/client/lib/background-task';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent } from '@/components/ui/card';
import { ApiUsageSection } from './api-usage-section';
import { AppInfoSection } from './app-info-section';
import { ArchivedBranchCleanupSection } from './archived-branch-cleanup-section';
import { DataBackupSection } from './data-backup-section';
import {
  type ProcessesData,
  ProcessesSection,
  ProcessesSectionSkeleton,
} from './processes-section';
import { ServerLogsSection } from './server-logs-section';
import { useStopSession } from './use-stop-session';
import { WorktreeCleanupSection } from './worktree-cleanup-section';

function SectionQueryError(props: React.ComponentProps<typeof QueryErrorState>) {
  return (
    <Card>
      <CardContent className="p-0">
        <QueryErrorState {...props} />
      </CardContent>
    </Card>
  );
}

function ActiveProcesses({ processes }: { processes: ProcessesData | undefined }) {
  const { data: maxSessions } = trpc.session.getMaxSessionsPerWorkspace.useQuery();
  const { stop, isStopping } = useStopSession();
  return (
    <ProcessesSection
      processes={processes}
      maxSessions={maxSessions}
      isStopping={isStopping}
      onStop={stop}
    />
  );
}

export function SystemSettingsSection() {
  const statsQuery = trpc.admin.getSystemStats.useQuery(undefined, {
    refetchInterval: POLL_INTERVAL_MS.localStatus,
  });
  const { data: stats, refetch } = statsQuery;

  const processesQuery = trpc.admin.getActiveProcesses.useQuery(undefined, {
    refetchInterval: POLL_INTERVAL_MS.localStatus,
  });
  const { data: processes } = processesQuery;

  const resetApiStats = trpc.admin.resetApiUsageStats.useMutation({
    onSuccess: () => {
      runInBackground(refetch());
    },
    onError: (error) => {
      toast.error("Couldn't reset API usage stats.", { description: error.message });
    },
  });

  return (
    <>
      {!(stats || statsQuery.error) ? (
        <Loading size="compact" message="Loading API usage…" />
      ) : statsQuery.error && !stats ? (
        <SectionQueryError
          title="Couldn't load API usage"
          error={statsQuery.error}
          onRetry={() => void refetch()}
          isRetrying={statsQuery.isFetching}
        />
      ) : (
        <ApiUsageSection
          apiUsage={stats?.apiUsage}
          onReset={() => resetApiStats.mutateAsync()}
          isResetting={resetApiStats.isPending}
        />
      )}

      {!(processes || processesQuery.error) ? (
        <ProcessesSectionSkeleton />
      ) : processesQuery.error && !processes ? (
        <SectionQueryError
          title="Couldn't load active processes"
          error={processesQuery.error}
          onRetry={() => void processesQuery.refetch()}
          isRetrying={processesQuery.isFetching}
        />
      ) : (
        <ActiveProcesses processes={processes} />
      )}

      {stats && (
        <Card className="bg-muted/50">
          <CardContent className="py-4">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
              <span className="font-medium">Environment:</span>
              <Badge variant="outline">{stats.environment}</Badge>
            </div>
          </CardContent>
        </Card>
      )}

      <AppInfoSection />
      <DataBackupSection />
      <WorktreeCleanupSection />
      <ArchivedBranchCleanupSection />
      <ServerLogsSection />
    </>
  );
}
