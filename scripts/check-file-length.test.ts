import { execFileSync } from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { z } from 'zod';
import {
  countPhysicalLines,
  discoverCandidatePaths,
  evaluateFileLengths,
  type FileLength,
  findFilesNearCap,
  formatCapPressureWarning,
  formatFileLengthViolations,
  isFileLengthCandidate,
  planBaselineUpdate,
  readFileLengths,
  runFileLengthCli,
} from './check-file-length';

const temporaryDirectories: string[] = [];
const pathMock = vi.hoisted(() => ({ relativeResult: undefined as string | undefined }));

vi.mock('node:path', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:path')>();
  return {
    ...actual,
    isAbsolute: (path: string) => actual.isAbsolute(path) || actual.win32.isAbsolute(path),
    relative: (from: string, to: string) => pathMock.relativeResult ?? actual.relative(from, to),
  };
});

const packageJsonSchema = z.object({
  scripts: z.object({
    'check:file-length': z.string(),
    'check:file-length:update': z.string(),
    check: z.string(),
  }),
});

test('wires the file length commands into package guardrails', () => {
  const packageJson = packageJsonSchema.parse(
    JSON.parse(readFileSync(join(process.cwd(), 'package.json'), 'utf8'))
  );
  const { scripts } = packageJson;

  expect(scripts['check:file-length']).toBe('tsx scripts/check-file-length.ts');
  expect(scripts['check:file-length:update']).toBe('tsx scripts/check-file-length.ts --update');
  expect(scripts.check.split(' ')).toContain('check:file-length');
});

afterEach(() => {
  pathMock.relativeResult = undefined;
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

function createTemporaryRepository(): string {
  const repositoryRoot = mkdtempSync(join(tmpdir(), 'file-length-ratchet-'));
  temporaryDirectories.push(repositoryRoot);
  execFileSync('git', ['init'], { cwd: repositoryRoot });
  execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: repositoryRoot });
  execFileSync('git', ['config', 'user.name', 'File Length Test'], { cwd: repositoryRoot });
  mkdirSync(join(repositoryRoot, 'docs'));
  mkdirSync(join(repositoryRoot, 'src'));
  return repositoryRoot;
}

function writeLines(filePath: string, lines: number): void {
  writeFileSync(filePath, `${'line\n'.repeat(lines)}`);
}

describe('countPhysicalLines', () => {
  test.each([
    ['a\n', 1],
    ['a\r\n', 1],
    ['a\nb', 2],
    ['a\r\nb\r\n', 2],
    ['a\rb\r', 2],
    ['', 0],
  ])('counts physical lines without a phantom final line', (content, expected) => {
    expect(countPhysicalLines(content)).toBe(expected);
  });
});

describe('isFileLengthCandidate', () => {
  test.each([
    'src/a.ts',
    'src/a.test.tsx',
    'scripts/main.mts',
    'scripts/check.mjs',
    'src/script.js',
    'src/component.jsx',
    'lint-rules/main.cjs',
    'scripts/check.cts',
    'lint-rules/rules/a-rule.mjs',
  ])('includes %s', (file) => expect(isFileLengthCandidate(file)).toBe(true));

  test.each(['prisma/generated/a.ts', 'docs/a.ts', 'src/a.json', 'dist/a.ts'])(
    'excludes %s',
    (file) => expect(isFileLengthCandidate(file)).toBe(false)
  );
});

describe('evaluateFileLengths', () => {
  test('reports a new oversized file', () => {
    const files: FileLength[] = [{ path: 'src/new.ts', lines: 1001 }];

    expect(evaluateFileLengths(files, {})).toMatchObject({
      violations: [{ kind: 'new-oversized', path: 'src/new.ts', currentLines: 1001 }],
    });
  });

  test('reports a baseline file that grew', () => {
    const files: FileLength[] = [{ path: 'src/legacy.ts', lines: 1201 }];

    expect(evaluateFileLengths(files, { 'src/legacy.ts': 1200 })).toMatchObject({
      violations: [
        { kind: 'grew', path: 'src/legacy.ts', currentLines: 1201, baselineLines: 1200 },
      ],
    });
  });

  test('allows a file at exactly the maximum', () => {
    const files: FileLength[] = [{ path: 'src/exact.ts', lines: 1000 }];

    expect(evaluateFileLengths(files, {})).toMatchObject({
      violations: [],
      currentOversized: [],
    });
  });

  test('allows an oversized file at its exact baseline', () => {
    const files: FileLength[] = [{ path: 'src/legacy.ts', lines: 1200 }];

    expect(evaluateFileLengths(files, { 'src/legacy.ts': 1200 })).toMatchObject({
      violations: [],
      currentOversized: [{ path: 'src/legacy.ts', lines: 1200 }],
    });
  });

  test('reports a shrinking oversized baseline file as stale', () => {
    const files: FileLength[] = [{ path: 'src/legacy.ts', lines: 1100 }];

    expect(evaluateFileLengths(files, { 'src/legacy.ts': 1200 })).toMatchObject({
      violations: [
        {
          kind: 'baseline-stale',
          path: 'src/legacy.ts',
          currentLines: 1100,
          baselineLines: 1200,
        },
      ],
    });
  });

  test('reports a baseline file that reaches the maximum as stale', () => {
    const files: FileLength[] = [{ path: 'src/legacy.ts', lines: 1000 }];

    expect(evaluateFileLengths(files, { 'src/legacy.ts': 1200 })).toMatchObject({
      violations: [
        {
          kind: 'baseline-stale',
          path: 'src/legacy.ts',
          currentLines: 1000,
          baselineLines: 1200,
        },
      ],
    });
  });

  test('reports a missing baseline path', () => {
    expect(evaluateFileLengths([], { 'src/deleted.ts': 1200 })).toMatchObject({
      violations: [{ kind: 'baseline-missing', path: 'src/deleted.ts', baselineLines: 1200 }],
    });
  });

  test('sorts violations by path', () => {
    const files: FileLength[] = [
      { path: 'src/z-new.ts', lines: 1001 },
      { path: 'src/a-legacy.ts', lines: 1201 },
    ];

    expect(
      evaluateFileLengths(files, {
        'src/a-legacy.ts': 1200,
        'src/missing.ts': 1200,
      }).violations.map((violation) => violation.path)
    ).toEqual(['src/a-legacy.ts', 'src/missing.ts', 'src/z-new.ts']);

    expect(evaluateFileLengths(files, { 'src/a-legacy.ts': 1200 }).currentOversized).toEqual([
      { path: 'src/a-legacy.ts', lines: 1201 },
      { path: 'src/z-new.ts', lines: 1001 },
    ]);
  });
});

describe('cap pressure', () => {
  test('lists files from 98% of the cap up to the cap, largest first', () => {
    const files: FileLength[] = [
      { path: 'src/below.ts', lines: 979 },
      { path: 'src/threshold.ts', lines: 980 },
      { path: 'src/at-cap.ts', lines: 1000 },
      { path: 'src/b-near.ts', lines: 990 },
      { path: 'src/a-near.ts', lines: 990 },
      { path: 'src/oversized.ts', lines: 1001 },
    ];

    expect(findFilesNearCap(files)).toEqual([
      { path: 'src/at-cap.ts', lines: 1000 },
      { path: 'src/a-near.ts', lines: 990 },
      { path: 'src/b-near.ts', lines: 990 },
      { path: 'src/threshold.ts', lines: 980 },
    ]);
  });

  test('rounds the threshold up for caps that are not multiples of 50', () => {
    const files: FileLength[] = [
      { path: 'src/below.ts', lines: 97 },
      { path: 'src/at.ts', lines: 98 },
    ];

    expect(findFilesNearCap(files, 99)).toEqual([{ path: 'src/at.ts', lines: 98 }]);
  });

  test('does not change the evaluation of files near the cap', () => {
    const files: FileLength[] = [{ path: 'src/near.ts', lines: 999 }];

    expect(evaluateFileLengths(files, {})).toEqual({ violations: [], currentOversized: [] });
  });

  test('formats the warning with counts, paths and the split-by-responsibility remedy', () => {
    const warning = formatCapPressureWarning([
      { path: 'src/at-cap.ts', lines: 1000 },
      { path: 'src/near.ts', lines: 985 },
    ]);

    expect(warning).toContain('2 file(s) at or above 98% of the 1000-line cap (980+ lines)');
    expect(warning).toContain('  1000  src/at-cap.ts');
    expect(warning).toContain('   985  src/near.ts');
    expect(warning).toContain('does not fail the check');
    expect(warning).toContain('split it by responsibility');
    expect(warning).toContain('do not compress it');
  });
});

describe('planBaselineUpdate', () => {
  test('lowers a shrinking oversized baseline entry', () => {
    const evaluation = evaluateFileLengths([{ path: 'src/legacy.ts', lines: 1100 }], {
      'src/legacy.ts': 1200,
    });

    expect(planBaselineUpdate(evaluation)).toEqual({
      ok: true,
      baseline: { 'src/legacy.ts': 1100 },
    });
  });

  test('removes entries at the maximum and entries for missing files', () => {
    const evaluation = evaluateFileLengths([{ path: 'src/exact.ts', lines: 1000 }], {
      'src/exact.ts': 1200,
      'src/missing.ts': 1200,
    });

    expect(planBaselineUpdate(evaluation)).toEqual({ ok: true, baseline: {} });
  });

  test('creates a path-sorted baseline', () => {
    const evaluation = evaluateFileLengths(
      [
        { path: 'src/z.ts', lines: 1200 },
        { path: 'src/a.ts', lines: 1100 },
      ],
      { 'src/z.ts': 1200, 'src/a.ts': 1300 }
    );

    const plan = planBaselineUpdate(evaluation);

    expect(plan).toEqual({
      ok: true,
      baseline: { 'src/a.ts': 1100, 'src/z.ts': 1200 },
    });
    if (plan.ok) {
      expect(Object.keys(plan.baseline)).toEqual(['src/a.ts', 'src/z.ts']);
    }
  });

  test('refuses a file that grew beyond its baseline', () => {
    const evaluation = evaluateFileLengths([{ path: 'src/legacy.ts', lines: 1201 }], {
      'src/legacy.ts': 1200,
    });

    expect(planBaselineUpdate(evaluation)).toEqual({
      ok: false,
      blockingViolations: [
        { kind: 'grew', path: 'src/legacy.ts', currentLines: 1201, baselineLines: 1200 },
      ],
    });
  });

  test('refuses a newly oversized file', () => {
    const evaluation = evaluateFileLengths([{ path: 'src/new.ts', lines: 1001 }], {});

    expect(planBaselineUpdate(evaluation)).toEqual({
      ok: false,
      blockingViolations: [
        { kind: 'new-oversized', path: 'src/new.ts', currentLines: 1001, maxLines: 1000 },
      ],
    });
  });
});

describe('repository discovery and CLI', () => {
  test('discovers cached and unignored-untracked candidates, then reads their line counts', () => {
    const repositoryRoot = createTemporaryRepository();
    writeFileSync(join(repositoryRoot, '.gitignore'), 'src/ignored.ts\n');
    writeFileSync(join(repositoryRoot, 'src/cached.ts'), 'cached\n');
    writeFileSync(join(repositoryRoot, 'docs/excluded.ts'), 'excluded\n');
    writeFileSync(join(repositoryRoot, 'src/ignored.ts'), 'ignored\n');
    writeFileSync(join(repositoryRoot, 'src/untracked.ts'), 'one\ntwo\n');
    execFileSync('git', ['add', '.gitignore', 'src/cached.ts', 'docs/excluded.ts'], {
      cwd: repositoryRoot,
    });

    const paths = discoverCandidatePaths(repositoryRoot);

    expect(paths).toEqual(['src/cached.ts', 'src/untracked.ts']);
    expect(readFileLengths(repositoryRoot, paths)).toEqual([
      { path: 'src/cached.ts', lines: 1 },
      { path: 'src/untracked.ts', lines: 2 },
    ]);
  });

  test('refuses a Git-listed symlink that resolves outside the repository', () => {
    const repositoryRoot = createTemporaryRepository();
    const outsideDirectory = mkdtempSync(join(tmpdir(), 'file-length-outside-'));
    temporaryDirectories.push(outsideDirectory);
    const outsideFile = join(outsideDirectory, 'outside.ts');
    writeFileSync(outsideFile, 'outside\n');
    symlinkSync(outsideFile, join(repositoryRoot, 'src/escape.ts'));
    execFileSync('git', ['add', 'src/escape.ts'], { cwd: repositoryRoot });

    expect(() => readFileLengths(repositoryRoot, discoverCandidatePaths(repositoryRoot))).toThrow(
      'escapes repository root'
    );
  });

  test('refuses a Git-listed dangling symlink instead of treating it as deleted', () => {
    const repositoryRoot = createTemporaryRepository();
    symlinkSync('missing.ts', join(repositoryRoot, 'src/dangling.ts'));
    execFileSync('git', ['add', 'src/dangling.ts'], { cwd: repositoryRoot });

    expect(() => readFileLengths(repositoryRoot, discoverCandidatePaths(repositoryRoot))).toThrow(
      'dangling symbolic link'
    );
  });

  test.each([
    ['cross-drive', 'D:\\outside.ts'],
    ['UNC', '\\\\server\\share\\outside.ts'],
  ])(
    'refuses a Windows %s real path that path.relative returns as absolute',
    (_kind, pathFromRoot) => {
      const repositoryRoot = createTemporaryRepository();
      const outsideDirectory = mkdtempSync(join(tmpdir(), 'file-length-outside-'));
      temporaryDirectories.push(outsideDirectory);
      const outsideFile = join(outsideDirectory, 'outside.ts');
      writeFileSync(outsideFile, 'outside\n');
      symlinkSync(outsideFile, join(repositoryRoot, 'src/cross-drive.ts'));
      execFileSync('git', ['add', 'src/cross-drive.ts'], { cwd: repositoryRoot });

      pathMock.relativeResult = pathFromRoot;

      expect(() => readFileLengths(repositoryRoot, ['src/cross-drive.ts'])).toThrow(
        'escapes repository root'
      );
    }
  );

  test('reports normal-mode violations through injected diagnostics', () => {
    const repositoryRoot = createTemporaryRepository();
    writeLines(join(repositoryRoot, 'src/legacy.ts'), 1201);
    execFileSync('git', ['add', 'src/legacy.ts'], { cwd: repositoryRoot });
    const baselinePath = join(repositoryRoot, 'baseline.json');
    writeFileSync(baselinePath, '{\n  "src/legacy.ts": 1200\n}\n');
    const stdout: string[] = [];
    const stderr: string[] = [];

    const exitCode = runFileLengthCli({
      repositoryRoot,
      baselinePath,
      stdout: (message) => stdout.push(message),
      stderr: (message) => stderr.push(message),
    });

    expect(exitCode).toBe(1);
    expect(stdout).toEqual([]);
    expect(stderr.join('')).toContain('src/legacy.ts');
    expect(stderr.join('')).toContain('1201');
    expect(stderr.join('')).toContain('1200');
    expect(stderr.join('')).toContain('reduce');
  });

  test('warns about files near the cap without failing the check', () => {
    const repositoryRoot = createTemporaryRepository();
    writeLines(join(repositoryRoot, 'src/near.ts'), 990);
    writeLines(join(repositoryRoot, 'src/small.ts'), 10);
    execFileSync('git', ['add', 'src'], { cwd: repositoryRoot });
    const baselinePath = join(repositoryRoot, 'baseline.json');
    writeFileSync(baselinePath, '{}\n');
    const stdout: string[] = [];
    const stderr: string[] = [];

    const exitCode = runFileLengthCli({
      repositoryRoot,
      baselinePath,
      args: [],
      stdout: (message) => stdout.push(message),
      stderr: (message) => stderr.push(message),
    });

    expect(exitCode).toBe(0);
    expect(stderr).toEqual([]);
    const output = stdout.join('');
    expect(output).toContain('990  src/near.ts');
    expect(output).not.toContain('src/small.ts');
    expect(output).toContain('split it by responsibility');
    expect(output).toContain('File length check passed.');
  });

  test('warns by current length, not baseline status', () => {
    const repositoryRoot = createTemporaryRepository();
    writeLines(join(repositoryRoot, 'src/legacy.ts'), 1200);
    writeLines(join(repositoryRoot, 'src/shrunk.ts'), 990);
    execFileSync('git', ['add', 'src'], { cwd: repositoryRoot });
    const baselinePath = join(repositoryRoot, 'baseline.json');
    writeFileSync(baselinePath, '{\n  "src/legacy.ts": 1200,\n  "src/shrunk.ts": 1100\n}\n');
    const stdout: string[] = [];
    const stderr: string[] = [];

    const exitCode = runFileLengthCli({
      repositoryRoot,
      baselinePath,
      args: [],
      stdout: (message) => stdout.push(message),
      stderr: (message) => stderr.push(message),
    });

    // A baselined file over the cap is a ratchet entry, not near-cap pressure.
    // One that shrank below the cap is still near it, and remains listed after
    // `--update` drops its stale entry, so it is warned about now as well.
    expect(exitCode).toBe(1);
    expect(stdout.join('')).not.toContain('src/legacy.ts');
    expect(stdout.join('')).toContain('990  src/shrunk.ts');
    expect(stderr.join('')).toContain('src/shrunk.ts: 990 lines is below the recorded 1100');
  });

  test('prints no cap pressure warning when every file is well under the cap', () => {
    const repositoryRoot = createTemporaryRepository();
    writeLines(join(repositoryRoot, 'src/small.ts'), 979);
    execFileSync('git', ['add', 'src'], { cwd: repositoryRoot });
    const baselinePath = join(repositoryRoot, 'baseline.json');
    writeFileSync(baselinePath, '{}\n');
    const stdout: string[] = [];

    const exitCode = runFileLengthCli({
      repositoryRoot,
      baselinePath,
      args: [],
      stdout: (message) => stdout.push(message),
    });

    expect(exitCode).toBe(0);
    expect(stdout).toEqual(['File length check passed.\n']);
  });

  test('reports and removes a baseline entry for a tracked file deleted from the working tree', () => {
    const repositoryRoot = createTemporaryRepository();
    const deletedPath = join(repositoryRoot, 'src/deleted.ts');
    writeLines(deletedPath, 1200);
    execFileSync('git', ['add', 'src/deleted.ts'], { cwd: repositoryRoot });
    rmSync(deletedPath);
    const baselinePath = join(repositoryRoot, 'baseline.json');
    writeFileSync(baselinePath, '{\n  "src/deleted.ts": 1200\n}\n');
    const stderr: string[] = [];

    const normalExitCode = runFileLengthCli({
      repositoryRoot,
      baselinePath,
      stdout: () => undefined,
      stderr: (message) => stderr.push(message),
    });
    const updateExitCode = runFileLengthCli({
      repositoryRoot,
      baselinePath,
      args: ['--update'],
      stdout: () => undefined,
    });

    expect(normalExitCode).toBe(1);
    expect(stderr.join('')).toContain('src/deleted.ts: no longer exists');
    expect(updateExitCode).toBe(0);
    expect(readFileSync(baselinePath, 'utf8')).toBe('{}\n');
  });

  test('removes a baseline entry after a staged rename', () => {
    const repositoryRoot = createTemporaryRepository();
    const oldPath = join(repositoryRoot, 'src/old.ts');
    const newPath = join(repositoryRoot, 'src/new.ts');
    writeLines(oldPath, 1000);
    execFileSync('git', ['add', 'src/old.ts'], { cwd: repositoryRoot });
    renameSync(oldPath, newPath);
    execFileSync('git', ['add', '-A'], { cwd: repositoryRoot });
    const baselinePath = join(repositoryRoot, 'baseline.json');
    writeFileSync(baselinePath, '{\n  "src/old.ts": 1200\n}\n');
    const stderr: string[] = [];

    const normalExitCode = runFileLengthCli({
      repositoryRoot,
      baselinePath,
      stdout: () => undefined,
      stderr: (message) => stderr.push(message),
    });
    const updateExitCode = runFileLengthCli({
      repositoryRoot,
      baselinePath,
      args: ['--update'],
      stdout: () => undefined,
    });

    expect(normalExitCode).toBe(1);
    expect(stderr.join('')).toContain('src/old.ts: no longer exists');
    expect(updateExitCode).toBe(0);
    expect(readFileSync(baselinePath, 'utf8')).toBe('{}\n');
  });

  test('removes a baseline entry after an unstaged rename', () => {
    const repositoryRoot = createTemporaryRepository();
    const oldPath = join(repositoryRoot, 'src/old.ts');
    const newPath = join(repositoryRoot, 'src/new.ts');
    writeLines(oldPath, 1000);
    execFileSync('git', ['add', 'src/old.ts'], { cwd: repositoryRoot });
    renameSync(oldPath, newPath);
    const baselinePath = join(repositoryRoot, 'baseline.json');
    writeFileSync(baselinePath, '{\n  "src/old.ts": 1200\n}\n');
    const stderr: string[] = [];

    const normalExitCode = runFileLengthCli({
      repositoryRoot,
      baselinePath,
      stdout: () => undefined,
      stderr: (message) => stderr.push(message),
    });
    const updateExitCode = runFileLengthCli({
      repositoryRoot,
      baselinePath,
      args: ['--update'],
      stdout: () => undefined,
    });

    expect(normalExitCode).toBe(1);
    expect(stderr.join('')).toContain('src/old.ts: no longer exists');
    expect(updateExitCode).toBe(0);
    expect(readFileSync(baselinePath, 'utf8')).toBe('{}\n');
  });

  test('refuses to update a renamed oversized file as new debt', () => {
    const repositoryRoot = createTemporaryRepository();
    const oldPath = join(repositoryRoot, 'src/old.ts');
    const newPath = join(repositoryRoot, 'src/new.ts');
    writeLines(oldPath, 1200);
    execFileSync('git', ['add', 'src/old.ts'], { cwd: repositoryRoot });
    renameSync(oldPath, newPath);
    execFileSync('git', ['add', '-A'], { cwd: repositoryRoot });
    const baselinePath = join(repositoryRoot, 'baseline.json');
    const originalBaseline = '{\n  "src/old.ts": 1200\n}\n';
    writeFileSync(baselinePath, originalBaseline);
    const stderr: string[] = [];

    const normalExitCode = runFileLengthCli({
      repositoryRoot,
      baselinePath,
      stdout: () => undefined,
      stderr: (message) => stderr.push(message),
    });
    const updateExitCode = runFileLengthCli({
      repositoryRoot,
      baselinePath,
      args: ['--update'],
      stderr: (message) => stderr.push(message),
    });

    expect(normalExitCode).toBe(1);
    expect(stderr.join('')).toContain('src/old.ts: no longer exists');
    expect(stderr.join('')).toContain('src/new.ts: 1200 lines exceeds the allowed 1000');
    expect(updateExitCode).toBe(1);
    expect(readFileSync(baselinePath, 'utf8')).toBe(originalBaseline);
  });

  test('does not write an update when a growth violation blocks it', () => {
    const repositoryRoot = createTemporaryRepository();
    writeLines(join(repositoryRoot, 'src/legacy.ts'), 1201);
    execFileSync('git', ['add', 'src/legacy.ts'], { cwd: repositoryRoot });
    const baselinePath = join(repositoryRoot, 'baseline.json');
    const originalBaseline = '{\n  "src/legacy.ts": 1200\n}\n';
    writeFileSync(baselinePath, originalBaseline);
    const stderr: string[] = [];

    const exitCode = runFileLengthCli({
      repositoryRoot,
      baselinePath,
      args: ['--update'],
      stderr: (message) => stderr.push(message),
    });

    expect(exitCode).toBe(1);
    expect(readFileSync(baselinePath, 'utf8')).toBe(originalBaseline);
    expect(stderr.join('')).toContain('src/legacy.ts');
  });

  test('does not write an update when a new oversized file blocks otherwise downward changes', () => {
    const repositoryRoot = createTemporaryRepository();
    writeLines(join(repositoryRoot, 'src/legacy.ts'), 1100);
    writeLines(join(repositoryRoot, 'src/new.ts'), 1001);
    execFileSync('git', ['add', 'src/legacy.ts', 'src/new.ts'], { cwd: repositoryRoot });
    const baselinePath = join(repositoryRoot, 'baseline.json');
    const originalBaseline = '{\n  "src/legacy.ts": 1200\n}\n';
    writeFileSync(baselinePath, originalBaseline);

    const exitCode = runFileLengthCli({
      repositoryRoot,
      baselinePath,
      args: ['--update'],
      stderr: () => undefined,
    });

    expect(exitCode).toBe(1);
    expect(readFileSync(baselinePath, 'utf8')).toBe(originalBaseline);
  });

  test('writes a path-sorted, indented baseline with a final newline for downward updates', () => {
    const repositoryRoot = createTemporaryRepository();
    writeLines(join(repositoryRoot, 'src/a.ts'), 1100);
    writeLines(join(repositoryRoot, 'src/z.ts'), 1200);
    execFileSync('git', ['add', 'src/a.ts', 'src/z.ts'], { cwd: repositoryRoot });
    const baselinePath = join(repositoryRoot, 'baseline.json');
    writeFileSync(baselinePath, '{"src/z.ts":1200,"src/a.ts":1300}');

    const exitCode = runFileLengthCli({
      repositoryRoot,
      baselinePath,
      args: ['--update'],
      stdout: () => undefined,
    });

    expect(exitCode).toBe(0);
    expect(readFileSync(baselinePath, 'utf8')).toBe(
      '{\n  "src/a.ts": 1100,\n  "src/z.ts": 1200\n}\n'
    );
  });

  test('formats every violation with its path, count, and corrective action', () => {
    const diagnostics = formatFileLengthViolations([
      { kind: 'new-oversized', path: 'src/new.ts', currentLines: 1001, maxLines: 1000 },
      { kind: 'grew', path: 'src/grew.ts', currentLines: 1201, baselineLines: 1200 },
      { kind: 'baseline-stale', path: 'src/stale.ts', currentLines: 1100, baselineLines: 1200 },
      { kind: 'baseline-missing', path: 'src/missing.ts', baselineLines: 1200 },
    ]);

    expect(diagnostics).toContain('src/new.ts: 1001 lines exceeds the allowed 1000; reduce');
    expect(diagnostics).toContain('src/grew.ts: 1201 lines exceeds the recorded 1200; reduce');
    expect(diagnostics).toContain('src/stale.ts: 1100 lines is below the recorded 1200; run');
    expect(diagnostics).toContain(
      'src/missing.ts: no longer exists but has a recorded 1200-line baseline; run'
    );
  });

  test.each([
    ['malformed JSON', '{ not json'],
    ['zero', '{"src/legacy.ts":0}'],
    ['maximum', '{"src/legacy.ts":1000}'],
    ['fractional count', '{"src/legacy.ts":1000.5}'],
    ['unsafe path', '{"../legacy.ts":1200}'],
  ])('rejects a baseline with %s', (_description, baselineContents) => {
    const repositoryRoot = createTemporaryRepository();
    const baselinePath = join(repositoryRoot, 'baseline.json');
    writeFileSync(baselinePath, baselineContents);
    const stderr: string[] = [];

    const exitCode = runFileLengthCli({
      repositoryRoot,
      baselinePath,
      stderr: (message) => stderr.push(message),
    });

    expect(exitCode).toBe(1);
    expect(stderr.join('')).toContain('Invalid file length baseline');
  });

  test('prints usage for unknown arguments', () => {
    const stderr: string[] = [];

    const exitCode = runFileLengthCli({
      args: ['--unexpected'],
      stderr: (message) => stderr.push(message),
    });

    expect(exitCode).toBe(1);
    expect(stderr.join('')).toContain('Usage:');
  });
});
