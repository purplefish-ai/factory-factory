// Icon buttons use IconButton, whose label is both the accessible name and the
// tooltip (docs/shadcn.md#buttons-icon-buttons-and-tooltips).
import { EXCEPTIONS_SCHEMA, isExceptedFile } from '../lib/exceptions.mjs';
import { jsxAttribute, jsxTagName, onlyElementChild } from '../lib/jsx.mjs';
import exceptions from './icon-button-tooltip.exceptions.json' with { type: 'json' };

/** A literal `size="icon…"` on a Button. */
function hasIconSize(opening) {
  const size = jsxAttribute(opening, 'size');
  return size?.value?.type === 'Literal' && /^icon(?:-|$)/.test(size.value.value);
}

/** A static, non-empty `aria-label`, `aria-labelledby` or `title`. */
function hasNameAttribute(opening) {
  return ['aria-label', 'aria-labelledby', 'title'].some((name) => {
    const value = jsxAttribute(opening, name)?.value;
    const expression = value?.type === 'JSXExpressionContainer' ? value.expression : value;
    if (!expression) {
      return false;
    }
    if (expression.type === 'Literal') {
      return typeof expression.value === 'string' && Boolean(expression.value.trim());
    }
    return !(expression.type === 'Identifier' && expression.name === 'undefined');
  });
}

/** Children other than whitespace and empty expressions. */
function meaningfulChildren(node) {
  return node.children.filter(
    (child) =>
      !(child.type === 'JSXText' && !child.value.trim()) &&
      !(child.type === 'JSXExpressionContainer' && child.expression.type === 'JSXEmptyExpression')
  );
}

/** A `<span className="sr-only">`, not aria-hidden, holding the button's screen-reader name. */
function isScreenReaderText(node) {
  if (node.type !== 'JSXElement' || jsxTagName(node.openingElement.name) !== 'span') {
    return false;
  }
  const className = jsxAttribute(node.openingElement, 'className')?.value;
  const hidden = jsxAttribute(node.openingElement, 'aria-hidden');
  return (
    className?.type === 'Literal' &&
    /(?:^|\s)sr-only(?:\s|$)/.test(className.value) &&
    !(
      hidden &&
      (hidden.value === null ||
        hidden.value.value === 'true' ||
        hidden.value.expression?.value === true)
    )
  );
}

/**
 * An icon component (`XIcon`, `Icons.Close`), alone, in plain span/div
 * wrappers, or in each branch of a conditional (`{open ? <MinusIcon /> : <PlusIcon />}`).
 */
function isIcon(node) {
  if (node.type === 'JSXExpressionContainer') {
    return isIcon(node.expression);
  }
  if (node.type === 'ConditionalExpression') {
    return isIcon(node.consequent) && isIcon(node.alternate);
  }
  if (node.type !== 'JSXElement') {
    return false;
  }
  const name = jsxTagName(node.openingElement.name);
  if (name.endsWith('Icon') || /(?:^|\.)Icons?\./.test(name)) {
    return true;
  }
  const children = meaningfulChildren(node);
  return ['span', 'div'].includes(name) && children.length > 0 && children.every(isIcon);
}

/**
 * A raw button that shows only icons, beside nothing but screen-reader text,
 * and is named. Visible text, an image or an expression makes it a row or hit
 * target; an unnamed icon button is factory/icon-button-name's to report.
 */
function isNamedIconOnlyButton(node) {
  const children = meaningfulChildren(node);
  return (
    children.some(isIcon) &&
    children.every((child) => isIcon(child) || isScreenReaderText(child)) &&
    (hasNameAttribute(node.openingElement) || children.some(isScreenReaderText))
  );
}

export default {
  meta: {
    docs: {
      description:
        'Reject an icon-size Button rendered by TooltipTrigger asChild (also through nested …Trigger asChild elements) or carrying a native title, and a named raw <button> that shows only …Icon components (also in span/div wrappers, beside sr-only text); use IconButton.',
    },
    schema: EXCEPTIONS_SCHEMA,
  },
  create(context) {
    if (isExceptedFile(context, exceptions)) {
      return {};
    }
    const message =
      'Use IconButton (src/client/components/icon-button.tsx): its label is both the accessible name and the tooltip.';
    return {
      JSXElement(node) {
        const opening = node.openingElement;
        const name = jsxTagName(opening.name);
        // A raw icon-only button has neither the Button focus style nor a tooltip.
        if (name === 'button' && isNamedIconOnlyButton(node)) {
          context.report({ node: opening, message });
          return;
        }
        if (name === 'Button' && hasIconSize(opening) && jsxAttribute(opening, 'title')) {
          context.report({ node: opening, message });
          return;
        }
        if (name !== 'TooltipTrigger' || !jsxAttribute(opening, 'asChild')) {
          return;
        }
        // Follow nested `DropdownMenuTrigger asChild` and similar triggers to the rendered element.
        let child = onlyElementChild(node);
        while (
          child &&
          jsxTagName(child.openingElement.name).endsWith('Trigger') &&
          jsxAttribute(child.openingElement, 'asChild')
        ) {
          child = onlyElementChild(child);
        }
        if (
          child &&
          jsxTagName(child.openingElement.name) === 'Button' &&
          hasIconSize(child.openingElement) &&
          // A titled icon Button is already reported above.
          !jsxAttribute(child.openingElement, 'title')
        ) {
          context.report({ node: child.openingElement, message });
        }
      },
    };
  },
};
