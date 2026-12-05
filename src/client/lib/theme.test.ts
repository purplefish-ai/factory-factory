// @vitest-environment jsdom

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { removeStorageItem, writeStorageItem } from './browser-storage';
import {
  applyResolvedTheme,
  DEFAULT_THEME,
  resolveTheme,
  THEME_STORAGE_KEY,
  withoutTransitions,
} from './theme';

const indexHtml = readFileSync(resolve(import.meta.dirname, '../../../index.html'), 'utf8');
// The inline script in <head> that runs before the first paint.
const bootstrapScript =
  new DOMParser().parseFromString(indexHtml, 'text/html').querySelector('head script:not([src])')
    ?.textContent ?? '';

function resetRoot() {
  const root = document.documentElement;
  root.className = '';
  root.removeAttribute('style');
  root.removeAttribute('data-color-scheme');
}

function stubSystemDark(dark: boolean) {
  vi.stubGlobal(
    'matchMedia',
    vi.fn((query: string) => ({ matches: dark && query === '(prefers-color-scheme: dark)' }))
  );
}

/** Runs index.html's bootstrap script the way the browser does, before React. */
function runBootstrap() {
  const script = document.createElement('script');
  script.textContent = bootstrapScript;
  document.head.append(script);
  script.remove();
}

beforeEach(() => {
  resetRoot();
  removeStorageItem(THEME_STORAGE_KEY);
});

afterEach(() => {
  resetRoot();
  removeStorageItem(THEME_STORAGE_KEY);
  document.head.innerHTML = '';
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('resolveTheme', () => {
  it('uses the system mode only for the system preference', () => {
    expect(resolveTheme('system', 'dark')).toBe('dark');
    expect(resolveTheme('system', 'light')).toBe('light');
    expect(resolveTheme('light', 'dark')).toBe('light');
    expect(resolveTheme('dark', 'light')).toBe('dark');
  });
});

describe('applyResolvedTheme', () => {
  it('swaps the mode class and color-scheme on <html>', () => {
    applyResolvedTheme('dark');
    expect(document.documentElement.classList.contains('dark')).toBe(true);
    expect(document.documentElement.classList.contains('light')).toBe(false);
    expect(document.documentElement.style.colorScheme).toBe('dark');

    applyResolvedTheme('light');
    expect(document.documentElement.classList.contains('dark')).toBe(false);
    expect(document.documentElement.classList.contains('light')).toBe(true);
    expect(document.documentElement.style.colorScheme).toBe('light');
  });

  it('keeps unrelated classes', () => {
    document.documentElement.classList.add('keep-me');
    applyResolvedTheme('dark');
    expect(document.documentElement.classList.contains('keep-me')).toBe(true);
  });
});

describe('withoutTransitions', () => {
  it('suspends transitions while applying and restores them afterwards', () => {
    vi.useFakeTimers();
    let suspended = false;
    withoutTransitions(() => {
      suspended = [...document.head.querySelectorAll('style')].some((style) =>
        style.textContent?.includes('transition:none!important')
      );
    });
    expect(suspended).toBe(true);
    vi.runAllTimers();
    expect(document.head.querySelector('style')).toBeNull();
  });
});

describe('index.html bootstrap script', () => {
  it('is found', () => {
    expect(bootstrapScript).toContain(`localStorage.getItem('${THEME_STORAGE_KEY}')`);
  });

  it.each([
    { stored: null, systemDark: false, expected: DEFAULT_THEME },
    { stored: 'dark', systemDark: false, expected: 'dark' },
    { stored: 'light', systemDark: true, expected: 'light' },
    { stored: 'system', systemDark: true, expected: 'dark' },
    { stored: 'system', systemDark: false, expected: 'light' },
  ])(
    'applies $expected before React for a stored $stored preference (system dark: $systemDark)',
    ({ stored, systemDark, expected }) => {
      stubSystemDark(systemDark);
      if (stored !== null) {
        writeStorageItem(THEME_STORAGE_KEY, stored);
      }
      const themeColor = document.createElement('meta');
      themeColor.name = 'theme-color';
      document.head.append(themeColor);
      runBootstrap();

      // The native PWA corners match the mode until ThemeProvider takes over.
      expect(themeColor.content).toBe(expected === 'dark' ? '#0a0a0a' : '#fafafa');

      // The class ThemeProvider would apply for the same preference.
      const reference = document.createElement('html');
      applyResolvedTheme(expected === 'dark' ? 'dark' : 'light', reference);
      expect(document.documentElement.className).toBe(reference.className);
      expect(document.documentElement.style.colorScheme).toBe(reference.style.colorScheme);
    }
  );
});
