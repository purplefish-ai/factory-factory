import type { Meta, StoryObj } from '@storybook/react';
import { useId, useState } from 'react';
import { expect, within } from 'storybook/test';
import { Textarea } from '@/components/ui/textarea';
import { A2UI_BASIC_CATALOG_ID } from '@/shared/acp-protocol/protocol/widget-surface';
import { WidgetSurfaceRenderer } from './widget-surface-renderer';
import { testRunReviewWidget } from './widget-surface-renderer.story-fixtures';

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

// Every basic component and Text variant, nested, with bound and HTML-looking text.
export const BasicCatalog: Story = {
  args: {
    widget: {
      publicationId: 'basic-catalog',
      fallback: 'Chat test run. 42 passed, 2 failed in 18 seconds.',
      surface: {
        version: '1.0',
        createSurface: {
          surfaceId: 'basic-catalog',
          catalogId: A2UI_BASIC_CATALOG_ID,
          components: [
            { id: 'root', component: 'Card', child: 'content' },
            { id: 'content', component: 'Column', children: ['title', 'summary', 'suites'] },
            { id: 'title', component: 'Text', variant: 'body', text: 'Chat test run' },
            { id: 'summary', component: 'Text', text: { '@path': '/summary' } },
            { id: 'suites', component: 'Row', children: ['replay', 'queue', 'catalog'] },
            {
              id: 'replay',
              component: 'Text',
              variant: 'caption',
              text: 'Transcript replay: 1 failed',
            },
            {
              id: 'queue',
              component: 'Text',
              variant: 'caption',
              text: 'Queue recovery: 1 failed',
            },
            { id: 'catalog', component: 'Text', variant: 'caption', text: { '@path': '/catalog' } },
          ],
          dataModel: {
            summary: '42 passed · 2 failed · 18 seconds',
            catalog: 'Widget catalog: <b>16 passed</b>',
          },
        },
      },
    },
  },
  play: async ({ canvasElement }) => {
    const card = within(await within(canvasElement).findByRole('region', { name: 'Agent widget' }));
    await expect(card.getByText('Chat test run')).toBeVisible();
    await expect(card.getByText('42 passed · 2 failed · 18 seconds')).toBeVisible();
    await expect(card.getByText('Queue recovery: 1 failed')).toBeVisible();
    await expect(card.getByText('Widget catalog: <b>16 passed</b>')).toBeVisible();
    await expect(canvasElement.querySelector('b')).toBeNull();
  },
};

export const InvalidSurfaceFallback: Story = {
  args: {
    widget: {
      publicationId: 'invalid-surface',
      fallback: 'Chat test run. 42 passed, 2 failed in 18 seconds.',
      surface: {
        version: '1.0',
        createSurface: {
          surfaceId: 'invalid-surface',
          catalogId: A2UI_BASIC_CATALOG_ID,
          components: [{ id: 'root', component: 'Card', child: 'missing' }],
        },
      },
    },
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(
      await canvas.findByText('Chat test run. 42 passed, 2 failed in 18 seconds.')
    ).toBeVisible();
    await expect(canvas.queryByRole('region', { name: 'Agent widget' })).toBeNull();
  },
};

export const InteractiveTestRun: Story = {
  args: { widget: testRunReviewWidget },
  render: function InteractiveTestRunStory(args) {
    const [draft, setDraft] = useState('Check the queue logs before changing behavior.');
    const draftId = useId();

    function appendDraft(followup: string) {
      setDraft((current) => {
        const separator =
          !current || current.endsWith('\n\n') ? '' : current.endsWith('\n') ? '\n' : '\n\n';
        return `${current}${separator}${followup}`;
      });
    }

    return (
      <div className="max-w-2xl space-y-3">
        <WidgetSurfaceRenderer {...args} onDraftFollowup={appendDraft} />
        <div className="space-y-2 rounded-lg border border-border bg-card p-3">
          <label htmlFor={draftId} className="text-sm font-medium">
            Follow-up draft
          </label>
          <Textarea
            id={draftId}
            rows={3}
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
          />
        </div>
      </div>
    );
  },
  play: async ({ canvasElement, userEvent }) => {
    const canvas = within(canvasElement);
    const widget = within(await canvas.findByRole('region', { name: 'Chat test results' }));
    const suite = await widget.findByRole('button', { name: 'Transcript replay' });
    suite.focus();
    await userEvent.keyboard('{Enter}');
    await expect(widget.getByText(/Found two rows with the same ID/)).toBeVisible();
    await userEvent.click(widget.getByRole('checkbox', { name: 'Select Queue recovery' }));
    await userEvent.click(widget.getByRole('button', { name: 'Draft investigation' }));
    await expect(canvas.getByRole('textbox', { name: 'Follow-up draft' })).toHaveValue(
      'Check the queue logs before changing behavior.\n\nInvestigate the failures in Transcript replay and Queue recovery. Explain the first concrete cause you find and suggest the smallest fix.'
    );
  },
};

export const InteractiveTestRunOnPhone: Story = {
  ...InteractiveTestRun,
  globals: { viewport: { value: 'phone', isRotated: false } },
};

export const TestRunWithoutComposer: Story = {
  args: { widget: testRunReviewWidget },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByRole('heading', { name: 'Chat test results' })).toBeVisible();
    await expect(canvas.queryByRole('button', { name: 'Draft investigation' })).toBeNull();
  },
};
