// @vitest-environment jsdom

import { act, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PRWithFullDetails } from '@/shared/github-types';
import { type PRDetailPanelProps, type PRDetailTab, PRDetailPanel } from './pr-detail-panel';

const pr: PRWithFullDetails = {
  number: 1,
  title: 'Fixture PR',
  url: 'https://github.com/example/repo/pull/1',
  author: { login: 'fixture' },
  repository: { name: 'repo', nameWithOwner: 'example/repo' },
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
  isDraft: false,
  state: 'OPEN',
  reviewDecision: null,
  statusCheckRollup: [],
  reviews: [],
  comments: [],
  labels: [],
  additions: 3,
  deletions: 3,
  changedFiles: 3,
  headRefName: 'fixture',
  baseRefName: 'main',
  mergeStateStatus: 'CLEAN',
};

/** Owns the tab like the dashboard does. */
function Panel(props: Partial<PRDetailPanelProps>) {
  const [activeTab, setActiveTab] = useState<PRDetailTab>(props.activeTab ?? 'info');
  return (
    <PRDetailPanel
      pr={pr}
      diff={null}
      diffLoading={false}
      onRetryDiff={vi.fn()}
      onOpenGitHub={vi.fn()}
      onApprove={vi.fn()}
      {...props}
      activeTab={activeTab}
      onTabChange={(tab) => {
        props.onTabChange?.(tab);
        setActiveTab(tab);
      }}
    />
  );
}

describe('PRDetailPanel diff filenames', () => {
  beforeEach(() => vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true));
  afterEach(() => vi.unstubAllGlobals());
  it('renders complete parsed paths on the Diff tab with their changes', async () => {
    const paths = ['src/lib/utils.ts', '.github/workflows/ci.yml', 'web/my b/file.ts'];
    const diff = paths
      .map(
        (name) => `diff --git a/${name} b/${name}
@@ -1 +1 @@
-old
+new`
      )
      .join('\n');
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    try {
      await act(async () => root.render(<Panel diff={diff} />));
      await act(async () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'd' })));

      expect(
        Array.from(
          container.querySelectorAll('[data-testid="diff-file-name"]'),
          (label) => label.textContent
        )
      ).toEqual(paths);
      expect(container.textContent).toContain('old');
      expect(container.textContent).toContain('new');
    } finally {
      await act(async () => root.unmount());
      container.remove();
    }
  });
});

describe('PRDetailPanel keyboard shortcuts', () => {
  beforeEach(() => vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true));
  afterEach(() => {
    vi.unstubAllGlobals();
    document.body.innerHTML = '';
  });

  async function renderPanel(diffError?: string, diff: string | null = null) {
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    const onRetryDiff = vi.fn();
    const onTabChange = vi.fn();
    await act(async () =>
      root.render(
        <Panel
          diff={diff}
          diffError={diffError}
          onRetryDiff={onRetryDiff}
          onTabChange={onTabChange}
        />
      )
    );
    const activeTab = () =>
      container.querySelector('[role="tab"][aria-selected="true"]')?.textContent;
    const press = (target: EventTarget, key: string, init: KeyboardEventInit = {}) =>
      act(() => {
        target.dispatchEvent(
          new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init })
        );
      });
    return { container, root, activeTab, press, onRetryDiff, onTabChange };
  }

  it('shows a diff error with an explicit Retry', async () => {
    const view = await renderPanel('Offline');
    try {
      await view.press(window, 'd');
      expect(view.container.querySelector('[role="alert"]')?.textContent).toContain('Offline');
      expect(view.onRetryDiff).not.toHaveBeenCalled();
      const retry = [...view.container.querySelectorAll('button')].find(
        (button) => button.textContent === 'Retry'
      );
      await act(() => retry?.click());
      expect(view.onRetryDiff).toHaveBeenCalledOnce();
    } finally {
      await act(() => view.root.unmount());
    }
  });

  it('keeps a loaded diff on screen under a Retry strip when its refresh fails', async () => {
    const diff = `diff --git a/src/app.ts b/src/app.ts
--- a/src/app.ts
+++ b/src/app.ts
@@ -1 +1 @@
-old
+new`;
    const view = await renderPanel('Offline', diff);
    try {
      await view.press(window, 'd');
      const strip = view.container.querySelector('[data-slot="status-callout"]');
      expect(strip?.textContent).toContain("Couldn't refresh pull request diff");
      expect(strip?.textContent).toContain('Offline');
      expect(view.container.querySelector('[data-testid="diff-file-name"]')?.textContent).toBe(
        'src/app.ts'
      );
      const retry = [...view.container.querySelectorAll('button')].find(
        (button) => button.textContent === 'Retry'
      );
      await act(() => retry?.click());
      expect(view.onRetryDiff).toHaveBeenCalledOnce();
    } finally {
      await act(() => view.root.unmount());
    }
  });

  it('keeps d and i working after clicking a tab trigger', async () => {
    const view = await renderPanel();
    try {
      const infoTab = view.container.querySelector<HTMLElement>('[role="tab"]');
      await act(() => infoTab?.focus());
      expect(document.activeElement).toBe(infoTab);
      await view.press(infoTab!, 'd');
      expect(view.activeTab()).toBe('Diff');
    } finally {
      await act(async () => view.root.unmount());
    }
  });

  it('switches tabs on plain d and i', async () => {
    const view = await renderPanel();
    try {
      await view.press(window, 'd');
      expect(view.activeTab()).toBe('Diff');
      await view.press(window, 'i');
      expect(view.activeTab()).toBe('Info');
    } finally {
      await act(async () => view.root.unmount());
    }
  });

  it.each([
    ['command', { metaKey: true }],
    ['control', { ctrlKey: true }],
    ['alt', { altKey: true }],
  ])('yields %s+d to the browser', async (_label, init) => {
    const view = await renderPanel();
    try {
      const event = new KeyboardEvent('keydown', { key: 'd', cancelable: true, ...init });
      await act(() => {
        window.dispatchEvent(event);
      });
      expect(event.defaultPrevented).toBe(false);
      expect(view.activeTab()).toBe('Info');
      expect(view.onTabChange).not.toHaveBeenCalled();
    } finally {
      await act(async () => view.root.unmount());
    }
  });

  it('ignores d typed into a contenteditable or select', async () => {
    const view = await renderPanel();
    const editor = document.createElement('div');
    editor.setAttribute('contenteditable', 'true');
    const select = document.createElement('select');
    document.body.append(editor, select);
    try {
      await view.press(editor, 'd');
      await view.press(select, 'd');
      expect(view.activeTab()).toBe('Info');
    } finally {
      await act(async () => view.root.unmount());
    }
  });

  it('advertises Shift+A for approval', async () => {
    const view = await renderPanel();
    try {
      const approve = [...view.container.querySelectorAll('button')].find((button) =>
        button.textContent?.startsWith('Approve')
      );
      expect(approve?.getAttribute('aria-keyshortcuts')).toBe('Shift+A');
      expect(
        [...(approve?.querySelectorAll('[data-slot="kbd"]') ?? [])].map((kbd) => kbd.textContent)
      ).toEqual(['⇧', 'A']);
    } finally {
      await act(async () => view.root.unmount());
    }
  });
});

describe('PRDetailPanel labels', () => {
  beforeEach(() => vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true));
  afterEach(() => vi.unstubAllGlobals());

  it('tints each label with its color and gives it readable light and dark text', async () => {
    const container = document.createElement('div');
    const root = createRoot(container);
    try {
      await act(async () =>
        root.render(<Panel pr={{ ...pr, labels: [{ name: 'blocked', color: '000000' }] }} />)
      );
      const label = [...container.querySelectorAll('span')].find(
        (span) => span.textContent === 'blocked'
      );
      expect(label?.style.backgroundColor).toBe('rgba(0, 0, 0, 0.125)');
      // Black text is readable on the light header but not on the dark one.
      expect(label?.style.getPropertyValue('--pr-label-text')).toBe('#000000');
      expect(label?.style.getPropertyValue('--pr-label-text-dark')).not.toBe('#000000');
    } finally {
      await act(async () => root.unmount());
    }
  });
});
