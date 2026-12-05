import type { Meta, StoryObj } from '@storybook/react';
import { expect, userEvent, within } from 'storybook/test';
import { Button } from './button';
import { Checkbox } from './checkbox';
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuLabel,
  ContextMenuSub,
  ContextMenuSubTrigger,
  ContextMenuTrigger,
} from './context-menu';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSub,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from './dropdown-menu';
import { Input } from './input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from './select';
import { Sheet, SheetContent, SheetDescription, SheetTitle, SheetTrigger } from './sheet';
import { Slider } from './slider';
import { Switch } from './switch';
import { Tabs, TabsContent, TabsList, TabsTrigger } from './tabs';

const meta = {
  title: 'UI/PrimitivesAccessibility',
  parameters: { layout: 'padded' },
} satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;

const insetCases = [
  { label: 'Default', inset: undefined, padding: '8px' },
  { label: 'Not inset', inset: false, padding: '8px' },
  { label: 'Inset', inset: true, padding: '32px' },
];

async function checkMenuPadding(menu: HTMLElement) {
  const rows = within(menu);
  for (const { label, padding } of insetCases) {
    for (const kind of ['label', 'item', 'submenu']) {
      await expect(getComputedStyle(rows.getByText(`${label} ${kind}`)).paddingLeft).toBe(padding);
    }
  }
}

export const DropdownInsets: Story = {
  render: () => (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button>Menu padding</Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent>
        {insetCases.map(({ label, inset }) => (
          <DropdownMenuLabel key={label} inset={inset}>
            {label} label
          </DropdownMenuLabel>
        ))}
        {insetCases.map(({ label, inset }) => (
          <DropdownMenuItem key={label} inset={inset}>
            {label} item
          </DropdownMenuItem>
        ))}
        {insetCases.map(({ label, inset }) => (
          <DropdownMenuSub key={label}>
            <DropdownMenuSubTrigger inset={inset}>{label} submenu</DropdownMenuSubTrigger>
          </DropdownMenuSub>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  ),
  play: async ({ canvas, canvasElement }) => {
    await userEvent.click(canvas.getByRole('button', { name: 'Menu padding' }));
    await checkMenuPadding(await within(canvasElement.ownerDocument.body).findByRole('menu'));
  },
};

export const ContextInsets: Story = {
  render: () => (
    <ContextMenu>
      <ContextMenuTrigger className="block w-64 rounded-md border p-4">
        Right-click for menu padding
      </ContextMenuTrigger>
      <ContextMenuContent>
        {insetCases.map(({ label, inset }) => (
          <ContextMenuLabel key={label} inset={inset}>
            {label} label
          </ContextMenuLabel>
        ))}
        {insetCases.map(({ label, inset }) => (
          <ContextMenuItem key={label} inset={inset}>
            {label} item
          </ContextMenuItem>
        ))}
        {insetCases.map(({ label, inset }) => (
          <ContextMenuSub key={label}>
            <ContextMenuSubTrigger inset={inset}>{label} submenu</ContextMenuSubTrigger>
          </ContextMenuSub>
        ))}
      </ContextMenuContent>
    </ContextMenu>
  ),
  play: async ({ canvas, canvasElement }) => {
    await userEvent.pointer({
      target: canvas.getByText('Right-click for menu padding'),
      keys: '[MouseRight]',
    });
    await checkMenuPadding(await within(canvasElement.ownerDocument.body).findByRole('menu'));
  },
};

export const KeyboardFocus: Story = {
  render: () => (
    <Tabs defaultValue="overview" className="max-w-sm p-4">
      <TabsList>
        <TabsTrigger value="overview">Overview</TabsTrigger>
      </TabsList>
      <TabsContent value="overview">Workspace overview</TabsContent>
    </Tabs>
  ),
  play: async ({ canvas }) => {
    await userEvent.click(canvas.getByRole('tab'));
    await userEvent.tab();
    const panel = canvas.getByRole('tabpanel');
    await expect(panel).toHaveFocus();
    await expect(getComputedStyle(panel).boxShadow).not.toBe('none');
    await expect(panel.matches(':focus-visible')).toBe(true);
  },
};

/**
 * Primitives and raw controls share the `focus-ring` style: a solid 2px ring
 * plus a transparent outline that forced-colors mode paints. The outline is set
 * only while focused, or forced-colors mode would draw it on every control.
 */
export const SharedFocusRing: Story = {
  render: () => (
    <div className="flex max-w-sm flex-col items-start gap-3 p-4">
      <Button variant="destructive">Delete</Button>
      <Input aria-label="Name" aria-invalid placeholder="Name" />
      <Select>
        <SelectTrigger aria-label="Provider">
          <SelectValue placeholder="Provider" />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="claude">Claude</SelectItem>
        </SelectContent>
      </Select>
      <Checkbox aria-label="Agree" />
      <Switch aria-label="Notifications" />
      <button type="button" className="rounded-sm focus-ring">
        Raw row
      </button>
    </div>
  ),
  play: async ({ canvas, canvasElement }) => {
    const controls = [
      canvas.getByRole('button', { name: 'Delete' }),
      canvas.getByRole('textbox', { name: 'Name' }),
      canvas.getByRole('combobox', { name: 'Provider' }),
      canvas.getByRole('checkbox', { name: 'Agree' }),
      canvas.getByRole('switch', { name: 'Notifications' }),
      canvas.getByRole('button', { name: 'Raw row' }),
    ];
    for (const control of controls) {
      await expect(getComputedStyle(control).outlineStyle).toBe('none');
    }
    // One solid ring for all, including the destructive and invalid controls.
    const sample = canvasElement.ownerDocument.createElement('span');
    sample.style.color = 'var(--ring)';
    canvasElement.append(sample);
    const ring = `${getComputedStyle(sample).color} 0px 0px 0px 2px`;
    sample.remove();
    for (const control of controls) {
      await userEvent.tab();
      await expect(control).toHaveFocus();
      const style = getComputedStyle(control);
      await expect(style.outlineStyle).toBe('solid');
      await expect(style.outlineWidth).toBe('2px');
      await expect(style.boxShadow).toContain(ring);
    }
  },
};

/**
 * Menu items move a highlight rather than tab focus. Only the highlighted item
 * carries the transparent outline that forced-colors mode paints in place of
 * its background; upstream's `outline-hidden` would outline every item there.
 */
export const MenuHighlightOutline: Story = {
  render: () => (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button>Workspace actions</Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent>
        <DropdownMenuItem>Rename</DropdownMenuItem>
        <DropdownMenuItem>Archive</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  ),
  play: async ({ canvas, canvasElement }) => {
    canvas.getByRole('button', { name: 'Workspace actions' }).focus();
    await userEvent.keyboard('{Enter}');
    const menu = within(await within(canvasElement.ownerDocument.body).findByRole('menu'));
    const rename = menu.getByRole('menuitem', { name: 'Rename' });
    const archive = menu.getByRole('menuitem', { name: 'Archive' });
    await expect(rename).toHaveFocus();
    await expect(getComputedStyle(rename).outlineStyle).toBe('solid');
    await expect(getComputedStyle(rename).outlineWidth).toBe('2px');
    await expect(getComputedStyle(archive).outlineStyle).toBe('none');
    await userEvent.keyboard('{ArrowDown}');
    await expect(archive).toHaveFocus();
    await expect(getComputedStyle(archive).outlineStyle).toBe('solid');
    await expect(getComputedStyle(rename).outlineStyle).toBe('none');
    await userEvent.keyboard('{Escape}');
  },
};

export const ThemedSlider: Story = {
  render: () => <Slider defaultValue={[50]} className="m-4 max-w-sm" aria-label="Volume" />,
  play: async ({ canvas, canvasElement }) => {
    const thumb = canvas.getByRole('slider');
    const sample = canvasElement.ownerDocument.createElement('span');
    sample.style.backgroundColor = 'var(--background)';
    thumb.after(sample);
    try {
      await expect(getComputedStyle(thumb).backgroundColor).toBe(
        getComputedStyle(sample).backgroundColor
      );
    } finally {
      sample.remove();
    }
  },
};

export const RangeValueAnnouncements: Story = {
  render: () => (
    <Slider
      defaultValue={[20, 80]}
      className="m-4 max-w-sm"
      aria-label="Range"
      aria-valuetext="20 percent"
    />
  ),
  play: async ({ canvas }) => {
    const thumbs = canvas.getAllByRole('slider', { name: 'Range' });
    await expect(thumbs).toHaveLength(2);
    await expect(thumbs[0]).toHaveAttribute('aria-valuenow', '20');
    await expect(thumbs[1]).toHaveAttribute('aria-valuenow', '80');
    for (const thumb of thumbs) {
      await expect(thumb).not.toHaveAttribute('aria-valuetext');
    }
  },
};

export const SheetHeading: Story = {
  render: () => (
    <Sheet>
      <SheetTrigger asChild>
        <Button>Open sheet</Button>
      </SheetTrigger>
      <SheetContent>
        <SheetTitle>Workspace settings</SheetTitle>
        <SheetDescription>Configure your workspace.</SheetDescription>
      </SheetContent>
    </Sheet>
  ),
  play: async ({ canvas, canvasElement }) => {
    await userEvent.click(canvas.getByRole('button', { name: 'Open sheet' }));
    const title = await within(canvasElement.ownerDocument.body).findByRole('heading', {
      name: 'Workspace settings',
    });
    await expect(getComputedStyle(title).fontSize).toBe('18px');
  },
};
