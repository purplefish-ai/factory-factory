#!/usr/bin/env node
// The `prepare` script: points this checkout's Git hooks at the committed `.husky`
// directory, with no hook manager. pnpm runs it on every install in a checkout, never for
// registry installs. Node keeps it working where pnpm runs scripts with cmd.exe.
import { spawnSync } from 'node:child_process';
import { realpathSync } from 'node:fs';

// Configure only a checkout whose top level is this package. A source archive has no
// repository of its own, and Git would otherwise find one that merely encloses it. In a
// linked worktree the setting is shared by every worktree.
const topLevel = spawnSync('git', ['rev-parse', '--show-toplevel'], {
  encoding: 'utf8',
  stdio: ['ignore', 'pipe', 'ignore'],
});
if (topLevel.error) {
  console.warn(`Git hooks were not installed: ${topLevel.error.message}`);
} else if (
  topLevel.status === 0 &&
  realpathSync(topLevel.stdout.trim()) === realpathSync(process.cwd())
) {
  const result = spawnSync('git', ['config', 'core.hooksPath', '.husky'], { stdio: 'inherit' });
  process.exitCode = result.status ?? 1;
}
