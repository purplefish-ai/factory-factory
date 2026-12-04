// Show-and-hide sections share one trigger, chevron and focus ring through
// Disclosure in src/client/components/disclosure.tsx. Tests and stories are exempt.
import { jsxTagName } from '../lib/jsx.mjs';

export default {
  meta: {
    docs: {
      description: 'Reject a raw <details> element; use Disclosure.',
    },
  },
  create(context) {
    return {
      JSXOpeningElement(node) {
        if (jsxTagName(node.name) === 'details') {
          context.report({
            node,
            message:
              'Use Disclosure (src/client/components/disclosure.tsx) instead of <details>, so every disclosure shares one trigger, chevron and focus ring.',
          });
        }
      },
    };
  },
};
