import { describe, expect, it } from 'vitest';
import { contrastRatio, mixOver, parseThemeColor, type Rgb } from '@/client/lib/color-contrast';
import { getPRLabelStyle, readableLabelText } from './pr-label-colors';

const LIGHT: Rgb = [0.95, 0.95, 0.95];
const DARK: Rgb = [0.1, 0.1, 0.1];

function rgb(hex: string): Rgb {
  const parsed = parseThemeColor(hex);
  if (!parsed) {
    throw new Error(`bad color ${hex}`);
  }
  return parsed.rgb;
}

/** Contrast of chip text against the tinted chip it sits on. */
function chipContrast(text: string, label: string, surface: Rgb) {
  return contrastRatio(rgb(text), mixOver(rgb(`#${label}`), surface, 0x20 / 0xff));
}

// GitHub's default label colors, plus black and white.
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
  '0e8a16',
  'fbca04',
];

describe('readableLabelText', () => {
  it('keeps a label color that is already readable', () => {
    expect(readableLabelText(rgb('#000000'), LIGHT)).toEqual(rgb('#000000'));
    expect(readableLabelText(rgb('#ffffff'), DARK)).toEqual(rgb('#ffffff'));
  });

  it('lightens a dark label on a dark surface and darkens a pale one on a light surface', () => {
    const onDark = readableLabelText(rgb('#000000'), DARK);
    expect(onDark).not.toEqual(rgb('#000000'));
    expect(contrastRatio(onDark, DARK)).toBeGreaterThan(contrastRatio(rgb('#000000'), DARK));
    const onLight = readableLabelText(rgb('#fbca04'), LIGHT);
    expect(contrastRatio(onLight, LIGHT)).toBeGreaterThan(contrastRatio(rgb('#fbca04'), LIGHT));
  });
});

describe('getPRLabelStyle', () => {
  it.each(GITHUB_LABELS)('gives #%s readable text in light and dark themes', (color) => {
    const style = getPRLabelStyle(color);
    expect(style?.backgroundColor).toBe(`#${color}20`);
    // The header surfaces are near these; allow a little slack for the difference.
    expect(chipContrast(style?.['--pr-label-text'] ?? '', color, LIGHT)).toBeGreaterThan(4.3);
    expect(chipContrast(style?.['--pr-label-text-dark'] ?? '', color, DARK)).toBeGreaterThan(4.3);
  });

  it('leaves colors GitHub would not send unstyled', () => {
    expect(getPRLabelStyle('not-a-color')).toBeUndefined();
    expect(getPRLabelStyle('')).toBeUndefined();
  });
});
