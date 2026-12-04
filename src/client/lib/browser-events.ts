import type { z } from 'zod';

/**
 * A typed event on the window, for components with no other view into each
 * other. Each channel lives in its own `src/client/lib/*-events.ts` module;
 * `factory/typed-browser-events` rejects raw `CustomEvent`s, window dispatches
 * and custom-named listeners anywhere else.
 */
export interface BrowserEventChannel<Input, Output = Input> {
  readonly name: string;
  dispatch(detail: Input): void;
  /** Calls `listener` with each valid detail; malformed details are dropped. Returns the unsubscribe. */
  subscribe(listener: (detail: Output) => void): () => void;
}

/**
 * Uses `globalThis`, which is the window in the browser, so a test running in
 * Node can stub `dispatchEvent` and `addEventListener`; without them the
 * channel does nothing.
 */
export function defineBrowserEvent<Schema extends z.ZodType>(
  name: string,
  schema: Schema
): BrowserEventChannel<z.input<Schema>, z.output<Schema>> {
  return {
    name,
    dispatch(detail) {
      if (typeof globalThis.dispatchEvent === 'function') {
        globalThis.dispatchEvent(new CustomEvent(name, { detail }));
      }
    },
    subscribe(listener) {
      if (typeof globalThis.addEventListener !== 'function') {
        return () => undefined;
      }
      const handleEvent = (event: Event) => {
        const parsed = schema.safeParse(event instanceof CustomEvent ? event.detail : undefined);
        if (parsed.success) {
          listener(parsed.data);
        }
      };
      globalThis.addEventListener(name, handleEvent);
      return () => globalThis.removeEventListener(name, handleEvent);
    },
  };
}
