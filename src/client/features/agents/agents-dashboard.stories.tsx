import type { Meta, StoryObj } from '@storybook/react';
import { useState } from 'react';
import { expect, userEvent, within } from 'storybook/test';
import { PageSectionTitle } from '@/client/components/page-shell';
import { Button } from '@/components/ui/button';
import { AgentDetail } from './agent-detail';
import { AgentForm } from './agent-form';
import { AgentRunHistory } from './agent-run-history';
import { AgentsDashboardShell } from './agents-dashboard-shell';
import { EventAgentCreate } from './event-agent-create';
import {
  backendActivate,
  backendEnable,
  backendExpireActivation,
  eventAgentFixture,
  eventSummaryFixture,
} from './event-agent.test-support';
import {
  EventDashboardStory,
  eventStoryAgent,
  type EventStoryState,
} from './event-dashboard-story';
import { SlackReactionCreate } from './slack-reaction-create';
import type { Agent } from './types';

const project = { id: 'factory', slug: 'factory-factory', name: 'Factory Factory' };
const agent: Agent = {
  executions: [],
  id: 'review',
  projectId: project.id,
  name: 'Review recent changes',
  prompt:
    'Review the changes merged in the last day. Look for regressions, missing edge cases and opportunities to simplify.\n\nOpen a focused pull request for any clear fixes. Explain what you changed and how you verified it.',
  cadence: 'DAILY',
  scheduledTime: '09:00',
  timezone: 'America/New_York',
  scheduledDayOfMonth: null,
  isEnabled: true,
  nextRunAt: new Date('2026-10-30T13:00:00Z'),
  lastRunAt: new Date('2026-10-29T13:00:00Z'),
  createdAt: new Date('2026-10-01T13:00:00Z'),
  updatedAt: new Date('2026-10-29T13:00:00Z'),
};
const agents = [
  agent,
  {
    ...agent,
    id: 'dependencies',
    name: 'Keep dependencies current',
    prompt: 'Check for safe dependency updates and open a focused pull request.',
    cadence: 'WEEKLY' as const,
    isEnabled: false,
  },
  {
    ...agent,
    id: 'tests',
    name: 'Find missing test coverage',
    prompt: 'Add meaningful regression tests around recently changed behavior.',
    scheduledTime: null,
    timezone: null,
  },
];

type StoryMode =
  | 'populated'
  | 'empty'
  | 'error'
  | 'loading'
  | 'create'
  | 'edit'
  | 'create-event'
  | 'create-slack-reaction'
  | EventStoryState;
function StoryContent({
  mode,
  setMode,
  enabled,
  onToggle,
}: {
  mode: StoryMode;
  setMode: (mode: StoryMode) => void;
  enabled: boolean;
  onToggle: () => void;
}) {
  return mode === 'create' || mode === 'edit' ? (
    <>
      <PageSectionTitle>
        {mode === 'edit' ? 'Edit automation' : 'Create automation'}
      </PageSectionTitle>
      <AgentForm
        initialValues={mode === 'edit' ? agent : undefined}
        onSave={() => {
          setMode('populated');
          return Promise.resolve();
        }}
        onCancel={() => setMode('populated')}
      />
    </>
  ) : mode === 'loading' ? (
    <p role="status" className="text-sm text-muted-foreground">
      Loading automation…
    </p>
  ) : mode === 'error' ? (
    <p role="alert" className="text-sm text-destructive">
      Could not load automation. Retry to reconnect.
    </p>
  ) : mode === 'empty' ? (
    <div className="py-16 text-center">
      <PageSectionTitle>Automate recurring work</PageSectionTitle>
      <p className="mt-2 text-sm text-muted-foreground">
        Create an automation with instructions and a schedule to get started.
      </p>
    </div>
  ) : (
    <AgentDetail
      agent={{ ...agent, isEnabled: enabled }}
      onEdit={() => setMode('edit')}
      onToggle={onToggle}
      onDelete={() => setMode('empty')}
    >
      <AgentRunHistory
        projectSlug={project.slug}
        runs={[
          {
            id: 'today',
            periodicTaskId: agent.id,
            launchSnapshot: null,
            workspaceId: 'run-today',
            workspace: { status: 'READY' },
            status: 'RUNNING',
            startedAt: new Date('2026-10-29T13:00:00Z'),
            completedAt: null,
            prUrl: null,
            prNumber: null,
            errorMessage: null,
          },
          {
            id: 'yesterday',
            periodicTaskId: agent.id,
            launchSnapshot: null,
            workspaceId: 'run-yesterday',
            workspace: { status: 'ARCHIVED' },
            status: 'PR_CREATED',
            startedAt: new Date('2026-10-28T13:00:00Z'),
            completedAt: new Date('2026-10-28T13:10:00Z'),
            prUrl: 'https://github.com/example/repo/pull/42',
            prNumber: 42,
            errorMessage: null,
          },
          {
            id: 'nothing-to-do',
            periodicTaskId: agent.id,
            launchSnapshot: null,
            workspaceId: 'run-nothing-to-do',
            workspace: { status: 'READY' },
            status: 'COMPLETED',
            startedAt: new Date('2026-10-27T18:00:00Z'),
            completedAt: new Date('2026-10-27T18:06:00Z'),
            prUrl: null,
            prNumber: null,
            errorMessage: null,
          },
          {
            id: 'failed',
            periodicTaskId: agent.id,
            launchSnapshot: null,
            workspaceId: null,
            workspace: null,
            status: 'FAILED',
            startedAt: new Date('2026-10-27T13:00:00Z'),
            completedAt: new Date('2026-10-27T13:01:00Z'),
            prUrl: null,
            prNumber: null,
            errorMessage:
              'The provider could not start a session. Check authentication and try again on the next run.',
          },
        ]}
      />
    </AgentDetail>
  );
}

function eventCreationContent(mode: StoryMode, onCancel: () => void) {
  if (mode === 'create-event') {
    return (
      <EventAgentCreate>
        <Button variant="outline" onClick={onCancel}>
          Cancel
        </Button>
      </EventAgentCreate>
    );
  }
  if (mode === 'create-slack-reaction') {
    return <SlackReactionCreate projectId={project.id} onCancel={onCancel} onCreated={onCancel} />;
  }
  return null;
}

const creationModes = {
  scheduled: 'create',
  event: 'create-event',
  'slack-reaction': 'create-slack-reaction',
} as const;

function DashboardSession({ state = 'populated' }: { state?: StoryMode }) {
  const [mode, setMode] = useState(state);
  const [enabled, setEnabled] = useState(true);
  const eventCreation = eventCreationContent(mode, () => setMode(state));
  const eventState = mode.startsWith('event') ? (mode as EventStoryState) : null;
  return (
    <div className="h-dvh bg-background text-foreground">
      <AgentsDashboardShell
        projectSlug={project.slug}
        agents={
          mode === 'empty'
            ? []
            : mode === 'loading' || mode === 'error'
              ? undefined
              : [
                  ...agents,
                  {
                    ...eventSummaryFixture(eventStoryAgent(eventState ?? 'event')),
                    kind: 'event' as const,
                  },
                ]
        }
        selectedKind={eventState ? 'event' : 'scheduled'}
        selectedAgentId={
          mode.startsWith('create') ? undefined : eventState ? 'event-agent' : agent.id
        }
        isLoading={mode === 'loading'}
        error={mode === 'error' ? 'Could not load automations: Connection unavailable.' : undefined}
        onRetry={() => setMode('populated')}
        onCreate={(kind) => setMode(creationModes[kind])}
      >
        {eventCreation ??
          (eventState ? (
            <EventDashboardStory key={eventState} state={eventState} />
          ) : (
            <StoryContent
              mode={mode}
              setMode={setMode}
              enabled={enabled}
              onToggle={() => setEnabled(!enabled)}
            />
          ))}
      </AgentsDashboardShell>
    </div>
  );
}
function DashboardStory({
  state = 'populated',
  contentWidth,
}: {
  state?: StoryMode;
  contentWidth?: number;
}) {
  return (
    <div style={{ width: contentWidth, maxWidth: '100%' }}>
      <DashboardSession key={state} state={state} />
    </div>
  );
}
const meta = {
  title: 'Automations/AutomationsDashboard',
  component: DashboardStory,
  parameters: { layout: 'fullscreen' },
} satisfies Meta<typeof DashboardStory>;
export default meta;
type Story = StoryObj<typeof meta>;
export const Populated: Story = {
  play: async ({ canvasElement }) => {
    const times = canvasElement.querySelectorAll('time');
    await expect(times.length).toBeGreaterThan(2);
    for (const time of times) {
      await expect(time).toHaveTextContent('2026');
      await expect(time).toHaveAttribute('datetime');
    }
    await expect(within(canvasElement).getByText('Run history')).toBeVisible();
    await expect(within(canvasElement).getByText('Workspace archived')).toBeVisible();
  },
};
export const Empty: Story = { args: { state: 'empty' } };
export const EmptyDark: Story = { args: { state: 'empty' }, globals: { theme: 'dark' } };
export const Loading: Story = { args: { state: 'loading' } };
export const RequestFailure: Story = { args: { state: 'error' } };
export const Create: Story = { args: { state: 'create' } };
export const Edit: Story = { args: { state: 'edit' } };

// A wide browser can still leave a narrow editor beside the workspace sidebar.
export const ConstrainedCreate: Story = { args: { state: 'create', contentWidth: 458 } };
export const ConstrainedEdit: Story = { args: { state: 'edit', contentWidth: 640 } };
export const ConstrainedDetail: Story = { args: { state: 'populated', contentWidth: 416 } };

export const MixedList: Story = { args: { state: 'populated' } };
export const SavedEvent: Story = { args: { state: 'event' } };
export const SavedEventEdit: Story = { args: { state: 'event-edit' } };
export const UnknownMembership: Story = { args: { state: 'event-unknown' } };
export const CompleteReplacement: Story = {
  args: { state: 'event-replacement', contentWidth: 416 },
};
export const NullStoredConfiguration: Story = { args: { state: 'event-null' } };
export const SourceError: Story = { args: { state: 'event-health-error' } };
export const SourceCatchingUp: Story = { args: { state: 'event-health-catching-up' } };
export const UnsupportedNativePreview: Story = { args: { state: 'event-preview-unsupported' } };
export const UnavailableNativePreview: Story = { args: { state: 'event-preview-unavailable' } };
export const SavedConflict: Story = { args: { state: 'event-conflict' } };
export const ConstrainedEventEdit: Story = { args: { state: 'event-edit', contentWidth: 458 } };
export const ConstrainedEventDetail: Story = { args: { state: 'event', contentWidth: 640 } };

export const PopulatedDark: Story = { ...Populated, globals: { theme: 'dark' } };

export const CreateMenu: Story = {
  play: async ({ canvasElement }) => {
    await userEvent.click(within(canvasElement).getByRole('button', { name: 'Create automation' }));
    const page = within(canvasElement.ownerDocument.body);
    await expect(page.getByRole('menuitem', { name: 'Scheduled automation' })).toBeVisible();
    await expect(page.getByRole('menuitem', { name: 'Event-triggered automation' })).toBeVisible();
    await expect(page.getByRole('menuitem', { name: 'Slack reaction' })).toBeVisible();
  },
};
export const CreateSlackReaction: Story = {
  args: { state: 'create-slack-reaction' },
  parameters: {
    trpc: {
      handlers: {
        'slack.list': () => [
          {
            id: 'connection',
            name: 'Example Slack',
            workspaceId: 'T123',
            isEnabled: true,
            hasCredentials: true,
            hasAppToken: true,
            appId: 'A123',
          },
        ],
        'slack.channels': () => ({
          channels: [
            { id: 'bugs', name: 'bugs' },
            { id: 'support', name: 'support' },
          ],
          nextCursor: null,
        }),
      },
    },
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await canvas.findByRole('option', { name: '#bugs' });
    await userEvent.selectOptions(canvas.getByLabelText('Slack channel'), 'bugs');
    await userEvent.type(canvas.getByLabelText('Emoji name'), ':mag:');
    await userEvent.type(canvas.getByLabelText(/^Prompt/), 'Investigate the report.');
    await expect(canvas.getByRole('button', { name: 'Create paused automation' })).toBeEnabled();
  },
};
export const CreateSlackReactionPhone: Story = {
  ...CreateSlackReaction,
  globals: { viewport: { value: 'phone', isRotated: false } },
};
export const EmptyCreateMenu: Story = {
  args: { state: 'empty' },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getAllByRole('button', { name: 'Create automation' })[1]!);
    await userEvent.click(
      within(canvasElement.ownerDocument.body).getByRole('menuitem', {
        name: 'Event-triggered automation',
      })
    );
    await expect(
      canvas.getByRole('heading', { name: 'Create event-triggered automation' })
    ).toBeVisible();
    await expect(canvas.getByText(/Automations are created paused/)).toBeVisible();
  },
};
export const PhoneCreateMenu: Story = {
  ...CreateMenu,
  globals: { viewport: { value: 'phone', isRotated: false } },
};

function LongPhoneRail() {
  const [selected, setSelected] = useState(agent.id);
  const rail = [
    ...agents,
    ...Array.from({ length: 12 }, (_, index) => ({
      ...agent,
      id: `extra-${index}`,
      name: `Additional automation ${index + 1}`,
    })),
  ];
  return (
    <div className="h-dvh">
      <AgentsDashboardShell
        projectSlug={project.slug}
        agents={rail}
        selectedAgentId={selected}
        onAgentSelect={setSelected}
        onCreate={() => undefined}
      >
        <PageSectionTitle>{rail.find((item) => item.id === selected)?.name}</PageSectionTitle>
        <p>Automation details and controls</p>
      </AgentsDashboardShell>
    </div>
  );
}
export const PhoneLongRail: Story = {
  render: () => <LongPhoneRail />,
  globals: { viewport: { value: 'phone', isRotated: false } },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByRole('link', { name: /Keep dependencies current/ }));
    const editor = canvas.getByRole('main', { name: 'Automation details' });
    await expect(editor).toHaveFocus();
    await expect(editor).toHaveTextContent('Keep dependencies current');
    await expect(editor.getBoundingClientRect().top).toBeGreaterThanOrEqual(0);
    await expect(editor.getBoundingClientRect().top).toBeLessThan(window.innerHeight);
  },
};

/** Event automations in the rail read their triggers, as the detail header does. */
function EventRail() {
  const saved = eventAgentFixture();
  const starting = backendEnable(saved);
  const rail = [
    { agent: backendActivate(starting), id: 'listening', name: 'Investigate labeled issues' },
    { agent: starting, id: 'starting', name: 'Triage reopened issues' },
    // Enabled, but its start expired, so every trigger is paused.
    { agent: backendExpireActivation(starting), id: 'expired', name: 'Label follow-ups' },
    { agent: saved, id: 'never-enabled', name: 'Draft release notes' },
  ].map(({ agent, id, name }) => ({
    ...eventSummaryFixture(agent),
    id,
    name,
    kind: 'event' as const,
  }));
  return (
    <div className="h-dvh">
      <AgentsDashboardShell
        projectSlug={project.slug}
        agents={rail}
        selectedKind="event"
        selectedAgentId="listening"
        onCreate={() => undefined}
      >
        <p>Automation details and controls</p>
      </AgentsDashboardShell>
    </div>
  );
}
export const EventRailStates: Story = {
  render: () => <EventRail />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const state = (name: string) => canvas.getByRole('link', { name: new RegExp(name) });
    await expect(state('Investigate labeled issues')).toHaveTextContent('Active');
    await expect(state('Triage reopened issues')).toHaveTextContent('Starting');
    await expect(state('Label follow-ups')).toHaveTextContent('Paused');
    await expect(state('Draft release notes')).toHaveTextContent('Paused');
    await expect(canvas.queryByText('Definition enabled')).not.toBeInTheDocument();
  },
};
export const EventRailStatesDark: Story = { ...EventRailStates, globals: { theme: 'dark' } };
