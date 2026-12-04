// Markdown takes its typography from MarkdownRenderer's `variant`
// (src/client/features/markdown/base-markdown.tsx), so every surface shares one
// set of `prose` classes. Enabled for src/client and src/components, except
// the markdown feature that owns them.

// `prose`, `prose-sm`, `dark:prose-invert`, `prose-headings:mt-0`: the
// typography plugin's classes. A class must start the string or follow
// whitespace, a quote, a `:` variant separator or the `!` important prefix, so
// `not-prose` and `.prose` selectors pass.
const PROSE_CLASS = /(?<=^|[\s'"`:!])prose(?:-[\w-]+)?(?![\w-])/;

// "prose" is also an English word, so only strings that hold classes are
// checked: a `className`/`class` attribute, an argument of a class helper, or
// a variable or property named for classes (`PROSE_CLASS_NAME`, `classes`).
// A class string held in an unrelated name (`const surface = 'prose'`) is
// missed; the trade keeps copy that mentions prose from being reported.
const CLASS_HELPERS = new Set(['cn', 'clsx', 'cva', 'cx', 'tv', 'twMerge', 'classNames']);
const CLASS_NAME = /class/i;

function keyName(node) {
  return node?.type === 'Identifier' ? node.name : node?.type === 'Literal' ? node.value : null;
}

function isClassContext(node) {
  for (let current = node.parent; current; current = current.parent) {
    switch (current.type) {
      case 'JSXAttribute':
        return current.name.name === 'className' || current.name.name === 'class';
      case 'CallExpression':
        if (current.callee.type === 'Identifier' && CLASS_HELPERS.has(current.callee.name)) {
          return true;
        }
        break;
      case 'VariableDeclarator':
        return CLASS_NAME.test(keyName(current.id) ?? '');
      case 'Property':
        if (CLASS_NAME.test(String(keyName(current.key) ?? ''))) {
          return true;
        }
        break;
      case 'JSXElement':
      case 'FunctionDeclaration':
      case 'ArrowFunctionExpression':
      case 'FunctionExpression':
        return false;
      default:
        break;
    }
  }
  return false;
}

export default {
  meta: {
    docs: {
      description:
        'Reject Tailwind Typography classes (prose, prose-sm, dark:prose-invert, prose-headings:*) in class strings outside the markdown feature; render Markdown with MarkdownRenderer and its variant.',
    },
  },
  create(context) {
    const report = (node, text) => {
      const match = typeof text === 'string' ? PROSE_CLASS.exec(text) : null;
      if (match && isClassContext(node)) {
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
