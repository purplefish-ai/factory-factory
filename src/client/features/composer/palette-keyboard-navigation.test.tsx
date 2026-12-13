// @vitest-environment jsdom
import { createElement, useLayoutEffect, useRef } from 'react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  type PaletteKeyboardHandle,
  usePaletteKeyboardNavigation,
} from './palette-keyboard-navigation';

const rendered = vi.fn();
const committed: number[] = [];
const noop = () => undefined;

function Palette({
  open,
  resetKey,
  onSelectByIndex,
  paletteRef,
  onOpenChange = noop,
}: {
  open: boolean;
  resetKey: string;
  onSelectByIndex: (index: number) => boolean;
  paletteRef: React.RefObject<PaletteKeyboardHandle | null>;
  onOpenChange?: (open: boolean) => void;
}) {
  rendered();
  const anchorRef = useRef<HTMLElement>(null);
  const { selectedIndex } = usePaletteKeyboardNavigation({
    open,
    itemCount: 3,
    resetKey,
    onOpenChange,
    onSelectByIndex,
    anchorRef,
    paletteRef,
  });
  // Layout effects see each commit before passive effects could correct it.
  useLayoutEffect(() => {
    committed.push(selectedIndex);
  });
  return null;
}

afterEach(() => {
  committed.length = 0;
});

describe('usePaletteKeyboardNavigation', () => {
  it('renders once per filter change while the first item is selected', () => {
    const root = createRoot(document.createElement('div'));
    const paletteRef = { current: null };
    rendered.mockClear();
    for (const resetKey of ['', 'a', 'ab', 'a']) {
      flushSync(() =>
        root.render(
          <Palette open resetKey={resetKey} onSelectByIndex={() => true} paletteRef={paletteRef} />
        )
      );
    }
    flushSync(() => root.unmount());
    expect(committed).toEqual([0, 0, 0, 0]);
    expect(rendered).toHaveBeenCalledTimes(4);
  });

  it('selects the first item in the first commit after the filter changes or it reopens', () => {
    const root = createRoot(document.createElement('div'));
    const paletteRef: React.RefObject<PaletteKeyboardHandle | null> = { current: null };
    const onSelectByIndex = vi.fn(() => true);
    const render = (open: boolean, resetKey: string) =>
      flushSync(() =>
        root.render(createElement(Palette, { open, resetKey, onSelectByIndex, paletteRef }))
      );

    render(true, '');
    flushSync(() => paletteRef.current?.handleKeyDown('ArrowDown'));
    flushSync(() => paletteRef.current?.handleKeyDown('ArrowDown'));
    expect(committed.at(-1)).toBe(2);
    expect(paletteRef.current?.handleKeyDown('Enter')).toBe('handled');
    expect(onSelectByIndex).toHaveBeenLastCalledWith(2);

    committed.length = 0;
    render(true, 'a');
    expect(committed).toEqual([0]);

    flushSync(() => paletteRef.current?.handleKeyDown('ArrowDown'));
    render(false, 'a');
    committed.length = 0;
    render(true, 'a');
    expect(committed).toEqual([0]);
    expect(paletteRef.current?.handleKeyDown('Tab')).toBe('handled');
    expect(onSelectByIndex).toHaveBeenLastCalledWith(0);
    flushSync(() => root.unmount());
  });

  it('asks to close on Escape and on a click outside, with onOpenChange(false)', () => {
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    const paletteRef: React.RefObject<PaletteKeyboardHandle | null> = { current: null };
    const onOpenChange = vi.fn();
    flushSync(() =>
      root.render(
        createElement(Palette, {
          open: true,
          resetKey: '',
          onSelectByIndex: () => true,
          paletteRef,
          onOpenChange,
        })
      )
    );

    expect(paletteRef.current?.handleKeyDown('Escape')).toBe('handled');
    expect(onOpenChange).toHaveBeenLastCalledWith(false);

    onOpenChange.mockClear();
    document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    expect(onOpenChange).toHaveBeenCalledExactlyOnceWith(false);
    flushSync(() => root.unmount());
    container.remove();
  });
});
