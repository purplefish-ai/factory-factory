// Calls that start a process: `node:child_process` functions (imported, aliased,
// through a namespace or promisified) and the repository's helpers in
// `src/backend/lib/shell.ts`, with the commands they run.
import { isIdentifier, staticStrings, unwrapExpression } from './ast.mjs';

const CHILD_PROCESS_MODULES = new Set(['node:child_process', 'child_process']);
const CHILD_PROCESS_FUNCTIONS = new Set([
  'exec',
  'execFile',
  'execFileSync',
  'execSync',
  'spawn',
  'spawnSync',
]);
const REPOSITORY_HELPERS = new Set(['execCommand', 'execShell', 'gitCommand', 'gitCommandC']);

/**
 * The commands in a shell command line, each as its words: split at `;`, `&&`,
 * `||`, `|`, newlines, subshells and command substitution, with quotes and
 * leading `NAME=value` assignments removed.
 */
export function shellCommands(text) {
  return text
    .split(/;|&&|\|\||\||\n|\$\(|`|\(|\)/)
    .map((segment) => {
      const words = segment.replaceAll(/["']/g, '').trim().split(/\s+/).filter(Boolean);
      while (words.length > 0 && /^\w+=/.test(words[0])) {
        words.shift();
      }
      return words;
    })
    .filter((words) => words.length > 0);
}

/** Whether a command word runs `name` (`git`, or a path ending in `/git`). */
export function isProgram(word, name) {
  return word === name || word?.endsWith(`/${name}`);
}

const isModuleScope = (declarator) => {
  const declaration = declarator.parent;
  const holder = declaration?.parent;
  return (
    declaration?.kind === 'const' &&
    (holder?.type === 'Program' ||
      (holder?.type === 'ExportNamedDeclaration' && holder.parent?.type === 'Program'))
  );
};

/**
 * Collects a file's process calls and the declarations they refer to, then
 * calls `check` for each process call once the whole file has been read, so a
 * constant declared after its use still resolves. Spread its result into the
 * rule's visitors.
 */
export function visitProcessCalls(check) {
  const calls = [];
  const strings = new Map();
  const arrays = new Map();
  const childProcessNamespaces = new Set();
  const processFunctions = new Set();
  const promisified = [];

  const isProcessFunction = (node) => {
    const callee = unwrapExpression(node);
    if (callee?.type === 'Identifier') {
      return (
        CHILD_PROCESS_FUNCTIONS.has(callee.name) ||
        REPOSITORY_HELPERS.has(callee.name) ||
        processFunctions.has(callee.name)
      );
    }
    return (
      callee?.type === 'MemberExpression' &&
      !callee.computed &&
      callee.object.type === 'Identifier' &&
      childProcessNamespaces.has(callee.object.name) &&
      CHILD_PROCESS_FUNCTIONS.has(callee.property.name)
    );
  };

  const resolver = {
    /** The string values an expression can take, through module `const` strings. */
    strings(node) {
      const expression = unwrapExpression(node);
      if (expression?.type === 'Identifier') {
        return strings.get(expression.name) ?? [];
      }
      return staticStrings(expression);
    },
    /** The array literals an argument is, or a variable of that name was set to. */
    arrays(node) {
      const expression = unwrapExpression(node);
      if (expression?.type === 'ArrayExpression') {
        return [expression];
      }
      return expression?.type === 'Identifier' ? (arrays.get(expression.name) ?? []) : [];
    },
    /** The shell command lines a call runs: its first argument and any `-c` script. */
    commandLines(call) {
      const lines = [...resolver.strings(call.arguments[0])];
      for (const array of call.arguments.flatMap((argument) => resolver.arrays(argument))) {
        array.elements.forEach((element, index) => {
          const previous = array.elements[index - 1];
          if (previous && resolver.strings(previous).includes('-c')) {
            lines.push(...resolver.strings(element));
          }
        });
      }
      return lines;
    },
  };

  return {
    ImportDeclaration(node) {
      if (!CHILD_PROCESS_MODULES.has(node.source.value)) {
        return;
      }
      for (const specifier of node.specifiers) {
        if (specifier.type === 'ImportSpecifier') {
          const imported = specifier.imported.name ?? specifier.imported.value;
          if (CHILD_PROCESS_FUNCTIONS.has(imported)) {
            processFunctions.add(specifier.local.name);
          }
        } else {
          childProcessNamespaces.add(specifier.local.name);
        }
      }
    },
    VariableDeclarator(node) {
      if (node.id.type !== 'Identifier' || !node.init) {
        return;
      }
      const init = unwrapExpression(node.init);
      if (init.type === 'ArrayExpression') {
        arrays.set(node.id.name, [...(arrays.get(node.id.name) ?? []), init]);
      }
      if (
        init.type === 'CallExpression' &&
        isIdentifier(init.callee, 'promisify') &&
        init.arguments[0]
      ) {
        promisified.push([node.id.name, init.arguments[0]]);
      }
      if (isModuleScope(node)) {
        const values = staticStrings(init);
        if (values.length > 0) {
          strings.set(node.id.name, values);
        }
      }
    },
    CallExpression(node) {
      calls.push(node);
    },
    'Program:exit'() {
      for (const [name, wrapped] of promisified) {
        if (isProcessFunction(wrapped)) {
          processFunctions.add(name);
        }
      }
      for (const call of calls) {
        if (isProcessFunction(call.callee)) {
          check(call, resolver);
        }
      }
    },
  };
}
