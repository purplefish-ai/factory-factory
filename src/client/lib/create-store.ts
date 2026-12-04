/**
 * A value outside React state that components read with
 * `useSyncExternalStore(store.subscribe, store.get)`, so a change re-renders
 * only the subscribers whose selected snapshot changed. `get`, `set` and
 * `subscribe` are stable, so they can be passed straight to React.
 */
export interface Store<T> {
  get: () => T;
  /** Replaces the value and notifies subscribers, unless `isEqual` says nothing changed. */
  set: (next: T) => void;
  subscribe: (listener: () => void) => () => void;
}

/**
 * Creates a {@link Store}. `isEqual` defaults to `Object.is`; pass a field
 * comparison to skip notifications for an equal but newly built value.
 */
export function createStore<T>(
  initial: T,
  isEqual: (previous: T, next: T) => boolean = Object.is
): Store<T> {
  let value = initial;
  const listeners = new Set<() => void>();
  return {
    get: () => value,
    set: (next) => {
      if (isEqual(value, next)) {
        return;
      }
      value = next;
      for (const listener of listeners) {
        listener();
      }
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
