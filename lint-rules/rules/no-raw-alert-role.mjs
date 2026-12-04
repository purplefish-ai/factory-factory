// A visible error is a danger StatusCallout (QueryErrorState for a query with
// nothing to show) or, under a field or form, a FieldError; both own the
// announcement, so an error never renders as a hand-styled role="alert" block
// (docs/status-colors.md#callouts-and-chips). A visually hidden live region
// (`sr-only`) is not a message box and stays allowed. Tests and stories are
// exempt.
import { staticKeyName } from '../lib/ast.mjs';
import { EXCEPTIONS_SCHEMA, isExceptedFile } from '../lib/exceptions.mjs';
import { jsxTagName } from '../lib/jsx.mjs';
import exceptions from './no-raw-alert-role.exceptions.json' with { type: 'json' };

// Components that take role="alert" from their caller and render the message box.
const ALERT_COMPONENTS = new Set(['StatusCallout']);

/** The string values an attribute or expression can take, through conditionals. */
function staticStrings(node) {
  switch (node?.type) {
    case 'Literal':
      return typeof node.value === 'string' ? [node.value] : [];
    case 'TemplateLiteral':
      return node.expressions.length === 0
        ? [node.quasis.map((quasi) => quasi.value.cooked ?? quasi.value.raw).join('')]
        : [];
    case 'JSXExpressionContainer':
    case 'ParenthesizedExpression':
    case 'TSAsExpression':
    case 'TSSatisfiesExpression':
    case 'TSNonNullExpression':
      return staticStrings(node.expression);
    case 'ConditionalExpression':
      return [...staticStrings(node.consequent), ...staticStrings(node.alternate)];
    case 'LogicalExpression':
      return [...staticStrings(node.left), ...staticStrings(node.right)];
    default:
      return [];
  }
}

/** Whether the element's static `className` carries the `sr-only` utility. */
function isVisuallyHidden(opening) {
  const className = opening.attributes.find(
    (attribute) => attribute.type === 'JSXAttribute' && attribute.name.name === 'className'
  );
  return staticStrings(className?.value).some((value) => value.split(/\s+/).includes('sr-only'));
}

const MESSAGE =
  'Render a visible error as StatusCallout (src/client/components/status-callout.tsx) with role="alert", QueryErrorState for a failed query, or FieldError under a field instead of writing role="alert" on another element (docs/status-colors.md#callouts-and-chips).';

export default {
  meta: {
    docs: {
      description:
        'Reject role="alert" on an element other than StatusCallout, unless the element is visually hidden (sr-only).',
    },
    schema: EXCEPTIONS_SCHEMA,
  },
  create(context) {
    if (isExceptedFile(context, exceptions)) {
      return {};
    }
    return {
      JSXAttribute(node) {
        if (node.name.type !== 'JSXIdentifier' || node.name.name !== 'role') {
          return;
        }
        if (!staticStrings(node.value).includes('alert')) {
          return;
        }
        const opening = node.parent;
        if (ALERT_COMPONENTS.has(jsxTagName(opening.name)) || isVisuallyHidden(opening)) {
          return;
        }
        context.report({ node, message: MESSAGE });
      },
      // Props objects, e.g. `createElement('div', { role: 'alert' })` or a spread.
      Property(node) {
        if (
          staticKeyName(node.key, node.computed) === 'role' &&
          staticStrings(node.value).includes('alert')
        ) {
          context.report({ node, message: MESSAGE });
        }
      },
    };
  },
};
