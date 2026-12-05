// Radii come from the theme's `--radius` through `rounded-sm`, `rounded-md`,
// `rounded-lg` and `rounded-full` (docs/shadcn.md#radius-and-icon-sizing).
// Bare `rounded`, and its bare side forms such as `rounded-t`, are Tailwind's
// fixed 0.25rem, which does not follow `--radius`. Enabled for src/client and
// src/components; tests are exempt.

// A bare radius class with any variant prefix (`hover:rounded`), side
// (`rounded-tl`) or important modifier (`!rounded`, `rounded!`). Classes are
// whitespace-separated, so quoted text inside an arbitrary value
// (`content-['rounded']`) is not a class.
const BARE_RADIUS_CLASS =
  /(?<=^|[\s:])!?rounded(?:-(?:[tblrse]|tl|tr|bl|br|ss|se|es|ee))?!?(?=$|\s)/;

export default {
  meta: {
    docs: {
      description:
        'Reject bare rounded and its bare side forms (rounded-t, rounded-bl, …); use a radius token such as rounded-md.',
    },
  },
  create(context) {
    const report = (node, text) => {
      const match = typeof text === 'string' ? BARE_RADIUS_CLASS.exec(text) : null;
      if (match) {
        // Keeps an important modifier where it was: `rounded!` becomes `rounded-md!`.
        const token = match[0].replace(/rounded(?:-[a-z]+)?/, '$&-md');
        context.report({
          node,
          message: `Use a radius token such as "${token}" instead of "${match[0]}"; pick sm, md or lg by role (docs/shadcn.md#radius-and-icon-sizing).`,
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
