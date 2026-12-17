import { expect, it, vi } from 'vitest';
import { deferred } from '@/test-utils/deferred';
import { SubmissionReconciler } from './submission-reconciler';
it('makes progress beyond a blocked page without a browser or a wake', async () => {
  const ids = Array.from({ length: 103 }, (_, i) => String(i).padStart(3, '0'));
  const gate = deferred();
  const start = vi.fn(async (id: string) => {
    if (id === '101') {
      await gate.promise;
    }
  });
  const scanner = new SubmissionReconciler(
    async (cursor) => ids.filter((id) => !cursor || id > cursor).slice(0, 100),
    async (id) => Number(id) >= 101,
    start
  );
  const { signal } = new AbortController();
  await scanner.scanDue(signal);
  await scanner.scanDue(signal);
  scanner.wake('101');
  await vi.waitFor(() => expect(start.mock.calls).toEqual([['101'], ['102']]));
  scanner.stop();
  gate.resolve();
  await scanner.scanDue(signal);
  expect(start).toHaveBeenCalledTimes(2);
});
