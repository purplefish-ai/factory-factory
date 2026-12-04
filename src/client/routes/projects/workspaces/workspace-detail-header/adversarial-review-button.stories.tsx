import type { Meta, StoryObj } from '@storybook/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { TRPCClientError } from '@trpc/client';
import { observable } from '@trpc/server/observable';
import { useState } from 'react';
import { expect, userEvent, within } from 'storybook/test';
import { trpc } from '@/client/data/trpc';
import { DropdownMenu, DropdownMenuContent } from '@/components/ui/dropdown-menu';
import { AdversarialReviewButton } from './adversarial-review-button';
import type { WorkspaceHeaderWorkspace } from './types';

const fixture: Partial<WorkspaceHeaderWorkspace> = {
  id: 'mock-workspace',
  status: 'READY',
  worktreePath: '/mock/worktree',
  prUrl: 'https://github.com/example/repo/pull/42',
  prNumber: 42,
  prState: 'OPEN',
  ratchetState: 'IDLE',
  sidebarStatus: { activityState: 'IDLE', ciState: 'NONE' },
};
const workspace = fixture as WorkspaceHeaderWorkspace;

const meta = {
  title: 'Workspace/AdversarialReviewButton',
  component: AdversarialReviewButton,
  args: { workspace, workspaceId: workspace.id },
  decorators: [
    (Story, context) => {
      const [queryClient] = useState(() => new QueryClient());
      const [client] = useState(() =>
        trpc.createClient({
          links: [
            () =>
              ({ op }) =>
                observable((observer) => {
                  if (op.path !== 'adversarialReview.trigger') {
                    observer.error(new TRPCClientError(`No story fixture for ${op.path}`));
                    return;
                  }
                  if (context.parameters.pending) {
                    return;
                  }
                  observer.next({
                    result: { data: { status: 'started', sessionId: 'mock-review' } },
                  });
                  observer.complete();
                }),
          ],
        })
      );
      return (
        <trpc.Provider client={client} queryClient={queryClient}>
          <QueryClientProvider client={queryClient}>
            {context.args.renderAsMenuItem ? (
              <DropdownMenu open modal={false}>
                <DropdownMenuContent>
                  <Story />
                </DropdownMenuContent>
              </DropdownMenu>
            ) : (
              <Story />
            )}
          </QueryClientProvider>
        </trpc.Provider>
      );
    },
  ],
} satisfies Meta<typeof AdversarialReviewButton>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Ready: Story = {};
export const NoWorktree: Story = {
  args: { workspace: { ...workspace, worktreePath: null } },
};
export const Provisioning: Story = {
  args: { workspace: { ...workspace, status: 'PROVISIONING', worktreePath: null } },
};
export const FailedWithoutWorktree: Story = {
  args: { workspace: { ...workspace, status: 'FAILED', worktreePath: null } },
};
export const FailedWithWorktree: Story = {
  args: { workspace: { ...workspace, status: 'FAILED' } },
};
export const OverflowReady: Story = { args: { renderAsMenuItem: true } };
export const OverflowNoWorktree: Story = {
  args: { renderAsMenuItem: true, workspace: { ...workspace, worktreePath: null } },
};

export const OpposingPrFacts: Story = {
  args: {
    workspace: {
      ...workspace,
      prState: 'OPEN',
      prCiStatus: 'FAILURE',
      prs: [
        {
          id: 'a',
          url: 'https://github.com/example/repo/pull/42',
          number: 42,
          title: 'Approved selection',
          headRefName: 'feature',
          baseRefName: 'main',
          state: 'APPROVED',
          reviewState: 'APPROVED',
          ciStatus: 'SUCCESS',
          hasMergeConflict: false,
          syncedAt: null,
        },
        {
          id: 'b',
          url: 'https://github.com/example/repo/pull/43',
          number: 43,
          title: 'Sibling needs changes',
          headRefName: 'sibling',
          baseRefName: 'main',
          state: 'CHANGES_REQUESTED',
          reviewState: 'CHANGES_REQUESTED',
          ciStatus: 'FAILURE',
          hasMergeConflict: true,
          syncedAt: null,
        },
      ],
    },
  },
};

export const StartingReview: Story = {
  parameters: { pending: true },
  play: async ({ canvasElement }) => {
    const button = within(canvasElement).getByRole('button', { name: 'Start adversarial review' });
    await userEvent.click(button);
    await expect(button).toBeDisabled();
    await expect(button).toHaveAttribute('aria-busy', 'true');
    await expect(button).toHaveAccessibleName('Starting adversarial review');
  },
};
export const StartingReviewDark: Story = { ...StartingReview, globals: { theme: 'dark' } };
