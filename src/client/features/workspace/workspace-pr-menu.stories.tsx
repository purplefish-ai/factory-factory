import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, userEvent, waitFor, within } from 'storybook/test';
import type { WorkspacePullRequest } from '@/shared/workspace-pr';
import { WorkspacePrMenu } from './workspace-pr-menu';

const pr = (
  number: number,
  state: WorkspacePullRequest['state'] = 'OPEN'
): WorkspacePullRequest => ({
  id: `pr-${number}`,
  url: `https://github.com/team/repository/pull/${number}`,
  number,
  title: 'Support multiple pull requests in a workspace with conversation updates',
  headRefName: `feature/workspace-${number}`,
  baseRefName: 'main',
  state,
  reviewState: null,
  ciStatus: 'SUCCESS',
  hasMergeConflict: false,
  syncedAt: null,
});
const meta = {
  title: 'Workspace/WorkspacePRMenu',
  component: WorkspacePrMenu,
  args: { prs: [], onAdd: () => undefined, onRemove: () => undefined, onReview: () => undefined },
  parameters: { layout: 'centered' },
} satisfies Meta<typeof WorkspacePrMenu>;
export default meta;
type Story = StoryObj<typeof meta>;
export const Empty: Story = {};
export const Single: Story = { args: { prs: [pr(42)] } };
export const Multiple: Story = {
  args: { prs: [{ ...pr(42), ciStatus: 'FAILURE' }, pr(43), pr(44, 'MERGED'), pr(45, 'CLOSED')] },
};
export const Syncing: Story = {
  args: {
    prs: [pr(42, 'MERGED'), { ...pr(43, 'NONE'), number: null, title: null, ciStatus: 'UNKNOWN' }],
  },
};
export const Many: Story = {
  args: { prs: Array.from({ length: 20 }, (_, index) => pr(index + 1)) },
};
export const Mobile: Story = {
  ...Multiple,
  globals: { viewport: { value: 'mobile1', isRotated: false } },
  play: async ({ canvasElement }) => {
    await userEvent.click(within(canvasElement).getByRole('button', { name: /PRs/ }));
    const body = within(canvasElement.ownerDocument.body);
    const item = await body.findByRole('menuitem', { name: /#43/ });
    item.focus();
    await userEvent.keyboard('{ArrowRight}');
    await body.findByRole('menuitem', { name: 'Run review' });
    const submenu = canvasElement.ownerDocument.querySelector<HTMLElement>(
      '[data-slot="dropdown-menu-sub-content"]'
    );
    if (!submenu) {
      throw new Error('PR submenu did not open');
    }
    await waitFor(async () => {
      const bounds = submenu.getBoundingClientRect();
      await expect(bounds.left).toBeGreaterThanOrEqual(0);
      await expect(bounds.right).toBeLessThanOrEqual(window.innerWidth);
    });
  },
};
export const Pending: Story = { ...Multiple, args: { ...Multiple.args, pending: true } };
export const Compact: Story = { ...Multiple, args: { ...Multiple.args, compact: true } };

const monitoring = {
  enabled: true,
  deliveryMode: 'MAIN' as const,
  pending: false,
  onToggle: () => undefined,
  onDeliveryMode: () => undefined,
  onChangeRecipient: () => undefined,
};
export const MainConversation: Story = { args: { prs: [pr(42)], monitoring } };
export const DedicatedConversations: Story = {
  args: { prs: [pr(42), pr(43)], monitoring: { ...monitoring, deliveryMode: 'DEDICATED' } },
};
export const ChangingDestination: Story = {
  args: { prs: [pr(42)], monitoring: { ...monitoring, pending: true } },
};
export const MobileDedicated: Story = {
  ...DedicatedConversations,
  globals: { viewport: { value: 'mobile1', isRotated: false } },
};

export const PausedMainConversation: Story = {
  args: {
    prs: [pr(42)],
    monitoring: { ...monitoring, pauseReason: 'USER_STOPPED', onResume: () => undefined },
  },
};
export const PausedDedicatedConversations: Story = {
  args: {
    prs: [pr(42), pr(43)],
    monitoring: {
      ...monitoring,
      deliveryMode: 'DEDICATED',
      pauseReason: 'SESSION_FAILED',
      onResume: () => undefined,
    },
  },
};

export const ShortViewport: Story = {
  args: {
    prs: Array.from({ length: 20 }, (_, index) => pr(index + 1)),
    monitoring: { ...monitoring, pauseReason: 'USER_STOPPED', onResume: () => undefined },
  },
  play: async ({ canvasElement }) => {
    await userEvent.click(within(canvasElement).getByRole('button', { name: 'PRs (20)' }));
    const body = within(canvasElement.ownerDocument.body);
    const menu = await body.findByRole('menu');
    await expect(getComputedStyle(menu).overflowY).toBe('auto');
    for (const control of [
      body.getByRole('menuitem', { name: /^Resume PR updates$/ }),
      body.getByRole('menuitemradio', { name: /^Main conversation$/ }),
      body.getByRole('menuitemradio', { name: /^Dedicated conversation per PR$/ }),
      body.getByRole('menuitem', { name: /^Add PR$/ }),
    ]) {
      control.scrollIntoView({ block: 'center' });
      await waitFor(async () => {
        const menuBounds = menu.getBoundingClientRect();
        const controlBounds = control.getBoundingClientRect();
        await expect(controlBounds.top).toBeGreaterThanOrEqual(menuBounds.top);
        await expect(controlBounds.bottom).toBeLessThanOrEqual(menuBounds.bottom);
      });
    }
  },
};
