// prepack writes npm-shrinkwrap.json from pnpm-lock.yaml (see
// npm-shrinkwrap.mjs) and fails if npm's resolution diverges from the lockfile;
// postpack runs it with --remove so the checkout keeps no generated lockfile.
// Run from the package root. Resolution needs the npm registry.
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import {
  manifestSchema,
  npmProject,
  productionGraph,
  resolveWithNpm,
  SHRINKWRAP_FILE,
  shrinkwrapFromLock,
  verifyShrinkwrap,
} from './npm-shrinkwrap.mjs';

const output = join(process.cwd(), SHRINKWRAP_FILE);
// A stale file from an interrupted pack must never ship.
rmSync(output, { force: true });

if (process.argv[2] !== '--remove') {
  const manifest = manifestSchema.parse(JSON.parse(readFileSync('package.json', 'utf8')));
  const graph = productionGraph(parse(readFileSync('pnpm-lock.yaml', 'utf8')));
  const shrinkwrap = shrinkwrapFromLock(
    await resolveWithNpm(npmProject(manifest, graph)),
    manifest
  );
  const { problems, platforms } = verifyShrinkwrap(shrinkwrap, graph, manifest);
  if (problems.length > 0) {
    throw new Error(`npm's resolution diverges from pnpm-lock.yaml:\n${problems.join('\n')}`);
  }
  writeFileSync(output, `${JSON.stringify(shrinkwrap, null, 2)}\n`);
  // stderr: npm pack prints the tarball name on stdout.
  console.error(
    `Wrote ${SHRINKWRAP_FILE}: ${graph.packages.size} packages from pnpm-lock.yaml (${platforms
      .map(({ label, packages }) => `${label} ${packages}`)
      .join(', ')})`
  );
}
