import type { ReactNode } from 'react';
import { useLocation, useParams } from 'react-router';
import { z } from 'zod';
import { ConfirmDialog } from '@/client/components/confirm-dialog';
import { Loading } from '@/client/components/loading';
import { PageSectionTitle } from '@/client/components/page-shell';
import { StatusCallout } from '@/client/components/status-callout';
import {
  getAgentRouteKind,
  getProjectEventsPath,
  type AgentKind,
} from '@/client/lib/project-navigation';
import { Button } from '@/components/ui/button';
import { AgentDetail } from './agent-detail';
import { AgentForm } from './agent-form';
import { AgentRunHistoryQuery } from './agent-run-history';
import { AgentsDashboardShell } from './agents-dashboard-shell';
import { EventAgentCreate } from './event-agent-create';
import { EventAgentSelection } from './event-agent-selection';
import { EventRunDetail } from './event-run-history';
import { ProjectEvents } from './project-events';
import { SlackReactionCreate } from './slack-reaction-create';
import type { AgentProject } from './types';
import { useAgentsController } from './use-agents-controller';

const editorRevealState = z.object({
  revealAgentEditor: z.boolean().optional(),
  createAgent: z.boolean().optional(),
});

type Controller = ReturnType<typeof useAgentsController>;
type EventCreationRenderer = (onCancel: () => void) => ReactNode;
function RequestError({
  children,
  retry,
  label,
}: {
  children: ReactNode;
  retry: () => void;
  label: string;
}) {
  return (
    <StatusCallout
      tone="danger"
      role="alert"
      action={
        <Button variant="outline" size="sm" onClick={retry}>
          {label}
        </Button>
      }
    >
      {children}
    </StatusCallout>
  );
}
function AgentRequestError({
  task,
  refresh = false,
}: {
  task: Controller['task'];
  refresh?: boolean;
}) {
  if (!task.error) {
    return null;
  }
  return (
    <RequestError
      label="Retry automation"
      retry={() => {
        void task.refetch();
      }}
    >
      {task.error.data?.code === 'NOT_FOUND'
        ? 'Automation not found. This automation is no longer available.'
        : `Couldn't ${refresh ? 'refresh' : 'load'} automation: ${task.error.message}`}
    </RequestError>
  );
}
function AgentSelectionContent({
  controller,
  renderEventCreation,
}: {
  controller: Controller;
  renderEventCreation: EventCreationRenderer;
}) {
  const { id, project, mode } = controller;
  if (controller.wrongOwner) {
    return (
      <StatusCallout tone="danger" role="alert">
        Automation not found in this project.
      </StatusCallout>
    );
  }
  if (mode === 'create-event') {
    return (
      <EventAgentCreate>{renderEventCreation(() => controller.setMode('detail'))}</EventAgentCreate>
    );
  }
  if (mode === 'create-slack-reaction') {
    return (
      <SlackReactionCreate
        projectId={project.id}
        onCancel={() => controller.setMode('detail')}
        onCreated={controller.slackReactionCreated}
      />
    );
  }
  if (mode === 'create' && project) {
    return (
      <>
        <PageSectionTitle>Create automation</PageSectionTitle>
        <AgentForm
          key={`create-${project.id}`}
          onSave={controller.save}
          onCancel={() => controller.setMode('detail')}
        />
      </>
    );
  }
  if (!id && mode === 'detail') {
    if (controller.list.error || controller.events.error) {
      return <p className="text-sm">Select an available automation or retry the failed list.</p>;
    }
    if (controller.list.isLoading || controller.events.isLoading) {
      return <Loading size="compact" message="Loading automations…" />;
    }
  }
  if (controller.kind === 'event') {
    return <EventAgentSelection controller={controller} />;
  }
  return <ScheduledAgentSelection controller={controller} />;
}
function ScheduledAgentSelection({ controller }: { controller: Controller }) {
  const { id, task, project, mode } = controller;
  // Keep mounted editors and their drafts during background query failures.
  if (mode === 'edit' && task.data) {
    return (
      <>
        <PageSectionTitle>Edit automation</PageSectionTitle>
        <AgentRequestError task={task} refresh />
        <AgentForm
          key={`edit-${project.id}:scheduled:${task.data.id}`}
          initialValues={task.data}
          onSave={controller.save}
          onCancel={() => controller.setMode('detail')}
        />
      </>
    );
  }
  if (id && task.error && (!task.data || task.error.data?.code === 'NOT_FOUND')) {
    return <AgentRequestError task={task} />;
  }
  if (id && task.isLoading) {
    return <Loading size="compact" message="Loading automation…" />;
  }
  if (task.data && project) {
    return (
      <>
        <AgentRequestError task={task} refresh />
        <AgentDetail
          agent={task.data}
          onEdit={() => controller.setMode('edit')}
          onToggle={controller.toggle}
          onDelete={controller.openDelete}
          pending={controller.pending}
          toggling={controller.pendingAction === 'toggle'}
          error={controller.actionError}
        >
          <AgentRunHistoryQuery periodicTaskId={task.data.id} projectSlug={project.slug} />
        </AgentDetail>
      </>
    );
  }
  return (
    <div className="py-12 text-center">
      <PageSectionTitle>Automate recurring work</PageSectionTitle>
      <p className="mt-2 text-sm text-muted-foreground">
        Create an automation with instructions and a schedule.
      </p>
    </div>
  );
}
function AgentsPageSession({
  project: routeProject,
  kind,
  renderEventCreation,
  revealEditorOnMount,
}: {
  project: AgentProject;
  revealEditorOnMount: boolean;
  kind: AgentKind;
  renderEventCreation: EventCreationRenderer;
}) {
  const controller = useAgentsController(routeProject, kind);
  const { id, list, project, mode, pendingAction, actionError } = controller;
  return (
    <>
      <AgentsDashboardShell
        eventsPath={getProjectEventsPath(project.slug)}
        projectSlug={project.slug}
        revealEditorOnMount={revealEditorOnMount}
        agents={
          list.data || controller.events.data
            ? [
                ...(list.data ?? []),
                ...(controller.events.data?.pages.flatMap((page) =>
                  page.items.map((item) => ({ ...item, kind: 'event' as const }))
                ) ?? []),
              ]
            : undefined
        }
        selectedKind={kind}
        continuation={
          controller.events.hasNextPage ? (
            <Button
              variant="outline"
              size="sm"
              pending={controller.events.isFetchingNextPage}
              onClick={() => void controller.events.fetchNextPage()}
            >
              Load more event-triggered automations
            </Button>
          ) : undefined
        }
        selectedAgentId={mode.startsWith('create') ? undefined : id}
        isLoading={list.isLoading || controller.events.isLoading}
        error={
          [
            list.error ? `Couldn't load scheduled automations. ${list.error.message}` : '',
            controller.events.error
              ? `Couldn't load event-triggered automations. ${controller.events.error.message}`
              : '',
          ]
            .filter(Boolean)
            .join(' ') || undefined
        }
        onRetry={() => {
          void list.refetch();
          void controller.events.refetch();
        }}
        onCreate={controller.startCreate}
        createDisabled={controller.createDisabled}
        onAgentSelect={controller.selectAgent}
      >
        <AgentSelectionContent controller={controller} renderEventCreation={renderEventCreation} />
      </AgentsDashboardShell>
      <ConfirmDialog
        open={controller.deleteOpen}
        onOpenChange={controller.setDeleteOpen}
        title="Delete automation?"
        description={`The automation definition and run history will be permanently deleted. Generated workspaces and chats are kept. This cannot be undone.${actionError ? ` ${actionError}` : ''}`}
        confirmText="Delete"
        pendingText="Deleting…"
        variant="destructive"
        onConfirm={controller.deleteAgent}
        isPending={pendingAction === 'delete'}
      />
    </>
  );
}

/** Navigation creates a fresh editing session; polling keeps the existing draft. */
export function AgentsPage({
  project,
  renderEventCreation,
}: {
  project: AgentProject;
  renderEventCreation: EventCreationRenderer;
}) {
  const location = useLocation();
  const { id } = useParams();
  const search = new URLSearchParams(location.search);
  const kind = getAgentRouteKind(location.search);
  const revealState = editorRevealState.safeParse(location.state);
  const revealEditor =
    revealState.success &&
    (revealState.data.revealAgentEditor === true || revealState.data.createAgent === true);
  if (!kind) {
    return (
      <div className="p-6">
        <StatusCallout tone="danger" role="alert">
          Invalid automation kind. Use a single scheduled or event selection.
        </StatusCallout>
      </div>
    );
  }
  // A project event and a pinned run are independent reads. Neither needs
  // the dashboard controller's default selection or its editor lifecycle.
  if (!id && search.get('view') === 'events') {
    return <ProjectEvents key={project.id} projectId={project.id} projectSlug={project.slug} />;
  }
  const runId = search.get('runId');
  if (kind === 'event' && id && runId) {
    return (
      <EventRunDetail
        projectId={project.id}
        projectSlug={project.slug}
        agentId={id}
        runId={runId}
      />
    );
  }
  return (
    <AgentsPageSession
      key={`${project.id}:${kind}:${location.key}`}
      revealEditorOnMount={revealEditor}
      project={project}
      kind={kind}
      renderEventCreation={renderEventCreation}
    />
  );
}
