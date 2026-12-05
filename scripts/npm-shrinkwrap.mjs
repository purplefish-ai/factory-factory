// The published npm-shrinkwrap.json reproduces the production graph of the
// reviewed pnpm lockfile. npm resolves the package's dependencies itself (so it
// places packages and records os/cpu/libc the way it will install them), under
// overrides that pin every dependency edge to the version pnpm locked.
// verifyShrinkwrap then compares the result with the lockfile, edge by edge
// and per platform, and rejects any divergence. See
// docs/npm-package-security.md#published-dependency-graph.
import { execFile } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isDeepStrictEqual, promisify } from 'node:util';
import { z } from 'zod';
import {
  lockPackageName,
  manifestEdges,
  PLATFORMS,
  platformClosure,
  platformLabel,
  resolveLockPath,
  shrinkwrapPlatformPackages,
} from './shrinkwrap-graph.mjs';

export const SHRINKWRAP_FILE = 'npm-shrinkwrap.json';
export const REGISTRY = 'https://registry.npmjs.org/';

const stringMap = z.record(z.string(), z.string());
const platformFields = {
  os: z.array(z.string()).optional(),
  cpu: z.array(z.string()).optional(),
  libc: z.array(z.string()).optional(),
};
const pnpmLockSchema = z.object({
  lockfileVersion: z.literal('9.0'),
  importers: z.looseObject({
    '.': z.looseObject({
      dependencies: z
        .record(z.string(), z.object({ specifier: z.string(), version: z.string() }))
        .optional(),
      optionalDependencies: z.unknown().optional(),
    }),
  }),
  packages: z.record(
    z.string(),
    z.looseObject({
      resolution: z.record(z.string(), z.unknown()),
      peerDependencies: stringMap.optional(),
      peerDependenciesMeta: z
        .record(z.string(), z.looseObject({ optional: z.boolean().optional() }))
        .optional(),
      ...platformFields,
    })
  ),
  snapshots: z.record(
    z.string(),
    z.looseObject({
      dependencies: stringMap.optional(),
      optionalDependencies: stringMap.optional(),
    })
  ),
});
export const manifestSchema = z.looseObject({
  name: z.string().min(1),
  version: z.string().min(1),
  dependencies: stringMap,
});
const lockEntrySchema = z.looseObject({
  name: z.string().optional(),
  version: z.string().optional(),
  resolved: z.string().optional(),
  integrity: z.string().optional(),
  dependencies: stringMap.optional(),
  optionalDependencies: stringMap.optional(),
  peerDependencies: stringMap.optional(),
  peerDependenciesMeta: z
    .record(z.string(), z.looseObject({ optional: z.boolean().optional() }))
    .optional(),
  ...platformFields,
});
const npmLockSchema = z.looseObject({
  name: z.string(),
  version: z.string(),
  lockfileVersion: z.literal(3),
  packages: z.record(z.string(), lockEntrySchema),
});

/** A pnpm snapshot key or package id without its peer suffix: `name@version`. */
function packageId(snapshot) {
  const suffix = snapshot.indexOf('(');
  return suffix < 0 ? snapshot : snapshot.slice(0, suffix);
}

function splitId(id) {
  const at = id.indexOf('@', 1);
  return { name: id.slice(0, at), version: id.slice(at + 1) };
}

// pnpm writes a dependency as its version, or as `name@version` for an alias.
function snapshotKey(edgeName, version) {
  if (/^\d/.test(version)) {
    return `${edgeName}@${version}`;
  }
  if (/^(?:@[^/@]+\/)?[^/@]+@\d/.test(version)) {
    return version;
  }
  throw new Error(
    `${edgeName} resolves to ${version}; only registry versions and npm aliases can be shrinkwrapped`
  );
}

function sameEdges(left, right) {
  const sorted = (edges) => [...edges].sort(([a], [b]) => a.localeCompare(b));
  return isDeepStrictEqual(sorted(left), sorted(right));
}

/**
 * The production graph pnpm locked for the root importer: its dependencies
 * (with their specifiers) and every package reachable through dependencies,
 * optional dependencies and required peers. An optional peer is kept as an
 * edge only when the production graph contains its target: npm never installs
 * one, so a target pnpm took from development dependencies is absent for npm
 * users. A required peer that pnpm satisfied from a development dependency
 * stays, because npm must install it too.
 */
export function productionGraph(lockfile) {
  const lock = pnpmLockSchema.parse(lockfile);
  const importer = lock.importers['.'];
  if (importer.optionalDependencies !== undefined) {
    throw new Error('Root optionalDependencies are not supported in the published shrinkwrap');
  }
  const roots = new Map();
  const queue = [];
  for (const [name, { specifier, version }] of Object.entries(importer.dependencies ?? {})) {
    const snapshot = snapshotKey(name, version);
    roots.set(name, { id: packageId(snapshot), specifier });
    queue.push(snapshot);
  }
  const snapshots = new Map();
  while (queue.length > 0) {
    const snapshot = queue.pop();
    if (snapshots.has(snapshot)) {
      continue;
    }
    const id = packageId(snapshot);
    const metadata = lock.packages[id];
    const entry = lock.snapshots[snapshot];
    if (!(metadata && entry)) {
      throw new Error(`pnpm-lock.yaml has no package and snapshot for ${snapshot}`);
    }
    const { integrity, ...location } = metadata.resolution;
    if (typeof integrity !== 'string' || Object.keys(location).length > 0) {
      throw new Error(`${id} is not a registry package; the published shrinkwrap cannot pin it`);
    }
    const edges = new Map();
    for (const [field, optional] of [
      ['dependencies', false],
      ['optionalDependencies', true],
    ]) {
      for (const [name, version] of Object.entries(entry[field] ?? {})) {
        const target = snapshotKey(name, version);
        const optionalPeer =
          metadata.peerDependencies?.[name] !== undefined &&
          metadata.peerDependenciesMeta?.[name]?.optional === true;
        edges.set(name, { id: packageId(target), optional, optionalPeer });
        if (!optionalPeer) {
          queue.push(target);
        }
      }
    }
    snapshots.set(snapshot, {
      id,
      ...splitId(id),
      integrity,
      os: metadata.os,
      cpu: metadata.cpu,
      libc: metadata.libc,
      edges,
    });
  }
  const packages = new Map();
  for (const node of snapshots.values()) {
    packages.set(node.id, node);
  }
  for (const node of snapshots.values()) {
    for (const [name, edge] of node.edges) {
      if (edge.optionalPeer && !packages.has(edge.id)) {
        node.edges.delete(name);
      }
    }
  }
  for (const node of snapshots.values()) {
    if (!sameEdges(packages.get(node.id).edges, node.edges)) {
      throw new Error(
        `${node.id} has pnpm snapshots that resolve its dependencies differently; one shrinkwrap entry cannot reproduce both`
      );
    }
  }
  return { roots, packages };
}

function specFor(edgeName, id) {
  const { name, version } = splitId(id);
  return name === edgeName ? version : `npm:${id}`;
}

/**
 * The package.json npm resolves in a scratch directory: the production
 * dependencies at their locked versions, and overrides that pin each edge
 * name globally when every dependent locks the same package, or under each
 * dependent otherwise.
 */
export function npmProject(manifest, graph) {
  const targets = new Map();
  const addTarget = (name, id) => targets.set(name, (targets.get(name) ?? new Set()).add(id));
  for (const [name, { id }] of graph.roots) {
    addTarget(name, id);
  }
  for (const node of graph.packages.values()) {
    for (const [name, { id }] of node.edges) {
      addTarget(name, id);
    }
  }
  const overrides = {};
  for (const [name, ids] of [...targets].sort(([a], [b]) => a.localeCompare(b))) {
    if (ids.size === 1) {
      overrides[name] = specFor(name, [...ids][0]);
    }
  }
  for (const [parent, node] of [...graph.packages].sort(([a], [b]) => a.localeCompare(b))) {
    const scoped = Object.fromEntries(
      [...node.edges]
        .filter(([name]) => targets.get(name).size > 1)
        .map(([name, { id }]) => [name, specFor(name, id)])
    );
    if (Object.keys(scoped).length === 0) {
      continue;
    }
    // npm applies the first rule matching a package, so a global pin of the
    // parent itself would hide a separate `name@version` rule: nest the pin as ".".
    const { name } = splitId(parent);
    const key = overrides[name] === specFor(name, parent) ? name : parent;
    overrides[key] = key === name ? { '.': overrides[name], ...scoped } : scoped;
  }
  return {
    name: manifest.name,
    version: manifest.version,
    private: true,
    dependencies: Object.fromEntries(
      [...graph.roots].map(([name, { id }]) => [name, specFor(name, id)])
    ),
    overrides,
  };
}

// The npm running this lifecycle resolves the graph; outside one, the npm on PATH.
function npmCommand() {
  const execPath = process.env.npm_execpath;
  if (execPath && /npm-cli\.c?js$/.test(execPath)) {
    return [process.execPath, [execPath]];
  }
  return [process.platform === 'win32' ? 'npm.cmd' : 'npm', []];
}

/** npm's package-lock.json for `project`, resolved in a scratch directory against `registry`. */
export async function resolveWithNpm(project, registry = REGISTRY) {
  const directory = mkdtempSync(join(tmpdir(), 'ff-shrinkwrap-'));
  try {
    writeFileSync(join(directory, 'package.json'), `${JSON.stringify(project, null, 2)}\n`);
    const userConfig = join(directory, 'user.npmrc');
    const globalConfig = join(directory, 'global.npmrc');
    writeFileSync(userConfig, '');
    writeFileSync(globalConfig, '');
    // Neither the pack lifecycle's settings (dry-run, prefix) nor a user's
    // registry, peer or placement options may change the resolved graph.
    const env = Object.fromEntries(
      Object.entries(process.env).filter(([key]) => !key.toLowerCase().startsWith('npm_'))
    );
    const [command, prefix] = npmCommand();
    const npm = promisify(execFile)(
      command,
      [
        ...prefix,
        'install',
        '--package-lock-only',
        '--ignore-scripts',
        '--no-audit',
        '--no-fund',
        `--registry=${registry}`,
        `--userconfig=${userConfig}`,
        `--globalconfig=${globalConfig}`,
        '--install-strategy=hoisted',
        '--legacy-peer-deps=false',
        '--strict-peer-deps=false',
      ],
      { cwd: directory, env, shell: process.platform === 'win32', maxBuffer: 16 * 1024 * 1024 }
    );
    // npm pack prints the tarball name on stdout, so npm's own output goes to stderr.
    npm.child.stdout?.pipe(process.stderr);
    npm.child.stderr?.pipe(process.stderr);
    await npm;
    return JSON.parse(readFileSync(join(directory, 'package-lock.json'), 'utf8'));
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

/**
 * The publishable shrinkwrap from npm's lock of the scratch project: its root
 * describes the published manifest (with its dependency ranges and without
 * development dependencies) instead of the scratch project's pins.
 */
export function shrinkwrapFromLock(lockfile, manifest) {
  const lock = npmLockSchema.parse(lockfile);
  const { '': _scratchRoot, ...packages } = lock.packages;
  return {
    name: manifest.name,
    version: manifest.version,
    lockfileVersion: 3,
    requires: true,
    packages: {
      '': { name: manifest.name, version: manifest.version, dependencies: manifest.dependencies },
      ...packages,
    },
  };
}

function tarballUrl(registry, { name, version }) {
  return `${registry}${name}/-/${name.slice(name.lastIndexOf('/') + 1)}-${version}.tgz`;
}

const LOCK_PATH =
  /^node_modules\/(?:@[^/]+\/)?[^/@][^/]*(?:\/node_modules\/(?:@[^/]+\/)?[^/@][^/]*)*$/;
const FORBIDDEN_FLAGS = ['dev', 'devOptional', 'link', 'inBundle', 'extraneous'];

function graphPlatformPackages(graph, platform) {
  const edgesOf = (id) =>
    id === ''
      ? [...graph.roots].map(([name, { id: target }]) => ({ name, optional: false, target }))
      : [...graph.packages.get(id).edges]
          .filter(([, edge]) => !edge.optionalPeer)
          .map(([name, edge]) => ({ name, optional: edge.optional, target: edge.id }));
  const { visited, errors } = platformClosure(
    {
      start: [''],
      edgesOf,
      fieldsOf: (id) => graph.packages.get(id),
      labelOf: (id) => id || 'the package',
    },
    platform
  );
  visited.delete('');
  return { ids: visited, errors };
}

function verifyRoot(shrinkwrap, graph, manifest) {
  const problems = [];
  const root = shrinkwrap.packages[''];
  if (
    shrinkwrap.name !== manifest.name ||
    shrinkwrap.version !== manifest.version ||
    root?.name !== manifest.name ||
    root?.version !== manifest.version
  ) {
    problems.push(`The shrinkwrap does not describe ${manifest.name}@${manifest.version}`);
  }
  if (!isDeepStrictEqual(root?.dependencies, manifest.dependencies)) {
    problems.push('The shrinkwrap root dependencies differ from package.json');
  }
  for (const field of ['devDependencies', 'optionalDependencies', 'peerDependencies']) {
    if (root?.[field] !== undefined) {
      problems.push(`The shrinkwrap root lists ${field}`);
    }
  }
  for (const name of new Set([...Object.keys(manifest.dependencies), ...graph.roots.keys()])) {
    const locked = graph.roots.get(name);
    if (locked?.specifier !== manifest.dependencies[name]) {
      problems.push(
        `package.json requests ${name}@${manifest.dependencies[name] ?? '(nothing)'}, but pnpm-lock.yaml locked ${locked?.specifier ?? 'nothing'}`
      );
      continue;
    }
    const path = resolveLockPath(shrinkwrap.packages, '', name);
    const installed = path && idAt(shrinkwrap.packages, path);
    if (installed !== locked.id) {
      problems.push(`${name} resolves to ${installed ?? 'nothing'}, pnpm locked ${locked.id}`);
    }
  }
  return problems;
}

function idAt(packages, path) {
  return `${lockPackageName(path, packages[path])}@${packages[path].version}`;
}

function verifyEntry(packages, path, node, registry) {
  const entry = packages[path];
  const problems = [];
  if (entry.integrity !== node.integrity) {
    problems.push(`${path}: integrity ${entry.integrity} differs from pnpm's ${node.integrity}`);
  }
  if (entry.resolved !== tarballUrl(registry, node)) {
    problems.push(`${path}: resolved ${entry.resolved}, expected ${tarballUrl(registry, node)}`);
  }
  for (const field of ['os', 'cpu', 'libc']) {
    if (!isDeepStrictEqual(entry[field], node[field])) {
      problems.push(`${path}: ${field} ${JSON.stringify(entry[field])} differs from pnpm's`);
    }
  }
  if ((node.os || node.cpu || node.libc) && entry.optional !== true) {
    problems.push(`${path}: platform-specific ${node.id} is not optional`);
  }
  for (const flag of FORBIDDEN_FLAGS) {
    if (entry[flag] !== undefined) {
      problems.push(`${path}: unexpected ${flag} entry`);
    }
  }
  const declared = new Map(manifestEdges(entry).map((edge) => [edge.name, edge]));
  const names = new Set([
    ...declared.keys(),
    ...Object.keys(entry.peerDependencies ?? {}),
    ...node.edges.keys(),
  ]);
  for (const name of names) {
    const target = resolveLockPath(packages, path, name);
    const installed = target && idAt(packages, target);
    const locked = node.edges.get(name);
    if (locked) {
      if (installed !== locked.id) {
        problems.push(
          `${path}: ${name} resolves to ${installed ?? 'nothing'}, pnpm locked ${locked.id}`
        );
      }
    } else if (installed !== null || declared.get(name)?.optional === false) {
      // An optional peer pnpm left unresolved must stay unresolved for npm too.
      problems.push(`${path}: ${name} resolves to ${installed ?? 'nothing'}, pnpm locked nothing`);
    }
  }
  return problems;
}

/**
 * Compares a shrinkwrap with the pnpm production graph and the published
 * manifest. Returns every divergence: root metadata, the name@version set,
 * integrity, tarball URLs, platform fields, each dependency edge as Node
 * resolves it from the entry's location, and each platform's install set.
 */
export function verifyShrinkwrap(input, graph, manifest, registry = REGISTRY) {
  const parsed = npmLockSchema.safeParse(input);
  if (!parsed.success) {
    return { problems: [`Malformed shrinkwrap: ${z.prettifyError(parsed.error)}`], platforms: [] };
  }
  const shrinkwrap = parsed.data;
  const { packages } = shrinkwrap;
  const problems = verifyRoot(shrinkwrap, graph, manifest);
  const found = new Set();
  for (const path of Object.keys(packages)) {
    if (path === '') {
      continue;
    }
    if (!LOCK_PATH.test(path)) {
      problems.push(`${path}: not a registry package location`);
      continue;
    }
    const id = idAt(packages, path);
    const node = graph.packages.get(id);
    if (!node) {
      problems.push(`${path}: ${id} is not in the pnpm production graph`);
      continue;
    }
    found.add(id);
    problems.push(...verifyEntry(packages, path, node, registry));
  }
  for (const id of graph.packages.keys()) {
    if (!found.has(id)) {
      problems.push(`${id} from pnpm-lock.yaml is missing from the shrinkwrap`);
    }
  }
  const platforms = [];
  for (const platform of PLATFORMS) {
    const label = platformLabel(platform);
    const shipped = shrinkwrapPlatformPackages(shrinkwrap, platform);
    const locked = graphPlatformPackages(graph, platform);
    problems.push(...[...shipped.errors, ...locked.errors].map((error) => `${label}: ${error}`));
    for (const id of shipped.ids) {
      if (!locked.ids.has(id)) {
        problems.push(`${label}: npm installs ${id}, which pnpm does not`);
      }
    }
    for (const id of locked.ids) {
      if (!shipped.ids.has(id)) {
        problems.push(`${label}: pnpm installs ${id}, which npm does not`);
      }
    }
    platforms.push({ label, packages: shipped.ids.size });
  }
  return { problems, platforms };
}
