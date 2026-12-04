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
/** WCAG AA for normal-size text. */
const MINIMUM_CONTRAST = 4.5;
const BLACK: Rgb = [0, 0, 0];
const WHITE: Rgb = [1, 1, 1];

function surface(background: string, muted: string): Rgb {
  const base = parseThemeColor(background)?.rgb ?? WHITE;
  // The PR header is `bg-muted/30` over the page background.
  return mixOver(parseThemeColor(muted)?.rgb ?? base, base, 0.3);
}

/** The PR header surface in the default light and dark themes (`globals.css`). */
const HEADER_SURFACES = {
  light: surface('oklch(0.98 0 0)', 'oklch(0.9 0 0)'),
  dark: surface('oklch(0.145 0 0)', 'oklch(0.3 0 0)'),
};

/**
 * Text for a label chip on `headerSurface`: the label's own color when it is
 * readable on the tinted chip, otherwise the label color mixed toward black or
 * white (whichever contrasts more) just far enough to reach WCAG AA.
 */
export function readableLabelText(label: Rgb, headerSurface: Rgb): Rgb {
  const chip = mixOver(label, headerSurface, LABEL_TINT_ALPHA);
  const target = contrastRatio(BLACK, chip) >= contrastRatio(WHITE, chip) ? BLACK : WHITE;
  for (let step = 0; step <= 10; step++) {
    const candidate = mixOver(target, label, step / 10);
    if (contrastRatio(candidate, chip) >= MINIMUM_CONTRAST) {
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
  const parsed = parseThemeColor(`#${color}`);
  if (!parsed) {
    return undefined;
  }
  return {
    backgroundColor: `#${color}20`,
    '--pr-label-text': rgbToHex(readableLabelText(parsed.rgb, HEADER_SURFACES.light)),
    '--pr-label-text-dark': rgbToHex(readableLabelText(parsed.rgb, HEADER_SURFACES.dark)),
  };
}

export const PR_LABEL_TEXT_CLASS_NAME =
  'text-(color:--pr-label-text) dark:text-(color:--pr-label-text-dark)';
