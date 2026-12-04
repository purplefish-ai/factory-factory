// @vitest-environment jsdom
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { setShortcutEnvironmentForTesting } from '@/client/lib/keyboard-shortcuts';
import { settle } from '@/test-utils/react-act';
import { useTablistFocus } from './use-tablist-focus';

let container: HTMLDivElement;
let root: Root;
let update: (change: (tabs: Tab[]) => Tab[]) => void;

interface Tab {
  name: string;
  disabled?: boolean;
}

function Tablist({ initial }: { initial: Tab[] }) {
  const ref = useTablistFocus();
  const [tabs, setTabs] = useState(initial);
  update = setTabs;
  return (
    <div ref={ref}>
      <div role="tablist">
        {tabs.map(({ name, disabled }) => (
          <button
            key={name}
            type="button"
            role="tab"
            aria-disabled={disabled ? 'true' : undefined}
            aria-keyshortcuts="Delete"
            tabIndex={-1}
            onKeyDown={(event) => {
              if (event.key === 'Delete') {
                setTabs((items) => items.filter((item) => item.name !== name));
              }
            }}
          >
            {name}
          </button>
        ))}
      </div>
    </div>
  );
}

const names = (...values: string[]) => values.map((name) => ({ name }));
const tab = (name: string) =>
  [...container.querySelectorAll<HTMLElement>('[role="tab"]')].find(
    (element) => element.textContent === name
  );
const tabIndexes = () =>
  [...container.querySelectorAll<HTMLElement>('[role="tab"]')].map(
    (element) => `${element.textContent}:${element.tabIndex}`
  );

function render(initial: Tab[]) {
  act(() => root.render(<Tablist initial={initial} />));
}

async function pressDelete(name: string) {
  const target = tab(name);
  target?.focus();
  await act(() => {
    target?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true }));
  });
  // The hook restores focus one task after the tab leaves.
  await settle();
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  setShortcutEnvironmentForTesting({ platform: 'other' });
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  setShortcutEnvironmentForTesting(null);
  vi.unstubAllGlobals();
});

it('keeps one tab stop on the focused tab', async () => {
  render(names('Alpha', 'Beta', 'Gamma'));
  await act(async () => tab('Beta')?.focus());
  expect(tabIndexes()).toEqual(['Alpha:-1', 'Beta:0', 'Gamma:-1']);
  await act(async () => tab('Gamma')?.focus());
  expect(tabIndexes()).toEqual(['Alpha:-1', 'Beta:-1', 'Gamma:0']);
});

it("focuses the tab that takes the closed tab's place after a keyboard close", async () => {
  render(names('Alpha', 'Beta', 'Gamma'));
  await pressDelete('Beta');
  expect(document.activeElement).toBe(tab('Gamma'));
  expect(tabIndexes()).toEqual(['Alpha:-1', 'Gamma:0']);
});

it('focuses the new last tab when the last tab closes', async () => {
  render(names('Alpha', 'Beta'));
  await pressDelete('Beta');
  expect(document.activeElement).toBe(tab('Alpha'));
});

it('moves focus on when the focused tab becomes disabled', async () => {
  render(names('Alpha', 'Beta', 'Gamma'));
  await act(async () => tab('Beta')?.focus());
  await act(async () =>
    update((tabs) =>
      tabs.map((item) => (item.name === 'Beta' ? { ...item, disabled: true } : item))
    )
  );
  await settle();
  expect(document.activeElement).toBe(tab('Gamma'));
});

it('leaves focus alone when it already left the tablist', async () => {
  render(names('Alpha', 'Beta'));
  const outside = document.createElement('button');
  document.body.append(outside);
  try {
    await act(async () => tab('Beta')?.focus());
    await act(async () => outside.focus());
    await act(async () => update((tabs) => tabs.filter((item) => item.name !== 'Beta')));
    await settle();
    expect(document.activeElement).toBe(outside);
  } finally {
    outside.remove();
  }
});

it('does not take focus from a control that claimed it before the restore', async () => {
  render(names('Alpha', 'Beta'));
  const dialogControl = document.createElement('button');
  document.body.append(dialogControl);
  try {
    tab('Beta')?.focus();
    await act(() => {
      tab('Beta')?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true }));
    });
    // A dialog's close autofocus lands between the removal and the restore.
    dialogControl.focus();
    await settle();
    expect(document.activeElement).toBe(dialogControl);
  } finally {
    dialogControl.remove();
  }
});
