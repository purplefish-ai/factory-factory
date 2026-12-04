// @vitest-environment jsdom
import { act, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { Disclosure } from './disclosure';

const roots: ReturnType<typeof createRoot>[] = [];

function render(element: React.ReactElement) {
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  roots.push(root);
  act(() => root.render(element));
  return container;
}

function parts(container: HTMLElement) {
  const trigger = container.querySelector<HTMLButtonElement>('button[aria-expanded]');
  const content = container.querySelector<HTMLElement>('[data-slot="collapsible-content"]');
  return { trigger, content };
}

afterEach(() => {
  for (const root of roots.splice(0)) {
    act(() => root.unmount());
  }
  document.body.replaceChildren();
});

it('toggles hidden content from a summary button, like <details>', () => {
  const container = render(
    <Disclosure summary="Raw payload">
      <p>payload body</p>
    </Disclosure>
  );
  const { trigger, content } = parts(container);
  expect(trigger?.textContent).toBe('Raw payload');
  expect(trigger?.type).toBe('button');
  expect(trigger?.getAttribute('aria-expanded')).toBe('false');
  expect(trigger?.className).toContain('focus-ring');
  // Closed content stays mounted and hidden, so fields inside keep their state.
  expect(content?.hidden).toBe(true);
  expect(content?.textContent).toBe('payload body');

  act(() => trigger?.click());
  expect(trigger?.getAttribute('aria-expanded')).toBe('true');
  expect(trigger?.getAttribute('aria-controls')).toBe(content?.id);
  expect(content?.hidden).toBe(false);

  act(() => trigger?.click());
  expect(trigger?.getAttribute('aria-expanded')).toBe('false');
  expect(content?.hidden).toBe(true);
});

it('opens by default with defaultOpen', () => {
  const container = render(
    <Disclosure summary="Details" defaultOpen>
      details
    </Disclosure>
  );
  expect(parts(container).trigger?.getAttribute('aria-expanded')).toBe('true');
  expect(parts(container).content?.hidden).toBe(false);
});

it('mounts lazy content only while open', () => {
  const container = render(
    <Disclosure summary="Inbox" lazy>
      <p>inbox panel</p>
    </Disclosure>
  );
  expect(container.textContent).not.toContain('inbox panel');
  act(() => parts(container).trigger?.click());
  expect(container.textContent).toContain('inbox panel');
  act(() => parts(container).trigger?.click());
  expect(container.textContent).not.toContain('inbox panel');
});

function ControlledDisclosure({ onOpenChange }: { onOpenChange: (open: boolean) => void }) {
  const [open, setOpen] = useState(true);
  return (
    <Disclosure
      summary="Completed · 2"
      open={open}
      onOpenChange={(next) => {
        onOpenChange(next);
        setOpen(next);
      }}
    >
      rows
    </Disclosure>
  );
}

it('follows a controlled open state and reports requested changes', () => {
  const onOpenChange = vi.fn();
  const container = render(<ControlledDisclosure onOpenChange={onOpenChange} />);
  expect(parts(container).trigger?.getAttribute('aria-expanded')).toBe('true');
  act(() => parts(container).trigger?.click());
  expect(onOpenChange).toHaveBeenCalledWith(false);
  expect(parts(container).trigger?.getAttribute('aria-expanded')).toBe('false');
  expect(parts(container).content?.hidden).toBe(true);
});

it('places the decorative chevron before or after the summary', () => {
  const start = render(<Disclosure summary="Start">x</Disclosure>);
  const end = render(
    <Disclosure summary="End" chevron="end">
      x
    </Disclosure>
  );
  const startTrigger = parts(start).trigger;
  const endTrigger = parts(end).trigger;
  expect(startTrigger?.firstElementChild?.tagName).toBe('svg');
  expect(startTrigger?.firstElementChild?.getAttribute('aria-hidden')).toBe('true');
  expect(endTrigger?.lastElementChild?.tagName).toBe('svg');
  expect(endTrigger?.firstChild?.textContent).toBe('End');
});
