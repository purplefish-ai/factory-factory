/**
 * Post-build step: make the backend's `tsc` output loadable by Node's ESM
 * resolver. tsc compiles with `moduleResolution: "bundler"`, which keeps
 * specifiers as written, so this rewrites the module specifiers in the emitted
 * JavaScript and declaration files under outDir:
 *
 * - A `paths` alias from the tsconfig (`@/*`, `@prisma-gen/*`) becomes a
 *   relative path to the emitted file, with its extension.
 * - An extensionless relative specifier gets the extension of the emitted file
 *   it names (`./foo` -> `./foo.js`), or its directory index
 *   (`./foo` -> `./foo/index.js`).
 * - Bare package specifiers are left alone.
 *
 * Specifiers come from the TypeScript parser, never from matching source
 * text: static imports and re-exports, `import x = require()`, dynamic
 * `import()` and `require()` with a string literal, `import("...")` types and
 * `declare module "..."` names in declarations. Candidates are tried in the
 * order tsc-alias used (`.js`, `.json`, `.jsx`, `.cjs`, `.mjs`, then the same
 * as `index` files), so the output matches the tsc-alias build it replaced.
 * A relative or aliased specifier that names no emitted file fails the build,
 * except in a `require()` call, which is left as written.
 */

import {
  existsSync,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const RUNTIME_EXTENSIONS = ['.js', '.json', '.jsx', '.cjs', '.mjs'];
// An alias may name a module that only has a declaration; it still imports the .js.
const ALIAS_TARGET_EXTENSIONS = [...RUNTIME_EXTENSIONS, '.d.ts', '.d.tsx', '.d.cts', '.d.mts'];
const REWRITTEN_FILE = /\.(?:[mc]?js|jsx|d\.[mc]?ts|d\.tsx)$/;
const DECLARATION = /\.d\.([mc]?)ts(x?)$/;

/**
 * Reads `paths` from a tsconfig and maps each alias target into outDir.
 * Patterns are sorted longest prefix first, the order TypeScript matches them.
 */
export function loadPathAliases(configPath) {
  const { config, error } = ts.readConfigFile(configPath, (filePath) => ts.sys.readFile(filePath));
  if (error) {
    throw new Error(ts.flattenDiagnosticMessageText(error.messageText, '\n'));
  }
  const configDir = path.dirname(path.resolve(configPath));
  const { options } = ts.parseJsonConfigFileContent(config, ts.sys, configDir);
  const { outDir, rootDir } = options;
  if (!(outDir && rootDir)) {
    throw new Error(`${configPath} must set outDir and rootDir`);
  }
  // pathsBasePath is the directory of the tsconfig that declared `paths`.
  const base = options.baseUrl ?? options.pathsBasePath ?? configDir;
  const aliases = Object.entries(options.paths ?? {}).map(([pattern, targets]) => {
    const [prefix, suffix = '', ...rest] = pattern.split('*');
    if (rest.length > 0) {
      throw new Error(`Unsupported paths pattern "${pattern}"`);
    }
    const toOutDir = (star) =>
      targets.map((target) => {
        // TypeScript rejects a substitution with more than one `*`.
        const source = path.resolve(base, target.replaceAll('*', star));
        const fromRoot = path.relative(rootDir, source);
        if (fromRoot.startsWith('..') || path.isAbsolute(fromRoot)) {
          throw new Error(`paths target "${target}" is outside rootDir ${rootDir}`);
        }
        return path.join(outDir, fromRoot);
      });
    return { pattern, prefix, suffix, wildcard: pattern.includes('*'), toOutDir };
  });
  aliases.sort((a, b) => b.prefix.length - a.prefix.length);
  return { outDir, aliases };
}

function matchAlias(specifier, aliases) {
  for (const alias of aliases) {
    if (!alias.wildcard) {
      if (specifier === alias.prefix) {
        return alias.toOutDir('');
      }
      continue;
    }
    if (
      specifier.length >= alias.prefix.length + alias.suffix.length &&
      specifier.startsWith(alias.prefix) &&
      specifier.endsWith(alias.suffix)
    ) {
      const star = specifier.slice(alias.prefix.length, specifier.length - alias.suffix.length);
      return alias.toOutDir(star.replace(/\.[mc]?jsx?$/, ''));
    }
  }
  return null;
}

function emittedFileFor(target) {
  if (path.extname(target) && existsSync(target)) {
    return target;
  }
  const file = ALIAS_TARGET_EXTENSIONS.map((ext) => `${target}${ext}`).find((f) => existsSync(f));
  if (file) {
    return file;
  }
  if (existsSync(target) && statSync(target).isDirectory()) {
    return (
      ALIAS_TARGET_EXTENSIONS.map((ext) => path.join(target, `index${ext}`)).find((f) =>
        existsSync(f)
      ) ?? null
    );
  }
  return null;
}

function toPosix(file) {
  return file.split(path.sep).join('/');
}

function isRelative(specifier) {
  return (
    specifier === '.' ||
    specifier === '..' ||
    specifier.startsWith('./') ||
    specifier.startsWith('../')
  );
}

function resolveAlias(specifier, fileDir, aliases) {
  const targets = matchAlias(specifier, aliases);
  if (!targets) {
    return null;
  }
  for (const target of targets) {
    const emitted = emittedFileFor(target);
    if (emitted) {
      const relative = toPosix(path.relative(fileDir, emitted.replace(DECLARATION, '.$1js$2')));
      return relative.startsWith('../') ? relative : `./${relative}`;
    }
  }
  return undefined;
}

function completeRelative(specifier, fileDir) {
  const absolute = path.resolve(fileDir, specifier);
  if (RUNTIME_EXTENSIONS.some((ext) => specifier.endsWith(ext))) {
    return existsSync(absolute) ? specifier : undefined;
  }
  const ext = RUNTIME_EXTENSIONS.find((candidate) => existsSync(`${absolute}${candidate}`));
  if (ext) {
    return `${specifier}${ext}`;
  }
  const indexExt = RUNTIME_EXTENSIONS.find((candidate) =>
    existsSync(path.join(absolute, `index${candidate}`))
  );
  if (!indexExt) {
    return undefined;
  }
  const index = path.posix.join(specifier, `index${indexExt}`);
  return index.startsWith('../') ? index : `./${index}`;
}

/** Returns the rewritten specifier, the same one when nothing applies, or undefined. */
function rewriteSpecifier(specifier, fileDir, aliases) {
  const aliased = resolveAlias(specifier, fileDir, aliases);
  if (aliased === undefined) {
    return undefined;
  }
  const relative = aliased ?? specifier;
  return isRelative(relative) ? completeRelative(relative, fileDir) : relative;
}

function scriptKind(file) {
  if (file.endsWith('.tsx')) {
    return ts.ScriptKind.TSX;
  }
  if (DECLARATION.test(file)) {
    return ts.ScriptKind.TS;
  }
  return file.endsWith('.jsx') ? ts.ScriptKind.JSX : ts.ScriptKind.JS;
}

function stringArgument(node) {
  return node && ts.isStringLiteral(node) ? node : undefined;
}

function isImportCall(node) {
  return ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword;
}

// In ESM output `require` is a createRequire() binding whose base may be another
// package (see src/cli/native-binding-recovery.mjs), so an unresolved one stays as written.
function isRequireCall(node) {
  return (
    ts.isCallExpression(node) &&
    ts.isIdentifier(node.expression) &&
    node.expression.text === 'require'
  );
}

function specifierLiteral(node) {
  if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
    return stringArgument(node.moduleSpecifier);
  }
  if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference)) {
    return stringArgument(node.moduleReference.expression);
  }
  if (isImportCall(node) || isRequireCall(node)) {
    return stringArgument(node.arguments[0]);
  }
  if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) {
    return stringArgument(node.argument.literal);
  }
  if (ts.isModuleDeclaration(node)) {
    return stringArgument(node.name);
  }
  return undefined;
}

function moduleSpecifiers(sourceFile) {
  const literals = [];
  const visit = (node) => {
    const literal = specifierLiteral(node);
    if (literal) {
      literals.push({ literal, mayBeUnresolved: isRequireCall(node) });
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return literals;
}

/** Rewrites one file's specifiers in place; returns how many changed. */
function rewriteFile(file, aliases, unresolved) {
  const text = readFileSync(file, 'utf8');
  const sourceFile = ts.createSourceFile(
    file,
    text,
    ts.ScriptTarget.Latest,
    false,
    scriptKind(file)
  );
  const fileDir = path.dirname(file);
  const edits = [];
  for (const { literal, mayBeUnresolved } of moduleSpecifiers(sourceFile)) {
    const start = literal.getStart(sourceFile) + 1;
    const end = literal.end - 1;
    // Resolve the decoded value; an unchanged specifier keeps its source text, escapes included.
    const specifier = literal.text;
    const rewritten = rewriteSpecifier(specifier, fileDir, aliases);
    if (rewritten === undefined) {
      if (!mayBeUnresolved) {
        unresolved.push(`${file}: ${specifier}`);
      }
    } else if (rewritten !== specifier) {
      const quote = text[start - 1];
      const escaped = rewritten.replaceAll('\\', '\\\\').replaceAll(quote, `\\${quote}`);
      edits.push({ start, end, rewritten: escaped });
    }
  }
  if (edits.length === 0) {
    return 0;
  }
  let output = text;
  for (const { start, end, rewritten } of edits.reverse()) {
    output = `${output.slice(0, start)}${rewritten}${output.slice(end)}`;
  }
  writeFileSync(file, output);
  return edits.length;
}

function emittedModules(directory) {
  return readdirSync(directory, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && REWRITTEN_FILE.test(entry.name))
    .map((entry) => path.join(entry.parentPath, entry.name))
    .filter((file) => !file.split(path.sep).includes('node_modules'))
    .sort();
}

/** Rewrites every emitted module under outDir. Throws if any specifier is unresolved. */
export function rewriteDistImports({ outDir, aliases }) {
  const files = emittedModules(outDir);
  const unresolved = [];
  let specifiers = 0;
  let changedFiles = 0;
  for (const file of files) {
    const count = rewriteFile(file, aliases, unresolved);
    specifiers += count;
    changedFiles += count > 0 ? 1 : 0;
  }
  if (unresolved.length > 0) {
    throw new Error(`Module specifiers name no emitted file:\n${unresolved.join('\n')}`);
  }
  return { files: files.length, changedFiles, specifiers };
}

// import.meta.main is undefined before Node 24.2, which would skip the rewrite silently.
if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const configPath = process.argv[2] ?? 'tsconfig.backend.json';
  const { files, changedFiles, specifiers } = rewriteDistImports(loadPathAliases(configPath));
  console.log(
    `rewrite-dist-imports: rewrote ${specifiers} specifiers in ${changedFiles}/${files} files`
  );
}
