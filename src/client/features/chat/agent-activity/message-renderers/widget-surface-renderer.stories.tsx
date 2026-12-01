import type { Meta, StoryObj } from '@storybook/react';
import { expect, within } from 'storybook/test';
import { A2UI_BASIC_CATALOG_ID } from '@/shared/acp-protocol/protocol/widget-surface';
import { WidgetSurfaceRenderer } from './widget-surface-renderer';

const meta = {
  title: 'Chat/Transcript/WidgetSurfaceRenderer',
  component: WidgetSurfaceRenderer,
  parameters: { layout: 'padded' },
} satisfies Meta<typeof WidgetSurfaceRenderer>;

export default meta;
type Story = StoryObj<typeof meta>;

export const TestSummary: Story = {
  args: {
    widget: {
      publicationId: 'test-summary',
      fallback: 'Chat test run. 42 passed, 2 failed in 18 seconds.',
      surface: {
        version: '1.0',
        createSurface: {
          surfaceId: 'test-summary',
          catalogId: A2UI_BASIC_CATALOG_ID,
          components: [
            { id: 'root', component: 'Card', child: 'content' },
            { id: 'content', component: 'Column', children: ['title', 'summary'] },
            { id: 'title', component: 'Text', text: 'Chat test run' },
            { id: 'summary', component: 'Text', variant: 'caption', text: { '@path': '/summary' } },
          ],
          dataModel: { summary: '42 passed · 2 failed · 18 seconds' },
        },
      },
    },
  },
  play: async ({ canvasElement }) => {
    const card = await within(canvasElement).findByRole('region', { name: 'Agent widget' });
    await expect(await within(card).findByText('42 passed · 2 failed · 18 seconds')).toBeVisible();
  },
};
