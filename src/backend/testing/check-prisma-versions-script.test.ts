import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';

const scriptPath = fileURLToPath(
  new URL('../../../scripts/check-prisma-versions.mjs', import.meta.url)
);

describe('check-prisma-versions script', () => {
  let tempRoot: string | null = null;

  afterEach(() => {
    if (tempRoot) {
      rmSync(tempRoot, { recursive: true, force: true });
      tempRoot = null;
    }
  });

  function run(
    dependencies: Record<string, string>,
    devDependencies: Record<string, string>,
    otherSections: Record<string, Record<string, string>> = {}
  ) {
    tempRoot = mkdtempSync(join(tmpdir(), 'ff-prisma-versions-'));
    const manifestPath = join(tempRoot, 'package.json');
    writeFileSync(
      manifestPath,
      `${JSON.stringify({ dependencies, devDependencies, ...otherSections }, null, 2)}\n`,
      'utf8'
    );

    return spawnSync('node', [scriptPath, manifestPath], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  }

  const runtime = { '@prisma/client': '7.9.0' };
  const development = { '@prisma/adapter-better-sqlite3': '7.9.0', prisma: '7.9.0' };

  it('accepts the aligned client at runtime and the CLI and adapter in development', () => {
    const result = run(runtime, development);

    expect(result.status).toBe(0);
    expect(result.stdout).toContain('Prisma dependencies are pinned to 7.9.0.');
  });

  it('rejects the Prisma CLI as a runtime dependency', () => {
    const { prisma: _prisma, ...adapterOnly } = development;
    const result = run({ ...runtime, prisma: '7.9.0' }, adapterOnly);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain('prisma belongs in devDependencies, not dependencies');
  });

  it.each(['optionalDependencies', 'peerDependencies'])(
    'rejects the Prisma CLI in %s, which npm installs also reach',
    (section) => {
      const result = run(runtime, development, { [section]: { prisma: '7.9.0' } });

      expect(result.status).toBe(1);
      expect(result.stderr).toContain(`prisma belongs in devDependencies, not ${section}`);
    }
  );

  it('rejects the bundled adapter as a runtime dependency', () => {
    const { '@prisma/adapter-better-sqlite3': adapter, ...cliOnly } = development;
    const result = run({ ...runtime, '@prisma/adapter-better-sqlite3': adapter }, cliOnly);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain(
      '@prisma/adapter-better-sqlite3 belongs in devDependencies, not dependencies'
    );
  });

  it('rejects the client outside runtime dependencies', () => {
    const result = run({}, { ...development, ...runtime });

    expect(result.status).toBe(1);
    expect(result.stderr).toContain('@prisma/client belongs in dependencies, not devDependencies');
  });

  it('rejects a missing client', () => {
    const result = run({}, development);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain(
      '@prisma/client must be pinned exactly in dependencies, got undefined'
    );
  });

  it('rejects a missing Prisma CLI', () => {
    const { prisma: _prisma, ...adapterOnly } = development;
    const result = run(runtime, adapterOnly);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain(
      'prisma must be pinned exactly in devDependencies, got undefined'
    );
  });

  it('rejects an unpinned build-time adapter version', () => {
    const result = run(runtime, { ...development, '@prisma/adapter-better-sqlite3': '^7.9.0' });

    expect(result.status).toBe(1);
    expect(result.stderr).toContain(
      '@prisma/adapter-better-sqlite3 must be pinned exactly in devDependencies'
    );
  });

  it('rejects a ranged Prisma version', () => {
    const result = run(runtime, { ...development, prisma: '^7.9.0' });

    expect(result.status).toBe(1);
    expect(result.stderr).toContain('prisma must be pinned exactly in devDependencies, got ^7.9.0');
  });

  it('rejects mismatched exact Prisma versions', () => {
    const result = run(runtime, { ...development, prisma: '7.9.1' });

    expect(result.status).toBe(1);
    expect(result.stderr).toContain(
      'Prisma versions must match: @prisma/adapter-better-sqlite3=7.9.0, @prisma/client=7.9.0, prisma=7.9.1'
    );
  });
});
