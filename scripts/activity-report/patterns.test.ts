import { describe, expect, it } from 'vitest';
import { clusterPrompts, jaccard, recurringSequences, shingles } from './patterns';
import { buildBlocks, localDay, startOfLocalDay } from './time';

describe('clusterPrompts', () => {
  it('groups near-duplicate prompts and counts workspaces', () => {
    const samples = [
      'please commit and push the changes now',
      'Please commit and push the changes now!',
      'please commit and push the changes now, thanks',
      'refactor the settings page layout completely',
    ].map((text, index) => ({ text, workspaceId: `w${index % 2}`, at: index }));
    const clusters = clusterPrompts(samples, { threshold: 0.5, minCount: 2, limit: 5 });
    expect(clusters).toHaveLength(1);
    expect(clusters[0]).toMatchObject({ count: 3, workspaces: 2 });
  });

  it('ignores empty prompts and honors a zero threshold', () => {
    expect(shingles([])).toEqual(new Set());
    const clusters = clusterPrompts(
      [
        { text: '!!!', workspaceId: 'a', at: 0 },
        { text: 'alpha beta gamma', workspaceId: 'a', at: 1 },
        { text: 'delta epsilon zeta', workspaceId: 'b', at: 2 },
      ],
      { threshold: 0, minCount: 2, limit: 5 }
    );
    expect(clusters).toHaveLength(1);
    expect(clusters[0]?.count).toBe(2);
  });

  it('measures Jaccard on shingles', () => {
    expect(jaccard(shingles(['a', 'b', 'c']), shingles(['a', 'b', 'c']))).toBe(1);
    expect(jaccard(shingles(['a', 'b', 'c']), shingles(['x', 'y', 'z']))).toBe(0);
  });
});

describe('recurringSequences', () => {
  it('counts each sequence once per turn', () => {
    const turns = [
      {
        workspaceId: 'a',
        signatures: ['git add', 'git commit', 'git push', 'git add', 'git commit'],
      },
      { workspaceId: 'b', signatures: ['git add', 'git commit'] },
    ];
    const result = recurringSequences(turns, { minCount: 2, limit: 5 });
    const top = result.find((stat) => stat.sequence.join() === 'git add,git commit');
    expect(top).toMatchObject({ count: 2, workspaces: 2 });
  });
});

describe('time', () => {
  it('groups prompts into blocks with a tail', () => {
    const minute = 60_000;
    const blocks = buildBlocks([0, 10 * minute, 100 * minute], 30, 5);
    expect(blocks.map((b) => b.minutes)).toEqual([15, 5]);
  });

  it('rejects impossible dates', () => {
    expect(() => startOfLocalDay('2026-02-30', 'UTC')).toThrow();
  });

  it('resolves local midnight in a time zone', () => {
    const start = startOfLocalDay('2026-12-10', 'America/Los_Angeles');
    expect(new Date(start).toISOString()).toBe('2026-12-10T08:00:00.000Z');
    expect(localDay(start, 'America/Los_Angeles')).toBe('2026-12-10');
    expect(new Date(startOfLocalDay('2026-07-01', 'America/Los_Angeles')).toISOString()).toBe(
      '2026-07-01T07:00:00.000Z'
    );
  });
});
