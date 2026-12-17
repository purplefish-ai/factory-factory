import type { PromptHandoff } from './pending-submissions';

/** A successful storage transaction for tests of composer and settings behavior. */
export function testHandoff(sessionId: string | null): { current: PromptHandoff | undefined } {
  return {
    current: sessionId
      ? {
          sessionId,
          generation: 'generation',
          save: async () => undefined,
          refresh: async () => undefined,
        }
      : undefined,
  };
}
