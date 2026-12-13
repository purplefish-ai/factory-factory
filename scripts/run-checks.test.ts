import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { availableParallelism, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { z } from 'zod';

const runner = resolve('scripts/run-checks.mjs');
const directory = mkdtempSync(join(tmpdir(), 'ff-run-checks-'));
afterAll(() => rmSync(directory, { recursive: true, force: true }));

// Each script waits for the other's flag, so they pass only when they run at once.
const waitFor = (own: string, other: string) =>
  `node -e "const fs=require('fs');fs.writeFileSync('${own}','');const end=Date.now()+20000;(function wait(){if(fs.existsSync('${other}'))process.exit(0);if(Date.now()>end)process.exit(4);setTimeout(wait,20)})()"`;

writeFileSync(
  join(directory, 'package.json'),
  JSON.stringify({
    name: 'run-checks-fixture',
    private: true,
    scripts: {
      pass: `node -e "console.log('passing output')"`,
      fail: `node -e "console.log('failing output'); process.exit(2)"`,
      first: waitFor('first.flag', 'second.flag'),
      second: waitFor('second.flag', 'first.flag'),
    },
  })
);

function run(names: string[], githubActions = 'false') {
  return spawnSync(process.execPath, [runner, ...names], {
    cwd: directory,
    encoding: 'utf8',
    env: { ...process.env, GITHUB_ACTIONS: githubActions },
    timeout: 60_000,
  });
}

describe('run-checks', () => {
  // The runner runs one check at a time on a single-core machine, where the two would wait
  // for each other until they time out.
  it.skipIf(availableParallelism() < 2)(
    'runs the checks at the same time and passes when all pass',
    () => {
      const result = run(['first', 'second', 'pass']);
      expect(result.status, result.stdout).toBe(0);
      expect(result.stdout).toContain('All 3 checks passed');
      // Output of passing checks stays out of a local run.
      expect(result.stdout).not.toContain('passing output');
    }
  );

  it('fails when any check fails, and prints its output and every timing', () => {
    const result = run(['pass', 'fail']);
    expect(result.status).toBe(1);
    expect(result.stdout).toMatch(
      /===== FAIL: pnpm fail \(exit \d+\) =====\n[\s\S]*failing output/
    );
    expect(result.stdout).not.toContain('passing output');
    // The table is sorted by duration, which ties or swaps for checks this quick.
    const timings = result.stdout.split('Timings (slowest first):\n')[1] ?? '';
    expect(timings).toMatch(/^ {2}pass {2}pass {2}\d+\.\ds$/m);
    expect(timings).toMatch(/^ {2}FAIL {2}fail {2}\d+\.\ds$/m);
    expect(result.stdout).toContain('1 of 2 checks failed');
  });

  it('groups passing output in GitHub Actions', () => {
    const result = run(['pass'], 'true');
    expect(result.status).toBe(0);
    expect(result.stdout).toMatch(/::group::pass output\n[\s\S]*passing output\n::endgroup::\n/);
  });

  it('refuses to run nothing', () => {
    expect(run([]).status).toBe(2);
  });
});

describe('pnpm check', () => {
  const scripts = z
    .object({ scripts: z.record(z.string(), z.string()) })
    .parse(JSON.parse(readFileSync('package.json', 'utf8'))).scripts;

  it('runs every listed check through the runner, including the type check', () => {
    const [command, script, ...names] = (scripts.check ?? '').split(' ');
    expect([command, script]).toEqual(['node', 'scripts/run-checks.mjs']);
    expect(names).toContain('typecheck');
    expect(new Set(names).size).toBe(names.length);
    for (const name of names) {
      expect(scripts[name], name).toBeDefined();
    }
  });
});
