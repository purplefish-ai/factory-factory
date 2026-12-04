import type { Meta, StoryObj } from '@storybook/react';
import { expect, fn, userEvent, within } from 'storybook/test';
import { AppInfoView } from './app-info-section';
import { DataBackupView } from './data-backup-section';
import { ProjectFactoryConfigView } from './project-factory-config-card';
import { RatchetSettingsView } from './ratchet-settings-section';
import {
  failedStoryQuery,
  loadedStoryQuery,
  loadingStoryQuery,
  settingsSectionsMeta,
} from './settings-sections.story-fixtures';
import { WorktreeCleanupView } from './worktree-cleanup-section';

// Views of the sections whose containers call tRPC, rendered from props alone.
const meta = { ...settingsSectionsMeta, title: 'Settings/SettingsSections' } satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;

const RATCHET_SETTINGS = {
  ratchetEnabled: true,
  ratchetReplyToPrComments: true,
  ratchetReviewTriggerMode: 'CHANGES_REQUESTED',
} as const;

const onRatchetUpdate = fn();

const onRatchetCheck = fn();

export const Ratchet: Story = {
  beforeEach: () => {
    onRatchetUpdate.mockClear();
    onRatchetCheck.mockClear();
  },
  render: () => (
    <RatchetSettingsView
      query={loadedStoryQuery(RATCHET_SETTINGS)}
      isSaving={() => false}
      onUpdate={onRatchetUpdate}
      onCheckNow={onRatchetCheck}
      isChecking={false}
    />
  ),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(await canvas.findByLabelText('Review feedback trigger'));
    await userEvent.click(
      await within(document.body).findByRole('option', { name: 'All review feedback' })
    );
    await expect(onRatchetUpdate).toHaveBeenCalledWith({
      ratchetReviewTriggerMode: 'ALL_REVIEW_FEEDBACK',
    });
    await userEvent.click(await canvas.findByRole('button', { name: /^check all prs now$/i }));
    await expect(onRatchetCheck).toHaveBeenCalledOnce();
  },
};

export const RatchetChecking: Story = {
  render: () => (
    <RatchetSettingsView
      query={loadedStoryQuery(RATCHET_SETTINGS)}
      isSaving={(field) => field === 'ratchetEnabled'}
      onUpdate={fn()}
      onCheckNow={fn()}
      isChecking
    />
  ),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByRole('button', { name: 'Checking…' })).toBeDisabled();
    await expect(canvas.getByLabelText('Saving')).toBeVisible();
  },
};

export const Backup: Story = {
  render: () => (
    <DataBackupView
      onExport={fn()}
      isExporting={false}
      importControl={<span>Import control</span>}
    />
  ),
};

/** Export is a mutation: the button shows its pending state until the data arrives. */
export const BackupExporting: Story = {
  render: () => (
    <DataBackupView onExport={fn()} isExporting importControl={<span>Import control</span>} />
  ),
  play: async ({ canvasElement }) => {
    const exporting = await within(canvasElement).findByRole('button', { name: 'Exporting…' });
    await expect(exporting).toBeDisabled();
    await expect(exporting).toHaveAttribute('aria-busy', 'true');
  },
};

const onRemoveWorktrees = fn();

const ORPHANED_WORKTREES = [
  {
    projectName: 'factory-factory',
    path: '/Users/me/factory-factory/worktrees/factory-factory/workspace-abc123',
  },
  {
    projectName: 'factory-factory',
    path: '/Users/me/factory-factory/worktrees/factory-factory/workspace-def456',
  },
];

export const WorktreeCleanup: Story = {
  beforeEach: () => {
    onRemoveWorktrees.mockClear();
  },
  render: () => (
    <WorktreeCleanupView
      query={loadedStoryQuery(ORPHANED_WORKTREES)}
      confirmOpen
      onConfirmOpenChange={fn()}
      onRemove={onRemoveWorktrees}
      isRemoving={false}
    />
  ),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await canvas.findByText('Found 2 orphaned worktrees not used by any active workspace.');
    const dialog = within(document.body);
    await userEvent.click(await dialog.findByRole('button', { name: 'Remove' }));
    await expect(onRemoveWorktrees).toHaveBeenCalledOnce();
  },
};

export const NoOrphanedWorktrees: Story = {
  render: () => (
    <WorktreeCleanupView
      query={loadedStoryQuery([])}
      confirmOpen={false}
      onConfirmOpenChange={fn()}
      onRemove={fn()}
      isRemoving={false}
    />
  ),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await canvas.findByText('No orphaned worktrees found.');
    await expect(
      canvas.getByRole('button', { name: /^remove orphaned worktrees$/i })
    ).toBeDisabled();
  },
};

export const AppInfo: Story = {
  render: () => <AppInfoView query={loadedStoryQuery({ backendPort: 3001 })} frontendPort="5173" />,
};

const factoryConfigViewProps = {
  projectName: 'Alpha',
  editorOpen: false,
  onEditorOpenChange: fn(),
  onSave: fn(),
  isSaving: false,
  saveError: null,
  onRefreshWorkspaces: fn(),
  isRefreshing: false,
};

export const LoadingFactoryConfiguration: Story = {
  render: () => (
    <ProjectFactoryConfigView
      {...factoryConfigViewProps}
      query={{ ...loadingStoryQuery(), isSuccess: false }}
    />
  ),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByRole('button', { name: 'Edit factory configuration' })).toBeDisabled();
    await expect(canvas.getByRole('status')).toHaveTextContent('Loading configuration');
    await expect(canvas.queryByText('Not configured')).not.toBeInTheDocument();
  },
};

export const FailedFactoryConfiguration: Story = {
  render: () => (
    <ProjectFactoryConfigView
      {...factoryConfigViewProps}
      query={{ ...failedStoryQuery('Repository is unreadable'), isSuccess: false }}
    />
  ),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await canvas.findByRole('alert');
    await expect(canvas.getByRole('button', { name: 'Edit factory configuration' })).toBeDisabled();
    await expect(canvas.queryByText('Not configured')).not.toBeInTheDocument();
  },
};

export const RefreshingFactoryWorkspaces: Story = {
  render: () => (
    <ProjectFactoryConfigView
      {...factoryConfigViewProps}
      query={{
        ...loadedStoryQuery({ scripts: { run: 'pnpm dev', setup: 'pnpm install' } }),
        isSuccess: true,
      }}
      isRefreshing
    />
  ),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByText('Configured')).toBeVisible();
    await expect(canvas.getByRole('button', { name: /refresh workspaces/i })).toBeDisabled();
  },
};

export const FailedRatchetSettings: Story = {
  render: () => (
    <RatchetSettingsView
      query={failedStoryQuery('Request rejected: userSettings.get')}
      isSaving={() => false}
      onUpdate={fn()}
      onCheckNow={fn()}
      isChecking={false}
    />
  ),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByRole('alert')).toHaveTextContent(
      "Couldn't load PR update settings"
    );
    await expect(canvas.getByRole('button', { name: 'Retry' })).toBeEnabled();
    await expect(canvas.queryByRole('switch')).not.toBeInTheDocument();
    await expect(canvas.queryByRole('combobox')).not.toBeInTheDocument();
  },
};
