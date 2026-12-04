import { type RefObject, useEffect, useRef } from 'react';

/**
 * Whether the calling component is still mounted, for a request that outlives
 * it. Setting state after unmount is already a no-op, so use this only to choose
 * a real side effect, such as a toast instead of inline UI, and say which at the
 * call site (docs/architecture/client-state.md).
 */
export function useMounted(): RefObject<boolean> {
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  return mounted;
}
