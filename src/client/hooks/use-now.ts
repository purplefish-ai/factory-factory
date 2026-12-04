import { useCallback, useSyncExternalStore } from 'react';

/**
 * One shared clock for displays that go stale with time, such as relative
 * timestamps. A single interval serves every subscriber at the finest
 * resolution any of them asked for, and stops when the last one unmounts. A
 * reader re-renders only when the time crosses its own resolution, not on every
 * tick, and then reads the exact current time.
 */
const subscribers = new Map<() => void, number>();
let now = Date.now();
let timer: ReturnType<typeof setInterval> | undefined;
let timerResolution: number | undefined;

function tick() {
  now = Date.now();
  for (const notify of subscribers.keys()) {
    notify();
  }
}

function reschedule() {
  const resolution = subscribers.size === 0 ? undefined : Math.min(...subscribers.values());
  if (resolution === timerResolution) {
    return;
  }
  clearInterval(timer);
  timer = resolution === undefined ? undefined : setInterval(tick, resolution);
  timerResolution = resolution;
}

function readNow() {
  // While nothing subscribes the clock is idle, so read the time directly.
  if (timer === undefined) {
    now = Date.now();
  }
  return now;
}

/** The current time in ms; the component re-renders at least every `resolutionMs`. */
export function useNow(resolutionMs: number): number {
  const subscribe = useCallback(
    (notify: () => void) => {
      subscribers.set(notify, resolutionMs);
      reschedule();
      return () => {
        subscribers.delete(notify);
        reschedule();
      };
    },
    [resolutionMs]
  );
  const getSnapshot = useCallback(
    () => Math.floor(readNow() / resolutionMs) * resolutionMs,
    [resolutionMs]
  );
  // Static rendering (tests, previews) reads the same clock.
  useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  return Date.now();
}
