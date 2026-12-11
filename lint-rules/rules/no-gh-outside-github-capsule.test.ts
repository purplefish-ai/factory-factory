import { describe, expect, it } from 'vitest';
import { describeRuleFixtures, readProjectConfig } from '../testing/rule-fixtures';

const RULE = 'factory/no-gh-outside-github-capsule';
const scopes = readProjectConfig().overrides.filter(
  (override) => override.rules[RULE] !== undefined
);

describe('gh processes', () => {
  it('are rejected everywhere under src except the GitHub capsule', () => {
    expect(scopes.map((override) => [override.files, override.rules[RULE]])).toEqual([
      [['src/**/*.{ts,tsx,mjs}'], 'error'],
    ]);
  });
});

const at = (file: string, source: string) => ({ file, source });

describeRuleFixtures('no-gh-outside-github-capsule', {
  files: scopes.flatMap((override) => override.files),
  rejected: [
    at(
      'src/backend/orchestration/review.ts',
      "const execFileAsync = promisify(execFile);\nawait execFileAsync('gh', ['pr', 'view', '1']);"
    ),
    at('src/backend/orchestration/exec-file.ts', "execFile('gh', ['api', 'user'], callback);"),
    at('src/backend/interceptors/spawn.ts', "spawn('gh', ['auth', 'status']);"),
    at(
      'src/backend/interceptors/member.ts',
      "import childProcess from 'node:child_process';\nchildProcess.spawnSync('gh', ['--version']);"
    ),
    at('src/backend/trpc/helper.ts', "await execCommand('gh', ['repo', 'create', name]);"),
    at(
      'src/backend/trpc/path.ts',
      "await execCommand('/opt/homebrew/bin/gh', ['auth', 'status']);"
    ),
    // Shell commands, a template and a command held in a constant.
    at('src/backend/trpc/shell.ts', "await execShell('gh pr list --json number', { cwd });"),
    at('src/backend/trpc/template.ts', 'exec(`gh auth status`);'),
    at('src/backend/trpc/constant.ts', "const GH = 'gh';\nspawn(GH, ['auth', 'status']);"),
    at('src/cli/setup.mjs', "spawn('gh', ['auth', 'login'], { stdio: 'inherit' });"),
    // Later in a shell command line, quoted, after an assignment or in `sh -c`.
    at('src/backend/trpc/compound.ts', "await execShell('cd repo && gh pr view 1');"),
    at('src/backend/trpc/quoted.ts', 'exec(\'"gh" auth status\');'),
    at('src/backend/trpc/assignment.ts', "await execShell('GH_PAGER= gh pr list');"),
    at('src/backend/trpc/sh-c.ts', "spawn('sh', ['-c', 'gh auth status']);"),
    // Aliased and promisified, and a constant declared after its use.
    at(
      'src/backend/trpc/alias.ts',
      "import { spawn as run } from 'node:child_process';\nrun('gh', ['auth', 'status']);"
    ),
    at(
      'src/backend/trpc/promisified.ts',
      "import { execFile } from 'node:child_process';\nimport { promisify } from 'node:util';\nconst runGh = promisify(execFile);\nexport const status = () => runGh(GH, ['auth', 'status']);\nconst GH = 'gh';"
    ),
    // Wrapper commands, and an aliased promisify.
    at('src/backend/trpc/env.ts', "await execShell('env -i PATH=/usr/bin gh auth status');"),
    at('src/backend/trpc/env-argv.ts', "spawn('env', ['gh', 'auth', 'status']);"),
    at(
      'src/backend/trpc/wrap.ts',
      "import { execFile } from 'node:child_process';\nimport { promisify as wrap } from 'node:util';\nconst run = wrap(execFile);\nexport const status = () => run('gh', ['auth', 'status']);"
    ),
    // A path that only contains the capsule's.
    at('src/vendor/src/backend/services/github/copy.ts', "spawn('gh', ['auth', 'status']);"),
  ],
  accepted: [
    at(
      'src/backend/services/github/service/github-cli/executor.ts',
      "await execFileAsync('gh', args, { maxBuffer });"
    ),
    at(
      'src/backend/services/github/service/github-cli/auth-check.ts',
      "await execCommand('gh', ['auth', 'status']);"
    ),
    at('src/backend/orchestration/git.ts', "await execCommand('git', ['status']);"),
    at('src/backend/orchestration/ghost.ts', "spawn('ghostty', ['--version']);"),
    at('src/backend/interceptors/parse.ts', "const words = ['gh', 'pr', 'create'];"),
    at('src/backend/interceptors/match.ts', "export const isGh = (word: string) => word === 'gh';"),
    at('scripts/release.ts', "spawnSync('gh', ['release', 'create']);"),
    at('src/backend/interceptors/regex.ts', "/^gh pr/.exec('gh pr view 1');"),
    at('src/backend/interceptors/echo.ts', "execShell('echo gh pr view');"),
  ],
});
