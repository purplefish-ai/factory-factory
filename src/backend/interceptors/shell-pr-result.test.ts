import { describe, expect, it } from 'vitest';
import {
  shellCreatedPrUrls,
  shellPRCreateIntent,
  shellPRCreationCoordinates,
} from './shell-pr-result';

const first = 'https://github.com/org/repo/pull/1';
const second = 'https://github.com/org/repo/pull/2';
function detect(command: string, content: string) {
  return shellCreatedPrUrls({
    toolUseId: '1',
    toolName: 'Bash',
    input: { command },
    output: { content, isError: false },
  });
}

describe('shell PR creation results', () => {
  it('returns both URLs from compound creates', () => {
    expect(
      detect('gh pr create 2>&1 | tail -1; cd other && gh pr create', `${first}\n${second}`)
    ).toEqual([first, second]);
  });
  it('recognizes a command substitution that captures and prints the creation result', () => {
    expect(
      detect(
        'cd ~/worktrees/feature && PR=$(gh pr create --base main --title "Change" --body-file .tmp/body.md 2>&1 | tail -1); echo "$PR"; dir=$(pwd); printf "%s" "$dir"',
        `${first}\nOther command completed\n`
      )
    ).toEqual([first]);
  });
  it.each([
    'PR=$(gh pr create --base main --head new); gh pr view unrelated --json url --jq .url',
    'PR=$(gh pr create --base main --head new); echo "$OTHER"',
    'PR=$(gh pr create --base main --head new; gh pr view unrelated --json url --jq .url); echo "$PR"',
  ])('ignores stdout unrelated to the captured creation result in %s', (command) => {
    expect(detect(command, first)).toEqual([]);
  });

  it('rejects an unrelated URL printed after an empty captured creation result', () => {
    expect(
      detect('PR=$(gh pr create --base main --head new); echo "$PR"; echo "$OTHER"', `\n${first}`)
    ).toEqual([]);
  });
  it('recognizes the collection POST and its implicit method', () => {
    expect(detect("gh api repos/org/repo/pulls -f title=hello --jq '.html_url'", first)).toEqual([
      first,
    ]);
    expect(detect('gh api -X POST repos/org/repo/pulls', first)).toEqual([first]);
  });
  it('reads the canonical REST response field and ignores links in the body', () => {
    expect(
      detect(
        'gh api -X POST repos/org/repo/pulls',
        JSON.stringify({ body: second, html_url: first, number: 1 })
      )
    ).toEqual([first]);
  });

  it('ignores an unrelated tool whose title describes a command', () => {
    expect(
      shellCreatedPrUrls({
        toolUseId: 'a',
        toolName: 'create_issue',
        input: { title: 'gh pr create' },
        output: { content: first, isError: false },
      })
    ).toEqual([]);
  });

  it.each([
    'gh \\\n  pr \\\n create',
    'gh p\\\nr create',
    '(gh pr create)',
    '(cd other && (gh pr create))',
  ])('recognizes shell grouping and line continuations in %s', (command) => {
    expect(detect(command, first)).toEqual([first]);
  });
  it.each([
    'rg "gh pr create" log',
    "echo 'x; gh pr create'",
    "cat <<'EOF'\ngh pr create\nEOF",
    'gh api repos/org/repo/pulls -X GET -f page=1',
    'gh api repos/org/repo/pulls/1/comments -f body=x',
    'gh api --jq repos/org/repo/pulls -f title=x',
    'echo noop # gh pr create',
    'args=(gh pr create)',
  ])('ignores non-creates in %s', (command) => expect(detect(command, first)).toEqual([]));
});

describe('global GitHub repository options in creation evidence', () => {
  function event(command: string) {
    return { toolUseId: '1', toolName: 'Bash', input: { command } };
  }

  it.each([
    '-R "github.com/Org/Repo.git"',
    '--repo github.com/Org/Repo.git',
    '--repo=github.com/Org/Repo.git',
    '-Rgithub.com/Org/Repo.git',
    '-R=github.com/Org/Repo.git',
  ])('normalizes %s across captured results and historical coordinates and intent', (option) => {
    const command = `gh ${option} pr create --base main --head change`;
    const captured = `PR=$(${command}); echo "$PR"`;
    const url = 'https://github.com/org/repo.git/pull/4';
    expect(detect(captured, url)).toEqual([url]);
    expect(detect(captured, first)).toEqual([]);
    const facts = { repo: 'Org/Repo.git', headBranch: 'change', baseBranch: 'main' };
    expect(shellPRCreationCoordinates(event(captured))).toEqual(facts);
    expect(shellPRCreationCoordinates(event(command))).toEqual(facts);
    expect(shellPRCreateIntent(event(command))).toMatchObject({
      repo: { owner: 'Org', repo: 'Repo.git' },
      headBranch: 'change',
      baseBranch: 'main',
    });
  });

  it('uses a literal unqualified repository only for paired output and coordinates', () => {
    const command = 'gh -R org/repo pr create --base main --head change';
    expect(detect(`PR=$(${command}); echo "$PR"`, first)).toEqual([first]);
    expect(shellPRCreationCoordinates(event(command))).toMatchObject({ repo: 'org/repo' });
    expect(shellPRCreateIntent(event(command), { allowImplicitRepository: true })).toBeNull();
  });

  it.each([
    'gh --repo "$TARGET" pr create --base main --head change',
    'gh -R example.local/org/repo pr create --base main --head change',
    'gh --repo=github.com/org/.. pr create --base main --head change',
    'gh -R github.com/org/repo --repo github.com/other/repo pr create -B main -H change',
    'gh -R github.com/org/repo pr create --repo github.com/other/repo -B main -H change',
    'gh --repo pr create --base main --head change',
    'GH_REPO=other/repo gh -R github.com/org/repo pr create -B main -H change',
    'GH_HOST=example.local gh -R org/repo pr create -B main -H change',
  ])('rejects ambiguous or unsupported repository selectors in %s', (command) => {
    const captured = `PR=$(${command}); echo "$PR"`;
    expect(detect(captured, first)).toEqual([]);
    expect(shellPRCreationCoordinates(event(command))).toBeNull();
    expect(shellPRCreationCoordinates(event(captured))).toBeNull();
    expect(shellPRCreateIntent(event(command), { allowImplicitRepository: true })).toBeNull();
  });
});

describe('PR create recovery intent', () => {
  function intent(command: string) {
    return shellPRCreateIntent({ toolUseId: '1', toolName: 'Bash', input: { command } });
  }

  const create =
    'gh pr create --base main --head user/feature --title "Fix issue" --body-file .tmp/pr-body.md';
  const cd = 'cd ~/worktrees/project/feature && ';
  const view = "gh pr view user/feature --json number,url,isDraft --jq 'summary'";
  it.each([
    `${cd}${create} 2>&1 | tail -1`,
    `${cd}${create} 2>&1 | tail -2`,
    `${cd}${create} >/dev/null 2>&1; ${view}`,
    `${cd}${create} >/dev/null 2>&1; ${view} 2>&1 | tail -1; gh pr view 42 --json state --jq .state`,
    `${cd}${create}; cd /another/worktree`,
  ])('extracts the checkout and exact refs from %s', (command) => {
    expect(intent(command)).toMatchObject({
      directory: '~/worktrees/project/feature',
      headBranch: 'user/feature',
      baseBranch: 'main',
    });
  });

  it('carries the edited body file to checkout validation', () => {
    expect(
      intent(
        `${cd}sed -i '' 's/(PUSH_TESTS)/(278 files, 3,393 tests)/' .tmp/pr-body.md && ${create} 2>&1 | tail -1`
      )
    ).toEqual({
      directory: '~/worktrees/project/feature',
      headBranch: 'user/feature',
      baseBranch: 'main',
      repo: null,
      editedBodyFile: '.tmp/pr-body.md',
    });
  });

  it('accepts escaped-newline continuations between literal tokens', () => {
    expect(
      intent(`${cd}gh pr create \\\n --base main \\\n --head user/feature 2>&1 | tail -1`)
    ).toMatchObject({ headBranch: 'user/feature', baseBranch: 'main' });
  });

  it('accepts an explicit GitHub repo and complete flag tokens', () => {
    expect(
      intent("gh pr create --repo=github.com/org/repo -B main -H user/branch -t '--head another'")
    ).toMatchObject({
      directory: null,
      repo: { owner: 'org', repo: 'repo' },
      headBranch: 'user/branch',
    });
  });

  it('preserves a literal .git suffix in a host-qualified repository name', () => {
    expect(intent('gh pr create --repo github.com/org/repo.git -H change -B main')).toMatchObject({
      repo: { owner: 'org', repo: 'repo.git' },
    });
  });

  it.each([
    `${create}`,
    `cd /workspace/link/../feature && ${create}`,
    `cd ~/worktrees/./feature && ${create}`,
    `${cd}${create}\r; ${view}`,
    `${cd}${create}\u00a0; ${view}`,
    `${cd}${create}; cd /other && pnpm review:pr stamp`,
    `${cd}${create}; sh -c 'gh pr create'`,
    `${cd}${create}; git remote set-url origin other`,
    `${cd}${create}; ${create}`,
    `${cd}${create} --head other`,
    `${cd}${create} --dry-run`,
    `${cd}${create} --web`,
    `${cd}${create} -h`,
    `${cd}${create} --repo org/repo`,
    `${cd}GH_REPO=org/other ${create}`,
    `cd '~/literal' && ${create}`,
    `cd /not/sure/* && ${create}`,
    `${cd}${create.replace('user/feature', 'user:feature')}`,
    `${cd}${create.replace('user/feature', '$BRANCH')}`,
    `${cd}${create.replace('user/feature', `\${BRANCH}`)}`,
    `echo "${create}"; ${cd}${create}`,
    `${cd}sed -i '' 's/x/y/e' .tmp/pr-body.md && ${create}`,
    `${cd}sed -i '' 's/x/y/' .git/config && ${create.replace('.tmp/pr-body.md', '.git/config')}`,
    `${cd}${create} 2 >&1 | tail -1`,
  ])('skips unsupported or ambiguous shell input %s', (command) => {
    expect(intent(command)).toBeNull();
  });
});
