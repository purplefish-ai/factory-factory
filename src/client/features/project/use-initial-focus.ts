import { useEffect, useRef } from 'react';

/**
 * Focuses the returned ref's element once, on mount, without scrolling to it.
 * Use it in place of `autoFocus`, which scrolls a tall page, such as first-run
 * onboarding, down to the field and hides everything above it.
 */
export function useInitialFocus<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  useEffect(() => {
    ref.current?.focus({ preventScroll: true });
  }, []);
  return ref;
}
