// @vitest-environment jsdom
import { createElement } from 'react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { NewSessionAccountAction, NewSessionAccountActionView } from './new-session-account-action';

const { claudeProfiles } = vi.hoisted(() => ({
  claudeProfiles: [] as { id: string; label: string; authenticated: boolean }[],
}));

vi.mock('@/client/data/trpc', () => ({
  trpc: {
    claudeAccounts: { list: { useQuery: () => ({ data: claudeProfiles }) } },
    codexAccounts: {
      list: { useQuery: () => ({ data: undefined, error: new Error('Local only') }) },
    },
  },
}));
it('offers Auto and every authenticated account when launching another Codex chat', () => {
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  const onCreate = vi.fn();
  try {
    flushSync(() =>
      root.render(
        createElement(NewSessionAccountActionView, {
          onCreate,
          accounts: [
            { id: 'a', label: 'Personal', authenticated: true },
            { id: 'b', label: 'Work', authenticated: true },
          ],
        })
      )
    );
    flushSync(() =>
      container
        .querySelector('button')
        ?.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'ArrowDown' }))
    );
    expect(
      [...document.querySelectorAll('[role="menuitem"]')].map((item) => item.textContent)
    ).toEqual(['Auto', 'Personal', 'Work']);
    const work = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
      (item) => item.textContent === 'Work'
    );
    expect(work).toBeDefined();
    flushSync(() => work?.click());
    expect(onCreate).toHaveBeenLastCalledWith('b');
  } finally {
    flushSync(() => root.unmount());
    container.remove();
  }
});
it('keeps a single-account launch as one click with Auto', () => {
  const container = document.createElement('div');
  const root = createRoot(container);
  const onCreate = vi.fn();
  try {
    flushSync(() =>
      root.render(
        createElement(NewSessionAccountActionView, {
          onCreate,
          accounts: [{ id: 'a', label: 'Personal', authenticated: true }],
        })
      )
    );
    flushSync(() => container.querySelector('button')?.click());
    expect(onCreate).toHaveBeenCalledWith(undefined);
  } finally {
    flushSync(() => root.unmount());
  }
});

it('preserves remote new-chat compatibility when local account management is unavailable', () => {
  const container = document.createElement('div');
  const root = createRoot(container);
  const onCreate = vi.fn();
  try {
    flushSync(() =>
      root.render(createElement(NewSessionAccountAction, { provider: 'CODEX', onCreate }))
    );
    flushSync(() => container.querySelector('button')?.click());
    expect(onCreate).toHaveBeenCalledWith(undefined);
  } finally {
    flushSync(() => root.unmount());
  }
});

it('keeps Claude launches as one click with Auto', () => {
  const container = document.createElement('div');
  const root = createRoot(container);
  const onCreate = vi.fn();
  try {
    flushSync(() =>
      root.render(createElement(NewSessionAccountAction, { provider: 'CLAUDE', onCreate }))
    );
    flushSync(() => container.querySelector('button')?.click());
    expect(onCreate).toHaveBeenCalledWith(undefined);
    expect(container.querySelector('[aria-haspopup]')).toBeNull();
  } finally {
    flushSync(() => root.unmount());
  }
});

it('offers named Claude profiles and passes a Claude-only selection', () => {
  claudeProfiles.push(
    { id: 'claude-native-default', label: 'Native default', authenticated: true },
    { id: 'work', label: 'Claude work', authenticated: true }
  );
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  const onCreate = vi.fn();
  try {
    flushSync(() =>
      root.render(createElement(NewSessionAccountAction, { provider: 'CLAUDE', onCreate }))
    );
    flushSync(() =>
      container
        .querySelector('button')
        ?.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'ArrowDown' }))
    );
    expect(document.body.textContent).toContain('New Claude chat');
    const items = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')];
    expect(items.map((item) => item.textContent)).toEqual([
      'Auto',
      'Native default',
      'Claude work',
    ]);
    flushSync(() => items.find((item) => item.textContent === 'Claude work')?.click());
    expect(onCreate).toHaveBeenCalledWith({ claudeAccountId: 'work' });
  } finally {
    flushSync(() => root.unmount());
    container.remove();
    claudeProfiles.length = 0;
  }
});
