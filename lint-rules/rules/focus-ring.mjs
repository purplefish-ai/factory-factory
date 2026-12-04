// Keyboard focus styles use the `focus-ring` utility in src/client/globals.css,
// or `focus-ring-stretched` for a stretched link's `::after`
// (docs/shadcn.md#keyboard-focus). Enabled for src/client and src/components.
import { EXCEPTIONS_SCHEMA, isExceptedFile } from '../lib/exceptions.mjs';

// Hand-rolled keyboard focus styles that the utilities replace, under
// `focus-visible:` or `focus:` and any stacked variants, arbitrary ones
// included (`focus-visible:after:ring-2`, `focus-visible:[&>svg]:ring-2`): a
// ring width (`ring`, `ring-2`, `ring-[3px]`) or any outline utility (`outline`,
// `outline-none`, `outline-hidden`, `outline-2`, `outline-dashed`,
// `outline-ring/50`, `outline-offset-2`, `outline-[3px]`), since the utilities
// own the outline. Ring colors, `ring-inset`, `ring-offset-*` and `ring-0`
// adjust the utility and pass.
const HAND_ROLLED_FOCUS_CLASS =
  /(?<=^|[\s'"`:!])focus(?:-visible)?:(?:[\w-]*(?:\[[^\]\s]*\])?(?:\/[\w-]+)?:)*!?(?:ring(?:-[1-9]\d*|-\[(?:\d+(?:\.\d+)?|\.\d+)(?:px|r?em)\])?|outline(?:-\[[^\]\s]*\]|-[\w./-]+)?)(?![\w-])/;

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
