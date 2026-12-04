// Markdown takes its typography from MarkdownRenderer's `variant`
// (src/client/features/markdown/base-markdown.tsx), so every surface shares one
// set of `prose` classes. Enabled for src/client and src/components, except
// the markdown feature that owns them.

// `prose`, `prose-sm`, `dark:prose-invert`, `prose-headings:mt-0`: the
// typography plugin's classes. A class must start the string or follow
// whitespace, a quote, a `:` variant separator or the `!` important prefix, so
// `not-prose` and `.prose` selectors pass.
const PROSE_CLASS = /(?<=^|[\s'"`:!])prose(?:-[\w-]+)?(?![\w-])/;

export default {
  meta: {
    docs: {
      description:
        'Reject Tailwind Typography classes (prose, prose-sm, dark:prose-invert, prose-headings:*) outside the markdown feature; render Markdown with MarkdownRenderer and its variant.',
    },
  },
  create(context) {
    const report = (node, text) => {
      const match = typeof text === 'string' ? PROSE_CLASS.exec(text) : null;
      if (match) {
        context.report({
          node,
          message: `Render Markdown with MarkdownRenderer and its variant (src/client/features/markdown), which owns the typography classes, instead of "${match[0]}".`,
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
