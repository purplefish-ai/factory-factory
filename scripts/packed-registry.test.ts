import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { z } from 'zod';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }
});

// Reads what an npm client would see from the registry the wrapper started.
const PROBE = `
const registry = process.env.npm_config_registry;
const packument = await (await fetch(registry + 'factory-factory')).json();
const version = packument.versions[packument['dist-tags'].latest];
const tarball = Buffer.from(await (await fetch(version.dist.tarball)).arrayBuffer());
const other = await fetch(registry + 'zod', { redirect: 'manual' });
console.log(JSON.stringify({
  version: version.version,
  hasShrinkwrap: version._hasShrinkwrap,
  integrity: version.dist.integrity,
  tarball: tarball.toString('base64'),
  otherStatus: other.status,
  otherLocation: other.headers.get('location'),
}));
process.exitCode = 3;
`;

function packed(withShrinkwrap: boolean) {
  const root = mkdtempSync(join(tmpdir(), 'ff-packed-registry-'));
  roots.push(root);
  mkdirSync(join(root, 'package'));
  writeFileSync(
    join(root, 'package/package.json'),
    JSON.stringify({ name: 'factory-factory', version: '9.8.7', dependencies: { zod: '^4.0.0' } })
  );
  if (withShrinkwrap) {
    writeFileSync(join(root, 'package/npm-shrinkwrap.json'), '{"lockfileVersion":3}');
  }
  const archive = join(root, 'factory-factory-9.8.7.tgz');
  const tar = spawnSync('tar', ['-czf', archive, '-C', root, 'package'], { encoding: 'utf8' });
  expect(tar.status, tar.stderr).toBe(0);
  writeFileSync(join(root, 'probe.mjs'), PROBE);
  const result = spawnSync(
    process.execPath,
    [resolve('scripts/packed-registry.mjs'), archive, 'node', join(root, 'probe.mjs')],
    { encoding: 'utf8', timeout: 30_000 }
  );
  const output = z
    .object({
      version: z.string(),
      hasShrinkwrap: z.boolean(),
      integrity: z.string(),
      tarball: z.string(),
      otherStatus: z.number(),
      otherLocation: z.string(),
    })
    .parse(JSON.parse(result.stdout));
  return { archive: readFileSync(archive), status: result.status, output };
}

it('serves the tarball as a published version that declares its shrinkwrap, like the npm registry', () => {
  const { archive, status, output } = packed(true);
  expect(status).toBe(3);
  expect(output).toEqual({
    version: '9.8.7',
    hasShrinkwrap: true,
    integrity: `sha512-${createHash('sha512').update(archive).digest('base64')}`,
    tarball: archive.toString('base64'),
    otherStatus: 307,
    otherLocation: 'https://registry.npmjs.org/zod',
  });
});

it('does not claim a shrinkwrap the tarball lacks', () => {
  expect(packed(false).output.hasShrinkwrap).toBe(false);
});
