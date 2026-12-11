// Recurring backend work is a job registered with `jobRunner`
// (src/backend/services/job-runner.service.ts), started by its owner and
// stopped from the shutdown plan in src/backend/application-shutdown.ts. A
// `setInterval` loop overlaps itself when a tick outlasts the interval, and
// nothing stops it at shutdown. Steps: docs/recipes/add-background-job.md.
// Enabled for src/backend, outside tests and test support; the job runner
// itself is allowed.
//
// What the rule matches, in files that are not excepted: the global
// `setInterval`, called or passed as a value, also as `globalThis.setInterval`,
// `global.setInterval` or `window.setInterval` (static computed keys too), and
// `setInterval` imported from `timers`, `node:timers`, `timers/promises` or
// `node:timers/promises` (by name, or through a namespace or default import),
// and destructured from those globals. A method of that name on another object,
// a local binding of that name and a type-only import are not matched. Timers that are not recurring work, such as a lock heartbeat or an
// ownership watch scoped to one operation, are listed in
// no-set-interval.exceptions.json with the reason.
import { staticKeyName } from '../lib/ast.mjs';
import { EXCEPTIONS_SCHEMA, isExceptedFile, isListedFile } from '../lib/exceptions.mjs';
import { isTestSupportFile } from '../lib/test-support.mjs';
import exceptions from './no-set-interval.exceptions.json' with { type: 'json' };

const NAME = 'setInterval';
const JOB_RUNNER = 'src/backend/services/job-runner.service.ts';
const GLOBALS = new Set(['globalThis', 'global', 'window']);
const TIMER_MODULES = new Set(['timers', 'node:timers', 'timers/promises', 'node:timers/promises']);

const MESSAGE =
  'Do not use setInterval for recurring backend work. Register a job with jobRunner (src/backend/services/job-runner.service.ts), start it from its owner and stop it from the shutdown plan in src/backend/application-shutdown.ts; see docs/recipes/add-background-job.md. A timer that is not recurring work goes in lint-rules/rules/no-set-interval.exceptions.json with the reason.';

/** Where an identifier named `setInterval` is a name, not a reference to the timer. */
function isNameOnly(node) {
  const parent = node.parent;
  if (parent?.type === 'MemberExpression' && parent.property === node && !parent.computed) {
    // `globalThis.setInterval` is reported as a member access.
    return true;
  }
  if (
    ['Property', 'PropertyDefinition', 'MethodDefinition', 'TSPropertySignature'].includes(
      parent?.type
    ) &&
    parent.key === node &&
    !parent.computed
  ) {
    // `{ setInterval: fn }` names a key; `{ setInterval }` reports its value.
    return true;
  }
  // An import is judged by its module, in `ImportSpecifier`; `typeof setInterval`
  // in a type starts no timer.
  return ['ImportSpecifier', 'TSMethodSignature', 'TSTypeQuery'].includes(parent?.type);
}

/**
 * Whether `setInterval` here names a binding the file declares: a local, a
 * parameter or an import. Only an undeclared name reaches the global timer; an
 * import from a timers module is reported at the import.
 */
function isDeclaredBinding(context, node) {
  for (let scope = context.sourceCode.getScope(node); scope; scope = scope.upper) {
    const variable = scope.set?.get(NAME);
    if (variable && variable.defs.length > 0) {
      return true;
    }
  }
  return false;
}

function isTypeOnlyImport(specifier) {
  return specifier.importKind === 'type' || specifier.parent?.importKind === 'type';
}

export default {
  meta: {
    docs: {
      description:
        'Reject setInterval under src/backend (the global, read directly or from globalThis, global or window, and imports from timers modules); recurring work registers a job with jobRunner. Test and test-support files and the job runner are exempt; other non-job timers are listed with a reason.',
    },
    schema: EXCEPTIONS_SCHEMA,
  },
  create(context) {
    if (
      isTestSupportFile(context) ||
      isListedFile(context, [JOB_RUNNER]) ||
      isExceptedFile(context, exceptions)
    ) {
      return {};
    }
    const report = (node) => context.report({ node, message: MESSAGE });
    // Local names of `import * as timers` and `import timers` from a timers module.
    const timerNamespaces = new Set();
    const isTimerHolder = (node) =>
      node?.type === 'Identifier' && (GLOBALS.has(node.name) || timerNamespaces.has(node.name));
    return {
      ImportDeclaration(node) {
        if (node.importKind === 'type' || !TIMER_MODULES.has(node.source.value)) {
          return;
        }
        for (const specifier of node.specifiers) {
          if (
            specifier.type === 'ImportNamespaceSpecifier' ||
            specifier.type === 'ImportDefaultSpecifier'
          ) {
            timerNamespaces.add(specifier.local.name);
          }
        }
      },
      Identifier(node) {
        if (node.name === NAME && !isNameOnly(node) && !isDeclaredBinding(context, node)) {
          report(node);
        }
      },
      MemberExpression(node) {
        // `globalThis.setInterval`, `timers.setInterval`
        if (isTimerHolder(node.object) && staticKeyName(node.property, node.computed) === NAME) {
          report(node);
        }
      },
      VariableDeclarator(node) {
        // `const { setInterval: every } = globalThis`
        if (node.id.type !== 'ObjectPattern' || !isTimerHolder(node.init)) {
          return;
        }
        for (const property of node.id.properties) {
          if (
            property.type === 'Property' &&
            staticKeyName(property.key, property.computed) === NAME
          ) {
            report(property);
          }
        }
      },
      ImportSpecifier(node) {
        const parent = node.parent;
        if (
          parent?.type === 'ImportDeclaration' &&
          !isTypeOnlyImport(node) &&
          TIMER_MODULES.has(parent.source.value) &&
          staticKeyName(node.imported, false) === NAME
        ) {
          report(node);
        }
      },
    };
  },
};
