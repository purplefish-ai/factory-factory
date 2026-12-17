import { QueryErrorState } from '@/client/components/query-error-state';
import { POLL_INTERVAL_MS } from '@/client/data/query-options';
import { trpc } from '@/client/data/trpc';
import { Card, CardContent } from '@/components/ui/card';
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
  const processesQuery = trpc.admin.getActiveProcesses.useQuery(undefined, {
    refetchInterval: POLL_INTERVAL_MS.localStatus,
  });
  const { data: processes } = processesQuery;

  return (
    <>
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

      <AppInfoSection />
      <DataBackupSection />
      <WorktreeCleanupSection />
      <ArchivedBranchCleanupSection />
      <ServerLogsSection />
    </>
  );
}
