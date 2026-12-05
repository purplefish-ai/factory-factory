import { encodeQR } from 'qr';

/** Rows of modules, light quiet zone included; `true` is a dark module. */
export type QrModuleMatrix = readonly (readonly boolean[])[];

// Medium error correction and a one-module quiet zone, drawn two module rows
// per line with half-block glyphs on a light background. This reproduces the
// `qrcode` package's small terminal renderer that this module replaced.
const QUIET_ZONE_MODULES = 1;

const LIGHT_BACKGROUND = '\x1b[47m';
const DARK_FOREGROUND = '\x1b[30m';
const LIGHT_FOREGROUND = '\x1b[37m';
const RESET = '\x1b[0m';
const LINE_START = LIGHT_BACKGROUND + DARK_FOREGROUND;

function encodeQrModules(text: string): QrModuleMatrix {
  return encodeQR(text, 'raw', { ecc: 'medium', border: QUIET_ZONE_MODULES });
}

function glyph(top: boolean, bottom: boolean | undefined): string {
  if (bottom === undefined) {
    // The symbol has an odd number of rows; the last line's lower half shows
    // the terminal's own background.
    return `${RESET}${top ? DARK_FOREGROUND : LIGHT_FOREGROUND}▀${LINE_START}`;
  }
  if (top) {
    return bottom ? '█' : '▀';
  }
  return bottom ? '▄' : ' ';
}

export function renderQrModules(modules: QrModuleMatrix): string {
  let output = '';
  for (let y = 0; y < modules.length; y += 2) {
    const top = modules[y] ?? [];
    const bottom = modules[y + 1];
    const cells = top.map((dark, x) => glyph(dark, bottom?.[x])).join('');
    output += `${LINE_START}${cells}${RESET}\n`;
  }
  return `${output}${LINE_START}${RESET}`;
}

export function supportsTerminalQrRendering(
  stream: Pick<NodeJS.WriteStream, 'isTTY'> = process.stdout,
  env: NodeJS.ProcessEnv = process.env
): boolean {
  if (!stream.isTTY) {
    return false;
  }

  const term = (env.TERM || '').toLowerCase();
  return term !== '' && term !== 'dumb';
}

export function tryRenderTerminalQrCode(
  url: string,
  encodeModules: (text: string) => QrModuleMatrix = encodeQrModules
): string | null {
  try {
    const modules = encodeModules(url);
    return modules.length > 0 ? renderQrModules(modules) : null;
  } catch {
    return null;
  }
}
