import { afterEach, describe, expect, test } from 'vitest';
import {
  checkGuidance,
  formatGuidanceViolation,
  parseTopLevelTree,
  topLevelNames,
} from './check-guidance';
import {
  checkCodeAnchors,
  checkIndexes,
  checkPnpmCommands,
  pnpmScriptName,
} from './check-guidance-links';
import { removeTemporaryRepositories, repositoryWith } from './check-guidance.test-support';

afterEach(removeTemporaryRepositories);

const anchorFix =
  "point it at a heading docs/guide.md has (GitHub's slug: lower case, spaces to hyphens, punctuation dropped), or drop the anchor.";

describe('anchors cited in code', () => {
  const guide = { 'docs/guide.md': '# Guide\n\n## Small text\n\n## Callouts, and chips\n' };

  function anchorViolations(files: Record<string, string>) {
    const repository = repositoryWith({ ...guide, ...files });
    return checkCodeAnchors(repository, topLevelNames(repository.files)).map(
      formatGuidanceViolation
    );
  }

  test('accepts anchors that name a heading, from the root or the citing file', () => {
    expect(
      anchorViolations({
        'lint-rules/rules/rule.mjs': [
          '// Explained in docs/guide.md#small-text.',
          'const message = `Use a chip (docs/guide.md#callouts-and-chips).`;',
          '',
        ].join('\n'),
        'src/client/globals.css': '/* See ../../docs/guide.md#small-text */\n',
        'scripts/tool.ts': '// https://example.com/docs/guide.md#retired is not ours.\n',
      })
    ).toEqual([]);
  });

  test('rejects a retired anchor and a removed guide in rules, scripts and source', () => {
    expect(
      anchorViolations({
        'lint-rules/rules/rule.mjs': [
          '// Explained in docs/guide.md#small-text.',
          'const message = `Use a chip (docs/guide.md#callouts).`;',
          '',
        ].join('\n'),
        'scripts/tool.ts': '/**\n * See docs/removed.md#setup.\n */\n',
        'src/client/component.tsx': '// Guide: ./AGENTS.md#public-api\n',
      })
    ).toEqual([
      `lint-rules/rules/rule.mjs:2: anchors: \`docs/guide.md#callouts\` names a heading that does not exist in docs/guide.md. Fix: ${anchorFix}`,
      'scripts/tool.ts:2: anchors: `docs/removed.md#setup` names docs/removed.md, which does not exist. Fix: point it at the guide and heading that now explain this, or remove it.',
      'src/client/component.tsx:1: anchors: `./AGENTS.md#public-api` names src/client/AGENTS.md, which does not exist. Fix: point it at the guide and heading that now explain this, or remove it.',
    ]);
  });

  test('reads a root guide deleted since the base ref from the root, not beside the code', () => {
    const repository = repositoryWith({
      'src/area/GUIDE.md': '# Setup\n',
      'src/area/thing.ts': '// See GUIDE.md#setup.\n',
    });
    const base = parseTopLevelTree('100644 blob 0123abc\tGUIDE.md\0');

    expect(checkCodeAnchors(repository, topLevelNames(repository.files))).toEqual([]);
    expect(
      checkGuidance(repository, {}, undefined, base).map((violation) => violation.problem)
    ).toEqual(['`GUIDE.md#setup` names GUIDE.md, which does not exist.']);
  });

  test('leaves tests, Markdown and other directories alone', () => {
    expect(
      anchorViolations({
        'scripts/tool.test.ts': "const fixture = 'docs/guide.md#retired';\n",
        'src/thing.spec.tsx': "const fixture = 'docs/guide.md#retired';\n",
        'e2e/flow.ts': '// docs/guide.md#retired\n',
        'src/AGENTS.md': 'See docs/guide.md#retired.\n',
      })
    ).toEqual([]);
  });
});

describe('pnpm commands in Markdown', () => {
  const packageJson = JSON.stringify({ scripts: { check: 'x', 'check:guidance': 'y', test: 'z' } });

  test('reads the script a command line runs', () => {
    expect(pnpmScriptName('check:guidance')).toBe('check:guidance');
    expect(pnpmScriptName('--filter app run build -- --watch')).toBe('build');
    expect(pnpmScriptName('-C sub lint')).toBe('lint');
    expect(pnpmScriptName('exec tsx scripts/a.ts')).toBeUndefined();
    expect(pnpmScriptName('install --frozen-lockfile')).toBeUndefined();
    expect(pnpmScriptName('<script>')).toBeUndefined();
    expect(pnpmScriptName('run')).toBeUndefined();
    expect(pnpmScriptName('--version')).toBeUndefined();
    expect(pnpmScriptName('version patch')).toBeUndefined();
    expect(pnpmScriptName('whoami')).toBeUndefined();
    expect(pnpmScriptName('sbom')).toBeUndefined();
  });

  test('accepts scripts, pnpm commands and placeholders', () => {
    const repository = repositoryWith({
      'package.json': packageJson,
      'docs/guide.md': [
        'Run `pnpm check`, `pnpm check:guidance`, `pnpm test -- scripts/x.test.ts`,',
        '`pnpm install`, `pnpm exec tsx a.ts`, `pnpm <script>` and',
        '`env -u DATABASE_PATH pnpm test`. The file `pnpm-lock.yaml` is no command.',
        '',
        '```sh',
        'pnpm retired',
        '```',
        '',
      ].join('\n'),
      'CHANGELOG.md': 'Removed `pnpm retired`.\n',
    });

    expect(checkPnpmCommands(repository)).toEqual([]);
  });

  test('rejects a command that names no script, wherever it is in a span', () => {
    const repository = repositoryWith({
      'package.json': packageJson,
      'docs/guide.md': 'Run `pnpm check`.\n\nThen `pnpm typecheck && pnpm run lint:all`.\n',
      'src/area/AGENTS.md': 'Run `pnpm check:guidence`.\n',
    });

    expect(checkPnpmCommands(repository).map(formatGuidanceViolation)).toEqual([
      'docs/guide.md:3: commands: `pnpm typecheck` is neither a package.json script nor a pnpm command. Fix: name a script package.json defines, or remove the command.',
      'docs/guide.md:3: commands: `pnpm lint:all` is neither a package.json script nor a pnpm command. Fix: name a script package.json defines, or remove the command.',
      'src/area/AGENTS.md:1: commands: `pnpm check:guidence` is neither a package.json script nor a pnpm command. Fix: name a script package.json defines, or remove the command.',
    ]);
  });
});

describe('indexes', () => {
  const recipe = '# R\n';

  test('accepts notes and recipes their README links, with or without ./ and anchors', () => {
    const repository = repositoryWith({
      'docs/architecture/README.md': '[a](./a.md) and [b](b.md#part)\n',
      'docs/architecture/a.md': '# A\n',
      'docs/architecture/b.md': '# B\n',
      'docs/recipes/README.md': '| [run](run.md) | when |\n',
      'docs/recipes/run.md': recipe,
    });

    expect(checkIndexes(repository)).toEqual([]);
  });

  test('rejects a note or recipe its README does not link', () => {
    const repository = repositoryWith({
      'docs/architecture/README.md': '[a](./a.md); `b.md` is only named.\n',
      'docs/architecture/a.md': '# A\n',
      'docs/architecture/b.md': '# B\n',
      'docs/recipes/README.md': '| Recipe | Use when |\n',
      'docs/recipes/run.md': recipe,
      'docs/recipes/Upper.md': recipe,
    });

    expect(checkIndexes(repository).map(formatGuidanceViolation)).toEqual([
      'docs/architecture/b.md: indexes: is not linked from docs/architecture/README.md. Fix: add a row linking it to the table in docs/architecture/README.md, saying what it covers or when to use it.',
      'docs/recipes/run.md: indexes: is not linked from docs/recipes/README.md. Fix: add a row linking it to the table in docs/recipes/README.md, saying what it covers or when to use it.',
      'docs/recipes/Upper.md: indexes: is not linked from docs/recipes/README.md. Fix: add a row linking it to the table in docs/recipes/README.md, saying what it covers or when to use it.',
    ]);
  });
});

describe('wiring', () => {
  test('the guidance check runs the anchor, command and index rules', () => {
    const repository = repositoryWith({
      'package.json': JSON.stringify({ scripts: {} }),
      'docs/guide.md': '# Guide\n\nRun `pnpm gone`.\n',
      'docs/architecture/README.md': '# Notes\n',
      'docs/architecture/orphan.md': '# Orphan\n',
      'scripts/tool.ts': '// docs/guide.md#gone\n',
    });

    expect(checkGuidance(repository, {}).map((violation) => violation.rule)).toEqual([
      'anchors',
      'commands',
      'indexes',
    ]);
  });
});
