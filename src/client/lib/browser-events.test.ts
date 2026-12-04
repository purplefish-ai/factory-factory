// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { defineBrowserEvent } from './browser-events';

const channel = defineBrowserEvent(
  'factoryfactory:test-channel',
  z.object({ count: z.number().int() })
);

afterEach(() => {
  vi.unstubAllGlobals();
});

it('delivers dispatched details to subscribers until they unsubscribe', () => {
  const listener = vi.fn();
  const unsubscribe = channel.subscribe(listener);
  channel.dispatch({ count: 1 });
  unsubscribe();
  channel.dispatch({ count: 2 });
  expect(listener).toHaveBeenCalledExactlyOnceWith({ count: 1 });
});

it('drops details that do not match the schema, and plain events of the same name', () => {
  const listener = vi.fn();
  const unsubscribe = channel.subscribe(listener);
  try {
    window.dispatchEvent(new CustomEvent(channel.name, { detail: { count: 'one' } }));
    window.dispatchEvent(new CustomEvent(channel.name));
    window.dispatchEvent(new Event(channel.name));
    expect(listener).not.toHaveBeenCalled();
  } finally {
    unsubscribe();
  }
});

it('does nothing where the global object is not an event target', () => {
  vi.stubGlobal('dispatchEvent', undefined);
  vi.stubGlobal('addEventListener', undefined);
  const listener = vi.fn();
  const unsubscribe = channel.subscribe(listener);
  expect(() => channel.dispatch({ count: 1 })).not.toThrow();
  unsubscribe();
  expect(listener).not.toHaveBeenCalled();
});
