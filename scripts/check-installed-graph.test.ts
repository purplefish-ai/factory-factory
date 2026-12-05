import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { afterEach, expect, it } from 'vitest';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }
});

// `a` needs `c` (nested under it) and optionally `b`, which no CI platform installs.
const SHRINKWRAP = {
  lockfileVersion: 3,
  packages: {
    '': { name: 'factory-factory', version: '1.0.0', dependencies: { a: '^1.0.0' } },
    'node_modules/a': {
      version: '1.0.0',
      dependencies: { c: '^2.0.0' },
      optionalDependencies: { b: '1.0.0' },
    },
    'node_modules/a/node_modules/c': { version: '2.0.0' },
    'node_modules/b': { version: '1.0.0', optional: true, os: ['aix'] },
  },
};

function installed(packages: Record<string, Record<string, unknown>>) {
  const root = mkdtempSync(join(tmpdir(), 'ff-installed-graph-'));
  roots.push(root);
  const write = (path: string, manifest: Record<string, unknown>) => {
    mkdirSync(join(root, path), { recursive: true });
    writeFileSync(join(root, path, 'package.json'), JSON.stringify(manifest));
  };
  write('', { name: 'factory-factory', version: '1.0.0', dependencies: { a: '^1.0.0' } });
  writeFileSync(join(root, 'npm-shrinkwrap.json'), JSON.stringify(SHRINKWRAP));
  for (const [path, manifest] of Object.entries(packages)) {
    write(path, manifest);
  }
  // The check validates with the installed package's own Zod.
  symlinkSync(
    dirname(realpathSync(resolve('node_modules/zod/package.json'))),
    join(root, 'node_modules/zod'),
    'junction'
  );
  return spawnSync(process.execPath, [resolve('scripts/check-installed-graph.mjs'), root], {
    encoding: 'utf8',
    timeout: 30_000,
  });
}

const a = {
  name: 'a',
  version: '1.0.0',
  dependencies: { c: '^2.0.0' },
  optionalDependencies: { b: '1.0.0' },
};

it('accepts the tree Node resolves when it is what the shrinkwrap installs here', () => {
  const result = installed({
    'node_modules/a': a,
    'node_modules/a/node_modules/c': { name: 'c', version: '2.0.0' },
  });
  expect(result.status, result.stderr).toBe(0);
  expect(result.stdout).toContain(
    'Installed dependency graph matches npm-shrinkwrap.json (2 packages'
  );
});

it('rejects a tree npm resolved afresh', () => {
  const result = installed({
    'node_modules/a': a,
    'node_modules/c': { name: 'c', version: '2.1.0' },
  });
  expect(result.status).not.toBe(0);
  expect(result.stderr).toContain('Installed c@2.1.0, which the shrinkwrap does not list');
  expect(result.stderr).toContain('The shrinkwrap lists c@2.0.0, which is not installed');
});

// npm 11 installs every platform package a dependency's shrinkwrap lists.
it('rejects an installed package this platform cannot use', () => {
  const result = installed({
    'node_modules/a': a,
    'node_modules/a/node_modules/c': { name: 'c', version: '2.0.0' },
    'node_modules/b': { name: 'b', version: '1.0.0', os: ['aix'] },
  });
  expect(result.status).not.toBe(0);
  expect(result.stderr).toContain('Installed b@1.0.0, which this platform cannot use');
});

it('rejects a missing required dependency', () => {
  const result = installed({ 'node_modules/a': a });
  expect(result.status).not.toBe(0);
  expect(result.stderr).toContain('a@1.0.0 requires c');
});
