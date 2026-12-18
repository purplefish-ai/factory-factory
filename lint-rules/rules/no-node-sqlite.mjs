import { memberName, staticStrings, unwrapExpression } from '../lib/ast.mjs';
import { EXCEPTIONS_SCHEMA, isExceptedFile } from '../lib/exceptions.mjs';
import exceptions from './no-node-sqlite.exceptions.json' with { type: 'json' };

function createsRequire(node) {
  if (node?.type !== 'CallExpression') {
    return false;
  }
  const callee = unwrapExpression(node.callee);
  return (callee.name ?? memberName(callee)) === 'createRequire';
}

function isLoader(context, callee) {
  const name = callee.name ?? memberName(callee);
  if (name === 'require' || name === 'getBuiltinModule' || createsRequire(callee)) {
    return true;
  }
  // A local name for createRequire's result is common in ESM modules.
  if (callee.type === 'Identifier') {
    for (let scope = context.sourceCode.getScope(callee); scope; scope = scope.upper) {
      const variable = scope.set?.get(name);
      if (variable) {
        return variable.defs.some((def) => createsRequire(unwrapExpression(def.node.init)));
      }
    }
  }
  return false;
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
      if (
        staticStrings(source).includes('node:sqlite') &&
        (!callee || isLoader(context, unwrapExpression(callee)))
      ) {
        context.report({
          node: source,
          message:
            "Use better-sqlite3 for the application database. Closing a node:sqlite connection can release Prisma's file locks.",
        });
      }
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
