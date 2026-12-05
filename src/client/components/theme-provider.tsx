import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useSyncExternalStore,
} from 'react';
import { usePersistedState } from '@/client/hooks/use-persisted-state';
import {
  applyResolvedTheme,
  DARK_COLOR_SCHEME_QUERY,
  DEFAULT_THEME,
  type ResolvedTheme,
  resolveTheme,
  THEME_STORAGE_KEY,
  type ThemePreference,
  themePreferenceSchema,
  withoutTransitions,
} from '@/client/lib/theme';

export interface ThemeState {
  /** The saved preference; undefined outside a ThemeProvider. */
  theme?: ThemePreference;
  /** The mode on screen (`system` resolved); undefined outside a ThemeProvider. */
  resolvedTheme?: ResolvedTheme;
  setTheme: (theme: ThemePreference) => void;
}

const OUTSIDE_PROVIDER: ThemeState = { setTheme: () => undefined };

const ThemeContext = createContext<ThemeState>(OUTSIDE_PROVIDER);

/** Light/dark mode state. Outside a ThemeProvider the mode is unknown and `setTheme` does nothing. */
export function useTheme(): ThemeState {
  return useContext(ThemeContext);
}

function subscribeSystemTheme(onChange: () => void): () => void {
  if (typeof window.matchMedia !== 'function') {
    return () => undefined;
  }
  const query = window.matchMedia(DARK_COLOR_SCHEME_QUERY);
  query.addEventListener('change', onChange);
  return () => query.removeEventListener('change', onChange);
}

function readSystemTheme(): ResolvedTheme {
  if (typeof window.matchMedia !== 'function') {
    return 'light';
  }
  return window.matchMedia(DARK_COLOR_SCHEME_QUERY).matches ? 'dark' : 'light';
}

interface ThemeProviderProps {
  children: React.ReactNode;
  /** Used until the user picks a mode. */
  defaultTheme?: ThemePreference;
  /** Shows this mode regardless of the saved preference (stories). */
  forcedTheme?: ResolvedTheme;
  /** Stories pass their own key so they do not change the app's saved mode. */
  storageKey?: string;
}

const backdropSelector =
  '[data-slot="dialog-overlay"], [data-slot="alert-dialog-overlay"], [data-slot="sheet-overlay"]';

function containsBackdrop(node: Node) {
  return (
    node instanceof Element &&
    (node.matches(backdropSelector) || node.querySelector(backdropSelector) !== null)
  );
}

/** Keeps the native browser chrome (`theme-color`) in step with the painted page background. */
function useBrowserThemeColor() {
  useEffect(() => {
    // Let CSS resolve all supported theme colors (including oklch and overrides).
    const colorProbe = document.createElement('span');
    colorProbe.hidden = true;
    document.body.append(colorProbe);
    const updateThemeColor = () => {
      const background = getComputedStyle(document.body).backgroundColor;
      const backdropCount = document.querySelectorAll(backdropSelector).length;
      let color = background;
      if (backdropCount > 0) {
        // Shared dialog and sheet primitives use bg-black/50. Native PWA corners
        // cannot be covered by DOM backdrops; tint them with the same composite.
        colorProbe.style.backgroundColor = `color-mix(in srgb, ${background} ${100 * 0.5 ** backdropCount}%, black)`;
        color = getComputedStyle(colorProbe).backgroundColor;
      }
      document.querySelector('meta[name="theme-color"]')?.setAttribute('content', color);
    };
    // Appearance presets/overrides and the theme class all update <html>. Observe
    // those changes so the browser chrome follows cached and live preferences.
    const observer = new MutationObserver(updateThemeColor);
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['class', 'style', 'data-color-scheme'],
    });
    const backdropObserver = new MutationObserver((records) => {
      // Ignore transcript streaming and other unrelated DOM updates. Keep
      // closing backdrops counted until Radix removes them after animation.
      if (
        records.some((record) =>
          [...record.addedNodes, ...record.removedNodes].some(containsBackdrop)
        )
      ) {
        updateThemeColor();
      }
    });
    backdropObserver.observe(document.body, { childList: true, subtree: true });
    updateThemeColor();
    return () => {
      observer.disconnect();
      backdropObserver.disconnect();
      colorProbe.remove();
    };
  }, []);
}

/**
 * Owns light/dark mode: the saved preference (synced across tabs), the system
 * mode when the preference is `system`, and the `.dark`/`.light` class on
 * <html>. index.html applies the same preference before React mounts, which is
 * why this renders no script of its own.
 */
export function ThemeProvider({
  children,
  defaultTheme = DEFAULT_THEME,
  forcedTheme,
  storageKey = THEME_STORAGE_KEY,
}: ThemeProviderProps) {
  const [theme, storeTheme] = usePersistedState(storageKey, themePreferenceSchema, defaultTheme, {
    format: 'text',
    crossTab: true,
  });
  const systemTheme = useSyncExternalStore(subscribeSystemTheme, readSystemTheme, readSystemTheme);
  const resolvedTheme = forcedTheme ?? resolveTheme(theme, systemTheme);

  // Before paint, so components that read resolvedTheme (syntax themes) and
  // the CSS switch in the same frame.
  useLayoutEffect(() => {
    withoutTransitions(() => applyResolvedTheme(resolvedTheme));
  }, [resolvedTheme]);

  useBrowserThemeColor();

  const setTheme = useCallback((next: ThemePreference) => storeTheme(next), [storeTheme]);
  const value = useMemo(
    () => ({ theme, resolvedTheme, setTheme }),
    [theme, resolvedTheme, setTheme]
  );
  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}
