import { z } from 'zod';
import { createLogger } from '@/backend/services/logger.service';
import type { ProviderSource } from '@/shared/acp-protocol/runtime-observation';
import type { ContentBlock } from '@/shared/acp-protocol/sdk-types';
import type { AcpProcessHandle } from './acp-process-handle';
import { PromptTimeoutError } from './acp-runtime-errors';

const logger = createLogger('acp-runtime-manager');

const promptFailureSchema = z.object({
  _meta: z.object({
    jetbrains: z.object({
      air: z.object({
        sessionFailure: z.object({
          severity: z.enum(['error', 'warning']),
          title: z.string().trim().min(1),
        }),
      }),
    }),
  }),
});

export type AcpPromptRuntimePort = {
  isCurrentHandle(sessionId: string, handle: AcpProcessHandle): boolean;
  stopClient(sessionId: string): Promise<void>;
};

/** Transport-neutral durable boundary; full RPC completion is terminal, never early acceptance. */
export type AcpPromptObservation = {
  readonly attemptId?: string;
  assertCurrent(): void;
  beforeSend(): Promise<void>;
  outcome(result: {
    stopReason: string;
    result: 'COMPLETED' | 'FAILED' | 'CANCELLED';
  }): Promise<void>;
  ambiguous(): Promise<void>;
  steeringOutcome?(outcome: 'injected' | 'promptRequired'): Promise<void>;
  /** This observer can release a claim when we prove the RPC was never entered. */
  unsent?(cause?: unknown): Promise<void>;
};

export type ObservedAcpPrompt = {
  lifecycleGeneration: number;
  createObservation(source: ProviderSource, assertCurrent: () => void): AcpPromptObservation;
};

export class AcpPromptController {
  private readonly pendingObserved = new WeakMap<AcpProcessHandle, { cancelled: boolean }>();
  constructor(private readonly runtime: AcpPromptRuntimePort) {}

  async sendPrompt(
    sessionId: string,
    handle: AcpProcessHandle,
    prompt: ContentBlock[],
    timeoutMs?: number,
    observation?: AcpPromptObservation,
    assertCallerCurrent?: () => void
  ): Promise<{ stopReason: string }> {
    const pending = { cancelled: false };
    if (observation) {
      this.pendingObserved.set(handle, pending);
    }
    let sendingRecorded = false;
    let terminalRecorded = false;
    let invoked = false;
    try {
      if (observation) {
        observation.assertCurrent();
        await observation.beforeSend();
        sendingRecorded = true;
        observation.assertCurrent();
        if (pending.cancelled) {
          throw new Error('Prompt cancelled before send');
        }
        this.releasePending(handle, pending);
      }
      assertCallerCurrent?.();
      handle.isPromptInFlight = true;
      invoked = true;
      const promptPromise = handle.connection.prompt({
        sessionId: handle.acpSessionId,
        prompt,
      });

      const result = await awaitPromptResponse(
        promptPromise,
        sessionId,
        timeoutMs,
        observation?.unsent ? (late) => observation.outcome(terminalOutcome(late)) : undefined
      );

      // ACP v1 can resolve with end_turn even after a terminal provider error.
      // Only the negotiated failure metadata distinguishes that from success.
      const failure = promptFailureSchema.safeParse(result);
      const failed =
        failure.success && failure.data._meta.jetbrains.air.sessionFailure.severity === 'error';
      if (observation) {
        // An old runtime cannot initiate work, but its matching terminal response is evidence.
        if (!observation.unsent) {
          observation.assertCurrent();
        }
        await observation.outcome(terminalOutcome(result));
        terminalRecorded = true;
      }
      if (failed) {
        throw new Error(failure.data._meta.jetbrains.air.sessionFailure.title);
      }
      handle.isPromptInFlight = false;
      return { stopReason: result.stopReason };
    } catch (error) {
      if (observation && sendingRecorded && !terminalRecorded) {
        // Failed evidence writes must not release the initial-delivery fence.
        const settle =
          !invoked && observation.unsent ? observation.unsent(error) : observation.ambiguous();
        await settle.catch(() => {
          logger.warn('Initial delivery ambiguity persistence failed', { sessionId });
        });
      }
      if (error instanceof PromptTimeoutError) {
        await this.escalatePromptTimeout(sessionId, handle, timeoutMs);
      }
      if (invoked) {
        handle.isPromptInFlight = false;
      }
      throw error;
    } finally {
      this.releasePending(handle, pending);
    }
  }

  private releasePending(handle: AcpProcessHandle, pending: { cancelled: boolean }): void {
    if (this.pendingObserved.get(handle) === pending) {
      this.pendingObserved.delete(handle);
    }
  }

  /** Returns true when a prompt was actually in flight and got cancelled. */
  async cancelPrompt(sessionId: string, handle: AcpProcessHandle | undefined): Promise<boolean> {
    if (!(handle && this.runtime.isCurrentHandle(sessionId, handle))) {
      return false;
    }

    const pending = this.pendingObserved.get(handle);
    if (pending) {
      pending.cancelled = true;
      handle.permissionBridge?.cancelAll();
      return true;
    }
    if (!handle.isPromptInFlight) {
      return false;
    }

    handle.permissionBridge?.cancelAll();
    await handle.connection.cancel({
      sessionId: handle.acpSessionId,
    });
    return true;
  }

  /** Attempt graceful cancel after a prompt timeout, then escalate to kill. */
  private async escalatePromptTimeout(
    sessionId: string,
    timedOutHandle: AcpProcessHandle,
    timeoutMs: number | undefined
  ): Promise<void> {
    if (!this.isCurrentPromptTimeoutHandle(sessionId, timedOutHandle, timeoutMs)) {
      return;
    }

    logger.warn('Prompt timed out, attempting cancel', { sessionId, timeoutMs });
    try {
      const cancelled = await Promise.race([
        this.cancelPrompt(sessionId, timedOutHandle).then(() => true),
        new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 5000)),
      ]);
      if (!this.isCurrentPromptTimeoutHandle(sessionId, timedOutHandle, timeoutMs)) {
        return;
      }
      if (!cancelled) {
        logger.warn('Cancel timed out after prompt timeout, stopping client', { sessionId });
        timedOutHandle.isPromptInFlight = false;
        await this.runtime.stopClient(sessionId).catch(() => {
          // Best-effort cleanup
        });
      }
    } catch {
      if (!this.isCurrentPromptTimeoutHandle(sessionId, timedOutHandle, timeoutMs)) {
        return;
      }
      // Cancel failed — stop the client forcibly
      logger.warn('Cancel failed after timeout, stopping client', { sessionId });
      timedOutHandle.isPromptInFlight = false;
      await this.runtime.stopClient(sessionId).catch(() => {
        // Best-effort cleanup
      });
    }
  }

  private isCurrentPromptTimeoutHandle(
    sessionId: string,
    timedOutHandle: AcpProcessHandle,
    timeoutMs: number | undefined
  ): boolean {
    if (this.runtime.isCurrentHandle(sessionId, timedOutHandle)) {
      return true;
    }

    logger.info('Ignoring stale prompt timeout for replaced ACP session', {
      sessionId,
      timeoutMs,
    });
    return false;
  }
}

async function awaitPromptResponse(
  prompt: Promise<{ stopReason: string }>,
  sessionId: string,
  timeoutMs?: number,
  lateOutcome?: (result: { stopReason: string }) => Promise<void>
): Promise<{ stopReason: string }> {
  if (timeoutMs == null || timeoutMs <= 0) {
    return await prompt;
  }
  return await new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      if (lateOutcome) {
        void prompt
          .then(lateOutcome, () => undefined)
          .catch(() => {
            logger.warn('Late provider evidence persistence failed', { sessionId });
          });
      }
      reject(new PromptTimeoutError(sessionId, timeoutMs));
    }, timeoutMs);
    prompt.then(
      (result) => {
        clearTimeout(timer);
        resolve(result);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      }
    );
  });
}

function terminalOutcome(response: {
  stopReason: string;
}): Parameters<AcpPromptObservation['outcome']>[0] {
  const failure = promptFailureSchema.safeParse(response);
  const failed =
    failure.success && failure.data._meta.jetbrains.air.sessionFailure.severity === 'error';
  return {
    stopReason: response.stopReason,
    result: failed ? 'FAILED' : response.stopReason === 'cancelled' ? 'CANCELLED' : 'COMPLETED',
  };
}
