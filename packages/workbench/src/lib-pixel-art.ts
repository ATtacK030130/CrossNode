/**
 * Building blocks for the pixel-art banners. Everything is drawn on a logical canvas where one unit is one art
 * pixel; the host then scales that canvas up by a whole number of device pixels, so no edge is ever blurred.
 */

export interface PixelGrid {
  /** Device pixels per art pixel. */
  scale: number;
  cols: number;
  rows: number;
  /** Size of the backing store in device pixels. */
  width: number;
  height: number;
  /** Where the grid starts inside the backing store; spare width is split evenly on both sides. */
  offsetX: number;
  offsetY: number;
}

/**
 * Fits a grid of art pixels that is exactly `rows` tall into a CSS box of the given width. An art pixel is about
 * `artCss` CSS px, rounded to whole device pixels so that every one of them is exactly the same size; the box's
 * CSS height is then `height / dpr`, within a few percent of `rows * artCss`.
 */
export function fitGrid(cssWidth: number, rows: number, dpr: number, artCss = 3): PixelGrid {
  const ratio = dpr > 0 ? dpr : 1;
  const width = Math.max(1, Math.round(cssWidth * ratio));
  const scale = Math.max(1, Math.round(artCss * ratio));
  const cols = Math.max(1, Math.floor(width / scale));
  return {
    scale,
    cols,
    rows,
    width,
    height: rows * scale,
    offsetX: Math.floor((width - cols * scale) / 2),
    offsetY: 0,
  };
}

const channel = (hex: string, index: number) => parseInt(hex.slice(1 + index * 2, 3 + index * 2), 16);

/** Blends two '#rrggbb' colours; `k` is how far to go from `a` towards `b`. */
export function mixHex(a: string, b: string, k: number): string {
  const f = Math.min(1, Math.max(0, k));
  let out = '#';
  for (let i = 0; i < 3; i++) {
    const from = channel(a, i);
    out += Math.round(from + (channel(b, i) - from) * f).toString(16).padStart(2, '0');
  }
  return out;
}

/** A repeatable pseudo-random number in [0, 1) for the integer `n`. */
export function hash01(n: number): number {
  const x = Math.sin(n * 127.1 + 311.7) * 43758.5453;
  return x - Math.floor(x);
}

/** The classic 5x7 capital-letter font; each glyph is seven rows of five columns. */
export const FONT_5X7: Readonly<Record<string, readonly string[]>> = {
  ' ': ['.....', '.....', '.....', '.....', '.....', '.....', '.....'],
  '.': ['.....', '.....', '.....', '.....', '.....', '.##..', '.##..'],
  ':': ['.....', '.##..', '.##..', '.....', '.##..', '.##..', '.....'],
  '-': ['.....', '.....', '.....', '#####', '.....', '.....', '.....'],
  '0': ['.###.', '#...#', '#..##', '#.#.#', '##..#', '#...#', '.###.'],
  '1': ['..#..', '.##..', '..#..', '..#..', '..#..', '..#..', '.###.'],
  '2': ['.###.', '#...#', '....#', '...#.', '..#..', '.#...', '#####'],
  '3': ['####.', '....#', '....#', '.###.', '....#', '....#', '####.'],
  '4': ['...#.', '..##.', '.#.#.', '#..#.', '#####', '...#.', '...#.'],
  '5': ['#####', '#....', '####.', '....#', '....#', '#...#', '.###.'],
  '6': ['.###.', '#....', '#....', '####.', '#...#', '#...#', '.###.'],
  '7': ['#####', '....#', '...#.', '..#..', '.#...', '.#...', '.#...'],
  '8': ['.###.', '#...#', '#...#', '.###.', '#...#', '#...#', '.###.'],
  '9': ['.###.', '#...#', '#...#', '.####', '....#', '....#', '.###.'],
  A: ['.###.', '#...#', '#...#', '#####', '#...#', '#...#', '#...#'],
  B: ['####.', '#...#', '#...#', '####.', '#...#', '#...#', '####.'],
  C: ['.###.', '#...#', '#....', '#....', '#....', '#...#', '.###.'],
  D: ['####.', '#...#', '#...#', '#...#', '#...#', '#...#', '####.'],
  E: ['#####', '#....', '#....', '####.', '#....', '#....', '#####'],
  F: ['#####', '#....', '#....', '####.', '#....', '#....', '#....'],
  G: ['.###.', '#...#', '#....', '#.###', '#...#', '#...#', '.###.'],
  H: ['#...#', '#...#', '#...#', '#####', '#...#', '#...#', '#...#'],
  I: ['.###.', '..#..', '..#..', '..#..', '..#..', '..#..', '.###.'],
  J: ['..###', '...#.', '...#.', '...#.', '...#.', '#..#.', '.##..'],
  K: ['#...#', '#..#.', '#.#..', '##...', '#.#..', '#..#.', '#...#'],
  L: ['#....', '#....', '#....', '#....', '#....', '#....', '#####'],
  M: ['#...#', '##.##', '#.#.#', '#.#.#', '#...#', '#...#', '#...#'],
  N: ['#...#', '##..#', '#.#.#', '#..##', '#...#', '#...#', '#...#'],
  O: ['.###.', '#...#', '#...#', '#...#', '#...#', '#...#', '.###.'],
  P: ['####.', '#...#', '#...#', '####.', '#....', '#....', '#....'],
  Q: ['.###.', '#...#', '#...#', '#...#', '#.#.#', '#..#.', '.##.#'],
  R: ['####.', '#...#', '#...#', '####.', '#.#..', '#..#.', '#...#'],
  S: ['.####', '#....', '#....', '.###.', '....#', '....#', '####.'],
  T: ['#####', '..#..', '..#..', '..#..', '..#..', '..#..', '..#..'],
  U: ['#...#', '#...#', '#...#', '#...#', '#...#', '#...#', '.###.'],
  V: ['#...#', '#...#', '#...#', '#...#', '#...#', '.#.#.', '..#..'],
  W: ['#...#', '#...#', '#...#', '#.#.#', '#.#.#', '##.##', '#...#'],
  X: ['#...#', '#...#', '.#.#.', '..#..', '.#.#.', '#...#', '#...#'],
  Y: ['#...#', '#...#', '.#.#.', '..#..', '..#..', '..#..', '..#..'],
  Z: ['#####', '....#', '...#.', '..#..', '.#...', '#....', '#####'],
};

/** A 3x5 font for labels that live on a screen only a few pixels tall. */
export const FONT_3X5: Readonly<Record<string, readonly string[]>> = {
  ' ': ['...', '...', '...', '...', '...'],
  '0': ['###', '#.#', '#.#', '#.#', '###'],
  '1': ['.#.', '##.', '.#.', '.#.', '###'],
  '2': ['###', '..#', '###', '#..', '###'],
  '3': ['###', '..#', '###', '..#', '###'],
  '4': ['#.#', '#.#', '###', '..#', '..#'],
  '5': ['###', '#..', '###', '..#', '###'],
  '6': ['###', '#..', '###', '#.#', '###'],
  '7': ['###', '..#', '.#.', '.#.', '.#.'],
  '8': ['###', '#.#', '###', '#.#', '###'],
  '9': ['###', '#.#', '###', '..#', '###'],
  I: ['###', '.#.', '.#.', '.#.', '###'],
  P: ['###', '#.#', '###', '#..', '#..'],
  Z: ['###', '..#', '.#.', '#..', '###'],
};

export type PixelFont = 'tall' | 'small';

export interface TextOptions {
  font?: PixelFont;
  /** Colour of a one-pixel drop shadow below and to the right. */
  shadow?: string;
}

const fontOf = (font: PixelFont) => (font === 'small' ? FONT_3X5 : FONT_5X7);

/** Width in art pixels of `text`, with one blank column between letters. */
export function textWidth(text: string, font: PixelFont = 'tall'): number {
  const table = fontOf(font);
  let width = 0;
  for (const ch of text) {
    const glyph = table[ch];
    if (glyph) width += glyph[0].length + 1;
  }
  return Math.max(0, width - 1);
}

/** A thin wrapper over a canvas context that only ever writes whole art pixels. */
export class Pix {
  readonly ctx: CanvasRenderingContext2D;

  constructor(ctx: CanvasRenderingContext2D) {
    this.ctx = ctx;
  }

  rect(x: number, y: number, w: number, h: number, color: string): void {
    if (w <= 0 || h <= 0) return;
    this.ctx.fillStyle = color;
    this.ctx.fillRect(Math.round(x), Math.round(y), Math.round(w), Math.round(h));
  }

  dot(x: number, y: number, color: string): void {
    this.rect(x, y, 1, 1, color);
  }

  clear(x: number, y: number, w: number, h: number): void {
    this.ctx.clearRect(Math.round(x), Math.round(y), Math.round(w), Math.round(h));
  }

  /** A rectangle without its four corner pixels. */
  blob(x: number, y: number, w: number, h: number, color: string): void {
    if (w < 3 || h < 3) {
      this.rect(x, y, w, h, color);
      return;
    }
    this.rect(x + 1, y, w - 2, h, color);
    this.rect(x, y + 1, w, h - 2, color);
  }

  /** Checkerboard dither: every second art pixel of the area. */
  dither(x: number, y: number, w: number, h: number, color: string, phase = 0): void {
    this.ctx.fillStyle = color;
    const x0 = Math.round(x);
    const y0 = Math.round(y);
    for (let j = 0; j < h; j++) {
      for (let i = (j + phase) & 1; i < w; i += 2) this.ctx.fillRect(x0 + i, y0 + j, 1, 1);
    }
  }

  /** Draws ASCII art; any character the palette does not know (such as '.') stays transparent. */
  sprite(
    rows: readonly string[],
    palette: Readonly<Record<string, string>>,
    x: number,
    y: number,
    flip = false,
  ): void {
    const x0 = Math.round(x);
    const y0 = Math.round(y);
    for (let j = 0; j < rows.length; j++) {
      const row = rows[j];
      for (let i = 0; i < row.length; i++) {
        const color = palette[row[flip ? row.length - 1 - i : i]];
        if (!color) continue;
        this.ctx.fillStyle = color;
        this.ctx.fillRect(x0 + i, y0 + j, 1, 1);
      }
    }
  }

  /** Writes text with a bitmap font and returns its width in art pixels. */
  text(text: string, x: number, y: number, color: string, options: TextOptions = {}): number {
    const font = options.font ?? 'tall';
    const table = fontOf(font);
    const paint = (ox: number, oy: number, ink: string) => {
      let cursor = 0;
      for (const ch of text) {
        const glyph = table[ch];
        if (!glyph) continue;
        this.sprite(glyph, { '#': ink }, x + ox + cursor, y + oy);
        cursor += glyph[0].length + 1;
      }
    };
    if (options.shadow) paint(1, 1, options.shadow);
    paint(0, 0, color);
    return textWidth(text, font);
  }
}
