import { staticKeyName, staticStrings, unwrapExpression } from '../lib/ast.mjs';
import { EXCEPTIONS_SCHEMA, isExceptedFile } from '../lib/exceptions.mjs';
import exceptions from './no-node-sqlite.exceptions.json' with { type: 'json' };

// Follow both the imported factory and its result through local aliases. Resolve
// each identifier in its own scope so a shadowing parameter ends the chain.
function loaderName(context, expression, seen = new Set()) {
  const node = unwrapExpression(expression);
  if (node.type === 'CallExpression') {
    return loaderName(context, node.callee, seen) === 'createRequire' ? 'require' : undefined;
  }
  if (node.type === 'MemberExpression') {
    return staticKeyName(node.property, node.computed);
  }
  if (node.type !== 'Identifier') {
    return undefined;
  }
  for (let scope = context.sourceCode.getScope(node); scope; scope = scope.upper) {
    const definition = scope.set?.get(node.name)?.defs[0]?.node;
    if (!definition) {
      continue;
    }
    if (definition.type === 'ImportSpecifier') {
      const source = definition.parent.source.value;
      return ['node:module', 'module', 'node:process', 'process'].includes(source)
        ? (definition.imported.name ?? definition.imported.value)
        : undefined;
    }
    if (definition.type !== 'VariableDeclarator' || !definition.init || seen.has(definition)) {
      return undefined;
    }
    if (definition.id.type === 'ObjectPattern') {
      const property = definition.id.properties.find((entry) => entry.value?.name === node.name);
      return property && staticKeyName(property.key, property.computed);
    }
    seen.add(definition);
    return loaderName(context, definition.init, seen);
  }
  return node.name;
}

export default {
  meta: {
    docs: {
      description: 'Keep the live application database on the same SQLite library as Prisma.',
    },
    schema: EXCEPTIONS_SCHEMA,
  },
  create(context) {
    if (isExceptedFile(context, exceptions)) {
      return {};
    }
    function check(source, callee) {
      if (!staticStrings(source).includes('node:sqlite')) {
        return;
      }
      if (callee && !['require', 'getBuiltinModule'].includes(loaderName(context, callee))) {
        return;
      }
      context.report({
        node: source,
        message:
          "Use better-sqlite3 for the application database. Closing a node:sqlite connection can release Prisma's file locks.",
      });
    }
    const checkSource = (node) => check(node.source);
    return {
      ImportDeclaration: checkSource,
      ExportNamedDeclaration: checkSource,
      ExportAllDeclaration: checkSource,
      ImportExpression: checkSource,
      TSExternalModuleReference: (node) => check(node.expression),
      CallExpression: (node) => check(node.arguments[0], node.callee),
    };
  },
};
