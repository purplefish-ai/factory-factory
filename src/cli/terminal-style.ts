import { styleText } from 'node:util';

type TextFormat = Parameters<typeof styleText>[0];

/**
 * Styles text for stdout (`console.log`). Colour follows stdout: a TTY,
 * `NO_COLOR` and `FORCE_COLOR`, as Node's `util.styleText` judges them.
 */
export function styleOut(format: TextFormat, text: string): string {
  return styleText(format, text, { stream: process.stdout });
}

/**
 * Styles text for stderr (`console.warn`, `console.error` and
 * `process.stderr.write`), so piping stdout alone does not strip its colour.
 */
export function styleErr(format: TextFormat, text: string): string {
  return styleText(format, text, { stream: process.stderr });
}
