// Checks, in an installed copy of the package, that the dependency tree Node
// resolves from it is exactly what the package's npm-shrinkwrap.json installs
// on this platform. check-production-artifact.mjs separately proves that the
// shrinkwrap matches pnpm-lock.yaml; together they show npm installed the
// reviewed graph. Runs in consumer jobs, so it uses only Node built-ins and the
// installed package's own Zod.
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import {
  manifestEdges,
  platformClosure,
  shrinkwrapPlatformPackages,
  supportsPlatform,
} from './shrinkwrap-graph.mjs';

const directory = process.argv[2];
if (!directory) {
  throw new Error('Expected the installed factory-factory package directory');
}
const packageRoot = realpathSync(directory);
const { z } = createRequire(join(packageRoot, 'package.json'))('zod');
const stringMap = z.record(z.string(), z.string());
const manifestSchema = z.looseObject({
  name: z.string(),
  version: z.string(),
  dependencies: stringMap.optional(),
  optionalDependencies: stringMap.optional(),
  peerDependencies: stringMap.optional(),
  peerDependenciesMeta: z
    .record(z.string(), z.looseObject({ optional: z.boolean().optional() }))
    .optional(),
  os: z.array(z.string()).optional(),
  cpu: z.array(z.string()).optional(),
  libc: z.array(z.string()).optional(),
});
const shrinkwrapSchema = z.looseObject({
  packages: z.record(z.string(), manifestSchema.partial()),
});

function readManifest(packageDirectory) {
  return manifestSchema.parse(
    JSON.parse(readFileSync(join(packageDirectory, 'package.json'), 'utf8'))
  );
}

// npm detects libc the same way on Linux.
const platform = {
  os: process.platform,
  cpu: process.arch,
  ...(process.platform === 'linux'
    ? { libc: process.report.getReport().header.glibcVersionRuntime ? 'glibc' : 'musl' }
    : {}),
};

// Node's lookup from a package directory, through every ancestor node_modules.
function resolveInstalled(from, name) {
  let base = from;
  while (true) {
    const candidate = join(base, 'node_modules', name);
    if (existsSync(join(candidate, 'package.json'))) {
      return realpathSync(candidate);
    }
    const parent = dirname(base);
    if (parent === base) {
      return null;
    }
    base = parent;
  }
}

const manifests = new Map();
function manifestAt(packageDirectory) {
  if (!manifests.has(packageDirectory)) {
    manifests.set(packageDirectory, readManifest(packageDirectory));
  }
  return manifests.get(packageDirectory);
}

// npm 11 skips no platform package listed in a dependency's shrinkwrap, so
// packages this platform cannot use are installed too; report them.
const misplaced = new Set();
const { visited, errors } = platformClosure(
  {
    start: [packageRoot],
    edgesOf: (packageDirectory) =>
      manifestEdges(manifestAt(packageDirectory)).map((edge) => {
        const target = resolveInstalled(packageDirectory, edge.name);
        if (target !== null && !supportsPlatform(manifestAt(target), platform)) {
          const { name, version } = manifestAt(target);
          misplaced.add(`${name}@${version}`);
        }
        return { ...edge, target };
      }),
    fieldsOf: manifestAt,
    labelOf: (packageDirectory) => {
      const { name, version } = manifestAt(packageDirectory);
      return `${name}@${version}`;
    },
  },
  platform
);
visited.delete(packageRoot);
const installed = new Set(
  [...visited].map((packageDirectory) => {
    const { name, version } = manifestAt(packageDirectory);
    return `${name}@${version}`;
  })
);
const shrinkwrap = shrinkwrapSchema.parse(
  JSON.parse(readFileSync(resolve(packageRoot, 'npm-shrinkwrap.json'), 'utf8'))
);
const expected = shrinkwrapPlatformPackages(shrinkwrap, platform);
const problems = [
  ...[...misplaced].map((id) => `Installed ${id}, which this platform cannot use`),
  ...errors,
  ...expected.errors,
  ...[...installed]
    .filter((id) => !expected.ids.has(id))
    .map((id) => `Installed ${id}, which the shrinkwrap does not list for this platform`),
  ...[...expected.ids]
    .filter((id) => !installed.has(id))
    .map((id) => `The shrinkwrap lists ${id}, which is not installed`),
];
if (problems.length > 0) {
  throw new Error(
    `The installed dependency graph diverges from npm-shrinkwrap.json:\n${problems.join('\n')}`
  );
}
console.log(
  `Installed dependency graph matches npm-shrinkwrap.json (${installed.size} packages on ${process.platform}-${process.arch}${platform.libc ? `-${platform.libc}` : ''})`
);
