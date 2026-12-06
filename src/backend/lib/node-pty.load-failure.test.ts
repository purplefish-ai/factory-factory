import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';

const fixture = vi.hoisted(() => ({ packageRoot: '', loadError: new Error('unset') }));
vi.mock('node:module', () => ({
  createRequire: () =>
    Object.assign(
      (id: string) => {
        throw id === 'node-pty' ? fixture.loadError : new Error(`Unexpected require: ${id}`);
      },
      { resolve: () => join(fixture.packageRoot, 'package.json') }
    ),
}));

import { loadNodePty } from './node-pty';

const temporaryDirectories: string[] = [];

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

/** An installed node-pty whose native module fails to load. */
function brokenNodePty(withPrebuild: boolean) {
  const packageRoot = mkdtempSync(join(tmpdir(), 'node-pty-load-failure-'));
  temporaryDirectories.push(packageRoot);
  writeFileSync(join(packageRoot, 'package.json'), '{"name":"node-pty"}');
  if (withPrebuild) {
    mkdirSync(join(packageRoot, 'prebuilds', `${process.platform}-${process.arch}`), {
      recursive: true,
    });
  }
  fixture.packageRoot = packageRoot;
  fixture.loadError = new Error('Failed to load native module: pty.node');
  return fixture.loadError;
}

it('asks to allow node-pty install script when no prebuild covers the platform', () => {
  const cause = brokenNodePty(false);
  expect(() => loadNodePty()).toThrow(
    expect.objectContaining({
      message:
        'node-pty could not load its native module, so terminals cannot start: Failed to load native module: pty.node. ' +
        `node-pty has no ${process.platform}-${process.arch} prebuild, so its install script compiles the module, and npm 12 skips that script unless allowed: reinstall with "--allow-scripts=node-pty".`,
      cause,
    })
  );
});

it('asks for a reinstall when a prebuild exists but does not load', () => {
  brokenNodePty(true);
  expect(() => loadNodePty()).toThrow(
    'Failed to load native module: pty.node. Reinstall Factory Factory to restore node-pty.'
  );
});
