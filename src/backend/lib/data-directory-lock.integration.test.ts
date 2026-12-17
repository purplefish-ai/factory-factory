import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, expect, it, vi } from 'vitest';
import { acquireDataOwner } from './data-directory-lock';
import { windowsProcessIdentity } from './windows-process-identity';

vi.mock('./windows-process-identity', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./windows-process-identity')>()),
  windowsProcessIdentity: vi.fn(),
}));

const directories: string[] = [];
function fixture() {
  const path = mkdtempSync(join(tmpdir(), 'ff-data-owner-'));
  directories.push(path);
  return path;
}
afterEach(() => {
  for (const path of directories.splice(0)) {
    rmSync(path, { recursive: true, force: true });
  }
});

it('rejects a second writer before migration even through a symlink', async () => {
  const workspace = fixture();
  symlinkSync(resolve('node_modules'), join(workspace, 'node_modules'));
  writeFileSync(
    join(workspace, 'tsconfig.json'),
    JSON.stringify({ extends: resolve('tsconfig.json') })
  );
  const launch = (...args: string[]) => {
    const child = spawn(process.execPath, args, {
      cwd: workspace,
      env: { PATH: process.env.PATH, BASE_DIR: workspace, TMPDIR: workspace, HOME: workspace },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let output = '';
    child.stdout.on('data', (chunk) => {
      output += chunk;
    });
    child.stderr.on('data', (chunk) => {
      output += chunk;
    });
    return {
      child,
      output: () => output,
      closed: once(child, 'close'),
      isAlive: () => child.exitCode === null && child.signalCode === null,
    };
  };
  const portFile = join(workspace, '.factory-factory-port');
  const preview = join(workspace, '.context', 'sandbox-port');
  writeFileSync(portFile, '4444');
  mkdirSync(dirname(preview));
  symlinkSync(
    join(realpathSync(workspace), 'ff-sandbox', 'sb-stale', '.factory-factory-port'),
    preview
  );
  const first = launch(
    resolve('scripts/dev-sandbox.mjs'),
    '--workspace',
    '--owner-pid',
    String(process.pid)
  );
  try {
    await vi.waitFor(() => expect(first.output()).toContain('SANDBOX_READY'), { timeout: 60_000 });
    const baseDir = dirname(first.output().match(/^SANDBOX_READY (.+)$/m)![1]!);
    const alias = join(workspace, 'alias.db');
    symlinkSync(join(baseDir, 'data.db'), alias);
    const attempt = launch(
      '--import',
      'tsx',
      resolve('src/cli/index.ts'),
      'db:migrate',
      '--database-path',
      alias
    );
    await attempt.closed;
    const second = attempt.child;
    const migrations =
      (readFileSync(join(baseDir, 'server-output.log'), 'utf8') + attempt.output()).match(
        /Running database migrations/g
      ) ?? [];
    expect(second.exitCode).not.toBe(0);
    expect(migrations).toHaveLength(1);
    expect(first.isAlive()).toBe(true);
    expect(attempt.output()).toContain('pnpm dev:sandbox');
    expect(attempt.output()).toContain('BASE_DIR');
    expect(attempt.output()).toMatch(/http:\/\/localhost:\d+/);
    expect(readFileSync(portFile, 'utf8')).toBe('4444');
    expect(readFileSync(preview, 'utf8')).toMatch(/^\d+$/);
    first.child.kill('SIGKILL');
    await first.closed;
    await vi.waitFor(
      () => {
        expect(existsSync(baseDir)).toBe(false);
        expect(lstatSync(preview, { throwIfNoEntry: false })).toBeUndefined();
      },
      { timeout: 25_000 }
    );
    expect(readFileSync(portFile, 'utf8')).toBe('4444');
  } finally {
    first.child.kill('SIGTERM');
    await first.closed;
  }
}, 90_000);

it('fences either shared path, and stale release cannot drop the successor', async () => {
  const dir = fixture();
  const db = join(dir, 'data.db');
  const trees = join(dir, 'trees');
  const owner = await acquireDataOwner(db, trees);
  await expect(acquireDataOwner(join(dir, 'other.db'), trees)).rejects.toThrow(/running/);
  await expect(acquireDataOwner(db, join(dir, 'other'))).rejects.toThrow(/running/);
  await owner.release();
  const next = await acquireDataOwner(db, trees);
  expect(next.id).not.toEqual(owner.id);
  expect(next.predecessorId).toEqual(owner.id);
  expect(() => owner.assertCurrent()).toThrow();
  await owner.release();
  next.assertCurrent();
  await next.release();
});

it('rejects another handoff while the first child lives and permits rollback after it dies', async () => {
  const dir = fixture();
  const db = join(dir, 'data.db');
  const trees = join(dir, 'trees');
  const owner = await acquireDataOwner(db, trees);
  const token = owner.handoff();
  const child = spawn(process.execPath, [
    '--import',
    'tsx',
    '--input-type=module',
    '-e',
    `
    import {acquireDataOwner} from './src/backend/lib/data-directory-lock.ts';
    const owner = await acquireDataOwner(...process.argv.slice(1));
    console.log(owner.id);
    setTimeout(() => {}, 30000);
  `,
    db,
    trees,
    token,
  ]);
  const closed = once(child, 'close');
  try {
    await expect(
      Promise.race([once(child.stdout, 'data').then(([output]) => String(output).trim()), closed])
    ).resolves.toBe(owner.id);
    expect(() => owner.handoff()).toThrow();
    expect(() => owner.assertExclusive()).toThrow();
    await expect(acquireDataOwner(db, trees, token)).rejects.toThrow();
  } finally {
    child.kill('SIGKILL');
    await closed;
  }
  owner.assertExclusive();
  expect(owner.handoff()).not.toEqual(token);
  await expect(acquireDataOwner(db, trees, token)).rejects.toThrow();
  await owner.release();
});

it('leaves an orphaned backend in charge until it too is dead', async () => {
  const dir = fixture();
  const db = join(dir, 'data.db');
  const trees = join(dir, 'trees');
  const launcher = spawn(process.execPath, [
    '--import',
    'tsx',
    '--input-type=module',
    '-e',
    `
    import {acquireDataOwner} from './src/backend/lib/data-directory-lock.ts';
    const owner = await acquireDataOwner(...process.argv.slice(1));
    console.log(owner.handoff());
    setTimeout(() => {}, 30000);
  `,
    db,
    trees,
  ]);
  const closed = once(launcher, 'close');
  let child;
  try {
    const token = await Promise.race([
      once(launcher.stdout, 'data').then(([output]) => String(output).trim()),
      closed.then(() => ''),
    ]);
    child = await acquireDataOwner(db, trees, token);
  } finally {
    launcher.kill('SIGKILL');
    await closed;
  }
  child.assertCurrent();
  await expect(acquireDataOwner(db, trees)).rejects.toThrow(/running/);
  await child.release();
  const next = await acquireDataOwner(db, trees);
  expect(next.predecessorId).toBe(child.id);
  await next.release();
});

it('distinguishes Windows PID reuse while refusing takeover when creation time is unavailable', async () => {
  const root = fixture();
  const path = join(root, 'data.db');
  const trees = join(root, 'trees');
  const platform = process.platform;
  try {
    Object.defineProperty(process, 'platform', { value: 'win32' });
    const marker = vi.mocked(windowsProcessIdentity);
    marker.mockReturnValue(
      'win32:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa:637123456789000000'
    );
    const first = await acquireDataOwner(path, trees);
    await expect(acquireDataOwner(path, trees)).rejects.toThrow(/already running/);
    marker.mockReturnValue(undefined);
    await expect(acquireDataOwner(path, trees)).rejects.toThrow(/already running/);
    marker.mockReturnValue(
      'win32:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa:637123456789100000'
    );
    const next = await acquireDataOwner(path, trees);
    expect(next.predecessorId).toBe(first.id);
    expect(() => first.assertCurrent()).toThrow(/no longer owns/);
    await next.release();
  } finally {
    vi.mocked(windowsProcessIdentity).mockReset();
    Object.defineProperty(process, 'platform', { value: platform });
  }
});

it.each([undefined, `win32:${'a'.repeat(64)}:637123456789000000`])(
  'retains the old Windows PID marker with creation identity %s',
  async (stamp) => {
    vi.mocked(windowsProcessIdentity).mockReturnValue(stamp);
    const root = fixture();
    const path = join(root, 'data.db');
    const trees = join(root, 'trees');
    const platform = process.platform;
    try {
      Object.defineProperty(process, 'platform', { value: 'win32' });
      const owner = await acquireDataOwner(path, trees);
      try {
        const sidecar = new DatabaseSync(`${path}.ff-owner`);
        try {
          expect(
            sidecar
              .prepare("SELECT json_extract(data,'$.holder.startedAt') AS marker FROM ownership")
              .get()?.marker
          ).toBe('win32-live');
        } finally {
          sidecar.close();
        }
        await expect(acquireDataOwner(path, trees)).rejects.toThrow(/already running/);
      } finally {
        await owner.release();
      }
      const next = await acquireDataOwner(path, trees);
      await next.release();
    } finally {
      vi.mocked(windowsProcessIdentity).mockReset();
      Object.defineProperty(process, 'platform', { value: platform });
    }
  }
);
it.each(['db:migrate', 'proxy'])(
  'reports %s ownership conflicts before migration',
  async (command) => {
    const dir = fixture();
    writeFileSync(join(dir, 'cloudflared'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    const owner = await acquireDataOwner(join(dir, 'data.db'), join(dir, 'worktrees'));
    try {
      const result = spawnSync(process.execPath, ['--import', 'tsx', 'src/cli/index.ts', command], {
        encoding: 'utf8',
        env: {
          HOME: dir,
          BASE_DIR: dir,
          PATH: `${dir}:${process.env.PATH}`,
          DOTENV_PATH: join(dir, 'empty'),
        },
        timeout: 15_000,
      });
      expect(result.status).toBe(1);
      expect(result.stderr).toContain('already running');
      expect(result.stderr).not.toContain('Migration failed');
    } finally {
      await owner.release();
    }
  },
  20_000
);
