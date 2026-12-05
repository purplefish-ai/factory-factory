import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { z } from 'zod';

const workflowStepSchema = z.object({
  'continue-on-error': z.boolean().optional(),
  env: z.record(z.string(), z.unknown()).optional(),
  id: z.string().optional(),
  if: z.string().optional(),
  name: z.string().optional(),
  run: z.string().optional(),
  uses: z.string().optional(),
  with: z.record(z.string(), z.unknown()).optional(),
});

const workflowJobSchema = z.object({
  env: z.record(z.string(), z.unknown()).optional(),
  environment: z.string().optional(),
  if: z.string().optional(),
  needs: z.union([z.string(), z.array(z.string())]).optional(),
  permissions: z.record(z.string(), z.string()),
  steps: z.array(workflowStepSchema),
  strategy: z
    .object({ matrix: z.object({ os: z.array(z.string()), 'node-version': z.array(z.string()) }) })
    .optional(),
});

const workflowDispatchInputSchema = z.object({
  default: z.union([z.string(), z.boolean()]),
  description: z.string(),
  required: z.boolean(),
  type: z.enum(['boolean', 'string']),
});

const publishWorkflowSchema = z.object({
  jobs: z.record(z.string(), workflowJobSchema),
  on: z.object({
    workflow_dispatch: z.object({
      inputs: z.record(z.string(), workflowDispatchInputSchema),
    }),
  }),
});

const workflowPath = fileURLToPath(
  new URL('../../../.github/workflows/npm-publish.yml', import.meta.url)
);

const source = readFileSync(workflowPath, 'utf8');
const parsedWorkflow: unknown = parse(source);
const workflow = publishWorkflowSchema.parse(parsedWorkflow);

function getJob(name: string): z.infer<typeof workflowJobSchema> {
  const job = workflow.jobs[name];
  expect(job, `workflow job ${name} must exist`).toBeDefined();
  return workflowJobSchema.parse(job);
}

function getStep(
  job: z.infer<typeof workflowJobSchema>,
  name: string
): z.infer<typeof workflowStepSchema> {
  const step = job.steps.find((candidate) => candidate.name === name);
  expect(step, `workflow step ${name} must exist`).toBeDefined();
  return workflowStepSchema.parse(step);
}

function expectSecureNodeSetup(job: z.infer<typeof workflowJobSchema>): void {
  const setupNodeStep = job.steps.find((step) => step.uses?.startsWith('actions/setup-node@'));
  expect(setupNodeStep?.with?.['package-manager-cache']).toBe(false);
  expect(setupNodeStep?.with).not.toHaveProperty('registry-url');
}

function githubExpression(expression: string): string {
  return `\${{ ${expression} }}`;
}

describe('npm publish workflow', () => {
  it('tests a single packed artifact on the supported runtimes before staging', () => {
    const nodeVersion = readFileSync(
      new URL('../../../.node-version', import.meta.url),
      'utf8'
    ).trim();
    const verifyJob = getJob('verify');
    expect(getStep(verifyJob, 'Setup Node.js').with?.['node-version-file']).toBe('.node-version');
    const consumer = getJob('consumer');
    expect(consumer.needs).toBe('verify');
    expect(consumer.strategy?.matrix.os).toEqual([
      'ubuntu-latest',
      'macos-latest',
      'windows-latest',
    ]);
    // npm 12 skips dependency install scripts; one macOS leg proves terminals do not need them.
    expect(getStep(consumer, 'Launch with bundled npm').run).toBe(
      `bash scripts/check-packed-consumer.sh cold ${githubExpression(
        `matrix.os == 'macos-latest' && matrix.node-version == '${nodeVersion}' && 'ignore-scripts' || ''`
      )}`
    );
    const minimum = readFileSync(new URL('../../../.node-minimum', import.meta.url), 'utf8').trim();
    const [ltsFloor, currentFloor] = minimum.match(/\d+\.\d+\.\d+/g) ?? [];
    expect(consumer.strategy?.matrix['node-version']).toEqual([
      ltsFloor,
      '24.x',
      currentFloor,
      nodeVersion,
    ]);
    expect(getStep(consumer, 'Relaunch from the same npx cache').run).toBe(
      'bash scripts/check-packed-consumer.sh upgrade'
    );
    expect(getStep(getJob('stage'), 'Setup Node.js').with?.['node-version']).toBe(nodeVersion);
  });

  it('leaves tagging to the scheduled workflow, which runs after approval on npm', () => {
    expect(Object.keys(workflow.on.workflow_dispatch.inputs).toSorted()).toEqual(['dry_run']);
    expect(Object.keys(workflow.jobs).toSorted()).toEqual([
      'consumer',
      'consumer-audit',
      'stage',
      'verify',
    ]);
    expect(getStep(getJob('stage'), 'Record what happens after approval').if).toBe(
      githubExpression("github.event_name == 'workflow_dispatch'")
    );
  });

  it('keeps verification and dry runs outside publishing credentials', () => {
    const verifyJob = getJob('verify');

    expect(verifyJob.if).toBeUndefined();
    expect(verifyJob.environment).toBeUndefined();
    expect(verifyJob.permissions).toEqual({ contents: 'read' });
    expect(getStep(verifyJob, 'Verify release source').if).toBe(
      githubExpression("github.event_name == 'release' || github.event.inputs.dry_run != 'true'")
    );
    expectSecureNodeSetup(verifyJob);
    expect(getStep(verifyJob, 'Install npm CLI').run).toBe('npm install --global npm@11.19.0');
    const dryRunStep = getStep(verifyJob, 'Publish to npm (dry run)');
    expect(dryRunStep.if).toBe(
      githubExpression(
        "github.event_name == 'workflow_dispatch' && github.event.inputs.dry_run == 'true'"
      )
    );
    expect(dryRunStep.env?.npm_config_force).toBe(
      githubExpression("github.ref != 'refs/heads/main'")
    );
    expect(dryRunStep.run).toBe('npm publish --dry-run ./factory-factory-*.tgz');
  });

  it('audits the packed artifact as npm installs it for users before staging, dry runs included', () => {
    const audit = getJob('consumer-audit');
    expect(audit.needs).toBe('verify');
    expect(audit.if).toBeUndefined();
    expect(audit.environment).toBeUndefined();
    expect(audit.permissions).toEqual({ contents: 'read' });
    expectSecureNodeSetup(audit);
    expect(getStep(audit, 'Install dependencies').run).toBe(
      'pnpm install --frozen-lockfile --ignore-scripts'
    );
    // The same tarball the consumer matrix launches.
    expect(getStep(audit, 'Download npm package').with).toEqual({
      name: githubExpression(
        "github.event.inputs.dry_run == 'true' && 'dry-run-package' || 'npm-package'"
      ),
      path: 'npm-package',
    });
    expect(getStep(audit, 'Install the packed tarball with npm').run).toBe(
      'pnpm exec tsx scripts/consumer-audit.ts install --directory "$RUNNER_TEMP/consumer-audit" --tarball npm-package/factory-factory-*.tgz'
    );
    const gate = getStep(audit, 'Audit the installed package');
    expect(gate.run).toBe(
      'pnpm exec tsx scripts/consumer-audit.ts audit --directory "$RUNNER_TEMP/consumer-audit" --summary "$GITHUB_STEP_SUMMARY"'
    );
    // Unused exceptions fail here: the default, not `--unused-exceptions report`.
    expect(gate.run).not.toContain('--unused-exceptions');
    expect(gate['continue-on-error']).toBeUndefined();
    expect(gate.if).toBeUndefined();
    const drift = getStep(audit, 'Report drift from the lockfile');
    expect(drift['continue-on-error']).toBe(true);
    expect(drift.run).toContain(
      'drift --directory "$RUNNER_TEMP/consumer-audit" --lockfile pnpm-lock.yaml'
    );
  });

  it('stages the packed artifact only in the protected OIDC job', () => {
    const stageJob = getJob('stage');

    expect(stageJob.needs).toEqual(['verify', 'consumer', 'consumer-audit']);
    expect(stageJob.if).toBe(
      githubExpression(
        "github.event_name == 'release' || (github.event_name == 'workflow_dispatch' && github.ref == 'refs/heads/main' && github.event.inputs.dry_run != 'true')"
      )
    );
    expect(stageJob.environment).toBe('npm-publish');
    expect(stageJob.permissions).toEqual({ contents: 'read', 'id-token': 'write' });
    expectSecureNodeSetup(stageJob);
    expect(getStep(stageJob, 'Install npm CLI').run).toBe('npm install --global npm@11.19.0');
    expect(getStep(stageJob, 'Stage package on npm').run).toBe(
      'npm stage publish ./npm-package/factory-factory-*.tgz --access public'
    );

    const oidcJobs = Object.entries(workflow.jobs)
      .filter(([, job]) => job.permissions['id-token'] === 'write')
      .map(([name]) => name);
    expect(oidcJobs).toEqual(['stage']);
  });

  it('pins every external action to an immutable commit', () => {
    const actionReferences = Object.values(workflow.jobs).flatMap((job) =>
      job.steps.flatMap((step) => (step.uses ? [step.uses] : []))
    );

    expect(actionReferences).not.toHaveLength(0);
    for (const actionReference of actionReferences) {
      expect(actionReference).toMatch(/^[^@]+@[0-9a-f]{40}$/);
    }
  });

  it('retains the package artifact for the protected-environment approval window', () => {
    const uploadStep = getStep(getJob('verify'), 'Upload npm package');
    expect(uploadStep.with).toEqual({
      name: githubExpression(
        "github.event.inputs.dry_run == 'true' && 'dry-run-package' || 'npm-package'"
      ),
      path: 'factory-factory-*.tgz',
      'if-no-files-found': 'error',
      'retention-days': 7,
    });

    const downloadStep = getStep(getJob('stage'), 'Download npm package');
    expect(downloadStep.with).toEqual({
      name: 'npm-package',
      path: 'npm-package',
    });
  });

  it('writes nothing to the repository', () => {
    for (const [name, job] of Object.entries(workflow.jobs)) {
      expect(job.permissions.contents, name).toBe('read');
    }
  });

  it('does not configure a traditional npm token in any job', () => {
    const environmentKeys = Object.values(workflow.jobs).flatMap((job) => [
      ...Object.keys(job.env ?? {}),
      ...job.steps.flatMap((step) => Object.keys(step.env ?? {})),
    ]);

    expect(environmentKeys).not.toContain('NODE_AUTH_TOKEN');
  });
});
