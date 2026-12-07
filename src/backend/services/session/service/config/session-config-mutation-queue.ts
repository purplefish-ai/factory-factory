import type { AcpRuntimeManager } from '@/backend/services/session/service/acp';
import { withConfiguredAcpHandle } from '@/backend/services/session/service/acp/acp-configured-handle';
import type { SessionCallerGuard } from '@/backend/services/session/service/bridges';
import type { SessionConfigOption } from '@/shared/acp-protocol/sdk-types';

/** Native RPC, durable state, and configuration publication share one per-session transaction. */
export class SessionConfigMutationQueue {
  private readonly updates = new Map<string, Promise<unknown>>();

  constructor(
    private readonly runtime: Pick<AcpRuntimeManager, 'getClient' | 'isStopInProgress'>,
    private readonly publishCorrection: (sessionId: string, options: SessionConfigOption[]) => void,
    private readonly assertAllowed?: (sessionId: string) => Promise<void>
  ) {}

  async run<T>(
    sessionId: string,
    operation: () => Promise<T>,
    options?: { guard?: SessionCallerGuard; waitForPrompt: true }
  ): Promise<T> {
    const guard = options?.guard;
    const handle = this.runtime.getClient(sessionId);
    if (guard && !handle) {
      throw new Error('Retry runtime is unavailable');
    }
    const prior = this.updates.get(sessionId) ?? Promise.resolve();
    const update = prior
      .catch(() => undefined)
      .then(async () => {
        try {
          await this.assertAllowed?.(sessionId);
          if (handle && this.runtime.getClient(sessionId) !== handle) {
            throw new Error('Session runtime changed before configuration update');
          }
          if (handle) {
            if (options?.waitForPrompt) {
              await handle.promptComplete;
              await this.assertAllowed?.(sessionId);
            }
            return await withConfiguredAcpHandle(this.runtime, sessionId, handle, operation, guard);
          } else {
            if (guard) {
              await guard.check();
            }
            guard?.assertCurrent?.();
            return await operation();
          }
        } catch (error) {
          guard?.assertCurrent?.();
          const current = this.runtime.getClient(sessionId);
          if (
            current &&
            (!handle || current === handle) &&
            current.configurationReady === undefined &&
            !this.runtime.isStopInProgress(sessionId) &&
            current.configOptions.length > 0
          ) {
            this.publishCorrection(sessionId, current.configOptions);
          }
          throw error;
        }
      });
    this.updates.set(sessionId, update);
    // Register synchronously so even a direct prompt cannot overtake this edit.
    handle?.trackPendingConfigUpdate(update);
    try {
      return await update;
    } finally {
      if (this.updates.get(sessionId) === update) {
        this.updates.delete(sessionId);
      }
    }
  }
}
