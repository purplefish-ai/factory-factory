import { toError } from '@/backend/lib/error-utils';
import { createLogger } from '@/backend/services/logger.service';

const logger = createLogger('adversarial-review-queue');

export interface ReviewQueueJob {
  /** Identity for idempotency: a queued or running job blocks an identical one. */
  key: string;
  /** Jobs in one group never run together (here: one review per child at a time). */
  group: string;
  run: () => Promise<void>;
}

/**
 * In-memory queue with a global concurrency limit and one running job per
 * group. Queued jobs hold no process or session; `run` creates those when the
 * job is dequeued. Nothing survives a restart, as with a single review today.
 */
export class ReviewQueue {
  private readonly pending: ReviewQueueJob[] = [];
  private readonly running = new Map<string, ReviewQueueJob>();

  constructor(private limit: number) {}

  /** Applies a new global limit; a raise starts waiting jobs at once, a cut waits for running ones. */
  setLimit(limit: number): void {
    this.limit = limit;
    this.pump();
  }

  /** Where every known job stands, keyed by job key; waiting jobs are numbered from 1. */
  snapshot(): Map<string, { state: 'running' } | { state: 'queued'; position: number }> {
    const state = new Map<string, { state: 'running' } | { state: 'queued'; position: number }>();
    for (const key of this.running.keys()) {
      state.set(key, { state: 'running' });
    }
    this.pending.forEach((job, index) =>
      state.set(job.key, { state: 'queued', position: index + 1 })
    );
    return state;
  }

  has(key: string): boolean {
    return this.running.has(key) || this.pending.some((job) => job.key === key);
  }

  /**
   * Adds a job and returns where it landed: `running` when it started
   * immediately, otherwise its 1-based position among waiting jobs. A key that is
   * already queued or running is not added again and returns `duplicate`.
   */
  enqueue(
    job: ReviewQueueJob
  ): { state: 'running' } | { state: 'queued'; position: number } | { state: 'duplicate' } {
    if (this.has(job.key)) {
      return { state: 'duplicate' };
    }
    this.pending.push(job);
    this.pump();
    if (this.running.has(job.key)) {
      return { state: 'running' };
    }
    return { state: 'queued', position: this.pending.indexOf(job) + 1 };
  }

  private pump(): void {
    while (this.running.size < this.limit) {
      const runningGroups = new Set([...this.running.values()].map((job) => job.group));
      const index = this.pending.findIndex((job) => !runningGroups.has(job.group));
      if (index === -1) {
        return;
      }
      const [job] = this.pending.splice(index, 1);
      if (!job) {
        return;
      }
      this.running.set(job.key, job);
      void this.runJob(job);
    }
  }

  private async runJob(job: ReviewQueueJob): Promise<void> {
    try {
      await job.run();
    } catch (error) {
      logger.error('Queued adversarial review job threw', toError(error), {
        key: job.key,
      });
    } finally {
      this.running.delete(job.key);
      this.pump();
    }
  }
}
