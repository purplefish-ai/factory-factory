import type { CSSProperties } from 'react';
import {
  contrastRatio,
  mixOver,
  parseThemeColor,
  type Rgb,
  rgbToHex,
} from '@/client/lib/color-contrast';

/** A label chip is its GitHub color at `0x20` alpha over the PR header. */
const LABEL_TINT_ALPHA = 0x20 / 0xff;
/** The PR header is `bg-muted/30` over the page background. */
const HEADER_MUTED_ALPHA = 0.3;
/** WCAG AA for normal-size text (4.5:1), with headroom for rounding to hex. */
const MINIMUM_CONTRAST = 4.6;
const BLACK: Rgb = [0, 0, 0];
const WHITE: Rgb = [1, 1, 1];

function headerSurface([background, muted]: readonly [string, string]): Rgb {
  const base = parseThemeColor(background)?.rgb ?? WHITE;
  return mixOver(parseThemeColor(muted)?.rgb ?? base, base, HEADER_MUTED_ALPHA);
}

/**
 * `--background` and `--muted` of every color scheme (`globals.css`,
 * `theme-presets.css`), so a label stays readable whichever is active.
 * `pr-label-colors.test.ts` checks the chosen text against the CSS itself.
 */
const SCHEME_COLORS = {
  light: [
    ['oklch(0.98 0 0)', 'oklch(0.9 0 0)'],
    ['#ffffff', '#f6f8fa'],
    ['#fafafa', '#eaeaeb'],
    ['#fdf6e3', '#eee8d5'],
    ['#ffffff', '#e5e5e5'],
  ],
  dark: [
    ['oklch(0.145 0 0)', 'oklch(0.3 0 0)'],
    ['#0d1117', '#21262d'],
    ['#282c34', '#2c313a'],
    ['#002b36', '#073642'],
    ['#000000', '#262626'],
  ],
} as const;

const PR_HEADER_SURFACES = {
  light: SCHEME_COLORS.light.map(headerSurface),
  dark: SCHEME_COLORS.dark.map(headerSurface),
};

/**
 * Text for a label chip in one theme mode: the label's own color when it is
 * readable on the tinted chip over every scheme's header, otherwise the label
 * color mixed toward black (light) or white (dark) just far enough.
 */
export function readableLabelText(label: Rgb, mode: 'light' | 'dark'): Rgb {
  const chips = PR_HEADER_SURFACES[mode].map((surface) =>
    mixOver(label, surface, LABEL_TINT_ALPHA)
  );
  const target = mode === 'light' ? BLACK : WHITE;
  for (let step = 0; step < 20; step++) {
    const candidate = mixOver(target, label, step / 20);
    if (chips.every((chip) => contrastRatio(candidate, chip) >= MINIMUM_CONTRAST)) {
      return candidate;
    }
  }
  return target;
}

export type PRLabelStyle = CSSProperties &
  Record<'--pr-label-text' | '--pr-label-text-dark', string>;

/**
 * Inline style for a GitHub label chip, or undefined for a color GitHub would
 * not send. Pair it with `PR_LABEL_TEXT_CLASS_NAME`, which picks the light or
 * dark text color.
 */
export function getPRLabelStyle(color: string): PRLabelStyle | undefined {
  // GitHub sends six hex digits; `parseThemeColor` would also accept `#rgb`.
  const parsed = /^[0-9a-f]{6}$/i.test(color) ? parseThemeColor(`#${color}`) : null;
  if (!parsed) {
    return undefined;
  }
  return {
    backgroundColor: `#${color}20`,
    '--pr-label-text': rgbToHex(readableLabelText(parsed.rgb, 'light')),
    '--pr-label-text-dark': rgbToHex(readableLabelText(parsed.rgb, 'dark')),
  };
}

export const PR_LABEL_TEXT_CLASS_NAME =
  'text-(color:--pr-label-text) dark:text-(color:--pr-label-text-dark)';
