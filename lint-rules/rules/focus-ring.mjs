// Keyboard focus styles use the `focus-ring` utility in src/client/globals.css,
// or `focus-ring-stretched` for a stretched link's `::after`
// (docs/shadcn.md#keyboard-focus). Enabled for src/client and src/components.
import { EXCEPTIONS_SCHEMA, isExceptedFile } from '../lib/exceptions.mjs';

// Hand-rolled keyboard focus styles that the utilities replace: a ring width
// or an outline under `focus-visible:` or `focus:`, also behind stacked
// variants (`focus-visible:after:ring-2`, `focus:outline-hidden`). Ring colors,
// `ring-inset`, `ring-offset-*` and `ring-0` adjust the utility and pass.
const HAND_ROLLED_FOCUS_CLASS =
  /(?<=^|[\s'"`:!])focus(?:-visible)?:(?:[\w-]+:)*(?:ring(?:-[1-9]\d*|-\[\d+(?:\.\d+)?(?:px|r?em)\])?|outline(?:-none|-hidden|-ring|-\d+)?)(?![\w-])/;

export default {
  meta: {
    docs: {
      description:
        'Reject hand-rolled focus-visible:/focus: ring widths and outlines (also behind stacked variants) that the focus-ring and focus-ring-stretched utilities replace.',
    },
    schema: EXCEPTIONS_SCHEMA,
  },
  create(context) {
    if (isExceptedFile(context)) {
      return {};
    }
    const report = (node, text) => {
      const match = typeof text === 'string' ? HAND_ROLLED_FOCUS_CLASS.exec(text) : null;
      if (match) {
        context.report({
          node,
          message: `Use the focus-ring utility, or focus-ring-stretched for a stretched link (src/client/globals.css), instead of "${match[0]}".`,
        });
      }
    };
    return {
      Literal(node) {
        report(node, node.value);
      },
      TemplateElement(node) {
        report(node, node.value.cooked ?? node.value.raw);
      },
    };
  },
};
