import type { Meta, StoryObj } from '@storybook/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { observable } from '@trpc/server/observable';
import { useState } from 'react';
import { trpc } from '@/client/data/trpc';
import { baseWorkspace } from '@/client/features/kanban/kanban-card.story-fixtures';
import { Button } from '@/components/ui/button';
import { WorkspaceSwitcherDropdown } from './workspace-switcher-dropdown';

const meta = {
  title: 'Navigation/WorkspaceSwitcherDropdown',
  component: WorkspaceSwitcherDropdown,
  parameters: {
    layout: 'centered',
  },
  decorators: [
    (Story) => (
      <div className="flex w-[32rem] items-center gap-1 border p-2">
        <Story />
        <div className="flex shrink-0 items-center gap-1">
          <Button size="sm" variant="ghost">
            Settings
          </Button>
          <Button size="sm" variant="ghost">
            Archive
          </Button>
          <Button size="sm" variant="ghost">
            Panel
          </Button>
        </div>
      </div>
    ),
  ],
} satisfies Meta<typeof WorkspaceSwitcherDropdown>;

export default meta;
type Story = StoryObj<typeof meta>;

export const LongNameOnSmallerDisplay: Story = {
  args: {
    projectSlug: 'factory-factory',
    projectId: 'project-1',
    currentWorkspaceId: 'workspace-1',
    currentWorkspaceName: 'Prevent the top bar from overlapping fixed controls on smaller displays',
    currentBranchName:
      'martin-purplefish/smaller-displays-top-bar-starts-overlapping-fixed-controls',
  },
};

// Only the explicit approval belongs in Needs attention.
export const KanbanGroups: Story = {
  args: {
    projectSlug: 'factory-factory',
    projectId: 'project-1',
    currentWorkspaceId: 'done-idle',
    currentWorkspaceName: 'Ready for next prompt',
    currentBranchName: 'feature/ready-for-next-prompt',
  },
  decorators: [
    function WorkspaceGroups(Story) {
      const [queryClient] = useState(() => new QueryClient());
      const [client] = useState(() =>
        trpc.createClient({
          links: [
            () => () =>
              observable((observer) => {
                observer.next({
                  result: {
                    data: {
                      reviewCount: 0,
                      workspaces: [
                        {
                          ...baseWorkspace,
                          id: 'working',
                          name: 'Agent working',
                          kanbanColumn: 'WORKING',
                          isWorking: true,
                        },
                        {
                          ...baseWorkspace,
                          id: 'done-idle',
                          name: 'Ready for next prompt',
                          kanbanColumn: 'DONE',
                        },
                        {
                          ...baseWorkspace,
                          id: 'waiting-review',
                          name: 'Plan approval requested',
                          kanbanColumn: 'WAITING',
                          pendingRequestType: 'plan_approval',
                          statusReason: {
                            code: 'NEEDS_PLAN_APPROVAL',
                            label: 'Review the proposed migration',
                            tone: 'attention',
                            needsUser: true,
                          },
                        },
                        {
                          ...baseWorkspace,
                          id: 'done',
                          name: 'Completed work',
                          kanbanColumn: 'DONE',
                        },
                      ],
                    },
                  },
                });
                observer.complete();
              }),
          ],
        })
      );
      return (
        <trpc.Provider client={client} queryClient={queryClient}>
          <QueryClientProvider client={queryClient}>
            <Story />
          </QueryClientProvider>
        </trpc.Provider>
      );
    },
  ],
};
