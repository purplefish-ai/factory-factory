import { describe, expect, it, vi } from 'vitest';
import { createStore } from './create-store';

describe('createStore', () => {
  it('notifies subscribers of a new value until they unsubscribe', () => {
    const store = createStore(1);
    const listener = vi.fn();
    const unsubscribe = store.subscribe(listener);

    store.set(2);
    expect(store.get()).toBe(2);
    expect(listener).toHaveBeenCalledOnce();

    unsubscribe();
    store.set(3);
    expect(store.get()).toBe(3);
    expect(listener).toHaveBeenCalledOnce();
  });

  it('skips the same value by default', () => {
    const value = { count: 1 };
    const store = createStore(value);
    const listener = vi.fn();
    store.subscribe(listener);

    store.set(value);
    expect(listener).not.toHaveBeenCalled();
    store.set({ count: 1 });
    expect(listener).toHaveBeenCalledOnce();
  });

  it('keeps the previous value when isEqual reports no change', () => {
    const initial = { count: 1 };
    const store = createStore(initial, (a, b) => a.count === b.count);
    const listener = vi.fn();
    store.subscribe(listener);

    store.set({ count: 1 });
    expect(store.get()).toBe(initial);
    expect(listener).not.toHaveBeenCalled();
    store.set({ count: 2 });
    expect(store.get()).toEqual({ count: 2 });
    expect(listener).toHaveBeenCalledOnce();
  });

  it('notifies each subscriber once per change', () => {
    const store = createStore('a');
    const first = vi.fn();
    const second = vi.fn();
    store.subscribe(first);
    store.subscribe(second);
    store.set('b');
    expect(first).toHaveBeenCalledOnce();
    expect(second).toHaveBeenCalledOnce();
  });
});
