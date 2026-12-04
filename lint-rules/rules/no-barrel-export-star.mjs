// A feature's index.ts is its public API, so it names each export: `export *`
// would make every symbol of a module public, internals included, and hide what
// other features actually use (src/client/features/AGENTS.md#public-api).
// `.oxlintrc.json` enables it for feature barrels only.
export default {
  meta: {
    docs: {
      description: 'Reject `export * from` in a client feature barrel; export each name.',
    },
  },
  create(context) {
    return {
      ExportAllDeclaration(node) {
        context.report({
          node,
          message:
            'Export each public name from a feature barrel (export { Name } from ...) instead of export *, so the barrel lists what other features use and internals stay private.',
        });
      },
    };
  },
};
