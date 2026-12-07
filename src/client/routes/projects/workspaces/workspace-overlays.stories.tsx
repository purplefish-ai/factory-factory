import type { Meta, StoryObj } from '@storybook/react';
import { useState } from 'react';
import { expect, userEvent, within } from 'storybook/test';
import { ArchivingOverlay, ScriptFailedBanner, SetupProgressBanner } from './workspace-overlays';

const meta = {
  title: 'Workspace/Overlays',
  component: ArchivingOverlay,
  parameters: {
    layout: 'fullscreen',
  },
  decorators: [
    (Story) => (
      <div className="relative h-screen w-screen bg-background">
        <div className="p-8 text-muted-foreground">
          <h1 className="text-2xl font-bold mb-4">Workspace Content Below</h1>
          <p>This represents the workspace content that would be behind the overlay.</p>
        </div>
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof ArchivingOverlay>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Archiving: Story = {
  render: () => <ArchivingOverlay />,
  play: async ({ canvasElement }) => {
    await expect(within(canvasElement).getByRole('status')).toHaveTextContent('Archiving…');
  },
};

export const SetupInProgress: Story = {
  render: () => <SetupProgressBanner message="Running init script..." />,
  play: async ({ canvasElement }) => {
    await expect(within(canvasElement).getByRole('status')).toHaveTextContent(
      'Running init script...'
    );
  },
};

export const ScriptFailedLongMessage: Story = {
  render: () => (
    <ScriptFailedBanner
      retryAvailability={{ status: 'AVAILABLE' }}
      workspaceId="test-workspace"
      initErrorMessage="Command failed: pnpm install --filter very-long-package-name --reporter append-only because the generated lockfile checksum did not match the expected workspace state after bootstrap and postinstall hooks"
      initOutput="Installing dependencies...\npnpm install\nERR_PNPM_RECURSIVE_EXEC_FIRST_FAIL"
    />
  ),
};

export const SetupFailureWithArchivePrefix: Story = {
  render: () => (
    <ScriptFailedBanner
      workspaceId="test-workspace"
      archiveIncomplete={false}
      initErrorMessage="Archive incomplete: bootstrap could not unpack dependencies"
      initOutput={null}
      retryAvailability={{ status: 'AVAILABLE' }}
    />
  ),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByText(/^Init script failed: Archive incomplete:/)).toBeInTheDocument();
    await expect(canvas.getByRole('button', { name: 'Retry' })).toBeEnabled();
  },
};

export const DismissibleScriptFailure: Story = {
  parameters: {
    docs: {
      description: {
        story:
          'Script failures have one workspace-level banner with retry, output, and dismissal controls. The chat does not repeat this banner.',
      },
    },
  },
  render: () => {
    const [dismissed, setDismissed] = useState(false);
    return dismissed ? (
      <div />
    ) : (
      <ScriptFailedBanner
        retryAvailability={{ status: 'AVAILABLE' }}
        workspaceId="test-workspace"
        initErrorMessage="Init script failed"
        initOutput="Setup exited with code 1"
        showDismiss
        onDismiss={() => setDismissed(true)}
      />
    );
  },
};

export const ScriptFailureWithManualDispatch: Story = {
  render: () => {
    const [dispatched, setDispatched] = useState(false);
    return (
      <>
        <ScriptFailedBanner
          retryAvailability={{ status: 'AVAILABLE' }}
          workspaceId="test-workspace"
          initErrorMessage="Setup failed; the worktree is available"
          initOutput="Setup exited with code 1"
          showPlay
          onPlay={() => setDispatched(true)}
        />
        {dispatched && <p className="p-4">Queued messages resumed.</p>}
      </>
    );
  },
};

export const EventInitialUnresolved: Story = {
  render: () => (
    <ScriptFailedBanner
      workspaceId="test-workspace"
      initErrorMessage="Setup exited with code 1"
      initOutput="Saved setup output"
      retryAvailability={{
        status: 'BLOCKED',
        reason: 'INITIAL_UNRESOLVED',
        explanation: 'Event initial delivery is unresolved. Setup cannot be retried yet.',
      }}
    />
  ),
};
export const ArchiveIncomplete: Story = {
  parameters: {
    docs: {
      description: {
        story:
          'An archive whose worktree removal failed. The message stands on its own, and setup cannot be retried; archiving again finishes it.',
      },
    },
  },
  render: () => (
    <ScriptFailedBanner
      workspaceId="test-workspace"
      archiveIncomplete
      initErrorMessage="Archive incomplete: Failed to delete worktree: git worktree remove timed out after 300000ms. Archive again to finish."
      initOutput="Saved setup output"
      retryAvailability={{
        status: 'BLOCKED',
        reason: 'ARCHIVE_INCOMPLETE',
        explanation:
          'The archive did not finish, so setup cannot be retried. Archive the workspace again to finish.',
      }}
    />
  ),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(
      canvas.getByText(/^Archive incomplete: Failed to delete worktree/)
    ).toBeInTheDocument();
    await expect(canvas.queryByText(/Init script failed/)).not.toBeInTheDocument();
    await expect(canvas.queryByRole('button', { name: /Retry/ })).not.toBeInTheDocument();
  },
};
export const UnknownRetryAuthority: Story = {
  render: () => (
    <ScriptFailedBanner
      workspaceId="test-workspace"
      initErrorMessage="Setup exited with code 1"
      initOutput="Saved setup output"
    />
  ),
};

export const ArchivingDark: Story = { ...Archiving, globals: { theme: 'dark' } };

export const ScriptOutputLight: Story = {
  ...ScriptFailedLongMessage,
  globals: { theme: 'light' },
  play: async ({ canvasElement }) => {
    await userEvent.click(within(canvasElement).getByRole('button', { name: 'Show output' }));
    await expect(within(canvasElement).getByText(/Installing dependencies/)).toBeVisible();
  },
};

export const ScriptOutputDark: Story = { ...ScriptOutputLight, globals: { theme: 'dark' } };
export const ScriptOutputHighContrast: Story = {
  ...ScriptOutputLight,
  globals: { theme: 'dark', colorScheme: 'high-contrast' },
};
