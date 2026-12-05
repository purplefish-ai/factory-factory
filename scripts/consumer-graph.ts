/**
 * The two dependency graphs the consumer audit compares: the production closure
 * pnpm locked for this checkout, and the tree npm installed for a user from the
 * published (or packed) package. npm resolves a dependency's transitive ranges
 * afresh and ignores the checkout's lockfile, overrides and patches, so the two
 * can differ. See docs/npm-package-security.md#published-dependency-graph.
 */
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { parseAllDocuments } from 'yaml';
import { z } from 'zod';

export interface Platform {
  os: string;
  cpu: string;
  libc?: 'glibc' | 'musl';
}

/** This machine, as npm describes it when it checks a package's os/cpu/libc. */
export function currentPlatform(): Platform {
  if (process.platform !== 'linux') {
    return { os: process.platform, cpu: process.arch };
  }
  const header = z
    .object({ header: z.object({ glibcVersionRuntime: z.string().optional() }) })
    .parse(process.report.getReport());
  return {
    os: process.platform,
    cpu: process.arch,
    libc: header.header.glibcVersionRuntime ? 'glibc' : 'musl',
  };
}

export function platformLabel({ os, cpu, libc }: Platform): string {
  return libc ? `${os}-${cpu}-${libc}` : `${os}-${cpu}`;
}

// npm-install-checks semantics: `!value` excludes, any positive entry must match.
function listAllows(list: string[] | undefined, value: string): boolean {
  if (!list) {
    return true;
  }
  if (list.includes(`!${value}`)) {
    return false;
  }
  const positive = list.filter((item) => !item.startsWith('!'));
  return positive.length === 0 || positive.includes(value);
}

interface PlatformFields {
  os?: string[];
  cpu?: string[];
  libc?: string[];
}

/** Whether npm installs a package with these os/cpu/libc fields on `platform`. */
export function supportsPlatform(fields: PlatformFields, platform: Platform): boolean {
  if (!(listAllows(fields.os, platform.os) && listAllows(fields.cpu, platform.cpu))) {
    return false;
  }
  if (!fields.libc) {
    return true;
  }
  // npm fails a libc constraint anywhere but Linux.
  return platform.os === 'linux' && listAllows(fields.libc, platform.libc ?? '');
}

const stringMap = z.record(z.string(), z.string());
const importerDependencies = z
  .record(z.string(), z.looseObject({ specifier: z.string(), version: z.string() }))
  .optional();
const pnpmLockSchema = z.looseObject({
  lockfileVersion: z.literal('9.0'),
  // Only the selectors are read; a value can be any version or range.
  overrides: z.record(z.string(), z.unknown()).optional(),
  patchedDependencies: z.record(z.string(), z.unknown()).optional(),
  importers: z.looseObject({
    '.': z.looseObject({
      dependencies: importerDependencies,
      optionalDependencies: importerDependencies,
    }),
  }),
  packages: z.record(
    z.string(),
    z.looseObject({
      peerDependencies: stringMap.optional(),
      peerDependenciesMeta: z
        .record(z.string(), z.looseObject({ optional: z.boolean().optional() }))
        .optional(),
      os: z.array(z.string()).optional(),
      cpu: z.array(z.string()).optional(),
      libc: z.array(z.string()).optional(),
    })
  ),
  snapshots: z.record(
    z.string(),
    z
      .looseObject({
        dependencies: stringMap.optional(),
        optionalDependencies: stringMap.optional(),
      })
      // pnpm writes a snapshot without dependencies as `{}`; YAML reads an empty one as null.
      .nullable()
  ),
});

/** `name@version` with the package's real name (not an alias folder name). */
export function packageId(name: string, version: string): string {
  return `${name}@${version}`;
}

export function splitPackageId(id: string): { name: string; version: string } {
  const at = id.indexOf('@', 1);
  return { name: id.slice(0, at), version: id.slice(at + 1) };
}

/** A package name from a pnpm override selector or patch key: `a>b@^2` → `b`. */
export function selectorPackageName(selector: string): string {
  const last = selector.slice(selector.lastIndexOf('>') + 1);
  const at = last.indexOf('@', 1);
  return at < 0 ? last : last.slice(0, at);
}

// pnpm writes a dependency as its version, or as `name@version` for an alias.
function snapshotKey(edgeName: string, version: string): string {
  if (/^\d/.test(version)) {
    return `${edgeName}@${version}`;
  }
  if (/^(?:@[^/@]+\/)?[^/@]+@\d/.test(version)) {
    return version;
  }
  throw new Error(
    `${edgeName} resolves to ${version} in pnpm-lock.yaml; only registry versions and npm aliases are compared`
  );
}

/** A snapshot key or package id without its peer suffix. */
function withoutPeers(snapshot: string): string {
  const suffix = snapshot.indexOf('(');
  return suffix < 0 ? snapshot : snapshot.slice(0, suffix);
}

export interface LockedGraph {
  /** Every `name@version` npm would install on the platform if it honoured the lockfile. */
  ids: Set<string>;
  /** Packages the repository's pnpm overrides select, by name. */
  overridden: Set<string>;
  /** Packages the repository patches locally, by name. */
  patched: Set<string>;
}

/** Parses pnpm-lock.yaml text; pnpm 12 can prepend a separate package-manager document. */
export function parsePnpmLock(text: string): unknown {
  const documents = parseAllDocuments(text);
  for (const document of documents) {
    if (document.errors.length > 0) {
      throw new Error(`pnpm-lock.yaml does not parse: ${document.errors[0]?.message}`);
    }
  }
  // The project's own document comes last.
  const project = documents.at(-1);
  if (project === undefined) {
    throw new Error('pnpm-lock.yaml is empty');
  }
  return project.toJS();
}

/**
 * The production closure pnpm locked for the root importer on `platform`: its
 * dependencies and optional dependencies, and every package reachable through
 * dependencies, optional dependencies and required peers. Optional peers are
 * not followed, because npm never installs one; packages unsupported on the
 * platform are skipped, as npm skips them.
 */
export function lockedProductionGraph(lockfile: unknown, platform: Platform): LockedGraph {
  const lock = pnpmLockSchema.parse(lockfile);
  const importer = lock.importers['.'];
  const queue = [importer.dependencies, importer.optionalDependencies].flatMap((dependencies) =>
    Object.entries(dependencies ?? {}).map(([name, { version }]) => snapshotKey(name, version))
  );
  const visited = new Set<string>();
  const ids = new Set<string>();
  while (queue.length > 0) {
    const snapshot = queue.pop() ?? '';
    if (visited.has(snapshot)) {
      continue;
    }
    visited.add(snapshot);
    const id = withoutPeers(snapshot);
    const metadata = lock.packages[id];
    if (!(metadata && snapshot in lock.snapshots)) {
      throw new Error(`pnpm-lock.yaml has no package and snapshot for ${snapshot}`);
    }
    if (supportsPlatform(metadata, platform)) {
      ids.add(id);
      queue.push(...installableSnapshots(metadata, lock.snapshots[snapshot]));
    }
  }
  return {
    ids,
    overridden: new Set(Object.keys(lock.overrides ?? {}).map(selectorPackageName)),
    patched: new Set(Object.keys(lock.patchedDependencies ?? {}).map(selectorPackageName)),
  };
}

type PnpmLock = z.infer<typeof pnpmLockSchema>;

/** The snapshots a locked package's dependencies resolve to, except optional peers. */
function installableSnapshots(
  metadata: PnpmLock['packages'][string],
  entry: PnpmLock['snapshots'][string] | undefined
): string[] {
  const optionalPeer = (name: string) =>
    metadata.peerDependencies?.[name] !== undefined &&
    metadata.peerDependenciesMeta?.[name]?.optional === true;
  return [entry?.dependencies, entry?.optionalDependencies].flatMap((dependencies) =>
    Object.entries(dependencies ?? {})
      .filter(([name]) => !optionalPeer(name))
      .map(([name, version]) => snapshotKey(name, version))
  );
}

const manifestSchema = z.looseObject({
  name: z.string().min(1),
  version: z.string().min(1),
  dependencies: stringMap.optional(),
  optionalDependencies: stringMap.optional(),
  peerDependencies: stringMap.optional(),
  peerDependenciesMeta: z
    .record(z.string(), z.looseObject({ optional: z.boolean().optional() }))
    .optional(),
});
type Manifest = z.infer<typeof manifestSchema>;

export function readManifest(packageDirectory: string): Manifest {
  return manifestSchema.parse(
    JSON.parse(readFileSync(join(packageDirectory, 'package.json'), 'utf8'))
  );
}

interface InstalledNode {
  name: string;
  version: string;
  /** The directory that first required this one on a shortest path, or null for the root. */
  parent: string | null;
}

export interface InstalledGraph {
  /** The consumer project the package was installed into. */
  projectDirectory: string;
  /** The installed package's own directory. */
  rootDirectory: string;
  /** Every package directory reachable from the root, keyed by real path. */
  nodes: Map<string, InstalledNode>;
  /** Required dependencies Node cannot resolve, as `dependent → name`. */
  missing: string[];
}

/** Dependencies, optional dependencies and required peers; npm installs no optional peer. */
function manifestEdges(manifest: Manifest): Array<{ name: string; optional: boolean }> {
  const optionalPeer = (name: string) => manifest.peerDependenciesMeta?.[name]?.optional === true;
  return [
    ...Object.keys(manifest.dependencies ?? {}).map((name) => ({ name, optional: false })),
    ...Object.keys(manifest.optionalDependencies ?? {}).map((name) => ({ name, optional: true })),
    ...Object.keys(manifest.peerDependencies ?? {})
      .filter((name) => !optionalPeer(name))
      .map((name) => ({ name, optional: false })),
  ];
}

// Node's lookup from a package directory through each ancestor node_modules,
// stopping at the consumer project so nothing outside the install is counted.
function resolveInstalled(projectDirectory: string, from: string, name: string): string | null {
  let base = from;
  while (true) {
    const candidate = join(base, 'node_modules', name);
    if (existsSync(join(candidate, 'package.json'))) {
      return realpathSync(candidate);
    }
    const parent = dirname(base);
    if (base === projectDirectory || parent === base) {
      return null;
    }
    base = parent;
  }
}

/**
 * The tree Node resolves from `packageName` in a consumer project, breadth
 * first so each package records a shortest dependency path. Follows
 * dependencies, optional dependencies and required peers; a missing optional
 * dependency is one npm skipped for this platform.
 */
export function installedGraph(projectDirectory: string, packageName: string): InstalledGraph {
  const project = realpathSync(projectDirectory);
  const rootDirectory = resolveInstalled(project, project, packageName);
  if (rootDirectory === null) {
    throw new Error(`${packageName} is not installed in ${projectDirectory}`);
  }
  const nodes = new Map<string, InstalledNode>();
  const missing: string[] = [];
  const rootManifest = readManifest(rootDirectory);
  nodes.set(rootDirectory, {
    name: rootManifest.name,
    version: rootManifest.version,
    parent: null,
  });
  const queue = [rootDirectory];
  // The array iterator also visits directories appended during the loop.
  for (const directory of queue) {
    const manifest = readManifest(directory);
    for (const edge of manifestEdges(manifest)) {
      const target = resolveInstalled(project, directory, edge.name);
      if (target === null) {
        if (!edge.optional) {
          missing.push(`${manifest.name}@${manifest.version} → ${edge.name}`);
        }
        continue;
      }
      if (nodes.has(target)) {
        continue;
      }
      const targetManifest = readManifest(target);
      nodes.set(target, {
        name: targetManifest.name,
        version: targetManifest.version,
        parent: directory,
      });
      queue.push(target);
    }
  }
  return { projectDirectory: project, rootDirectory, nodes, missing };
}

/** Every installed `name@version` except the root package itself. */
export function installedIds(graph: InstalledGraph): Set<string> {
  return new Set(
    [...graph.nodes]
      .filter(([directory]) => directory !== graph.rootDirectory)
      .map(([, node]) => packageId(node.name, node.version))
  );
}

/**
 * The shortest dependency path from the root package to a directory given
 * relative to the consumer project (as `npm audit` reports `nodes`), or null
 * when the directory is not reachable from the root.
 */
export function dependencyPath(graph: InstalledGraph, location: string): string[] | null {
  const absolute = join(graph.projectDirectory, location);
  if (!existsSync(absolute)) {
    return null;
  }
  let directory: string | null = realpathSync(absolute);
  if (!graph.nodes.has(directory)) {
    return null;
  }
  const path: string[] = [];
  while (directory !== null) {
    const node = graph.nodes.get(directory);
    if (!node) {
      return null;
    }
    path.unshift(packageId(node.name, node.version));
    directory = node.parent;
  }
  return path;
}

/** The version installed at a location relative to the consumer project, if any. */
export function installedVersionAt(graph: InstalledGraph, location: string): string | null {
  const absolute = join(graph.projectDirectory, location);
  if (existsSync(join(absolute, 'package.json'))) {
    return readManifest(absolute).version;
  }
  // npm audits its lockfile, which also records optional packages for other
  // platforms that it never put on disk.
  const lockfile = join(graph.projectDirectory, 'package-lock.json');
  if (!existsSync(lockfile)) {
    return null;
  }
  const lock = z
    .looseObject({
      packages: z.record(z.string(), z.looseObject({ version: z.string().optional() })),
    })
    .parse(JSON.parse(readFileSync(lockfile, 'utf8')));
  return lock.packages[location]?.version ?? null;
}

export interface DriftEntry {
  name: string;
  installed: string[];
  locked: string[];
  overridden: boolean;
  patched: boolean;
}

export interface DriftReport {
  onlyInstalled: DriftEntry[];
  onlyLocked: DriftEntry[];
  versionDifferences: DriftEntry[];
  /** Names whose installed versions are exactly the locked ones. */
  matching: number;
}

function versionsByName(ids: Iterable<string>): Map<string, string[]> {
  const byName = new Map<string, string[]>();
  for (const id of ids) {
    const { name, version } = splitPackageId(id);
    byName.set(name, [...(byName.get(name) ?? []), version].toSorted());
  }
  return byName;
}

/**
 * Classifies each package name: installed but not locked, locked but not
 * installed, installed at other versions than locked, or identical. Flags
 * names the repository overrides or patches, because npm users get neither.
 */
export function classifyDrift(installed: Set<string>, locked: LockedGraph): DriftReport {
  const installedVersions = versionsByName(installed);
  const lockedVersions = versionsByName(locked.ids);
  const names = [...new Set([...installedVersions.keys(), ...lockedVersions.keys()])].toSorted();
  const report: DriftReport = {
    onlyInstalled: [],
    onlyLocked: [],
    versionDifferences: [],
    matching: 0,
  };
  for (const name of names) {
    const entry: DriftEntry = {
      name,
      installed: installedVersions.get(name) ?? [],
      locked: lockedVersions.get(name) ?? [],
      overridden: locked.overridden.has(name),
      patched: locked.patched.has(name),
    };
    if (entry.locked.length === 0) {
      report.onlyInstalled.push(entry);
    } else if (entry.installed.length === 0) {
      report.onlyLocked.push(entry);
    } else if (entry.installed.join(' ') === entry.locked.join(' ')) {
      report.matching += 1;
    } else {
      report.versionDifferences.push(entry);
    }
  }
  return report;
}

function noteFor(entry: DriftEntry): string {
  const notes = [
    ...(entry.overridden ? ['overridden in the checkout'] : []),
    ...(entry.patched ? ['patched in the checkout'] : []),
  ];
  return notes.join(', ');
}

function table(entries: DriftEntry[]): string[] {
  return [
    '| Package | Installed by npm | Locked by pnpm | Checkout-only mitigation |',
    '| --- | --- | --- | --- |',
    ...entries.map(
      (entry) =>
        `| \`${entry.name}\` | ${entry.installed.join(', ') || '—'} | ${entry.locked.join(', ') || '—'} | ${noteFor(entry)} |`
    ),
  ];
}

export function renderDrift(
  report: DriftReport,
  context: { subject: string; lockfile: string; platform: Platform; missing: string[] }
): string {
  const differing = [...report.onlyInstalled, ...report.onlyLocked, ...report.versionDifferences];
  const mitigated = differing.filter((entry) => entry.overridden || entry.patched);
  const lines = [
    '## Dependency drift from the lockfile',
    '',
    `${context.subject} installed by npm on ${platformLabel(context.platform)}, compared with the production closure of ${context.lockfile}. Drift is expected: npm resolves each range afresh and ignores the checkout's lockfile, overrides and patches. This report never fails the run.`,
    '',
    'Counts are package names; a name can have several versions installed.',
    '',
    `- Same versions: ${report.matching}`,
    `- Different versions: ${report.versionDifferences.length}`,
    `- Installed by npm only: ${report.onlyInstalled.length}`,
    `- Locked by pnpm only: ${report.onlyLocked.length}`,
    `- Of these, overridden or patched in the checkout (npm users get neither): ${mitigated.length}`,
  ];
  if (context.missing.length > 0) {
    lines.push(
      `- Required dependencies Node cannot resolve: ${context.missing.map((edge) => `\`${edge}\``).join(', ')}`
    );
  }
  for (const [title, entries] of [
    ['Different versions', report.versionDifferences],
    ['Installed by npm only', report.onlyInstalled],
    ['Locked by pnpm only', report.onlyLocked],
  ] as const) {
    if (entries.length > 0) {
      lines.push('', `### ${title}`, '', ...table(entries));
    }
  }
  return `${lines.join('\n')}\n`;
}
