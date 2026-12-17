import { describe, expect, it } from 'vitest';
import { getReconnectDelay } from '@/lib/websocket-config';

// =============================================================================
// WebSocket Config Tests
// =============================================================================

describe('getReconnectDelay', () => {
  it('should return base delay plus jitter for first attempt', () => {
    // With jitter, delay should be between 1000 and 1250ms
    const delay = getReconnectDelay(0);
    expect(delay).toBeGreaterThanOrEqual(1000);
    expect(delay).toBeLessThanOrEqual(1250);
  });

  it('should double delay for each subsequent attempt', () => {
    // Test without jitter by checking minimum values
    // attempt 0: ~1000ms
    // attempt 1: ~2000ms
    // attempt 2: ~4000ms
    // attempt 3: ~8000ms

    const delay0 = getReconnectDelay(0);
    const delay1 = getReconnectDelay(1);
    const delay2 = getReconnectDelay(2);

    // With jitter, we can only check approximate ranges
    expect(delay0).toBeLessThan(1300); // max 1000 * 1.25
    expect(delay1).toBeGreaterThan(1500); // min ~2000
    expect(delay2).toBeGreaterThan(3500); // min ~4000
  });

  it('should cap delay at 10 seconds', () => {
    // After several attempts, delay should be capped
    const delay = getReconnectDelay(10);
    // Maximum is 10000ms + 25% jitter = 12500ms
    expect(delay).toBeLessThanOrEqual(12_500);
    expect(delay).toBeGreaterThanOrEqual(10_000);
  });

  it('should add jitter to prevent thundering herd', () => {
    // Multiple calls should return slightly different values due to jitter
    const delays = new Set<number>();
    for (let i = 0; i < 10; i++) {
      delays.add(getReconnectDelay(0));
    }
    // With 25% jitter on 1000ms, we should see some variation
    // (though there's a tiny chance of collision)
    expect(delays.size).toBeGreaterThan(1);
  });

  it('should handle very large attempt numbers gracefully', () => {
    // The transport never stops retrying, so the attempt count only grows.
    for (const attempt of [100, 10_000]) {
      const delay = getReconnectDelay(attempt);
      expect(delay).toBeLessThanOrEqual(12_500);
      expect(delay).toBeGreaterThanOrEqual(10_000);
    }
  });
});
