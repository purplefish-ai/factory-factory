import { RobotIcon } from '@phosphor-icons/react/dist/csr/Robot';
import { Link } from 'react-router';
import { Loading } from '@/client/components/loading';
import { PanelHeader } from '@/client/components/panel-header';
import { QueryErrorState, QueryRefreshError } from '@/client/components/query-error-state';
import { isNotFoundError } from '@/client/components/query-state';
import { Timestamp } from '@/client/components/timestamp';
import { POLL_INTERVAL_MS } from '@/client/data/query-options';
import { trpc } from '@/client/data/trpc';
import { AgentRunHistoryQuery, describeAgentSchedule } from '@/client/features/agents';
import { getProjectAgentPath, getProjectSectionPath } from '@/client/lib/project-navigation';
import { Badge } from '@/components/ui/badge';

interface PeriodicTaskPanelProps {
  periodicTaskId: string;
  projectId?: string;
}

type AgentReadError = { message: string; data?: { code: string } | null };

/** NOT_FOUND gets friendly copy in place of the server message. */
function agentReadError(error: AgentReadError, refresh = false) {
  if (isNotFoundError(error)) {
    return {
      title: 'Automation not found',
      error: { message: 'Its existing workspaces remain available.' },
    };
  }
  return { title: `Couldn't ${refresh ? 'refresh' : 'load'} automation`, error };
}

function managementPath(slug: string | undefined, id?: string): string {
  if (!slug) {
    return id ? `/agents/${encodeURIComponent(id)}` : '/agents';
  }
  return id ? getProjectAgentPath(slug, id) : getProjectSectionPath(slug, 'agents');
}

function ProjectLookupState({
  error,
  retry,
  isRetrying,
}: {
  error: { message: string } | null;
  retry: () => void;
  isRetrying: boolean;
}) {
  if (!error) {
    return <Loading size="compact" message="Loading automation project…" />;
  }
  return (
    <QueryErrorState
      title="Couldn't load automation project"
      error={error}
      onRetry={retry}
      isRetrying={isRetrying}
      className="p-2"
    />
  );
}

type RetryableQuery<TError> = { error: TError | null; isFetching: boolean; refetch: () => unknown };

function MissingAgentState({
  task,
  ownerSlug,
  hasKnownOwner,
  owner,
}: {
  task: RetryableQuery<AgentReadError>;
  ownerSlug?: string;
  hasKnownOwner: boolean;
  owner: RetryableQuery<{ message: string }>;
}) {
  return (
    <div className="space-y-3 p-4 text-sm">
      {task.error ? (
        <>
          <QueryErrorState
            {...agentReadError(task.error)}
            onRetry={() => void task.refetch()}
            isRetrying={task.isFetching}
            className="p-2"
          />
          {ownerSlug || !hasKnownOwner ? (
            <Link to={managementPath(ownerSlug)} className="block text-primary underline">
              Manage automations
            </Link>
          ) : (
            <ProjectLookupState
              error={owner.error}
              retry={() => void owner.refetch()}
              isRetrying={owner.isFetching}
            />
          )}
        </>
      ) : (
        <Loading size="compact" message="Loading automation…" />
      )}
    </div>
  );
}

export function PeriodicTaskPanel({ periodicTaskId, projectId }: PeriodicTaskPanelProps) {
  const task = trpc.periodicTask.get.useQuery(
    { id: periodicTaskId },
    { refetchInterval: POLL_INTERVAL_MS.activity }
  );
  const ownerProjectId = task.data?.projectId ?? projectId;
  const project = trpc.project.getById.useQuery(
    { id: ownerProjectId ?? '' },
    { enabled: !!ownerProjectId }
  );

  if (!task.data) {
    return (
      <MissingAgentState
        task={task}
        ownerSlug={project.data?.slug}
        hasKnownOwner={!!ownerProjectId}
        owner={project}
      />
    );
  }

  const agent = task.data;
  return (
    <div className="h-full overflow-y-auto">
      {task.error ? (
        <QueryRefreshError
          {...agentReadError(task.error, true)}
          onRetry={() => void task.refetch()}
          isRetrying={task.isFetching}
        />
      ) : null}
      <PanelHeader
        icon={<RobotIcon />}
        title={agent.name}
        meta={<Badge variant="secondary">{agent.isEnabled ? 'Active' : 'Paused'}</Badge>}
        description={describeAgentSchedule(agent)}
      >
        <p className="whitespace-pre-wrap break-words text-xs text-muted-foreground">
          {agent.prompt}
        </p>
        <div className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground">
          {agent.lastRunAt && (
            <span>
              Last run: <Timestamp value={agent.lastRunAt} format="datetime" />
            </span>
          )}
          {agent.isEnabled && (
            <span>
              Next run: <Timestamp value={agent.nextRunAt} format="datetime" />
            </span>
          )}
        </div>
        <Link
          to={managementPath(project.data?.slug, periodicTaskId)}
          className="inline-block text-xs text-primary underline underline-offset-4"
        >
          Manage automation
        </Link>
      </PanelHeader>
      <div className="p-3">
        {project.error && project.data ? (
          <QueryRefreshError
            title="Couldn't refresh automation project"
            error={project.error}
            onRetry={() => void project.refetch()}
            isRetrying={project.isFetching}
            className="mb-3 rounded-md border"
          />
        ) : null}
        {project.error && !project.data ? (
          <ProjectLookupState
            error={project.error}
            retry={() => {
              void project.refetch();
            }}
            isRetrying={project.isFetching}
          />
        ) : null}
        {project.data ? (
          <AgentRunHistoryQuery periodicTaskId={periodicTaskId} projectSlug={project.data.slug} />
        ) : !project.error ? (
          <Loading size="compact" message="Loading automation project…" />
        ) : null}
      </div>
    </div>
  );
}
