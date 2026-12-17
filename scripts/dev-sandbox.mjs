#!/usr/bin/env node
// Starts the real application (`serve --dev`) in complete isolation so an agent
// can drive it without touching the developer's data, credentials or any
// external service. The pieces live in scripts/sandbox/; see USAGE there.
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseArgs, USAGE } from './sandbox/args.mjs';
import { cleanSandboxes } from './sandbox/clean.mjs';
import { run } from './sandbox/launch.mjs';

/**
 * @param {string[]} argv
 * @param {object} [dependencies]
 */
export async function main(
  argv,
  {
    runSandbox = run,
    clean = cleanSandboxes,
    stdout = process.stdout,
    stderr = process.stderr,
  } = {}
) {
  let options;
  try {
    options = parseArgs(argv);
  } catch (error) {
    stderr.write(`${error instanceof Error ? error.message : String(error)}\n\n${USAGE}`);
    return 2;
  }
  if (options.mode === 'help') {
    stdout.write(USAGE);
    return 0;
  }
  if (process.platform === 'win32') {
    stderr.write('dev-sandbox supports macOS and Linux only.\n');
    return 1;
  }
  try {
    if (options.mode === 'clean') {
      await clean({ log: (message) => stderr.write(`dev-sandbox: ${message}\n`) });
      return 0;
    }
    return await runSandbox(options);
  } catch (error) {
    stderr.write(`dev-sandbox: ${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  }
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  // Any error on these streams (a dead reader gives EPIPE) would crash the launcher mid-stop.
  for (const stream of [process.stdout, process.stderr]) {
    stream.on('error', () => undefined);
  }
  process.exit(await main(process.argv.slice(2), { runSandbox: launch }));
}

// Keep workspace cleanup outside the Run command's process group. Even SIGKILL
// closes the IPC channel and triggers run()'s usual descendant-aware shutdown.
async function launch(options) {
  if (!options.workspace) {
    return run(options);
  }
  if (process.send) {
    if (!process.connected) {
      return 1;
    }
    process.once('disconnect', () => process.kill(process.pid, 'SIGTERM'));
    return run(options);
  }
  const child = fork(new URL(import.meta.url), process.argv.slice(2), { detached: true });
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
    process.on(signal, () => child.kill(signal));
  }
  const [code] = await once(child, 'exit');
  return code ?? 1;
}
