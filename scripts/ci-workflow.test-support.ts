import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { z } from 'zod';

export const stepSchema = z.object({
  env: z.record(z.string(), z.string()).optional(),
  if: z.string().optional(),
  uses: z.string().optional(),
  with: z.record(z.string(), z.unknown()).optional(),
  name: z.string().optional(),
  run: z.string().optional(),
});
export type Step = z.infer<typeof stepSchema>;
export const workflowSchema = z.object({
  on: z.record(z.string(), z.unknown()),
  concurrency: z.object({
    group: z.string(),
    'cancel-in-progress': z.union([z.boolean(), z.string()]),
  }),
  jobs: z.record(
    z.string(),
    z.object({
      name: z.string().optional(),
      if: z.string().optional(),
      needs: z.union([z.string(), z.array(z.string())]).optional(),
      permissions: z.record(z.string(), z.string()).optional(),
      'runs-on': z.string().optional(),
      strategy: z
        .object({
          'fail-fast': z.boolean().optional(),
          matrix: z
            .object({
              os: z.array(z.string()).optional(),
              'node-version': z.array(z.string()).optional(),
              shard: z.array(z.union([z.string(), z.number()])).optional(),
              suite: z.string().optional(),
              include: z.array(z.record(z.string(), z.string())).optional(),
            })
            .optional(),
        })
        .optional(),
      steps: z.array(stepSchema).optional(),
      outputs: z.record(z.string(), z.string()).optional(),
      container: z.object({ image: z.string() }).optional(),
      env: z.record(z.string(), z.string()).optional(),
    })
  ),
});

/** A workflow in .github/workflows, parsed. */
export function readWorkflow(file: string) {
  return workflowSchema.parse(parse(readFileSync(`.github/workflows/${file}`, 'utf8')));
}

export const ci = readWorkflow('ci.yml');

/** The step of the `CI` job that turns the blocking jobs' results into its verdict. */
export const verdictStep = ci.jobs.ci?.steps?.[0];
export const blockingList = z.string().parse(verdictStep?.env?.BLOCKING);

/** The jobs that block merges, each with the `changes` output that selects it, or `always`. */
export const blocking: Record<string, string> = Object.fromEntries(
  blockingList
    .trim()
    .split('\n')
    .map((line) => z.tuple([z.string(), z.string()]).parse(line.trim().split(/\s+/)))
);

/** Each `uses:` pin with its version comment, which YAML parsing drops. */
export function actionPins(source: string) {
  return [...source.matchAll(/\buses: (\S+@[0-9a-f]{40} # v\d.*)$/gm)].map(
    (match) => match[1] ?? ''
  );
}
