import type { Meta, StoryObj } from '@storybook/react';
import { expect, fn, userEvent, within } from 'storybook/test';
import { type ProcessesData, ProcessesSection } from './processes-section';

type AgentProcess = ProcessesData['agent'][number];

const agent: AgentProcess = {
  sessionId: 'session-alpha-1',
  name: 'Fix flaky test',
  workspaceId: 'workspace-alpha',
  workspaceName: 'alpha',
  workspaceBranch: 'martin/fix-flaky-test',
  projectSlug: 'factory-factory',
  workflow: 'default',
  model: 'opus',
  status: 'RUNNING',
  memoryStatus: null,
  pid: 4242,
  cpuPercent: 3.2,
  memoryBytes: 268_435_456,
  idleTimeMs: 12_000,
  inMemory: true,
  createdAt: new Date('2026-11-09T09:00:00Z'),
  updatedAt: new Date('2026-11-09T09:05:00Z'),
};

const processes = {
  agent: [agent],
  terminal: [],
  summary: {
    totalAgent: 1,
    totalTerminal: 0,
    total: 1,
    busiestWorkspace: {
      workspaceId: agent.workspaceId,
      workspaceName: agent.workspaceName,
      projectSlug: agent.projectSlug,
      sessionCount: 1,
    },
  },
} satisfies ProcessesData;

const meta = {
  title: 'Settings/ProcessesSection',
  component: ProcessesSection,
  parameters: { layout: 'padded' },
  args: { maxSessions: 5, isStopping: (_sessionId: string): boolean => false, onStop: fn() },
} satisfies Meta<typeof ProcessesSection>;
export default meta;
type Story = StoryObj<typeof meta>;

export const NoProcesses: Story = {
  args: {
    processes: {
      agent: [],
      terminal: [],
      summary: { totalAgent: 0, totalTerminal: 0, total: 0, busiestWorkspace: null },
    },
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByText('No active processes')).toBeVisible();
    // No workspace holds a chat, so there is no busiest one to name.
    await expect(canvas.queryByText('Busiest workspace:')).toBeNull();
  },
};

/**
 * Idle chats without a process still count against the limit, so the busiest
 * workspace sits apart from the process list, which can't account for them.
 */
export const IdleChatsCountTowardsLimit: Story = {
  args: {
    processes: {
      ...processes,
      summary: {
        ...processes.summary,
        busiestWorkspace: {
          workspaceId: 'workspace-beta',
          workspaceName: 'beta',
          projectSlug: 'factory-factory',
          sessionCount: 4,
        },
      },
    },
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const count = await canvas.findByText('4 of 5 chats');
    await expect(count).toBeVisible();
    // At 80% of the limit the count turns destructive.
    await expect(count).toHaveAttribute('data-variant', 'destructive');
    await expect(canvas.getByRole('link', { name: 'beta' })).toHaveAttribute(
      'href',
      '/projects/factory-factory/workspaces/workspace-beta'
    );
    await expect(canvas.getByText('Agent Sessions (1)')).toBeVisible();
    // The header counts processes only.
    await expect(canvas.queryByText(/Max per workspace/)).toBeNull();
  },
};

/** Phones stack the process cards; the busiest workspace still follows them. */
export const IdleChatsCountTowardsLimitPhone: Story = {
  ...IdleChatsCountTowardsLimit,
  globals: { viewport: { value: 'phone', isRotated: false } },
};

export const StopSession: Story = {
  args: { processes },
  play: async ({ args, canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(await canvas.findByRole('button', { name: 'Stop session' }));
    await expect(args.onStop).toHaveBeenCalledWith('session-alpha-1');
  },
};

export const StoppingSession: Story = {
  args: { processes, isStopping: (sessionId) => sessionId === agent.sessionId },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const stopping = await canvas.findByRole('button', { name: 'Stopping session…' });
    await expect(stopping).toBeDisabled();
    // The spinner replaces the stop icon; the button's title names the state.
    await expect(stopping.querySelector('.animate-spin')).not.toBeNull();
  },
};

export const StoppingSessionPhone: Story = {
  ...StoppingSession,
  globals: { viewport: { value: 'phone', isRotated: false } },
};
