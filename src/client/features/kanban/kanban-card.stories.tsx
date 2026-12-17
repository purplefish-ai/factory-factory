import type { Meta, StoryObj } from '@storybook/react';
import { expect, fireEvent, fn, userEvent, waitFor, within } from 'storybook/test';
import type { WorkspacePullRequest } from '@/shared/workspace-pr';
import { deriveWorkspacePRSummary } from '@/shared/workspace-pr-summary';
import type { WorkspaceWithKanban } from './kanban-card';
import { KanbanCard } from './kanban-card';
import { baseWorkspace } from './kanban-card.story-fixtures';

const meta = {
  title: 'Board/KanbanCard',
  component: KanbanCard,
  parameters: {
    layout: 'centered',
    nextjs: {
      appDirectory: true,
    },
  },
  tags: ['autodocs'],
  decorators: [
    (Story) => (
      <div className="w-[380px]">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof KanbanCard>;

export default meta;
type Story = StoryObj<typeof meta>;

export const ConversationSummary: Story = {
  args: {
    projectSlug: 'my-project',
    workspace: {
      ...baseWorkspace,
      name: 'Clearer workspace names and summaries',
      conversationSummary: {
        title: 'Clearer workspace names and summaries',
        branch: 'workspace-discoverability',
        summary:
          'Tested a small model on this conversation. Summary wording needs refinement before implementation. Next we will compare the results across longer conversations.',
        sidebarSummary: 'Evaluating conversation summaries',
        generatedAt: '2026-10-31T12:00:00.000Z',
        sourceSessionId: 's',
        sourceMessageId: 'm',
      },
    },
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const more = await canvas.findByRole('button', { name: 'Show more' });
    const summary = canvas.getByText(/Tested a small model/);
    await expect(summary.scrollHeight).toBeGreaterThan(summary.clientHeight);
    await userEvent.click(more);
    await expect(more).toHaveAttribute('aria-expanded', 'true');
    await expect(summary.scrollHeight).toBe(summary.clientHeight);
    await userEvent.click(canvas.getByRole('button', { name: 'Show less' }));
    await expect(more).toHaveAttribute('aria-expanded', 'false');
  },
};

/** Keep the cached legacy fields and the attached collection consistent. */
function withPR(overrides: Partial<WorkspaceWithKanban>): WorkspaceWithKanban {
  const workspace = { ...baseWorkspace, ...overrides };
  const pr: WorkspacePullRequest = {
    id: `pr-${workspace.prNumber}`,
    url: workspace.prUrl!,
    number: workspace.prNumber,
    title: workspace.name,
    headRefName: workspace.branchName,
    baseRefName: 'main',
    state: workspace.prState,
    reviewState:
      workspace.prState === 'APPROVED' || workspace.prState === 'CHANGES_REQUESTED'
        ? workspace.prState
        : null,
    ciStatus: workspace.prCiStatus,
    hasMergeConflict: false,
    syncedAt: null,
  };
  return {
    ...workspace,
    prs: [pr],
    prSummary: deriveWorkspacePRSummary([pr], workspace.ratchetEnabled),
  };
}

export const NoPR: Story = {
  args: {
    workspace: baseWorkspace,
    projectSlug: 'my-project',
  },
};

export const GitHubIssue: Story = {
  args: {
    workspace: {
      ...baseWorkspace,
      name: 'Fix session timeout handling',
      githubIssueNumber: 1905,
      githubIssueUrl: 'https://github.com/example/repo/issues/1905',
    },
    projectSlug: 'my-project',
  },
};

export const LinearIssue: Story = {
  args: {
    workspace: {
      ...baseWorkspace,
      name: 'Add SSO configuration',
      linearIssueId: 'linear-42',
      linearIssueIdentifier: 'ENG-42',
      linearIssueUrl: 'https://linear.app/example/issue/ENG-42',
    },
    projectSlug: 'my-project',
  },
};

/** With both issue providers linked, the card labels and opens the Linear issue. */
export const BothIssueProviders: Story = {
  args: {
    workspace: {
      ...baseWorkspace,
      name: 'Add SSO configuration',
      githubIssueNumber: 1905,
      githubIssueUrl: 'https://github.com/example/repo/issues/1905',
      linearIssueId: 'linear-42',
      linearIssueIdentifier: 'ENG-42',
      linearIssueUrl: 'https://linear.app/example/issue/ENG-42',
    },
    projectSlug: 'my-project',
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const issue = canvas.getByRole('link', { name: 'Open issue ENG-42' });
    await expect(issue).toHaveAttribute('href', 'https://linear.app/example/issue/ENG-42');
    await expect(issue).toHaveAttribute('target', '_blank');
    await expect(canvas.queryByText('#1905')).toBeNull();
  },
};

export const IssueAndPRWithCIRunning: Story = {
  args: {
    workspace: withPR({
      name: 'Tighten Kanban card styling',
      githubIssueNumber: 1905,
      githubIssueUrl: 'https://github.com/example/repo/issues/1905',
      prUrl: 'https://github.com/example/repo/pull/57',
      prNumber: 57,
      prState: 'DRAFT',
      prCiStatus: 'PENDING',
      flowPhase: 'CI_WAIT',
      ciObservation: 'CHECKS_PENDING',
      statusReason: {
        code: 'WAITING_FOR_CI',
        label: 'Waiting for CI',
        tone: 'waiting',
        needsUser: false,
      },
    }),
    projectSlug: 'my-project',
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByRole('link', { name: 'Open issue #1905' })).toHaveAttribute(
      'href',
      'https://github.com/example/repo/issues/1905'
    );
    await expect(canvas.getByRole('button', { name: /^Pull requests: / })).toBeVisible();
    // The card link is stretched over the card; no control is nested inside it.
    await expect(
      [...canvasElement.querySelectorAll('a, button')].filter(
        (control) => control.parentElement?.closest('a, button') !== null
      )
    ).toEqual([]);
  },
};

export const DraftPR: Story = {
  args: {
    workspace: withPR({
      prUrl: 'https://github.com/example/repo/pull/42',
      prNumber: 42,
      prState: 'DRAFT',
    }),
    projectSlug: 'my-project',
  },
};

export const OpenPR: Story = {
  args: {
    workspace: withPR({
      prUrl: 'https://github.com/example/repo/pull/43',
      prNumber: 43,
      prState: 'OPEN',
      prCiStatus: 'PENDING',
    }),
    projectSlug: 'my-project',
  },
};

export const ChangesRequested: Story = {
  args: {
    workspace: withPR({
      name: 'Fix login validation',
      prUrl: 'https://github.com/example/repo/pull/44',
      prNumber: 44,
      prState: 'CHANGES_REQUESTED',
      prCiStatus: 'SUCCESS',
    }),
    projectSlug: 'my-project',
  },
};

export const Approved: Story = {
  args: {
    workspace: withPR({
      name: 'Add password reset flow',
      prUrl: 'https://github.com/example/repo/pull/45',
      prNumber: 45,
      prState: 'APPROVED',
      prCiStatus: 'SUCCESS',
    }),
    projectSlug: 'my-project',
  },
};

export const Merged: Story = {
  args: {
    workspace: withPR({
      name: 'Implement MFA support',
      prUrl: 'https://github.com/example/repo/pull/46',
      prNumber: 46,
      prState: 'MERGED',
      kanbanColumn: 'DONE',
    }),
    projectSlug: 'my-project',
  },
};

export const MergedWithBackgroundProcesses: Story = {
  args: {
    workspace: withPR({
      name: 'Dev server still up after merge',
      prUrl: 'https://github.com/example/repo/pull/48',
      prNumber: 48,
      prState: 'MERGED',
      runScriptStatus: 'RUNNING',
      kanbanColumn: 'DONE',
      statusReason: {
        code: 'MERGED',
        label: 'Merged',
        tone: 'merged',
        needsUser: false,
      },
    }),
    projectSlug: 'my-project',
  },
};

export const Closed: Story = {
  args: {
    workspace: withPR({
      name: 'Deprecated feature branch',
      prUrl: 'https://github.com/example/repo/pull/47',
      prNumber: 47,
      prState: 'CLOSED',
      kanbanColumn: 'DONE',
      statusReason: { code: 'PR_CLOSED', label: 'PR closed', tone: 'danger', needsUser: false },
    }),
    projectSlug: 'my-project',
  },
};

export const Archived: Story = {
  args: {
    workspace: withPR({
      name: 'Archived workspace',
      prUrl: 'https://github.com/example/repo/pull/50',
      prNumber: 50,
      prState: 'MERGED',
      status: 'ARCHIVED',
      kanbanColumn: 'DONE',
    }),
    projectSlug: 'my-project',
  },
};

export const ArchivedInWaiting: Story = {
  args: {
    workspace: withPR({
      name: 'Archived with open PR',
      prUrl: 'https://github.com/example/repo/pull/51',
      prNumber: 51,
      prState: 'OPEN',
      status: 'ARCHIVED',
      kanbanColumn: 'WAITING',
    }),
    projectSlug: 'my-project',
  },
};

export const Working: Story = {
  args: {
    workspace: withPR({
      name: 'Active coding session',
      isWorking: true,
      statusReason: {
        code: 'AGENT_WORKING',
        label: 'Agent working',
        tone: 'working',
        needsUser: false,
      },
      prState: 'OPEN',
      prUrl: 'https://github.com/example/repo/pull/48',
      prNumber: 48,
    }),
    projectSlug: 'my-project',
  },
};

export const Provisioning: Story = {
  args: {
    workspace: {
      ...baseWorkspace,
      name: 'New workspace',
      status: 'PROVISIONING',
      branchName: null,
    },
    projectSlug: 'my-project',
  },
};

export const WaitingToSetUp: Story = {
  args: {
    workspace: {
      ...baseWorkspace,
      name: 'Queued child workspace',
      status: 'NEW',
      branchName: null,
      initQueuePosition: 2,
      statusReason: {
        code: 'WAITING_FOR_SETUP',
        label: 'Waiting to set up (2 ahead)',
        tone: 'neutral',
        needsUser: false,
      },
    },
    projectSlug: 'my-project',
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByText('Waiting to set up (2 ahead)')).toBeInTheDocument();
  },
};

export const SetupFailed: Story = {
  args: {
    workspace: {
      ...baseWorkspace,
      name: 'Workspace needing setup recovery',
      status: 'FAILED',
      kanbanColumn: 'WAITING',
      worktreePath: null,
      branchName: null,
      initErrorMessage:
        'Git could not create the worktree. Resolve the repository error and retry setup.',
      statusReason: {
        code: 'SETUP_FAILED',
        label: 'Setup failed',
        tone: 'danger',
        needsUser: true,
      },
      isWorking: false,
    },
    projectSlug: 'my-project',
  },
};

export const RatchetOnProcessing: Story = {
  args: {
    workspace: withPR({
      name: 'Ratchet fixing CI',
      prState: 'OPEN',
      prUrl: 'https://github.com/example/repo/pull/50',
      prNumber: 50,
      prCiStatus: 'FAILURE',
      ratchetState: 'CI_FAILED',
    }),
    projectSlug: 'my-project',
  },
};

export const RatchetReviewPending: Story = {
  args: {
    workspace: withPR({
      name: 'Ratchet addressing reviews',
      prState: 'CHANGES_REQUESTED',
      prUrl: 'https://github.com/example/repo/pull/51',
      prNumber: 51,
      prCiStatus: 'SUCCESS',
      ratchetState: 'REVIEW_PENDING',
    }),
    projectSlug: 'my-project',
  },
};

export const RatchetReady: Story = {
  args: {
    workspace: withPR({
      name: 'Ratchet ready to merge',
      prState: 'APPROVED',
      prUrl: 'https://github.com/example/repo/pull/52',
      prNumber: 52,
      prCiStatus: 'SUCCESS',
      ratchetState: 'READY',
    }),
    projectSlug: 'my-project',
  },
};

export const RatchetOff: Story = {
  args: {
    workspace: withPR({
      name: 'Ratchet disabled',
      ratchetEnabled: false,
      ratchetState: 'CI_FAILED',
      prState: 'OPEN',
      prUrl: 'https://github.com/example/repo/pull/53',
      prNumber: 53,
    }),
    projectSlug: 'my-project',
  },
};

export const AllPRStates: Story = {
  decorators: [
    () => (
      <div className="flex flex-wrap gap-4">
        {(['DRAFT', 'OPEN', 'CHANGES_REQUESTED', 'APPROVED', 'MERGED', 'CLOSED'] as const).map(
          (state, index) => (
            <div key={state} className="w-[380px]">
              <KanbanCard
                workspace={withPR({
                  prState: state,
                  prNumber: index + 1,
                  prUrl: `https://github.com/example/repo/pull/${index + 1}`,
                })}
                projectSlug="demo"
              />
            </div>
          )
        )}
      </div>
    ),
  ],
  args: {
    workspace: baseWorkspace,
    projectSlug: 'demo',
  },
};

/** A mocked save keeps the inline name read-only until reconciliation completes. */
/** A PR-updates toggle in flight: the wrench is busy and shows the shared spinner. */
export const RatchetTogglePending: Story = {
  args: {
    workspace: baseWorkspace,
    projectSlug: 'my-project',
    onToggleRatcheting: fn(),
    isTogglePending: true,
  },
  play: async ({ canvasElement }) => {
    const toggle = within(canvasElement).getByRole('button', { name: /PR updates/ });
    await expect(toggle).toBeDisabled();
    await expect(toggle).toHaveAttribute('aria-busy', 'true');
    await expect(toggle.querySelector('[data-slot=spinner]')).toBeVisible();
  },
};

/**
 * Selection mode: a labelled checkbox replaces the link, the card's own actions
 * hide, and a click anywhere toggles selection (shift-click asks for a range).
 */
export const SelectionMode: Story = {
  args: {
    workspace: baseWorkspace,
    projectSlug: 'my-project',
    onArchive: fn(),
    selectionMode: true,
    selected: false,
    onToggleSelected: fn(),
  },
  play: async ({ canvasElement, args }) => {
    const canvas = within(canvasElement);
    const checkbox = canvas.getByRole('checkbox', { name: `Select ${baseWorkspace.name}` });
    await expect(checkbox).not.toBeChecked();
    await expect(canvas.queryByRole('link')).not.toBeInTheDocument();
    await expect(
      canvas.queryByRole('button', { name: 'Archive workspace' })
    ).not.toBeInTheDocument();
    await userEvent.click(canvas.getByText(baseWorkspace.name));
    await expect(args.onToggleSelected).toHaveBeenLastCalledWith(baseWorkspace.id, false);
    await fireEvent.click(checkbox, { shiftKey: true });
    await expect(args.onToggleSelected).toHaveBeenLastCalledWith(baseWorkspace.id, true);
    await expect(args.onToggleSelected).toHaveBeenCalledTimes(2);
  },
};

const archiveIncompleteWorkspace: WorkspaceWithKanban = {
  ...baseWorkspace,
  name: 'Archive left incomplete',
  status: 'FAILED',
  initErrorMessage:
    'Archive incomplete: Failed to delete worktree: git worktree remove timed out. Archive again to finish.',
  kanbanColumn: 'WAITING',
  statusReason: {
    code: 'ARCHIVE_INCOMPLETE',
    label: 'Archive incomplete',
    tone: 'danger',
    needsUser: true,
  },
};

/**
 * A FAILED workspace whose archive did not finish reads as an incomplete
 * archive, not a setup failure, and keeps its Archive again button in view.
 */
export const ArchiveIncompleteCanArchiveAgain: Story = {
  args: {
    workspace: archiveIncompleteWorkspace,
    projectSlug: 'my-project',
    onArchive: fn(),
  },
  play: async ({ canvasElement, args }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByTestId('kanban-status-chip')).toHaveTextContent('Archive incomplete');
    await expect(canvas.queryByText('Setup failed')).not.toBeInTheDocument();
    await expect(
      canvas.getByText('The last archive stopped partway. Archive again to finish.')
    ).toBeVisible();
    const archive = canvas.getByRole('button', { name: 'Archive again' });
    await expect(archive).toBeVisible();
    await expect(archive).not.toHaveClass('hover-reveal');

    await userEvent.click(archive);
    const dialog = await within(canvasElement.ownerDocument.body).findByRole('alertdialog');
    await expect(dialog).toHaveTextContent('Finish archiving workspace?');
    await expect(dialog).toHaveTextContent('so nothing is committed again.');
    await expect(dialog).not.toHaveTextContent('will be committed');
    const confirm = within(dialog).getByRole('button', { name: 'Archive again' });
    await waitFor(() => expect(getComputedStyle(confirm).pointerEvents).not.toBe('none'));
    await userEvent.click(confirm);
    await expect(args.onArchive).toHaveBeenCalledWith(archiveIncompleteWorkspace.id);
  },
};

export const ArchiveIncompleteDark: Story = {
  args: { workspace: archiveIncompleteWorkspace, projectSlug: 'my-project', onArchive: fn() },
  globals: { theme: 'dark' },
};

/** The same workspace can be chosen for the board's multi-select archive. */
export const ArchiveIncompleteSelectable: Story = {
  args: {
    workspace: archiveIncompleteWorkspace,
    projectSlug: 'my-project',
    onArchive: fn(),
    selectionMode: true,
    selected: false,
    onToggleSelected: fn(),
  },
  play: async ({ canvasElement, args }) => {
    const canvas = within(canvasElement);
    await userEvent.click(
      canvas.getByRole('checkbox', { name: `Select ${archiveIncompleteWorkspace.name}` })
    );
    await expect(args.onToggleSelected).toHaveBeenLastCalledWith(
      archiveIncompleteWorkspace.id,
      false
    );
  },
};

/** In selection mode the card's own links keep their action instead of toggling it. */
export const SelectionModeParentLink: Story = {
  args: {
    ...SelectionMode.args,
    onToggleSelected: fn(),
    workspace: {
      ...baseWorkspace,
      creationSource: 'CHILD_WORKSPACE',
      parentWorkspace: {
        id: 'ws-parent',
        name: 'Parent workspace',
        projectId: baseWorkspace.projectId,
        projectName: 'Demo',
        projectSlug: 'demo',
      },
    },
  },
  play: async ({ canvasElement, args }) => {
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByRole('link', { name: 'Parent workspace: Parent workspace' }));
    await expect(args.onToggleSelected).not.toHaveBeenCalled();
    await userEvent.click(canvas.getByText(baseWorkspace.name));
    await expect(args.onToggleSelected).toHaveBeenCalledOnce();
    await expect(args.onToggleSelected).toHaveBeenCalledWith(baseWorkspace.id, false);
  },
};

export const SelectedInSelectionMode: Story = {
  args: { ...SelectionMode.args, selected: true },
  play: async ({ canvasElement }) => {
    await expect(
      within(canvasElement).getByRole('checkbox', { name: `Select ${baseWorkspace.name}` })
    ).toBeChecked();
  },
};

export const SelectedInSelectionModeDark: Story = {
  ...SelectedInSelectionMode,
  globals: { theme: 'dark' },
};

export const AgentWorkspace: Story = {
  args: {
    workspace: {
      ...baseWorkspace,
      name: 'Review dependencies for security updates',
      creationSource: 'PERIODIC_TASK',
    },
    projectSlug: 'my-project',
  },
};

/** Draft, open, review, merged and closed PRs each show a distinct state chip. */
export const AllPRStatesDark: Story = {
  ...AllPRStates,
  globals: { theme: 'dark' },
};

export const WorkingDark: typeof Working = { ...Working, globals: { theme: 'dark' } };

export const SetupFailedDark: typeof SetupFailed = { ...SetupFailed, globals: { theme: 'dark' } };

export const RatchetReviewPendingDark: typeof RatchetReviewPending = {
  ...RatchetReviewPending,
  globals: { theme: 'dark' },
};

export const MergedDark: typeof Merged = { ...Merged, globals: { theme: 'dark' } };

export const WorkingLight: Story = {
  ...Working,
  globals: { theme: 'light', colorScheme: 'factory' },
};

const mixedWorkspace = withPR({
  prState: 'OPEN',
  prNumber: 12,
  prUrl: 'https://github.com/example/repo/pull/12',
});
const mixedPullRequests = [
  ...mixedWorkspace.prs!,
  ...withPR({ prState: 'MERGED', prNumber: 13, prUrl: 'https://github.com/example/repo/pull/13' })
    .prs!,
  ...withPR({ prState: 'OPEN', prNumber: 14, prUrl: 'https://github.com/example/repo/pull/14' })
    .prs!,
];
export const MixedPullRequests: Story = {
  args: {
    projectSlug: 'demo',
    workspace: {
      ...mixedWorkspace,
      prs: mixedPullRequests,
      prSummary: deriveWorkspacePRSummary(mixedPullRequests, mixedWorkspace.ratchetEnabled),
    },
  },
};

export const UnreadInbox: Story = {
  args: { workspace: baseWorkspace, projectSlug: 'my-project', unreadCount: 12 },
  play: async ({ canvasElement }) => {
    await expect(
      within(canvasElement).getByRole('img', { name: '12 unread inbox messages' })
    ).toBeVisible();
  },
};

export const UnreadInboxDark: Story = { ...UnreadInbox, globals: { theme: 'dark' } };
export const UnreadInboxPhone: Story = {
  ...UnreadInbox,
  globals: { viewport: { value: 'phone', isRotated: false } },
};

/** Touch controls sit together while retaining the app's 36px tap targets. */
export const CompactControlsPhone: Story = {
  args: {
    workspace: { ...baseWorkspace, name: 'Mobile card controls with a longer workspace title' },
    projectSlug: 'my-project',
    onToggleRatcheting: fn(),
    onArchive: fn(),
  },
  globals: { viewport: { value: 'phone', isRotated: false } },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    for (const name of ['PR updates', 'Archive workspace']) {
      await expect(canvas.getByRole('button', { name })).toBeVisible();
    }
  },
};

/**
 * The name is a stretched link: its ring is inset on the `::after` that covers
 * the card, so the card's overflow-hidden does not clip it.
 */
export const KeyboardFocus: Story = {
  args: { workspace: baseWorkspace, projectSlug: 'my-project' },
  play: async ({ canvasElement }) => {
    const link = within(canvasElement).getByRole('link', { name: baseWorkspace.name });
    for (let step = 0; step < 10 && document.activeElement !== link; step++) {
      await userEvent.tab();
    }
    await expect(link).toHaveFocus();
    await expect(getComputedStyle(link).outlineStyle).toBe('none');
    const after = getComputedStyle(link, '::after');
    await expect(after.boxShadow).toContain('inset');
    await expect(after.outlineStyle).toBe('solid');
    await expect(after.outlineOffset).toBe('-2px');
  },
};

const undoToken = 'e97bb99f-019b-40fc-b1f1-de529ccbc0d5';
const dismissDecision = fn(() => undoToken);
const undoDecision = fn(() => true);

export const DecisionAfterTurn: Story = {
  parameters: {
    trpc: {
      handlers: {
        'session.markAttentionDone': dismissDecision,
        'session.undoAttentionDone': undoDecision,
      },
    },
  },
  args: {
    projectSlug: 'demo',
    workspace: {
      ...baseWorkspace,
      name: 'Update international invoices',
      kanbanColumn: 'WAITING',
      statusReason: {
        code: 'TURN_ACTION',
        tone: 'attention',
        needsUser: true,
        label: 'Use customer billing addresses or shipping addresses for international invoices?',
      },
      sessionSummaries: [
        {
          sessionId: 'billing',
          name: null,
          model: null,
          workflow: null,
          persistedStatus: 'IDLE',
          runtimePhase: 'idle',
          activity: 'IDLE',
          processState: 'alive',
          updatedAt: '2026-12-01T10:00:00Z',
          lastExit: null,
          inferredAction: {
            kind: 'decision',
            text: 'Use customer billing addresses or shipping addresses for international invoices?',
            turnId: 'invoice-turn',
            sourceMessageId: 'invoice-options',
            timestamp: '2026-12-01T10:00:00Z',
          },
        },
      ],
    },
  },
  render: (args) => (
    <div style={{ width: 260 }}>
      <KanbanCard {...args} />
    </div>
  ),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const action = canvas.getByText(
      'Use customer billing addresses or shipping addresses for international invoices?'
    );
    const card = canvasElement.querySelector('[data-workspace-id]')!;
    await expect(action.getBoundingClientRect().right).toBeLessThanOrEqual(
      card.getBoundingClientRect().right
    );
    await expect(
      canvas.getByRole('link', { name: 'Update international invoices' })
    ).toHaveAttribute(
      'href',
      '/projects/demo/workspaces/ws-1?session=billing&message=invoice-options'
    );
    await expect(canvas.getByRole('img', { name: 'Unread request' })).toBeVisible();
    await expect(canvas.queryByText('Your turn')).not.toBeInTheDocument();
    await expect(canvas.queryByText('Open chat')).not.toBeInTheDocument();
    const done = canvas.getByRole('button', { name: 'Mark done' });
    await expect(done).toBeVisible();
    await expect(done.getBoundingClientRect().right).toBeLessThanOrEqual(
      card.getBoundingClientRect().right
    );
    await expect(action.getBoundingClientRect().bottom).toBeLessThanOrEqual(
      done.getBoundingClientRect().top
    );
    await userEvent.click(done);
    await waitFor(() =>
      expect(dismissDecision).toHaveBeenCalledWith({
        sessionId: 'billing',
        turnId: 'invoice-turn',
        key: null,
      })
    );
    await userEvent.click(
      await within(canvasElement.ownerDocument.body).findByRole('button', { name: 'Undo' })
    );
    await waitFor(() =>
      expect(undoDecision).toHaveBeenCalledWith({ sessionId: 'billing', token: undoToken })
    );
  },
};

const billingAnswer = 'Invoices use the billing address saved at checkout.';

export const AnswerAvailable: Story = {
  parameters: DecisionAfterTurn.parameters,
  args: {
    projectSlug: 'demo',
    workspace: {
      ...DecisionAfterTurn.args.workspace,
      name: 'Check the address on international invoices',
      branchName: 'feature/international-invoice-address',
      statusReason: {
        code: 'ANSWER_AVAILABLE',
        tone: 'attention',
        needsUser: true,
        label: billingAnswer,
      },
      sessionSummaries: DecisionAfterTurn.args.workspace.sessionSummaries.map((session) => ({
        ...session,
        inferredAction: {
          kind: 'reply',
          text: billingAnswer,
          turnId: 'address-turn',
          sourceMessageId: 'address-answer',
          timestamp: session.updatedAt,
        },
      })),
    },
  },
  render: DecisionAfterTurn.render,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByText(billingAnswer)).toBeVisible();
    await expect(canvas.getByRole('link')).toHaveAttribute(
      'href',
      '/projects/demo/workspaces/ws-1?session=billing&message=address-answer'
    );
    await expect(canvas.queryByText('Your turn')).not.toBeInTheDocument();
    const done = canvas.getByRole('button', { name: 'Mark done' });
    await expect(done).toBeVisible();
    await expect(done).toHaveTextContent(/^$/);
  },
};

/**
 * A busy card. The card's actions sit at the end of the title's first line;
 * the question reads as text above its Done button; and the PR, leading with
 * its state, shares one line with the branch.
 */
export const AttentionWithPRAndBranch: Story = {
  parameters: DecisionAfterTurn.parameters,
  args: {
    projectSlug: 'demo',
    onArchive: fn(),
    onToggleRatcheting: fn(),
    workspace: withPR({
      ...DecisionAfterTurn.args.workspace,
      name: 'Navigate workspaces with the keyboard',
      branchName: 'purplefish-ai/navigate-workspaces-keyboard',
      prUrl: 'https://github.com/example/repo/pull/3581',
      prNumber: 3581,
      prState: 'OPEN',
      statusReason: {
        code: 'TURN_ACTION',
        tone: 'attention',
        needsUser: true,
        label: 'Follow-up navigation fix passes; unmerged',
      },
    }),
  },
  render: DecisionAfterTurn.render,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const card = canvasElement.querySelector('[data-workspace-id]')!.getBoundingClientRect();
    const title = canvasElement.querySelector('[data-slot="card-title"]')!;
    // Only passive markers share the title's line.
    await expect(within(title as HTMLElement).queryAllByRole('button')).toEqual([]);
    const done = canvas.getByRole('button', { name: 'Mark done' });
    const question = canvas.getByText('Follow-up navigation fix passes; unmerged');
    await expect(question.getBoundingClientRect().bottom).toBeLessThanOrEqual(
      done.getBoundingClientRect().top
    );
    await expect(
      canvas.getByRole('button', { name: 'Pull requests: #3581: Open' })
    ).toHaveTextContent('#3581');
    const pr = canvas.getByRole('button', { name: 'Pull requests: #3581: Open' });
    const branch = canvas.getByTitle('purplefish-ai/navigate-workspaces-keyboard');
    // The branch drops the owner prefix every card repeats, and shares the PR's line.
    await expect(branch).toHaveTextContent(/^navigate-workspaces-keyboard$/);
    const prBox = pr.getBoundingClientRect();
    const branchBox = branch.getBoundingClientRect();
    const doneBox = done.getBoundingClientRect();
    await expect(branchBox.right).toBeLessThanOrEqual(doneBox.left);
    await expect(
      Math.abs(doneBox.top + doneBox.height / 2 - (branchBox.top + branchBox.height / 2))
    ).toBeLessThan(2);
    await expect(
      Math.abs(prBox.top + prBox.height / 2 - (branchBox.top + branchBox.height / 2))
    ).toBeLessThan(2);
    // The always-visible wrench holds the top-right corner, centered on the title's first line.
    const wrench = canvas.getByRole('button', { name: /PR updates/ }).getBoundingClientRect();
    const titleTop = title.getBoundingClientRect().top;
    const titleLineHeight = Number.parseFloat(getComputedStyle(title).lineHeight);
    await expect(card.right - wrench.right).toBeLessThan(16);
    await expect(
      Math.abs(wrench.top + wrench.height / 2 - (titleTop + titleLineHeight / 2))
    ).toBeLessThan(2);
    await expect(wrench.bottom).toBeLessThan(prBox.top);
  },
};

/** A dismissable categorical status keeps its chip and can still be marked done. */
export const DismissableStatus: Story = {
  parameters: DecisionAfterTurn.parameters,
  args: {
    projectSlug: 'demo',
    workspace: {
      ...DecisionAfterTurn.args.workspace,
      name: 'Resolve the billing merge conflict',
      statusReason: {
        code: 'MERGE_CONFLICT',
        tone: 'attention',
        needsUser: true,
        label: 'Merge conflict',
        dismissKey: 'merge-conflict:abc123',
      },
    },
  },
  render: DecisionAfterTurn.render,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByTestId('kanban-status-chip')).toHaveTextContent('Merge conflict');
    await expect(canvas.getByRole('button', { name: 'Mark done' })).toBeVisible();
  },
};
