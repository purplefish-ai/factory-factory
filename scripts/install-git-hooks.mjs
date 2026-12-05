#!/usr/bin/env node
// The `prepare` script: points this checkout's Git hooks at the committed `.husky`
// directory, with no hook manager. pnpm runs it on every install in a checkout, never for
// registry installs. Node keeps it working where pnpm runs scripts with cmd.exe.
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';

// A source archive has no .git; never configure a repository that merely encloses it.
// In a linked worktree .git is a file, and the setting is shared by every worktree.
if (existsSync('.git')) {
  const result = spawnSync('git', ['config', 'core.hooksPath', '.husky'], { stdio: 'inherit' });
  if (result.error) {
    console.warn(`Git hooks were not installed: ${result.error.message}`);
  } else if (result.status !== 0) {
    process.exitCode = result.status ?? 1;
  }
}
