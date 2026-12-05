import type { Meta, StoryObj } from '@storybook/react';
import { useState } from 'react';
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
import { Progress } from './progress';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from './select';
import { Separator } from './separator';
import { Sheet, SheetContent, SheetDescription, SheetTitle, SheetTrigger } from './sheet';
import { Slider } from './slider';
import { Switch } from './switch';
import { Tabs, TabsContent, TabsList, TabsTrigger } from './tabs';
import { Toggle } from './toggle';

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

/** The declarations globals.css gives a slider pseudo-element, which getComputedStyle cannot read. */
function sliderRule(pseudo: string): CSSStyleDeclaration | undefined {
  const rules = (list: CSSRuleList): CSSStyleRule[] =>
    Array.from(list).flatMap((rule) =>
      rule instanceof CSSStyleRule
        ? [rule, ...rules(rule.cssRules)]
        : rule instanceof CSSGroupingRule
          ? rules(rule.cssRules)
          : []
    );
  return Array.from(document.styleSheets)
    .flatMap((sheet) => rules(sheet.cssRules))
    .find(
      (rule) =>
        rule.selectorText.includes(pseudo) &&
        (rule.selectorText.includes('slider') || rule.parentRule instanceof CSSStyleRule)
    )?.style;
}

export const ThemedSlider: Story = {
  render: () => <Slider defaultValue={50} className="m-4 max-w-sm" aria-label="Volume" />,
  play: async ({ canvas }) => {
    const slider = canvas.getByRole('slider', { name: 'Volume' });
    await expect(slider).toHaveValue('50');
    await expect(slider.style.getPropertyValue('--slider-fill')).toBe('50%');
    // globals.css draws the input itself rather than the platform control.
    await expect(getComputedStyle(slider).appearance).toBe('none');
    // It takes the track's height in the layout, as the Radix root did; the thumb overflows it.
    await expect(getComputedStyle(slider).height).toBe('6px');
    // The thumb sits on the page background with a primary border, in both themes.
    const thumb = sliderRule('::-webkit-slider-thumb');
    await expect(thumb?.getPropertyValue('background')).toContain('var(--background)');
    await expect(thumb?.getPropertyValue('border')).toContain('var(--primary)');
    const track = sliderRule('::-webkit-slider-runnable-track');
    await expect(track?.getPropertyValue('background')).toContain('var(--slider-fill');
  },
};

export const ThemedSliderDark: Story = { ...ThemedSlider, globals: { theme: 'dark' } };

function ControlledSlider() {
  const [value, setValue] = useState(50);
  const [committed, setCommitted] = useState<number[]>([]);
  return (
    <div className="m-4 max-w-sm space-y-2">
      <Slider
        value={value}
        onValueChange={setValue}
        onValueCommit={(next) => setCommitted((all) => [...all, next])}
        min={0}
        max={100}
        step={5}
        aria-label="Volume"
        aria-valuetext={`${value} percent`}
      />
      <output aria-label="Committed">{committed.join(',')}</output>
    </div>
  );
}

/**
 * Moves the thumb as the browser does: `input` for each value, then `change`
 * on release. Synthetic key events do not step a native range input, so
 * keyboard steps are checked with real keys in the running app instead.
 */
function slide(slider: HTMLInputElement, values: number[]) {
  const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
  for (const value of values) {
    setValue?.call(slider, String(value));
    slider.dispatchEvent(new Event('input', { bubbles: true }));
  }
  slider.dispatchEvent(new Event('change', { bubbles: true }));
}

export const SliderValueAndCommit: Story = {
  render: () => <ControlledSlider />,
  play: async ({ canvas }) => {
    const slider = canvas.getByRole('slider', { name: 'Volume' });
    if (!(slider instanceof HTMLInputElement)) {
      throw new Error('The slider is not a range input');
    }
    await expect(slider).toHaveAttribute('type', 'range');
    await expect(slider).toHaveAttribute('step', '5');
    await expect(slider).toHaveAttribute('aria-valuetext', '50 percent');
    await userEvent.tab();
    await expect(slider).toHaveFocus();
    slide(slider, [55, 60, 65]);
    await expect(slider).toHaveValue('65');
    await expect(slider).toHaveAttribute('aria-valuetext', '65 percent');
    await expect(slider.style.getPropertyValue('--slider-fill')).toBe('65%');
    // A drag commits once, at release.
    await expect(canvas.getByRole('status', { name: 'Committed' })).toHaveTextContent(/^65$/);
  },
};

function ToggleHarness() {
  const [pressed, setPressed] = useState(false);
  return (
    <div className="m-4 flex gap-2">
      <Toggle pressed={pressed} onPressedChange={setPressed} aria-label="Include archived">
        Include archived
      </Toggle>
      <Toggle variant="outline" defaultPressed aria-label="Pin workspace">
        Pin
      </Toggle>
      <Toggle disabled>Unavailable</Toggle>
    </div>
  );
}

export const ToggleKeyboard: Story = {
  render: () => <ToggleHarness />,
  play: async ({ canvas }) => {
    const archived = canvas.getByRole('button', { name: 'Include archived' });
    const pin = canvas.getByRole('button', { name: 'Pin workspace' });
    await expect(archived).toHaveAttribute('aria-pressed', 'false');
    await expect(pin).toHaveAttribute('aria-pressed', 'true');
    await expect(pin).toHaveAttribute('data-state', 'on');
    await userEvent.tab();
    await expect(archived).toHaveFocus();
    await userEvent.keyboard(' ');
    await expect(archived).toHaveAttribute('aria-pressed', 'true');
    await expect(archived).toHaveAttribute('data-state', 'on');
    await userEvent.keyboard('{Enter}');
    await expect(archived).toHaveAttribute('aria-pressed', 'false');
    await userEvent.tab();
    await expect(pin).toHaveFocus();
    await userEvent.keyboard(' ');
    await expect(pin).toHaveAttribute('aria-pressed', 'false');
    // The disabled toggle is skipped.
    await userEvent.tab();
    await expect(canvas.getByRole('button', { name: 'Unavailable' })).not.toHaveFocus();
  },
};

export const ProgressAndSeparator: Story = {
  render: () => (
    <div className="m-4 max-w-sm space-y-3">
      <Progress value={60} aria-label="Build progress" />
      <Separator />
      <Separator decorative={false} />
      <div className="flex h-6 items-center gap-2">
        <span>Left</span>
        <Separator decorative={false} orientation="vertical" />
        <span>Right</span>
      </div>
    </div>
  ),
  play: async ({ canvas, canvasElement }) => {
    const bar = canvas.getByRole('progressbar', { name: 'Build progress' });
    await expect(bar).toHaveAttribute('aria-valuenow', '60');
    await expect(bar).toHaveAttribute('aria-valuetext', '60%');
    const indicator = bar.firstElementChild;
    if (!(indicator instanceof HTMLElement)) {
      throw new Error('The progress indicator is missing');
    }
    // The indicator fills 60% of the bar.
    const { width } = bar.getBoundingClientRect();
    await expect(
      Math.round(indicator.getBoundingClientRect().right - bar.getBoundingClientRect().left)
    ).toBe(Math.round(width * 0.6));
    const separators = canvas.getAllByRole('separator');
    await expect(separators).toHaveLength(2);
    await expect(separators[0]).not.toHaveAttribute('aria-orientation');
    await expect(separators[1]).toHaveAttribute('aria-orientation', 'vertical');
    await expect(canvasElement.querySelectorAll('[data-slot="separator"]')).toHaveLength(3);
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
