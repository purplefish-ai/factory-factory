// @vitest-environment jsdom
import { onlineManager } from '@tanstack/react-query';
import { act, type ReactElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  createSettingsServer,
  renderWithSettingsServer,
} from '@/client/testing/user-settings-queries.test-harness';
import type { ClaudeAccountSummary } from '@/shared/claude-accounts';
import { actFlushSync, settle, waitForCheck } from '@/test-utils/react-act';
import { ClaudeAccountsSettings } from './claude-accounts-settings';
import { ClaudeAccountsView } from './claude-accounts-view';

const work: ClaudeAccountSummary = {
  id: 'work',
  label: 'Work',
  kind: 'MANAGED',
  authenticated: true,
  enabled: true,
  email: 'work@example.test',
  usage: {
    provider: 'CLAUDE',
    status: 'available',
    updatedAt: '2026-12-07T12:00:00Z',
    windows: [{ id: 'five_hour', label: '5-hour window', usedPercent: 23, resetsAt: null }],
  },
};

function click(label: string, scope: ParentNode = document) {
  const button = [...scope.querySelectorAll('button')].find(
    (element) => (element.getAttribute('aria-label') ?? element.textContent) === label
  );
  expect(button).toBeDefined();
  actFlushSync(() => button?.click());
}

function setInput(index: number, value: string, scope: ParentNode) {
  const input = scope.querySelectorAll('input')[index];
  expect(input).toBeDefined();
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
  actFlushSync(() => {
    setter?.call(input, value);
    input?.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

beforeEach(() => vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true));
afterEach(() => vi.unstubAllGlobals());

function mountView(element: ReactElement) {
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  actFlushSync(() => root.render(element));
  return {
    container,
    unmount() {
      actFlushSync(() => root.unmount());
      container.remove();
    },
  };
}

function openAdd(container: HTMLElement) {
  click('Add Claude profile', container);
  const dialog = document.querySelector('[role="dialog"]');
  if (!dialog) {
    throw new Error('Expected the Add Claude profile dialog');
  }
  return dialog;
}

function fillProfile(dialog: Element) {
  setInput(0, 'Personal', dialog);
  setInput(1, '/home/user/.claude-personal', dialog);
}

it('shows profile usage and lets users toggle Auto or refresh', () => {
  const onUpdate = vi.fn(async () => true);
  const onRefresh = vi.fn();
  const { container, unmount } = mountView(
    <ClaudeAccountsView
      accounts={[work]}
      onRegister={vi.fn()}
      onUpdate={onUpdate}
      onRefresh={onRefresh}
    />
  );
  try {
    expect(container.textContent).toContain('work@example.test');
    expect(container.textContent).toContain('23% used');
    click('Use Work for Auto', container);
    expect(onUpdate).toHaveBeenCalledExactlyOnceWith({ id: 'work', enabled: false });
    click('Refresh Work', container);
    expect(onRefresh).toHaveBeenCalledExactlyOnceWith('work');
  } finally {
    unmount();
  }
});

it('submits the selected profile and new label when renaming', async () => {
  const onUpdate = vi.fn(async () => true);
  const { container, unmount } = mountView(
    <ClaudeAccountsView
      accounts={[work]}
      onRegister={vi.fn()}
      onUpdate={onUpdate}
      onRefresh={vi.fn()}
    />
  );
  try {
    click('Rename Work', container);
    const dialog = document.querySelector('[role="dialog"]');
    if (!dialog) {
      throw new Error('Expected the Rename Claude profile dialog');
    }
    setInput(0, 'New name', dialog);
    click('Save name', dialog);
    expect(onUpdate).toHaveBeenCalledExactlyOnceWith({ id: 'work', label: 'New name' });
    await settle();
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  } finally {
    unmount();
  }
});

it('registers a profile directory and closes the dialog after success', async () => {
  const onRegister = vi.fn(async () => true);
  const { container, unmount } = mountView(
    <ClaudeAccountsView
      accounts={[work]}
      onRegister={onRegister}
      onUpdate={vi.fn()}
      onRefresh={vi.fn()}
    />
  );
  try {
    const dialog = openAdd(container);
    fillProfile(dialog);
    click('Add profile', dialog);
    expect(onRegister).toHaveBeenCalledExactlyOnceWith({
      label: 'Personal',
      configDir: '/home/user/.claude-personal',
    });
    await settle();
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  } finally {
    unmount();
  }
});

it('keeps loading feedback visible while the first query is paused offline', async () => {
  const previousOnline = onlineManager.isOnline();
  onlineManager.setOnline(false);
  try {
    const server = createSettingsServer({ handlers: { 'claudeAccounts.list': () => [work] } });
    const { container, unmount } = await renderWithSettingsServer(
      <ClaudeAccountsSettings />,
      server
    );
    try {
      expect(server.requests).toHaveLength(0);
      expect(container.textContent).toContain('Loading accounts…');
    } finally {
      await unmount();
    }
  } finally {
    await act(() => onlineManager.setOnline(previousOnline));
  }
});

it.each([
  ['add', 'Add Claude profile', 'Add profile', 'claudeAccounts.register'],
  ['rename', 'Rename Work', 'Save name', 'claudeAccounts.update'],
] as const)(
  'clears a failed %s error when reopening the editor',
  async (editor, trigger, submit, procedure) => {
    const failure = 'Profile change failed';
    const server = createSettingsServer({
      handlers: {
        'claudeAccounts.list': () => [work],
        [procedure]: () => {
          throw new Error(failure);
        },
      },
    });
    const { container, unmount } = await renderWithSettingsServer(
      <ClaudeAccountsSettings />,
      server
    );
    try {
      click(trigger, container);
      const dialog = document.querySelector('[role="dialog"]');
      if (!dialog) {
        throw new Error('Expected a profile editor');
      }
      if (editor === 'add') {
        fillProfile(dialog);
      } else {
        setInput(0, 'New name', dialog);
      }
      click(submit, dialog);
      await waitForCheck(() => expect(dialog.textContent).toContain(failure));
      click('Cancel', dialog);

      click(trigger, container);
      const reopened = document.querySelector('[role="dialog"]');
      expect(reopened).not.toBeNull();
      expect(reopened?.textContent).not.toContain(failure);
    } finally {
      await unmount();
    }
  }
);

it('clears a failed refresh message after registering a profile', async () => {
  const failure = 'Refresh failed';
  const server = createSettingsServer({
    handlers: {
      'claudeAccounts.list': () => [work],
      'claudeAccounts.refresh': () => {
        throw new Error(failure);
      },
      'claudeAccounts.register': () => work,
    },
  });
  const { container, unmount } = await renderWithSettingsServer(<ClaudeAccountsSettings />, server);
  try {
    click('Refresh Work', container);
    await waitForCheck(() => expect(container.textContent).toContain(failure));
    const dialog = openAdd(container);
    fillProfile(dialog);
    click('Add profile', dialog);
    await waitForCheck(() => expect(document.querySelector('[role="dialog"]')).toBeNull());
    expect(container.textContent).not.toContain(failure);
  } finally {
    await unmount();
  }
});

it('shows the terminal sign-in command for a signed-out native profile', () => {
  const { container, unmount } = mountView(
    <ClaudeAccountsView
      accounts={[{ ...work, kind: 'NATIVE_DEFAULT', authenticated: false, email: null }]}
      onRegister={vi.fn()}
      onUpdate={vi.fn()}
      onRefresh={vi.fn()}
    />
  );
  try {
    expect(container.textContent).toContain('ff claude auth login');
  } finally {
    unmount();
  }
});
