// Components that talk through window events have no other view into each
// other, so the event name and detail are their whole contract. Each channel
// is defined once with `defineBrowserEvent` in a `src/client/lib/*-events.ts`
// module, which validates the detail with Zod and gives producers and
// consumers typed dispatch and subscribe helpers. Elsewhere this rejects
// `new CustomEvent(…)`, dispatching on the window, `globalThis`, `self` or the
// document, and listening for a custom-named event (one with `-` or `:` in its
// name; standard DOM event names have neither). Enabled for src/client,
// src/components, src/hooks and src/lib; tests, test helpers and stories may
// dispatch directly. Guide: docs/architecture/client-state.md#window-events.
import { isIdentifier, memberName } from '../lib/ast.mjs';
import { EXCEPTIONS_SCHEMA, isExceptedFile } from '../lib/exceptions.mjs';
import exceptions from './typed-browser-events.exceptions.json' with { type: 'json' };

const CHANNEL_MODULE = /(^|\/)src\/client\/lib\/[^/]+-events\.ts$/;
const GLOBAL_TARGETS = ['window', 'globalThis', 'self', 'document'];
const LISTENER_METHODS = new Set(['addEventListener', 'removeEventListener']);

function staticString(node) {
  if (node?.type === 'Literal' && typeof node.value === 'string') {
    return node.value;
  }
  if (node?.type === 'TemplateLiteral' && node.expressions.length === 0) {
    return node.quasis[0].value.cooked;
  }
  return undefined;
}

function isGlobalTarget(node) {
  return GLOBAL_TARGETS.some((name) => isIdentifier(node, name));
}

const MESSAGE =
  'Define a typed channel with defineBrowserEvent in a src/client/lib/*-events.ts module and use its dispatch and subscribe helpers.';

export default {
  meta: {
    docs: {
      description:
        'Reject new CustomEvent, window/globalThis/self/document dispatchEvent and listeners for custom-named events outside src/client/lib/*-events.ts.',
    },
    schema: EXCEPTIONS_SCHEMA,
  },
  create(context) {
    // `exceptions` maps repository-relative paths to the reason each file may
    // handle a custom event directly, such as one a library dispatches.
    if (
      CHANNEL_MODULE.test(context.filename.replaceAll('\\', '/')) ||
      isExceptedFile(context, exceptions)
    ) {
      return {};
    }
    return {
      NewExpression(node) {
        const callee = node.callee;
        if (
          isIdentifier(callee, 'CustomEvent') ||
          (isGlobalTarget(callee.object) && memberName(callee) === 'CustomEvent')
        ) {
          context.report({ node, message: MESSAGE });
        }
      },
      CallExpression(node) {
        const callee = node.callee;
        if (
          isIdentifier(callee, 'dispatchEvent') ||
          (isGlobalTarget(callee.object) && memberName(callee) === 'dispatchEvent')
        ) {
          context.report({ node, message: MESSAGE });
          return;
        }
        const method = isIdentifier(callee, 'addEventListener')
          ? 'addEventListener'
          : isIdentifier(callee, 'removeEventListener')
            ? 'removeEventListener'
            : memberName(callee);
        const name = staticString(node.arguments[0]);
        if (LISTENER_METHODS.has(method) && name !== undefined && /[-:]/.test(name)) {
          context.report({ node, message: MESSAGE });
        }
      },
    };
  },
};
