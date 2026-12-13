#!/usr/bin/env node
// `pnpm check`: runs the package scripts named on its command line at the same time and
// fails when any of them fails. The list in package.json's `check` script is the one
// definition of "checked": the pre-push hook and the CI checks job both run it.
//
// Each check's output is buffered and printed whole, so concurrent checks never
// interleave: a failure's output is printed after every check has finished, and in
// GitHub Actions each passing check's output sits in a collapsed group.
//
// The checks share no writable state. `typecheck` writes only its own build-info file,
// the `--update` modes that rewrite baselines are not in the list, and tsx tolerates
// concurrent writes to its transform cache. A check that writes what another reads
// belongs in a script of its own, run before `pnpm check`.
import { spawn } from 'node:child_process';
import { availableParallelism } from 'node:os';
import { performance } from 'node:perf_hooks';

const names = process.argv.slice(2);
if (names.length === 0) {
  console.error('Usage: node scripts/run-checks.mjs <package script>...');
  process.exit(2);
}

// The pnpm that started `pnpm check`; Git hooks and CI put pnpm on PATH otherwise.
const pnpm = process.env.npm_execpath;
const [command, prefix] =
  pnpm === undefined
    ? ['pnpm', []]
    : /\.[cm]?js$/.test(pnpm)
      ? [process.execPath, [pnpm]]
      : [pnpm, []];
const inGitHubActions = process.env.GITHUB_ACTIONS === 'true';
// Piped output turns colour off; keep it for a person watching a terminal.
const environment =
  process.stdout.isTTY &&
  process.env.NO_COLOR === undefined &&
  process.env.FORCE_COLOR === undefined
    ? { ...process.env, FORCE_COLOR: '1' }
    : process.env;
const limit = Math.max(1, Math.min(names.length, availableParallelism()));

// A workflow command such as `::endgroup::` counts only at the start of a line.
const withNewline = (text) => (text === '' || text.endsWith('\n') ? text : `${text}\n`);
const seconds = (milliseconds) => `${(milliseconds / 1000).toFixed(1)}s`;
const width = Math.max(...names.map((name) => name.length));
const running = new Set();
const results = [];
const started = performance.now();

function run(name) {
  return new Promise((resolve) => {
    const start = performance.now();
    const output = [];
    const child = spawn(command, [...prefix, 'run', name], {
      env: environment,
      stdio: ['ignore', 'pipe', 'pipe'],
      // Only the PATH fallback needs a shell, to find `pnpm.cmd` on Windows.
      shell: pnpm === undefined && process.platform === 'win32',
    });
    running.add(child);
    child.stdout.on('data', (chunk) => output.push(chunk));
    child.stderr.on('data', (chunk) => output.push(chunk));
    let finished = false;
    const finish = (code, error) => {
      // A child that fails to start emits both `error` and `close`.
      if (finished) {
        return;
      }
      finished = true;
      running.delete(child);
      if (error) {
        output.push(Buffer.from(`${error.message}\n`));
      }
      const result = {
        name,
        code,
        duration: performance.now() - start,
        output: Buffer.concat(output).toString('utf8'),
      };
      results.push(result);
      console.log(
        `${code === 0 ? 'pass' : 'FAIL'}  ${name.padEnd(width)}  ${seconds(result.duration)}`
      );
      resolve();
    };
    child.on('error', (error) => finish(1, error));
    child.on('close', (code, signal) => finish(code ?? (signal ? 1 : 0)));
  });
}

for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
  process.on(signal, () => {
    for (const child of running) {
      child.kill(signal);
    }
    process.exit(128 + ({ SIGHUP: 1, SIGINT: 2, SIGTERM: 15 }[signal] ?? 0));
  });
}

console.log(`Running ${names.length} checks, ${limit} at a time.`);
const queue = [...names];
await Promise.all(
  Array.from({ length: limit }, async () => {
    for (let name = queue.shift(); name !== undefined; name = queue.shift()) {
      await run(name);
    }
  })
);

const failed = results.filter((result) => result.code !== 0);
if (inGitHubActions) {
  for (const result of results.filter((entry) => entry.code === 0)) {
    console.log(`::group::${result.name} output`);
    process.stdout.write(withNewline(result.output));
    console.log('::endgroup::');
  }
}
for (const result of failed) {
  console.log(`\n===== FAIL: pnpm ${result.name} (exit ${result.code}) =====`);
  process.stdout.write(withNewline(result.output));
}

console.log('\nTimings (slowest first):');
for (const result of results.toSorted((a, b) => b.duration - a.duration)) {
  console.log(
    `  ${result.code === 0 ? 'pass' : 'FAIL'}  ${result.name.padEnd(width)}  ${seconds(result.duration)}`
  );
}
const wall = seconds(performance.now() - started);
if (failed.length > 0) {
  console.log(
    `\n${failed.length} of ${names.length} checks failed in ${wall}: ${failed.map((result) => result.name).join(', ')}`
  );
  process.exitCode = 1;
} else {
  console.log(`\nAll ${names.length} checks passed in ${wall}.`);
}
