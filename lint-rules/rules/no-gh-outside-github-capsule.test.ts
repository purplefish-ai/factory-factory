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
    at('src/backend/orchestration/review.ts', "await execFileAsync('gh', ['pr', 'view', '1']);"),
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
  ],
});
