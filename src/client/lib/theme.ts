/**
 * Light and dark mode.
 *
 * The preference is stored as plain text under `theme` (the key next-themes
 * used, so saved choices carry over) and applied as a `.dark` or `.light` class
 * plus `color-scheme` on <html>. The bootstrap script in index.html applies the
 * stored preference before React mounts, so a reload does not flash the other
 * mode; keep its key, default and class handling in sync with this module.
 */

import { z } from 'zod';

export const THEME_STORAGE_KEY = 'theme';

export const themePreferenceSchema = z.enum(['system', 'light', 'dark']);
export type ThemePreference = z.infer<typeof themePreferenceSchema>;
export type ResolvedTheme = Exclude<ThemePreference, 'system'>;

export const DEFAULT_THEME: ThemePreference = 'dark';

export const DARK_COLOR_SCHEME_QUERY = '(prefers-color-scheme: dark)';

export function resolveTheme(
  preference: ThemePreference,
  systemTheme: ResolvedTheme
): ResolvedTheme {
  return preference === 'system' ? systemTheme : preference;
}

/** Writes `theme` to <html> as the bootstrap script in index.html does. */
export function applyResolvedTheme(
  theme: ResolvedTheme,
  root: HTMLElement = document.documentElement
): void {
  root.classList.toggle('dark', theme === 'dark');
  root.classList.toggle('light', theme === 'light');
  root.style.colorScheme = theme;
}

const NO_TRANSITIONS_CSS =
  '*,*::before,*::after{-webkit-transition:none!important;transition:none!important}';

/**
 * Runs `apply` with CSS transitions suspended, so every surface switches mode
 * at once instead of each animating at its own speed.
 */
export function withoutTransitions(apply: () => void): void {
  const style = document.createElement('style');
  style.append(document.createTextNode(NO_TRANSITIONS_CSS));
  document.head.append(style);
  apply();
  // Force a style recalculation with transitions off before restoring them.
  window.getComputedStyle(document.body);
  setTimeout(() => style.remove(), 1);
}
