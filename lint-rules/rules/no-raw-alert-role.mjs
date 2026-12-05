// A visible error is a danger StatusCallout (QueryErrorState for a query with
// nothing to show) or, under a field or form, a FieldError; both own the
// announcement, so an error never renders as a hand-styled role="alert" block
// (docs/status-colors.md#callouts-and-chips). A visually hidden live region
// (`sr-only` on every branch of a static className) is not a message box and
// stays allowed. Tests and stories are exempt.
import { memberName, staticKeyName, staticStrings } from '../lib/ast.mjs';
import { EXCEPTIONS_SCHEMA, isExceptedFile } from '../lib/exceptions.mjs';
import { jsxTagName } from '../lib/jsx.mjs';
import exceptions from './no-raw-alert-role.exceptions.json' with { type: 'json' };

// Components that take role="alert" from their caller and render the message box.
const ALERT_COMPONENTS = new Set(['StatusCallout']);

// Calls whose second argument is an element's props.
const ELEMENT_FACTORIES = new Set(['createElement', 'jsx', 'jsxs', 'jsxDEV']);

/** Whether one class string hides the element at every breakpoint. */
function hidesElement(value) {
  const tokens = value.split(/\s+/);
  return (
    tokens.includes('sr-only') &&
    !tokens.some((token) => token === 'not-sr-only' || token.endsWith(':not-sr-only'))
  );
}

/** Whether a className value is static on every branch and each branch is `sr-only`. */
function isHiddenClass(node) {
  switch (node?.type) {
    case 'Literal':
      return typeof node.value === 'string' && hidesElement(node.value);
    case 'TemplateLiteral':
      return node.expressions.length === 0 && staticStrings(node).every(hidesElement);
    case 'JSXExpressionContainer':
    case 'ParenthesizedExpression':
    case 'TSAsExpression':
    case 'TSSatisfiesExpression':
    case 'TSNonNullExpression':
    case 'TSTypeAssertion':
      return isHiddenClass(node.expression);
    case 'ConditionalExpression':
      return isHiddenClass(node.consequent) && isHiddenClass(node.alternate);
    default:
      return false;
  }
}

function classNameAttribute(opening) {
  return opening.attributes.find(
    (attribute) => attribute.type === 'JSXAttribute' && attribute.name.name === 'className'
  );
}

function classNameProperty(object) {
  return object.properties.find(
    (property) =>
      property.type === 'Property' && staticKeyName(property.key, property.computed) === 'className'
  );
}

/** Whether a tag (a JSX name or the element factory's first argument) is an alert component. */
function isAlertComponent(tag) {
  if (tag?.type === 'Identifier') {
    return ALERT_COMPONENTS.has(tag.name);
  }
  return tag?.type?.startsWith('JSX') ? ALERT_COMPONENTS.has(jsxTagName(tag)) : false;
}

/**
 * For a props object, whether it is allowed to carry role="alert": a spread on
 * or props for StatusCallout, or a visually hidden element. `undefined` when the
 * object is not an element's props at all.
 */
function propsObjectVerdict(object) {
  const parent = object.parent;
  const hidden = isHiddenClass(classNameProperty(object)?.value);
  if (parent?.type === 'JSXSpreadAttribute') {
    const opening = parent.parent;
    return (
      isAlertComponent(opening.name) || hidden || isHiddenClass(classNameAttribute(opening)?.value)
    );
  }
  if (
    parent?.type === 'CallExpression' &&
    parent.arguments[1] === object &&
    ELEMENT_FACTORIES.has(
      parent.callee.type === 'Identifier' ? parent.callee.name : memberName(parent.callee)
    )
  ) {
    return isAlertComponent(parent.arguments[0]) || hidden;
  }
  return undefined;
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
        if (isAlertComponent(opening.name) || isHiddenClass(classNameAttribute(opening)?.value)) {
          return;
        }
        context.report({ node, message: MESSAGE });
      },
      // Element props written as an object: `createElement('div', { role: 'alert' })`
      // or a JSX spread. Other objects with a `role` key are data, not props.
      Property(node) {
        if (
          staticKeyName(node.key, node.computed) !== 'role' ||
          !staticStrings(node.value).includes('alert') ||
          node.parent?.type !== 'ObjectExpression'
        ) {
          return;
        }
        if (propsObjectVerdict(node.parent) === false) {
          context.report({ node, message: MESSAGE });
        }
      },
    };
  },
};
