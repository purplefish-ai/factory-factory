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
// `node:timers/promises`. A method of that name on another object is not
// matched. Timers that are not recurring work, such as a lock heartbeat or an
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
    return {
      Identifier(node) {
        if (node.name === NAME && !isNameOnly(node)) {
          report(node);
        }
      },
      MemberExpression(node) {
        if (
          node.object?.type === 'Identifier' &&
          GLOBALS.has(node.object.name) &&
          staticKeyName(node.property, node.computed) === NAME
        ) {
          report(node);
        }
      },
      ImportSpecifier(node) {
        const parent = node.parent;
        if (
          parent?.type === 'ImportDeclaration' &&
          TIMER_MODULES.has(parent.source.value) &&
          staticKeyName(node.imported, false) === NAME
        ) {
          report(node);
        }
      },
    };
  },
};
