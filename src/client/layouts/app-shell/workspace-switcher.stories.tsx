import type { Meta, StoryObj } from '@storybook/react';
import { useState } from 'react';
import { expect, userEvent, waitFor, within } from 'storybook/test';
import { type AppNavigationData, AppNavigationDataProvider } from '@/client/features/navigation';
import { writeStoredJson } from '@/client/lib/browser-storage';
import { createOptimisticWorkspaceSummary } from '@/client/lib/workspace-summary';
import { STORY_TRPC_PENDING } from '@/client/testing/storybook-trpc';
import type { WorkspaceSummary } from '@/shared/workspace-summary';
import { WorkspaceSwitcher } from './workspace-switcher';

const day = (date: number) => new Date(Date.UTC(2026, 10, date));

function workspace(
  id: string,
  name: string,
  createdAt: Date,
  extra: Partial<WorkspaceSummary<Date>> = {},
  projectId = 'factory'
): WorkspaceSummary<Date> {
  return {
    ...createOptimisticWorkspaceSummary({
      id,
      projectId,
      name,
      ratchetEnabled: false,
      createdAt,
    }),
    kanbanColumn: 'WORKING',
    isWorking: true,
    ...extra,
  };
}

const projects = [
  { id: 'factory', slug: 'factory', name: 'Factory' },
  { id: 'billing-app', slug: 'billing-app', name: 'Billing app' },
  { id: 'docs-site', slug: 'docs-site', name: 'Docs site' },
];

/** Other projects' lists, as `workspace.listForProject` returns them. */
const otherWorkspaces: Record<string, WorkspaceSummary<Date>[]> = {
  'billing-app': [
    workspace(
      'invoice',
      'Invoice export',
      day(5),
      {
        kanbanColumn: 'WAITING',
        isWorking: false,
        statusReason: {
          code: 'NEEDS_ANSWER',
          label: 'Pick a CSV delimiter',
          tone: 'attention',
          needsUser: true,
        },
      },
      'billing-app'
    ),
    workspace('refunds', 'Refund webhooks', day(6), {}, 'billing-app'),
  ],
  'docs-site': [workspace('search-docs', 'Search the docs', day(7), {}, 'docs-site')],
};
const listOtherProjects = (input: unknown) => {
  const { projectId } = input as { projectId: string };
  return { workspaces: otherWorkspaces[projectId] ?? [], reviewCount: 0 };
};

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
  recentIds,
  projectsLoading,
}: {
  recentIds: string[];
  projectsLoading?: boolean;
}) {
  // Seed the visit history before the switcher first reads it.
  useState(() => writeStoredJson('ff:recent-workspaces', recentIds));
  const navData: AppNavigationData = {
    projects: projectsLoading ? undefined : (projects as AppNavigationData['projects']),
    projectsError: null,
    refetchProjects: () => Promise.reject(new Error('Static fixture')),
    selectedProjectSlug: 'factory',
    selectedProjectId: 'factory',
    selectProjectSlug: () => undefined,
    issueProvider: 'GITHUB',
    serverWorkspaces: workspaces,
    reviewCount: 0,
    agentsSummary: undefined,
    currentWorkspaceId: 'current',
  };
  return (
    <AppNavigationDataProvider value={navData}>
      <p className="p-4 text-sm text-muted-foreground">
        Press ⌘P or Ctrl+P to switch workspace or project.
      </p>
      <WorkspaceSwitcher />
    </AppNavigationDataProvider>
  );
}

async function openSwitcher() {
  // Mod accepts either Command or Control on every platform.
  await userEvent.keyboard('{Control>}p{/Control}');
  return within(document.body).findByRole('dialog', { name: 'Switch workspace or project' });
}

const optionTexts = (dialog: ReturnType<typeof within>) =>
  dialog.getAllByRole('option').map((option: HTMLElement) => option.textContent);

const meta = {
  title: 'Navigation/WorkspaceSwitcher',
  component: SwitcherStory,
  render: (args) => <SwitcherStory key={args.recentIds.join()} {...args} />,
  parameters: {
    layout: 'fullscreen',
    trpc: { handlers: { 'workspace.listForProject': listOtherProjects } },
  },
  args: { recentIds: ['current', 'docs', 'invoice', 'sso'] },
} satisfies Meta<typeof SwitcherStory>;
export default meta;
type Story = StoryObj<typeof meta>;

/**
 * Recent workspaces from every project come first, so ⌘P then Enter goes back
 * to the previous one; then this project, the other projects, and their workspaces.
 */
export const AcrossProjects: Story = {
  play: async () => {
    const dialog = within(await openSwitcher());
    await waitFor(() => expect(dialog.getByText('Refund webhooks')).toBeVisible());
    const options = dialog.getAllByRole('option');
    await expect(options.slice(0, 3).map((option) => option.textContent)).toEqual([
      expect.stringContaining('Document the CLI flags'),
      expect.stringMatching(/Invoice export.*Billing app/),
      expect.stringContaining('Add SSO configuration'),
    ]);
    await expect(options[0]).toHaveAttribute('aria-selected', 'true');
    await expect(dialog.getByText('Projects')).toBeVisible();
    await expect(dialog.getByText('1 needs attention · 1 working')).toBeVisible();
    await expect(dialog.queryByText('Keyboard shortcuts')).toBeNull();
  },
};

/** "billing refund" narrows to one project's workspace by the project's name. */
export const SearchAcrossProjects: Story = {
  play: async () => {
    const dialog = within(await openSwitcher());
    await waitFor(() => expect(dialog.getByText('Refund webhooks')).toBeVisible());
    await userEvent.keyboard('billing refund');
    await waitFor(() =>
      expect(optionTexts(dialog)).toEqual([expect.stringContaining('Refund webhooks')])
    );
  },
};

/** A project's own row comes first, selected, when its name matches. */
export const JumpToProject: Story = {
  play: async () => {
    const dialog = within(await openSwitcher());
    await userEvent.keyboard('docs site');
    await waitFor(() => expect(optionTexts(dialog)[0]).toContain('Docs site'));
    await expect(dialog.getAllByRole('option')[0]).toHaveAttribute('aria-selected', 'true');
  },
};

export const NoMatches: Story = {
  play: async () => {
    const dialog = within(await openSwitcher());
    await userEvent.keyboard('nothing like this');
    await expect(await dialog.findByText('Nothing matches')).toBeVisible();
  },
};

export const OtherProjectsLoading: Story = {
  parameters: {
    trpc: { handlers: { 'workspace.listForProject': () => STORY_TRPC_PENDING } },
  },
  play: async () => {
    const dialog = within(await openSwitcher());
    await expect(dialog.getAllByText('Loading workspaces…')).toHaveLength(2);
    // The current project's live list is there at once.
    await expect(dialog.getByText('Fix login redirect')).toBeVisible();
  },
};

export const OtherProjectFailed: Story = {
  parameters: {
    trpc: {
      handlers: {
        'workspace.listForProject': (input: unknown) => {
          if ((input as { projectId: string }).projectId === 'docs-site') {
            throw new Error('The server did not respond');
          }
          return listOtherProjects(input);
        },
      },
    },
  },
  play: async () => {
    const dialog = within(await openSwitcher());
    await expect(await dialog.findByText("Couldn't load workspaces. Retry")).toBeVisible();
    await expect(dialog.getByText('Refund webhooks')).toBeVisible();
  },
};

export const ProjectsLoading: Story = {
  args: { recentIds: [], projectsLoading: true },
  play: async () => {
    const dialog = within(await openSwitcher());
    await expect(dialog.getByText('Loading projects…')).toBeVisible();
  },
};
