// Every tab bar shares one look and keyboard behavior through the shared
// TabList and TabButton in src/client/components/tab-button.tsx
// (docs/keyboard-shortcuts.md). Tests are exempt.
import { staticKeyName, staticStrings } from '../lib/ast.mjs';
import { EXCEPTIONS_SCHEMA, isExceptedFile } from '../lib/exceptions.mjs';
import exceptions from './no-raw-tab-role.exceptions.json' with { type: 'json' };

const TAB_ROLES = new Set(['tab', 'tablist']);

export default {
  meta: {
    docs: {
      description:
        'Reject a role="tab" or role="tablist" attribute (or role prop) outside the shared TabList and TabButton.',
    },
    schema: EXCEPTIONS_SCHEMA,
  },
  create(context) {
    if (isExceptedFile(context, exceptions)) {
      return {};
    }
    const report = (node, value) => {
      for (const role of staticStrings(value)) {
        if (TAB_ROLES.has(role)) {
          context.report({
            node,
            message: `Render tab bars with TabList and TabButton (src/client/components/tab-button.tsx) or the shadcn Tabs instead of writing role="${role}", so every tab bar shares one look and keyboard behavior.`,
          });
          return;
        }
      }
    };
    return {
      JSXAttribute(node) {
        if (node.name.type === 'JSXIdentifier' && node.name.name === 'role') {
          report(node, node.value);
        }
      },
      // Props objects, e.g. `createElement('div', { role: 'tab' })` or a spread.
      Property(node) {
        if (staticKeyName(node.key, node.computed) === 'role') {
          report(node, node.value);
        }
      },
    };
  },
};
