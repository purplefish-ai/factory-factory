import { AsyncLocalStorage } from 'node:async_hooks';
import { describe, expect, it } from 'vitest';
import { createConcurrencyLimit } from './concurrency-limit';

function deferred<T = void>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function flush(): Promise<void> {
  for (let i = 0; i < 10; i++) {
    await Promise.resolve();
  }
}

describe('createConcurrencyLimit', () => {
  it('never runs more than the limit at once and starts tasks in submission order', async () => {
    const limit = createConcurrencyLimit(2);
    const gates = Array.from({ length: 6 }, () => deferred());
    const started: number[] = [];
    let running = 0;
    let maxRunning = 0;
    const results = gates.map((gate, index) =>
      limit(async () => {
        started.push(index);
        running++;
        maxRunning = Math.max(maxRunning, running);
        await gate.promise;
        running--;
        return index;
      })
    );

    await flush();
    expect(started).toEqual([0, 1]);
    gates[1]?.resolve();
    await flush();
    expect(started).toEqual([0, 1, 2]);
    gates[0]?.resolve();
    await flush();
    expect(started).toEqual([0, 1, 2, 3]);
    for (const gate of gates) {
      gate.resolve();
    }

    await expect(Promise.all(results)).resolves.toEqual([0, 1, 2, 3, 4, 5]);
    expect(started).toEqual([0, 1, 2, 3, 4, 5]);
    expect(maxRunning).toBe(2);
  });

  it('keeps order and counts through a backlog that never drains', async () => {
    const limit = createConcurrencyLimit(2);
    const order: number[] = [];
    const results: Promise<number>[] = [];
    let submitted = 0;
    const submit = () => {
      const id = submitted++;
      results.push(
        limit(async () => {
          order.push(id);
          // Each task queues two more until 500 are submitted, so tasks keep waiting.
          if (submitted < 500) {
            submit();
          }
          if (submitted < 500) {
            submit();
          }
          await Promise.resolve();
          return id;
        })
      );
    };
    submit();
    submit();
    while (results.length < 500 || limit.activeCount + limit.pendingCount > 0) {
      await flush();
    }
    await Promise.all(results);

    expect(order).toEqual(Array.from({ length: 500 }, (_, id) => id));
    expect([limit.activeCount, limit.pendingCount]).toEqual([0, 0]);
  });

  it('accepts an infinite limit', async () => {
    const limit = createConcurrencyLimit(Number.POSITIVE_INFINITY);
    const gate = deferred();
    const results = Array.from({ length: 50 }, () => limit(() => gate.promise));
    expect(limit.activeCount).toBe(50);
    expect(limit.pendingCount).toBe(0);
    gate.resolve();
    await Promise.all(results);
    expect(limit.activeCount).toBe(0);
  });

  it.each([0, -1, 1.5, Number.NaN, Number.NEGATIVE_INFINITY])(
    'rejects a limit of %s',
    (concurrency) => {
      expect(() => createConcurrencyLimit(concurrency)).toThrow(
        new TypeError('Expected `concurrency` to be a number from 1 and up')
      );
    }
  );

  it('starts a task asynchronously, never inside the call', async () => {
    const limit = createConcurrencyLimit(1);
    let started = false;
    const result = limit(() => {
      started = true;
      return 'value';
    });
    expect(started).toBe(false);
    await expect(result).resolves.toBe('value');
    expect(started).toBe(true);
  });

  it('counts a task as active from submission and pending only while it waits', async () => {
    const limit = createConcurrencyLimit(1);
    const first = deferred();
    const second = deferred();
    expect([limit.activeCount, limit.pendingCount]).toEqual([0, 0]);

    const firstResult = limit(() => first.promise);
    expect([limit.activeCount, limit.pendingCount]).toEqual([1, 0]);
    const secondResult = limit(() => second.promise);
    expect([limit.activeCount, limit.pendingCount]).toEqual([1, 1]);

    first.resolve();
    await firstResult;
    expect([limit.activeCount, limit.pendingCount]).toEqual([1, 0]);
    second.resolve();
    await secondResult;
    expect([limit.activeCount, limit.pendingCount]).toEqual([0, 0]);
  });

  it('releases the slot before the caller resumes, for resolved and rejected tasks', async () => {
    const limit = createConcurrencyLimit(1);
    const seen: number[][] = [];
    const record = () => seen.push([limit.activeCount, limit.pendingCount]);

    await limit(async () => 'ok').then(record);
    await limit(() => Promise.reject(new Error('fails'))).catch(record);
    try {
      await limit(() => Promise.resolve());
    } finally {
      record();
    }

    expect(seen).toEqual([
      [0, 0],
      [0, 0],
      [0, 0],
    ]);
  });

  it('passes through the task result, including non-promise values', async () => {
    const limit = createConcurrencyLimit(1);
    await expect(limit(() => 42)).resolves.toBe(42);
    await expect(limit(async () => ({ ok: true }))).resolves.toEqual({ ok: true });
  });

  it('rejects with the task error and keeps running the queue', async () => {
    const limit = createConcurrencyLimit(1);
    const error = new Error('async failure');
    const failed = limit(() => Promise.reject(error));
    const next = limit(async () => 'next');
    await expect(failed).rejects.toBe(error);
    await expect(next).resolves.toBe('next');
    expect(limit.activeCount).toBe(0);
  });

  it('turns a synchronous throw into a rejection and frees the slot', async () => {
    const limit = createConcurrencyLimit(1);
    const error = new Error('sync failure');
    const failed = limit(() => {
      throw error;
    });
    const next = limit(() => 'next');
    await expect(failed).rejects.toBe(error);
    await expect(next).resolves.toBe('next');
    expect([limit.activeCount, limit.pendingCount]).toEqual([0, 0]);
  });

  it('runs a queued task in the async context of the code that submitted it', async () => {
    const storage = new AsyncLocalStorage<string>();
    const limit = createConcurrencyLimit(1);
    const gate = deferred();
    const first = storage.run('first', () =>
      limit(() => gate.promise.then(() => storage.getStore()))
    );
    const second = storage.run('second', () => limit(async () => storage.getStore()));
    gate.resolve();
    await expect(Promise.all([first, second])).resolves.toEqual(['first', 'second']);
  });

  describe('clearQueue', () => {
    it('drops waiting tasks without settling them and lets running ones finish', async () => {
      const limit = createConcurrencyLimit(1);
      const running = deferred<string>();
      const dropped: string[] = [];
      const active = limit(() => running.promise);
      const waiting = limit(() => dropped.push('ran'));
      let waitingSettled = false;
      waiting.then(
        () => {
          waitingSettled = true;
        },
        () => {
          waitingSettled = true;
        }
      );
      expect(limit.pendingCount).toBe(1);

      limit.clearQueue();
      expect([limit.activeCount, limit.pendingCount]).toEqual([1, 0]);
      running.resolve('done');
      await expect(active).resolves.toBe('done');
      await flush();

      expect(dropped).toEqual([]);
      expect(waitingSettled).toBe(false);
      expect(limit.activeCount).toBe(0);
      await expect(limit(async () => 'after')).resolves.toBe('after');
    });

    it('rejects every waiting task with one AbortError when rejectOnClear is set', async () => {
      const limit = createConcurrencyLimit(1, { rejectOnClear: true });
      const running = deferred<string>();
      const active = limit(() => running.promise);
      const started: number[] = [];
      const waiting = [1, 2].map((id) => limit(async () => started.push(id)));
      const reasons = waiting.map((promise) => promise.catch((reason: unknown) => reason));

      limit.clearQueue();
      const [firstReason, secondReason] = await Promise.all(reasons);

      expect(firstReason).toBeInstanceOf(DOMException);
      expect(firstReason).toMatchObject({
        name: 'AbortError',
        message: 'This operation was aborted',
        code: DOMException.ABORT_ERR,
      });
      expect(secondReason).toBe(firstReason);
      expect([limit.activeCount, limit.pendingCount]).toEqual([1, 0]);

      running.resolve('done');
      await expect(active).resolves.toBe('done');
      await flush();
      expect(started).toEqual([]);
      await expect(limit(async () => 'after')).resolves.toBe('after');
    });

    it('does nothing to an idle limit', async () => {
      const limit = createConcurrencyLimit(2, { rejectOnClear: true });
      limit.clearQueue();
      expect([limit.activeCount, limit.pendingCount]).toEqual([0, 0]);
      await expect(limit(() => 'value')).resolves.toBe('value');
    });

    it('keeps order for tasks submitted after a clear', async () => {
      const limit = createConcurrencyLimit(1);
      const running = deferred();
      const order: string[] = [];
      void limit(() => running.promise);
      void limit(() => order.push('dropped'));
      limit.clearQueue();
      const later = [
        limit(() => order.push('a')),
        limit(() => order.push('b')),
        limit(() => order.push('c')),
      ];
      expect(limit.pendingCount).toBe(3);
      running.resolve();
      await Promise.all(later);
      expect(order).toEqual(['a', 'b', 'c']);
    });
  });
});
