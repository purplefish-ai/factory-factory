import { describe, expect, it } from 'vitest';
import { isProvenAtLeastAsFresh } from './subagent-freshness';
import type { SubagentSelection } from './types';

type Subagent = SubagentSelection['subagent'];

function subagent(overrides: Partial<Subagent> = {}): Subagent {
  return {
    id: 'child-1',
    name: 'Security review',
    status: 'running',
    createdAt: '2026-08-10T10:00:00.000Z',
    updatedAt: '2026-08-10T10:00:00.000Z',
    completedAt: null,
    latestActivity: null,
    resultPreview: null,
    ...overrides,
  };
}

const EARLIER = '2026-08-10T10:00:00.000Z';
const LATER = '2026-08-10T10:05:00.000Z';

describe('isProvenAtLeastAsFresh', () => {
  it('orders summaries by valid observation time before generation', () => {
    expect(
      isProvenAtLeastAsFresh(
        subagent({ updatedAt: EARLIER, generation: 3 }),
        subagent({ updatedAt: LATER, generation: 1 }),
        false
      )
    ).toBe(true);
    expect(
      isProvenAtLeastAsFresh(
        subagent({ updatedAt: LATER, generation: 1 }),
        subagent({ updatedAt: EARLIER, generation: 3 }),
        true
      )
    ).toBe(false);
  });

  it('accepts an equal timestamp unless it would reopen a terminal child', () => {
    expect(isProvenAtLeastAsFresh(subagent(), subagent({ name: 'Renamed' }), false)).toBe(true);
    expect(
      isProvenAtLeastAsFresh(
        subagent({ status: 'completed', generation: 1 }),
        subagent({ status: 'running', generation: 1 }),
        true
      )
    ).toBe(false);
  });

  it('never proves freshness from an invalid timestamp', () => {
    expect(isProvenAtLeastAsFresh(subagent(), subagent({ updatedAt: 'not a time' }), true)).toBe(
      false
    );
    expect(isProvenAtLeastAsFresh(subagent({ updatedAt: 'not a time' }), subagent(), true)).toBe(
      false
    );
  });

  it('reopens a terminal child only for a newer generation from a provider that reports them', () => {
    const completed = subagent({ status: 'completed', updatedAt: EARLIER });
    expect(
      isProvenAtLeastAsFresh(completed, subagent({ status: 'running', updatedAt: LATER }), true)
    ).toBe(false);
    expect(
      isProvenAtLeastAsFresh(
        { ...completed, generation: 1 },
        subagent({ status: 'running', updatedAt: EARLIER, generation: 2 }),
        false
      )
    ).toBe(true);
  });

  it('falls back to generations, then to a post-mount fetch, when a timestamp is missing', () => {
    const stored = subagent({ updatedAt: null, generation: 1 });
    expect(
      isProvenAtLeastAsFresh(stored, subagent({ updatedAt: null, generation: 2 }), false)
    ).toBe(true);
    expect(
      isProvenAtLeastAsFresh(stored, subagent({ updatedAt: LATER, generation: 1 }), false)
    ).toBe(false);
    expect(
      isProvenAtLeastAsFresh(stored, subagent({ updatedAt: LATER, generation: 1 }), true)
    ).toBe(true);
  });

  it('accepts the same native child working again after completion', () => {
    const completed = subagent({ status: 'completed' });
    const running = subagent({ nativeLifecycle: true, status: 'running', updatedAt: LATER });
    expect(isProvenAtLeastAsFresh(completed, running, true)).toBe(true);
    expect(isProvenAtLeastAsFresh(completed, { ...running, updatedAt: null }, true)).toBe(false);
  });
});
