import type { Meta, StoryObj } from '@storybook/react';
import { useState } from 'react';
import { expect, userEvent, waitFor, within } from 'storybook/test';
import { Button } from '@/components/ui/button';
import { ResizablePanel, ResizablePanelGroup } from '@/components/ui/resizable';
import { SIDE_PANEL_MOTION_MS, WorkspaceSidePanel } from './workspace-side-panel';

function WorkspaceSidePanelDemo() {
  const [visible, setVisible] = useState(true);
  return (
    <div className="flex h-screen flex-col">
      <div className="border-b p-2">
        <Button size="sm" variant="outline" onClick={() => setVisible((value) => !value)}>
          Toggle tools panel
        </Button>
      </div>
      <ResizablePanelGroup direction="horizontal" className="flex-1">
        <ResizablePanel id="workspace-chat" defaultSize="70%" minSize="30%">
          <div className="p-4 text-sm text-muted-foreground">Chat</div>
        </ResizablePanel>
        <WorkspaceSidePanel visible={visible}>
          <div className="p-4 text-sm">Workspace tools: files, changes and terminal</div>
        </WorkspaceSidePanel>
      </ResizablePanelGroup>
    </div>
  );
}

const meta = {
  title: 'Workspace/WorkspaceSidePanel',
  component: WorkspaceSidePanelDemo,
  parameters: { layout: 'fullscreen' },
} satisfies Meta<typeof WorkspaceSidePanelDemo>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Toggle: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const toggle = canvas.getByRole('button', { name: 'Toggle tools panel' });
    const panel = canvas.getByText(/Workspace tools/).closest<HTMLElement>('[data-panel]')!;
    const group = panel.parentElement!;
    const openWidth = panel.getBoundingClientRect().width;

    // This story samples the actual transition. Other story tests use settled UI.
    const motionOverride = document.querySelector<HTMLStyleElement>(
      'style[data-story-tests="disable-motion"]'
    )?.sheet;
    const wasDisabled = motionOverride?.disabled;
    if (motionOverride) {
      motionOverride.disabled = true;
    }
    try {
      await userEvent.click(toggle);
      const transitions = await waitFor(async () => {
        const active = group
          .getAnimations({ subtree: true })
          .filter(
            (animation) =>
              animation instanceof CSSTransition && animation.transitionProperty === 'flex-grow'
          );
        await expect(active.length).toBeGreaterThan(0);
        return active;
      });

      for (const transition of transitions) {
        transition.pause();
        transition.currentTime = SIDE_PANEL_MOTION_MS / 2;
      }

      const closing = panel.getBoundingClientRect();
      await expect(closing.width).toBeGreaterThan(0);
      await expect(closing.width).toBeLessThan(openWidth);
      await expect(Math.abs(closing.right - group.getBoundingClientRect().right)).toBeLessThan(1);
      for (const transition of transitions) {
        transition.play();
      }

      await waitFor(() => expect(canvas.queryByText(/Workspace tools/)).toBeNull());
      await userEvent.click(toggle);
      await expect(await canvas.findByText(/Workspace tools/)).toBeVisible();
    } finally {
      if (motionOverride) {
        motionOverride.disabled = wasDisabled ?? false;
      }
    }
  },
};
