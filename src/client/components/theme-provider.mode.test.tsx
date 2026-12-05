// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readStorageItem, removeStorageItem, writeStorageItem } from '@/client/lib/browser-storage';
import { THEME_STORAGE_KEY, type ThemePreference } from '@/client/lib/theme';
import { ThemeProvider, type ThemeState, useTheme } from './theme-provider';

let root: Root;
let container: HTMLDivElement;
let state: ThemeState;
let systemDark: boolean;
const systemListeners = new Set<() => void>();

function Probe() {
  state = useTheme();
  return null;
}

async function render(element: React.ReactNode) {
  await act(() => root.render(element));
}

async function setSystemDark(dark: boolean) {
  systemDark = dark;
  await act(() => {
    for (const listener of systemListeners) {
      listener();
    }
  });
}

const html = document.documentElement;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  systemDark = false;
  systemListeners.clear();
  vi.stubGlobal(
    'matchMedia',
    vi.fn(() => ({
      get matches() {
        return systemDark;
      },
      addEventListener: (_type: string, listener: () => void) => systemListeners.add(listener),
      removeEventListener: (_type: string, listener: () => void) =>
        systemListeners.delete(listener),
    }))
  );
  removeStorageItem(THEME_STORAGE_KEY);
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(() => root.unmount());
  container.remove();
  html.className = '';
  html.removeAttribute('style');
  removeStorageItem(THEME_STORAGE_KEY);
  vi.unstubAllGlobals();
});

describe('ThemeProvider mode', () => {
  it('renders no script element (React 19 warns about scripts in components)', async () => {
    await render(
      <ThemeProvider>
        <Probe />
      </ThemeProvider>
    );
    expect(document.querySelector('script')).toBeNull();
  });

  it('defaults to dark mode until a mode is saved', async () => {
    await render(
      <ThemeProvider>
        <Probe />
      </ThemeProvider>
    );
    expect(state.theme).toBe('dark');
    expect(state.resolvedTheme).toBe('dark');
    expect(html.classList.contains('dark')).toBe(true);
    expect(html.style.colorScheme).toBe('dark');
  });

  it('reads the saved mode and saves a new one under the same key', async () => {
    writeStorageItem(THEME_STORAGE_KEY, 'light');
    await render(
      <ThemeProvider>
        <Probe />
      </ThemeProvider>
    );
    expect(state.theme).toBe('light');
    expect(html.classList.contains('light')).toBe(true);

    await act(() => state.setTheme('dark'));
    expect(readStorageItem(THEME_STORAGE_KEY)).toBe('dark');
    expect(state.resolvedTheme).toBe('dark');
    expect(html.classList.contains('dark')).toBe(true);
    expect(html.classList.contains('light')).toBe(false);
  });

  it('ignores an unrecognised saved value', async () => {
    writeStorageItem(THEME_STORAGE_KEY, 'sepia');
    await render(
      <ThemeProvider>
        <Probe />
      </ThemeProvider>
    );
    expect(state.theme).toBe('dark');
  });

  it('follows the operating system while the mode is system', async () => {
    writeStorageItem(THEME_STORAGE_KEY, 'system' satisfies ThemePreference);
    await render(
      <ThemeProvider>
        <Probe />
      </ThemeProvider>
    );
    expect(state.theme).toBe('system');
    expect(state.resolvedTheme).toBe('light');
    expect(html.classList.contains('light')).toBe(true);

    await setSystemDark(true);
    expect(state.resolvedTheme).toBe('dark');
    expect(html.classList.contains('dark')).toBe(true);

    // An explicit mode no longer follows the system.
    await act(() => state.setTheme('light'));
    await setSystemDark(false);
    await setSystemDark(true);
    expect(state.resolvedTheme).toBe('light');
  });

  it('applies a mode saved in another tab', async () => {
    await render(
      <ThemeProvider>
        <Probe />
      </ThemeProvider>
    );
    expect(state.theme).toBe('dark');
    // The other tab writes storage directly; this tab only hears the event.
    localStorage.setItem(THEME_STORAGE_KEY, 'light');
    expect(state.theme).toBe('dark');
    await act(() => {
      window.dispatchEvent(
        new StorageEvent('storage', { key: THEME_STORAGE_KEY, storageArea: localStorage })
      );
    });
    expect(state.theme).toBe('light');
    expect(html.classList.contains('light')).toBe(true);
  });

  it('shows a forced mode without changing the saved one', async () => {
    writeStorageItem(THEME_STORAGE_KEY, 'light');
    await render(
      <ThemeProvider forcedTheme="dark">
        <Probe />
      </ThemeProvider>
    );
    expect(state.theme).toBe('light');
    expect(state.resolvedTheme).toBe('dark');
    expect(html.classList.contains('dark')).toBe(true);
    expect(readStorageItem(THEME_STORAGE_KEY)).toBe('light');
  });

  it('uses its own storage key and default when given them', async () => {
    await render(
      <ThemeProvider storageKey="story-theme" defaultTheme="light">
        <Probe />
      </ThemeProvider>
    );
    expect(state.theme).toBe('light');
    await act(() => state.setTheme('dark'));
    expect(readStorageItem('story-theme')).toBe('dark');
    expect(readStorageItem(THEME_STORAGE_KEY)).toBeNull();
    removeStorageItem('story-theme');
  });

  it('leaves the mode unknown outside a provider', async () => {
    await render(<Probe />);
    expect(state.theme).toBeUndefined();
    expect(state.resolvedTheme).toBeUndefined();
    expect(() => state.setTheme('light')).not.toThrow();
  });
});
