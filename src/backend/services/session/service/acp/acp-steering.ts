import { z } from 'zod';
import { createLogger } from '@/backend/services/logger.service';
import type { ContentBlock } from '@/shared/acp-protocol/sdk-types';
import type { AcpProcessHandle } from './acp-process-handle';
import type { AcpPromptObservation, ObservedAcpPrompt } from './acp-prompt-controller';
import { withTimeout } from './acp-runtime-spawn';

const STEERING_TIMEOUT_MS = 10_000;
const logger = createLogger('acp-steering');

/** The adapter did not receive input, so an exact armed wake may safely fall back. */
export class AcpSteeringNotSentError extends Error {}

export class AcpSteeringTimeoutError extends Error {
  constructor() {
    super('Steering acknowledgment timed out. The unresponsive agent runtime was stopped.');
    this.name = 'AcpSteeringTimeoutError';
  }
}

const steeringCapabilitySchema = z.object({
  steering: z.object({ supported: z.literal(true) }),
});
const steeringResponseSchema = z.discriminatedUnion('outcome', [
  z.object({ outcome: z.literal('injected') }),
  z.object({ outcome: z.literal('promptRequired'), reason: z.literal('noRunningTurn') }),
]);

export function supportsAcpSteering(initializeMeta: unknown): boolean {
  return steeringCapabilitySchema.safeParse(initializeMeta).success;
}

export type AcpSteeringOptions = {
  preserveRuntimeOnTimeout?: boolean;
  onLateInjected?: () => Promise<void>;
  onLateNotInjected?: () => Promise<void>;
  observePrompt?: (prompt: ContentBlock[], generation: number) => ObservedAcpPrompt;
  lifecycleGeneration?: number;
};

export async function steerAcpPrompt(
  handle: AcpProcessHandle,
  prompt: ContentBlock[],
  options?: AcpSteeringOptions,
  observation?: AcpPromptObservation,
  assertCurrent?: () => void
): Promise<{ outcome: 'injected' | 'promptRequired' }> {
  if (!handle.supportsSteering) {
    throw new AcpSteeringNotSentError(
      'The agent adapter does not support steering. The message remains queued.'
    );
  }
  if (observation) {
    observation.assertCurrent();
    await observation.beforeSend();
  }
  try {
    observation?.assertCurrent();
    assertCurrent?.();
  } catch (error) {
    await observation?.unsent?.();
    throw error;
  }
  try {
    const result = await sendSteering(handle, prompt, options, observation);
    await observation?.steeringOutcome?.(result.outcome);
    return result;
  } catch (error) {
    await observation?.ambiguous();
    throw error;
  }
}

async function sendSteering(
  handle: AcpProcessHandle,
  prompt: ContentBlock[],
  options?: AcpSteeringOptions,
  observation?: AcpPromptObservation
) {
  const operation = handle.connection.extMethod('_session/steering', {
    sessionId: handle.acpSessionId,
    prompt,
    _meta: { steering: { idleBehavior: 'promptRequired' } },
  });
  let response: unknown;
  try {
    response = await withTimeout({
      promise: operation,
      timeoutMs: STEERING_TIMEOUT_MS,
      description: 'steering request',
      timeoutError: new AcpSteeringTimeoutError(),
    });
  } catch (error) {
    if (
      error instanceof AcpSteeringTimeoutError &&
      (observation || options?.onLateInjected || options?.onLateNotInjected)
    ) {
      void operation
        .then(async (late) => {
          const parsed = steeringResponseSchema.safeParse(late);
          if (parsed.success) {
            await observation?.steeringOutcome?.(parsed.data.outcome);
            if (parsed.data.outcome === 'injected') {
              await options?.onLateInjected?.();
            } else {
              await options?.onLateNotInjected?.();
            }
          }
        })
        .catch((error) => {
          logger.warn('Failed to recover late steering receipt', {
            sessionId: handle.acpSessionId,
            error,
          });
        });
    }
    throw error;
  }
  const parsed = steeringResponseSchema.safeParse(response);
  if (!parsed.success) {
    throw new Error('The agent adapter returned an invalid steering response.');
  }
  return { outcome: parsed.data.outcome };
}
