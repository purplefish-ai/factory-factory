import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { z } from 'zod';
import {
  appendSamples,
  balanceTests,
  createHistorySnapshot,
  estimateDurations,
  historyDigest,
  MAX_DURATION_SAMPLES,
  normalizeShardSpeeds,
  parseHistory,
  validateReports,
} from '../.github/coverage-merge/timings';

const ids = ['isolated:a', 'isolated:b', 'frontend:c', 'shared:d', 'isolated:new'];
const history = { 'isolated:a': [100], 'isolated:b': [90], 'frontend:c': [30], 'shared:d': [20] };

function reports(count = 2, digest = historyDigest(undefined)) {
  const assignments = balanceTests(ids, history, count);
  return assignments.map((assigned, index) => ({
    version: 2,
    shard: index + 1,
    count,
    history: digest,
    all: ids,
    assigned,
    passed: true,
    tests: assigned.map((id) => ({
      id,
      duration: history[id as keyof typeof history]?.[0] ?? 50,
    })),
  }));
}

describe('coverage shard assignment', () => {
  it('balances measured durations and assigns every file exactly once', () => {
    const samples = { a: [90], b: [80], c: [20], d: [10] };
    expect(balanceTests(['a', 'b', 'c', 'd'], samples, 2)).toEqual([
      ['a', 'd'],
      ['b', 'c'],
    ]);
    const three = balanceTests(ids, history, 3);
    expect(three).toHaveLength(3);
    expect(three.flat().sort()).toEqual([...ids].sort());
  });

  it('starts a long file at once when an earlier project would delay it', () => {
    // Project `a` runs before `b` on two workers.
    const samples: Record<string, number[]> = { 'b:long': [100] };
    for (let index = 0; index < 8; index++) {
      samples[`a:${index}`] = [25];
    }
    const withLong = (shards: string[][]) => shards.find((shard) => shard.includes('b:long'));
    // Equal totals (150/150) put two `a` files beside b:long, which then runs
    // from 25 to 125 while the other shard ends at 75.
    expect(withLong(balanceTests(Object.keys(samples), samples, 2))).toEqual([
      'a:4',
      'a:6',
      'b:long',
    ]);
    // Simulating the shard's two workers leaves one free for b:long at 0,
    // and both shards end at 100.
    const schedule = { group: 0, workers: 2, overheadMs: 0 };
    const shards = balanceTests(Object.keys(samples), samples, 2, { a: schedule, b: schedule });
    expect(withLong(shards)).toEqual(['a:6', 'b:long']);
  });

  it('is deterministic across discovery order with missing/new-file durations', () => {
    expect(balanceTests(ids, history, 3)).toEqual(balanceTests([...ids].reverse(), history, 3));
    expect(balanceTests(ids, {}, 2)).toEqual(balanceTests([...ids].reverse(), {}, 2));
    expect(balanceTests(ids, history, 2).flat().sort()).toEqual([...ids].sort());
  });

  it('estimates files by their median sample, and new files by the project median', () => {
    const estimates = estimateDurations(['p:a', 'p:b', 'p:c', 'p:d', 'p:new', 'q:new'], {
      'p:a': [10, 500, 12],
      'p:b': [10, 30],
      'p:c': [20],
      'p:d': [40],
    });
    expect(Object.fromEntries(estimates)).toEqual({
      'p:a': 12,
      'p:b': 20,
      'p:c': 20,
      'p:d': 40,
      'p:new': 20,
      'q:new': 1000,
    });
  });

  it('rejects duplicate discovered tests and invalid shard counts', () => {
    expect(() => balanceTests(['a', 'a'], {}, 2)).toThrow(/duplicate/i);
    expect(() => balanceTests(['a'], {}, 0)).toThrow(/shard count/i);
  });
});

describe('duration history', () => {
  it('round trips snapshots through the shared history schema', () => {
    const samples = { 'p:test.ts': [12.5, 13] };
    expect(parseHistory(JSON.stringify(createHistorySnapshot(samples)))).toEqual(samples);
  });

  it('reads a previous single-duration snapshot as one sample per file', () => {
    expect(parseHistory('{"version":1,"durations":{"a":12.5}}')).toEqual({ a: [12.5] });
  });

  it('keeps the most recent samples of files still discovered', () => {
    const previous = { kept: [1, 2, 3, 4, 5], gone: [7] };
    expect(appendSamples(previous, { kept: 6, added: 8 })).toEqual({
      kept: [2, 3, 4, 5, 6],
      added: [8],
    });
    expect(MAX_DURATION_SAMPLES).toBe(5);
  });

  it.each([
    '{}',
    '{',
    '{"version":1,"durations":{"a":-1}}',
    '{"version":1,"durations":{"a":"2"}}',
    '{"version":1,"durations":{"a":1e999}}',
    '{"version":2,"samples":{"a":[]}}',
    '{"version":2,"samples":{"a":[1,2,3,4,5,6]}}',
    '{"version":2,"samples":{"a":[-1]}}',
    '{"version":3,"samples":{"a":[1]}}',
  ])('falls back on invalid history %s', (raw) => {
    expect(parseHistory(raw)).toEqual({});
  });

  it('identifies the exact snapshot bytes, or their absence', () => {
    expect(historyDigest(undefined)).toBe('none');
    expect(historyDigest('{}')).toMatch(/^[0-9a-f]{64}$/);
    expect(historyDigest('{}')).not.toBe(historyDigest('{ }'));
  });

  it('removes each shard runner speed relative to the run', () => {
    const previous: Record<string, number[]> = {};
    const fast: Record<string, number> = {};
    const slow: Record<string, number> = {};
    for (let index = 0; index < 20; index++) {
      previous[`fast:${index}`] = [1000];
      previous[`slow:${index}`] = [1000];
      fast[`fast:${index}`] = 500;
      slow[`slow:${index}`] = 2000;
    }
    // Too few files with history to measure: speed 1, durations unchanged.
    const unknown = { 'new:a': 300, 'new:b': 700 };
    const { durations, speeds } = normalizeShardSpeeds([fast, slow, unknown], previous);
    expect(speeds).toEqual([0.5, 2, 1]);
    expect(durations['fast:0']).toBe(1000);
    expect(durations['slow:0']).toBe(1000);
    expect(durations['new:a']).toBe(300);
    // A run slower everywhere keeps its scale.
    const slower = normalizeShardSpeeds([slow, slow], previous);
    expect(slower.speeds).toEqual([1, 1]);
    expect(slower.durations['slow:0']).toBe(2000);
  });
});

describe('coverage report completeness', () => {
  it('merges complete unique successful measurements from every shard', () => {
    for (const count of [1, 2, 3]) {
      const { durations, history: digest } = validateReports(reports(count), count);
      expect(Object.keys(durations).sort()).toEqual([...ids].sort());
      expect(digest).toBe('none');
    }
  });

  it('rejects a missing, duplicate or out-of-range shard', () => {
    const input = reports(3);
    expect(() => validateReports(input.slice(0, 2), 3)).toThrow();
    expect(() => validateReports(input, 2)).toThrow();
    expect(() => validateReports([input[0], input[0], input[1]], 3)).toThrow();
    const relabelled = reports(3);
    for (const report of relabelled) {
      report.count = 2;
    }
    expect(() => validateReports(relabelled, 3)).toThrow();
    const outOfRange = reports(2);
    if (outOfRange[1]) {
      outOfRange[1].shard = 3;
    }
    expect(() => validateReports(outOfRange, 2)).toThrow();
  });

  it('rejects shards planned from different history snapshots', () => {
    const input = reports(2);
    if (input[1]) {
      input[1].history = historyDigest('{}');
    }
    expect(() => validateReports(input, 2)).toThrow(/different duration history/);
  });

  it('rejects missing, extra and duplicate test results', () => {
    for (const mutate of [
      (tests: { id: string; duration: number }[]) => tests.slice(1),
      (tests: { id: string; duration: number }[]) => [...tests, { id: 'extra', duration: 1 }],
      (tests: { id: string; duration: number }[]) => tests.flatMap((test) => [test, test]),
    ]) {
      const input = reports();
      if (input[0]) {
        input[0].tests = mutate(input[0].tests);
      }
      expect(() => validateReports(input, 2)).toThrow();
    }
  });

  it('rejects divergent discovery, duplicate assignment and failed runs', () => {
    const divergent = reports(3);
    if (divergent[2]) {
      divergent[2].all = ids.slice(1);
    }
    expect(() => validateReports(divergent, 3)).toThrow();
    const duplicate = reports();
    duplicate[1]?.assigned.push(duplicate[0]?.assigned[0] ?? '');
    expect(() => validateReports(duplicate, 2)).toThrow();
    const failed = z.array(z.record(z.string(), z.unknown())).parse(reports());
    if (failed[1]) {
      failed[1].passed = false;
    }
    expect(() => validateReports(failed, 2)).toThrow();
  });

  it('rejects malformed timing reports', () => {
    const input = reports();
    if (input[0]) {
      input[0].tests = [{ id: 'bad', duration: -1 }];
    }
    expect(() => validateReports(input, 2)).toThrow();
  });
});

describe('merge gate history update', () => {
  function gate(raw: string | undefined, planned: string) {
    const directory = mkdtempSync(join(tmpdir(), 'ff-coverage-history-'));
    try {
      mkdirSync(join(directory, '.vitest/results'), { recursive: true });
      for (const report of reports(2, planned)) {
        writeFileSync(
          join(directory, `.vitest/results/timings-${report.shard}.json`),
          JSON.stringify(report)
        );
      }
      if (raw !== undefined) {
        writeFileSync(join(directory, '.vitest/timings-history.json'), raw);
      }
      const script = join(import.meta.dirname, '../.github/coverage-merge/validate-reports.mjs');
      const result = spawnSync(process.execPath, [script, '2'], { cwd: directory });
      return {
        status: result.status,
        history: () =>
          parseHistory(readFileSync(join(directory, '.vitest/timings-history.json'), 'utf8')),
        directory,
      };
    } catch (error) {
      rmSync(directory, { recursive: true, force: true });
      throw error;
    }
  }

  it('appends this run to the snapshot every shard planned from', () => {
    const raw = JSON.stringify({ version: 1, durations: { 'isolated:a': 80, 'isolated:gone': 5 } });
    const run = gate(raw, historyDigest(raw));
    try {
      expect(run.status).toBe(0);
      const updated = run.history();
      expect(updated['isolated:a']).toEqual([80, 100]);
      expect(updated['isolated:new']).toEqual([50]);
      expect(updated['isolated:gone']).toBeUndefined();
    } finally {
      rmSync(run.directory, { recursive: true, force: true });
    }
  });

  it('records this run alone when the planned snapshot is unavailable', () => {
    const raw = JSON.stringify({ version: 1, durations: { 'isolated:a': 80 } });
    const run = gate(undefined, historyDigest(raw));
    try {
      expect(run.status).toBe(0);
      expect(run.history()['isolated:a']).toEqual([100]);
    } finally {
      rmSync(run.directory, { recursive: true, force: true });
    }
  });

  it('rejects a missing shard report', () => {
    const run = gate(undefined, 'none');
    try {
      rmSync(join(run.directory, '.vitest/results/timings-2.json'));
      writeFileSync(join(run.directory, '.vitest/results/timings-3.json'), '{}');
      const script = join(import.meta.dirname, '../.github/coverage-merge/validate-reports.mjs');
      expect(spawnSync(process.execPath, [script, '2'], { cwd: run.directory }).status).not.toBe(0);
    } finally {
      rmSync(run.directory, { recursive: true, force: true });
    }
  });
});

describe('minimal coverage toolchain', () => {
  it('uses exactly the application Vitest and coverage versions', () => {
    const root = z
      .object({ devDependencies: z.record(z.string(), z.string()), packageManager: z.string() })
      .parse(JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')));
    const merge = z
      .object({ dependencies: z.record(z.string(), z.string()), packageManager: z.string() })
      .parse(
        JSON.parse(
          readFileSync(new URL('../.github/coverage-merge/package.json', import.meta.url), 'utf8')
        )
      );
    for (const name of ['vitest', '@vitest/coverage-v8']) {
      expect(merge.dependencies[name]).toBe(root.devDependencies[name]);
      expect(merge.dependencies[name]).toMatch(/^\d+\.\d+\.\d+$/);
    }
    expect(merge.packageManager).toBe(root.packageManager);
    const policy = z.object({
      minimumReleaseAge: z.literal(4320),
      minimumReleaseAgeStrict: z.literal(true),
      minimumReleaseAgeIgnoreMissingTime: z.literal(false),
      trustPolicy: z.literal('no-downgrade'),
    });
    const coveragePolicy = policy.extend({
      minimumReleaseAgeExclude: z.never().optional(),
      trustPolicyExclude: z.never().optional(),
    });
    expect(
      coveragePolicy.parse(
        parse(readFileSync('.github/coverage-merge/pnpm-workspace.yaml', 'utf8'))
      )
    ).toEqual(policy.parse(parse(readFileSync('pnpm-workspace.yaml', 'utf8'))));
  });
});

describe('coverage workflow safeguards', () => {
  const step = z.object({
    name: z.string().optional(),
    id: z.string().optional(),
    if: z.string().optional(),
    run: z.string().optional(),
    with: z.record(z.string(), z.unknown()).optional(),
  });
  const workflow = z
    .object({
      jobs: z.record(
        z.string(),
        z.object({
          name: z.string().optional(),
          env: z.record(z.string(), z.string()).optional(),
          outputs: z.record(z.string(), z.string()).optional(),
          strategy: z.unknown().optional(),
          steps: z.array(step).optional(),
        })
      ),
    })
    .parse(parse(readFileSync('.github/workflows/ci.yml', 'utf8')));
  const count = Number(workflow.jobs.test?.env?.TEST_SHARDS);

  it('runs one shard per matrix entry and merges exactly that many', () => {
    const shards = workflow.jobs['test-shards'];
    expect(count).toBeGreaterThan(1);
    const strategy = z
      .object({ matrix: z.object({ shard: z.array(z.number()) }) })
      .parse(shards?.strategy);
    expect(strategy.matrix.shard).toEqual(Array.from({ length: count }, (_, index) => index + 1));
    expect(shards?.name).toBe('Test shard (${{ matrix.shard }}/${{ strategy.job-total }})');
    expect(shards?.steps?.find((entry) => entry.name === 'Run tests with coverage')?.run).toBe(
      'pnpm test --config vitest.shard.config.ts --coverage --shard=${{ matrix.shard }}/${{ strategy.job-total }}'
    );
    expect(
      workflow.jobs.test?.steps?.find(
        (entry) => entry.name === 'Require complete and unique test results'
      )?.run
    ).toBe('node .github/coverage-merge/validate-reports.mjs "$TEST_SHARDS"');
  });

  it('uses one immutable history lookup for every shard and rejects a different restore', () => {
    const selection = workflow.jobs.changes;
    expect(selection?.outputs?.timings).toBe('${{ steps.timings.outputs.cache-matched-key }}');
    const lookup = selection?.steps?.find((entry) => entry.id === 'timings');
    expect(lookup?.with?.['lookup-only']).toBe(true);
    const shards = workflow.jobs['test-shards'];
    const restore = shards?.steps?.find((entry) => entry.id === 'shard-timings');
    expect(restore?.with?.key).toBe('${{ needs.changes.outputs.timings }}');
    expect(restore?.with?.['restore-keys']).toBeUndefined();
    expect(restore?.with?.['fail-on-cache-miss']).toBe(true);
    const exact = shards?.steps?.find(
      (entry) => entry.name === 'Require exact test duration snapshot'
    );
    expect(exact?.if).toBe(
      "needs.changes.outputs.timings != '' && steps.shard-timings.outputs.cache-matched-key != needs.changes.outputs.timings"
    );
    expect(exact?.run).toBe('exit 1');
  });

  it('appends to the planned snapshot and saves under the lookup prefix', () => {
    const lookup = workflow.jobs.changes?.steps?.find((entry) => entry.id === 'timings');
    const steps = workflow.jobs.test?.steps ?? [];
    const names = steps.map((entry) => entry.name);
    const restore = steps.find((entry) => entry.name === 'Restore planned test duration snapshot');
    expect(restore?.with?.key).toBe('${{ needs.changes.outputs.timings }}');
    expect(restore?.with?.['restore-keys']).toBeUndefined();
    expect(names.indexOf('Restore planned test duration snapshot')).toBeLessThan(
      names.indexOf('Require complete and unique test results')
    );
    const save = steps.find((entry) => entry.name === 'Save measured test durations');
    const prefix = 'ff-test-timings-v2-';
    expect(save?.with?.key).toBe(`${prefix}\${{ github.run_id }}-\${{ github.run_attempt }}`);
    expect(lookup?.with?.key).toBe(save?.with?.key);
    expect(z.string().parse(lookup?.with?.['restore-keys']).trim().split('\n')).toEqual([
      prefix,
      'ff-test-timings-v1-',
    ]);
  });

  it('fails the actual blob gate until every shard report exists', () => {
    const gate = workflow.jobs.test?.steps?.find(
      (entry) => entry.name === 'Require every shard report'
    );
    const command = z.string().parse(gate?.run);
    const directory = mkdtempSync(join(tmpdir(), 'ff-coverage-gate-'));
    const run = () =>
      spawnSync('bash', ['-e', '-c', command], {
        cwd: directory,
        env: { ...process.env, TEST_SHARDS: String(count) },
      }).status;
    try {
      mkdirSync(join(directory, '.vitest/blob'), { recursive: true });
      expect(run()).not.toBe(0);
      for (let shard = 1; shard <= count; shard++) {
        expect(run()).not.toBe(0);
        writeFileSync(join(directory, `.vitest/blob/blob-${shard}-${count}.json`), '{}');
      }
      expect(run()).toBe(0);
      writeFileSync(join(directory, `.vitest/blob/blob-1-${count + 1}.json`), '{}');
      expect(run()).not.toBe(0);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
});
