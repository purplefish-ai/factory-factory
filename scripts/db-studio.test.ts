import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, expect, it, vi } from 'vitest';
import { treeKillAsync } from '@/cli/runtime-utils';

const projectRoot = join(import.meta.dirname, '..');
const temporaryDirectories: string[] = [];
const children: ReturnType<typeof spawn>[] = [];

afterEach(async () => {
  for (const child of children.splice(0)) {
    if (child.exitCode === null && child.signalCode === null && child.pid !== undefined) {
      const exited = once(child, 'exit');
      await treeKillAsync(child.pid, 'SIGTERM');
      await exited;
    }
  }
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

function temporaryDirectory(): string {
  const directory = mkdtempSync(join(tmpdir(), 'ff-db-studio-'));
  temporaryDirectories.push(directory);
  return directory;
}

function seed(path: string, value: string): void {
  const db = new DatabaseSync(path);
  db.exec('CREATE TABLE launch_contract (selected TEXT)');
  db.prepare('INSERT INTO launch_contract VALUES (?)').run(value);
  db.close();
}

async function freePort(): Promise<number> {
  const server = createServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') {
    throw new Error('Expected a TCP port');
  }
  await new Promise<void>((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve()))
  );
  return address.port;
}

function launchStudio(args: string[], env: NodeJS.ProcessEnv) {
  // Never inherit the caller's database selection, which may be the live database.
  // An empty DATABASE_PATH counts as unset and stops dotenv filling it from `.env`.
  const {
    DATABASE_PATH: _databasePath,
    DATABASE_URL: _databaseUrl,
    BASE_DIR: _baseDir,
    ...inherited
  } = process.env;
  const child = spawn(process.execPath, ['--import', 'tsx', 'scripts/db-studio.ts', ...args], {
    cwd: projectRoot,
    env: { ...inherited, BROWSER: 'none', CHECKPOINT_DISABLE: '1', DATABASE_PATH: '', ...env },
    stdio: 'pipe',
  });
  children.push(child);
  let output = '';
  child.stdout.on('data', (data: Buffer) => {
    output += data.toString();
  });
  child.stderr.on('data', (data: Buffer) => {
    output += data.toString();
  });
  return { child, output: () => output };
}

async function selectedRows(port: number): Promise<unknown> {
  const response = await fetch(`http://localhost:${port}/bff`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      procedure: 'query',
      query: { sql: 'SELECT selected FROM launch_contract', parameters: [] },
    }),
  });
  expect(response.ok).toBe(true);
  return response.json();
}

it.each([
  {
    name: 'DATABASE_PATH, despite an inherited DATABASE_URL and BASE_DIR',
    env: (root: string) => ({
      DATABASE_PATH: join(root, 'requested database #%.db'),
      DATABASE_URL: `file:${join(root, 'base', 'data.db')}`,
      BASE_DIR: join(root, 'base'),
    }),
    expected: 'requested',
  },
  {
    name: 'BASE_DIR/data.db when DATABASE_PATH is unset',
    env: (root: string) => ({ BASE_DIR: join(root, 'base') }),
    expected: 'base',
  },
])(
  'opens $name on the requested port',
  async ({ env, expected }) => {
    const root = temporaryDirectory();
    mkdirSync(join(root, 'base'));
    seed(join(root, 'requested database #%.db'), 'requested');
    seed(join(root, 'base', 'data.db'), 'base');
    const port = await freePort();
    const { output } = launchStudio(['--port', String(port)], env(root));

    await vi.waitFor(() => expect(output()).toContain(`http://localhost:${port}`), {
      timeout: 20_000,
    });
    expect(await selectedRows(port)).toEqual([null, [{ selected: expected }]]);
  },
  30_000
);

it('returns a failure status when Prisma rejects the port', async () => {
  const root = temporaryDirectory();
  const { child, output } = launchStudio(['--port', '65536'], {
    DATABASE_PATH: join(root, 'data.db'),
  });

  const [code] = await once(child, 'exit');
  expect(code, output()).toBe(1);
  expect(output()).toContain('Studio port must be an integer between 1 and 65535');
}, 20_000);
