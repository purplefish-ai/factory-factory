import { describe, expect, it } from 'vitest';
import { commandSignatures, stripHeredocs } from './command-signature';

describe('commandSignatures', () => {
  it('keeps the tool and up to two subcommand words', () => {
    expect(commandSignatures('git status')).toEqual(['git status']);
    expect(commandSignatures('pnpm run test:unit src/foo.ts --watch')).toEqual(['pnpm run']);
    expect(commandSignatures('gh pr view 123 --json state')).toEqual(['gh pr view']);
  });

  it('splits on pipes, &&, || and semicolons', () => {
    expect(commandSignatures('cat a.txt | grep foo && git add . ; git commit -m "x y"')).toEqual([
      'cat',
      'grep',
      'git add',
      'git commit',
    ]);
  });

  it('keeps only the program name for tools without subcommands', () => {
    expect(commandSignatures('echo hunter2')).toEqual(['echo']);
    expect(commandSignatures('mysql secretdb')).toEqual(['mysql']);
    expect(commandSignatures('./deploy prod-key')).toEqual(['deploy']);
    expect(commandSignatures('/usr/local/bin/psql prod-db')).toEqual(['psql']);
    expect(commandSignatures('ssh deploy-box')).toEqual(['ssh']);
  });

  it('keeps only listed subcommands, to two levels, and drops everything else', () => {
    expect(commandSignatures('git checkout feature-x')).toEqual(['git checkout']);
    expect(commandSignatures('git rebase origin/main')).toEqual(['git rebase']);
    expect(commandSignatures('pnpm test')).toEqual(['pnpm test']);
    expect(commandSignatures('gh pr create --title x')).toEqual(['gh pr create']);
    expect(commandSignatures('gh auth login --with-token')).toEqual(['gh auth login']);
    expect(commandSignatures('docker compose up -d')).toEqual(['docker compose up']);
    expect(commandSignatures('kubectl get pods')).toEqual(['kubectl get']);
    expect(commandSignatures('kubectl rollout status deploy/api')).toEqual([
      'kubectl rollout status',
    ]);
  });

  it('never keeps a token or name that merely looks like a subcommand', () => {
    expect(commandSignatures('cargo login abc123def')).toEqual(['cargo login']);
    expect(commandSignatures('docker run myimage')).toEqual(['docker run']);
    expect(commandSignatures('git remote add origin-secret-name')).toEqual(['git remote']);
    expect(commandSignatures('gh pr hunter2')).toEqual(['gh pr']);
    expect(commandSignatures('npx some-secret-package')).toEqual(['npx']);
    expect(commandSignatures('make deploy-prod-key')).toEqual(['make']);
    expect(commandSignatures('pnpm run my-secret-script')).toEqual(['pnpm run']);
  });

  it('splits on a single & and parses backtick substitutions', () => {
    expect(commandSignatures('git fetch & git status')).toEqual(['git fetch', 'git status']);
    expect(commandSignatures('echo `git rev-parse HEAD`')).toEqual(['echo', 'git rev-parse']);
  });

  it('drops env prefixes, flags, paths, numbers and quoted strings', () => {
    expect(commandSignatures('NODE_ENV=test FOO=bar vitest run ./src/a.test.ts')).toEqual([
      'vitest run',
    ]);
    expect(commandSignatures('curl -s "https://example.com/secret" -H "Authorization: x"')).toEqual(
      ['curl']
    );
    expect(commandSignatures('sleep 30')).toEqual(['sleep']);
  });

  it('drops heredoc bodies', () => {
    const input = [
      'cat <<EOF > notes.md',
      'rm -rf everything',
      'git push --force',
      'EOF',
      'git status',
    ].join('\n');
    expect(commandSignatures(input)).toEqual(['cat', 'git status']);
  });

  it('handles quoted and dashed heredoc delimiters', () => {
    const input = ["python3 - <<'PY'", 'import os', 'os.system("ls")', 'PY', 'pnpm check'].join(
      '\n'
    );
    expect(commandSignatures(input)).toEqual(['python3', 'pnpm check']);
    expect(stripHeredocs('cat <<-"END"\n\tbody\n\tEND\nls')).toBe('cat <<-"END"\nls');
  });

  it('handles a heredoc inside a command substitution', () => {
    const input = [
      "git commit -m \"$(cat <<'EOF'",
      'Fix the thing',
      '',
      'rm -rf /',
      'EOF',
      ')"',
    ].join('\n');
    expect(commandSignatures(input)).toEqual(['git commit', 'cat']);
  });

  it('skips shell keywords', () => {
    const input =
      'for f in a b; do echo $f; done; if test -f x; then ls; fi; while true; do sleep 1; done';
    expect(commandSignatures(input)).toEqual(['echo', 'test', 'ls', 'true', 'sleep']);
  });

  it('keeps commands inside double-quoted substitutions', () => {
    expect(commandSignatures('echo "head: $(git rev-parse HEAD)"')).toEqual([
      'echo',
      'git rev-parse',
    ]);
  });

  it('caps the number of signatures', () => {
    const many = Array.from({ length: 500 }, () => 'ls').join('\n');
    expect(commandSignatures(many).length).toBe(200);
  });

  it('keeps backtick substitutions inside double quotes', () => {
    expect(commandSignatures('echo "head: `git rev-parse` done"')).toEqual([
      'echo',
      'git rev-parse',
    ]);
  });

  it('keeps only the name of a program that shares a name with an object property', () => {
    expect(commandSignatures('constructor prototype x')).toEqual(['constructor']);
    expect(commandSignatures('toString valueOf')).toEqual(['toString']);
  });
});
