// @vitest-environment jsdom

import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Label } from './label';
import { Progress } from './progress';
import { Separator } from './separator';
import { Slider } from './slider';
import { Toggle } from './toggle';

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

async function render(children: ReactNode) {
  await act(() => root.render(children));
}

function rangeInput(): HTMLInputElement {
  const input = container.querySelector('input[type="range"]');
  if (!(input instanceof HTMLInputElement)) {
    throw new Error('No range input');
  }
  return input;
}

/** What a browser does as the user moves the thumb: `input` per value, then `change` at release. */
async function slideTo(input: HTMLInputElement, values: number[]) {
  const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
  for (const value of values) {
    await act(() => {
      setValue?.call(input, String(value));
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
  }
  await act(() => input.dispatchEvent(new Event('change', { bubbles: true })));
}

describe('Slider', () => {
  it('starts an uncontrolled slider at the minimum, not halfway', async () => {
    await render(<Slider min={10} max={20} aria-label="Volume" />);
    const input = rangeInput();
    expect(input.value).toBe('10');
    expect(input.min).toBe('10');
    expect(input.max).toBe('20');
    expect(input.step).toBe('1');
    expect(input.getAttribute('aria-label')).toBe('Volume');
    expect(input.style.getPropertyValue('--slider-fill')).toBe('0%');
  });

  it('moves an uncontrolled slider and fills the track to its value', async () => {
    const onValueChange = vi.fn();
    const onValueCommit = vi.fn();
    await render(
      <Slider
        defaultValue={50}
        onValueChange={onValueChange}
        onValueCommit={onValueCommit}
        aria-label="Volume"
        aria-valuetext="50 percent"
      />
    );
    const input = rangeInput();
    expect(input.getAttribute('aria-valuetext')).toBe('50 percent');
    expect(input.style.getPropertyValue('--slider-fill')).toBe('50%');
    await slideTo(input, [60, 75]);
    expect(input.value).toBe('75');
    expect(input.style.getPropertyValue('--slider-fill')).toBe('75%');
    expect(onValueChange.mock.calls).toEqual([[60], [75]]);
    expect(onValueCommit.mock.calls).toEqual([[75]]);
  });

  it('reports each value while dragging and commits once at release', async () => {
    const onValueChange = vi.fn();
    const onValueCommit = vi.fn();
    const controlled = (value: number) => (
      <Slider
        value={value}
        min={80}
        max={130}
        step={5}
        onValueChange={onValueChange}
        onValueCommit={onValueCommit}
      />
    );
    await render(controlled(100));
    const input = rangeInput();
    expect(input.style.getPropertyValue('--slider-fill')).toBe('40%');
    await slideTo(input, [105, 110]);
    expect(onValueChange.mock.calls).toEqual([[105], [110]]);
    expect(onValueCommit.mock.calls).toEqual([[110]]);
    // The owner has not taken the value, so the input still shows its own.
    expect(input.value).toBe('100');

    // A controlled slider shows what its owner passes.
    await render(controlled(120));
    expect(input.value).toBe('120');
    expect(input.style.getPropertyValue('--slider-fill')).toBe('80%');
  });

  it('labels the input itself, so a label element names it', async () => {
    await render(
      <>
        <Label htmlFor="speed">Speed</Label>
        <Slider id="speed" disabled />
      </>
    );
    const input = rangeInput();
    expect(input.id).toBe('speed');
    expect(input.labels?.[0]?.textContent).toBe('Speed');
    expect(input.disabled).toBe(true);
  });
});

describe('Toggle', () => {
  function toggle(): HTMLButtonElement {
    const button = container.querySelector('button');
    if (!button) {
      throw new Error('No toggle');
    }
    return button;
  }

  it('is a pressed-state button that keeps its own state when uncontrolled', async () => {
    const onPressedChange = vi.fn();
    await render(<Toggle onPressedChange={onPressedChange}>Pin</Toggle>);
    const button = toggle();
    expect(button.type).toBe('button');
    expect(button.getAttribute('aria-pressed')).toBe('false');
    expect(button.dataset.state).toBe('off');
    await act(() => button.click());
    expect(button.getAttribute('aria-pressed')).toBe('true');
    expect(button.dataset.state).toBe('on');
    await act(() => button.click());
    expect(onPressedChange.mock.calls).toEqual([[true], [false]]);
  });

  it('starts from defaultPressed', async () => {
    await render(<Toggle defaultPressed>Pin</Toggle>);
    expect(toggle().getAttribute('aria-pressed')).toBe('true');
  });

  it('shows the controlled state and only asks its owner to change it', async () => {
    const onPressedChange = vi.fn();
    await render(
      <Toggle pressed onPressedChange={onPressedChange}>
        Pin
      </Toggle>
    );
    await act(() => toggle().click());
    expect(onPressedChange).toHaveBeenCalledWith(false);
    expect(toggle().getAttribute('aria-pressed')).toBe('true');
  });

  it('does not change when disabled or when a click handler prevents it', async () => {
    const onPressedChange = vi.fn();
    await render(
      <Toggle disabled onPressedChange={onPressedChange}>
        Pin
      </Toggle>
    );
    expect(toggle().dataset.disabled).toBe('');
    expect(toggle().disabled).toBe(true);
    await act(() => toggle().click());
    expect(toggle().getAttribute('aria-pressed')).toBe('false');
    expect(onPressedChange).not.toHaveBeenCalled();
    await render(
      <Toggle onClick={(event) => event.preventDefault()} onPressedChange={onPressedChange}>
        Pin
      </Toggle>
    );
    await act(() => toggle().click());
    expect(onPressedChange).not.toHaveBeenCalled();
    expect(toggle().getAttribute('aria-pressed')).toBe('false');
  });
});

describe('Progress', () => {
  it('is a progressbar with its value, range and percentage', async () => {
    await render(<Progress value={60} aria-label="Build progress" />);
    const bar = container.querySelector('[role="progressbar"]');
    expect(bar?.getAttribute('aria-label')).toBe('Build progress');
    expect(bar?.getAttribute('aria-valuemin')).toBe('0');
    expect(bar?.getAttribute('aria-valuemax')).toBe('100');
    expect(bar?.getAttribute('aria-valuenow')).toBe('60');
    expect(bar?.getAttribute('aria-valuetext')).toBe('60%');
    expect(bar?.getAttribute('data-state')).toBe('loading');
    const indicator = bar?.firstElementChild;
    expect(indicator?.tagName).toBe('DIV');
    expect(indicator?.getAttribute('style')).toContain('translateX(-40%)');
  });

  it('shows a full bar at the maximum and an empty indeterminate one without a value', async () => {
    await render(<Progress value={100} />);
    expect(container.querySelector('[role="progressbar"]')?.getAttribute('data-state')).toBe(
      'complete'
    );
    await render(<Progress />);
    const bar = container.querySelector('[role="progressbar"]');
    expect(bar?.getAttribute('data-state')).toBe('indeterminate');
    expect(bar?.hasAttribute('aria-valuenow')).toBe(false);
    expect(bar?.firstElementChild?.getAttribute('style')).toContain('translateX(-100%)');
  });

  it('draws an empty indeterminate bar for a maximum of zero', async () => {
    await render(<Progress value={5} max={0} />);
    const bar = container.querySelector('[role="progressbar"]');
    expect(bar?.getAttribute('data-state')).toBe('indeterminate');
    expect(bar?.firstElementChild?.getAttribute('style')).toContain('translateX(-100%)');
  });

  it('announces a value outside the range at the nearer end', async () => {
    await render(<Progress value={140} />);
    const bar = container.querySelector('[role="progressbar"]');
    expect(bar?.getAttribute('aria-valuenow')).toBe('100');
    expect(bar?.getAttribute('aria-valuetext')).toBe('100%');
    expect(bar?.getAttribute('data-state')).toBe('complete');
    await render(<Progress value={-5} />);
    expect(container.querySelector('[role="progressbar"]')?.getAttribute('aria-valuenow')).toBe(
      '0'
    );
  });
});

describe('Separator', () => {
  it('is hidden from assistive technology when decorative, the default', async () => {
    await render(<Separator />);
    const rule = container.querySelector('[data-slot="separator"]');
    expect(rule?.getAttribute('role')).toBe('none');
    expect(rule?.hasAttribute('aria-orientation')).toBe(false);
    expect(rule?.getAttribute('data-orientation')).toBe('horizontal');
    expect(rule?.className).toContain('h-px');
  });

  it('is a separator with its orientation when not decorative', async () => {
    await render(<Separator decorative={false} orientation="vertical" />);
    const rule = container.querySelector('[data-slot="separator"]');
    // An hr is a separator without a role attribute.
    expect(rule?.tagName).toBe('HR');
    expect(rule?.hasAttribute('role')).toBe(false);
    expect(rule?.getAttribute('aria-orientation')).toBe('vertical');
    expect(rule?.className).toContain('w-px');
    await render(<Separator decorative={false} />);
    expect(
      container.querySelector('[data-slot="separator"]')?.hasAttribute('aria-orientation')
    ).toBe(false);
  });
});

describe('Label', () => {
  it('labels its control and keeps a double-click from selecting text', async () => {
    await render(
      <>
        <Label htmlFor="name">Name</Label>
        <input id="name" />
      </>
    );
    const label = container.querySelector('label');
    expect(container.querySelector('input')?.labels?.[0]).toBe(label);
    const single = new MouseEvent('mousedown', { bubbles: true, cancelable: true, detail: 1 });
    const double = new MouseEvent('mousedown', { bubbles: true, cancelable: true, detail: 2 });
    label?.dispatchEvent(single);
    label?.dispatchEvent(double);
    expect(single.defaultPrevented).toBe(false);
    expect(double.defaultPrevented).toBe(true);
  });

  it('leaves a double-click in a wrapped control alone', async () => {
    await render(
      <Label>
        Name <input />
      </Label>
    );
    const double = new MouseEvent('mousedown', { bubbles: true, cancelable: true, detail: 2 });
    container.querySelector('input')?.dispatchEvent(double);
    expect(double.defaultPrevented).toBe(false);
  });
});
