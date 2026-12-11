// App-owned copy follows docs/architecture/client-copy.md: no "successfully"
// or exclamation marks in confirmations, no "Are you sure?" or generic
// "Confirm" in confirmation dialogs, "…" rather than "..." for pending text,
// and "subagent" with no hyphen. The rule reads JSX text, static strings in
// JSX children, the copy props below, and the messages passed to `toast` and
// `runInBackground`. Text inside code elements and strings built at runtime
// are not checked.
import { isIdentifier } from '../lib/ast.mjs';
import { jsxTagName } from '../lib/jsx.mjs';

const COPY_PROPS = new Set([
  'aria-label',
  'title',
  'label',
  'description',
  'confirmLabel',
  'confirmText',
  'pendingLabel',
  'pendingText',
]);

// Literal syntax such as a command or code stays as written.
const LITERAL_ELEMENTS = new Set(['code', 'kbd', 'pre', 'samp', 'Kbd', 'OutputBlock']);

// Option keys of `toast(message, options)` and `toast.promise(promise, messages)`.
const TOAST_OPTION_KEYS = new Set(['description', 'loading', 'success', 'error']);

const CHECKS = [
  {
    test: (text) => /\bsuccessfully\b/i.test(text),
    message:
      'Drop "successfully": a short confirmation such as "PR approved" says the action completed (docs/architecture/client-copy.md).',
  },
  {
    test: (text) => /!\s*$/.test(text),
    message:
      'End app copy without an exclamation mark: "PR approved", not "PR approved!" (docs/architecture/client-copy.md).',
  },
  {
    test: (text) => /\bare you sure\b/i.test(text),
    message:
      'Replace "Are you sure?" with the consequence and whether it can be undone, under a "{Verb} {object}?" title (docs/architecture/client-copy.md).',
  },
  {
    test: (text) => text.trim() === 'Confirm',
    message:
      'Label the confirm button with the operation\'s verb, such as "Archive", "Remove" or "Delete", not a generic "Confirm" (docs/architecture/client-copy.md).',
  },
  {
    test: (text) => /[\p{L}\p{N}]\.\.\./u.test(text),
    message:
      'Write the ellipsis character "…" instead of three periods: "Loading…", "Saving…" (docs/architecture/client-copy.md).',
  },
  {
    test: (text) => /\bsub-agent/i.test(text),
    message: 'Write "subagent", with no hyphen (docs/architecture/client-copy.md).',
  },
];

const WRAPPERS = new Set([
  'JSXExpressionContainer',
  'ParenthesizedExpression',
  'TSAsExpression',
  'TSSatisfiesExpression',
  'TSNonNullExpression',
  'TSTypeAssertion',
]);

/**
 * The copy an expression can produce, through conditionals: string literals,
 * and template literals with each interpolation read as one word.
 */
function copyStrings(node) {
  if (!node) {
    return [];
  }
  if (WRAPPERS.has(node.type)) {
    return copyStrings(node.expression);
  }
  switch (node.type) {
    case 'Literal':
      return typeof node.value === 'string' ? [{ node, text: node.value }] : [];
    case 'TemplateLiteral':
      return [
        { node, text: node.quasis.map((quasi) => quasi.value.cooked ?? quasi.value.raw).join('x') },
      ];
    case 'ConditionalExpression':
      return [...copyStrings(node.consequent), ...copyStrings(node.alternate)];
    case 'LogicalExpression':
      return [...copyStrings(node.left), ...copyStrings(node.right)];
    default:
      return [];
  }
}

function optionStrings(node) {
  if (node?.type !== 'ObjectExpression') {
    return [];
  }
  return node.properties.flatMap((property) =>
    property.type === 'Property' &&
    !property.computed &&
    TOAST_OPTION_KEYS.has(property.key.name ?? property.key.value)
      ? copyStrings(property.value)
      : []
  );
}

/** JSX text or a child expression of an element or fragment, outside any code element. */
function isProseChild(node) {
  if (node.parent?.type !== 'JSXElement' && node.parent?.type !== 'JSXFragment') {
    return false;
  }
  for (let ancestor = node.parent; ancestor; ancestor = ancestor.parent) {
    if (
      ancestor.type === 'JSXElement' &&
      LITERAL_ELEMENTS.has(jsxTagName(ancestor.openingElement.name))
    ) {
      return false;
    }
  }
  return true;
}

function isToastCall(callee) {
  return (
    isIdentifier(callee, 'toast') ||
    (callee.type === 'MemberExpression' && isIdentifier(callee.object, 'toast'))
  );
}

export default {
  meta: {
    docs: {
      description:
        'Reject app copy that docs/architecture/client-copy.md rules out: "successfully", a trailing "!", "Are you sure", a bare "Confirm", "..." after a word and "sub-agent".',
    },
  },
  create(context) {
    const check = (strings) => {
      for (const { node, text } of strings) {
        for (const { test, message } of CHECKS) {
          if (test(text)) {
            context.report({ node, message });
          }
        }
      }
    };
    return {
      JSXText(node) {
        if (isProseChild(node)) {
          check([{ node, text: node.value }]);
        }
      },
      JSXExpressionContainer(node) {
        if (isProseChild(node)) {
          check(copyStrings(node.expression));
        }
      },
      JSXAttribute(node) {
        if (node.name.type === 'JSXIdentifier' && COPY_PROPS.has(node.name.name)) {
          check(copyStrings(node.value));
        }
      },
      CallExpression(node) {
        if (isToastCall(node.callee)) {
          check([...copyStrings(node.arguments[0]), ...node.arguments.flatMap(optionStrings)]);
        } else if (isIdentifier(node.callee, 'runInBackground')) {
          check(copyStrings(node.arguments[1]));
        }
      },
    };
  },
};
