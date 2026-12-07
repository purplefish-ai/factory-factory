// @vitest-environment jsdom

import { act, createElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SAVE_SETTINGS_ERROR } from '@/client/data/user-settings-queries';
import {
  createSettingsServer,
  type RenderedSettings,
  renderWithSettingsServer,
  type SettingsServer,
  type SettingsServerOptions,
  stubRadixLayout,
} from '@/client/testing/user-settings-queries.test-harness';
import { DEFAULT_TICKET_DISPATCH_PROMPT } from '@/shared/issue-start-prompt';
import { waitForCheck } from '@/test-utils/react-act';
import { TicketDispatchSettingsSection } from './ticket-dispatch-settings-section';

// The design system wraps `toast.error` to add defaults, so assert on the wrapped spy.
const showError = vi.hoisted(() => vi.fn());
const toast = vi.hoisted(() => ({ success: vi.fn(), error: showError }));
vi.mock('sonner', () => ({ toast, Toaster: () => null }));

let server: SettingsServer;
let view: RenderedSettings | undefined;

async function render(options: SettingsServerOptions = {}) {
  server = createSettingsServer(options);
  view = await renderWithSettingsServer(createElement(TicketDispatchSettingsSection), server);
  return view.container;
}

const updates = () =>
  server.requests.filter(({ path }) => path === 'userSettings.update').map(({ input }) => input);

const promptField = (container: HTMLElement) =>
  container.querySelector<HTMLTextAreaElement>('#ticket-dispatch-prompt');

function typeInto(textarea: HTMLTextAreaElement | null, value: string) {
  const setValue = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
  act(() => {
    setValue?.call(textarea, value);
    textarea?.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

function button(container: HTMLElement, name: string) {
  return Array.from(container.querySelectorAll('button')).find(
    (candidate) => candidate.textContent === name
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  stubRadixLayout();
});
afterEach(async () => {
  await view?.unmount();
  view = undefined;
  vi.unstubAllGlobals();
});

describe('TicketDispatchSettingsSection', () => {
  it('saves the trimmed prompt and replaces the draft with it', async () => {
    const container = await render();
    expect(promptField(container)?.value).toBe(DEFAULT_TICKET_DISPATCH_PROMPT);
    expect(button(container, 'Save prompt')?.disabled).toBe(true);
    expect(button(container, 'Reset to default')?.disabled).toBe(true);

    typeInto(promptField(container), '  Handle carefully.  ');
    await act(async () => button(container, 'Save prompt')?.click());
    await waitForCheck(() =>
      expect(toast.success).toHaveBeenCalledExactlyOnceWith('Ticket dispatch prompt saved.')
    );
    expect(updates()).toEqual([{ ticketDispatchPrompt: 'Handle carefully.' }]);
    expect(promptField(container)?.value).toBe('Handle carefully.');
    expect(button(container, 'Save prompt')?.disabled).toBe(true);
    expect(button(container, 'Reset to default')?.disabled).toBe(false);
  });

  it('keeps the prompt field, its focus and newer text across a save', async () => {
    const container = await render({ hold: ['userSettings.update'] });
    const textarea = promptField(container);
    typeInto(textarea, 'Handle carefully.');
    await act(async () => button(container, 'Save prompt')?.click());
    await waitForCheck(() => expect(server.held).toHaveLength(1));
    expect(button(container, 'Saving…')?.disabled).toBe(true);
    expect(button(container, 'Reset to default')?.disabled).toBe(true);
    // The field stays editable while the save runs; a disabled field cannot hold focus.
    expect(textarea?.disabled).toBe(false);
    act(() => textarea?.focus());
    // Text typed while the save runs is a newer draft, not lost to the saved value.
    typeInto(textarea, 'Handle carefully. Run the tests.');

    await act(async () => server.held[0]?.respond());
    await waitForCheck(() => expect(toast.success).toHaveBeenCalledOnce());
    expect(server.settings.ticketDispatchPrompt).toBe('Handle carefully.');
    expect(promptField(container)).toBe(textarea);
    expect(document.activeElement).toBe(textarea);
    expect(textarea?.value).toBe('Handle carefully. Run the tests.');
    expect(button(container, 'Save prompt')?.disabled).toBe(false);
  });

  it('resets a custom prompt to the default', async () => {
    const container = await render({ settings: { ticketDispatchPrompt: 'Custom prompt.' } });
    expect(promptField(container)?.value).toBe('Custom prompt.');
    typeInto(promptField(container), 'Unsaved edit.');

    await act(async () => button(container, 'Reset to default')?.click());
    await waitForCheck(() => expect(toast.success).toHaveBeenCalledOnce());
    expect(updates()).toEqual([{ ticketDispatchPrompt: null }]);
    expect(promptField(container)?.value).toBe(DEFAULT_TICKET_DISPATCH_PROMPT);
    expect(button(container, 'Reset to default')?.disabled).toBe(true);
  });

  it('reports a failed save and keeps the draft', async () => {
    const container = await render();
    server.failUpdates = 'offline';
    typeInto(promptField(container), 'Handle carefully.');
    await act(async () => button(container, 'Save prompt')?.click());
    await waitForCheck(() =>
      expect(showError).toHaveBeenCalledExactlyOnceWith(
        SAVE_SETTINGS_ERROR,
        expect.objectContaining({ id: SAVE_SETTINGS_ERROR, description: 'offline' })
      )
    );
    expect(button(container, 'Save prompt')?.disabled).toBe(false);
    expect(updates()).toEqual([{ ticketDispatchPrompt: 'Handle carefully.' }]);
    expect(promptField(container)?.value).toBe('Handle carefully.');
    expect(toast.success).not.toHaveBeenCalled();
  });
});
