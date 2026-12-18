import type { EventEmitter } from 'node:events';
import { expect, it, vi } from 'vitest';
import { MetadataSearchAccessor } from './metadata-search.accessor';

const workers = vi.hoisted((): EventEmitter[] => []);
vi.mock('node:worker_threads', async (importOriginal) => {
  const original = await importOriginal<typeof import('node:worker_threads')>();
  const { EventEmitter } = await vi.importActual<typeof import('node:events')>('node:events');
  return {
    ...original,
    Worker: class extends EventEmitter {
      constructor() {
        super();
        workers.push(this);
      }
      ref = vi.fn();
      unref = vi.fn();
      postMessage = vi.fn();
      terminate = vi.fn();
    },
  };
});

it('rejects outstanding searches after a worker crash and ignores its late exit after restart', async () => {
  const accessor = new MetadataSearchAccessor();
  const input = { query: '', limit: 30, includeArchived: false };
  const active = accessor.search(input);
  const pending = accessor.search(input);
  workers[0]?.emit('error', new Error('Worker failure'));
  await expect(active).rejects.toThrow('Worker failure');
  await expect(pending).rejects.toThrow('Worker failure');
  const next = accessor.search(input);
  workers[0]?.emit('exit', 1);
  workers[1]?.emit('message', []);
  await expect(next).resolves.toEqual([]);
  await accessor.stop();
});
