// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import {
  localStore,
  readStorageItem,
  readStoredJson,
  rememberStorageItem,
  removeStorageItem,
  subscribeStorageItem,
  writeStorageItem,
  writeStoredJson,
} from './browser-storage';

const unsubscribes: Array<() => void> = [];
/** Subscribes until the test unsubscribes or ends, whichever comes first; never twice. */
function subscribe(...args: Parameters<typeof subscribeStorageItem>) {
  let subscribed = true;
  const unsubscribe = subscribeStorageItem(...args);
  const once = () => {
    if (subscribed) {
      subscribed = false;
      unsubscribe();
    }
  };
  unsubscribes.push(once);
  return once;
}

afterEach(() => {
  for (const unsubscribe of unsubscribes.splice(0)) {
    unsubscribe();
  }
  vi.restoreAllMocks();
  localStorage.clear();
  sessionStorage.clear();
});

describe('unsubscribed reads and writes', () => {
  it('reads, writes and removes items in the chosen area', () => {
    expect(readStorageItem('key')).toBeNull();
    expect(writeStorageItem('key', 'local')).toBe(true);
    expect(writeStorageItem('key', 'session', 'session')).toBe(true);
    expect(localStorage.getItem('key')).toBe('local');
    expect(readStorageItem('key')).toBe('local');
    expect(readStorageItem('key', 'session')).toBe('session');

    expect(removeStorageItem('key')).toBe(true);
    expect(readStorageItem('key')).toBeNull();
    expect(readStorageItem('key', 'session')).toBe('session');
  });

  it('reads null and reports failure when the storage property throws', () => {
    localStorage.setItem('key', 'stored');
    vi.spyOn(window, 'localStorage', 'get').mockImplementation(() => {
      throw new DOMException('Blocked', 'SecurityError');
    });
    expect(readStorageItem('key')).toBeNull();
    expect(writeStorageItem('key', 'next')).toBe(false);
    expect(removeStorageItem('key')).toBe(false);
  });

  it('reports a refused write without throwing', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('Full', 'QuotaExceededError');
    });
    expect(writeStorageItem('key', 'value')).toBe(false);
    expect(readStorageItem('key')).toBeNull();
  });

  it('exposes local storage through the injectable Storage-like object', () => {
    localStore.setItem('key', 'value');
    expect(localStore.getItem('key')).toBe('value');
    localStore.removeItem('key');
    expect(localStorage.getItem('key')).toBeNull();
  });
});

describe('stored JSON', () => {
  const schema = z.object({ count: z.number() });

  it('round-trips a value that matches the schema', () => {
    expect(writeStoredJson('json', { count: 2 })).toBe(true);
    expect(readStoredJson('json', schema)).toEqual({ count: 2 });
    expect(writeStoredJson('json', { count: 3 }, 'session')).toBe(true);
    expect(readStoredJson('json', schema, 'session')).toEqual({ count: 3 });
  });

  it.each([
    { label: 'absent', raw: null },
    { label: 'not JSON', raw: '{count' },
    { label: 'the wrong shape', raw: '{"count":"2"}' },
  ])('reads undefined when the value is $label', ({ raw }) => {
    if (raw !== null) {
      localStorage.setItem('json', raw);
    }
    expect(readStoredJson('json', schema)).toBeUndefined();
  });
});

describe('subscribed keys', () => {
  it('notifies subscribers of changed values only, and serves reads from the shared entry', () => {
    localStorage.setItem('key', 'first');
    const listener = vi.fn();
    subscribe('key', listener);
    // Another writer bypassing this module is not seen while the key is subscribed.
    localStorage.setItem('key', 'outside');
    expect(readStorageItem('key')).toBe('first');

    writeStorageItem('key', 'second');
    expect(listener).toHaveBeenCalledTimes(1);
    expect(readStorageItem('key')).toBe('second');
    writeStorageItem('key', 'second');
    expect(listener).toHaveBeenCalledTimes(1);

    removeStorageItem('key');
    expect(listener).toHaveBeenCalledTimes(2);
    expect(readStorageItem('key')).toBeNull();
  });

  it('keeps a remembered value that storage refused until the last subscriber leaves', () => {
    const first = vi.fn();
    const second = vi.fn();
    const unsubscribeFirst = subscribe('key', first);
    const unsubscribeSecond = subscribe('key', second);
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('Full', 'QuotaExceededError');
    });

    rememberStorageItem('key', 'kept');
    expect(first).toHaveBeenCalledTimes(1);
    expect(second).toHaveBeenCalledTimes(1);
    expect(readStorageItem('key')).toBe('kept');
    // Remembering notifies even when the value is unchanged.
    rememberStorageItem('key', 'kept');
    expect(first).toHaveBeenCalledTimes(2);

    unsubscribeFirst();
    expect(readStorageItem('key')).toBe('kept');
    unsubscribeSecond();
    expect(readStorageItem('key')).toBeNull();
  });

  it("applies other tabs' writes only to keys subscribed across tabs", () => {
    const crossTab = vi.fn();
    const localOnly = vi.fn();
    const session = vi.fn();
    subscribe('shared', crossTab, { crossTab: true });
    subscribe('local-only', localOnly);
    subscribe('shared', session, { area: 'session', crossTab: true });

    localStorage.setItem('shared', 'from another tab');
    localStorage.setItem('local-only', 'from another tab');
    for (const key of ['unrelated', 'shared', 'local-only']) {
      window.dispatchEvent(new StorageEvent('storage', { key, storageArea: localStorage }));
    }
    expect(crossTab).toHaveBeenCalledTimes(1);
    expect(readStorageItem('shared')).toBe('from another tab');
    expect(localOnly).not.toHaveBeenCalled();
    expect(readStorageItem('local-only')).toBeNull();
    expect(session).not.toHaveBeenCalled();

    // A null key means another tab cleared its storage.
    localStorage.clear();
    window.dispatchEvent(new StorageEvent('storage', { key: null, storageArea: localStorage }));
    expect(crossTab).toHaveBeenCalledTimes(2);
    expect(readStorageItem('shared')).toBeNull();
  });

  it('stops listening to other tabs when the last cross-tab subscriber leaves', () => {
    const removeListener = vi.spyOn(window, 'removeEventListener');
    const listener = vi.fn();
    const unsubscribeFirst = subscribe('a', listener, { crossTab: true });
    const unsubscribeSecond = subscribe('b', listener, { crossTab: true });
    unsubscribeFirst();
    expect(removeListener).not.toHaveBeenCalledWith('storage', expect.any(Function));
    unsubscribeSecond();
    expect(removeListener).toHaveBeenCalledWith('storage', expect.any(Function));

    localStorage.setItem('b', 'later');
    window.dispatchEvent(new StorageEvent('storage', { key: 'b', storageArea: localStorage }));
    expect(listener).not.toHaveBeenCalled();
  });
});
