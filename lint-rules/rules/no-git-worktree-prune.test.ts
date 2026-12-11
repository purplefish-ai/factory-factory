import { describe, expect, it } from 'vitest';
import { describeRuleFixtures, readProjectConfig } from '../testing/rule-fixtures';

const RULE = 'factory/no-git-worktree-prune';
const scopes = readProjectConfig().overrides.filter(
  (override) => override.rules[RULE] !== undefined
);

describe('git worktree prune', () => {
  it('is rejected everywhere under src', () => {
    expect(scopes.map((override) => [override.files, override.rules[RULE]])).toEqual([
      [['src/**/*.{ts,tsx,mjs}'], 'error'],
    ]);
  });
});

const at = (file: string, source: string) => ({ file, source });

describeRuleFixtures('no-git-worktree-prune', {
  files: scopes.flatMap((override) => override.files),
  rejected: [
    at(
      'src/backend/clients/git.ts',
      "export const prune = (cwd: string) => gitCommand(['worktree', 'prune'], cwd);"
    ),
    at(
      'src/backend/clients/git-c.ts',
      "export const prune = (repo: string) => gitCommandC(repo, ['worktree', 'prune', '--expire', 'now']);"
    ),
    at(
      'src/backend/clients/exec-file.ts',
      "execFile('git', ['-C', repo, 'worktree', 'prune'], callback);"
    ),
    // Arguments built before the call, double quotes and templates.
    at('src/backend/clients/args.ts', 'const args = ["worktree", `prune`];\nspawn("git", args);'),
    at(
      'src/backend/clients/constant.ts',
      "const PRUNE = 'prune';\nconst args = ['worktree', PRUNE, '-v'];\ngitCommand(args, cwd);"
    ),
    // A constant declared after its use, and a conditional argument.
    at(
      'src/backend/clients/later.ts',
      "export const run = (cwd: string) => gitCommand(['worktree', PRUNE], cwd);\nconst PRUNE = 'prune';"
    ),
    at(
      'src/backend/clients/conditional.ts',
      "export const run = (dry: boolean) => gitCommand(['worktree', dry ? 'list' : 'prune'], cwd);"
    ),
    // Aliased and promisified child_process functions.
    at(
      'src/backend/clients/alias.ts',
      "import { execFile as run } from 'node:child_process';\nrun('git', ['worktree', 'prune'], callback);"
    ),
    at(
      'src/backend/clients/promisified.ts',
      "import { execFile } from 'node:child_process';\nimport { promisify } from 'node:util';\nconst runGit = promisify(execFile);\nexport const prune = () => runGit('git', ['worktree', 'prune']);"
    ),
    // A shell command.
    at('src/backend/clients/shell.ts', "await execShell('git worktree prune', { cwd });"),
    at('src/backend/clients/shell-c.ts', 'exec(`git -C repo worktree prune --verbose`);'),
    at('src/backend/clients/compound.ts', 'execShell(\'cd repo && git "worktree" prune\');'),
    at('src/backend/clients/sh-c.ts', "spawn('sh', ['-c', 'git worktree prune']);"),
    at('src/backend/clients/sudo.ts', "execShell('sudo -n git worktree prune');"),
    at('src/backend/clients/env-argv.ts', "spawn('env', ['git', 'worktree', 'prune']);"),
    at('src/cli/cleanup.mjs', "spawnSync('git', ['worktree', 'prune'], { cwd });"),
  ],
  accepted: [
    at(
      'src/backend/clients/remove.ts',
      "export const remove = (cwd: string, path: string) => gitCommand(['worktree', 'remove', '--force', path], cwd);"
    ),
    at('src/backend/clients/list.ts', "gitCommandC(repo, ['worktree', 'list', '--porcelain']);"),
    at('src/backend/clients/remote.ts', "gitCommand(['remote', 'prune', 'origin'], cwd);"),
    at('src/backend/clients/order.ts', "gitCommand(['prune', 'worktree'], cwd);"),
    // Arrays and text no process call runs.
    at('src/backend/clients/data.ts', "export const words = ['worktree', 'prune'];"),
    at('src/backend/clients/regex.ts', "/prune/.exec('git worktree prune');"),
    at('src/backend/clients/echo.ts', "execShell('echo git worktree prune');"),
    at(
      'src/backend/clients/message.ts',
      "logger.info('Removed one registration, as git worktree prune does for one entry');"
    ),
    at('scripts/cleanup.ts', "spawnSync('git', ['worktree', 'prune']);"),
  ],
});
