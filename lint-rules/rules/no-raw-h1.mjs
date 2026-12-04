// Every page renders its one h1 through PageShell in
// src/client/components/page-shell.tsx, so page titles share one style and the
// app header and the page never both show it (docs/shadcn.md#page-shell).
// Tests and stories are exempt.
import { EXCEPTIONS_SCHEMA, isExceptedFile } from '../lib/exceptions.mjs';
import { jsxTagName } from '../lib/jsx.mjs';
import exceptions from './no-raw-h1.exceptions.json' with { type: 'json' };

export default {
  meta: {
    docs: {
      description: "Reject a raw <h1> element; a page's title is PageShell's title.",
    },
    schema: EXCEPTIONS_SCHEMA,
  },
  create(context) {
    if (isExceptedFile(context, exceptions)) {
      return {};
    }
    return {
      JSXOpeningElement(node) {
        if (jsxTagName(node.name) === 'h1') {
          context.report({
            node,
            message:
              "Pass the page's title to PageShell (src/client/components/page-shell.tsx) instead of rendering <h1>; use PageSectionTitle or a lower heading inside a page.",
          });
        }
      },
    };
  },
};
