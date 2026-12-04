// Square elements, icons above all, take one `size-*` class rather than an equal
// `h-*`/`w-*` pair (docs/shadcn.md#radius-and-icon-sizing). Besides being one
// convention, `size-*` is what the primitives' `[&_svg:not([class*='size-'])]`
// defaults recognise as an explicit icon size, so a shared icon that should
// follow its host control's icon size (the Spinner) keeps the pair and is
// listed in size-utility.exceptions.json. Enabled for src/client and
// src/components.
import { EXCEPTIONS_SCHEMA, isExceptedFile } from '../lib/exceptions.mjs';
import exceptions from './size-utility.exceptions.json' with { type: 'json' };

// A length a `size-*` class can take: a spacing step (`4`, `3.5`), `px`, or an
// arbitrary value (`[18px]`). Keywords such as `full` and `screen` pass, since
// `h-full w-full` fills a box rather than squaring it.
const LENGTH = /^(?:\d+(?:\.\d+)?|px|\[[^\]\s]+\])$/;

/** Splits `md:[&_svg]:h-4` into its variant prefix and utility, ignoring `:` inside brackets. */
function splitVariant(token) {
  let depth = 0;
  let cut = -1;
  for (let index = 0; index < token.length; index++) {
    const char = token[index];
    if (char === '[') {
      depth++;
    } else if (char === ']') {
      depth--;
    } else if (char === ':' && depth === 0) {
      cut = index;
    }
  }
  return [token.slice(0, cut + 1), token.slice(cut + 1)];
}

/** The first equal height and width pair in a class string, as `[height, width, prefix, length]`. */
function equalPair(text) {
  const heights = new Map();
  const widths = new Map();
  for (const token of text.split(/\s+/)) {
    const [variants, utility] = splitVariant(token);
    // The important modifier, leading (`!h-4`) or trailing (`h-4!`), stays with
    // the prefix so `!h-4 !w-4` pairs and suggests `!size-4`.
    const important = utility.startsWith('!') || utility.endsWith('!');
    const prefix = important ? `${variants}!` : variants;
    const match = /^!?([hw])-(.+?)!?$/.exec(utility);
    if (!(match && LENGTH.test(match[2]))) {
      continue;
    }
    const [own, other] = match[1] === 'h' ? [heights, widths] : [widths, heights];
    const key = `${prefix}\u0000${match[2]}`;
    own.set(key, token);
    if (other.has(key)) {
      const [height, width] = match[1] === 'h' ? [token, other.get(key)] : [other.get(key), token];
      return [height, width, prefix, match[2]];
    }
  }
  return null;
}

export default {
  meta: {
    docs: {
      description:
        'Reject an equal height and width pair in one class string (h-4 w-4, md:h-3.5 md:w-3.5, h-[18px] w-[18px]); use size-4, md:size-3.5 or size-[18px].',
    },
    schema: EXCEPTIONS_SCHEMA,
  },
  create(context) {
    if (isExceptedFile(context, exceptions)) {
      return {};
    }
    const report = (node, text) => {
      const pair = typeof text === 'string' ? equalPair(text) : null;
      if (pair) {
        const [height, width, prefix, length] = pair;
        context.report({
          node,
          message: `Use "${prefix}size-${length}" instead of "${height} ${width}" (docs/shadcn.md#radius-and-icon-sizing).`,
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
