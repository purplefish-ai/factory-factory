import type { Meta, StoryObj } from '@storybook/react';
import { useState } from 'react';
import { expect, userEvent, waitFor, within } from 'storybook/test';
import { type AppNavigationData, AppNavigationDataProvider } from '@/client/features/navigation';
import { writeStoredJson } from '@/client/lib/browser-storage';
import { createOptimisticWorkspaceSummary } from '@/client/lib/workspace-summary';
import type { WorkspaceSummary } from '@/shared/workspace-summary';
import { WorkspaceSwitcher } from './workspace-switcher';

const day = (date: number) => new Date(Date.UTC(2026, 10, date));

function workspace(
  id: string,
  name: string,
  createdAt: Date,
  extra: Partial<WorkspaceSummary<Date>> = {}
): WorkspaceSummary<Date> {
  return {
    ...createOptimisticWorkspaceSummary({
      id,
      projectId: 'factory',
      name,
      ratchetEnabled: false,
      createdAt,
    }),
    kanbanColumn: 'WORKING',
    isWorking: true,
    ...extra,
  };
}

const workspaces: WorkspaceSummary<Date>[] = [
  workspace('current', 'Keyboard shortcuts', day(9)),
  workspace('login', 'Fix login redirect', day(1), {
    kanbanColumn: 'WAITING',
    isWorking: false,
    branchName: 'fix-login-redirect',
    prNumber: 57,
    statusReason: {
      code: 'NEEDS_ANSWER',
      label: 'Choose a redirect target',
      tone: 'attention',
      needsUser: true,
    },
  }),
  workspace('billing', 'Billing export', day(3), { branchName: 'billing-export' }),
  workspace('docs', 'Document the CLI flags', day(4), { branchName: 'docs-cli' }),
  workspace('sso', 'Add SSO configuration', day(2), {
    kanbanColumn: 'DONE',
    isWorking: false,
    branchName: 'add-sso',
    linearIssueIdentifier: 'ENG-42',
    prNumber: 88,
  }),
];

function SwitcherStory({
  serverWorkspaces,
  recentIds,
  loadError,
}: {
  serverWorkspaces: WorkspaceSummary<Date>[] | undefined;
  recentIds: string[];
  loadError?: boolean;
}) {
  // Seed the visit history before the switcher first reads it.
  useState(() => writeStoredJson('ff:recent-workspaces:factory', recentIds));
  const navData: AppNavigationData = {
    projects: undefined,
    projectsError: null,
    refetchProjects: () => Promise.reject(new Error('Static fixture')),
    selectedProjectSlug: 'factory',
    selectedProjectId: 'factory',
    selectProjectSlug: () => undefined,
    issueProvider: 'GITHUB',
    serverWorkspaces,
    ...(loadError
      ? {
          serverWorkspacesError: {
            message: 'The server did not respond',
            isRetrying: false,
            retry: () => undefined,
          },
        }
      : {}),
    reviewCount: 0,
    agentsSummary: undefined,
    currentWorkspaceId: 'current',
  };
  return (
    <AppNavigationDataProvider value={navData}>
      <p className="p-4 text-sm text-muted-foreground">Press ⌘P or Ctrl+P to switch workspace.</p>
      <WorkspaceSwitcher />
    </AppNavigationDataProvider>
  );
}

async function openSwitcher() {
  // Mod accepts either Command or Control on every platform.
  await userEvent.keyboard('{Control>}p{/Control}');
  return within(document.body).findByRole('dialog', { name: 'Switch workspace' });
}

const meta = {
  title: 'Navigation/WorkspaceSwitcher',
  component: SwitcherStory,
  render: (args) => (
    <SwitcherStory
      key={`${args.recentIds.join()}:${String(args.serverWorkspaces?.length)}`}
      {...args}
    />
  ),
  parameters: { layout: 'fullscreen' },
  args: { serverWorkspaces: workspaces, recentIds: ['current', 'docs', 'sso'] },
} satisfies Meta<typeof SwitcherStory>;
export default meta;
type Story = StoryObj<typeof meta>;

/** The previous workspace is first, so ⌘P then Enter goes back to it. */
export const RecentFirst: Story = {
  play: async () => {
    const dialog = within(await openSwitcher());
    const options = dialog.getAllByRole('option');
    await expect(options.map((option) => option.textContent)).toEqual([
      expect.stringContaining('Document the CLI flags'),
      expect.stringContaining('Add SSO configuration'),
      expect.stringContaining('Fix login redirect'),
      expect.stringContaining('Billing export'),
    ]);
    await expect(options[0]).toHaveAttribute('aria-selected', 'true');
    await expect(dialog.queryByText('Keyboard shortcuts')).toBeNull();
  },
};

export const Filtered: Story = {
  play: async () => {
    const dialog = within(await openSwitcher());
    await userEvent.keyboard('eng-42');
    await waitFor(() =>
      expect(dialog.getAllByRole('option').map((option) => option.textContent)).toEqual([
        expect.stringContaining('Add SSO configuration'),
      ])
    );
  },
};

export const NoMatches: Story = {
  play: async () => {
    const dialog = within(await openSwitcher());
    await userEvent.keyboard('nothing like this');
    await expect(await dialog.findByText('No other workspace matches')).toBeVisible();
  },
};

export const OnlyWorkspace: Story = {
  args: { serverWorkspaces: workspaces.slice(0, 1), recentIds: [] },
  play: async () => {
    const dialog = within(await openSwitcher());
    await expect(dialog.getByText('No other workspaces yet')).toBeVisible();
  },
};

export const Loading: Story = {
  args: { serverWorkspaces: undefined, recentIds: [] },
  play: async () => {
    const dialog = within(await openSwitcher());
    await expect(dialog.getByText('Loading workspaces…')).toBeVisible();
  },
};

export const LoadError: Story = {
  args: { serverWorkspaces: undefined, recentIds: [], loadError: true },
  play: async () => {
    const dialog = within(await openSwitcher());
    await expect(dialog.getByRole('alert')).toHaveTextContent("Couldn't load workspaces");
    await expect(dialog.getByRole('button', { name: 'Retry' })).toBeVisible();
  },
};
