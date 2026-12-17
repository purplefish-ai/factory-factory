import { applicationUpdateAdmission } from '@/backend/services/application-update-admission.service';
import { jobRunner } from '@/backend/services/job-runner.service';
import { createLogger } from '@/backend/services/logger.service';
import { dueSessions } from '@/backend/services/session/resources/human-prompt.accessor';
import { projectQueue } from './human-submission.service';
import type { SessionDomainService } from './session-domain.service';

const name = 'human-prompt-dispatch';
const logger = createLogger(name);

// Scheduling never waits for completion of a turn. A full page advances the cursor
// even when all its sessions are blocked or have an outstanding dispatch.
export class SubmissionReconciler {
  private cursor?: string;
  private readonly pending = new Set<string>();
  private preparing = 0;
  private stopped = false;
  constructor(
    private readonly page: (cursor?: string) => Promise<string[]>,
    private readonly prepare: (id: string) => Promise<boolean>,
    private readonly start: (id: string) => Promise<void>
  ) {}
  async scanDue(signal: AbortSignal) {
    if (this.stopped || signal.aborted) {
      return;
    }
    const ids = await this.page(this.cursor);
    if (this.stopped || signal.aborted) {
      return;
    }
    this.cursor = ids.length === 100 ? ids.at(-1) : undefined;
    for (const id of ids) {
      this.wake(id);
    }
  }
  wake(sessionId: string) {
    if (this.stopped || this.pending.has(sessionId) || this.preparing >= 200) {
      return;
    }
    this.pending.add(sessionId);
    // Keep the per-session claim for the whole turn, but only count the
    // short projection read against the scan's concurrency limit.
    this.preparing++;
    void this.prepare(sessionId)
      .finally(() => {
        this.preparing--;
      })
      .then(async (ready) => {
        if (ready && !this.stopped) {
          await this.start(sessionId);
        }
      })
      .catch(() => logger.warn('Queued dispatch deferred', { sessionId }))
      .finally(() => this.pending.delete(sessionId));
  }
  stop() {
    this.stopped = true;
  }
}

export function startSubmissionReconciler(
  domain: SessionDomainService,
  dispatch: (sessionId: string) => Promise<void>
) {
  const scanner = new SubmissionReconciler(
    dueSessions,
    async (sessionId) => {
      if (applicationUpdateAdmission.isClosed()) {
        return false;
      }
      const rows = await projectQueue(sessionId, domain);
      const first = rows[0];
      return Boolean(first && (!first.retryAt || first.retryAt.getTime() <= Date.now()));
    },
    dispatch
  );
  jobRunner.register({
    name,
    intervalMs: 30_000,
    runImmediately: true,
    run: (signal) => scanner.scanDue(signal),
  });
  jobRunner.start(name);
  return () => {
    scanner.stop();
    return jobRunner.stop(name);
  };
}
