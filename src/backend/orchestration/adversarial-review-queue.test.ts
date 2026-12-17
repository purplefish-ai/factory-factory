import { describe, expect, it, vi } from 'vitest';
import { deferred } from '@/test-utils/deferred';
import { ReviewQueue } from './adversarial-review-queue';

function job(key: string, group: string, gate = deferred()) {
  const started = vi.fn();
  return {
    gate,
    started,
    job: {
      key,
      group,
      run: async () => {
        started();
        await gate.promise;
      },
    },
  };
}

describe('ReviewQueue', () => {
  it('runs up to the limit and queues the rest in order', async () => {
    const queue = new ReviewQueue(2);
    const a = job('a', 'g1');
    const b = job('b', 'g2');
    const c = job('c', 'g3');

    expect(queue.enqueue(a.job)).toEqual({ state: 'running' });
    expect(queue.enqueue(b.job)).toEqual({ state: 'running' });
    expect(queue.enqueue(c.job)).toEqual({ state: 'queued', position: 1 });
    expect(c.started).not.toHaveBeenCalled();

    a.gate.resolve();
    await vi.waitFor(() => expect(c.started).toHaveBeenCalled());
  });

  it('starts waiting jobs in enqueue order as slots free up', async () => {
    const queue = new ReviewQueue(1);
    const order: string[] = [];
    const jobs = ['a', 'b', 'c', 'd'].map((key) => {
      const gate = deferred();
      return {
        gate,
        job: {
          key,
          group: key,
          run: async () => {
            order.push(key);
            await gate.promise;
          },
        },
      };
    });
    const placements = jobs.map(({ job }) => queue.enqueue(job));
    expect(placements).toEqual([
      { state: 'running' },
      { state: 'queued', position: 1 },
      { state: 'queued', position: 2 },
      { state: 'queued', position: 3 },
    ]);

    for (const [index, { gate }] of jobs.entries()) {
      await vi.waitFor(() => expect(order).toHaveLength(index + 1));
      gate.resolve();
    }
    await vi.waitFor(() => expect(order).toEqual(['a', 'b', 'c', 'd']));
  });

  it('ignores a key that is already queued or running', () => {
    const queue = new ReviewQueue(1);
    const first = job('same', 'g1');
    const again = job('same', 'g2');
    queue.enqueue(first.job);
    expect(queue.enqueue(again.job)).toEqual({ state: 'duplicate' });
    expect(again.started).not.toHaveBeenCalled();
  });

  it('shows running and waiting jobs with their place in line', () => {
    const queue = new ReviewQueue(1);
    queue.enqueue(job('a', 'g1').job);
    queue.enqueue(job('b', 'g2').job);
    queue.enqueue(job('c', 'g3').job);
    expect(queue.snapshot()).toEqual(
      new Map([
        ['a', { state: 'running' }],
        ['b', { state: 'queued', position: 1 }],
        ['c', { state: 'queued', position: 2 }],
      ])
    );
  });

  it('starts waiting jobs when the limit is raised', async () => {
    const queue = new ReviewQueue(1);
    queue.enqueue(job('a', 'g1').job);
    const b = job('b', 'g2');
    queue.enqueue(b.job);
    expect(b.started).not.toHaveBeenCalled();
    queue.setLimit(2);
    // Starting is synchronous: a raised limit needs no wait.
    expect(b.started).toHaveBeenCalled();
  });

  it('never runs two jobs of one group together, without blocking other groups', async () => {
    const queue = new ReviewQueue(3);
    const a1 = job('a1', 'child-a');
    const a2 = job('a2', 'child-a');
    const b1 = job('b1', 'child-b');

    queue.enqueue(a1.job);
    expect(queue.enqueue(a2.job)).toEqual({ state: 'queued', position: 1 });
    expect(queue.enqueue(b1.job)).toEqual({ state: 'running' });
    expect(a2.started).not.toHaveBeenCalled();

    a1.gate.resolve();
    await vi.waitFor(() => expect(a2.started).toHaveBeenCalled());
  });

  it('reports queued and running keys, and frees them when done', async () => {
    const queue = new ReviewQueue(1);
    const a = job('a', 'g1');
    const b = job('b', 'g2');
    queue.enqueue(a.job);
    queue.enqueue(b.job);
    expect(queue.has('a')).toBe(true);
    expect(queue.has('b')).toBe(true);
    expect(queue.has('c')).toBe(false);

    a.gate.resolve();
    b.gate.resolve();
    await vi.waitFor(() => expect(queue.has('b')).toBe(false));
    expect(queue.has('a')).toBe(false);
  });

  it('keeps going when a job throws', async () => {
    const queue = new ReviewQueue(1);
    const next = job('next', 'g2');
    queue.enqueue({ key: 'bad', group: 'g1', run: () => Promise.reject(new Error('boom')) });
    queue.enqueue(next.job);
    await vi.waitFor(() => expect(next.started).toHaveBeenCalled());
  });
});
