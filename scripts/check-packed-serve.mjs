// Run via npm exec in an isolated consumer directory, with the tarball on PATH.
import { execFile, execFileSync, spawn } from 'node:child_process';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { delimiter, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { waitForPackedDatabase, withPackedServer } from './packed-server-process.mjs';
import { verifySetupTerminal } from './packed-setup-terminal.mjs';
import { driveWorkspace } from './packed-workspace.mjs';
import { stopProcessGroup } from './sandbox/process-group.mjs';

const [cachePath, phase = 'cold', installMode = ''] = process.argv.slice(2);
const windows = process.platform === 'win32';
const executable = windows ? 'factory-factory.cmd' : 'factory-factory';
const cache = realpathSync(cachePath);
const bin = (process.env.PATH ?? '').split(delimiter).find((dir) => {
  const keyDir = dirname(dirname(dir));
  return (
    existsSync(join(dir, executable)) &&
    existsSync(keyDir) &&
    dirname(realpathSync(keyDir)) === join(cache, '_npx')
  );
});
if (!bin) {
  throw new Error('Factory Factory executable missing from isolated npx entry');
}
const entry = dirname(dirname(bin));
const packageRoot = join(dirname(bin), 'factory-factory');
const requireInstalled = createRequire(join(packageRoot, 'package.json'));
const { WebSocket } = requireInstalled('ws');
const { z } = requireInstalled('zod');
const marker = join(entry, '.factory-factory-smoke-runtime');
if (phase === 'upgrade') {
  const previous = readFileSync(marker, 'utf8');
  if (previous === process.version) {
    throw new Error('Expected a different cached Node runtime');
  }
  console.log(`Reusing ${entry} across Node ${previous} -> ${process.version}`);
} else {
  writeFileSync(marker, process.version);
}
writeFileSync('installed-package.txt', packageRoot);

// node-pty's registry archive ships its prebuilt spawn-helper without execute
// permission. Without install scripts, only the first terminal spawn repairs it.
// Only macOS has that prebuild; a missing helper there fails the check.
if (installMode === 'ignore-scripts' && phase === 'cold' && process.platform === 'darwin') {
  const ptyHelper = join(
    dirname(requireInstalled.resolve('node-pty/package.json')),
    'prebuilds',
    `${process.platform}-${process.arch}`,
    'spawn-helper'
  );
  const mode = statSync(ptyHelper).mode & 0o777;
  console.log(`node-pty spawn-helper mode before the first terminal: ${mode.toString(8)}`);
  if ((mode & 0o111) !== 0) {
    throw new Error('Expected skipped install scripts to leave spawn-helper non-executable');
  }
}

async function verifyTerminal(origin, signal) {
  signal.throwIfAborted();
  const socket = new WebSocket(`${origin.replace('http:', 'ws:')}/setup-terminal`, { origin });
  await verifySetupTerminal(socket, { z, windows, signal });
}

function stopWindowsTree(pid) {
  try {
    execFileSync('taskkill.exe', ['/pid', String(pid), '/t', '/f'], { timeout: 10_000 });
  } catch (error) {
    try {
      process.kill(pid, 0);
    } catch (probeError) {
      if (probeError.code === 'ESRCH') {
        return;
      }
    }
    throw error;
  }
}

const consumerHome = resolve('home');
mkdirSync(consumerHome, { recursive: true });
const baseDir = resolve('data');

// The workspace turn runs the scripted fake Codex app-server from the checkout (test code the
// package does not ship) through the packed Codex ACP adapter, which starts CODEX_PATH. Windows
// cannot start a Node script as an executable, so the turn runs on Linux and macOS only.
const drivesWorkspace = !windows;
const fakeCodex = resolve('fake-codex', 'codex');
const gitEnv = { PATH: process.env.PATH, HOME: consumerHome, GIT_CONFIG_NOSYSTEM: '1' };
let projectRepo;
if (drivesWorkspace) {
  mkdirSync(dirname(fakeCodex), { recursive: true });
  copyFileSync(
    fileURLToPath(
      new URL('../src/backend/testing/fixtures/fake-codex-app-server.mjs', import.meta.url)
    ),
    fakeCodex
  );
  chmodSync(fakeCodex, 0o755);
  // The server reads this identity too: its HOME is the consumer's.
  writeFileSync(
    join(consumerHome, '.gitconfig'),
    '[user]\n\tname = Packed Check\n\temail = packed-check@factory-factory.invalid\n' +
      '[init]\n\tdefaultBranch = main\n[commit]\n\tgpgsign = false\n'
  );
  // A new repository each run: the npm release workflow reuses this consumer directory.
  mkdirSync(resolve('projects'), { recursive: true });
  projectRepo = mkdtempSync(join(resolve('projects'), 'repo-'));
  const git = (...args) => execFileSync('git', args, { cwd: projectRepo, env: gitEnv });
  writeFileSync(join(projectRepo, 'README.md'), '# Packed check project\n');
  git('init', '--quiet');
  git('add', 'README.md');
  git('commit', '--quiet', '-m', 'Initial commit');
}

const execGit = promisify(execFile);

async function verifyWorkspace(origin, signal) {
  await driveWorkspace({
    origin,
    repoPath: projectRepo,
    z,
    fetch,
    openSocket: (url) => new WebSocket(url, { origin }),
    git: async (args, signal) => {
      const command = execGit('git', args, {
        cwd: projectRepo,
        env: gitEnv,
        encoding: 'utf8',
        timeout: 15_000,
        killSignal: 'SIGKILL',
        signal,
      });
      // The abort can reject execFile before the child has actually closed.
      const closed = new Promise((resolve) => command.child.once('close', resolve));
      try {
        return (await command).stdout;
      } finally {
        await closed;
      }
    },
    realpath: realpathSync,
    signal,
    log: (line) => console.log(line),
  });
}

const serveArgs = ['serve', '--no-open', '--host', '127.0.0.1'];
const child = spawn(
  windows ? 'cmd.exe' : join(bin, executable),
  windows ? ['/d', '/c', executable, ...serveArgs] : serveArgs,
  {
    detached: !windows,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'inherit'],
    env: {
      PATH: [bin, process.env.PATH].join(delimiter),
      HOME: consumerHome,
      npm_config_cache: cache,
      CI: 'true',
      RUNNER_TRACKING_ID: process.env.RUNNER_TRACKING_ID,
      BASE_DIR: baseDir,
      FF_EMIT_BACKEND_PORT: '1',
      DATABASE_PATH: resolve('data', 'test.db'),
      ...(drivesWorkspace
        ? {
            CODEX_PATH: fakeCodex,
            CODEX_HOME: resolve('codex-home'),
            // The fake's reply to a prompt without a scenario token is the prompt itself.
            FF_SANDBOX_SCENARIO: 'echo',
          }
        : {}),
      ...(windows
        ? {
            USERPROFILE: consumerHome,
            APPDATA: join(consumerHome, 'AppData', 'Roaming'),
            LOCALAPPDATA: join(consumerHome, 'AppData', 'Local'),
            SystemRoot: process.env.SystemRoot,
            ComSpec: process.env.ComSpec,
            PATHEXT: process.env.PATHEXT,
            TEMP: process.env.TEMP,
            TMP: process.env.TMP,
          }
        : { SHELL: '/bin/sh', TMPDIR: process.env.TMPDIR }),
    },
  }
);

await withPackedServer(child, {
  startupTimeoutMs: 45_000,
  probeReady: (origin, signal) => waitForPackedDatabase(origin, signal, z),
  verify: async (origin, signal) => {
    const page = await fetch(origin, {
      signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]),
    });
    if (page.status !== 200 || !(await page.text()).includes('id="root"')) {
      throw new Error('Missing packed UI');
    }
    await verifyTerminal(origin, signal);
    if (drivesWorkspace) {
      await verifyWorkspace(origin, signal);
    }
  },
  stop: async (child) => {
    if (child.pid) {
      if (windows) {
        if (child.exitCode === null && child.signalCode === null) {
          stopWindowsTree(child.pid);
        }
      } else {
        await stopProcessGroup(child.pid, { baseDir, graceMs: 5000 });
      }
    }
  },
});
console.log(
  drivesWorkspace
    ? `Packed UI, database, setup terminal and a workspace turn passed on Node ${process.version}`
    : `Packed UI, database and setup terminal passed on Node ${process.version}`
);
