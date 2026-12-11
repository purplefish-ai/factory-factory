import { posix } from 'node:path';
import { z } from 'zod';
import {
  codeSpanPattern,
  decode,
  type GuidanceRepository,
  type GuidanceViolation,
  hasAnchor,
  isReferenceScope,
  lineNumberAt,
  markdownLinkTargets,
  missingAnchor,
  type TopLevelNames,
  withoutFencedCode,
} from './guidance-markdown';

/**
 * Code whose comments and messages cite guides: lint rules (their messages
 * tell an agent where the rule is explained), scripts and the application.
 * Tests are left out: their fixtures cite guides that do not exist.
 */
const codeAnchorDirectories = ['lint-rules/', 'scripts/', 'src/'];
const codeAnchorExtensions = /\.(?:[cm]?[jt]sx?|css|json)$/;
const testFilePattern = /(?:\.(?:test|spec|test-support)\.[^/]+|\/__fixtures__\/.*)$/;

// A path ending in `.md`, then `#` and an anchor of slug characters, not
// preceded by another path character (so a URL's path is skipped by its host).
const codeAnchorPattern = /(?<![\w./@:-])((?:\.\.?\/)*[\w-][\w.-]*(?:\/[\w.-]+)*\.md)#([\w%-]+)/g;

function isCodeAnchorScope(file: string): boolean {
  return (
    codeAnchorDirectories.some((directory) => file.startsWith(directory)) &&
    codeAnchorExtensions.test(file) &&
    !testFilePattern.test(file)
  );
}

/**
 * A guide path cited in code: from the repository root when it starts with a
 * top-level directory or is a root file, otherwise from the citing file.
 */
function resolveCodeReference(file: string, path: string, topLevel: TopLevelNames): string {
  const [first = ''] = path.split('/');
  const fromRoot = path.includes('/') ? topLevel.directories.has(first) : topLevel.files.has(path);
  return fromRoot && !path.startsWith('.')
    ? posix.normalize(path)
    : posix.normalize(posix.join(posix.dirname(file), path));
}

/** Every `<guide>.md#<anchor>` in lint rules, scripts and source names a heading of that guide. */
export function checkCodeAnchors(
  repository: GuidanceRepository,
  topLevel: TopLevelNames
): GuidanceViolation[] {
  return repository.files.filter(isCodeAnchorScope).flatMap((file) => {
    const content = repository.read(file);
    return [...content.matchAll(codeAnchorPattern)].flatMap((match): GuidanceViolation[] => {
      const path = match[1] ?? '';
      const anchor = decode(match[2] ?? '');
      const reference = `${path}#${anchor}`;
      const target = resolveCodeReference(file, path, topLevel);
      const location = `${file}:${lineNumberAt(content, match.index)}`;
      if (!repository.isFile(target)) {
        return [
          {
            file: location,
            rule: 'anchors',
            problem: `\`${reference}\` names ${target}, which does not exist.`,
            fix: 'point it at the guide and heading that now explain this, or remove it.',
          },
        ];
      }
      return hasAnchor(repository, target, anchor)
        ? []
        : [{ file: location, rule: 'anchors', ...missingAnchor(reference, target) }];
    });
  });
}

/**
 * pnpm's own commands, which `pnpm <name>` runs instead of a package.json
 * script, and the npm commands pnpm passes through to npm.
 */
const pnpmCommands = new Set(
  [
    'add approve-builds audit bin cache cat-file cat-index ci config create dedupe deploy dlx',
    'doctor env exec fetch find-hash help i ignored-builds import init install install-test it',
    'licenses link list ln ls outdated pack patch patch-commit patch-remove prune publish rb',
    'rebuild remove rm root run sbom self-update setup start store t test un uninstall unlink up',
    'update upgrade why',
    'access adduser bugs deprecate dist-tag docs edit info login logout owner ping pkg prefix',
    'profile repo s se search set-script show star stars team token unpublish unstar v version',
    'view whoami',
  ]
    .join(' ')
    .split(' ')
);

/** Options that take the next word as their value, so it is not a command. */
const pnpmValueOptions = new Set(['--filter', '-F', '--dir', '-C', '--config', '--loglevel']);

/** The words after leading options, from `start`. */
function afterOptions(words: readonly string[], start: number): number {
  let index = start;
  while (words[index]?.startsWith('-')) {
    index += pnpmValueOptions.has(words[index] ?? '') ? 2 : 1;
  }
  return index;
}

/**
 * The script a `pnpm …` command line runs, or undefined when it runs a pnpm
 * command, names a placeholder, or names nothing.
 */
export function pnpmScriptName(commandLine: string): string | undefined {
  const words = commandLine.trim().split(/\s+/);
  let index = afterOptions(words, 0);
  if (words[index] === 'run' || words[index] === 'run-script') {
    index = afterOptions(words, index + 1);
  } else if (pnpmCommands.has(words[index] ?? '')) {
    return undefined;
  }
  const name = words[index];
  return name === undefined || name === '' || /[<>{}$*[\]…]|\.\.\./.test(name) ? undefined : name;
}

const packageScripts = z.object({ scripts: z.record(z.string(), z.string()).default({}) });

/** Every `pnpm <name>` in a Markdown code span runs a package.json script or a pnpm command. */
export function checkPnpmCommands(repository: GuidanceRepository): GuidanceViolation[] {
  if (!repository.isFile('package.json')) {
    return [];
  }
  const { scripts } = packageScripts.parse(JSON.parse(repository.read('package.json')));
  return repository.files.filter(isReferenceScope).flatMap((file) => {
    const prose = withoutFencedCode(repository.read(file));
    return [...prose.matchAll(codeSpanPattern)].flatMap((span): GuidanceViolation[] =>
      [...(span[1] ?? '').matchAll(/(?:^|[\s;&|(])pnpm[ \t]+([^\n;&|)]*)/g)].flatMap(
        (command): GuidanceViolation[] => {
          const name = pnpmScriptName(command[1] ?? '');
          return name === undefined || Object.hasOwn(scripts, name)
            ? []
            : [
                {
                  file: `${file}:${lineNumberAt(prose, span.index)}`,
                  rule: 'commands',
                  problem: `\`pnpm ${name}\` is neither a package.json script nor a pnpm command.`,
                  fix: 'name a script package.json defines, or remove the command.',
                },
              ];
        }
      )
    );
  });
}

/** Indexes that must link every file beside them. */
const guidanceIndexes = [
  {
    index: 'docs/architecture/README.md',
    member: (file: string) => /^docs\/architecture\/[^/]+\.md$/.test(file),
  },
  {
    index: 'docs/recipes/README.md',
    member: (file: string) => /^docs\/recipes\/[^/]+\.md$/.test(file),
  },
];

/** The repository paths an index links to, without anchors. */
function linkedPaths(repository: GuidanceRepository, index: string): Set<string> {
  const prose = withoutFencedCode(repository.read(index));
  return new Set(
    markdownLinkTargets(prose)
      .map(({ target }) => target.replace(/[#?].*$/, ''))
      .filter((path) => path !== '' && !/^[a-z][a-z0-9+.-]*:/i.test(path))
      .map((path) => posix.normalize(posix.join(posix.dirname(index), decode(path))))
  );
}

/** Every architecture note and recipe is linked from its directory's README. */
export function checkIndexes(repository: GuidanceRepository): GuidanceViolation[] {
  return guidanceIndexes.flatMap(({ index, member }) => {
    if (!repository.isFile(index)) {
      return [];
    }
    const linked = linkedPaths(repository, index);
    return repository.files
      .filter((file) => file !== index && member(file) && !linked.has(file))
      .map((file): GuidanceViolation => ({
        file,
        rule: 'indexes',
        problem: `is not linked from ${index}.`,
        fix: `add a row linking it to the table in ${index}, saying what it covers or when to use it.`,
      }));
  });
}
