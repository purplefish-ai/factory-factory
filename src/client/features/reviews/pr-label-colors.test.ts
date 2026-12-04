import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { contrastRatio, mixOver, parseThemeColor, type Rgb } from '@/client/lib/color-contrast';
import { resolveThemeVariables, type ThemeMode } from '@/client/testing/theme-palette';
import { COLOR_SCHEME_IDS } from '@/shared/appearance';
import { getPRLabelStyle, readableLabelText } from './pr-label-colors';

const CLIENT = join(import.meta.dirname, '../..');
const CSS = `${readFileSync(join(CLIENT, 'globals.css'), 'utf8')}\n${readFileSync(
  join(CLIENT, 'theme-presets.css'),
  'utf8'
)}`;

function rgb(value: string): Rgb {
  const parsed = parseThemeColor(value);
  if (!parsed) {
    throw new Error(`unsupported color ${value}`);
  }
  return parsed.rgb;
}

/** The PR header (`bg-muted/30` over the page) in one scheme and mode, from the theme CSS. */
function headerSurface(scheme: (typeof COLOR_SCHEME_IDS)[number], mode: ThemeMode): Rgb {
  const variables = resolveThemeVariables(CSS, scheme, mode);
  const background = rgb(variables.get('--background') ?? '');
  return mixOver(rgb(variables.get('--muted') ?? ''), background, 0.3);
}

// GitHub's default label colors, plus black, white and a few dark ones teams pick.
const GITHUB_LABELS = [
  'd73a4a',
  '0075ca',
  'cfd3d7',
  'a2eeef',
  '7057ff',
  '008672',
  'e4e669',
  'd876e3',
  'ffffff',
  '000000',
  '1d2125',
  '0e1a6b',
  '5319e7',
  'b60205',
  '0e8a16',
  'fbca04',
];

const CASES = COLOR_SCHEME_IDS.flatMap((scheme) =>
  (['light', 'dark'] as const).map((mode) => [scheme, mode] as const)
);

describe('getPRLabelStyle', () => {
  it.each(CASES)('keeps every label readable in the %s scheme, %s mode', (scheme, mode) => {
    const surface = headerSurface(scheme, mode);
    for (const color of GITHUB_LABELS) {
      const style = getPRLabelStyle(color);
      expect(style?.backgroundColor).toBe(`#${color}20`);
      const text = style?.[mode === 'light' ? '--pr-label-text' : '--pr-label-text-dark'];
      const chip = mixOver(rgb(`#${color}`), surface, 0x20 / 0xff);
      expect
        .soft(contrastRatio(rgb(text ?? ''), chip), `#${color} label text`)
        .toBeGreaterThanOrEqual(4.5);
    }
  });

  it('keeps a label color that is already readable', () => {
    expect(getPRLabelStyle('000000')?.['--pr-label-text']).toBe('#000000');
    expect(getPRLabelStyle('ffffff')?.['--pr-label-text-dark']).toBe('#ffffff');
  });

  it('lightens a dark label in dark mode and darkens a pale one in light mode', () => {
    expect(getPRLabelStyle('000000')?.['--pr-label-text-dark']).not.toBe('#000000');
    const pale = rgb('#fbca04');
    expect(contrastRatio(readableLabelText(pale, 'light'), [1, 1, 1])).toBeGreaterThan(
      contrastRatio(pale, [1, 1, 1])
    );
  });

  it('leaves colors GitHub would not send unstyled', () => {
    expect(getPRLabelStyle('not-a-color')).toBeUndefined();
    expect(getPRLabelStyle('')).toBeUndefined();
    expect(getPRLabelStyle('fff')).toBeUndefined();
  });
});
