// @vitest-environment jsdom

import { act } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  createSettingsServer,
  type RenderedSettings,
  renderWithSettingsServer,
  type SettingsServer,
} from '@/client/testing/user-settings-queries.test-harness';
import { waitForCheck } from '@/test-utils/react-act';
import { useStopSession } from './use-stop-session';

// The app wraps `toast.error` with its defaults, so assert on the wrapped spies.
const toast = vi.hoisted(() => ({ success: vi.fn(), info: vi.fn(), error: vi.fn() }));
vi.mock('sonner', () => ({
  toast: { success: toast.success, info: toast.info, error: toast.error },
}));

let stop: (sessionId: string) => void;

function Probe() {
  const stopSession = useStopSession();
  stop = stopSession.stop;
  return (
    <ul>
      {['a', 'b'].map((id) => (
        <li key={id} id={`stopping-${id}`}>
          {String(stopSession.isStopping(id))}
        </li>
      ))}
    </ul>
  );
}

let server: SettingsServer;
let view: RenderedSettings;
const stopping = (id: string) => view.container.querySelector(`#stopping-${id}`)?.textContent;
const stops = () => server.held.filter((request) => request.path === 'admin.stopSession');

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.clearAllMocks();
  server = createSettingsServer({ hold: ['admin.stopSession'] });
  view = await renderWithSettingsServer(<Probe />, server);
});

afterEach(async () => {
  await view.unmount();
  vi.unstubAllGlobals();
});

it('keeps each row pending until its own stop settles', async () => {
  await act(async () => stop('a'));
  await act(async () => stop('b'));
  await waitForCheck(() => expect(stops()).toHaveLength(2));
  expect(stopping('a')).toBe('true');
  expect(stopping('b')).toBe('true');

  await act(async () => stops()[0]?.resolve({ wasRunning: true }));
  await waitForCheck(() => expect(stopping('a')).toBe('false'));
  expect(stopping('b')).toBe('true');
  expect(toast.success).toHaveBeenCalledWith('Session stopped');

  await act(async () => stops()[1]?.reject('Session is gone'));
  await waitForCheck(() => expect(stopping('b')).toBe('false'));
  expect(toast.error).toHaveBeenCalledWith(
    "Couldn't stop session.",
    expect.objectContaining({ description: 'Session is gone' })
  );
});

it('says when the session had already stopped', async () => {
  await act(async () => stop('a'));
  await waitForCheck(() => expect(stops()).toHaveLength(1));
  await act(async () => stops()[0]?.resolve({ wasRunning: false }));
  await waitForCheck(() => expect(toast.info).toHaveBeenCalledWith('Session was already stopped'));
});
