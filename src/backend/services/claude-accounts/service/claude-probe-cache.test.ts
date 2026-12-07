import { expect, it, vi } from 'vitest';
import { ClaudeProbeCache } from './claude-probe-cache';

it('does not repopulate an invalidated key when the old probe finishes', async () => {
  const cache = new ClaudeProbeCache<string>(60_000);
  const old = Promise.withResolvers<string>();
  const pending = cache.read('work', () => old.promise);
  cache.invalidate('work');
  expect(await cache.read('work', async () => 'new')).toBe('new');
  old.resolve('old');
  await expect(pending).resolves.toBe('old');
  expect(await cache.read('work', async () => 'unexpected')).toBe('new');
});

it('coalesces reads with zero TTL without reusing the result after settlement', async () => {
  const cache = new ClaudeProbeCache<string>(0);
  const load = vi.fn(async () => 'identity');
  await Promise.all([cache.read('work', load), cache.read('work', load)]);
  expect(load).toHaveBeenCalledTimes(1);
  await cache.read('work', load);
  expect(load).toHaveBeenCalledTimes(2);
});

it('retries rejected loads and readings that no longer apply', async () => {
  const cache = new ClaudeProbeCache<number>(60_000);
  await expect(
    cache.read('work', async () => {
      throw Error('probe failed');
    })
  ).rejects.toThrow('probe failed');
  expect(await cache.read('work', async () => 1)).toBe(1);
  const load = vi.fn(async () => 2);
  expect(await cache.read('work', load, (reading) => reading === 2)).toBe(2);
  expect(await cache.read('work', load)).toBe(2);
  expect(load).toHaveBeenCalledTimes(1);
});
