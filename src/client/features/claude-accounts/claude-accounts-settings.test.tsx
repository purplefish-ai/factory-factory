// @vitest-environment jsdom
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import type { ClaudeAccountSummary } from '@/shared/claude-accounts';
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
  flushSync(() => button?.click());
}

function setInput(index: number, value: string, scope: ParentNode) {
  const input = scope.querySelectorAll('input')[index];
  expect(input).toBeDefined();
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
  flushSync(() => {
    setter?.call(input, value);
    input?.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

it('registers a profile directory and exposes profile-specific usage and management', () => {
  const onRegister = vi.fn(async () => false);
  const onUpdate = vi.fn(async () => false);
  const onRefresh = vi.fn();
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  try {
    flushSync(() =>
      root.render(
        <ClaudeAccountsView
          accounts={[work]}
          onRegister={onRegister}
          onUpdate={onUpdate}
          onRefresh={onRefresh}
        />
      )
    );
    expect(container.textContent).toContain('work@example.test');
    expect(container.textContent).toContain('23% used');
    click('Use Work for Auto', container);
    expect(onUpdate).toHaveBeenCalledWith({ id: 'work', enabled: false });
    click('Refresh Work', container);
    expect(onRefresh).toHaveBeenCalledWith('work');

    click('Rename Work', container);
    const rename = document.querySelector('[role="dialog"]');
    expect(rename).not.toBeNull();
    if (rename) {
      setInput(0, 'New name', rename);
      click('Save name', rename);
      expect(onUpdate).toHaveBeenCalledWith({ id: 'work', label: 'New name' });
      click('Cancel', rename);
    }

    click('Add Claude profile', container);
    const dialog = document.querySelector('[role="dialog"]');
    expect(dialog).not.toBeNull();
    if (dialog) {
      setInput(0, 'Personal', dialog);
      setInput(1, '/home/user/.claude-personal', dialog);
      click('Add profile', dialog);
      expect(onRegister).toHaveBeenCalledWith({
        label: 'Personal',
        configDir: '/home/user/.claude-personal',
      });
    }
  } finally {
    flushSync(() => root.unmount());
    container.remove();
  }
});
