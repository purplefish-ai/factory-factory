// A small production graph with the cases the shrinkwrap must reproduce: two
// versions of one package, an override outside its dependent's range (`fixed`
// is requested at 1.0.0 and locked at 1.0.1, like Prisma's Effect pin), a
// required peer, an optional peer pnpm took from development dependencies, and
// platform packages installed through npm aliases.
import { createHash } from 'node:crypto';

export const FIXTURE_REGISTRY = 'https://registry.npmjs.org/';

export function integrity(id: string) {
  return `sha512-${createHash('sha512').update(id).digest('base64')}`;
}

function tarball(registry: string, name: string, version: string) {
  return `${registry}${name}/-/${name}-${version}.tgz`;
}

export const manifest = {
  name: 'factory-factory',
  version: '1.2.3',
  dependencies: { 'app-a': '^1.0.0', 'app-b': '1.0.0', shared: '^2.0.0' },
  devDependencies: { devtool: '1.0.0' },
};

const resolution = (id: string) => ({ resolution: { integrity: integrity(id) } });

export function pnpmLock() {
  return {
    lockfileVersion: '9.0',
    importers: {
      '.': {
        dependencies: {
          'app-a': { specifier: '^1.0.0', version: '1.0.0(host@1.0.0)' },
          'app-b': { specifier: '1.0.0', version: '1.0.0(devtool@1.0.0)' },
          shared: { specifier: '^2.0.0', version: '2.0.0' },
        },
        devDependencies: { devtool: { specifier: '1.0.0', version: '1.0.0' } },
      },
    },
    packages: {
      'app-a@1.0.0': { ...resolution('app-a@1.0.0'), peerDependencies: { host: '*' } },
      'app-b@1.0.0': {
        ...resolution('app-b@1.0.0'),
        peerDependencies: { devtool: '*' },
        peerDependenciesMeta: { devtool: { optional: true } },
      },
      'shared@1.0.0': resolution('shared@1.0.0'),
      'shared@2.0.0': resolution('shared@2.0.0'),
      'host@1.0.0': resolution('host@1.0.0'),
      'fixed@1.0.1': resolution('fixed@1.0.1'),
      'devtool@1.0.0': resolution('devtool@1.0.0'),
      'native@1.0.0-darwin-arm64': {
        ...resolution('native@1.0.0-darwin-arm64'),
        os: ['darwin'],
        cpu: ['arm64'],
      },
      'native@1.0.0-linux-x64-musl': {
        ...resolution('native@1.0.0-linux-x64-musl'),
        os: ['linux'],
        cpu: ['x64'],
        libc: ['musl'],
      },
    },
    snapshots: {
      'app-a@1.0.0(host@1.0.0)': {
        dependencies: { fixed: '1.0.1', host: '1.0.0', shared: '2.0.0' },
      },
      'app-b@1.0.0(devtool@1.0.0)': {
        dependencies: { devtool: '1.0.0', shared: '1.0.0' },
        optionalDependencies: {
          'native-darwin-arm64': 'native@1.0.0-darwin-arm64',
          'native-linux-x64-musl': 'native@1.0.0-linux-x64-musl',
        },
      },
      'shared@1.0.0': {},
      'shared@2.0.0': {},
      'host@1.0.0': {},
      'fixed@1.0.1': {},
      'devtool@1.0.0': {},
      'native@1.0.0-darwin-arm64': { optional: true },
      'native@1.0.0-linux-x64-musl': { optional: true },
    },
  };
}

/** Registry manifests for every version the fixture registry offers, newer releases included. */
export function registryVersions(registry: string) {
  const version = (name: string, value: string, fields: Record<string, unknown> = {}) => ({
    name,
    version: value,
    ...fields,
    dist: { tarball: tarball(registry, name, value), integrity: integrity(`${name}@${value}`) },
  });
  const appB = {
    dependencies: { shared: '^1.0.0' },
    optionalDependencies: {
      'native-darwin-arm64': 'npm:native@1.0.0-darwin-arm64',
      'native-linux-x64-musl': 'npm:native@1.0.0-linux-x64-musl',
    },
    peerDependencies: { devtool: '*' },
    peerDependenciesMeta: { devtool: { optional: true } },
  };
  return [
    version('app-a', '1.0.0', {
      dependencies: { fixed: '1.0.0', shared: '^2.0.0' },
      peerDependencies: { host: '*' },
    }),
    version('app-b', '1.0.0', appB),
    version('shared', '1.0.0'),
    version('shared', '1.0.1'),
    version('shared', '2.0.0'),
    version('shared', '2.1.0'),
    version('host', '1.0.0'),
    version('host', '1.1.0'),
    version('fixed', '1.0.0'),
    version('fixed', '1.0.1'),
    version('devtool', '1.0.0'),
    version('native', '1.0.0-darwin-arm64', { os: ['darwin'], cpu: ['arm64'] }),
    version('native', '1.0.0-linux-x64-musl', { os: ['linux'], cpu: ['x64'], libc: ['musl'] }),
  ];
}

/** The shrinkwrap npm lays out for the fixture graph. */
export function matchingShrinkwrap(registry = FIXTURE_REGISTRY) {
  const entry = (name: string, value: string, fields: Record<string, unknown> = {}) => ({
    version: value,
    resolved: tarball(registry, name, value),
    integrity: integrity(`${name}@${value}`),
    ...fields,
  });
  return {
    name: manifest.name,
    version: manifest.version,
    lockfileVersion: 3,
    requires: true,
    packages: {
      '': { name: manifest.name, version: manifest.version, dependencies: manifest.dependencies },
      'node_modules/app-a': entry('app-a', '1.0.0', {
        dependencies: { fixed: '1.0.0', shared: '^2.0.0' },
        peerDependencies: { host: '*' },
      }),
      'node_modules/app-b': entry('app-b', '1.0.0', {
        dependencies: { shared: '^1.0.0' },
        optionalDependencies: {
          'native-darwin-arm64': 'npm:native@1.0.0-darwin-arm64',
          'native-linux-x64-musl': 'npm:native@1.0.0-linux-x64-musl',
        },
        peerDependencies: { devtool: '*' },
        peerDependenciesMeta: { devtool: { optional: true } },
      }),
      'node_modules/app-b/node_modules/shared': entry('shared', '1.0.0'),
      'node_modules/fixed': entry('fixed', '1.0.1'),
      'node_modules/host': entry('host', '1.0.0', { peer: true }),
      'node_modules/native-darwin-arm64': {
        name: 'native',
        ...entry('native', '1.0.0-darwin-arm64', {
          optional: true,
          os: ['darwin'],
          cpu: ['arm64'],
        }),
      },
      'node_modules/native-linux-x64-musl': {
        name: 'native',
        ...entry('native', '1.0.0-linux-x64-musl', {
          optional: true,
          os: ['linux'],
          cpu: ['x64'],
          libc: ['musl'],
        }),
      },
      'node_modules/shared': entry('shared', '2.0.0'),
    } as Record<string, Record<string, unknown>>,
  };
}
