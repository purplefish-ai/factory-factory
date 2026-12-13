import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { selectJobs } from '../.github/scripts/select-ci.mjs';
import {
  actionPins,
  blocking,
  blockingList,
  ci,
  readWorkflow,
  type Step,
  verdictStep,
} from './ci-workflow.test-support';

const verdictCommand = z.string().parse(verdictStep?.run);

type Needs = Record<string, { result: string; outputs?: Record<string, string> }>;

/** Runs the `CI` verdict step as GitHub's default shell would, given what `toJSON(needs)` holds. */
function runVerdict(needs: Needs) {
  return spawnSync('bash', ['-e', '-c', verdictCommand], {
    env: { PATH: process.env.PATH, NEEDS: JSON.stringify(needs), BLOCKING: blockingList },
    encoding: 'utf8',
  });
}

/** Needs for a run whose selection is `outputs`: selected jobs passed, the rest were skipped. */
function needsFor(outputs: Record<string, string>): Needs {
  return {
    changes: { result: 'success', outputs },
    ...Object.fromEntries(
      Object.entries(blocking).map(([job, selector]) => [
        job,
        { result: selector === 'always' || outputs[selector] === 'true' ? 'success' : 'skipped' },
      ])
    ),
  };
}
const everything = { app: 'true', storybook: 'true', sandbox: 'true', 'browser-suites': '[]' };
const documentation = {
  app: 'false',
  storybook: 'false',
  sandbox: 'false',
  'browser-suites': '[]',
};

describe('the CI check', () => {
  it('is the one gate: every job blocks merges, is joined by a blocking job, or reports only', () => {
    expect(ci.jobs.ci?.name).toBe('CI');
    expect(Object.entries(blocking)).toEqual([
      ['checks', 'always'],
      ['build', 'app'],
      ['minimum-node', 'app'],
      ['storybook', 'storybook'],
      ['storybook-tests', 'storybook'],
      ['test', 'app'],
    ]);
    // `test` joins the shards, whatever their count, and fails unless every one passed.
    expect(ci.jobs.test?.needs).toEqual(['changes', 'test-shards']);
    expect(ci.jobs.test?.steps?.[0]).toMatchObject({
      if: "always() && needs.test-shards.result != 'success'",
      run: 'exit 1',
    });
    // A new job must be classified here: blocking, or reporting without blocking.
    const joined = ['changes', 'test-shards'];
    const reporting = ['smoke-shards', 'browser-suites', 'nightly-report'];
    expect(Object.keys(ci.jobs).toSorted()).toEqual(
      ['ci', ...joined, ...reporting, ...Object.keys(blocking)].toSorted()
    );
  });

  it('waits for the selection and every blocking job, even after a failure, and for nothing else', () => {
    const gate = ci.jobs.ci;
    expect(gate?.if).toBe('always()');
    expect(gate?.needs).toEqual(['changes', ...Object.keys(blocking)]);
    expect(gate?.permissions).toEqual({});
    expect(gate?.steps).toHaveLength(1);
    expect(verdictStep?.env?.NEEDS).toBe('${{ toJSON(needs) }}');
    // Each selector names an output of the selection job.
    for (const selector of Object.values(blocking)) {
      if (selector !== 'always') {
        expect(ci.jobs.changes?.outputs?.[selector], selector).toBe(
          `\${{ steps.select.outputs.${selector} }}`
        );
        expect(selectJobs('pull_request', ['src/client/main.tsx'])).toHaveProperty(selector);
      }
    }
  });

  it('runs each blocking job exactly when its selection says so', () => {
    for (const [job, selector] of Object.entries(blocking)) {
      if (selector === 'always') {
        expect(ci.jobs[job]?.if, job).toBeUndefined();
        expect(ci.jobs[job]?.needs, job).toBeUndefined();
      } else {
        expect(ci.jobs[job]?.if, job).toContain(`needs.changes.outputs.${selector} == 'true'`);
      }
    }
  });

  it.each([
    ['everything selected and passing', everything],
    ['documentation only: all selected work skipped', documentation],
    ['backend only: Storybook skipped', { ...everything, storybook: 'false' }],
    ['the merge queue: no smoke shards or browser suites', { ...everything, sandbox: 'false' }],
  ])('passes for %s', (_case, outputs) => {
    const result = runVerdict(needsFor(outputs));
    expect(result.status, result.stdout + result.stderr).toBe(0);
    expect(result.stdout).not.toContain('::error::');
  });

  it.each(['failure', 'cancelled', 'skipped'])(
    'fails when the selection job concluded %s, whatever the work did',
    (selection) => {
      const needs = needsFor(documentation);
      expect(runVerdict({ ...needs, changes: { result: selection } }).status).not.toBe(0);
      expect(
        runVerdict({ ...needs, changes: { result: selection, outputs: documentation } }).status
      ).not.toBe(0);
    }
  );

  it.each(
    Object.keys(blocking).flatMap((job) =>
      ['failure', 'cancelled', 'skipped'].map((result) => [job, result])
    )
  )('fails when selected %s concluded %s', (job, result) => {
    const verdict = runVerdict({ ...needsFor(everything), [job]: { result } });
    expect(verdict.status).not.toBe(0);
    expect(verdict.stdout).toContain(`::error::Unexpected CI result for ${job}:`);
  });

  it.each(
    Object.entries(blocking)
      .filter(([, selector]) => selector !== 'always')
      .flatMap(([job]) => ['success', 'failure', 'cancelled'].map((result) => [job, result]))
  )('fails when unselected %s concluded %s rather than skipped', (job, result) => {
    expect(runVerdict({ ...needsFor(documentation), [job]: { result } }).status).not.toBe(0);
  });

  it.each(Object.keys(blocking))('fails when %s is missing from what it waited for', (job) => {
    const needs = needsFor(everything);
    delete needs[job];
    expect(runVerdict(needs).status).not.toBe(0);
  });

  it.each(['', 'yes', 'missing'])('fails for an unexpected selection output %j', (value) => {
    expect(runVerdict(needsFor({ ...everything, app: value })).status).not.toBe(0);
  });

  it('fails for unreadable needs', () => {
    const result = spawnSync('bash', ['-e', '-c', verdictCommand], {
      env: { PATH: process.env.PATH, NEEDS: 'not json', BLOCKING: blockingList },
      encoding: 'utf8',
    });
    expect(result.status).not.toBe(0);
  });
});

describe('workflow triggers', () => {
  const codeql = readWorkflow('codeql.yml');

  it('runs CI on pull requests, in the merge queue and nightly on main, not on pushes', () => {
    expect(Object.keys(ci.on).toSorted()).toEqual([
      'merge_group',
      'pull_request',
      'schedule',
      'workflow_dispatch',
    ]);
    expect(ci.on.merge_group).toEqual({ types: ['checks_requested'] });
    expect(z.array(z.object({ cron: z.string() })).parse(ci.on.schedule)).toEqual([
      { cron: '17 3 * * *' },
    ]);
  });

  it('runs CodeQL on pull requests, pushes to main and weekly, not in the merge queue', () => {
    // Pushes to main keep the default-branch baseline pull request results are compared with.
    expect(Object.keys(codeql.on).toSorted()).toEqual(['pull_request', 'push', 'schedule']);
    expect(codeql.on.push).toEqual({ branches: ['main'] });
  });

  it('supersedes only pull request revisions: queue, nightly and other runs each run to a verdict', () => {
    for (const workflow of [ci, codeql]) {
      // A pull request shares one group per workflow and number, so a newer revision replaces
      // the older one. Any other event falls through to its own run id: queue entries, nightly
      // and manual runs, and CodeQL's pushes to main never cancel or replace one another.
      // Grouping on the ref would drop a pending run even without cancellation.
      expect(workflow.concurrency.group).toBe(
        "${{ github.workflow }}-${{ github.event_name == 'pull_request' && format('pr-{0}', github.event.pull_request.number) || format('run-{0}', github.run_id) }}"
      );
      expect(workflow.concurrency['cancel-in-progress']).toBe(
        "${{ github.event_name == 'pull_request' }}"
      );
    }
  });
});

describe('nightly failure report', () => {
  const job = ci.jobs['nightly-report'];
  const step = job?.steps?.[0];
  const script = z.string().parse(step?.run);

  it('runs after every job of a scheduled run in this repository, unless cancelled', () => {
    expect(job?.needs).toEqual(['ci', 'smoke-shards', 'browser-suites']);
    expect(job?.if).toBe(
      "${{ !cancelled() && github.event_name == 'schedule' && github.repository == 'purplefish-ai/factory-factory' }}"
    );
    expect(job?.permissions).toEqual({ issues: 'write' });
    expect(step?.env?.FAILED).toBe(
      "${{ contains(needs.*.result, 'failure') || contains(needs.*.result, 'cancelled') }}"
    );
    expect(script).not.toContain('${{');
  });

  /** Runs the step with a stand-in `gh` that records its arguments and lists `open` issues. */
  function report(failed: boolean, open: string) {
    const directory = mkdtempSync(join(tmpdir(), 'ff-nightly-report-'));
    try {
      const log = join(directory, 'gh.log');
      writeFileSync(
        join(directory, 'gh'),
        `#!/bin/sh\necho "$*" >> "${log}"\nif [ "$1 $2" = "issue list" ]; then printf '%s' "${open}"; fi\n`,
        { mode: 0o755 }
      );
      const result = spawnSync('bash', ['-e', '-c', script], {
        encoding: 'utf8',
        env: {
          PATH: `${directory}:${process.env.PATH}`,
          FAILED: String(failed),
          RESULTS: 'CI: failure, smoke shards: success, browser suites: success',
          RUN_URL: 'https://example.invalid/run/1',
          SHA: 'abc123',
        },
      });
      expect(result.status, result.stderr).toBe(0);
      // The first call lists the open issue.
      return readFileSync(log, 'utf8').trim().split('\n').slice(1);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  }

  it('opens one labelled issue for a failing run, then comments on it', () => {
    const opened = report(true, '');
    expect(opened).toHaveLength(2);
    expect(opened[0]).toMatch(/^label create nightly-ci-failure /);
    expect(opened[1]).toBe(
      'issue create --title Nightly CI is failing on main --label nightly-ci-failure --body The nightly CI run on main failed at abc123 (CI: failure, smoke shards: success, browser suites: success): https://example.invalid/run/1'
    );
    expect(report(true, '42')).toEqual([
      'issue comment 42 --body The nightly CI run on main failed at abc123 (CI: failure, smoke shards: success, browser suites: success): https://example.invalid/run/1',
    ]);
  });

  it('closes the open issue when a nightly run passes, and otherwise does nothing', () => {
    expect(report(false, '42')).toEqual([
      'issue close 42 --comment The nightly CI run on main passed at abc123: https://example.invalid/run/1',
    ]);
    expect(report(false, '')).toEqual([]);
  });
});

describe('dependency cache warming', () => {
  const source = readFileSync('.github/workflows/warm-caches.yml', 'utf8');
  const warm = readWorkflow('warm-caches.yml');
  const stepsOf = (workflow: typeof ci, job: string) => workflow.jobs[job]?.steps ?? [];
  const action = (steps: Step[], name: string) =>
    steps.find((step) => step.uses?.split('@')[0] === name);
  const named = (steps: Step[], name: string) => steps.find((step) => step.name === name)?.run;

  it('runs on pushes to main that change dependencies, and on demand', () => {
    expect(Object.keys(warm.on).toSorted()).toEqual(['push', 'workflow_dispatch']);
    expect(warm.on.push).toEqual({
      branches: ['main'],
      paths: [
        'pnpm-lock.yaml',
        'package.json',
        'pnpm-workspace.yaml',
        '.pnpmfile.mjs',
        '.node-version',
        '.github/workflows/warm-caches.yml',
      ],
    });
    expect(Object.values(warm.jobs).map((job) => job.permissions)).toEqual([
      { contents: 'read' },
      { contents: 'read' },
    ]);
    expect(source).not.toContain('secrets.');
  });

  it('saves the setup-node pnpm store and Chromium under the keys the CI jobs restore', () => {
    const steps = stepsOf(warm, 'pnpm-store');
    for (const job of ['checks', 'build', 'test-shards', 'smoke-shards']) {
      const ciSteps = stepsOf(ci, job);
      for (const name of ['pnpm/action-setup', 'actions/setup-node']) {
        expect(action(steps, name)?.with, `${job} ${name}`).toEqual(action(ciSteps, name)?.with);
      }
      expect(named(steps, 'Install dependencies'), job).toBe(
        named(ciSteps, 'Install dependencies')
      );
    }
    const smoke = stepsOf(ci, 'smoke-shards');
    expect(action(steps, 'actions/cache')?.with).toEqual(action(smoke, 'actions/cache')?.with);
    expect(named(steps, 'Read the Playwright version')).toBe(
      named(smoke, 'Read the Playwright version')
    );
  });

  it('saves the browser-test store inside the image the Storybook tests and browser suites use', () => {
    const steps = stepsOf(warm, 'browser-test-store');
    for (const job of ['storybook-tests', 'browser-suites']) {
      const ciSteps = stepsOf(ci, job);
      expect(warm.jobs['browser-test-store']?.container, job).toEqual(ci.jobs[job]?.container);
      for (const name of ['pnpm/action-setup', 'actions/setup-node', 'actions/cache']) {
        expect(action(steps, name)?.with, `${job} ${name}`).toEqual(action(ciSteps, name)?.with);
      }
      expect(named(steps, 'Install browser-test dependencies')?.trim(), job).toBe(
        named(ciSteps, 'Install browser-test dependencies')?.trim()
      );
    }
  });

  it('pins every action to the commit and version that ci.yml pins', () => {
    const ciPins = actionPins(readFileSync('.github/workflows/ci.yml', 'utf8'));
    const own = actionPins(source);
    const uses = Object.values(warm.jobs).flatMap((job) => job.steps ?? []);
    expect(own).toHaveLength(uses.filter((step) => step.uses).length);
    for (const pin of own) {
      expect(ciPins, pin).toContain(pin);
    }
  });
});
