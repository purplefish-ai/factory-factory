// @vitest-environment jsdom
import { renderToStaticMarkup } from 'react-dom/server';
import { within } from 'storybook/test';
import { expect, it } from 'vitest';
import { deriveSessionTabRuntime } from '@/client/lib/session-tab-runtime';
import { SessionStatusIcon } from './session-status-icon';

it.each([false, true])(
  'announces the open question and continued work once (agent=%s)',
  (isAgent) => {
    const status = deriveSessionTabRuntime({
      sessionId: 'chat',
      name: null,
      model: null,
      workflow: isAgent ? 'periodic-task' : null,
      persistedStatus: 'RUNNING',
      runtimePhase: 'running',
      processState: 'alive',
      activity: 'WORKING',
      updatedAt: '2026-12-14T12:00:00Z',
      lastExit: null,
      pendingRequestType: 'user_question',
      pendingTarget: {
        requestId: 'q',
        delivery: 'async',
        preview: 'Which region?',
        timestamp: '2026-12-14T12:00:00Z',
      },
    });
    const container = document.createElement('div');
    container.innerHTML = renderToStaticMarkup(
      <SessionStatusIcon status={status} isAgent={isAgent} />
    );
    const icon = within(container).getByRole('img', {
      name: isAgent ? 'Agent: Question open, still working' : 'Question open, still working',
    });
    const wave = icon.querySelector('[data-status-tone="working"]');
    expect(wave?.getAttribute('aria-hidden')).toBe('true');
    expect(
      wave?.previousElementSibling?.classList.contains(isAgent ? 'size-2.5' : 'size-3.5')
    ).toBe(true);
    expect(wave?.previousElementSibling?.classList.contains('shrink-0')).toBe(true);
  }
);
