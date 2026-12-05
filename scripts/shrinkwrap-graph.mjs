// Dependency-free graph helpers shared by the shrinkwrap generator, the packed
// artifact check and the installed-package check (which runs in consumer jobs
// that have no repository node_modules).

/** Every platform the shrinkwrap must install on, as npm describes it. */
export const PLATFORMS = [
  { os: 'darwin', cpu: 'arm64' },
  { os: 'darwin', cpu: 'x64' },
  { os: 'linux', cpu: 'x64', libc: 'glibc' },
  { os: 'linux', cpu: 'x64', libc: 'musl' },
  { os: 'linux', cpu: 'arm64', libc: 'glibc' },
  { os: 'linux', cpu: 'arm64', libc: 'musl' },
  { os: 'win32', cpu: 'x64' },
  { os: 'win32', cpu: 'arm64' },
];

export function platformLabel({ os, cpu, libc }) {
  return libc ? `${os}-${cpu}-${libc}` : `${os}-${cpu}`;
}

// npm-install-checks semantics: `!value` excludes, any positive entry must match.
function listAllows(list, value) {
  if (!list) {
    return true;
  }
  if (list.includes(`!${value}`)) {
    return false;
  }
  const positive = list.filter((item) => !item.startsWith('!'));
  return positive.length === 0 || positive.includes(value);
}

/** Whether npm installs a package with these os/cpu/libc fields on `platform`. */
export function supportsPlatform(fields, platform) {
  if (!(listAllows(fields.os, platform.os) && listAllows(fields.cpu, platform.cpu))) {
    return false;
  }
  if (!fields.libc) {
    return true;
  }
  // npm fails a libc constraint anywhere but Linux.
  return platform.os === 'linux' && listAllows(fields.libc, platform.libc);
}

/** The package name at a lockfile path, honouring aliases (`name` differs from the folder). */
export function lockPackageName(path, entry) {
  return entry.name ?? path.slice(path.lastIndexOf('node_modules/') + 'node_modules/'.length);
}

/** Node's lookup: the nearest `node_modules/<name>` at or above `path` in a lockfile. */
export function resolveLockPath(packages, path, name) {
  let base = path;
  while (true) {
    const candidate = base ? `${base}/node_modules/${name}` : `node_modules/${name}`;
    if (packages[candidate]) {
      return candidate;
    }
    if (!base) {
      return null;
    }
    const parent = base.lastIndexOf('/node_modules/');
    base = parent < 0 ? '' : base.slice(0, parent);
  }
}

/**
 * The installable edges of a lockfile entry or package manifest: dependencies,
 * optional dependencies and required peers. npm does not install optional peers.
 */
export function manifestEdges(entry) {
  const optionalPeer = (name) => entry.peerDependenciesMeta?.[name]?.optional === true;
  return [
    ...Object.keys(entry.dependencies ?? {}).map((name) => ({ name, optional: false })),
    ...Object.keys(entry.optionalDependencies ?? {}).map((name) => ({ name, optional: true })),
    ...Object.keys(entry.peerDependencies ?? {})
      .filter((name) => !optionalPeer(name))
      .map((name) => ({ name, optional: false })),
  ];
}

/**
 * Walks a graph from `start`, as one platform installs it. `edgesOf(node)`
 * returns `{ name, optional, target }` where `target` is a node or null when
 * unresolved; `fieldsOf(node)` returns its os/cpu/libc. Optional edges to
 * unsupported or missing packages are skipped, as npm skips them; required
 * ones are errors that name the dependent with `labelOf(node)`.
 */
export function platformClosure({ start, edgesOf, fieldsOf, labelOf }, platform) {
  const visited = new Set();
  const errors = [];
  const queue = [...start];
  while (queue.length > 0) {
    const node = queue.pop();
    if (visited.has(node)) {
      continue;
    }
    visited.add(node);
    for (const edge of edgesOf(node)) {
      if (edge.target === null || !supportsPlatform(fieldsOf(edge.target), platform)) {
        if (!edge.optional) {
          errors.push(
            `${labelOf(node)} requires ${edge.name}, which ${platformLabel(platform)} cannot install`
          );
        }
        continue;
      }
      queue.push(edge.target);
    }
  }
  return { visited, errors };
}

/** The `name@version` set npm installs from a shrinkwrap on `platform`. */
export function shrinkwrapPlatformPackages(shrinkwrap, platform) {
  const { packages } = shrinkwrap;
  const edgesOf = (path) =>
    manifestEdges(packages[path]).map((edge) => ({
      ...edge,
      target: resolveLockPath(packages, path, edge.name),
    }));
  const { visited, errors } = platformClosure(
    {
      start: [''],
      edgesOf,
      fieldsOf: (path) => packages[path],
      labelOf: (path) => path || packages[''].name,
    },
    platform
  );
  visited.delete('');
  return {
    ids: new Set(
      [...visited].map(
        (path) => `${lockPackageName(path, packages[path])}@${packages[path].version}`
      )
    ),
    errors,
  };
}
