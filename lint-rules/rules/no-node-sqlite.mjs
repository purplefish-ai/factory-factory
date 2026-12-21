import { staticKeyName, staticStrings, unwrapExpression } from '../lib/ast.mjs';
import { EXCEPTIONS_SCHEMA, isExceptedFile } from '../lib/exceptions.mjs';
import exceptions from './no-node-sqlite.exceptions.json' with { type: 'json' };

function builtin(source) {
  if (source === 'module' || source === 'node:module') {
    return 'module';
  }
  if (source === 'process' || source === 'node:process') {
    return 'process';
  }
  return undefined;
}

// Use the same provenance check for named imports, destructuring and member access.
function member(owner, key) {
  // CommonJS exposes the entry module through both of these properties.
  if ((owner === 'process' && key === 'mainModule') || (owner === 'require' && key === 'main')) {
    return 'module';
  }
  if (owner === 'module' && (key === 'createRequire' || key === 'require')) {
    return key;
  }
  if (owner === 'process' && key === 'getBuiltinModule') {
    return key;
  }
  if ((owner === 'globalThis' || owner === 'global') && key === 'process') {
    return 'process';
  }
  return undefined;
}

// Follow both the imported factory and its result through local aliases. Resolve
// each identifier in its own scope so a shadowing parameter ends the chain.
function loaderName(context, expression, seen = new Set()) {
  const node = unwrapExpression(expression);
  if (node.type === 'CallExpression') {
    const callee = loaderName(context, node.callee, seen);
    if (callee === 'createRequire') {
      return 'require';
    }
    if (callee === 'require' || callee === 'getBuiltinModule') {
      return staticStrings(node.arguments[0]).map(builtin).find(Boolean);
    }
    return undefined;
  }
  if (node.type === 'MemberExpression') {
    return member(
      loaderName(context, node.object, seen),
      staticKeyName(node.property, node.computed)
    );
  }
  if (node.type !== 'Identifier') {
    return undefined;
  }
  for (let scope = context.sourceCode.getScope(node); scope; scope = scope.upper) {
    const definition = scope.set?.get(node.name)?.defs[0]?.node;
    if (!definition) {
      continue;
    }
    if (definition.parent?.type === 'ImportDeclaration') {
      const owner = builtin(definition.parent.source.value);
      const key = definition.imported?.name ?? definition.imported?.value;
      return !key || key === 'default' ? owner : member(owner, key);
    }
    if (definition.type !== 'VariableDeclarator' || !definition.init || seen.has(definition)) {
      return undefined;
    }
    seen.add(definition);
    const value = loaderName(context, definition.init, seen);
    if (definition.id.type === 'ObjectPattern') {
      const property = definition.id.properties.find((entry) => entry.value?.name === node.name);
      return property && member(value, staticKeyName(property.key, property.computed));
    }
    return value;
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
