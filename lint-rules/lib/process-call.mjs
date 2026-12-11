// Calls that start a process: `node:child_process` functions (imported, aliased,
// through a namespace or promisified) and the repository's helpers in
// `src/backend/lib/shell.ts`, with the commands they run.
import { staticStrings, unwrapExpression } from './ast.mjs';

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
const UTIL_MODULES = new Set(['node:util', 'util']);
/** Commands that run the command after their own options: `env gh`, `sudo git`. */
const COMMAND_WRAPPERS = new Set(['command', 'env', 'exec', 'nice', 'nohup', 'sudo', 'time']);

/** A command's words without leading `NAME=value` assignments and wrapper commands. */
function unwrapCommand(words) {
  let rest = words;
  for (;;) {
    while (rest.length > 0 && /^\w+=/.test(rest[0])) {
      rest = rest.slice(1);
    }
    if (!COMMAND_WRAPPERS.has(rest[0])) {
      return rest;
    }
    rest = rest.slice(1);
    while (rest.length > 0 && rest[0].startsWith('-')) {
      rest = rest.slice(1);
    }
  }
}

/**
 * The commands in a shell command line, each as its words: split at `;`, `&&`,
 * `||`, `|`, newlines, subshells and command substitution, with quotes,
 * leading `NAME=value` assignments and wrappers such as `env` and `sudo`
 * removed.
 */
export function shellCommands(text) {
  return text
    .split(/;|&&|\|\||\||\n|\$\(|`|\(|\)/)
    .map((segment) =>
      unwrapCommand(segment.replaceAll(/["']/g, '').trim().split(/\s+/).filter(Boolean))
    )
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

const importedName = (specifier) => specifier.imported.name ?? specifier.imported.value;

const isNamespaceMember = (callee, namespaces, names) =>
  callee?.type === 'MemberExpression' &&
  !callee.computed &&
  callee.object.type === 'Identifier' &&
  namespaces.has(callee.object.name) &&
  names.has(callee.property.name);

/**
 * Collects a file's process calls and the declarations they refer to, then
 * calls `check` for each process call once the whole file has been read, so a
 * constant declared after its use still resolves. Use its result as the rule's
 * visitors.
 */
export function visitProcessCalls(check) {
  const calls = [];
  const strings = new Map();
  const arrays = new Map();
  const childProcessNamespaces = new Set();
  const processFunctions = new Set();
  const utilNamespaces = new Set();
  const promisifyNames = new Set(['promisify']);
  const wrapped = [];

  const isProcessFunction = (node) => {
    const callee = unwrapExpression(node);
    if (callee?.type === 'Identifier') {
      return (
        CHILD_PROCESS_FUNCTIONS.has(callee.name) ||
        REPOSITORY_HELPERS.has(callee.name) ||
        processFunctions.has(callee.name)
      );
    }
    return isNamespaceMember(callee, childProcessNamespaces, CHILD_PROCESS_FUNCTIONS);
  };
  const isPromisify = (node) => {
    const callee = unwrapExpression(node);
    return (
      (callee?.type === 'Identifier' && promisifyNames.has(callee.name)) ||
      isNamespaceMember(callee, utilNamespaces, new Set(['promisify']))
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
    /**
     * The shell command lines a call runs: its first argument, with its
     * arguments when that is only a wrapper (`spawn('env', ['gh'])`), and any
     * `-c` script.
     */
    commandLines(call) {
      const argumentArrays = call.arguments.flatMap((argument) => resolver.arrays(argument));
      const argv = (argumentArrays[0]?.elements ?? []).map(
        (element) => resolver.strings(element)[0] ?? ''
      );
      const lines = resolver
        .strings(call.arguments[0])
        .map((command) =>
          shellCommands(command).length === 0 ? [command, ...argv].join(' ') : command
        );
      for (const array of argumentArrays) {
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
      const source = node.source.value;
      for (const specifier of node.specifiers) {
        const namespace = specifier.type !== 'ImportSpecifier';
        if (UTIL_MODULES.has(source)) {
          if (namespace) {
            utilNamespaces.add(specifier.local.name);
          } else if (importedName(specifier) === 'promisify') {
            promisifyNames.add(specifier.local.name);
          }
        } else if (CHILD_PROCESS_MODULES.has(source)) {
          if (namespace) {
            childProcessNamespaces.add(specifier.local.name);
          } else if (CHILD_PROCESS_FUNCTIONS.has(importedName(specifier))) {
            processFunctions.add(specifier.local.name);
          }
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
      if (init.type === 'CallExpression' && init.arguments[0]) {
        wrapped.push({ name: node.id.name, callee: init.callee, target: init.arguments[0] });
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
      for (const { name, callee, target } of wrapped) {
        if (isPromisify(callee) && isProcessFunction(target)) {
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
