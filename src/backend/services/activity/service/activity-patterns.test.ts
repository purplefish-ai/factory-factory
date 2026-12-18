import { describe, expect, it } from 'vitest';
import {
  clusterPrompts,
  findPatterns,
  jaccard,
  normalizeWords,
  type PatternPrompt,
  type PatternTurn,
  PROMPT_SIMILARITY_THRESHOLD,
  scoreOf,
  shingles,
} from './activity-patterns';

const MIN = 60_000;
const T0 = Date.parse('2026-12-10T09:00:00Z');

let counter = 0;
function makePrompt(text: string, minute: number, workspaceId = 'w1', id?: string): PatternPrompt {
  counter += 1;
  return { id: id ?? `p${counter}`, workspaceId, createdAt: T0 + minute * MIN, text };
}

function turn(overrides: Partial<PatternTurn> & { startedAt: number }): PatternTurn {
  counter += 1;
  return {
    id: `t${counter}`,
    workspaceId: 'w1',
    endedAt: overrides.startedAt + 5 * MIN,
    outcome: 'COMPLETED',
    promptIds: [],
    commandSigs: [],
    interventions: [],
    ...overrides,
  };
}

describe('prompt similarity', () => {
  it('normalizes case, digits and punctuation', () => {
    expect(normalizeWords('Commit, and PUSH PR #123!')).toEqual([
      'commit',
      'and',
      'push',
      'pr',
      '0',
    ]);
  });

  it('uses word pairs, or the single word', () => {
    expect(shingles(['a', 'b', 'c'])).toEqual(['a b', 'b c']);
    expect(shingles(['yes'])).toEqual(['yes']);
    expect(shingles([])).toEqual([]);
  });

  it('computes Jaccard similarity', () => {
    expect(jaccard(new Set(['a', 'b']), new Set(['b', 'c']))).toBeCloseTo(1 / 3);
    expect(jaccard(new Set(), new Set(['a']))).toBe(0);
  });
});

describe('clusterPrompts', () => {
  const near = [
    'please commit the changes and push the branch then open a pull request',
    'Please commit the changes and push the branch, then open a pull request!',
    'please commit the changes and push the branch then open a PR',
  ];

  it('groups near-duplicates and leaves unrelated prompts alone', () => {
    const prompts = [
      ...near.map((text, index) => makePrompt(text, index)),
      makePrompt('why is the sidebar flickering when I resize the window', 10),
    ];
    const clusters = clusterPrompts(prompts);
    expect(clusters.map((cluster) => cluster.length).sort()).toEqual([1, 3]);
  });

  it('is deterministic whatever the input order', () => {
    const prompts = [
      ...near.map((text, index) => makePrompt(text, index, 'w1', `a${index}`)),
      makePrompt('run the full test suite and report failures', 5, 'w2', 'b0'),
      makePrompt('run the full test suite and report any failures', 6, 'w2', 'b1'),
    ];
    const forward = clusterPrompts(prompts).map((cluster) => cluster.map((member) => member.id));
    const backward = clusterPrompts([...prompts].reverse()).map((cluster) =>
      cluster.map((member) => member.id)
    );
    expect(backward).toEqual(forward);
  });

  it('honours the similarity threshold', () => {
    // Four of five word pairs shared: 4 / 6 is above 0.6; three of six: below.
    const base = 'one two three four five six';
    const close = 'one two three four five seven';
    const far = 'one two three nine ten eleven';
    expect(PROMPT_SIMILARITY_THRESHOLD).toBe(0.6);
    expect(clusterPrompts([makePrompt(base, 0), makePrompt(close, 1)])).toHaveLength(1);
    expect(clusterPrompts([makePrompt(base, 0), makePrompt(far, 1)])).toHaveLength(2);
  });

  it('ignores prompts with no words', () => {
    expect(clusterPrompts([makePrompt('   ', 0), makePrompt('!!!', 1)])).toEqual([]);
  });
});

describe('cost at the cap', () => {
  it('clusters 2000 distinct long prompts quickly', () => {
    // A seeded generator keeps the prompts the same on every run.
    let state = 2_463_534_242;
    const next = () => {
      // xorshift32
      state ^= state << 13;
      state ^= state >>> 17;
      state ^= state << 5;
      return state >>> 0;
    };
    const vocabulary = Array.from(
      { length: 400 },
      (_, index) =>
        `w${String.fromCharCode(97 + (index % 20))}${String.fromCharCode(97 + Math.floor(index / 20))}x`
    );
    const prompts = Array.from({ length: 2000 }, (_, index) =>
      makePrompt(
        Array.from({ length: 170 }, () => vocabulary[next() % vocabulary.length]).join(' '),
        index
      )
    );
    const started = performance.now();
    const clusters = clusterPrompts(prompts);
    expect(performance.now() - started).toBeLessThan(1500);
    expect(clusters).toHaveLength(2000);
  });

  it('finds sequences in 2000 long turns without storing every candidate', () => {
    const turns = Array.from({ length: 2000 }, (_, index) =>
      turn({
        startedAt: T0 + index * MIN,
        commandSigs: Array.from({ length: 200 }, (_, sig) => `cmd-${index}-${sig}`),
      })
    );
    const started = performance.now();
    expect(findPatterns({ prompts: [], turns, minOccurrences: 3, limit: 10 })).toEqual([]);
    expect(performance.now() - started).toBeLessThan(1500);
  });
});

describe('findPatterns', () => {
  it('attaches cost to a prompt cluster and returns ids, not full texts', () => {
    const text = 'commit and push the branch then open the pull request';
    const prompts = [
      makePrompt(text, 0, 'w1', 'p-a'),
      makePrompt(text, 10, 'w2', 'p-b'),
      makePrompt(text, 50, 'w3', 'p-c'),
    ];
    const turns = [
      turn({ startedAt: T0, promptIds: ['p-a'], outcome: 'FAILED' }),
      turn({
        startedAt: T0 + 10 * MIN,
        workspaceId: 'w2',
        promptIds: ['p-b'],
        outcome: 'INTERRUPTED',
        interventions: [{ kind: 'APPROVAL', sig: 'git push' }],
      }),
      turn({ startedAt: T0 + 50 * MIN, workspaceId: 'w3', promptIds: ['p-c'] }),
    ];
    const [cluster] = findPatterns({ prompts, turns, minOccurrences: 3, limit: 10 });
    expect(cluster).toMatchObject({
      kind: 'PROMPT_CLUSTER',
      cost: {
        occurrences: 3,
        workspaces: 3,
        turns: 3,
        // 10 min to the next prompt in w1? No: each workspace holds one prompt, so 5 min each.
        estimatedMinutes: 15,
        interventions: 1,
        failedOrInterruptedTurns: 2,
      },
    });
    expect(cluster?.cost.score).toBe(15 + 5 + 10 + 3);
    expect(cluster?.examples.map((example) => example.promptId)).toEqual(['p-a', 'p-b', 'p-c']);
    expect(cluster).not.toHaveProperty('text');
    expect(cluster?.label.length).toBeLessThanOrEqual(121);
  });

  it('caps the gap to the next prompt in the same workspace at 30 minutes', () => {
    const text = 'check the deployment status and tell me what changed';
    const prompts = [makePrompt(text, 0), makePrompt(text, 10), makePrompt(text, 300)];
    const [cluster] = findPatterns({ prompts, turns: [], minOccurrences: 3, limit: 10 });
    expect(cluster?.cost.estimatedMinutes).toBe(10 + 30 + 5);
  });

  it('drops clusters below the minimum occurrences', () => {
    const text = 'rebase onto main and resolve conflicts carefully';
    expect(
      findPatterns({
        prompts: [makePrompt(text, 0), makePrompt(text, 1)],
        turns: [],
        minOccurrences: 3,
        limit: 5,
      })
    ).toEqual([]);
  });

  it('finds recurring command sequences once per turn and keeps only maximal runs', () => {
    const sigs = ['git status', 'pnpm check', 'git commit', 'git push'];
    const turns = [0, 1, 2].map((index) =>
      turn({ startedAt: T0 + index * 60 * MIN, workspaceId: `w${index}`, commandSigs: sigs })
    );
    const found = findPatterns({ prompts: [], turns, minOccurrences: 3, limit: 10 });
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({
      kind: 'COMMAND_SEQUENCE',
      label: 'git status → pnpm check → git commit → git push',
      cost: { occurrences: 3, workspaces: 3, turns: 3, estimatedMinutes: 15 },
    });
  });

  it('does not treat one command repeated as a sequence', () => {
    const turns = [0, 1, 2].map((index) =>
      turn({ startedAt: T0 + index * MIN, commandSigs: ['ls', 'ls', 'ls'] })
    );
    expect(findPatterns({ prompts: [], turns, minOccurrences: 3, limit: 10 })).toEqual([]);
  });

  it('counts repeated interventions', () => {
    const turns = [0, 1, 2, 3].map((index) =>
      turn({
        startedAt: T0 + index * MIN,
        workspaceId: index < 2 ? 'w1' : 'w2',
        interventions: [{ kind: 'APPROVAL', sig: 'pnpm test' }],
        outcome: index === 3 ? 'TIMED_OUT' : 'COMPLETED',
      })
    );
    const [found] = findPatterns({ prompts: [], turns, minOccurrences: 3, limit: 10 });
    expect(found).toMatchObject({
      kind: 'INTERVENTION',
      label: 'APPROVAL pnpm test',
      cost: { occurrences: 4, workspaces: 2, interventions: 4, failedOrInterruptedTurns: 1 },
    });
  });

  it('ranks by cost, then occurrences, then key, and applies the limit', () => {
    const cheap = 'summarise the open issues and list their owners';
    const costly = 'investigate the flaky test failure and propose a fix';
    const prompts = [
      ...[0, 1, 2].map((index) => makePrompt(cheap, index * 100, `c${index}`)),
      ...[0, 1, 2, 3].map((index) => makePrompt(costly, index * 100 + 7, `d${index}`)),
    ];
    const turns = [
      turn({ startedAt: T0, commandSigs: ['a', 'b'] }),
      turn({ startedAt: T0 + MIN, commandSigs: ['a', 'b'] }),
      turn({ startedAt: T0 + 2 * MIN, commandSigs: ['a', 'b'] }),
    ];
    const all = findPatterns({ prompts, turns, minOccurrences: 3, limit: 10 });
    const scores = all.map((pattern) => pattern.cost.score);
    expect(scores).toEqual([...scores].sort((a, b) => b - a));
    expect(all[0]?.label).toContain('investigate');
    expect(findPatterns({ prompts, turns, minOccurrences: 3, limit: 1 })).toEqual([all[0]]);
    expect(
      findPatterns({
        prompts: [...prompts].reverse(),
        turns: [...turns].reverse(),
        minOccurrences: 3,
        limit: 10,
      })
    ).toEqual(all);
  });

  it('breaks equal scores by occurrences, then key, whatever the input order', () => {
    // Two sequences, each in three turns with the same cost: ordered by key.
    const turns = ['x', 'y'].flatMap((name) =>
      [0, 1, 2].map((index) =>
        turn({ startedAt: T0 + index * 60 * MIN, commandSigs: [`${name}1`, `${name}2`] })
      )
    );
    const forward = findPatterns({ prompts: [], turns, minOccurrences: 3, limit: 10 });
    expect(forward).toHaveLength(2);
    expect(forward[0]?.cost.score).toBe(forward[1]?.cost.score);
    expect((forward[0]?.key ?? '') < (forward[1]?.key ?? '')).toBe(true);
    expect(
      findPatterns({ prompts: [], turns: [...turns].reverse(), minOccurrences: 3, limit: 10 })
    ).toEqual(forward);
  });

  it('does not drop a run only because its text is inside a longer run', () => {
    const turns = [0, 1, 2].map((index) =>
      turn({ startedAt: T0 + index * 60 * MIN, commandSigs: ['xfoo', 'bar', 'baz'] })
    );
    turns.push(
      ...[3, 4, 5].map((index) =>
        turn({ startedAt: T0 + index * 60 * MIN, commandSigs: ['foo', 'bar'] })
      )
    );
    const labels = findPatterns({ prompts: [], turns, minOccurrences: 3, limit: 10 }).map(
      (pattern) => pattern.label
    );
    expect(labels).toContain('foo → bar');
    expect(labels).toContain('xfoo → bar → baz');
  });

  it('weights interventions and failures above plain minutes', () => {
    const base = { occurrences: 3, workspaces: 1, turns: 3, estimatedMinutes: 10 };
    expect(scoreOf({ ...base, interventions: 0, failedOrInterruptedTurns: 0 })).toBe(13);
    expect(scoreOf({ ...base, interventions: 2, failedOrInterruptedTurns: 1 })).toBe(28);
  });
});
