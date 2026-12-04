// @vitest-environment jsdom

import { createElement } from 'react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ScriptFailedBanner } from './workspace-overlays';

vi.mock('./use-retry-workspace-init', () => ({
  useRetryWorkspaceInit: () => ({
    retry: vi.fn(),
    retryInit: {
      isPending: false,
    },
  }),
}));

afterEach(() => {
  document.body.innerHTML = '';
});

describe('ScriptFailedBanner', () => {
  it('uses wrapping layout classes for long init error messages', () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    flushSync(() => {
      root.render(
        createElement(ScriptFailedBanner, {
          workspaceId: 'workspace-1',
          initErrorMessage:
            'Command failed: pnpm install --filter this-is-an-intentionally-long-package-name --reporter append-only because the generated lockfile checksum did not match the expected workspace state after bootstrap',
          initOutput: 'npm ERR! code ERESOLVE',
        })
      );
    });

    // A danger strip callout: its message column wraps long text and its
    // actions move under the message when the banner is narrow.
    const banner = container.querySelector('[data-slot="status-callout"]');
    expect(banner?.getAttribute('data-status-tone')).toBe('danger');
    expect(banner?.className).toContain('flex-wrap');

    const message = Array.from(container.querySelectorAll('p')).find((node) =>
      node.textContent?.startsWith('Init script failed:')
    );
    const messageColumn = message?.closest('.break-words');
    expect(messageColumn?.className).toContain('min-w-0');
    expect(banner?.contains(messageColumn ?? null)).toBe(true);

    const actionRow = Array.from(banner?.children ?? []).find((child) =>
      child.textContent?.includes('Show output')
    );
    expect(actionRow?.className).toContain('flex-wrap');
    expect(actionRow?.textContent).toContain('Show output');
    expect(actionRow?.textContent).toContain('Retry');

    root.unmount();
  });

  it('shows setup output whichever script wrote it, and nothing when there is none', () => {
    const container = document.createElement('div');
    const root = createRoot(container);
    const showOutput = () =>
      Array.from(container.querySelectorAll('button')).find(
        (button) => button.textContent?.trim() === 'Show output'
      );
    // A factory-factory.json setup script writes the same output as a project startup script.
    flushSync(() =>
      root.render(
        createElement(ScriptFailedBanner, {
          workspaceId: 'workspace-1',
          initErrorMessage: 'Setup script exited with code 1',
          initOutput: 'npm ERR! missing script: setup',
        })
      )
    );
    flushSync(() => showOutput()?.click());
    expect(container.textContent).toContain('Hide output');
    expect(container.textContent).toContain('npm ERR! missing script: setup');

    flushSync(() =>
      root.render(
        createElement(ScriptFailedBanner, {
          workspaceId: 'workspace-2',
          initErrorMessage: 'Worktree creation failed',
          initOutput: null,
        })
      )
    );
    expect(container.textContent).not.toContain('output');
    root.unmount();
  });

  it('offers setup retry for an explicit false checkpoint with historical marker text', () => {
    const container = document.createElement('div');
    const root = createRoot(container);
    flushSync(() =>
      root.render(
        createElement(ScriptFailedBanner, {
          workspaceId: 'workspace-1',
          archiveIncomplete: false,
          initErrorMessage: 'Archive incomplete: setup command failed',
          initOutput: null,
          retryAvailability: { status: 'AVAILABLE' },
        })
      )
    );
    expect(container.textContent).toContain(
      'Init script failed: Archive incomplete: setup command failed'
    );
    const retry = Array.from(container.querySelectorAll('button')).find(
      (button) => button.textContent?.trim() === 'Retry'
    );
    expect(retry?.disabled).toBe(false);
    root.unmount();
  });

  it('shows an incomplete archive on its own, without a setup failure or retry', () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    const message =
      'Archive incomplete: Failed to delete worktree: remove timed out. Archive again to finish.';

    flushSync(() => {
      root.render(
        createElement(ScriptFailedBanner, {
          workspaceId: 'workspace-1',
          initErrorMessage: message,
          initOutput: null,
          retryAvailability: {
            status: 'BLOCKED',
            reason: 'ARCHIVE_INCOMPLETE',
            explanation: 'The archive did not finish, so setup cannot be retried.',
          },
        })
      );
    });

    expect(Array.from(container.querySelectorAll('p')).map((node) => node.textContent)).toEqual([
      message,
    ]);
    expect(container.textContent).not.toContain('Init script failed');
    expect(container.textContent).not.toContain('Retry');

    root.unmount();
  });
});
