import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { z } from 'zod';

const source = readFileSync('.github/workflows/published-package-audit.yml', 'utf8');
const raw = z.object({ on: z.record(z.string(), z.unknown()) }).parse(parse(source));
const stepSchema = z.object({
  id: z.string().optional(),
  name: z.string().optional(),
  if: z.string().optional(),
  uses: z.string().optional(),
  run: z.string().optional(),
  with: z.record(z.string(), z.unknown()).optional(),
  env: z.record(z.string(), z.string()).optional(),
  'continue-on-error': z.boolean().optional(),
});
const workflow = z
  .object({
    on: z.object({
      schedule: z.array(z.object({ cron: z.string() })),
      workflow_dispatch: z.object({
        inputs: z.record(
          z.string(),
          z.object({
            default: z.union([z.string(), z.boolean()]),
            required: z.boolean(),
            type: z.string(),
          })
        ),
      }),
    }),
    permissions: z.record(z.string(), z.string()),
    concurrency: z.object({ group: z.string(), 'cancel-in-progress': z.boolean() }),
    jobs: z.record(
      z.string(),
      z.object({
        if: z.string().optional(),
        needs: z.string().optional(),
        permissions: z.record(z.string(), z.string()),
        outputs: z.record(z.string(), z.string()).optional(),
        steps: z.array(stepSchema),
      })
    ),
  })
  .parse(parse(source));
const steps = Object.values(workflow.jobs).flatMap((job) => job.steps);
const step = (job: string, name: string) => {
  const found = workflow.jobs[job]?.steps.find((candidate) => candidate.name === name);
  expect(found, name).toBeDefined();
  return stepSchema.parse(found);
};

describe('published package audit workflow', () => {
  it('runs weekly and on demand, with an issue opened by default only on schedule', () => {
    // The raw YAML: the schema below drops triggers it does not declare.
    expect(Object.keys(raw.on).toSorted()).toEqual(['schedule', 'workflow_dispatch']);
    expect(workflow.on.schedule).toEqual([{ cron: '29 7 * * 1' }]);
    expect(workflow.on.workflow_dispatch.inputs).toEqual({
      version: expect.objectContaining({ default: 'latest', required: false, type: 'string' }),
      open_issue: expect.objectContaining({ default: false, required: false, type: 'boolean' }),
    });
    expect(workflow.jobs.issue?.if).toBe(
      "${{ !cancelled() && needs.audit.outputs.issue == 'true' && (github.event_name == 'schedule' || inputs.open_issue) }}"
    );
    expect(workflow.concurrency['cancel-in-progress']).toBe(false);
  });

  it('grants issue writes to the job that runs no repository or dependency code, and reads elsewhere', () => {
    expect(workflow.permissions).toEqual({});
    expect(workflow.jobs.audit?.permissions).toEqual({ contents: 'read' });
    expect(workflow.jobs.issue?.permissions).toEqual({ issues: 'write' });
    expect(
      workflow.jobs.issue?.steps.map((candidate) => candidate.uses?.split('@')[0] ?? 'run')
    ).toEqual(['actions/download-artifact', 'run']);
    expect(source).not.toContain('secrets.');
    const withToken = steps.filter((candidate) => candidate.env?.GH_TOKEN !== undefined);
    expect(withToken.map((candidate) => candidate.name)).toEqual([
      'Open or update the one labelled issue',
    ]);
    expect(
      steps.find((candidate) => candidate.uses?.startsWith('actions/checkout@'))?.with
    ).toEqual({ 'fetch-depth': 0, 'persist-credentials': false });
  });

  it('pins every action to the commit and version that ci.yml pins', () => {
    const pins = (text: string) =>
      [...text.matchAll(/\buses: (\S+@[0-9a-f]{40} # v\d.*)$/gm)].map((match) => match[1] ?? '');
    const ciPins = pins(readFileSync('.github/workflows/ci.yml', 'utf8'));
    expect(pins(source)).toHaveLength(steps.filter((candidate) => candidate.uses).length);
    for (const pin of pins(source)) {
      expect(ciPins, pin).toContain(pin);
    }
  });

  it('interpolates no expression into a shell; inputs reach commands through the environment', () => {
    for (const command of steps.flatMap((candidate) => (candidate.run ? [candidate.run] : []))) {
      expect(command).not.toContain('${{');
    }
    expect(step('audit', 'Install the published package with npm').env).toEqual({
      REQUESTED: "${{ inputs.version || 'latest' }}",
    });
  });

  it('audits like the release gate, reports unused exceptions and fails the run on advisories', () => {
    expect(step('audit', 'Install dependencies').run).toBe(
      'pnpm install --frozen-lockfile --ignore-scripts'
    );
    expect(step('audit', 'Install the published package with npm').run).toContain(
      'scripts/consumer-audit.ts install --directory "$RUNNER_TEMP/consumer-audit" --package "factory-factory@$REQUESTED"'
    );
    const audit = step('audit', 'Audit the installed package');
    expect(audit['continue-on-error']).toBe(true);
    expect(audit.run).toContain('--unused-exceptions report');
    expect(audit.run).toContain('--issue-body "$RUNNER_TEMP/advisory-issue.md"');
    expect(step('audit', 'Fail when the audit failed')).toMatchObject({
      if: "${{ steps.audit.outcome == 'failure' }}",
      run: 'exit 1',
    });
    const drift = step('audit', 'Report drift from the release lockfile');
    expect(drift['continue-on-error']).toBe(true);
    // Release tags are `v<version>` (release-tags.yml).
    expect(drift.run).toContain('git show "v$VERSION:pnpm-lock.yaml"');
  });

  it('keeps one labelled issue, editing it rather than opening another', () => {
    const run = step('issue', 'Open or update the one labelled issue').run ?? '';
    expect(run).toContain('gh issue list --label "$label" --state open --limit 1');
    expect(run).toContain('gh issue edit "$number"');
    expect(run).toContain('gh issue create --title "$title" --label "$label"');
    expect(run).not.toMatch(/gh issue (comment|close)|gh (pr|release|workflow|api)\b/);
  });
});
