import { PlusIcon } from '@phosphor-icons/react/dist/csr/Plus';
import type { Meta, StoryObj } from '@storybook/react';
import { expect, within } from 'storybook/test';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { PAGE_PADDING, PageSectionTitle, PageShell } from './page-shell';

const meta = {
  title: 'Shared/PageShell',
  component: PageShell,
  parameters: { layout: 'fullscreen' },
  tags: ['autodocs'],
  decorators: [
    (Story) => (
      <div className="h-[520px] border bg-background">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof PageShell>;

export default meta;
type Story = StoryObj<typeof meta>;

const placeholderCard = (
  <Card>
    <CardContent className="h-48 text-sm text-muted-foreground">Page content</CardContent>
  </Card>
);

async function expectOneHeading(canvasElement: HTMLElement, name: string) {
  const canvas = within(canvasElement);
  await expect(canvas.getAllByRole('heading', { level: 1 })).toHaveLength(1);
  await expect(canvas.getByRole('heading', { level: 1, name })).toBeInTheDocument();
}

/** A page the app header does not name, such as Add project: the title shows. */
export const Content: Story = {
  args: {
    title: 'Add project',
    description: 'Add a repository to manage with FactoryFactory',
    className: 'mx-auto max-w-2xl',
    children: placeholderCard,
  },
  play: async ({ canvasElement }) => {
    await expectOneHeading(canvasElement, 'Add project');
    await expect(within(canvasElement).getByRole('heading', { level: 1 })).toBeVisible();
  },
};

/**
 * The app header already shows "Projects", so the page keeps the h1 for
 * assistive technology and shows only the description and its action.
 */
export const ContentHeaderNamesPage: Story = {
  args: {
    title: 'Projects',
    hideTitle: true,
    description: 'Manage your repositories',
    actions: (
      <Button>
        <PlusIcon />
        New Project
      </Button>
    ),
    children: placeholderCard,
  },
  play: async ({ canvasElement }) => {
    await expectOneHeading(canvasElement, 'Projects');
    const canvas = within(canvasElement);
    await expect(canvas.getByRole('heading', { level: 1 })).toHaveClass('sr-only');
    await expect(canvas.getByText('Manage your repositories')).toBeVisible();
    await expect(canvas.getByRole('button', { name: 'New Project' })).toBeVisible();
  },
};

/** A long title wraps and the actions move under it. */
export const ContentLongTitle: Story = {
  args: {
    title: 'Authentication and authorization settings for every connected provider',
    description: 'Configure OAuth providers, API keys and access control',
    actions: <Button>Save changes</Button>,
    children: placeholderCard,
  },
};

/** A full-height working surface: a bar across the top, a rail and a padded detail pane. */
export const Tool: Story = {
  args: {
    variant: 'tool',
    title: 'Automations',
    hideTitle: true,
    description: 'Run AI agents on a schedule or when events happen.',
    actions: (
      <Button size="sm">
        <PlusIcon />
        New automation
      </Button>
    ),
    children: (
      <div className="flex min-h-0 flex-1">
        <nav aria-label="Automations" className="w-64 shrink-0 border-r p-2 text-sm">
          Rail
        </nav>
        <div className={`min-w-0 flex-1 space-y-4 overflow-y-auto ${PAGE_PADDING}`}>
          <PageSectionTitle>Keep dependencies current</PageSectionTitle>
          {placeholderCard}
        </div>
      </div>
    ),
  },
  play: async ({ canvasElement }) => {
    await expectOneHeading(canvasElement, 'Automations');
    await expect(
      within(canvasElement).getByRole('heading', { level: 2, name: 'Keep dependencies current' })
    ).toBeVisible();
  },
};

/** A tool page the header does not name shows its title in the bar. */
export const ToolWithTitle: Story = {
  args: {
    variant: 'tool',
    title: 'Reviews',
    children: (
      <div className="flex min-h-0 flex-1 items-center justify-center text-sm text-muted-foreground">
        Project not found
      </div>
    ),
  },
  play: async ({ canvasElement }) => {
    await expectOneHeading(canvasElement, 'Reviews');
    await expect(within(canvasElement).getByRole('heading', { level: 1 })).toBeVisible();
  },
};

export const ContentPhone: Story = {
  ...Content,
  globals: { viewport: { value: 'phone', isRotated: false } },
};

export const ContentHeaderNamesPagePhone: Story = {
  ...ContentHeaderNamesPage,
  globals: { viewport: { value: 'phone', isRotated: false } },
};

export const ToolPhone: Story = {
  ...Tool,
  args: {
    ...Tool.args,
    children: (
      <div className={`min-h-0 flex-1 space-y-4 overflow-y-auto ${PAGE_PADDING}`}>
        <PageSectionTitle>Keep dependencies current</PageSectionTitle>
        {placeholderCard}
      </div>
    ),
  },
  globals: { viewport: { value: 'phone', isRotated: false } },
};
