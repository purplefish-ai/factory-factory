// @vitest-environment jsdom

import { act, createElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createSettingsServer,
  type RenderedSettings,
  renderWithSettingsServer,
  type SettingsServer,
  type SettingsServerOptions,
  stubRadixLayout,
} from '@/client/testing/user-settings-queries.test-harness';
import { waitForCheck } from '@/test-utils/react-act';
import { NewProjectDirectorySection } from './new-project-directory-section';

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() }, Toaster: () => null }));

let server: SettingsServer;
let view: RenderedSettings | undefined;

async function render(options: SettingsServerOptions = {}) {
  server = createSettingsServer(options);
  view = await renderWithSettingsServer(createElement(NewProjectDirectorySection), server);
  return view.container;
}

const updates = () =>
  server.requests.filter(({ path }) => path === 'userSettings.update').map(({ input }) => input);

function typeInto(input: HTMLInputElement | null, value: string) {
  const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
  act(() => {
    setValue?.call(input, value);
    input?.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

function button(container: HTMLElement, name: string) {
  return Array.from(container.querySelectorAll('button')).find(
    (candidate) => candidate.textContent === name
  );
}

beforeEach(() => {
  stubRadixLayout();
});
afterEach(async () => {
  await view?.unmount();
  view = undefined;
  vi.unstubAllGlobals();
});

describe('NewProjectDirectorySection', () => {
  it('starts empty with Save disabled and no Reset when nothing is saved', async () => {
    const container = await render();

    expect(container.querySelector<HTMLInputElement>('#new-project-directory')?.value).toBe('');
    expect(button(container, 'Save')?.disabled).toBe(true);
    expect(button(container, 'Reset')).toBeUndefined();
    expect(container.textContent).toContain('Leave empty to use the built-in folder');
  });

  it('saves the trimmed directory and shows what the server stored', async () => {
    const container = await render();
    const input = container.querySelector<HTMLInputElement>('#new-project-directory');

    typeInto(input, '  ~/code  ');
    await act(async () => button(container, 'Save')?.click());

    await waitForCheck(() => expect(updates()).toEqual([{ newProjectDirectory: '~/code' }]));
    await waitForCheck(() => expect(server.settings.newProjectDirectory).toBe('~/code'));
    expect(button(container, 'Reset')).toBeDefined();
  });

  it('keeps text typed while a save is still running', async () => {
    const container = await render({ hold: ['userSettings.update'] });
    const input = container.querySelector<HTMLInputElement>('#new-project-directory');

    typeInto(input, '/first');
    await act(async () => button(container, 'Save')?.click());
    await waitForCheck(() => expect(server.held).toHaveLength(1));
    // Newer text typed while the save runs is a new draft, not the one being saved.
    typeInto(input, '/second');
    await act(async () => server.held[0]?.respond());

    await waitForCheck(() => expect(server.settings.newProjectDirectory).toBe('/first'));
    expect(input?.value).toBe('/second');
  });

  it('submits with Enter', async () => {
    const container = await render();
    typeInto(container.querySelector('#new-project-directory'), '/work');

    await act(async () =>
      container
        .querySelector('form')
        ?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    );

    await waitForCheck(() => expect(updates()).toEqual([{ newProjectDirectory: '/work' }]));
  });

  it('Reset clears the saved directory', async () => {
    const container = await render({ settings: { newProjectDirectory: '/work' } });
    expect(container.querySelector<HTMLInputElement>('#new-project-directory')?.value).toBe(
      '/work'
    );

    await act(async () => button(container, 'Reset')?.click());

    await waitForCheck(() => expect(updates()).toEqual([{ newProjectDirectory: null }]));
  });

  it('keeps unsaved text and saves nothing when the server rejects the directory', async () => {
    const container = await render();
    server.failUpdates = 'Enter an absolute path, such as ~/code.';
    const input = container.querySelector<HTMLInputElement>('#new-project-directory');

    typeInto(input, 'code');
    await act(async () => button(container, 'Save')?.click());

    await waitForCheck(() => expect(updates()).toHaveLength(1));
    expect(server.settings.newProjectDirectory).toBeNull();
    expect(input?.value).toBe('code');
  });
});
