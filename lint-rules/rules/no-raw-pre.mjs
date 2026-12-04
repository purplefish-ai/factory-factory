// Tool and message renderers show preformatted output through OutputBlock in
// src/client/components/output-block.tsx, so its surfaces and scroll heights
// stay one small set. Enabled for src/client/features/chat/agent-activity only:
// code viewers, terminals, diff lines and log panels elsewhere keep their own
// <pre>.
import { jsxTagName } from '../lib/jsx.mjs';

export default {
  meta: {
    docs: {
      description: 'Reject a raw <pre> element; use OutputBlock.',
    },
  },
  create(context) {
    return {
      JSXOpeningElement(node) {
        if (jsxTagName(node.name) === 'pre') {
          context.report({
            node,
            message:
              'Use OutputBlock (src/client/components/output-block.tsx) instead of <pre>, with its tone and maxHeight variants.',
          });
        }
      },
    };
  },
};
