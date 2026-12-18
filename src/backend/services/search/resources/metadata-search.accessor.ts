import { Worker } from 'node:worker_threads';
import { z } from 'zod';
import { configService } from '@/backend/services/config.service';
import { type SearchInputSchema, SearchResultSchema } from '@/shared/search';

const CandidateFieldsSchema = z.object({ snippetText: z.string(), updatedAt: z.number() });
type Input = z.output<typeof SearchInputSchema>;
type Job = {
  path: string;
  input: Input;
  resolve: (rows: unknown) => void;
  reject: (error: unknown) => void;
};

// Only dispatch one job at a time. Queued requests can be removed without
// sending them to SQLite. An aborted running job still owns its reply slot.
export class MetadataSearchAccessor {
  private worker?: Worker;
  private readonly queue: Job[] = [];
  private active?: Job;
  private stopped = false;

  async search(input: Input, signal?: AbortSignal) {
    signal?.throwIfAborted();
    if (this.stopped) {
      throw new Error('Search stopped');
    }
    if (this.queue.length >= 32) {
      throw new Error('Search queue is full');
    }
    const { promise, resolve, reject } = Promise.withResolvers<unknown>();
    const job = { path: configService.getDatabasePath(), input, resolve, reject };
    const abort = () => {
      const index = this.queue.indexOf(job);
      if (index >= 0) {
        this.queue.splice(index, 1);
      }
      reject(signal?.reason);
    };
    signal?.addEventListener('abort', abort, { once: true });
    try {
      this.queue.push(job);
      this.dispatch();
      const rows = z
        .array(z.unknown())
        .max(input.limit)
        .parse(await promise);
      return rows.map((row) => ({
        ...SearchResultSchema.parse(row),
        ...CandidateFieldsSchema.parse(row),
      }));
    } finally {
      signal?.removeEventListener('abort', abort);
    }
  }

  private dispatch() {
    if (this.active) {
      return;
    }
    const next = this.queue.shift();
    if (!next) {
      this.worker?.unref();
      return;
    }
    this.active = next;
    try {
      const worker = (this.worker ??= this.startWorker());
      worker.ref();
      worker.postMessage({ path: next.path, input: next.input });
    } catch (error) {
      this.fail(error);
    }
  }

  private startWorker() {
    const source = import.meta.url.endsWith('.ts')
      ? './metadata-search.worker.ts'
      : './metadata-search.worker.js';
    const worker = new Worker(new URL(source, import.meta.url));
    worker.on('message', (rows: unknown) => {
      if (this.worker !== worker) {
        return;
      }
      if (rows instanceof Error) {
        this.active?.reject(rows);
      } else {
        this.active?.resolve(rows);
      }
      this.active = undefined;
      this.dispatch();
    });
    worker.on('error', (error) => {
      if (this.worker === worker) {
        this.fail(error);
      }
    });
    worker.on('exit', () => {
      if (this.worker === worker) {
        this.fail(new Error('Search worker exited'));
      }
    });
    return worker;
  }

  private fail(error: unknown) {
    this.worker = undefined;
    this.active?.reject(error);
    this.active = undefined;
    for (const job of this.queue.splice(0)) {
      job.reject(error);
    }
  }

  async stop() {
    this.stopped = true;
    const worker = this.worker;
    this.fail(new Error('Search stopped'));
    await worker?.terminate();
  }
}
