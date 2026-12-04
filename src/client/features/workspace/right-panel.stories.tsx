import type { Meta, StoryObj } from '@storybook/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { TRPCClientError } from '@trpc/client';
import { observable } from '@trpc/server/observable';
import { useRef, useState } from 'react';
import { expect, fn, userEvent, within } from 'storybook/test';
import { z } from 'zod';
import { trpc } from '@/client/data/trpc';
import { invalidateWorkspaceDetail } from '@/client/data/workspace-queries';
import { ChatTranscript } from '@/client/features/chat';
import type { SubagentSelection } from '@/client/features/subagents';
import { runInBackground } from '@/client/lib/background-task';
import { readStorageItem, removeStorageItem, writeStorageItem } from '@/client/lib/browser-storage';
import { Button } from '@/components/ui/button';
import { automationOriginFixture } from './automation-origin-panel.story-fixtures';
import { MainViewTabBar } from './main-view-tab-bar';
import { RightPanel } from './right-panel';
import { useWorkspacePanel, WorkspacePanelProvider } from './workspace-panel-context';

const workspaceId = 'right-panel-capabilities-story';
const activitySelection: SubagentSelection = {
  parentSessionId: 'session-1',
  parentSessionName: 'Chat 1',
  subagent: {
    id: 'review',
    name: 'Review code',
    status: 'running',
    createdAt: null,
    updatedAt: null,
    completedAt: null,
    latestActivity: null,
    resultPreview: null,
  },
};
const projectId = 'right-panel-project';
const eventOrigin = automationOriginFixture({ projectId, workspaceId });
const eventOriginInput = z.strictObject({
  projectId: z.literal(projectId),
  workspaceId: z.literal(workspaceId),
});
const eventAgentInput = z.strictObject({
  projectId: z.literal(projectId),
  agentId: z.literal('event-agent'),
});
/** Completes a story request, failing it when the fixture rejects its input. */
function answer(
  observer: {
    next: (value: { result: { data: unknown } }) => void;
    complete: () => void;
    error: (error: TRPCClientError<never>) => void;
  },
  respond: () => unknown
) {
  let data: unknown;
  try {
    data = respond();
  } catch (error) {
    observer.error(TRPCClientError.from(error instanceof Error ? error : new Error(String(error))));
    return;
  }
  observer.next({ result: { data } });
  observer.complete();
}
function RightPanelStory({
  hasTask = false,
  eventRun = false,
  showChatToolbar = false,
  showActivity = false,
  showUnread = false,
}: {
  showUnread?: boolean;
  hasTask?: boolean;
  /** An event-run workspace whose origin run is retained. */
  eventRun?: boolean;
  showChatToolbar?: boolean;
  showActivity?: boolean;
}) {
  const taskPresent = useRef(hasTask);
  const creationSource = eventRun ? 'EVENT_AGENT' : showActivity ? 'CHILD_WORKSPACE' : 'MANUAL';
  const [queryClient] = useState(() => new QueryClient());
  const [client] = useState(() =>
    trpc.createClient({
      links: [
        () =>
          ({ op }) =>
            observable((observer) => {
              const responses: Record<string, (input: unknown) => unknown> = {
                'userSettings.get': () => ({ childWorkspacesEnabled: true }),
                'session.listSubagents': () => ({
                  supported: true,
                  subagents: [activitySelection.subagent],
                  nextCursor: null,
                }),
                'workspace.get': () => ({
                  id: workspaceId,
                  projectId: 'right-panel-project',
                  periodicTaskId: taskPresent.current ? 'task-1' : null,
                  creationSource,
                }),
                // Both reads must name this story's workspace and project.
                'automation.workspaceOrigin': (input) => {
                  eventOriginInput.parse(input);
                  return eventOrigin.origin;
                },
                'automation.get': (input) => {
                  eventAgentInput.parse(input);
                  return eventOrigin.agent;
                },
                'workspace.unreadMailCounts': () => ({ [workspaceId]: showUnread ? 3 : 0 }),
                'workspace.listMail': () => ({ items: [], revision: 0, nextCursor: null }),
                'workspace.getInitStatus': () => ({
                  status: 'READY',
                  initOutput: 'Workspace setup complete.',
                }),
                'workspace.getGitStatus': () => ({ files: [] }),
                'workspace.getDiffVsMain': () => ({
                  added: [],
                  modified: [],
                  deleted: [],
                  noMergeBase: false,
                }),
                'workspace.getUnpushedFiles': () => ({ files: [], hasUpstream: true }),
                'periodicTask.get': () => ({
                  id: 'task-1',
                  projectId: 'right-panel-project',
                  scheduledTime: null,
                  timezone: null,
                  name: 'Scheduled cleanup',
                  prompt: 'Clean up completed work',
                  cadence: 'DAILY',
                  isEnabled: false,
                  lastRunAt: null,
                }),
                'periodicTask.listExecutions': () => [],
                'workspace.listChildren': () => [],
                'project.getById': () => ({
                  id: 'right-panel-project',
                  slug: 'demo',
                  name: 'Demo',
                }),
              };
              const respond = responses[op.path];
              if (!respond) {
                observer.error(new TRPCClientError(`Missing story fixture: ${op.path}`));
                return;
              }
              answer(observer, () => respond(op.input));
            }),
      ],
    })
  );
  return (
    <trpc.Provider client={client} queryClient={queryClient}>
      <QueryClientProvider client={queryClient}>
        <WorkspacePanelProvider workspaceId={workspaceId}>
          {showActivity ? (
            <ActivityNavigation />
          ) : (
            <>
              <Button
                onClick={() => {
                  taskPresent.current = false;
                  runInBackground(
                    invalidateWorkspaceDetail(queryClient, workspaceId),
                    'Could not refresh workspace'
                  );
                }}
              >
                Delete automation
              </Button>
              <div
                className="flex h-[650px] border"
                style={{ width: showChatToolbar ? 1600 : 800 }}
              >
                {showChatToolbar && (
                  <div className="min-w-0 flex-1 border-r">
                    <div className="border-b" data-testid="chat-toolbar">
                      <MainViewTabBar
                        workspaceId={workspaceId}
                        sessions={[{ id: 'session-1', name: 'Chat 1', status: 'IDLE' }]}
                        currentSessionId="session-1"
                        onCreateSession={fn()}
                        onRestartSession={fn()}
                      />
                    </div>
                  </div>
                )}
                <div className="min-w-0 flex-1">
                  <RightPanel workspaceId={workspaceId} />
                </div>
              </div>
            </>
          )}
        </WorkspacePanelProvider>
      </QueryClientProvider>
    </trpc.Provider>
  );
}

function ActivityNavigation() {
  const { rightPanelVisible, openSubagentTab } = useWorkspacePanel();
  return (
    <div className="flex h-[650px] w-[1000px] border">
      <div className="flex-1 p-4">
        <MainViewTabBar workspaceId={workspaceId} sessions={[]} />
        <ChatTranscript
          messages={[]}
          running
          loadingSession={false}
          startingSession={false}
          scroll={{
            identity: 'story',
            active: true,
            ready: true,
            initialIntent: 'following',
            initialPosition: null,
          }}
          work={{ promptInFlight: false, backgroundTasks: [], runningSubagents: 1, activeGoals: 0 }}
          onOpenSingleSubagent={() => openSubagentTab(activitySelection)}
        />
      </div>
      {rightPanelVisible && (
        <div className="flex-1 border-l">
          <RightPanel workspaceId={workspaceId} />
        </div>
      )}
    </div>
  );
}

// Keep terminal/log channels disconnected in this local fixture.
class StorySocket {
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSING = 2;
  static CLOSED = 3;
  readyState = 0;
  close() {
    this.readyState = 3;
  }
  send() {
    /* Offline story channels do not transmit messages. */
  }
}
const meta = {
  title: 'Workspace/RightPanel',
  component: RightPanelStory,
  parameters: { layout: 'padded' },
  beforeEach: () => {
    const socket = Object.getOwnPropertyDescriptor(globalThis, 'WebSocket');
    Object.defineProperty(globalThis, 'WebSocket', {
      configurable: true,
      writable: true,
      value: StorySocket,
    });
    const entries = [
      [`workspace-right-panel-tab-${workspaceId}`, 'periodic-task'],
      [`workspace-panel-bottom-tab-${workspaceId}`, 'setup-logs'],
      [`workspace-panel-right-visible-${workspaceId}`, 'false'],
      [`workspace-panel-tabs-${workspaceId}`, '[]'],
      [`workspace-panel-active-tab-${workspaceId}`, 'chat'],
    ];
    const previous = entries.map(([key]) => [key, readStorageItem(key ?? '')]);
    for (const [key, value] of entries) {
      if (key && value) {
        writeStorageItem(key, value);
      }
    }
    return () => {
      if (socket) {
        Object.defineProperty(globalThis, 'WebSocket', socket);
      }
      for (const [key, value] of previous) {
        if (!key) {
          continue;
        }
        if (value == null) {
          removeStorageItem(key);
        } else {
          writeStorageItem(key, value);
        }
      }
    };
  },
} satisfies Meta<typeof RightPanelStory>;
export default meta;
type Story = StoryObj<typeof meta>;
/** Stored panel layout renders as saved, and mounting does not rewrite it. */
export const RestoresStoredLayout: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByText('Log source')).toBeVisible();
    await expect(readStorageItem(`workspace-panel-bottom-tab-${workspaceId}`)).toBe('setup-logs');
    await expect(readStorageItem(`workspace-panel-tabs-${workspaceId}`)).toBe('[]');
    await expect(readStorageItem(`workspace-panel-right-visible-${workspaceId}`)).toBe('false');
  },
};

export const CompactLogsLight: Story = {
  globals: { theme: 'light' },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const tabs = canvas.getByRole('tablist', { name: 'Logs and terminals' });
    const sources = canvas.getByRole('tablist', { name: 'Log source' });
    const logs = within(tabs).getByRole('tab', { name: 'Logs' });
    const terminal = within(tabs).getByRole('tab', { name: 'Terminal' });
    const setup = within(sources).getByRole('tab', { name: 'Setup' });
    const dev = within(sources).getByRole('tab', { name: 'Dev' });
    const postRun = within(sources).getByRole('tab', { name: 'Post-Run' });
    const height = (tab: HTMLElement) => tab.parentElement?.getBoundingClientRect().height;

    const expectThemedOutput = async (message: string) => {
      const output = await canvas.findByText(message);
      const viewport = output.parentElement;
      if (!viewport) {
        throw new Error('Expected a log viewport');
      }
      const theme = getComputedStyle(document.body);
      await expect(getComputedStyle(viewport).backgroundColor).toBe(theme.backgroundColor);
      await expect(getComputedStyle(output).color).toBe(theme.color);
    };

    await expectThemedOutput('Workspace setup complete.');
    for (const tab of [logs, terminal, setup, dev, postRun]) {
      await expect(height(tab)).toBeCloseTo(26);
    }

    await userEvent.click(dev);
    await expectThemedOutput('Waiting for dev server output…');
    await userEvent.click(postRun);
    await expectThemedOutput('Waiting for post-run script output…');
    await userEvent.click(setup);
  },
};

export const CompactLogsDark: Story = {
  ...CompactLogsLight,
  globals: { theme: 'dark' },
};

export const LegacyIterationPreference: Story = {
  beforeEach: () => {
    writeStorageItem(`workspace-right-panel-tab-${workspaceId}`, 'auto-iteration');
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByText('No changes')).toBeVisible();
    await expect(canvas.queryByRole('tab', { name: 'Iterations' })).not.toBeInTheDocument();
    // Reading a retired preference does not rewrite it; the next selection does.
    await expect(readStorageItem(`workspace-right-panel-tab-${workspaceId}`)).toBe(
      'auto-iteration'
    );
  },
};
export const DeletedTaskPreference: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByText('No changes')).toBeVisible();
    await expect(canvas.queryByRole('tab', { name: 'Runs' })).not.toBeInTheDocument();
    // Changes is shown; the stored choice stays until the user picks a tab.
    await expect(readStorageItem(`workspace-right-panel-tab-${workspaceId}`)).toBe('periodic-task');
  },
};
export const DeleteWhileOpen: Story = {
  args: { hasTask: true },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await canvas.findByText('Scheduled cleanup');
    await userEvent.click(canvas.getByRole('button', { name: 'Delete automation' }));
    await expect(await canvas.findByText('No changes')).toBeVisible();
    // Changes is shown; the stored choice stays until the user picks a tab.
    await expect(readStorageItem(`workspace-right-panel-tab-${workspaceId}`)).toBe('periodic-task');
  },
};

/**
 * Tool tab labels follow the glossary in docs/workspaces.md: the scheduled-automation
 * origin panel is "Runs" (not the chat's coding agent), and the
 * subagent/child-workspace panel is "Subagents" (not chat sessions). With no
 * chat selected, that panel shows only Child workspaces.
 */
export const ToolTabLabels: Story = {
  args: { hasTask: true },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await canvas.findByText('Scheduled cleanup');
    await expect(canvas.getByRole('tab', { name: 'Runs' })).toBeVisible();
    await expect(canvas.queryByRole('tab', { name: 'Agent' })).not.toBeInTheDocument();
    await expect(canvas.queryByRole('tab', { name: 'Sessions' })).not.toBeInTheDocument();
    await userEvent.click(canvas.getByRole('tab', { name: 'Subagents' }));
    await expect(canvas.getByRole('tab', { name: 'Subagents' })).toHaveAttribute(
      'aria-selected',
      'true'
    );
    // The icon-only Screenshots tab is part of the same tablist.
    const tools = canvas.getByRole('tablist', { name: 'Workspace tools' });
    await expect(within(tools).getByRole('tab', { name: 'Screenshots' })).toBeVisible();
    await expect(await canvas.findByText('Child workspaces')).toBeVisible();
    await expect(await canvas.findByText('No child workspaces yet')).toBeVisible();
  },
};

/** An event-run workspace opens its Runs tab on the automation that started it. */
export const EventRunOrigin: Story = {
  args: { eventRun: true },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByText('Investigate labeled issues')).toBeVisible();
    await expect(canvas.getByRole('tab', { name: 'Runs' })).toHaveAttribute(
      'aria-selected',
      'true'
    );
    await expect(canvas.getByRole('link', { name: 'Manage automation' })).toBeVisible();
  },
};

export const EventRunOriginPhone: Story = {
  args: { eventRun: true },
  globals: { viewport: { value: 'phone', isRotated: false } },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByText('Investigate labeled issues')).toBeVisible();
    await expect(canvas.getByRole('tab', { name: 'Runs', selected: true })).toBeVisible();
  },
};

export const AlignedToolbars: Story = {
  args: { showChatToolbar: true, showUnread: true },
  globals: { theme: 'dark' },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await canvas.findByText('No changes');
    const chatToolbar = canvas.getByTestId('chat-toolbar');
    const changesToolbar = canvas.getByTestId('workspace-tools-toolbar');
    await expect(
      await within(changesToolbar).findByRole('img', { name: '3 unread inbox messages' })
    ).toBeVisible();
    const chatBounds = chatToolbar.getBoundingClientRect();
    const changesBounds = changesToolbar.getBoundingClientRect();
    await expect(chatBounds.top).toBe(changesBounds.top);
    await expect(chatBounds.bottom).toBe(changesBounds.bottom);

    const logSources = canvas.getByRole('tablist', { name: 'Log source' });
    await expect(chatBounds.height).toBeCloseTo(logSources.parentElement?.offsetHeight ?? 0);
    const terminal = canvas.getByRole('tab', { name: 'Terminal' });
    for (const toolbar of [chatToolbar, changesToolbar]) {
      for (const tab of within(toolbar).getAllByRole('tab')) {
        await expect(tab.getBoundingClientRect().height).toBeCloseTo(
          terminal.getBoundingClientRect().height
        );
      }
    }
  },
};

export const OpenSubagentFromActivity: Story = {
  args: { showActivity: true },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByRole('button', { name: '1 subagent running' }));
    await expect(canvas.getByRole('tab', { name: /Review code/, selected: true })).toBeVisible();
    await expect(canvas.queryByRole('tab', { name: 'Subagents' })).not.toBeInTheDocument();
    await expect(readStorageItem(`workspace-panel-right-visible-${workspaceId}`)).toBe('false');
  },
};

export const UnreadInbox: Story = {
  render: () => <RightPanelStory showUnread />,
  play: async ({ canvasElement }) => {
    const inbox = within(canvasElement).getByRole('tab', { name: /Inbox/ });
    await expect(
      await within(inbox).findByRole('img', { name: '3 unread inbox messages' })
    ).toBeVisible();
  },
};

export const EmptyInbox: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByRole('tab', { name: 'Inbox' }));
    await expect(await canvas.findByText('No messages yet')).toBeVisible();
    await expect(canvas.getByRole('tab', { name: 'Inbox' })).toBeVisible();
    await expect(
      canvas.queryByRole('img', { name: '0 unread inbox messages' })
    ).not.toBeInTheDocument();
  },
};

export const UnreadInboxDark: Story = { ...UnreadInbox, globals: { theme: 'dark' } };
export const UnreadInboxPhone: Story = {
  ...UnreadInbox,
  globals: { viewport: { value: 'phone', isRotated: false } },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByRole('img', { name: '3 unread inbox messages' })).toBeVisible();
    await userEvent.click(canvas.getByRole('button', { name: /More tools/ }));
    const inbox = await within(canvasElement.ownerDocument.body).findByRole('menuitemradio', {
      name: /Inbox/,
    });
    await expect(within(inbox).getByRole('img', { name: '3 unread inbox messages' })).toBeVisible();
    await userEvent.keyboard('{Escape}');
  },
};
