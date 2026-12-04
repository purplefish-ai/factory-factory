// Client dates render with Timestamp (src/client/components/timestamp.tsx) and
// strings use src/client/lib/date-time.ts, so every date has one wording, the
// browser's locale and a machine-readable value. Only Date-specific calls are
// matched; numbers keep toLocaleString. Tests and stories are exempt.
import { isIdentifier, isMember, memberName, unwrapExpression } from '../lib/ast.mjs';
import { EXCEPTIONS_SCHEMA, isExceptedFile } from '../lib/exceptions.mjs';
import exceptions from './no-raw-date-format.exceptions.json' with { type: 'json' };

const FIX = 'render <Timestamp> or call a formatter from src/client/lib/date-time.ts';
const DATE_ONLY_METHODS = new Set(['toLocaleDateString', 'toLocaleTimeString']);
const DATE_FNS_FORMATTER = /^(format|intlFormat|lightFormat)/;

function isNewDate(node) {
  const expression = unwrapExpression(node);
  return expression?.type === 'NewExpression' && isIdentifier(expression.callee, 'Date');
}

/** `Intl.DateTimeFormat().resolvedOptions()` reads the browser's time zone; it formats nothing. */
function readsResolvedOptions(node) {
  return node.parent?.type === 'MemberExpression' && memberName(node.parent) === 'resolvedOptions';
}

export default {
  meta: {
    docs: {
      description:
        'Reject toLocaleDateString/toLocaleTimeString, new Date(...).toLocaleString(), Intl.DateTimeFormat and Intl.RelativeTimeFormat formatting and date-fns format* imports; render Timestamp or call src/client/lib/date-time.ts.',
    },
    schema: EXCEPTIONS_SCHEMA,
  },
  create(context) {
    if (isExceptedFile(context, exceptions)) {
      return {};
    }
    const checkIntl = (node) => {
      const callee = unwrapExpression(node.callee);
      if (isMember(callee, 'Intl', 'RelativeTimeFormat')) {
        context.report({ node, message: `Use formatRelativeTime: ${FIX}.` });
      } else if (isMember(callee, 'Intl', 'DateTimeFormat') && !readsResolvedOptions(node)) {
        context.report({ node, message: `Format dates in one place: ${FIX}.` });
      }
    };
    return {
      CallExpression(node) {
        const callee = unwrapExpression(node.callee);
        const method = memberName(callee);
        if (DATE_ONLY_METHODS.has(method)) {
          context.report({ node, message: `Instead of ${method}, ${FIX}.` });
        } else if (method === 'toLocaleString' && isNewDate(callee.object)) {
          context.report({ node, message: `Instead of Date toLocaleString, ${FIX}.` });
        } else {
          checkIntl(node);
        }
      },
      NewExpression: checkIntl,
      ImportDeclaration(node) {
        if (node.source.value !== 'date-fns' && !node.source.value.startsWith('date-fns/')) {
          return;
        }
        for (const specifier of node.specifiers) {
          const name = specifier.type === 'ImportSpecifier' ? specifier.imported.name : undefined;
          if (name && DATE_FNS_FORMATTER.test(name)) {
            context.report({
              node: specifier,
              message: `Instead of date-fns ${name}, ${FIX}.`,
            });
          }
        }
      },
    };
  },
};
