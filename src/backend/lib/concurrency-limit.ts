/**
 * Runs promise-returning tasks with at most `concurrency` of them in flight, in
 * the order they were submitted. It replaced `p-limit` 7 and keeps its
 * behaviour for the parts this codebase uses:
 *
 * - a task never starts synchronously inside the call, and runs in the async
 *   context (AsyncLocalStorage) of the code that submitted it;
 * - a task that throws synchronously rejects its promise like an async one;
 * - `activeCount` counts a task from the moment it takes a slot (synchronously
 *   inside the call when one is free) until it settles, and is already
 *   released when the caller's continuation on the returned promise runs, so
 *   `await limit(task)` followed by a drained check sees zero;
 * - `clearQueue()` drops tasks that have not started; running tasks continue.
 *   Dropped promises never settle unless `rejectOnClear` is set, in which case
 *   each rejects with the same `AbortError` DOMException.
 */
export interface ConcurrencyLimit {
  <T>(task: () => T | PromiseLike<T>): Promise<T>;
  /** Tasks that have started (or are about to) and not yet settled. */
  readonly activeCount: number;
  /** Tasks waiting for a free slot. */
  readonly pendingCount: number;
  clearQueue(): void;
}

/** A singly linked FIFO, so a started task is released at once, however long the backlog. */
interface QueuedTask {
  start: () => void;
  reject: (reason: unknown) => void;
  next?: QueuedTask;
}

export function createConcurrencyLimit(
  concurrency: number,
  options: { rejectOnClear?: boolean } = {}
): ConcurrencyLimit {
  if (
    !(
      (Number.isInteger(concurrency) || concurrency === Number.POSITIVE_INFINITY) &&
      concurrency > 0
    )
  ) {
    throw new TypeError('Expected `concurrency` to be a number from 1 and up');
  }
  let first: QueuedTask | undefined;
  let last: QueuedTask | undefined;
  let pendingCount = 0;
  let activeCount = 0;

  const enqueue = (queued: QueuedTask) => {
    if (last) {
      last.next = queued;
    } else {
      first = queued;
    }
    last = queued;
    pendingCount++;
  };

  const startNext = () => {
    if (activeCount < concurrency && first) {
      activeCount++;
      const next = first;
      first = next.next;
      if (!first) {
        last = undefined;
      }
      next.next = undefined;
      pendingCount--;
      next.start();
    }
  };

  const limit = <T>(task: () => T | PromiseLike<T>) =>
    new Promise<T>((resolve, reject) => {
      const queued: QueuedTask = { start: () => undefined, reject };
      // Chain the run now, not when a slot frees, so it keeps the caller's async context.
      void new Promise<void>((start) => {
        queued.start = start;
        enqueue(queued);
      }).then(async () => {
        const result = (async () => task())();
        resolve(result);
        try {
          await result;
        } catch {
          // The caller observes the rejection through the promise resolved above.
        }
        activeCount--;
        startNext();
      });
      startNext();
    });

  return Object.defineProperties(limit, {
    activeCount: { get: () => activeCount },
    pendingCount: { get: () => pendingCount },
    clearQueue: {
      value: () => {
        let cleared = first;
        first = undefined;
        last = undefined;
        pendingCount = 0;
        if (!options.rejectOnClear) {
          return;
        }
        const abortError: unknown = AbortSignal.abort().reason;
        while (cleared) {
          cleared.reject(abortError);
          cleared = cleared.next;
        }
      },
    },
  }) as ConcurrencyLimit;
}
