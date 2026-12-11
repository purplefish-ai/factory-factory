// Calls that start a process: `node:child_process` functions, their promisified
// forms and the repository's helpers in `src/backend/lib/shell.ts`.
import { staticStrings, unwrapExpression } from './ast.mjs';

const PROCESS_FUNCTIONS = new Set([
  'exec',
  'execAsync',
  'execCommand',
  'execFile',
  'execFileAsync',
  'execFileSync',
  'execShell',
  'execSync',
  'gitCommand',
  'gitCommandC',
  'spawn',
  'spawnSync',
]);

function calleeName(callee) {
  const node = unwrapExpression(callee);
  if (node?.type === 'Identifier') {
    return node.name;
  }
  if (node?.type === 'MemberExpression' && !node.computed) {
    return node.property.name;
  }
  return undefined;
}

/** Whether a call starts a process (`spawn(...)`, `childProcess.execFile(...)`, `execCommand(...)`). */
export function isProcessCall(node) {
  return node.type === 'CallExpression' && PROCESS_FUNCTIONS.has(calleeName(node.callee));
}

/**
 * Collects `const name = 'text'` declarations in a file, so a command held in a
 * constant (`const GH = 'gh'; spawn(GH, args)`) is read as its value.
 */
export function createStringConstants() {
  const values = new Map();
  return {
    VariableDeclarator: (node) => {
      if (node.parent?.kind !== 'const' || node.id.type !== 'Identifier') {
        return;
      }
      const [value] = staticStrings(node.init);
      if (value !== undefined) {
        values.set(node.id.name, value);
      }
    },
    /** The string values an expression can take, through `const` string identifiers. */
    strings: (node) => {
      const expression = unwrapExpression(node);
      if (expression?.type === 'Identifier' && values.has(expression.name)) {
        return [values.get(expression.name)];
      }
      return staticStrings(expression);
    },
  };
}
