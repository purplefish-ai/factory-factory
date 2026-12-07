import type { Meta, StoryObj } from '@storybook/react';
import { expect, fn, userEvent, within } from 'storybook/test';
import { AppInfoView } from './app-info-section';
import { DataBackupView } from './data-backup-section';
import { IdeSettingsView } from './ide-settings-section';
import { NewProjectDirectoryView } from './new-project-directory-section';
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

const onIdeChange = fn();
const onSaveIdeCommand = fn();
const onTestIdeCommand = fn();

const ideViewProps = {
  configuringCustomIde: false,
  commandDraft: null,
  onCommandDraftChange: fn(),
  onIdeChange,
  onSaveCommand: onSaveIdeCommand,
  onTestCommand: onTestIdeCommand,
  isSaving: () => false,
  isSubmitting: false,
  isTesting: false,
};

const customIdeQuery = loadedStoryQuery({
  preferredIde: 'custom',
  customIdeCommand: 'code-insiders {workspace}',
});

export const IdeView: Story = {
  beforeEach: () => {
    onIdeChange.mockClear();
  },
  render: () => (
    <IdeSettingsView
      {...ideViewProps}
      query={loadedStoryQuery({ preferredIde: 'cursor', customIdeCommand: null })}
    />
  ),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.queryByLabelText(/^custom command$/i)).not.toBeInTheDocument();
    await userEvent.click(await canvas.findByLabelText('Preferred IDE'));
    await userEvent.click(await within(document.body).findByRole('option', { name: 'VS Code' }));
    await expect(onIdeChange).toHaveBeenCalledWith('vscode');
  },
};

/** A saved custom command, and an unsaved edit to it that Save and Test use. */
export const IdeViewCustomCommand: Story = {
  beforeEach: () => {
    onSaveIdeCommand.mockClear();
    onTestIdeCommand.mockClear();
  },
  render: () => (
    <IdeSettingsView {...ideViewProps} query={customIdeQuery} commandDraft="  zed {workspace} " />
  ),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByLabelText('Preferred IDE')).toHaveTextContent('Custom');
    await expect(canvas.getByRole('textbox', { name: /^custom command$/i })).toHaveValue(
      '  zed {workspace} '
    );
    await userEvent.click(canvas.getByRole('button', { name: 'Save' }));
    await expect(onSaveIdeCommand).toHaveBeenCalledWith('zed {workspace}');
    await userEvent.click(canvas.getByRole('button', { name: 'Test' }));
    await expect(onTestIdeCommand).toHaveBeenCalledWith('  zed {workspace} ');
  },
};

/** Saving keeps the field editable, so it keeps focus; Save shows the write. */
export const IdeViewSaving: Story = {
  render: () => (
    <IdeSettingsView
      {...ideViewProps}
      query={customIdeQuery}
      isSaving={(field) => field === 'customIdeCommand'}
      isSubmitting
    />
  ),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByRole('button', { name: 'Saving…' })).toBeDisabled();
    await expect(canvas.getByLabelText('Saving')).toBeVisible();
    await expect(canvas.getByRole('textbox', { name: /^custom command$/i })).toBeEnabled();
    await expect(canvas.getByRole('button', { name: 'Test' })).toBeEnabled();
  },
};

export const IdeViewTesting: Story = {
  render: () => <IdeSettingsView {...ideViewProps} query={customIdeQuery} isTesting />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByRole('button', { name: 'Testing…' })).toBeDisabled();
    await expect(canvas.getByRole('button', { name: 'Save' })).toBeEnabled();
  },
};

/** Custom chosen before any command is saved: the saved IDE stays in effect until Save. */
export const IdeViewFirstCustomSetup: Story = {
  render: () => (
    <IdeSettingsView
      {...ideViewProps}
      query={loadedStoryQuery({ preferredIde: 'vscode', customIdeCommand: null })}
      configuringCustomIde
      commandDraft="   "
    />
  ),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByLabelText('Preferred IDE')).toHaveTextContent('Custom');
    await expect(canvas.getByRole('button', { name: 'Save' })).toBeDisabled();
    await expect(canvas.getByRole('button', { name: 'Test' })).toBeDisabled();
  },
};

export const LoadingIdeSettings: Story = {
  render: () => <IdeSettingsView {...ideViewProps} query={loadingStoryQuery()} />,
  play: async ({ canvasElement }) => {
    await expect(within(canvasElement).queryByLabelText('Preferred IDE')).not.toBeInTheDocument();
  },
};

export const FailedIdeSettings: Story = {
  render: () => (
    <IdeSettingsView
      {...ideViewProps}
      query={failedStoryQuery('Request rejected: userSettings.get')}
    />
  ),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByRole('alert')).toHaveTextContent("Couldn't load IDE settings");
    await expect(canvas.getByRole('button', { name: 'Retry' })).toBeEnabled();
    await expect(canvas.queryByRole('combobox')).not.toBeInTheDocument();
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

const onNewProjectDirectorySave = fn();
const onNewProjectDirectoryReset = fn();

const newProjectDirectoryViewProps = {
  draft: null,
  onDraftChange: fn(),
  onSave: onNewProjectDirectorySave,
  onReset: onNewProjectDirectoryReset,
  isSaving: () => false,
  isSubmitting: false,
};

/** Nothing saved: the built-in folder is used, so there is nothing to reset. */
export const NewProjectDirectoryDefault: Story = {
  render: () => (
    <NewProjectDirectoryView
      {...newProjectDirectoryViewProps}
      query={loadedStoryQuery({ newProjectDirectory: null })}
    />
  ),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByRole('button', { name: 'Save' })).toBeDisabled();
    await expect(canvas.queryByRole('button', { name: 'Reset' })).not.toBeInTheDocument();
  },
};

/** A saved directory, which Reset clears. */
export const NewProjectDirectorySaved: Story = {
  beforeEach: () => {
    onNewProjectDirectoryReset.mockClear();
  },
  render: () => (
    <NewProjectDirectoryView
      {...newProjectDirectoryViewProps}
      query={loadedStoryQuery({ newProjectDirectory: '/Users/ada/code' })}
    />
  ),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByRole('button', { name: 'Reset' }));
    await expect(onNewProjectDirectoryReset).toHaveBeenCalled();
  },
};

/** An unsaved edit that Save will store. */
export const NewProjectDirectoryEdited: Story = {
  beforeEach: () => {
    onNewProjectDirectorySave.mockClear();
  },
  render: () => (
    <NewProjectDirectoryView
      {...newProjectDirectoryViewProps}
      draft="  ~/code  "
      query={loadedStoryQuery({ newProjectDirectory: null })}
    />
  ),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByRole('button', { name: 'Save' }));
    await expect(onNewProjectDirectorySave).toHaveBeenCalledWith('~/code');
  },
};

export const NewProjectDirectoryLoading: Story = {
  render: () => (
    <NewProjectDirectoryView {...newProjectDirectoryViewProps} query={loadingStoryQuery()} />
  ),
};

export const NewProjectDirectoryFailed: Story = {
  render: () => (
    <NewProjectDirectoryView
      {...newProjectDirectoryViewProps}
      query={failedStoryQuery("Couldn't reach the server.")}
    />
  ),
};
