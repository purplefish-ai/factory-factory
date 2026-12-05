import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';

const directory = mkdtempSync(join(process.cwd(), '.lint-parity-'));

// Linter processes still running if the hook times out; stop them with the suite.
const running = new Set<ReturnType<typeof spawn>>();

afterAll(() => {
  for (const child of running) {
    child.kill('SIGKILL');
  }
  rmSync(directory, { recursive: true, force: true });
});

const oxlintReportSchema = z.object({
  diagnostics: z.array(
    z.object({
      filename: z.string(),
      code: z.string().optional(),
      message: z.string(),
      severity: z.string(),
    })
  ),
  number_of_files: z.number().int().nonnegative(),
});

type ProcessResult = {
  status: number | null;
  signal: NodeJS.Signals | null;
  stdout: string;
  stderr: string;
  error?: Error;
};

function run(command: string, args: string[]) {
  return new Promise<ProcessResult>((resolveResult) => {
    const child = spawn(command, args);
    running.add(child);
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => {
      stderr += chunk;
    });
    child.on('error', (error) => {
      running.delete(child);
      resolveResult({ status: null, signal: null, stdout, stderr, error });
    });
    child.on('close', (status, signal) => {
      running.delete(child);
      resolveResult({ status, signal, stdout, stderr });
    });
  });
}

function oxlint(fixtures: { file: string; source: string }[]) {
  const files = fixtures.map(({ file, source }) => {
    writeFileSync(file, source);
    return file;
  });
  return run(resolve('node_modules/.bin/oxlint'), ['--deny-warnings', '--format=json', ...files]);
}

describe('lint coverage retained after the move from Biome to Oxlint', () => {
  const acceptedSources: [string, string][] = [
    [
      'initialized constants captured by asynchronous callbacks',
      'export function create() { const pending: Promise<void> = Promise.resolve().finally(() => { void pending; }); return pending; }',
    ],
    [
      'delayed assignments read by earlier callback declarations',
      'export function create() { let pending: Promise<void>; const getPending = () => pending; pending = Promise.resolve(); return getPending; }',
    ],
    [
      'underscore-prefixed unused destructuring parameters',
      'export function f({ _unused }: { _unused: string }) { /* Intentionally empty. */ }',
    ],
    [
      'underscore-prefixed unused catch bindings',
      'export function f() { try { throw new Error(); } catch (_error) { return; } }',
    ],
  ];
  const acceptedFixtures = acceptedSources.map(([name, source], index) => ({
    name,
    source,
    file: join(directory, `callback-${index}.ts`),
  }));
  const rejectedFixtures = [
    {
      name: 'unused destructuring parameters',
      extension: 'ts',
      code: 'eslint(no-unused-vars)',
      source: 'export function f({ unused }: { unused: string }) { /* Intentionally empty. */ }',
    },
    {
      name: 'unused catch bindings',
      extension: 'ts',
      code: 'eslint(no-unused-vars)',
      source: 'export function f() { try { throw new Error(); } catch (error) { return; } }',
    },
    {
      name: 'empty function bodies',
      extension: 'ts',
      code: 'eslint(no-empty-function)',
      source: 'export function empty() {}',
    },
    {
      name: 'dangerous HTML through createElement in JavaScript',
      extension: 'js',
      code: 'react(no-danger)',
      source: "React.createElement('div', { dangerouslySetInnerHTML: { __html: 'child' } });",
    },
  ].map((fixture, index) => ({
    ...fixture,
    file: join(directory, `rejected-${index}.${fixture.extension}`),
  }));
  let oxlintReport: z.infer<typeof oxlintReportSchema>;
  // The real CLI can take seconds under suite load.
  beforeAll(async () => {
    // A single real type-aware CLI run checks separate modules for both outcomes.
    const fixtures = [...acceptedFixtures, ...rejectedFixtures];
    const result = await oxlint(fixtures);
    expect(result.error).toBeUndefined();
    expect(result.signal).toBeNull();
    expect(result.stderr).toBe('');
    oxlintReport = oxlintReportSchema.parse(JSON.parse(result.stdout));
    expect(oxlintReport.number_of_files).toBe(fixtures.length);
    const filenames = fixtures.map(({ file }) => relative(process.cwd(), file));
    for (const diagnostic of oxlintReport.diagnostics) {
      expect(filenames).toContain(diagnostic.filename);
    }
    expect(result.status).toBe(1);
  }, 30_000);
  it.each(acceptedFixtures)('permits $name', ({ file }) => {
    expect(
      oxlintReport.diagnostics.filter(({ filename }) => filename === relative(process.cwd(), file))
    ).toEqual([]);
  });

  it.each(rejectedFixtures)('rejects $name', ({ file, code }) => {
    expect(
      oxlintReport.diagnostics.filter(({ filename }) => filename === relative(process.cwd(), file))
    ).toEqual([
      expect.objectContaining({
        filename: relative(process.cwd(), file),
        code,
        severity: 'error',
      }),
    ]);
  });
});
