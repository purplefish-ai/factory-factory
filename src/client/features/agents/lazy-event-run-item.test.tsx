// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { waitForCheck } from '@/test-utils/react-act';
import { eventRunFixture } from './event-history.story-fixtures';
import { EventRunItem } from './lazy-event-run-item';

vi.mock('./event-run-history', () => {
  throw new Error('Run module unavailable');
});

it('keeps a rejected run module inside the panel and offers a page reload', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('reportError', vi.fn());
  const container = document.createElement('div');
  const uncaught = vi.fn();
  const root = createRoot(container, { onCaughtError: () => undefined, onUncaughtError: uncaught });
  try {
    await act(() =>
      root.render(
        <>
          <p>Workspace chat</p>
          <EventRunItem run={eventRunFixture()} projectSlug="owner" />
        </>
      )
    );
    await waitForCheck(() => {
      expect(container.querySelector('[role="alert"]')?.textContent).toContain(
        "Couldn't load automation run"
      );
    });
    expect(container.textContent).toContain('Workspace chat');
    const buttons = [...container.querySelectorAll('button')].map((button) => button.textContent);
    expect(buttons).toContain('Reload');
    expect(buttons).not.toContain('Try again');
    expect(uncaught).not.toHaveBeenCalled();
  } finally {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});
