// Fixed Tailwind palette colors must use theme tokens instead
// (docs/status-colors.md). Enabled for src/client, src/components and src/lib.
import { EXCEPTIONS_SCHEMA, isExceptedFile } from '../lib/exceptions.mjs';
import exceptions from './no-raw-palette-classes.exceptions.json' with { type: 'json' };

// Tailwind utilities that take a color (`bg`, `text`, `border-t`, …).
const COLOR_UTILITY =
  '(?:bg|text|border(?:-[trblxyse])?|ring(?:-offset)?|inset-ring|outline|fill|stroke|from|via|to|decoration|divide|shadow|inset-shadow|text-shadow|drop-shadow|accent|caret|placeholder)';

// A color utility followed by a fixed palette hue and shade (`bg-red-500`,
// `dark:text-emerald-300`, `hover:border-sky-500/40`) or a bracketed hex or
// color function (`bg-[#18181b]`, `text-[rgb(0_0_0)]`,
// `bg-[color-mix(in_srgb,red,blue)]`). Brackets that read a `var()`
// (`bg-[hsl(var(--primary))]`) pass.
// A class must start the string or follow whitespace, a quote, a `:` variant
// separator or the `!` important prefix, so paths like `/api/text-red-500`
// are not mistaken for classes. Theme tokens (`text-success`, `bg-attention/10`)
// pass.
const RAW_PALETTE_CLASS = new RegExp(
  `(?<=^|[\\s'"\`:!])${COLOR_UTILITY}-(?:(?:red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose|slate|gray|zinc|neutral|stone)-(?:50|[1-9]00|950)(?![\\w-])|\\[(?![^\\]\\s]*var\\()(?:#|(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color|color-mix)\\()[^\\]\\s]*\\])`
);

// A color utility with a bracketed word (`bg-[red]`, `text-[RebeccaPurple]`);
// it is reported only when the word is a CSS named color, so `text-[small]`
// and `border-[solid]` pass.
const BRACKETED_WORD_CLASS = new RegExp(
  `(?<=^|[\\s'"\`:!])${COLOR_UTILITY}-\\[([a-zA-Z]+)\\]`,
  'g'
);

// CSS named colors, less `white` and `black`: modal scrims and labels over
// screenshots must stand out from the page or image whatever the theme
// (docs/status-colors.md#lint-guard). `transparent` and `currentColor` are not
// fixed colors.
const NAMED_COLORS = new Set(
  `
  aliceblue antiquewhite aqua aquamarine azure beige bisque blanchedalmond blue
  blueviolet brown burlywood cadetblue chartreuse chocolate coral cornflowerblue
  cornsilk crimson cyan darkblue darkcyan darkgoldenrod darkgray darkgreen
  darkgrey darkkhaki darkmagenta darkolivegreen darkorange darkorchid darkred
  darksalmon darkseagreen darkslateblue darkslategray darkslategrey
  darkturquoise darkviolet deeppink deepskyblue dimgray dimgrey dodgerblue
  firebrick floralwhite forestgreen fuchsia gainsboro ghostwhite gold goldenrod
  gray green greenyellow grey honeydew hotpink indianred indigo ivory khaki
  lavender lavenderblush lawngreen lemonchiffon lightblue lightcoral lightcyan
  lightgoldenrodyellow lightgray lightgreen lightgrey lightpink lightsalmon
  lightseagreen lightskyblue lightslategray lightslategrey lightsteelblue
  lightyellow lime limegreen linen magenta maroon mediumaquamarine mediumblue
  mediumorchid mediumpurple mediumseagreen mediumslateblue mediumspringgreen
  mediumturquoise mediumvioletred midnightblue mintcream mistyrose moccasin
  navajowhite navy oldlace olive olivedrab orange orangered orchid palegoldenrod
  palegreen paleturquoise palevioletred papayawhip peachpuff peru pink plum
  powderblue purple rebeccapurple red rosybrown royalblue saddlebrown salmon
  sandybrown seagreen seashell sienna silver skyblue slateblue slategray
  slategrey snow springgreen steelblue tan teal thistle tomato turquoise violet
  wheat whitesmoke yellow yellowgreen
  `
    .trim()
    .split(/\s+/)
);

function rawColorClass(text) {
  const palette = RAW_PALETTE_CLASS.exec(text);
  if (palette) {
    return palette[0];
  }
  for (const match of text.matchAll(BRACKETED_WORD_CLASS)) {
    if (NAMED_COLORS.has(match[1].toLowerCase())) {
      return match[0];
    }
  }
  return null;
}

function reportRawPaletteClass(context, node, text) {
  const match = typeof text === 'string' ? rawColorClass(text) : null;
  if (match) {
    context.report({
      node,
      message: `Use a theme or status token instead of the fixed color class "${match}" (docs/status-colors.md).`,
    });
  }
}

export default {
  meta: {
    docs: {
      description:
        'Reject fixed Tailwind palette color classes (bg-red-500, dark:text-emerald-300) and bracketed color literals (bg-[#18181b], bg-[red]); use theme tokens instead.',
    },
    schema: EXCEPTIONS_SCHEMA,
  },
  create(context) {
    // Fixed palette exceptions are explained in docs/status-colors.md.
    if (isExceptedFile(context, exceptions)) {
      return {};
    }
    return {
      Literal(node) {
        reportRawPaletteClass(context, node, node.value);
      },
      TemplateElement(node) {
        reportRawPaletteClass(context, node, node.value.cooked ?? node.value.raw);
      },
    };
  },
};
