import { createServer } from 'node:http';
import { describe, expect, it } from 'vitest';
import {
  npmProject,
  productionGraph,
  resolveWithNpm,
  shrinkwrapFromLock,
  verifyShrinkwrap,
} from './npm-shrinkwrap.mjs';
import {
  manifest,
  matchingShrinkwrap,
  pnpmLock,
  registryVersions,
} from './npm-shrinkwrap.test-fixtures';
import { supportsPlatform } from './shrinkwrap-graph.mjs';

const MATCHING_PLATFORMS = [
  { label: 'darwin-arm64', packages: 7 },
  { label: 'darwin-x64', packages: 6 },
  { label: 'linux-x64-glibc', packages: 6 },
  { label: 'linux-x64-musl', packages: 7 },
  { label: 'linux-arm64-glibc', packages: 6 },
  { label: 'linux-arm64-musl', packages: 6 },
  { label: 'win32-x64', packages: 6 },
  { label: 'win32-arm64', packages: 6 },
];

describe('productionGraph', () => {
  it('follows dependencies, required peers and aliased platform packages from the root importer', () => {
    const graph = productionGraph(pnpmLock());
    expect([...graph.packages.keys()].sort()).toEqual([
      'app-a@1.0.0',
      'app-b@1.0.0',
      'fixed@1.0.1',
      'host@1.0.0',
      'native@1.0.0-darwin-arm64',
      'native@1.0.0-linux-x64-musl',
      'shared@1.0.0',
      'shared@2.0.0',
    ]);
    expect(graph.roots.get('app-a')).toEqual({ id: 'app-a@1.0.0', specifier: '^1.0.0' });
    // npm never installs an optional peer, so one pnpm satisfied from development dependencies is gone.
    expect(graph.packages.get('app-b@1.0.0')?.edges.has('devtool')).toBe(false);
    expect(graph.packages.get('app-b@1.0.0')?.edges.get('native-linux-x64-musl')).toEqual({
      id: 'native@1.0.0-linux-x64-musl',
      optional: true,
      optionalPeer: false,
    });
  });

  it('rejects packages npm cannot pin from the registry', () => {
    const tarball = pnpmLock();
    tarball.packages['fixed@1.0.1'] = {
      resolution: { tarball: 'https://example.com/fixed.tgz' },
    } as never;
    expect(() => productionGraph(tarball)).toThrow('fixed@1.0.1 is not a registry package');

    const linked = pnpmLock();
    linked.snapshots['app-a@1.0.0(host@1.0.0)'].dependencies.fixed = 'link:../fixed';
    expect(() => productionGraph(linked)).toThrow('only registry versions and npm aliases');
  });

  it('rejects one package version locked with two different dependency sets', () => {
    const lock = pnpmLock();
    Object.assign(lock.snapshots, {
      'app-a@1.0.0(host@1.1.0)': {
        dependencies: { fixed: '1.0.1', host: '1.1.0', shared: '2.0.0' },
      },
      'host@1.1.0': {},
    });
    Object.assign(lock.packages, { 'host@1.1.0': { resolution: { integrity: 'sha512-x' } } });
    lock.snapshots['app-b@1.0.0(devtool@1.0.0)'].dependencies = {
      devtool: '1.0.0',
      shared: '1.0.0',
      'app-a': '1.0.0(host@1.1.0)',
    } as never;
    expect(() => productionGraph(lock)).toThrow('app-a@1.0.0 has pnpm snapshots');
  });

  it('rejects root optional dependencies it does not reproduce', () => {
    const lock = pnpmLock();
    Object.assign(lock.importers['.'], { optionalDependencies: {} });
    expect(() => productionGraph(lock)).toThrow('Root optionalDependencies');
  });
});

describe('npmProject', () => {
  it('pins each edge globally, or under each dependent when dependents lock different versions', () => {
    expect(npmProject(manifest, productionGraph(pnpmLock()))).toEqual({
      name: 'factory-factory',
      version: '1.2.3',
      private: true,
      dependencies: { 'app-a': '1.0.0', 'app-b': '1.0.0', shared: '2.0.0' },
      overrides: {
        'app-a': { '.': '1.0.0', shared: '2.0.0' },
        'app-b': { '.': '1.0.0', shared: '1.0.0' },
        fixed: '1.0.1',
        host: '1.0.0',
        'native-darwin-arm64': 'npm:native@1.0.0-darwin-arm64',
        'native-linux-x64-musl': 'npm:native@1.0.0-linux-x64-musl',
      },
    });
  });
});

describe('shrinkwrapFromLock', () => {
  it('describes the published manifest at the root, without the scratch pins or development dependencies', () => {
    const lock = matchingShrinkwrap();
    lock.packages[''] = {
      name: 'factory-factory',
      version: '1.2.3',
      dependencies: { shared: '2.0.0' },
    };
    const shrinkwrap = shrinkwrapFromLock(lock, manifest);
    expect(shrinkwrap.packages['']).toEqual({
      name: 'factory-factory',
      version: '1.2.3',
      dependencies: manifest.dependencies,
    });
    expect(Object.keys(shrinkwrap.packages)[0]).toBe('');
  });
});

describe('verifyShrinkwrap', () => {
  const verify = (shrinkwrap: unknown, packageJson = manifest) =>
    verifyShrinkwrap(shrinkwrap, productionGraph(pnpmLock()), packageJson);

  it('accepts the graph pnpm locked and reports what each platform installs', () => {
    expect(verify(matchingShrinkwrap())).toEqual({ problems: [], platforms: MATCHING_PLATFORMS });
  });

  type Packages = ReturnType<typeof matchingShrinkwrap>['packages'];
  it.each<[string, (packages: Packages) => void, string[]]>([
    [
      'a newer release than pnpm locked',
      (packages) => {
        packages['node_modules/shared'] = { ...packages['node_modules/shared'], version: '2.1.0' };
      },
      [
        'node_modules/shared: shared@2.1.0 is not in the pnpm production graph',
        'shared@2.0.0 from pnpm-lock.yaml is missing from the shrinkwrap',
      ],
    ],
    [
      'a package outside the production graph',
      (packages) => {
        packages['node_modules/effect'] = { version: '3.20.0' };
      },
      ['node_modules/effect: effect@3.20.0 is not in the pnpm production graph'],
    ],
    [
      'a different integrity',
      (packages) => {
        packages['node_modules/host'] = { ...packages['node_modules/host'], integrity: 'sha512-x' };
      },
      ["node_modules/host: integrity sha512-x differs from pnpm's"],
    ],
    [
      'a tarball outside the registry',
      (packages) => {
        packages['node_modules/host'] = {
          ...packages['node_modules/host'],
          resolved: 'https://example.com/host.tgz',
        };
      },
      ['node_modules/host: resolved https://example.com/host.tgz'],
    ],
    [
      'missing platform fields',
      (packages) => {
        const { libc: _libc, ...entry } = packages['node_modules/native-linux-x64-musl'] ?? {};
        packages['node_modules/native-linux-x64-musl'] = entry;
      },
      [
        "node_modules/native-linux-x64-musl: libc undefined differs from pnpm's",
        'linux-x64-glibc: npm installs native@1.0.0-linux-x64-musl, which pnpm does not',
      ],
    ],
    [
      'a required platform package',
      (packages) => {
        packages['node_modules/native-darwin-arm64'] = {
          ...packages['node_modules/native-darwin-arm64'],
          optional: undefined,
        };
      },
      [
        'node_modules/native-darwin-arm64: platform-specific native@1.0.0-darwin-arm64 is not optional',
      ],
    ],
    [
      'a development entry',
      (packages) => {
        packages['node_modules/fixed'] = { ...packages['node_modules/fixed'], dev: true };
      },
      ['node_modules/fixed: unexpected dev entry'],
    ],
    [
      'a dependent wired to the other version',
      (packages) => {
        packages['node_modules/app-a/node_modules/shared'] = {
          ...packages['node_modules/app-b/node_modules/shared'],
        };
        Reflect.deleteProperty(packages, 'node_modules/app-b/node_modules/shared');
      },
      [
        'node_modules/app-a: shared resolves to shared@1.0.0, pnpm locked shared@2.0.0',
        'node_modules/app-b: shared resolves to shared@2.0.0, pnpm locked shared@1.0.0',
      ],
    ],
    [
      'an optional peer npm can see but pnpm left unresolved',
      (packages) => {
        packages['node_modules/devtool'] = { ...packages['node_modules/fixed'] };
      },
      ['node_modules/app-b: devtool resolves to devtool@1.0.1, pnpm locked nothing'],
    ],
    [
      'a missing required peer',
      (packages) => {
        Reflect.deleteProperty(packages, 'node_modules/host');
      },
      [
        'node_modules/app-a: host resolves to nothing, pnpm locked host@1.0.0',
        'darwin-arm64: node_modules/app-a requires host, which darwin-arm64 cannot install',
      ],
    ],
    [
      'a linked package',
      (packages) => {
        packages['../local'] = { version: '1.0.0' };
      },
      ['../local: not a registry package location'],
    ],
    [
      'root development dependencies',
      (packages) => {
        packages[''] = { ...packages[''], devDependencies: { devtool: '1.0.0' } };
      },
      ['The shrinkwrap root lists devDependencies'],
    ],
  ])('rejects %s', (_case, mutate, expected) => {
    const shrinkwrap = matchingShrinkwrap();
    mutate(shrinkwrap.packages);
    const { problems } = verify(shrinkwrap);
    for (const problem of expected) {
      expect(
        problems.some((line) => line.startsWith(problem)),
        problems.join('\n')
      ).toBe(true);
    }
  });

  it('rejects a package.json that pnpm-lock.yaml does not describe', () => {
    const drifted = { ...manifest, dependencies: { ...manifest.dependencies, shared: '^2.1.0' } };
    const shrinkwrap = matchingShrinkwrap();
    shrinkwrap.packages[''] = { ...shrinkwrap.packages[''], dependencies: drifted.dependencies };
    expect(verify(shrinkwrap, drifted).problems).toEqual([
      'package.json requests shared@^2.1.0, but pnpm-lock.yaml locked ^2.0.0',
    ]);
  });

  it('rejects a shrinkwrap for another version or a malformed one', () => {
    expect(verify({ ...matchingShrinkwrap(), version: '1.2.2' }).problems).toEqual([
      'The shrinkwrap does not describe factory-factory@1.2.3',
    ]);
    expect(verify({ packages: [] }).problems[0]).toMatch(/^Malformed shrinkwrap/);
  });
});

it('applies npm platform rules: negation, positive lists and Linux-only libc', () => {
  const linuxMusl = { os: 'linux', cpu: 'x64', libc: 'musl' };
  expect(supportsPlatform({ os: ['!win32'] }, linuxMusl)).toBe(true);
  expect(supportsPlatform({ os: ['!linux'] }, linuxMusl)).toBe(false);
  expect(supportsPlatform({ cpu: ['arm64'] }, linuxMusl)).toBe(false);
  expect(supportsPlatform({ libc: ['musl'] }, linuxMusl)).toBe(true);
  expect(supportsPlatform({ libc: ['glibc'] }, linuxMusl)).toBe(false);
  expect(supportsPlatform({ libc: ['musl'] }, { os: 'darwin', cpu: 'x64' })).toBe(false);
});

describe('npm resolution against a fixture registry', () => {
  async function withRegistry(run: (registry: string) => Promise<void>) {
    let registry = '';
    const server = createServer((request, response) => {
      const name = decodeURIComponent((request.url ?? '/').slice(1));
      const versions = registryVersions(registry).filter((version) => version.name === name);
      if (versions.length === 0) {
        response.writeHead(404).end('{}');
        return;
      }
      response.setHeader('content-type', 'application/json');
      response.end(
        JSON.stringify({
          name,
          'dist-tags': { latest: versions.at(-1)?.version },
          versions: Object.fromEntries(versions.map((version) => [version.version, version])),
        })
      );
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') {
      throw new Error('Expected a fixture registry port');
    }
    registry = `http://127.0.0.1:${address.port}/`;
    try {
      await run(registry);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  }

  it('resolves the pinned project to exactly the locked graph', async () => {
    await withRegistry(async (registry) => {
      const graph = productionGraph(pnpmLock());
      const shrinkwrap = shrinkwrapFromLock(
        await resolveWithNpm(npmProject(manifest, graph), registry),
        manifest
      );
      expect(verifyShrinkwrap(shrinkwrap, graph, manifest, registry)).toEqual({
        problems: [],
        platforms: MATCHING_PLATFORMS,
      });
      expect(shrinkwrap.packages).toMatchObject({
        'node_modules/fixed': { version: '1.0.1' },
        'node_modules/native-linux-x64-musl': { name: 'native', optional: true, libc: ['musl'] },
      });
    });
  }, 60_000);

  it('reports the divergence of an unconstrained resolution', async () => {
    await withRegistry(async (registry) => {
      const graph = productionGraph(pnpmLock());
      const { name, version, dependencies } = manifest;
      const shrinkwrap = shrinkwrapFromLock(
        await resolveWithNpm({ name, version, dependencies }, registry),
        manifest
      );
      const { problems } = verifyShrinkwrap(shrinkwrap, graph, manifest, registry);
      expect(problems).toEqual(
        expect.arrayContaining([
          'node_modules/fixed: fixed@1.0.0 is not in the pnpm production graph',
          'node_modules/shared: shared@2.1.0 is not in the pnpm production graph',
          'node_modules/host: host@1.1.0 is not in the pnpm production graph',
        ])
      );
    });
  }, 60_000);
});
