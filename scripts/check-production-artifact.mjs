// Usage: check-production-artifact.mjs [dist directory]
//        check-production-artifact.mjs --tarball <archive> [pnpm-lock.yaml]
// The tarball form also requires npm-shrinkwrap.json and verifies it against
// the pnpm lockfile (see npm-shrinkwrap.mjs).
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { parse } from 'yaml';
import {
  manifestSchema,
  productionGraph,
  SHRINKWRAP_FILE,
  verifyShrinkwrap,
} from './npm-shrinkwrap.mjs';

function directoryFiles(directory) {
  return readdirSync(directory, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => relative(directory, join(entry.parentPath, entry.name)).replaceAll('\\', '/'));
}

const [argument, archive, lockfile = 'pnpm-lock.yaml'] = process.argv.slice(2);
const entries =
  argument === '--tarball'
    ? execFileSync('tar', ['-tzf', archive], { encoding: 'utf8' }).trim().split('\n')
    : [];
const files =
  argument === '--tarball'
    ? entries
        .filter((file) => file.startsWith('package/dist/') && !file.endsWith('/'))
        .map((file) => file.slice('package/dist/'.length))
    : directoryFiles(argument ?? 'dist');
if (files.length === 0) {
  throw new Error('No production files found in artifact');
}
const forbidden = files.filter(
  (file) =>
    file.startsWith('scripts/') ||
    file.startsWith('src/backend/services/service-registry-check.helpers.') ||
    /(?:^|\/)(?:test|tests|testing|test-utils|fixtures|__tests__)(?:\/|$)/.test(file) ||
    /\.(?:test|spec)(?:\.|-)/.test(file)
);
if (forbidden.length > 0) {
  throw new Error(`Development artifacts in production output:\n${forbidden.join('\n')}`);
}
console.log(`Production artifact check passed (${files.length} files inspected)`);

if (argument === '--tarball') {
  if (!entries.includes(`package/${SHRINKWRAP_FILE}`)) {
    throw new Error(`${archive} has no ${SHRINKWRAP_FILE}`);
  }
  const packed = (file) =>
    JSON.parse(
      execFileSync('tar', ['-xOzf', archive, `package/${file}`], {
        encoding: 'utf8',
        maxBuffer: 64 * 1024 * 1024,
      })
    );
  const graph = productionGraph(parse(readFileSync(lockfile, 'utf8')));
  const { problems, platforms } = verifyShrinkwrap(
    packed(SHRINKWRAP_FILE),
    graph,
    manifestSchema.parse(packed('package.json'))
  );
  if (problems.length > 0) {
    throw new Error(`${SHRINKWRAP_FILE} diverges from ${lockfile}:\n${problems.join('\n')}`);
  }
  console.log(
    `${SHRINKWRAP_FILE} matches ${lockfile}: ${graph.packages.size} packages, per platform ${platforms
      .map(({ label, packages }) => `${label} ${packages}`)
      .join(', ')}`
  );
}
