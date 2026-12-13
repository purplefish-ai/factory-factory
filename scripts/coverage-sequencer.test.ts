import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { TestSpecification, Vitest } from 'vitest/node';
import { createHistorySnapshot, historyDigest } from '../.github/coverage-merge/timings';
import CoverageSequencer from './coverage-sequencer';

const directories: string[] = [];
afterEach(() => {
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

type Project = { name: string; group?: number; isolate?: boolean; pool?: string };

function setup(
  history: Record<string, number[]> | undefined,
  shard: { index: number; count: number } | null = { index: 1, count: 2 }
) {
  const root = mkdtempSync(join(tmpdir(), 'ff-coverage-sequencer-'));
  directories.push(root);
  const raw = history && JSON.stringify(createHistorySnapshot(history));
  if (raw) {
    mkdirSync(join(root, '.vitest'), { recursive: true });
    writeFileSync(join(root, '.vitest/timings-history.json'), raw);
  }
  const ctx = {
    config: { root, shard: shard ?? undefined },
    logger: { log: () => undefined, warn: () => undefined },
  } as unknown as Vitest;
  const projects = new Map<string, unknown>();
  const spec = (project: Project, file: string) => {
    const resolved =
      projects.get(project.name) ??
      projects
        .set(project.name, {
          name: project.name,
          config: {
            sequence: { groupOrder: project.group ?? 0 },
            isolate: project.isolate ?? true,
            maxWorkers: 2,
          },
        })
        .get(project.name);
    return {
      project: resolved,
      moduleId: join(root, file),
      pool: project.pool ?? 'forks',
    } as unknown as TestSpecification;
  };
  const name = (file: TestSpecification) =>
    `${file.project.name}:${file.moduleId.slice(root.length + 1)}`;
  return { root, raw, sequencer: new CoverageSequencer(ctx), spec, name };
}

describe('coverage sequencer', () => {
  it('runs projects in Vitest order and each project longest first', async () => {
    const { sequencer, spec, name } = setup({
      'b:slow.test.ts': [10, 900, 50],
      'b:fast.test.ts': [20],
      'a:mid.test.ts': [30],
      'later:first.test.ts': [5000],
    });
    const later = { name: 'later', group: 1 };
    const files = [
      spec({ name: 'later', group: 1 }, 'first.test.ts'),
      spec(later, 'unknown.test.ts'),
      spec({ name: 'b' }, 'fast.test.ts'),
      spec({ name: 'b' }, 'slow.test.ts'),
      spec({ name: 'b' }, 'new.test.ts'),
      spec({ name: 'a' }, 'mid.test.ts'),
    ];
    expect((await sequencer.sort(files)).map(name)).toEqual([
      'a:mid.test.ts',
      // Median 50 and the project median 35 for an unmeasured file.
      'b:slow.test.ts',
      'b:new.test.ts',
      'b:fast.test.ts',
      'later:first.test.ts',
      'later:unknown.test.ts',
    ]);
  });

  it('plans its shard from the snapshot it records in the plan', async () => {
    const history = { 'a:1.test.ts': [100], 'a:2.test.ts': [60], 'a:3.test.ts': [50] };
    const plans = [];
    for (const index of [1, 2]) {
      const { root, raw, sequencer, spec, name } = setup(history, { index, count: 2 });
      const files = ['1', '2', '3'].map((file) => spec({ name: 'a' }, `${file}.test.ts`));
      const selected = (await sequencer.shard(files)).map(name);
      const plan = JSON.parse(
        readFileSync(join(root, `.vitest/results/plan-${index}.json`), 'utf8')
      );
      expect(plan).toMatchObject({ count: 2, history: historyDigest(raw), assigned: selected });
      plans.push(plan.assigned);
    }
    expect(plans).toEqual([['a:1.test.ts'], ['a:2.test.ts', 'a:3.test.ts']]);
  });

  it('requires a shard', async () => {
    const { sequencer } = setup(undefined, null);
    await expect(sequencer.shard([])).rejects.toThrow(/--shard/);
  });
});
