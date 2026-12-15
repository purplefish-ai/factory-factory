// @vitest-environment jsdom

import { CheckCircleIcon } from '@phosphor-icons/react/dist/csr/CheckCircle';
import { CircleIcon } from '@phosphor-icons/react/dist/csr/Circle';
import { ProhibitIcon } from '@phosphor-icons/react/dist/csr/Prohibit';
import { PulseIcon } from '@phosphor-icons/react/dist/csr/Pulse';
import { RobotIcon } from '@phosphor-icons/react/dist/csr/Robot';
import { SpinnerGapIcon } from '@phosphor-icons/react/dist/csr/SpinnerGap';
import { XCircleIcon } from '@phosphor-icons/react/dist/csr/XCircle';
import { composeStories } from '@storybook/react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { within } from 'storybook/test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SubagentIcon } from '@/client/components/subagent-icon';
import type { SubagentSelection } from '@/client/features/subagents';
import type { WorkspaceSessionRuntimeSummary } from '@/client/lib/session-tab-runtime';
import { dispatchSubagentChange } from '@/client/lib/subagent-events';
import { TooltipProvider } from '@/components/ui/tooltip';
import { settle } from '@/test-utils/react-act';
import {
  cleanupSubagentTabTestEnvironment,
  seedSubagentTab,
  setupSubagentTabTestEnvironment,
} from '@/test-utils/subagent-tabs';
import { MainViewTabBar } from './main-view-tab-bar';
import * as tabBarStories from './main-view-tab-bar.stories';
import { WorkspacePanelProvider } from './workspace-panel-context';

const { RunningSubagent } = composeStories(tabBarStories);

const mocks = vi.hoisted<{
  dataUpdatedAt: number;
  listRefetch: ReturnType<typeof vi.fn>;
  summary: SubagentSelection['subagent'];
  siblings: SubagentSelection['subagent'][];
}>(() => ({
  dataUpdatedAt: 1,
  listRefetch: vi.fn(() =>
    Promise.resolve({ data: undefined, dataUpdatedAt: 0, isSuccess: false })
  ),
  siblings: [],
  summary: {
    id: 'child-1',
    name: 'Security review',
    status: 'running',
    createdAt: '2026-08-10T10:00:00.000Z',
    updatedAt: '2026-08-10T10:01:00.000Z',
    completedAt: null,
    latestActivity: 'Inspecting auth',
    resultPreview: null,
  },
}));

vi.mock('@/client/data/trpc', () => ({
  trpc: {
    session: {
      listSubagents: {
        useInfiniteQuery: () => ({
          data: {
            pages: [
              {
                supported: true,
                subagents: [...mocks.siblings, mocks.summary],
                nextCursor: null,
              },
            ],
            pageParams: [null],
          },
          dataUpdatedAt: mocks.dataUpdatedAt,
          isSuccess: true,
          fetchNextPage: vi.fn(() => Promise.resolve()),
          hasNextPage: false,
          isFetchingNextPage: false,
          isFetchNextPageError: false,
          refetch: mocks.listRefetch,
        }),
      },
    },
  },
}));

const runningSelection: SubagentSelection = {
  parentSessionId: 'session-1',
  parentSessionName: 'Chat 1',
  subagent: {
    id: 'child-1',
    name: 'Security review',
    status: 'running',
    createdAt: '2026-08-10T10:00:00.000Z',
    updatedAt: '2026-08-10T10:01:00.000Z',
    completedAt: null,
    latestActivity: 'Inspecting auth',
    resultPreview: null,
  },
};

async function renderTabBar(workspaceId: string) {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  await act(() => {
    root.render(
      <WorkspacePanelProvider workspaceId={workspaceId}>
        <MainViewTabBar workspaceId={workspaceId} sessions={[]} />
      </WorkspacePanelProvider>
    );
  });
  // The panel loads its sub-agent trackers lazily.
  await act(() => vi.dynamicImportSettled());
  await settle();
  return { container, root };
}

beforeEach(() => {
  setupSubagentTabTestEnvironment();
  mocks.summary = { ...runningSelection.subagent };
  mocks.siblings = [];
  mocks.dataUpdatedAt = 1;
  mocks.listRefetch.mockClear();
});

afterEach(() => {
  cleanupSubagentTabTestEnvironment();
});

describe('MainViewTabBar subagent tabs', () => {
  it.each([
    ['starting', true],
    ['running', true],
    ['waiting', false],
    ['completed', false],
    ['failed', false],
    ['cancelled', false],
    ['interrupted', false],
  ] as const)('shows the assigned icon for a %s subagent tab', async (status, pulses) => {
    const selection: SubagentSelection = {
      ...runningSelection,
      subagent: { ...runningSelection.subagent, status },
    };
    mocks.summary = { ...selection.subagent };
    const workspaceId = `workspace-${status}`;
    seedSubagentTab(workspaceId, selection);
    const { container, root } = await renderTabBar(workspaceId);

    await vi.waitFor(() => {
      const tab = [...container.querySelectorAll<HTMLElement>('[role="tab"]')].find((candidate) =>
        candidate.textContent?.includes('Security review')
      );
      const indicator = tab?.querySelector(`[aria-label="${status} subagent"]`);
      const icon = indicator?.querySelector('svg');
      const expected = document.createElement('div');
      expected.innerHTML = renderToStaticMarkup(<SubagentIcon index={0} />);
      expect(icon?.innerHTML).toBe(expected.querySelector('svg')?.innerHTML);
      expect(icon?.classList.contains('text-amber-600')).toBe(true);
      expect(indicator?.classList.contains('animate-pulse')).toBe(pulses);
      expect(indicator?.classList.contains('motion-reduce:animate-none')).toBe(pulses);
      // The close button is the tab's sibling, not a nested interactive child.
      expect(tab?.querySelector('button')).toBeNull();
      expect(
        tab?.parentElement?.querySelector('button[aria-label="Close Security review"]')
      ).not.toBeNull();
    });

    await act(() => root.unmount());
  });

  it('matches the list icon when only a later subagent has an open tab', async () => {
    mocks.siblings = [
      {
        ...runningSelection.subagent,
        id: 'earlier-child',
        createdAt: '2026-08-10T09:00:00.000Z',
        status: 'completed',
      },
    ];
    seedSubagentTab('workspace-second-icon', runningSelection);
    const { container, root } = await renderTabBar('workspace-second-icon');
    const icon = container.querySelector('[aria-label="running subagent"] svg');
    const expected = document.createElement('div');
    expected.innerHTML = renderToStaticMarkup(<SubagentIcon index={1} />);
    expect(icon?.innerHTML).toBe(expected.querySelector('svg')?.innerHTML);
    expect(icon?.classList.contains('text-teal-600')).toBe(true);
    await act(() => root.unmount());
  });

  it('refreshes and persists the status of an inactive subagent tab', async () => {
    const workspaceId = 'workspace-provider-refresh';
    seedSubagentTab(workspaceId, runningSelection, 'chat');
    mocks.summary = {
      ...runningSelection.subagent,
      status: 'completed',
      completedAt: '2026-08-10T10:05:00.000Z',
    };
    const { container, root } = await renderTabBar(workspaceId);

    await vi.waitFor(() => {
      const icon = container.querySelector('[aria-label="completed subagent"] svg');
      expect(icon?.classList.contains('text-amber-600')).toBe(true);
      const stored = JSON.parse(
        localStorage.getItem(`workspace-panel-tabs-${workspaceId}`) ?? '[]'
      );
      expect(stored[1].subagentSelection.subagent.status).toBe('completed');
    });

    await act(() => root.unmount());
  });

  it('updates an open tab live when its subagent changes, then stores the change', async () => {
    const workspaceId = 'workspace-live-update';
    seedSubagentTab(workspaceId, runningSelection);
    const { container, root } = await renderTabBar(workspaceId);
    const tab = () => container.querySelector<HTMLElement>('[role="tab"]');
    expect(tab()?.textContent).toContain('Security review');
    expect(tab()?.querySelector('[aria-label="running subagent"]')).not.toBeNull();

    mocks.summary = {
      ...runningSelection.subagent,
      name: 'Security review (done)',
      status: 'completed',
      updatedAt: '2026-08-10T10:05:00.000Z',
      completedAt: '2026-08-10T10:05:00.000Z',
    };
    // The change event's refetch returns the new summary.
    mocks.dataUpdatedAt = 2;
    mocks.listRefetch.mockResolvedValueOnce({
      data: { pages: [{ supported: true, subagents: [mocks.summary], nextCursor: null }] },
      dataUpdatedAt: 2,
      isSuccess: true,
    });
    await act(async () => {
      dispatchSubagentChange({
        sessionId: 'session-1',
        subagentId: 'child-1',
        change: 'completed',
      });
      await Promise.resolve();
    });

    await vi.waitFor(() => {
      expect(tab()?.textContent).toContain('Security review (done)');
      expect(tab()?.querySelector('[aria-label="completed subagent"]')).not.toBeNull();
      const stored = JSON.parse(
        localStorage.getItem(`workspace-panel-tabs-${workspaceId}`) ?? '[]'
      );
      expect(stored[1]).toEqual(
        expect.objectContaining({
          label: 'Security review (done)',
          subagentSelection: expect.objectContaining({
            subagent: expect.objectContaining({ status: 'completed' }),
          }),
        })
      );
    });

    await act(() => root.unmount());
  });

  it('opens the subagent tab in the hydrated running story', async () => {
    mocks.summary = { ...runningSelection.subagent };
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    await act(() => root.render(<RunningSubagent />));

    await vi.waitFor(() => {
      expect(container.querySelector('[aria-label="running subagent"] svg')).not.toBeNull();
    });
    await act(() => root.unmount());
  });
});

it('shows a plain new-session button without launch pickers', async () => {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  const onCreateSession = vi.fn();
  try {
    await act(() =>
      root.render(
        <TooltipProvider>
          <WorkspacePanelProvider workspaceId="plain-create">
            <MainViewTabBar
              workspaceId="plain-create"
              sessions={[]}
              onCreateSession={onCreateSession}
            />
          </WorkspacePanelProvider>
        </TooltipProvider>
      )
    );
    expect(container.querySelector('[aria-label^="New conversation provider"]')).toBeNull();
    const create = container.querySelector<HTMLButtonElement>('[aria-label="New session"]');
    expect(create?.disabled).toBe(false);
    await act(() => create?.click());
    expect(onCreateSession).toHaveBeenCalledOnce();
  } finally {
    await act(() => root.unmount());
  }
});

it('disables the new-session button until sessions load', async () => {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  try {
    await act(() =>
      root.render(
        <TooltipProvider>
          <WorkspacePanelProvider workspaceId="loading-create">
            <MainViewTabBar
              workspaceId="loading-create"
              sessions={undefined}
              onCreateSession={vi.fn()}
            />
          </WorkspacePanelProvider>
        </TooltipProvider>
      )
    );
    expect(container.querySelector<HTMLButtonElement>('[aria-label="New session"]')?.disabled).toBe(
      true
    );
  } finally {
    await act(() => root.unmount());
  }
});

it('labels only legacy agent defaults and keeps agent identity with runtime status', async () => {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  const sessions = [
    { id: 'legacy', name: 'Periodic task', workflow: 'periodic-task', status: 'RUNNING' as const },
    {
      id: 'custom',
      name: 'Dependency review',
      workflow: 'periodic-task',
      status: 'FAILED' as const,
    },
    { id: 'ordinary', name: 'Periodic task', workflow: null, status: 'IDLE' as const },
  ];
  try {
    await act(() =>
      root.render(
        <TooltipProvider>
          <WorkspacePanelProvider workspaceId="agent-identity">
            <MainViewTabBar workspaceId="agent-identity" sessions={sessions} />
          </WorkspacePanelProvider>
        </TooltipProvider>
      )
    );
    const tabs = container.querySelectorAll('[role="tab"]');
    expect(tabs[0]?.textContent).toBe('Agent');
    expect(tabs[1]?.textContent).toBe('Dependency review');
    expect(tabs[2]?.textContent).toBe('Periodic task');
    expect(
      tabs[0]
        ?.querySelector('[aria-label="Agent: Running"]')
        ?.classList.contains('text-muted-foreground')
    ).toBe(true);
    expect(
      tabs[1]?.querySelector('[aria-label="Agent: Failed"]')?.classList.contains('text-destructive')
    ).toBe(true);
    expect(tabs[2]?.querySelector('[aria-label^="Agent:"]')).toBeNull();
  } finally {
    await act(() => root.unmount());
    container.remove();
  }
});

it.each([
  ['IDLE', 'Idle', CircleIcon],
  ['RUNNING', 'Running', PulseIcon],
  ['PAUSED', 'Paused', ProhibitIcon],
  ['COMPLETED', 'Completed', CheckCircleIcon],
  ['FAILED', 'Failed', XCircleIcon],
  ['loading', 'Loading', SpinnerGapIcon],
  ['starting', 'Starting', SpinnerGapIcon],
] as const)(
  'keeps robot identity and a distinct %s marker in workspace tabs',
  async (state, label, Icon) => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    const expected = document.createElement('div');
    expected.innerHTML = renderToStaticMarkup(
      <>
        <RobotIcon />
        <Icon />
      </>
    );
    const runtime: WorkspaceSessionRuntimeSummary | undefined =
      state === 'loading' || state === 'starting'
        ? {
            sessionId: 'agent',
            name: 'Custom agent',
            workflow: 'periodic-task',
            model: 'sonnet',
            persistedStatus: 'IDLE',
            runtimePhase: state,
            processState: 'alive',
            activity: 'IDLE',
            updatedAt: '2026-10-29T00:00:00Z',
            lastExit: null,
          }
        : undefined;
    try {
      await act(() =>
        root.render(
          <TooltipProvider>
            <WorkspacePanelProvider workspaceId={`agent-${state}`}>
              <MainViewTabBar
                workspaceId={`agent-${state}`}
                sessions={[
                  {
                    id: 'agent',
                    name: 'Custom agent',
                    workflow: 'periodic-task',
                    status: state === 'loading' || state === 'starting' ? 'IDLE' : state,
                  },
                ]}
                sessionSummariesById={runtime ? new Map([['agent', runtime]]) : undefined}
              />
            </WorkspacePanelProvider>
          </TooltipProvider>
        )
      );
      const identity = within(container).getByRole('img', { name: `Agent: ${label}` });
      const icons = identity.querySelectorAll('svg');
      expect(icons).toHaveLength(2);
      expect(icons[0]?.innerHTML).toBe(expected.querySelectorAll('svg')[0]?.innerHTML);
      expect(icons[1]?.innerHTML).toBe(expected.querySelectorAll('svg')[1]?.innerHTML);
      expect(icons[1]?.classList.contains('animate-spin')).toBe(
        state === 'loading' || state === 'starting'
      );
      expect(container.querySelector('[role="tab"]')?.textContent).toBe('Custom agent');
    } finally {
      await act(() => root.unmount());
      container.remove();
    }
  }
);

describe('sessions awaiting input', () => {
  function summary(
    sessionId: string,
    overrides: Partial<WorkspaceSessionRuntimeSummary> = {}
  ): WorkspaceSessionRuntimeSummary {
    return {
      sessionId,
      name: sessionId,
      workflow: null,
      model: 'sonnet',
      persistedStatus: 'RUNNING',
      runtimePhase: 'running',
      processState: 'alive',
      activity: 'WORKING',
      updatedAt: '2026-11-04T00:00:00Z',
      lastExit: null,
      ...overrides,
    };
  }

  it('names each tab status and marks a blocked session in the attention tone', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    try {
      await act(() =>
        root.render(
          <TooltipProvider>
            <WorkspacePanelProvider workspaceId="awaiting-input">
              <MainViewTabBar
                workspaceId="awaiting-input"
                sessions={[
                  { id: 'blocked', name: 'Migrate schema', status: 'RUNNING' },
                  { id: 'working', name: 'Write docs', status: 'RUNNING' },
                  { id: 'ci', name: 'Fix CI', workflow: 'ci-fix', status: 'RUNNING' },
                ]}
                sessionSummariesById={
                  new Map([
                    ['blocked', summary('blocked', { pendingRequestType: 'permission_request' })],
                    ['working', summary('working')],
                    ['ci', summary('ci', { pendingRequestType: 'user_question' })],
                  ])
                }
              />
            </WorkspacePanelProvider>
          </TooltipProvider>
        )
      );
      const view = within(container);
      const blocked = view.getByRole('img', { name: 'Needs approval' });
      expect(blocked.classList.contains('text-attention')).toBe(true);
      expect(blocked.classList.contains('working-glow')).toBe(false);
      expect(blocked.classList.contains('animate-pulse')).toBe(false);
      expect(view.getByRole('img', { name: 'Running' }).classList.contains('working-glow')).toBe(
        true
      );
      // A blocked CI-fix session swaps its wrench for the request icon.
      expect(view.getByRole('img', { name: 'Needs answer' })).toBeTruthy();
      const tabs = container.querySelectorAll('[role="tab"]');
      expect(tabs[0]?.textContent).toBe('Migrate schema');
    } finally {
      await act(() => root.unmount());
      container.remove();
    }
  });
});
