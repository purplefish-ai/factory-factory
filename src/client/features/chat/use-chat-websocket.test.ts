import { describe, expect, it } from 'vitest';
import {
  evaluateHydrationBatch,
  evaluateLoadSessionRetry,
  shouldScheduleConnectLoading,
} from './use-chat-websocket-hydration';

describe('chat hydration decisions', () => {
  it('schedules loading only for a session that has not hydrated', () => {
    expect(shouldScheduleConnectLoading(false)).toBe(true);
    expect(shouldScheduleConnectLoading(true)).toBe(false);
  });

  it.each([
    ['current', 'current', null, 'match'],
    ['stale', 'current', null, 'drop'],
    [undefined, 'current', null, 'drop'],
    ['late', null, 'late', 'match'],
    ['stale', null, 'late', 'drop'],
    [undefined, null, 'late', 'pass'],
    ['stale', null, null, 'drop'],
    [undefined, null, null, 'pass'],
  ] as const)(
    'batch %s with pending %s and exhausted %s yields %s',
    (loadRequestId, pending, exhausted, decision) => {
      expect(evaluateHydrationBatch({ loadRequestId }, pending, exhausted)).toBe(decision);
    }
  );

  it.each([
    [2, 'current', 3, 'retry'],
    [3, 'current', 1, 'stale'],
    [2, null, 1, 'stale'],
    [2, 'current', 4, 'exhausted'],
  ] as const)(
    'generation %i, request %s, retry %i yields %s',
    (currentLoadGeneration, currentLoadRequestId, retryAttempt, decision) => {
      expect(
        evaluateLoadSessionRetry({
          loadGeneration: 2,
          currentLoadGeneration,
          loadRequestId: 'current',
          currentLoadRequestId,
          retryAttempt,
          maxRetryAttempts: 3,
        })
      ).toBe(decision);
    }
  );
});
