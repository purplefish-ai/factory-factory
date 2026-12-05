// AST helpers shared by several rules.
export function isIdentifier(node, name) {
  return node?.type === 'Identifier' && node.name === name;
}

export function memberName(node) {
  if (node?.type !== 'MemberExpression') {
    return undefined;
  }
  return node.computed ? node.property.value : node.property.name;
}

export function isMember(node, object, property) {
  return isIdentifier(node?.object, object) && memberName(node) === property;
}

export function isFunction(node) {
  return ['ArrowFunctionExpression', 'FunctionExpression', 'FunctionDeclaration'].includes(
    node?.type
  );
}

/** A property or key name that does not depend on runtime values. */
export function staticKeyName(key, computed) {
  if (!computed) {
    return key.type === 'Identifier' ? key.name : key.value;
  }
  if (key.type === 'Literal') {
    return key.value;
  }
  if (key.type === 'TemplateLiteral' && key.expressions.length === 0) {
    return key.quasis[0].value.cooked;
  }
  return undefined;
}

const EXPRESSION_WRAPPERS = new Set([
  'TSAsExpression',
  'TSSatisfiesExpression',
  'TSNonNullExpression',
  'TSTypeAssertion',
  'ParenthesizedExpression',
]);

/** The expression inside parentheses and TypeScript `as`, `satisfies`, `!` and `<T>` wrappers. */
export function unwrapExpression(node) {
  let current = node;
  while (current && EXPRESSION_WRAPPERS.has(current.type)) {
    current = current.expression;
  }
  return current;
}

/** The string values an attribute or expression can take, through conditionals. */
export function staticStrings(node) {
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
    case 'TSTypeAssertion':
      return staticStrings(node.expression);
    case 'ConditionalExpression':
      return [...staticStrings(node.consequent), ...staticStrings(node.alternate)];
    case 'LogicalExpression':
      return [...staticStrings(node.left), ...staticStrings(node.right)];
    default:
      return [];
  }
}
