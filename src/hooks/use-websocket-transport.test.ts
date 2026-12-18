import { afterEach, describe, expect, it, vi } from 'vitest';
import { getReconnectDelay } from '@/lib/websocket-config';

describe('getReconnectDelay', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('backs off from half a second and caps foreground retries at five seconds including jitter', () => {
    const random = vi.spyOn(Math, 'random');
    const attempts = [0, 1, 2, 3, 4, 100, 10_000];
    random.mockReturnValue(0);
    expect(attempts.map((attempt) => getReconnectDelay(attempt))).toEqual([
      500, 1000, 2000, 4000, 4000, 4000, 4000,
    ]);
    random.mockReturnValue(1);
    expect(attempts.map((attempt) => getReconnectDelay(attempt))).toEqual([
      625, 1250, 2500, 5000, 5000, 5000, 5000,
    ]);
  });

  it('keeps the slower backoff while hidden', () => {
    vi.spyOn(Math, 'random').mockReturnValue(0);
    expect([0, 1, 2, 3, 4, 5].map((attempt) => getReconnectDelay(attempt, true))).toEqual([
      1000, 2000, 4000, 8000, 10_000, 10_000,
    ]);
  });
});
