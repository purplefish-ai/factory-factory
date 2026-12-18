import { memberName, staticStrings } from '../lib/ast.mjs';
import { EXCEPTIONS_SCHEMA, isExceptedFile } from '../lib/exceptions.mjs';
import exceptions from './no-node-sqlite.exceptions.json' with { type: 'json' };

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
    function check(source) {
      if (staticStrings(source).includes('node:sqlite')) {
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
      CallExpression(node) {
        const name = node.callee.name ?? memberName(node.callee);
        if (
          name === 'require' ||
          name === 'getBuiltinModule' ||
          node.callee.callee?.name === 'createRequire'
        ) {
          check(node.arguments[0]);
        }
      },
    };
  },
};
