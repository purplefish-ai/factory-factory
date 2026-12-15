import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { COLOR_SCHEME_IDS, type ColorSchemeId } from '@/shared/appearance';
import { contrastRatio, mixOver, parseThemeColor, type Rgb, rgbToHex } from './lib/color-contrast';
import { getStatusToneStyle, STATUS_TONES } from './lib/status-tones';
import {
  readThemeDeclarations,
  resolveThemeVariables,
  type ThemeMode,
} from './testing/theme-palette';

/*
 * Guards the status palette documented in docs/status-colors.md: every status
 * token must stay legible as text (WCAG AA, 4.5:1; AAA, 7:1, for the
 * high-contrast scheme) on page and card backgrounds and on its own tint, in
 * every color scheme and mode.
 */

const CSS = `${readFileSync(join(import.meta.dirname, 'globals.css'), 'utf8')}\n${readFileSync(
  join(import.meta.dirname, 'theme-presets.css'),
  'utf8'
)}`;

const STATUS_TOKENS = [
  'attention',
  'success',
  'warning',
  'destructive',
  'info',
  'merged',
  'working',
] as const;
const MODES: readonly ThemeMode[] = ['light', 'dark'];
const AA = 4.5;
/** Status chips and banners tint their background with 10% of the token. */
const TINT_ALPHA = 0.1;
/** shadcn Button/Badge render destructive at 60% in dark mode. */
const DARK_DESTRUCTIVE_FILL_ALPHA = 0.6;

const CASES = COLOR_SCHEME_IDS.flatMap((scheme) => MODES.map((mode) => [scheme, mode] as const));

function palette(scheme: ColorSchemeId, mode: ThemeMode) {
  const variables = resolveThemeVariables(CSS, scheme, mode);
  return {
    raw: (name: string) => variables.get(`--${name}`),
    color: (name: string): Rgb => {
      const value = variables.get(`--${name}`);
      const parsed = value ? parseThemeColor(value) : null;
      if (parsed?.alpha !== 1) {
        throw new Error(`${scheme}/${mode}: --${name} is not an opaque color (${value})`);
      }
      return parsed.rgb;
    },
  };
}

function textMinimum(scheme: ColorSchemeId): number {
  return scheme === 'high-contrast' ? 7 : AA;
}

describe('status palette', () => {
  it.each(CASES)('%s %s status tokens are legible as text and on tints', (scheme, mode) => {
    const { color } = palette(scheme, mode);
    const background = color('background');
    const card = color('card');
    for (const token of STATUS_TOKENS) {
      const value = color(token);
      const surfaces: Record<string, Rgb> = { background, card };
      for (const [surfaceName, surface] of Object.entries(surfaces)) {
        expect
          .soft(contrastRatio(value, surface), `${token} on ${surfaceName}`)
          .toBeGreaterThanOrEqual(textMinimum(scheme));
        expect
          .soft(contrastRatio(value, mixOver(value, surface, TINT_ALPHA)), `${token} on its tint`)
          .toBeGreaterThanOrEqual(AA);
      }
    }
  });

  it.each(CASES)('%s %s keeps text legible on bright accent tints', (scheme, mode) => {
    const { color } = palette(scheme, mode);
    for (const token of STATUS_TOKENS) {
      const accent = color(`${token}-accent`);
      for (const surface of ['background', 'card']) {
        expect(
          contrastRatio(
            color(token),
            mixOver(accent, color(surface), mode === 'dark' ? 0.1 : 0.15)
          ),
          `${token} on ${surface} accent tint`
        ).toBeGreaterThanOrEqual(AA);
      }
    }
  });

  it.each(CASES)('%s %s keeps StatusCallout text legible on every tone surface', (scheme, mode) => {
    const { color } = palette(scheme, mode);
    for (const tone of STATUS_TONES) {
      const style = getStatusToneStyle(tone);
      // The surface's own fill for this mode, e.g. `bg-warning-accent/15` in
      // light mode and `dark:bg-warning/10` in dark mode.
      const fills = style.surface.split(' ').flatMap((token) => {
        const [, dark, name, alpha] = /^(dark:)?bg-([\w-]+)\/(\d+)$/.exec(token) ?? [];
        return name ? [{ dark: Boolean(dark), token: name, alpha: Number(alpha) }] : [];
      });
      const fill =
        fills.find((candidate) => candidate.dark === (mode === 'dark')) ??
        fills.find((candidate) => !candidate.dark);
      expect(fill, `${tone} surface fill`).toBeDefined();
      if (!fill) {
        continue;
      }
      for (const surface of ['background', 'card']) {
        const tint = mixOver(color(fill.token), color(surface), fill.alpha / 100);
        // All callout text uses the tone color: the foreground is not AA on
        // every tint (Solarized), so callouts never switch to it.
        expect
          .soft(contrastRatio(color(style.token), tint), `${tone} text on ${surface} callout`)
          .toBeGreaterThanOrEqual(AA);
      }
    }
  });

  it.each(CASES)('%s %s keeps the dimmed working sweep at non-text contrast', (scheme, mode) => {
    const { color } = palette(scheme, mode);
    const sweep = /\.working-sweep \{[^}]*?mask-image:([^;]+);/.exec(CSS)?.[1] ?? '';
    const restingAlphas = [...sweep.matchAll(/rgb\(0 0 0 \/ (\d+)%\)/g)].map(
      ([, alpha]) => Number(alpha) / 100
    );
    expect(restingAlphas.length, 'resting mask stops').toBeGreaterThan(0);
    const working = color('working');
    const chipTint = mode === 'dark' ? color('working') : color('working-accent');
    for (const surfaceName of ['background', 'card']) {
      const surface = color(surfaceName);
      // Board chips draw the icon on their tint (`bg-working-accent/15`, `dark:bg-working/10`).
      const chip = mixOver(chipTint, surface, mode === 'dark' ? 0.1 : 0.15);
      for (const [name, under] of [
        [surfaceName, surface],
        [`${surfaceName} chip`, chip],
      ] as const) {
        expect
          .soft(
            contrastRatio(mixOver(working, under, Math.min(...restingAlphas)), under),
            `dimmed working icon on ${name}`
          )
          .toBeGreaterThanOrEqual(3);
      }
    }
  });

  it.each(CASES)('%s %s standalone status dots have non-text contrast', (scheme, mode) => {
    const { color } = palette(scheme, mode);
    for (const tone of STATUS_TONES.filter((tone) => tone !== 'neutral')) {
      const token = getStatusToneStyle(tone).dot.replace('bg-', '');
      for (const surface of ['background', 'card']) {
        expect(
          contrastRatio(color(token), color(surface)),
          `${tone} dot on ${surface}`
        ).toBeGreaterThanOrEqual(3);
      }
    }
  });

  it.each(CASES)('%s %s foregrounds are legible on solid status fills', (scheme, mode) => {
    const { color } = palette(scheme, mode);
    for (const token of STATUS_TOKENS) {
      // Translucent dark destructive fills composite over whichever surface
      // holds them, so check both the page and cards.
      const fills =
        token === 'destructive' && mode === 'dark'
          ? [color('background'), color('card')].map((surface) =>
              mixOver(color(token), surface, DARK_DESTRUCTIVE_FILL_ALPHA)
            )
          : [color(token)];
      for (const fill of fills) {
        expect
          .soft(contrastRatio(color(`${token}-foreground`), fill), `${token}-foreground`)
          .toBeGreaterThanOrEqual(AA);
      }
    }
  });

  it.each(CASES)('%s %s status tokens are distinct from each other', (scheme, mode) => {
    const { color } = palette(scheme, mode);
    // Compare rendered colors so equivalent syntaxes cannot pass as distinct.
    const values = STATUS_TOKENS.map((token) => rgbToHex(color(token)));
    expect(new Set(values).size).toBe(STATUS_TOKENS.length);
  });

  it.each(CASES)('%s %s neutral text remains legible at 80% opacity', (scheme, mode) => {
    const { color } = palette(scheme, mode);
    for (const surface of ['background', 'card', 'muted']) {
      expect
        .soft(
          contrastRatio(mixOver(color('muted-foreground'), color(surface), 0.8), color(surface)),
          `at 80% on ${surface}`
        )
        .toBeGreaterThanOrEqual(AA);
    }
  });

  it.each(MODES)('keeps factory muted selections distinct from the page in %s', (mode) => {
    const { color } = palette('factory', mode);
    // A subtle surface distinction, separate from WCAG's text contrast rule.
    expect(contrastRatio(color('muted'), color('background'))).toBeGreaterThanOrEqual(1.25);
  });

  it.each(MODES)('keeps factory warning and focus rings separate from the brand in %s', (mode) => {
    const { raw } = palette('factory', mode);
    expect(raw('warning')).not.toBe(raw('brand'));
    expect(raw('ring')).not.toBe(raw('brand'));
  });

  it.each(COLOR_SCHEME_IDS.filter((scheme) => scheme !== 'factory'))(
    'gives always-dark %s surfaces (nested .dark) the same palette as dark mode',
    (scheme) => {
      // The dark block also matches `.dark` descendants. A nested `.dark` sits
      // under the light block only through inheritance, so it resolves like
      // dark mode only if the dark block redeclares every light-block token.
      const light = readThemeDeclarations(CSS, `:root[data-color-scheme='${scheme}']`);
      const dark = readThemeDeclarations(CSS, `:root[data-color-scheme='${scheme}'].dark`);
      expect(readThemeDeclarations(CSS, `:root[data-color-scheme='${scheme}'] .dark`)).toEqual(
        dark
      );
      expect([...light.keys()].filter((name) => !dark.has(name))).toEqual([]);
    }
  );

  it.each(COLOR_SCHEME_IDS.filter((scheme) => scheme !== 'factory'))(
    'declares %s status overrides in both modes so light values cannot leak into dark',
    (scheme) => {
      const light = readThemeDeclarations(CSS, `:root[data-color-scheme='${scheme}']`);
      const dark = readThemeDeclarations(CSS, `:root[data-color-scheme='${scheme}'].dark`);
      for (const token of STATUS_TOKENS.flatMap((name) => [name, `${name}-foreground`])) {
        expect(light.has(`--${token}`), `light --${token}`).toBe(true);
        expect(dark.has(`--${token}`), `dark --${token}`).toBe(true);
      }
    }
  );
});
