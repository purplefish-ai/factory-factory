import { decodeQR } from 'qr/decode.js';
import { describe, expect, it } from 'vitest';
import {
  renderQrModules,
  supportsTerminalQrRendering,
  tryRenderTerminalQrCode,
} from './terminal-qr';

type Shade = 'dark' | 'light' | 'terminal';

const ESC = '\x1b';
const LINE_START = `${ESC}[47m${ESC}[30m`;
const RESET = `${ESC}[0m`;

type Colours = { foreground: Shade; background: Shade };
type Layer = keyof Colours;

const SGR_COLOURS: Record<string, Partial<Colours>> = {
  '0': { foreground: 'terminal', background: 'terminal' },
  '30': { foreground: 'dark' },
  '37': { foreground: 'light' },
  '40': { background: 'dark' },
  '47': { background: 'light' },
};

// A half block paints one half in the foreground colour and the other in the
// background colour.
const GLYPH_HALVES: Record<string, [top: Layer, bottom: Layer]> = {
  ' ': ['background', 'background'],
  '▀': ['foreground', 'background'],
  '▄': ['background', 'foreground'],
  '█': ['foreground', 'foreground'],
};

function parseLine(line: string): [top: Shade[], bottom: Shade[]] {
  const colours: Colours = { foreground: 'terminal', background: 'terminal' };
  const top: Shade[] = [];
  const bottom: Shade[] = [];
  for (const [index, segment] of line.split(ESC).entries()) {
    const sgr = index === 0 ? null : /^\[(\d+)m/u.exec(segment);
    if (sgr) {
      Object.assign(colours, SGR_COLOURS[sgr[1] ?? '']);
    }
    for (const glyph of segment.slice(sgr?.[0].length ?? 0)) {
      const halves = GLYPH_HALVES[glyph];
      if (!halves) {
        throw new Error(`unexpected glyph ${JSON.stringify(glyph)}`);
      }
      top.push(colours[halves[0]]);
      bottom.push(colours[halves[1]]);
    }
  }
  return [top, bottom];
}

// Reads the rendered text back into one shade per module, the way a terminal
// would draw it.
function parseTerminalModules(output: string): Shade[][] {
  return output
    .split('\n')
    .map(parseLine)
    .filter(([top]) => top.length > 0)
    .flat();
}

function rasterize(
  modules: Shade[][],
  scale = 4
): { width: number; height: number; data: Uint8Array } {
  const width = (modules[0]?.length ?? 0) * scale;
  const height = modules.length * scale;
  const data = new Uint8Array(width * height * 4).fill(255);
  modules.forEach((row, y) => {
    row.forEach((shade, x) => {
      if (shade !== 'dark') {
        return;
      }
      for (let dy = 0; dy < scale; dy++) {
        for (let dx = 0; dx < scale; dx++) {
          const offset = ((y * scale + dy) * width + x * scale + dx) * 4;
          data.fill(0, offset, offset + 3);
        }
      }
    });
  });
  return { width, height, data };
}

// ISO/IEC 18004 format information: 15 bits beside the top-left finder,
// masked with 0x5412 and protected by a (15,5) BCH code. The two leading data
// bits are the error correction level, where 00 means medium (M).
function readErrorCorrectionBits(symbol: boolean[][]): number {
  const positions: [row: number, column: number][] = [
    [0, 8],
    [1, 8],
    [2, 8],
    [3, 8],
    [4, 8],
    [5, 8],
    [7, 8],
    [8, 8],
    [8, 7],
    [8, 5],
    [8, 4],
    [8, 3],
    [8, 2],
    [8, 1],
    [8, 0],
  ];
  const format =
    positions.reduce(
      (bits, [row, column], bit) => bits | (Number(symbol[row]?.[column]) << bit),
      0
    ) ^ 0x54_12;
  let remainder = format;
  for (let bit = 14; bit >= 10; bit--) {
    if (remainder & (1 << bit)) {
      remainder ^= 0b101_0011_0111 << (bit - 10);
    }
  }
  expect(remainder).toBe(0);
  return format >> 13;
}

describe('supportsTerminalQrRendering', () => {
  it('requires an interactive, capable terminal', () => {
    expect(supportsTerminalQrRendering({ isTTY: true }, { TERM: 'xterm-256color' })).toBe(true);
    expect(supportsTerminalQrRendering({ isTTY: false }, { TERM: 'xterm-256color' })).toBe(false);
    expect(supportsTerminalQrRendering({ isTTY: true }, { TERM: 'dumb' })).toBe(false);
    expect(supportsTerminalQrRendering({ isTTY: true }, {})).toBe(false);
  });
});

describe('renderQrModules', () => {
  it('draws two module rows per line with half blocks on a light background', () => {
    const rendered = renderQrModules([
      [false, true, false, true],
      [false, false, true, true],
      [true, false, false, false],
    ]);

    // An odd final row leaves the lower half to the terminal's own background.
    const darkOverTerminal = `${RESET}${ESC}[30m▀${LINE_START}`;
    const lightOverTerminal = `${RESET}${ESC}[37m▀${LINE_START}`;
    expect(rendered).toBe(
      `${LINE_START} ▀▄█${RESET}\n` +
        `${LINE_START}${darkOverTerminal}${lightOverTerminal.repeat(3)}${RESET}\n` +
        `${LINE_START}${RESET}`
    );
  });
});

describe('tryRenderTerminalQrCode', () => {
  const urls = [
    'http://localhost:3000',
    'https://example.trycloudflare.com?token=abc123',
    'https://mac.tail1a2b3c.ts.net:8443/?token=Zx9qT3vLk2mP8wR4sY6uN1bC5dF7gH0j&next=%2Fworkspaces%2Fcmx',
  ];

  it.each(urls)('renders a medium-correction symbol with a light quiet zone for %s', (url) => {
    const rendered = tryRenderTerminalQrCode(url);
    if (rendered === null) {
      throw new Error('expected a QR code');
    }

    const modules = parseTerminalModules(rendered);
    const size = modules[0]?.length ?? 0;
    // Odd module count: version v is 17 + 4v modules, plus one quiet-zone module per side.
    expect((size - 19) % 4).toBe(0);
    expect(modules).toHaveLength(size + 1);
    expect(modules.every((row) => row.length === size)).toBe(true);
    expect(modules.at(-1)?.every((shade) => shade === 'terminal')).toBe(true);
    const symbolRows = modules.slice(0, size);
    const ring = [
      ...(symbolRows[0] ?? []),
      ...(symbolRows[size - 1] ?? []),
      ...symbolRows.map((row) => row[0]),
      ...symbolRows.map((row) => row[size - 1]),
    ];
    expect(ring.every((shade) => shade === 'light')).toBe(true);

    const symbol = symbolRows.slice(1, -1).map((row) => row.slice(1, -1).map((s) => s === 'dark'));
    expect(readErrorCorrectionBits(symbol)).toBe(0b00);

    // The decoder needs a wider quiet zone than the terminal needs.
    const padded = [
      ...Array.from({ length: 3 }, () => Array<Shade>(size + 6).fill('light')),
      ...symbolRows.map((row) => [
        ...Array<Shade>(3).fill('light'),
        ...row,
        ...Array<Shade>(3).fill('light'),
      ]),
      ...Array.from({ length: 3 }, () => Array<Shade>(size + 6).fill('light')),
    ];
    expect(decodeQR(rasterize(padded))).toBe(url);
  });

  it('returns null when encoding fails', () => {
    expect(
      tryRenderTerminalQrCode('https://example.com', () => {
        throw new Error('capacity overflow');
      })
    ).toBeNull();
  });

  it('returns null for an empty symbol', () => {
    expect(tryRenderTerminalQrCode('https://example.com', () => [])).toBeNull();
  });
});
