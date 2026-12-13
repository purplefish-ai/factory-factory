#!/usr/bin/env node
// The `prepare` script: points this checkout's Git hooks at the committed `.husky`
// directory, with no hook manager. pnpm runs it on every install in a checkout, never for
// registry installs. Node keeps it working where pnpm runs scripts with cmd.exe.
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, realpathSync, writeFileSync } from 'node:fs';

// Configure only a checkout whose top level is this package. A source archive has no
// repository of its own, and Git would otherwise find one that merely encloses it.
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
  // Git runs hooks from `.husky/_`, as it did under husky, so every worktree shares one
  // setting whichever branch it has checked out. This worktree's own ignored `.husky/_`
  // runs its checked-out hook through sh, which needs no executable bit.
  mkdirSync('.husky/_', { recursive: true });
  writeFileSync('.husky/_/.gitignore', '*\n');
  // A branch without a hook commits or pushes freely, as Git does when a hook is absent.
  for (const hook of ['pre-commit', 'pre-push']) {
    writeFileSync(
      `.husky/_/${hook}`,
      `#!/bin/sh\nhook="$(dirname "$0")/../${hook}"\n[ -f "$hook" ] || exit 0\nexec sh "$hook" "$@"\n`
    );
    // Also covers a shim husky left behind, whose mode writeFileSync would keep.
    chmodSync(`.husky/_/${hook}`, 0o755);
  }
  const result = spawnSync('git', ['config', 'core.hooksPath', '.husky/_'], { stdio: 'inherit' });
  process.exitCode = result.status ?? 1;
}
