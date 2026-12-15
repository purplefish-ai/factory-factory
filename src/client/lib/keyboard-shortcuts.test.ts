// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import {
  formatShortcut,
  getAriaKeyShortcuts,
  getShortcut,
  isShortcutBlocked,
  matchesShortcut,
  SHORTCUTS,
  setShortcutEnvironmentForTesting,
  type ShortcutEnvironment,
} from './keyboard-shortcuts';

const browser: ShortcutEnvironment = { platform: 'other' };
const mac: ShortcutEnvironment = { platform: 'mac' };
afterEach(() => {
  document.body.innerHTML = '';
  setShortcutEnvironmentForTesting(null);
});

describe('shortcut definitions', () => {
  it('uses unique IDs and exposes a readable description for every shortcut', () => {
    expect(new Set(SHORTCUTS.map(({ id }) => id)).size).toBe(SHORTCUTS.length);
    for (const definition of SHORTCUTS) {
      expect(definition.description.trim()).not.toBe('');
    }
  });
  it.each([
    ['p', 'composer.togglePlanMode'],
    ['t', 'composer.toggleThinking'],
    ['a', 'composer.quickActions'],
  ] as const)('leaves browser Mod+Shift+%s available', (key, id) => {
    const event = new KeyboardEvent('keydown', { key, ctrlKey: true, shiftKey: true });
    expect(matchesShortcut(event, id, browser)).toBe(false);
  });
  it('recognizes physical Alt chords when macOS changes the typed character', () => {
    const event = new KeyboardEvent('keydown', {
      key: '∏',
      code: 'KeyP',
      altKey: true,
      shiftKey: true,
    });
    expect(matchesShortcut(event, 'composer.togglePlanMode', browser)).toBe(true);
    expect(formatShortcut('composer.togglePlanMode', mac)).toBe('⌥⇧P');
    expect(getAriaKeyShortcuts('composer.togglePlanMode', browser)).toBe('Alt+Shift+P');
  });
  it('requires Shift to approve and rejects command-modified review letters', () => {
    expect(
      matchesShortcut(new KeyboardEvent('keydown', { key: 'a' }), 'reviews.approve', browser)
    ).toBe(false);
    expect(
      matchesShortcut(
        new KeyboardEvent('keydown', { key: 'A', shiftKey: true }),
        'reviews.approve',
        browser
      )
    ).toBe(true);
    expect(
      matchesShortcut(
        new KeyboardEvent('keydown', { key: 'd', metaKey: true }),
        'reviews.showDiff',
        browser
      )
    ).toBe(false);
  });
  it('does not consume browser tab switching', () => {
    const event = new KeyboardEvent('keydown', { key: 'Tab', ctrlKey: true });
    expect(matchesShortcut(event, 'chat.next', browser)).toBe(false);
  });
});

function dispatch(markup: string, options: KeyboardEventInit = {}) {
  document.body.innerHTML = markup;
  const target = document.body.firstElementChild!;
  const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...options });
  target.dispatchEvent(event);
  return event;
}

describe('shortcut focus guards', () => {
  it.each([
    ['workspace.next', { key: 'ArrowDown', altKey: true }],
    ['workspace.previous', { key: 'ArrowUp', altKey: true }],
    ['workspace.next', { key: 'ArrowDown', shiftKey: true }],
    ['workspace.previous', { key: 'ArrowUp', shiftKey: true }],
    ['workspace.nextNeedsInput', { key: 'ArrowDown', altKey: true, shiftKey: true }],
    ['workspace.doneAndNext', { key: 'Enter', altKey: true, shiftKey: true }],
    ['workspace.previousNeedsInput', { key: 'ArrowUp', altKey: true, shiftKey: true }],
  ] as const)('guards %s (%o) in text fields with the sidebar hidden', (id, chord) => {
    const event = dispatch('<textarea data-chat-composer></textarea>', chord);
    expect(matchesShortcut(event, id, browser)).toBe(true);
    expect(isShortcutBlocked(event, getShortcut(id))).toBe(false);
    for (const markup of [
      '<textarea data-chat-composer>draft</textarea>',
      '<textarea></textarea>',
      '<input>',
      '<div contenteditable="true"></div>',
    ]) {
      expect(isShortcutBlocked(dispatch(markup, chord), getShortcut(id))).toBe(true);
    }
  });

  it('keeps ordinary arrows in the composer', () => {
    expect(
      matchesShortcut(new KeyboardEvent('keydown', { key: 'ArrowDown' }), 'workspace.next')
    ).toBe(false);
    expect(
      matchesShortcut(new KeyboardEvent('keydown', { key: 'ArrowUp' }), 'workspace.previous')
    ).toBe(false);
  });

  it('allows paging from the inline plan prompt while protecting modal dialogs', () => {
    const chord = { key: 'ArrowDown', shiftKey: true };
    const next = getShortcut('workspace.next');
    expect(
      isShortcutBlocked(dispatch('<div role="alertdialog" data-inline-prompt></div>', chord), next)
    ).toBe(false);
    expect(isShortcutBlocked(dispatch('<div role="alertdialog"></div>', chord), next)).toBe(true);
    expect(
      isShortcutBlocked(dispatch('<div role="dialog" data-inline-prompt></div>', chord), next)
    ).toBe(false);
    expect(isShortcutBlocked(dispatch('<dialog data-inline-prompt></dialog>', chord), next)).toBe(
      false
    );
    document.body.innerHTML =
      '<div role="dialog"><div data-inline-prompt role="dialog"></div></div>';
    const nested = new KeyboardEvent('keydown', { ...chord, bubbles: true });
    document.querySelector('[data-inline-prompt]')!.dispatchEvent(nested);
    expect(isShortcutBlocked(nested, next)).toBe(true);
  });
  it.each([
    '<input />',
    '<textarea />',
    '<div contenteditable="true" />',
    '<div role="combobox" />',
  ])('leaves plain keys to %s', (markup) => {
    expect(
      isShortcutBlocked(dispatch(markup, { key: '?' }), getShortcut('app.showShortcuts'))
    ).toBe(true);
  });
  it('yields to native controls, modal focus and terminal input', () => {
    document.body.innerHTML =
      '<div role="dialog"><button>Confirm</button></div><div class="xterm"><textarea /></div>';
    const button = document.querySelector('button')!;
    const event = new KeyboardEvent('keydown', { key: 'a', shiftKey: true, bubbles: true });
    button.dispatchEvent(event);
    expect(isShortcutBlocked(event, getShortcut('reviews.approve'))).toBe(true);
    const terminal = document.querySelector('.xterm')!;
    const terminalEvent = new KeyboardEvent('keydown', {
      key: 'ArrowDown',
      altKey: true,
      bubbles: true,
    });
    terminal.dispatchEvent(terminalEvent);
    expect(isShortcutBlocked(terminalEvent, getShortcut('nav.newWorkspace'))).toBe(true);
  });
  it('opens the workspace switcher from the composer, dialogs and, with ⌘ on macOS, a terminal', () => {
    const switcher = getShortcut('workspace.switch');
    const chord = { key: 'p', metaKey: true };
    expect(matchesShortcut(new KeyboardEvent('keydown', chord), 'workspace.switch', mac)).toBe(
      true
    );
    expect(
      matchesShortcut(
        new KeyboardEvent('keydown', { key: 'p', ctrlKey: true }),
        'workspace.switch',
        browser
      )
    ).toBe(true);
    // Mod+Shift+P stays with the browser.
    expect(
      matchesShortcut(
        new KeyboardEvent('keydown', { key: 'P', metaKey: true, shiftKey: true }),
        'workspace.switch',
        mac
      )
    ).toBe(false);
    expect(formatShortcut('workspace.switch', mac)).toBe('⌘P');
    expect(formatShortcut('workspace.switch', browser)).toBe('Ctrl+P');
    expect(
      isShortcutBlocked(dispatch('<textarea data-chat-composer>draft</textarea>', chord), switcher)
    ).toBe(false);
    expect(isShortcutBlocked(dispatch('<div role="dialog"><input /></div>', chord), switcher)).toBe(
      false
    );
    // Ctrl+P is the shell's previous-history key.
    expect(
      isShortcutBlocked(
        dispatch('<div class="xterm"></div>', { key: 'p', ctrlKey: true }),
        switcher
      )
    ).toBe(true);
    // On macOS xterm leaves ⌘ chords to the browser, so ⌘P must not fall through to Print.
    setShortcutEnvironmentForTesting(mac);
    expect(isShortcutBlocked(dispatch('<div class="xterm"></div>', chord), switcher)).toBe(false);
    // Elsewhere Meta is the Super or Windows key, which the terminal keeps.
    setShortcutEnvironmentForTesting(browser);
    expect(isShortcutBlocked(dispatch('<div class="xterm"></div>', chord), switcher)).toBe(true);
  });
  it('ignores composition, repeats and already handled keys', () => {
    expect(
      isShortcutBlocked(
        new KeyboardEvent('keydown', { isComposing: true }),
        getShortcut('app.search')
      )
    ).toBe(true);
    expect(
      isShortcutBlocked(
        new KeyboardEvent('keydown', { repeat: true }),
        getShortcut('reviews.approve')
      )
    ).toBe(true);
    const event = new KeyboardEvent('keydown', { cancelable: true });
    event.preventDefault();
    expect(isShortcutBlocked(event, getShortcut('app.search'))).toBe(true);
  });
});

it.each([
  ['<button data-review-row aria-current="true">Selected</button>', false],
  ['<button data-review-row>Other PR</button>', true],
  ['<button role="tab" data-review-tab="info">Info</button>', false],
  ['<button role="tab">Another tab</button>', true],
] as const)('scopes review action exceptions to %s', (markup, blocked) => {
  expect(
    isShortcutBlocked(
      dispatch(markup, { key: 'A', shiftKey: true }),
      getShortcut('reviews.approve')
    )
  ).toBe(blocked);
});

it('preserves Alt-bracket text entry', () => {
  expect(
    isShortcutBlocked(
      dispatch('<textarea />', { key: '“', code: 'BracketLeft', altKey: true }),
      getShortcut('chat.previous')
    )
  ).toBe(true);
});
