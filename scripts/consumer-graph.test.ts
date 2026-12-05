import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  classifyDrift,
  dependencyPath,
  installedGraph,
  installedIds,
  installedVersionAt,
  lockedProductionGraph,
  type Platform,
  parsePnpmLock,
  renderDrift,
  selectorPackageName,
  supportsPlatform,
} from './consumer-graph';

const temporaryDirectories: string[] = [];
afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

const linux: Platform = { os: 'linux', cpu: 'x64', libc: 'glibc' };
const mac: Platform = { os: 'darwin', cpu: 'arm64' };

// The root importer needs `a` (with a peer suffix), the aliased platform
// binaries of `cli`, and `peered`, whose required peer `react` comes from the
// snapshot and whose optional peer `types` only a development dependency
// provides. `musl-only` installs only on linux-musl.
const LOCKFILE = `lockfileVersion: '9.0'

settings:
  autoInstallPeers: true

overrides:
  '@prisma/config>effect': 3.22.1
  undici@^7: 7.30.1
  lodash: 4.18.1

patchedDependencies:
  braces@3.0.3: 495c564c

importers:

  .:
    dependencies:
      a:
        specifier: ^1.0.0
        version: 1.0.0(zod@4.0.0)
      cli:
        specifier: 2.0.0
        version: 2.0.0
      peered:
        specifier: 1.0.0
        version: 1.0.0(react@19.0.0)(types@1.0.0)
    optionalDependencies:
      musl-only:
        specifier: 1.0.0
        version: 1.0.0
    devDependencies:
      types:
        specifier: 1.0.0
        version: 1.0.0

packages:

  a@1.0.0:
    resolution: {integrity: sha512-a}
    peerDependencies:
      zod: ^4
  effect@3.22.1:
    resolution: {integrity: sha512-e}
  zod@4.0.0:
    resolution: {integrity: sha512-z}
  braces@3.0.3:
    resolution: {integrity: sha512-b}
  cli@2.0.0:
    resolution: {integrity: sha512-c}
  cli@2.0.0-darwin-arm64:
    resolution: {integrity: sha512-cd}
    cpu: [arm64]
    os: [darwin]
  cli@2.0.0-linux-x64:
    resolution: {integrity: sha512-cl}
    cpu: [x64]
    os: [linux]
  peered@1.0.0:
    resolution: {integrity: sha512-p}
    peerDependencies:
      react: ^19
      types: ^1
    peerDependenciesMeta:
      types:
        optional: true
  react@19.0.0:
    resolution: {integrity: sha512-r}
  types@1.0.0:
    resolution: {integrity: sha512-t}
  musl-only@1.0.0:
    resolution: {integrity: sha512-m}
    libc: [musl]

snapshots:

  a@1.0.0(zod@4.0.0):
    dependencies:
      effect: 3.22.1
      zod: 4.0.0
      braces: 3.0.3(patch_hash=495c564c)

  effect@3.22.1: {}

  zod@4.0.0: {}

  braces@3.0.3(patch_hash=495c564c): {}

  cli@2.0.0:
    optionalDependencies:
      cli-darwin-arm64: cli@2.0.0-darwin-arm64
      cli-linux-x64: cli@2.0.0-linux-x64

  cli@2.0.0-darwin-arm64:
    optional: true

  cli@2.0.0-linux-x64:
    optional: true

  peered@1.0.0(react@19.0.0)(types@1.0.0):
    dependencies:
      react: 19.0.0
      types: 1.0.0

  react@19.0.0: {}

  types@1.0.0: {}

  musl-only@1.0.0: {}
`;

describe('locked production closure', () => {
  it('follows production edges, aliases and required peers for the platform only', () => {
    const graph = lockedProductionGraph(parsePnpmLock(LOCKFILE), linux);
    expect([...graph.ids].toSorted()).toEqual([
      'a@1.0.0',
      'braces@3.0.3',
      'cli@2.0.0',
      'cli@2.0.0-linux-x64',
      'effect@3.22.1',
      'peered@1.0.0',
      'react@19.0.0',
      'zod@4.0.0',
    ]);
    // The other platform gets its own binary; neither gets the dev-only optional peer.
    const darwin = lockedProductionGraph(parsePnpmLock(LOCKFILE), mac);
    expect(darwin.ids.has('cli@2.0.0-darwin-arm64')).toBe(true);
    expect(darwin.ids.has('cli@2.0.0-linux-x64')).toBe(false);
    expect(darwin.ids.has('types@1.0.0')).toBe(false);
    expect(darwin.ids.has('musl-only@1.0.0')).toBe(false);
    expect(
      lockedProductionGraph(parsePnpmLock(LOCKFILE), { ...linux, libc: 'musl' }).ids.has(
        'musl-only@1.0.0'
      )
    ).toBe(true);
  });

  it('names the packages the checkout overrides or patches', () => {
    const graph = lockedProductionGraph(parsePnpmLock(LOCKFILE), linux);
    expect([...graph.overridden].toSorted()).toEqual(['effect', 'lodash', 'undici']);
    expect([...graph.patched]).toEqual(['braces']);
  });

  it('reads the project document when pnpm prepends an environment document', () => {
    const environment = `---\nlockfileVersion: '9.0'\nimporters:\n  .:\n    packageManagerDependencies: {}\n`;
    const graph = lockedProductionGraph(parsePnpmLock(`${environment}---\n${LOCKFILE}`), linux);
    expect(graph.ids.has('a@1.0.0')).toBe(true);
  });

  it('rejects dependencies it cannot compare and snapshots the lockfile lacks', () => {
    const linked = LOCKFILE.replace('version: 2.0.0\n', 'version: link:../cli\n');
    expect(() => lockedProductionGraph(parsePnpmLock(linked), linux)).toThrow(
      'cli resolves to link:../cli in pnpm-lock.yaml'
    );
    const missing = LOCKFILE.replace('  react@19.0.0: {}\n', '');
    expect(() => lockedProductionGraph(parsePnpmLock(missing), linux)).toThrow(
      'pnpm-lock.yaml has no package and snapshot for react@19.0.0'
    );
    expect(() => lockedProductionGraph({ lockfileVersion: '6.0' }, linux)).toThrow();
  });

  it('follows npm platform semantics, including negation and libc outside Linux', () => {
    expect(supportsPlatform({ os: ['!win32'] }, linux)).toBe(true);
    expect(supportsPlatform({ os: ['!linux'] }, linux)).toBe(false);
    expect(supportsPlatform({ os: ['linux'], cpu: ['arm64'] }, linux)).toBe(false);
    expect(supportsPlatform({ libc: ['glibc'] }, mac)).toBe(false);
  });

  it('extracts the package an override selector or patch key targets', () => {
    expect(selectorPackageName('@prisma/config>effect')).toBe('effect');
    expect(selectorPackageName('undici@^7')).toBe('undici');
    expect(selectorPackageName('@modelcontextprotocol/sdk>ajv')).toBe('ajv');
    expect(selectorPackageName('@anthropic-ai/sdk')).toBe('@anthropic-ai/sdk');
    expect(selectorPackageName('a>@scope/b@1')).toBe('@scope/b');
    expect(selectorPackageName('braces@3.0.3')).toBe('braces');
  });
});

/** A consumer project with factory-factory installed the way npm lays it out. */
function consumer(packages: Record<string, Record<string, unknown>>) {
  const root = mkdtempSync(join(tmpdir(), 'ff-consumer-graph-'));
  temporaryDirectories.push(root);
  const write = (path: string, manifest: Record<string, unknown>) => {
    mkdirSync(join(root, path), { recursive: true });
    writeFileSync(join(root, path, 'package.json'), JSON.stringify(manifest));
  };
  write('', { name: 'consumer', version: '0.0.0', dependencies: { 'factory-factory': '*' } });
  for (const [path, manifest] of Object.entries(packages)) {
    write(path, manifest);
  }
  return root;
}

const INSTALLED = {
  'node_modules/factory-factory': {
    name: 'factory-factory',
    version: '1.0.0',
    dependencies: { a: '^1.0.0', '@scope/b': '^1.0.0' },
    optionalDependencies: { 'cli-win32-x64': '1.0.0' },
  },
  'node_modules/a': {
    name: 'a',
    version: '1.0.0',
    dependencies: { c: '^2.0.0' },
    peerDependencies: { react: '^19', types: '^1' },
    peerDependenciesMeta: { types: { optional: true } },
  },
  'node_modules/a/node_modules/c': { name: 'c', version: '2.0.0' },
  'node_modules/@scope/b': { name: '@scope/b', version: '1.0.0', dependencies: { c: '^1.0.0' } },
  'node_modules/c': { name: 'c', version: '1.0.0', dependencies: { a: '^1.0.0' } },
  'node_modules/react': { name: 'react', version: '19.0.0' },
  // Installed but not reachable from factory-factory.
  'node_modules/stray': { name: 'stray', version: '1.0.0' },
};

describe('installed tree', () => {
  it('resolves nested copies the way Node does and skips missing optional packages', () => {
    const graph = installedGraph(consumer(INSTALLED), 'factory-factory');
    expect([...installedIds(graph)].toSorted()).toEqual([
      '@scope/b@1.0.0',
      'a@1.0.0',
      'c@1.0.0',
      'c@2.0.0',
      'react@19.0.0',
    ]);
    expect(graph.missing).toEqual([]);
  });

  it('gives the shortest dependency path to an installed location', () => {
    const graph = installedGraph(consumer(INSTALLED), 'factory-factory');
    expect(dependencyPath(graph, 'node_modules/a/node_modules/c')).toEqual([
      'factory-factory@1.0.0',
      'a@1.0.0',
      'c@2.0.0',
    ]);
    expect(dependencyPath(graph, 'node_modules/c')).toEqual([
      'factory-factory@1.0.0',
      '@scope/b@1.0.0',
      'c@1.0.0',
    ]);
    expect(dependencyPath(graph, 'node_modules/stray')).toBeNull();
    expect(dependencyPath(graph, 'node_modules/absent')).toBeNull();
    expect(installedVersionAt(graph, 'node_modules/a/node_modules/c')).toBe('2.0.0');
    expect(installedVersionAt(graph, 'node_modules/absent')).toBeNull();
  });

  it('reports a required dependency or peer that is not installed', () => {
    const { 'node_modules/react': _react, ...withoutReact } = INSTALLED;
    const graph = installedGraph(consumer(withoutReact), 'factory-factory');
    expect(graph.missing).toEqual(['a@1.0.0 → react']);
  });

  it('fails when the package itself is not installed', () => {
    expect(() => installedGraph(consumer({}), 'factory-factory')).toThrow(
      'factory-factory is not installed'
    );
  });
});

describe('drift classification', () => {
  const locked = {
    ids: new Set(['a@1.0.0', 'c@2.0.0', 'effect@3.22.1', 'braces@3.0.3', 'gone@1.0.0']),
    overridden: new Set(['effect']),
    patched: new Set(['braces']),
  };
  const installed = new Set(['a@1.0.0', 'c@1.0.0', 'c@2.0.0', 'effect@3.20.0', 'new@1.0.0']);

  it('separates version differences from packages only one side has', () => {
    const report = classifyDrift(installed, locked);
    expect(report.matching).toBe(1);
    expect(report.versionDifferences).toEqual([
      {
        name: 'c',
        installed: ['1.0.0', '2.0.0'],
        locked: ['2.0.0'],
        overridden: false,
        patched: false,
      },
      {
        name: 'effect',
        installed: ['3.20.0'],
        locked: ['3.22.1'],
        overridden: true,
        patched: false,
      },
    ]);
    expect(report.onlyInstalled.map((entry) => entry.name)).toEqual(['new']);
    expect(report.onlyLocked).toEqual([
      { name: 'braces', installed: [], locked: ['3.0.3'], overridden: false, patched: true },
      { name: 'gone', installed: [], locked: ['1.0.0'], overridden: false, patched: false },
    ]);
  });

  it('renders every difference and marks the checkout-only mitigations', () => {
    const markdown = renderDrift(classifyDrift(installed, locked), {
      subject: '`factory-factory@1.0.0`',
      lockfile: 'pnpm-lock.yaml at v1.0.0',
      platform: linux,
      missing: ['a@1.0.0 → react'],
    });
    expect(markdown).toContain(
      'on linux-x64-glibc, compared with the production closure of pnpm-lock.yaml at v1.0.0'
    );
    expect(markdown).toContain('This report never fails the run.');
    expect(markdown).toContain(
      '- Of these, overridden or patched in the checkout (npm users get neither): 2'
    );
    expect(markdown).toContain('| `effect` | 3.20.0 | 3.22.1 | overridden in the checkout |');
    expect(markdown).toContain('| `braces` | — | 3.0.3 | patched in the checkout |');
    expect(markdown).toContain('| `new` | 1.0.0 | — |  |');
    expect(markdown).toContain('`a@1.0.0 → react`');
  });

  it('reports no tables when the graphs agree', () => {
    const markdown = renderDrift(
      classifyDrift(new Set(['a@1.0.0']), { ...locked, ids: new Set(['a@1.0.0']) }),
      {
        subject: 'x',
        lockfile: 'y',
        platform: mac,
        missing: [],
      }
    );
    expect(markdown).toContain('- Same versions: 1');
    expect(markdown).not.toContain('###');
  });
});
