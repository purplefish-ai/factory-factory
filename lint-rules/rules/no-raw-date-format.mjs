// Client dates render with Timestamp (src/client/components/timestamp.tsx) and
// strings use src/client/lib/date-time.ts, so every date has one wording, the
// browser's locale and a machine-readable value. Without type information only
// calls that are certainly on a Date are matched: Date-only methods, and
// toLocaleString on `new Date(...)` or on a `const` initialized with one (by
// name within the file), so numbers keep toLocaleString. Tests and stories are
// exempt.
import { isIdentifier, isMember, memberName, unwrapExpression } from '../lib/ast.mjs';
import { EXCEPTIONS_SCHEMA, isExceptedFile } from '../lib/exceptions.mjs';
import exceptions from './no-raw-date-format.exceptions.json' with { type: 'json' };

const FIX = 'render <Timestamp> or call a formatter from src/client/lib/date-time.ts';
const DATE_ONLY_METHODS = new Set(['toLocaleDateString', 'toLocaleTimeString']);
/**
 * date-fns functions that produce display text. Machine formats (formatISO,
 * formatRFC3339) and durations (formatDuration) have no shared equivalent and
 * stay allowed.
 */
const DATE_FNS_DISPLAY_FORMATTERS = new Set([
  'format',
  'formatDate',
  'formatDistance',
  'formatDistanceStrict',
  'formatDistanceToNow',
  'formatDistanceToNowStrict',
  'formatRelative',
  'intlFormat',
  'intlFormatDistance',
  'lightFormat',
]);
const WRAPPERS = new Set([
  'ParenthesizedExpression',
  'TSAsExpression',
  'TSSatisfiesExpression',
  'TSNonNullExpression',
  'TSTypeAssertion',
]);

function isNewDate(node) {
  const expression = unwrapExpression(node);
  return expression?.type === 'NewExpression' && isIdentifier(expression.callee, 'Date');
}

/** `Intl.DateTimeFormat().resolvedOptions()` reads the browser's time zone; it formats nothing. */
function readsResolvedOptions(node) {
  let current = node;
  while (WRAPPERS.has(current.parent?.type)) {
    current = current.parent;
  }
  const parent = current.parent;
  return (
    parent?.type === 'MemberExpression' &&
    parent.object === current &&
    memberName(parent) === 'resolvedOptions'
  );
}

/** The function a `date-fns` or `date-fns/<name>` import specifier binds, if any. */
function importedDateFnsName(source, specifier) {
  if (specifier.type === 'ImportSpecifier') {
    return specifier.imported.name ?? specifier.imported.value;
  }
  if (specifier.type === 'ImportDefaultSpecifier' && source.startsWith('date-fns/')) {
    return source.slice('date-fns/'.length);
  }
  return undefined;
}

export default {
  meta: {
    docs: {
      description:
        'Reject toLocaleDateString/toLocaleTimeString, toLocaleString on a new Date, Intl.DateTimeFormat and Intl.RelativeTimeFormat formatting and date-fns display formatters; render Timestamp or call src/client/lib/date-time.ts.',
    },
    schema: EXCEPTIONS_SCHEMA,
  },
  create(context) {
    if (isExceptedFile(context, exceptions)) {
      return {};
    }
    const dateBindings = new Set();
    const dateFnsNamespaces = new Set();
    const checkIntl = (node) => {
      const callee = unwrapExpression(node.callee);
      if (isMember(callee, 'Intl', 'RelativeTimeFormat')) {
        context.report({ node, message: `Use formatRelativeTime: ${FIX}.` });
      } else if (isMember(callee, 'Intl', 'DateTimeFormat') && !readsResolvedOptions(node)) {
        context.report({ node, message: `Format dates in one place: ${FIX}.` });
      }
    };
    const isDate = (node) => {
      const expression = unwrapExpression(node);
      return (
        isNewDate(expression) ||
        (expression?.type === 'Identifier' && dateBindings.has(expression.name))
      );
    };
    return {
      VariableDeclarator(node) {
        if (node.id.type === 'Identifier' && isNewDate(node.init)) {
          dateBindings.add(node.id.name);
        }
      },
      CallExpression(node) {
        const callee = unwrapExpression(node.callee);
        const method = memberName(callee);
        if (DATE_ONLY_METHODS.has(method)) {
          context.report({ node, message: `Instead of ${method}, ${FIX}.` });
        } else if (method === 'toLocaleString' && isDate(callee.object)) {
          context.report({ node, message: `Instead of Date toLocaleString, ${FIX}.` });
        } else if (
          callee?.type === 'MemberExpression' &&
          callee.object.type === 'Identifier' &&
          dateFnsNamespaces.has(callee.object.name) &&
          DATE_FNS_DISPLAY_FORMATTERS.has(method)
        ) {
          context.report({ node, message: `Instead of date-fns ${method}, ${FIX}.` });
        } else {
          checkIntl(node);
        }
      },
      NewExpression: checkIntl,
      ImportDeclaration(node) {
        const source = node.source.value;
        if (source !== 'date-fns' && !source.startsWith('date-fns/')) {
          return;
        }
        for (const specifier of node.specifiers) {
          if (specifier.type === 'ImportNamespaceSpecifier') {
            dateFnsNamespaces.add(specifier.local.name);
            continue;
          }
          const name = importedDateFnsName(source, specifier);
          if (DATE_FNS_DISPLAY_FORMATTERS.has(name)) {
            context.report({ node: specifier, message: `Instead of date-fns ${name}, ${FIX}.` });
          }
        }
      },
    };
  },
};
