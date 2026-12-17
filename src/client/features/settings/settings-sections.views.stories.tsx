import type { Meta, StoryObj } from '@storybook/react';
import { expect, fn, userEvent, within } from 'storybook/test';
import { StatusCallout } from '@/client/components/status-callout';
import { DEFAULT_TICKET_DISPATCH_PROMPT } from '@/shared/issue-start-prompt';
import { AdversarialReviewView } from './adversarial-review-section';
import { AppInfoView } from './app-info-section';
import { ChildWorkspaceSettingsView } from './child-workspace-settings-section';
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
import { TicketDispatchSettingsView } from './ticket-dispatch-settings-section';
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
  render: () => (
    <AppInfoView
      query={loadedStoryQuery({ backendPort: 3001, environment: 'development' })}
      frontendPort="5173"
    />
  ),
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

const onChildWorkspacesUpdate = fn();

export const ChildWorkspacesView: Story = {
  beforeEach: () => {
    onChildWorkspacesUpdate.mockClear();
  },
  render: () => (
    <ChildWorkspaceSettingsView
      query={loadedStoryQuery({ childWorkspacesEnabled: true })}
      isSaving={() => false}
      onUpdate={onChildWorkspacesUpdate}
    />
  ),
  play: async ({ canvasElement }) => {
    const toggle = await within(canvasElement).findByRole('switch', {
      name: 'Enable child workspaces',
    });
    await expect(toggle).toBeChecked();
    await userEvent.click(toggle);
    await expect(onChildWorkspacesUpdate).toHaveBeenCalledWith({ childWorkspacesEnabled: false });
  },
};

/** The switch stays usable while its write runs; the row shows the save. */
export const ChildWorkspacesViewSaving: Story = {
  render: () => (
    <ChildWorkspaceSettingsView
      query={loadedStoryQuery({ childWorkspacesEnabled: false })}
      isSaving={(field) => field === 'childWorkspacesEnabled'}
      onUpdate={fn()}
    />
  ),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const toggle = canvas.getByRole('switch', { name: 'Enable child workspaces' });
    await expect(toggle).not.toBeChecked();
    await expect(toggle).toBeEnabled();
    await expect(canvas.getByRole('status', { name: 'Saving' })).toBeVisible();
  },
};

export const LoadingChildWorkspacesView: Story = {
  render: () => (
    <ChildWorkspaceSettingsView
      query={loadingStoryQuery()}
      isSaving={() => false}
      onUpdate={fn()}
    />
  ),
  play: async ({ canvasElement }) => {
    await expect(within(canvasElement).queryByRole('switch')).not.toBeInTheDocument();
  },
};

export const FailedChildWorkspacesView: Story = {
  render: () => (
    <ChildWorkspaceSettingsView
      query={failedStoryQuery('Request rejected: userSettings.get')}
      isSaving={() => false}
      onUpdate={fn()}
    />
  ),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByRole('alert')).toHaveTextContent(
      "Couldn't load child workspace settings"
    );
    await expect(canvas.getByRole('button', { name: 'Retry' })).toBeEnabled();
    await expect(canvas.queryByRole('switch')).not.toBeInTheDocument();
  },
};

const onTicketPromptDraftChange = fn();
const onSaveTicketPrompt = fn();
const onResetTicketPrompt = fn();

const ticketDispatchViewProps = {
  draft: null,
  onDraftChange: onTicketPromptDraftChange,
  onSave: onSaveTicketPrompt,
  onReset: onResetTicketPrompt,
  isSaving: () => false,
  isSubmitting: false,
};

const customTicketPromptQuery = loadedStoryQuery({
  ticketDispatchPrompt: 'Implement the ticket and run tests.',
});

/** The default prompt: nothing to save or reset until it is edited. */
export const TicketDispatchView: Story = {
  beforeEach: () => {
    onTicketPromptDraftChange.mockClear();
  },
  render: () => (
    <TicketDispatchSettingsView
      {...ticketDispatchViewProps}
      query={loadedStoryQuery({ ticketDispatchPrompt: null })}
    />
  ),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const input = canvas.getByLabelText('Prompt');
    await expect(input).toHaveValue(DEFAULT_TICKET_DISPATCH_PROMPT);
    await expect(canvas.getByRole('button', { name: 'Save prompt' })).toBeDisabled();
    await expect(canvas.getByRole('button', { name: 'Reset to default' })).toBeDisabled();
    await userEvent.type(input, '!');
    await expect(onTicketPromptDraftChange).toHaveBeenCalledWith(
      `${DEFAULT_TICKET_DISPATCH_PROMPT}!`
    );
  },
};

/** A saved custom prompt and an unsaved edit: Save sends it trimmed. */
export const TicketDispatchViewDraft: Story = {
  beforeEach: () => {
    onSaveTicketPrompt.mockClear();
    onResetTicketPrompt.mockClear();
  },
  render: () => (
    <TicketDispatchSettingsView
      {...ticketDispatchViewProps}
      query={customTicketPromptQuery}
      draft="  Handle carefully.  "
    />
  ),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByLabelText('Prompt')).toHaveValue('  Handle carefully.  ');
    await userEvent.click(canvas.getByRole('button', { name: 'Save prompt' }));
    await expect(onSaveTicketPrompt).toHaveBeenCalledWith('Handle carefully.');
    await userEvent.click(canvas.getByRole('button', { name: 'Reset to default' }));
    await expect(onResetTicketPrompt).toHaveBeenCalledOnce();
  },
};

/** Saving keeps the prompt editable, so it keeps focus; Save shows the write. */
export const TicketDispatchViewSaving: Story = {
  render: () => (
    <TicketDispatchSettingsView
      {...ticketDispatchViewProps}
      query={customTicketPromptQuery}
      draft="Handle carefully."
      isSaving={(field) => field === 'ticketDispatchPrompt'}
      isSubmitting
    />
  ),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByRole('button', { name: 'Saving…' })).toBeDisabled();
    await expect(canvas.getByRole('button', { name: 'Reset to default' })).toBeDisabled();
    await expect(canvas.getByRole('status', { name: 'Saving' })).toBeVisible();
    await expect(canvas.getByLabelText('Prompt')).toBeEnabled();
  },
};

export const FailedTicketDispatchView: Story = {
  render: () => (
    <TicketDispatchSettingsView
      {...ticketDispatchViewProps}
      query={failedStoryQuery('Request rejected: userSettings.get')}
    />
  ),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByRole('alert')).toHaveTextContent(
      "Couldn't load ticket dispatch settings"
    );
    await expect(canvas.queryByRole('textbox')).not.toBeInTheDocument();
  },
};

const onAdversarialReviewUpdate = fn();

const adversarialReviewViewProps = {
  claudeModels: [
    { value: 'default', label: 'Default — Opus 4.8 (1M)' },
    { value: 'sonnet', label: 'Sonnet 5' },
  ],
  codexModels: [
    { value: 'default', label: 'Default' },
    { value: 'gpt-test', label: 'Test Codex Model' },
  ],
  renderProviderWarning: () => null,
  isSaving: () => false,
  onUpdate: onAdversarialReviewUpdate,
};

const adversarialReviewQuery = loadedStoryQuery({
  reviewerSessionProvider: 'CODEX' as const,
  reviewerClaudeModel: null,
  reviewerCodexModel: 'gpt-test',
  postReviewToGitHub: true,
  maxConcurrentChildReviews: 3,
});

export const AdversarialReview: Story = {
  beforeEach: () => {
    onAdversarialReviewUpdate.mockClear();
  },
  render: () => (
    <AdversarialReviewView {...adversarialReviewViewProps} query={adversarialReviewQuery} />
  ),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByLabelText('Reviewer provider')).toHaveTextContent('Codex');
    await expect(canvas.getByLabelText('Claude reviewer model')).toHaveTextContent('Sonnet 5');
    await userEvent.click(canvas.getByLabelText('Codex reviewer model'));
    await userEvent.click(await within(document.body).findByRole('option', { name: 'Default' }));
    await expect(onAdversarialReviewUpdate).toHaveBeenCalledWith({ reviewerCodexModel: 'default' });
    await userEvent.click(canvas.getByRole('switch', { name: 'Post reviews to GitHub' }));
    await expect(onAdversarialReviewUpdate).toHaveBeenCalledWith({ postReviewToGitHub: false });
  },
};

/** The selected provider's CLI warning renders below the provider select. */
export const AdversarialReviewProviderWarning: Story = {
  render: () => (
    <AdversarialReviewView
      {...adversarialReviewViewProps}
      query={adversarialReviewQuery}
      renderProviderWarning={(provider) => (
        <StatusCallout
          tone="warning"
          title={`${provider === 'CODEX' ? 'Codex' : 'Claude'} is not authenticated`}
        >
          Open the setup terminal in Settings to sign in.
        </StatusCallout>
      )}
    />
  ),
  play: async ({ canvasElement }) => {
    await expect(
      await within(canvasElement).findByText('Codex is not authenticated')
    ).toBeVisible();
  },
};

/** Without a catalog, or for a model it no longer lists, the saved value shows as is. */
export const AdversarialReviewSavedModelOutsideCatalog: Story = {
  render: () => (
    <AdversarialReviewView
      {...adversarialReviewViewProps}
      query={loadedStoryQuery({
        reviewerSessionProvider: 'CLAUDE' as const,
        reviewerClaudeModel: 'claude-retired',
        reviewerCodexModel: null,
        postReviewToGitHub: false,
        maxConcurrentChildReviews: 3,
      })}
      codexModels={undefined}
      isSaving={(field) => field === 'reviewerSessionProvider'}
    />
  ),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByLabelText('Claude reviewer model')).toHaveTextContent(
      'claude-retired'
    );
    await expect(canvas.getByLabelText('Codex reviewer model')).toHaveTextContent('default');
    await expect(canvas.getByRole('switch', { name: 'Post reviews to GitHub' })).not.toBeChecked();
    await expect(canvas.getByRole('status', { name: 'Saving' })).toBeVisible();
  },
};

export const FailedAdversarialReviewSettings: Story = {
  render: () => (
    <AdversarialReviewView
      {...adversarialReviewViewProps}
      query={failedStoryQuery('Request rejected: userSettings.get')}
    />
  ),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByRole('alert')).toHaveTextContent(
      "Couldn't load adversarial review settings"
    );
    await expect(canvas.queryByRole('combobox')).not.toBeInTheDocument();
    await expect(canvas.queryByRole('switch')).not.toBeInTheDocument();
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
