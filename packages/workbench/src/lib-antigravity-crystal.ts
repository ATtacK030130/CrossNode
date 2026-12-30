import { TAU, bump, clamp, easeIn, easeInOut, easeOut, mix, seg } from './lib-motion.ts';
import type { LiveState } from './lib-live-row.ts';

/**
 * Antigravity's working mark: a hollow pixel crystal on a 30 x 30 field. The gem itself is never redrawn:
 * every state is made of its own pixels, moved or split, and whatever has to be added is cut from the same
 * stone - the same palette, pixel size and bevel (dark outer edge, full colour, pale facet, white inner rim).
 * Light does the talking: an ice-blue core, a slanted sheen, cross-shaped twinkles.
 *
 * This file is shapes and motion only; ui-antigravity-crystal.tsx draws it.
 */
export type CrystalState = LiveState | 'gone';
export type Rgb = readonly [number, number, number];
type Point = readonly [number, number];
type Cell = { x: number; y: number; c: Rgb };
/** A loose pixel: how strongly it is lit, and its opacity. */
export type Grain = Cell & { lit?: number; al?: number };
/** A pixel of the packed stone; a higher z lies on top. */
export type Packed = Grain & { z?: number };
/** A pool of light: centre, radius, strength. */
export type Pool = readonly [x: number, y: number, radius: number, strength: number];
/** A cross of light; `strong` gives it a firmer edge on a light background. */
export type Star = readonly [x: number, y: number, size: number, strong?: boolean];
type Mote = { x: number; y: number; vx: number; vy: number; age: number; life: number; c: Rgb };
/** Where a shard is, relative to its place in the shape. */
type Place = { ox: number; oy: number; a: number; s: number; al: number };
type ShardCell = { dx: number; dy: number; c: Rgb };
type Shard = { key: string; cx: number; cy: number; cells: ShardCell[] };
export type Slot = { key: string | null; cx: number; cy: number; a: number; s: number; al: number; cells: ShardCell[]; hot: number };
type Pose = {
  at: (shard: number) => Place;
  /** How much light falls on a pixel. */
  lit: (x: number, y: number, shard: number) => number;
  core?: Pool[];
  glow?: Pool[];
  stars?: Star[];
  bloom?: number;
  extra?: Grain[];
  /** The page behind the lens, and how far the lens has moved. */
  text?: { grains: Grain[]; dx: number; dy: number };
  /** Where each pixel of the gem is while the stone is packed. */
  warp?: (home: Cell) => Packed;
  /** Sparks per second, where they start, and their colours. */
  spark?: readonly [rate: number, x: number, y: number, colours: string] | null;
};

const linear = (x: number) => x;
/** Close to cubic-bezier(0.22, 1, 0.36, 1). */
const snap = (x: number) => 1 - (1 - x) ** 4;
/** A straight rise from a to m and fall to b. */
const peak = (t: number, a: number, m: number, b: number) => (t <= a || t >= b ? 0 : t < m ? (t - a) / (m - a) : 1 - (t - m) / (b - m));
const bell = (x: number, width: number) => Math.exp(-((x / width) ** 2));

/* ---------- The stone ---------- */
const PALETTE: Record<string, Rgb> = {
  W: [255, 255, 255], I: [232, 247, 255], Q: [112, 240, 255],
  Y: [255, 242, 122], G: [247, 188, 30], A: [184, 114, 12],
  M: [117, 247, 184], E: [20, 204, 116], T: [6, 125, 76],
  S: [92, 184, 255], B: [39, 120, 245], N: [21, 64, 158],
  P: [255, 158, 168], R: [252, 75, 82], K: [158, 31, 53],
  L: [210, 189, 255], V: [132, 102, 255], U: [69, 43, 158],
};
const GRID = [
  '..........A........',
  '.........AYK.......',
  '........TGYRK......',
  '.......TMWWRPK.....',
  '......TMEWIRPPK....',
  '.....TMEW.IIRRK....',
  '....TMEQ...ILRPK...',
  '...TMEW.....IVRRK..',
  '..TNSQ.......LVVRK.',
  '..NSSW.......LVVUK.',
  '..NNBW.......LVVU..',
  '...NSBW.....IVVU...',
  '...NNSQ....ILVU....',
  '....NSBW..ILVU.....',
  '.....NBBQILVU......',
  '.....NNBWVVU.......',
  '......NNQVU........',
  '.......NBU.........',
  '........U..........',
];
/** Shadow to highlight of each hue. */
const RAMP = { gold: 'AGYW', green: 'TEMQ', blue: 'NBSQ', violet: 'UVLI', red: 'KRPI' };
type Hue = keyof typeof RAMP;
const tone = (hue: Hue, step: number) => PALETTE[RAMP[hue][clamp(step, 0, 3)]];
/** The hue the gem has in this direction from its middle. */
function hueAt(dx: number, dy: number): Hue {
  const turn = (Math.atan2(dx, -dy) / TAU + 1) % 1;
  return turn < 0.04 || turn > 0.96 ? 'gold' : turn < 0.27 ? 'red' : turn < 0.5 ? 'violet' : turn < 0.77 ? 'blue' : 'green';
}

const cells = (rows: string[], x0: number, y0: number): Cell[] =>
  rows.flatMap((row, r) => [...row].flatMap((ch, c) => (PALETTE[ch] ? [{ x: x0 + c, y: y0 + r, c: PALETTE[ch] }] : [])));
function field(make: (px: number, py: number, x: number, y: number) => Rgb | null): Cell[] {
  const out: Cell[] = [];
  for (let y = 0; y < 30; y++) for (let x = 0; x < 30; x++) {
    const c = make(x + 0.5, y + 0.5, x, y);
    if (c) out.push({ x, y, c });
  }
  return out;
}

const GEM = cells(GRID, 5, 6);
const isLeft = (p: Cell) => p.x - 5 <= (p.y - 6 < 9 ? 9 : 8);
/** The opening in the middle of the gem. */
export const HOLLOW: Point[] = GRID.flatMap((row, r) => {
  const start = row.search(/[^.]\.+[^.]/), out: Point[] = [];
  if (start >= 0) for (let c = start + 1; row[c] === '.'; c++) out.push([5 + c, 6 + r]);
  return out;
});
/** The cursor bar of the prompt, in the greens and blues of the half it is made from. */
const BAR = cells(['.QMQWWIQQSS.', 'TMMMQQSSSSBN', 'TEEEMSBBBBBN', '.TTTTNNNNNN.'], 15, 20);
/** A slim crystal that stands between the two halves. */
const CARET = cells(['.Q.', 'SWP', 'SWL', 'SIL', 'BWL', 'BWV', 'BIV', 'BWV', 'NSV', 'NSU', '.N.'], 14, 10);
/** The golden grip of the lens: an ice collar, then gold, lit from the lens. */
const GRIP = cells([
  '.QL.....',
  'SIL.....',
  'BSYG....',
  '..AYG...',
  '...AYG..',
  '....AGG.',
  '.....AGG',
  '......AAK',
  '.......A.',
], 16, 16);
const CORE = cells([
  '.....A.....',
  '....AYK....',
  '...TGYRK...',
  '..TMWWPRK..',
  '.TEMW.IPRK.',
  'NBSW...ILVU',
  '.NBSW.ILVU.',
  '..NBSWLVU..',
  '...NBQVU...',
  '....NBU....',
  '.....U.....',
], 10, 9);

/** A tilted ring around the small gem, cut like the gem: dark outside, pale inside. */
const RING = { a: 14.2, b: 5.4, cos: Math.cos(-0.38), sin: Math.sin(-0.38) };
function orbit(angle: number): Point {
  const u = RING.a * Math.cos(angle), v = RING.b * Math.sin(angle);
  return [15 + u * RING.cos - v * RING.sin, 14.5 + u * RING.sin + v * RING.cos];
}
function inOrbit(x: number, y: number): Point {
  const dx = x - 15, dy = y - 14.5;
  return [dx * RING.cos + dy * RING.sin, dy * RING.cos - dx * RING.sin];
}
const spot = (x: number, y: number) => x + ',' + y;
const spots = (list: Cell[]) => new Set(list.map((p) => spot(p.x, p.y)));
const touches = (set: Set<string>, x: number, y: number) =>
  [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]].some(([a, b]) => set.has(spot(x + a, y + b)));
const CORE_AT = new Set([...spots(CORE), '15,13', '14,14', '15,14', '16,14', '15,15']);
const HOOP = field((px, py, x, y) => {
  const [u, v] = inOrbit(px, py), q = Math.hypot(u / RING.a, v / RING.b) || 0.01, back = v < 0;
  const d = (q - 1) / (Math.hypot(u / RING.a ** 2, v / RING.b ** 2) / q);
  if (Math.abs(d) > (back ? 0.8 : 1.15) || (back && touches(CORE_AT, x, y))) return null;
  return back ? PALETTE[u < -3 ? 'B' : u < 5 ? 'N' : 'U'] : tone(u < 1 ? 'blue' : 'violet', d > 0.35 ? 0 : d > -0.4 ? 1 : 2);
});
const HOOP_AT = spots(HOOP);
const FRONT_AT = spots(HOOP.filter((p) => inOrbit(p.x + 0.5, p.y + 0.5)[1] > 0));
/** The small gem, with a hairline of air where the ring crosses it. */
const HELD = CORE.filter((p) => !touches(FRONT_AT, p.x, p.y));

/** The gem drawn out into a nib: straight facets, a long point and a short shoulder, held in gold. */
const WIDTH: Point[] = [[0, 0.75], [11.2, 5.1], [15.4, 2.5], [21.4, 2.5]];
function nibWidth(s: number): number {
  if (s < 0) return -1;
  for (let i = 1; i < WIDTH.length; i++) {
    const [a, p] = WIDTH[i - 1], [b, q] = WIDTH[i];
    if (s <= b) return mix(p, q, (s - a) / (b - a));
  }
  return -1;
}
/** Distance from the tip of the nib, and to the side of its axis. */
const alongNib = (x: number, y: number): Point => [(x - 4 - (y - 25)) * Math.SQRT1_2, (x - 4 + (y - 25)) * Math.SQRT1_2];
const NIB = field((px, py) => {
  const [s, o] = alongNib(px, py), rim = nibWidth(s) - Math.abs(o);
  if (rim < 0 || (s < 15.4 && Math.abs(o) < Math.min((s - 7.2) * 0.55, (13.6 - s) * 0.8))) return null;
  if (s > 16.8) return PALETTE[o < -1.4 ? 'G' : o < 0 ? 'Y' : o < 1 ? 'G' : 'A'];
  if (s > 15.4) return PALETTE[o < -0.6 ? 'W' : o < 0.9 ? 'I' : 'L'];
  return tone(o < 0 ? (s < 7.5 ? 'blue' : 'green') : s < 8.5 ? 'violet' : 'red', rim < 1 ? 0 : rim < 2.2 ? 1 : rim < 3 ? 2 : 3);
});

/* ---------- Shards: the same number of them, whatever the shape ---------- */
/** Hands every pixel to its nearest seed, with a little jitter so the breaks are irregular. */
function gather(list: Cell[], seeds: Cell[], x0 = 0, y0 = 0): Cell[][] {
  const out: Cell[][] = seeds.map(() => []);
  for (const p of list) {
    let best = 0, near = Infinity;
    seeds.forEach((seed, i) => {
      const d = Math.hypot(p.x - seed.x, p.y - seed.y) + ((((p.y - y0) * 19 + (p.x - x0) * 13 + i * 7) % 5) - 2) * 0.2;
      if (d < near) {
        near = d;
        best = i;
      }
    });
    out[best].push(p);
  }
  return out;
}
function split(list: Cell[], count: number, key = (p: Cell) => p.y * 40 + p.x): Cell[][] {
  const sorted = [...list].sort((a, b) => key(a) - key(b));
  const out = gather(list, Array.from({ length: count }, (_, i) => sorted[Math.floor((i + 0.5) * list.length / count)]));
  for (const hole of out) if (!hole.length) {
    const big = out.reduce((a, b) => (b.length > a.length ? b : a));
    hole.push(...big.splice(big.length >> 1));
  }
  return out;
}
/** A shard: its middle, and its pixels around it. */
function shard(list: Cell[], key = ''): Shard {
  const cx = list.reduce((n, p) => n + p.x + 0.5, 0) / list.length, cy = list.reduce((n, p) => n + p.y + 0.5, 0) / list.length;
  return { key, cx, cy, cells: list.map((p) => ({ dx: p.x + 0.5 - cx, dy: p.y + 0.5 - cy, c: p.c })) };
}
/** The order of reassembly: from the foot up, the golden tip last. */
const fromFoot = (a: Shard, b: Shard) => (b.cy - a.cy) * 1.6 + (a.cx - b.cx) * 0.25;

const PIECES = 18;
/** The gem breaks into eighteen; those across the middle are cut once more, so that it can also open into two halves. */
const GEMS = (() => {
  const step = Math.floor(GEM.length / PIECES);
  const seeds = Array.from({ length: PIECES }, (_, i) => GEM[Math.min(GEM.length - 1, Math.floor(i * step + ((i * 3) % 4)))]);
  return gather(GEM, seeds, 5, 6).filter((list) => list.length).map((list) => ({ list, whole: shard(list) }))
    .sort((a, b) => fromFoot(a.whole, b.whole))
    .flatMap(({ list, whole }, seq) => [list.filter(isLeft), list.filter((p) => !isLeft(p))]
      .flatMap((half, side) => (half.length ? [{ ...shard(half), seq, side, px: whole.cx, py: whole.cy }] : [])))
    .sort((a, b) => a.side - b.side || a.seq - b.seq)
    .map((gem, i) => ({ ...gem, key: 'gem' + i }));
})();
/** The first HALF shards are the left half of the gem. */
const HALF = GEMS.filter((gem) => !gem.side).length;
const COUNT = GEMS.length;
const PHI = GEMS.map((gem) => Math.atan2(gem.cy - 15, gem.cx - 15));

/** Gives each shard of a new shape to the closest shard of the gem, so the colours travel as little as possible. */
function match(list: Shard[], name: string): Shard[] {
  const free = new Set(list.keys());
  return GEMS.map((gem, i) => {
    let best = 0, near = Infinity;
    for (const j of free) {
      const d = Math.hypot(list[j].cx - gem.cx, list[j].cy - gem.cy);
      if (d < near) {
        near = d;
        best = j;
      }
    }
    free.delete(best);
    return { ...list[best], key: name + i };
  });
}

type Sprite = {
  shards: Shard[];
  /** Where each shard stands in this shape. */
  off: (shard: number) => Point;
  /** The middle of the shape, where its light starts. */
  focus: Point;
  /** When each shard arrives, first to last. */
  rank: number[];
};
function sprite(shards: Shard[], focus: Point = [15, 15], off: Sprite['off'] = () => [0, 0]): Sprite {
  const rank: number[] = [];
  [...shards.keys()].sort((a, b) => fromFoot(shards[a], shards[b])).forEach((shardIndex, order) => { rank[shardIndex] = order; });
  return { shards, off, focus, rank };
}
const WHOLE = sprite(GEMS);
const BARS = split(BAR, HALF, (p) => p.x * 40 + p.y).map((list) => shard(list)).sort((a, b) => a.cx - b.cx).map((bar, i) => ({ ...bar, key: 'bar' + i }));
const isUpper = (p: Cell) => alongNib(p.x + 0.5, p.y + 0.5)[1] < 0;
const SPRITES: Record<CrystalState, Sprite> = {
  think: WHOLE, reply: WHOLE, wait: WHOLE, pack: WHOLE, gone: WHOLE,
  read: sprite(GEMS, [12, 13], () => [-3, -2]),
  edit: sprite(GEMS, [15, 15], (i) => [i < HALF ? -3 : 3, 0]),
  run: sprite([...BARS, ...GEMS.slice(HALF)], [9, 14], (i) => [i < HALF ? 0 : -9, 0]),
  search: sprite(match([...split(HELD, 7), ...split(HOOP, COUNT - 7, (p) => Math.atan2(p.y - 14, p.x - 14.5))].map((list) => shard(list)), 'orbit'), [15, 14.5]),
  compose: sprite([...split(NIB.filter(isUpper), HALF), ...split(NIB.filter((p) => !isUpper(p)), COUNT - HALF)].map((list, i) => shard(list, 'nib' + i)), [10.8, 18.2]),
};

/** How the shards scatter, by order of reassembly: first throw, drift, both turns in degrees, and size. */
const SCATTER = ([
  [6.8, -2.9, 7.9, -4.1, 118, 146, 0.8],
  [-7.9, 3.4, -8.8, 2.1, -142, -170, 0.74],
  [-1.8, -4.9, -2.9, -6.2, 156, 184, 0.86],
  [7.4, 5.6, 8.5, 6.4, -84, -108, 0.72],
  [-5.6, -7.2, -6.7, -8.3, 96, 124, 0.82],
  [2.9, 6.8, 3.8, 7.9, -158, -186, 0.84],
  [-8.4, -1.6, -9.3, -2.6, 74, 98, 0.7],
  [4.1, -7.4, 5, -8.6, -112, -138, 0.78],
  [-3.2, 2.1, -4.3, 3.2, 132, 162, 0.9],
  [8.2, 0.9, 9.1, -0.4, -128, -154, 0.74],
  [-6.2, 6.7, -7.3, 7.8, 148, 174, 0.78],
  [1.9, -2.3, 2.9, -3.5, -92, -118, 0.92],
  [7.9, -5.8, 8.8, -7, 104, 130, 0.76],
  [-7.4, -5.1, -8.5, -6.3, -136, -164, 0.8],
  [-4.4, 7.5, -5.3, 8.5, 88, 112, 0.76],
  [5.2, 3.3, 6.3, 4.4, -166, -194, 0.86],
  [-2.7, -8.1, -3.8, -9, 122, 148, 0.82],
  [1.4, -8.4, -0.5, -9.2, -66, -90, 0.88],
] as const).map(([dx, dy, dx2, dy2, rot, rot2, size]) => ({ dx, dy, dx2, dy2, rot: rot * TAU / 360, rot2: rot2 * TAU / 360, size }));
/** Dust between the shards: start, throw, drift, colour. */
const DUST = [
  [11, 9, -5.2, -4.6, -6.1, -5.4, 'Y'],
  [19, 9, 5.4, -4, 6.3, -4.9, 'P'],
  [9, 16, -5.8, 1.4, -6.5, 0.7, 'M'],
  [21, 16, 5.6, 1.8, 6.4, 1.1, 'L'],
  [12, 21, -4, 5, -4.6, 5.7, 'S'],
  [18, 21, 4.2, 4.8, 4.9, 5.5, 'W'],
  [15, 7, 0.4, -6, -0.3, -6.8, 'W'],
  [15, 23, -0.4, 5.8, 0.3, 6.5, 'Q'],
] as const;

/* ---------- Light ---------- */
/** Facets catch a light that walks round the stone, one shard at a time. */
const glint = (t: number, i: number, much = 0.5) => much * Math.max(0, Math.cos(PHI[i] - t * 1.5)) ** 10;
/** The slanted band that wipes over the stone. */
export function sheen(p: number, x: number, y: number, cx = 15): number {
  if (p <= 0 || p >= 1) return 0;
  const middle = cx - 1 + mix(-20, 20, p) - (y - 15) * 0.25;
  return 0.92 * Math.max(0, 1 - Math.abs(x - middle) / 3.2) * Math.min(1, Math.sin(Math.PI * p) * 2.2);
}
type Flash = { core: Pool[]; glow: Pool[]; stars: Star[]; sheen: number; bloom: number };
/** The flash of a crystal that has just locked: core, glow, sheen, bloom and two twinkles, `w` seconds after the last shard. */
function flash(w: number, [x, y]: Point, much = 1): Flash {
  const radius = 6.8 * (w < 0.186 ? mix(0.35, 1.16, w / 0.186) : mix(1.16, 1.56, (w - 0.186) / 0.37));
  return {
    core: [[x, y, radius, 0.94 * much * peak(w, 0, 0.186, 0.56)]],
    glow: [[x, y, 10.5, 0.6 * much * peak(w, 0, 0.217, 0.62)]],
    stars: [[x + 0.6, y - 9.6, 1.22 * much * peak(w, 0.03, 0.217, 0.56)], [x - 5.8, y + 5.8, 0.85 * much * peak(w, 0.186, 0.372, 0.68)]],
    sheen: clamp((w - 0.03) / 0.43),
    bloom: 1 + 0.07 * much * Math.sin(Math.PI * clamp(w / 0.5)),
  };
}

/* ---------- What each state does ---------- */
const place = (ox = 0, oy = 0, more?: Partial<Place>): Place => ({ ox, oy, a: 0, s: 1, al: 1, ...more });
const still = () => place();
/** Seconds the crystal rests before it breaks. */
const REST = 2.8;
/** One break and reassembly. */
const CYCLE = 3.1;
/** Word lengths on the page being read. */
const PAGE = [[3, 4, 2, 5], [5, 2, 4, 3], [2, 6, 3, 3], [4, 3, 5, 2]];
const KEYS = [0.12, 0.4, 0.82, 1.06, 1.5];
const INK: Hue[] = ['green', 'green', 'blue', 'blue', 'violet', 'violet', 'red', 'red', 'gold', 'gold'];

/* ---------- Packing: the same pixels in less room ---------- */
const blend = (a: Rgb, b: Rgb, k: number): Rgb => [mix(a[0], b[0], k), mix(a[1], b[1], k), mix(a[2], b[2], k)];
/** Sand. The upper half trickles down and fills the hollow of the lower half; `n` is the order of falling. */
const BRIM = 14;
const HEAPED = (() => {
  const rows: number[][] = [], ys: number[] = [];
  for (let y = 19; y >= 10; y--) {
    const half = 6 - 2 * (BRIM - 1 - y);
    rows.push(y >= BRIM ? HOLLOW.filter(([, hy]) => hy === y).map(([x]) => x) : Array.from({ length: 30 }, (_, x) => x).filter((x) => Math.abs(x + 0.5 - 15) < half));
    ys.push(y);
  }
  const loose = GEM.filter((p) => p.y < BRIM).sort((a, b) => b.y - a.y || Math.abs(a.x - 15) - Math.abs(b.x - 15));
  const out = new Map<string, { x: number; y: number; n: number }>();
  let n = 0;
  rows.forEach((row, r) => {
    const batch = loose.splice(0, row.length).sort((a, b) => a.x - b.x), skip = (row.length - batch.length) >> 1;
    const first = n;
    batch.forEach((p, i) => out.set(spot(p.x, p.y), { x: row[i + skip], y: ys[r], n: first + ((i * 5) % batch.length) }));
    n += batch.length;
  });
  return out;
})();
/** In the heap the pale inner rim takes on colour, or it would look like holes. */
const FILLED = new Map(GEM.map((p) => {
  const { x, y } = HEAPED.get(spot(p.x, p.y)) ?? p;
  return [spot(p.x, p.y), Math.min(...p.c) < 150 ? p.c : tone(hueAt(x + 0.5 - 15, y + 0.5 - 15.5), 1 + (x + y) % 2)];
}));
/** The way back up: the heap is used from its top, the walls grow from their foot. `n` is the order of climbing. */
const CLIMB = (() => {
  const rows = new Map<number, { x: number; y: number }[]>(), out = new Map<string, { x: number; y: number; n: number }>(), ebb = new Map<number, number>();
  for (const { x, y } of HEAPED.values()) rows.set(y, [...(rows.get(y) ?? []), { x, y }]);
  const homes = GEM.filter((p) => p.y < BRIM).sort((a, b) => b.y - a.y || Math.abs(b.x - 15) - Math.abs(a.x - 15));
  let n = 0;
  for (const y of [...rows.keys()].sort((a, b) => a - b)) {
    const row = rows.get(y)!.sort((a, b) => a.x - b.x), batch = homes.splice(0, row.length).sort((a, b) => a.x - b.x), first = n;
    batch.forEach((p, i) => out.set(spot(p.x, p.y), { ...row[i], n: first + 2 * Math.min(i, batch.length - 1 - i) }));
    ebb.set(y, first);
    n += batch.length;
  }
  return { from: out, ebb };
})();
const PALE = new Set([...'WIQYMSPL'].map((name) => PALETTE[name]));
/** The heap once the light has passed: a cut stone with a flat table, on exactly the pixels of the heap. */
const CUT = new Map(cells([
  '....TTAAAAKK....',
  '..TEMMGYYGPPRK..',
  'TEEMMWGYYGWPPRRK',
  'NBBSSWQIILWLLVVU',
  'NNBBSSQIILLLVVU.',
  '.NBBBSQIILLVVU..',
  '.NNBBSQWILVVU...',
  '..NBBSQWLVVU....',
  '...NBBQWLVU.....',
  '...NNBQLVU......',
  '....NNQVU.......',
  '.....NBU........',
  '......U.........',
], 7, 12).map((p) => [spot(p.x, p.y), p.c]));

const POSES: Record<CrystalState, (t: number) => Pose> = {
  /* The crystal rests, shatters, comes together piece by piece and flashes. */
  think(t) {
    const v = t % (REST + CYCLE) - REST, { sheen: wipe, ...light } = flash(v - 2.14, [15, 15]), calm = v < 0 ? 1 : clamp((v - 2.6) * 3);
    return { ...light,
      at(i) {
        const { cx, cy, px, py, seq } = GEMS[i], to = SCATTER[seq], jitter = (seq * 2 % 3) / 2;
        const a = (0.065 + 0.0045 * jitter) * CYCLE, b = (0.155 + 0.005 * jitter) * CYCLE, c = (0.195 + 0.0265 * seq) * CYCLE, d = c + 0.05 * CYCLE;
        if (v <= a || v >= d + 0.056) return place();
        // Both parts of a shard that was cut turn about the middle of the whole.
        const whole = (dx: number, dy: number, rot: number, size: number) => {
          const qx = cx - px, qy = cy - py, cos = Math.cos(rot) * size, sin = Math.sin(rot) * size;
          return place(dx + qx * cos - qy * sin - qx, dy + qx * sin + qy * cos - qy, { a: rot, s: size });
        };
        if (v < b) {
          const k = seg(v, a, b, snap);
          return whole(to.dx * k, to.dy * k, to.rot * k, mix(1, to.size, k));
        }
        if (v < c) {
          const k = seg(v, b, c, snap);
          return whole(mix(to.dx, to.dx2, k), mix(to.dy, to.dy2, k), mix(to.rot, to.rot2, k), to.size);
        }
        const k = seg(v, c, d, snap);
        return whole(to.dx2 * (1 - k), to.dy2 * (1 - k), to.rot2 * (1 - k), v < d ? mix(to.size, 1.07, k) : mix(1.07, 1, (v - d) / 0.056));
      },
      lit: (x, y, i) => glint(t, i) * calm + sheen(wipe, x, y),
      extra: v <= 0.2 || v >= 2.14 ? [] : DUST.map(([x, y, dx, dy, dx2, dy2, c]) => {
        const k = v < 0.56 ? seg(v, 0.2, 0.56) : 1 - seg(v, 1.6, 2.14), drift = seg(v, 0.56, 1.6);
        return { x: x + mix(dx, dx2, drift) * k, y: y + mix(dy, dy2, drift) * k, c: PALETTE[c], al: k * mix(0.92, 0.5, drift) };
      }) };
  },
  /* The gem becomes a lens: it gets a golden grip, travels along the lines of a page, and what it finds lights up. */
  read(t) {
    const n = Math.floor(t / 1.9), u = t - n * 1.9, go = seg(u, 0.05, 1.15), back = seg(u, 1.3, 1.8), first = seg(t, 0, 0.3);
    const ox = (mix(-2.2, 2.4, go) - 4.6 * back) * first, oy = (0.5 * Math.sin(Math.PI * go) - 1.6 * Math.sin(Math.PI * back)) * first;
    const scroll = (n + back) * 4, hit = seg(u, 0.55, 0.75) * (1 - back), grains: Grain[] = [];
    for (let row = Math.floor(scroll / 4) - 1; row < scroll / 4 + 5; row++) {
      const words = PAGE[((row % 4) + 4) % 4];
      for (let w = 0, c = 1 - (row * 3) % 4; c < 24; c += words[w % 4] + 1, w++) {
        const found = row === n + 2 && w === 2, lit = found ? 0.6 * bump(u, 0.55, 0.95) : 0, ink = found && hit > 0.02 ? 'YG' : 'SB';
        for (let i = 0; i < words[w % 4]; i++) for (const h of [0, 1])
          grains.push({ x: c + i, y: 5 + row * 4 - scroll + h, c: PALETTE[ink[h]], al: found ? 1 : 0.8, lit });
      }
    }
    return { at: () => place(ox, oy), text: { grains, dx: ox - 3, dy: oy - 2 },
      lit: (x, y, i) => glint(t, i, 0.4) + sheen(seg(u, 1.2, 1.75, linear), x, y, 12),
      core: [[12 + ox, 13 + oy, 6.6, 0.34 + 0.3 * bump(u, 0.5, 1.1)]],
      stars: [[12.6 + ox, 3.6 + oy, 0.95 * peak(u, 1.5, 1.66, 1.9)]],
      extra: GRIP.map((p) => ({ x: p.x + ox, y: p.y + oy, c: p.c, lit: 0.8 * bell(p.x - mix(12, 30, seg(u, 1.35, 1.85, linear)), 1.6) })) };
  },
  /* A small gem inside a cut ring. One light runs round the ring; the gem answers on the side it is passing. */
  search(t) {
    const a = TAU * t / 1.7 + 2.4, [hx, hy] = orbit(a), behind = Math.sin(a) < 0 && Math.abs(hx - 15) < 5.5;
    const toward = Math.atan2(hy - 14.5, hx - 15), front = 0.5 + 0.5 * Math.sin(a);
    return { at: still,
      stars: behind ? [] : [[hx, hy, 0.5 + 0.5 * front, true]],
      core: [[15, 14.5, 3.6 + 0.5 * Math.sin(TAU * t / 1.7), 0.7]],
      glow: behind ? [] : [[hx, hy, 5 + 2 * front, 0.55]],
      lit(x, y) {
        if (!HOOP_AT.has(spot(Math.floor(x), Math.floor(y)))) return 0.6 * Math.max(0, Math.cos(Math.atan2(y - 14.5, x - 15) - toward)) ** 4;
        const [u, v] = inOrbit(x, y), passed = (((a - Math.atan2(v / RING.b, u / RING.a)) % TAU) + TAU) % TAU;
        return 0.95 * Math.exp(-passed * 1.5);
      } };
  },
  /* The gem opens down the middle: its halves are the two brackets of code. A slim crystal types between them, and
     every key sends a ring of light out through both. */
  edit(t) {
    const u = t % 3, last = KEYS.findLast((key) => u >= key) ?? -9, w = u - last;
    const push = 1.1 * KEYS.reduce((n, key) => n + bump(u, key, key + 0.24), 0), blink = u > 1.95 ? 0.5 - 0.5 * Math.cos(TAU * (u - 1.95) / 0.525) : 0;
    return { at: (i) => place((i < HALF ? -1 : 1) * push),
      core: [[15.5, 15.5, 5.5, (0.3 + 0.6 * Math.exp(-w * 6)) * (1 - 0.7 * blink)]],
      glow: [[15.5, 15.5, 9, 0.5 * Math.exp(-w * 5)]],
      stars: last === 0.4 || last === 1.5 ? [[15.5, 9.4, 0.8 * peak(w, 0, 0.07, 0.3)]] : [],
      lit: (x, y, i) => 0.62 * bell(Math.hypot(x - 15.5, (y - 15.5) * 0.8) - 3 - w * 26, 1.9) * Math.exp(-w * 1.5) + glint(t, i, 0.3),
      extra: CARET.map((p) => ({ ...p, al: 1 - 0.85 * blink, lit: 0.85 * Math.exp(-w * 9) })),
      spark: w < 0.06 ? [40, 15.5, 9.5, 'YQPLM'] : null };
  },
  /* The right half is the prompt. Light gathers in its tip and leaps across; the other half is the cursor, which takes
     off and is dealt out again shard by shard. */
  run(t) {
    const u = t % 2.6, first = t < 2.6, kick = 2 * bump(u, 0.34, 0.66) - 1.5 * bump(u, 0, 0.4), tip = 13.5 + kick, jump = seg(u, 0.42, 0.58, linear);
    return {
      at(i) {
        if (i >= HALF) return place(kick);
        const to = SCATTER[i % PIECES], bar = BARS[i], up = seg(u, 1.95 + i * 0.035, 2.3 + i * 0.035, easeIn);
        if (up > 0) return place(to.dx * 0.25 * up, -10 * up, { a: to.rot * 0.5 * up, al: 1 - up });
        const k = first ? 1 : seg(u, 0.46 + i * 0.035, 0.68 + i * 0.035, snap);
        return place((tip - bar.cx) * (1 - k), (14.5 - bar.cy) * (1 - k) - 2.5 * Math.sin(Math.PI * k), { a: to.rot * 0.8 * (1 - k), s: mix(0.6, 1, k), al: clamp(k * 4) });
      },
      lit: (x, _y, i) => (i >= HALF ? 0.9 * bell(x - mix(1, 15, seg(u, 0.12, 0.46, linear)), 2) + glint(t, i, 0.3)
        : 0.9 * bell(u - (first ? 0.56 : 0.7) - i * 0.035, 0.09) + 0.6 * bell(x - mix(12, 30, seg(u, 1.15, 1.6, linear)), 1.8)),
      core: [[8.5 + kick, 14.5, 5.5, 0.22 + 0.6 * peak(u, 0.2, 0.44, 0.8)]],
      glow: [[tip, 14.5, 8, 0.6 * peak(u, 0.3, 0.46, 0.85)]],
      stars: [[mix(tip, 16, jump), mix(14.5, 21, jump) - 2.5 * Math.sin(Math.PI * jump), 1.1 * peak(u, 0.34, 0.46, 0.72), true], [25.4, 20.4, 0.7 * peak(u, 1.5, 1.6, 1.78)]] };
  },
  /* The gem drawn out into a nib. The ink is ground crystal: white-hot where the tip has just been, then full colour,
     and in the end it drifts up off the page. */
  compose(t) {
    const u = t % 3.3, w = seg(u, 0.12, 1.8, (x) => mix(x, easeInOut(x), 0.35)), home = seg(u, 2.25, 2.8), busy = w > 0 && w < 1;
    const wave = (k: number) => 0.95 * Math.sin(k * TAU * 1.75) * clamp(k * 5), hop = busy ? 0.9 * Math.abs(Math.sin(w * TAU * 3.5)) : 0;
    const ox = 9 * w * (1 - home), oy = (wave(w) - hop) * (1 - home) - 3.4 * Math.sin(Math.PI * home) + 0.8 * bump(u, 2.8, 3.05), ink: Grain[] = [];
    for (let c = 0; c < INK.length && c <= 9.5 * w && u < 3.2; c++) {
      const k = c / 9, up = seg(u, 2.05 + c * 0.045, 2.5 + c * 0.045, easeIn), age = Math.max(0, u - 0.12 - 1.68 * k), y = 25 + Math.round(wave(k)) - 7 * up;
      const lit = 0.9 * Math.exp(-age * 5) + 0.7 * bell(c - mix(-6, 16, seg(u, 1.75, 2.15, linear)), 1.6);
      if (up < 1) for (const h of [0, 1]) ink.push({ x: 4 + c, y: y + h, c: tone(INK[c], 1 - h), al: 1 - up, lit });
    }
    return { at: () => place(ox, oy), extra: ink,
      core: [[10.8 + ox, 18.2 + oy, 3.4, 0.6 + 0.3 * bump(u, 2.75, 3.1)]],
      glow: [[4.5 + ox, 24.5 + oy, 6, busy ? 0.5 : 0]],
      stars: [[13.6, 24.6, 0.9 * peak(u, 1.78, 1.92, 2.15), true], [21 + ox, 5.2 + oy, 0.8 * peak(u, 2.95, 3.08, 3.28)]],
      lit(x, y) {
        const [s] = alongNib(x - ox, y - oy);
        return 0.85 * bell(s - mix(-4, 26, seg(u, 2.7, 3.2, linear)), 2.2) + (busy ? 0.3 * bell(s - mix(26, -4, (t / 1.1) % 1), 2.4) : 0);
      } };
  },
  /* The gem speaks: light wells up inside it, layer by layer, and leaves as a twinkle at the tip. */
  reply(t) {
    const u = t % 1.35 / 1.35, front = mix(28, 1, u);
    return { at: still, bloom: 1 + 0.045 * bump(u, 0.3, 1),
      lit: (_x, y) => 0.82 * bell(y - front, 2.3),
      core: [[15, clamp(front, 10, 21), 5.6, 0.85 * bump(u, 0.12, 0.82)], [15, 15.5, 6.5, 0.25]],
      glow: [[15, 13, 10.5, 0.5 * bump(u, 0.35, 1)]],
      stars: [[15.6, 4.6, 1.1 * peak(u, 0.72, 0.86, 1)]],
      spark: u > 0.8 && u < 0.92 ? [14, 15.5, 5, 'YGQW'] : null };
  },
  /* Your turn. The gem keeps still and knocks twice with its core; each knock leaves an outline of itself in the air. */
  wait(t) {
    const u = t % 2.8, hit = bump(u, 0.08, 0.34) + 0.75 * bump(u, 0.42, 0.66), extra: Grain[] = [];
    const shine = (u > 0.08 ? Math.exp(-Math.max(0, u - 0.14) * 5) : 0) + (u > 0.42 ? Math.exp(-(u - 0.48) * 4) : 0);
    for (const [from, much] of [[0.14, 0.8], [0.48, 0.64]]) {
      const k = (u - from) / 0.95;
      if (k <= 0 || k >= 1) continue;
      const reach = Math.floor(10.5 + 7.5 * easeOut(k)), al = much * (1 - k) ** 1.4;
      for (let y = -4; y < 34; y++) for (let x = -4; x < 34; x++) {
        const dx = x - 15, dy = y - 15, inside = reach - Math.floor(Math.abs(dx) * 1.15 + Math.abs(dy));
        if (inside === 0 || inside === 1) extra.push({ x, y, c: tone(hueAt(dx, dy), 1 + inside), al });
      }
    }
    return { at: still, bloom: 1 + 0.08 * hit, extra,
      lit: (_x, _y, i) => 0.5 * hit + glint(t, i, u > 1.2 ? 0.45 : 0),
      core: [[15, 15.5, 6.8 + 2 * hit, clamp(shine, 0, 0.94)]],
      glow: [[15, 15, 11.5, 0.6 * clamp(shine)]],
      stars: [[15.6, 5, 1.1 * peak(u, 0.44, 0.56, 0.85)]] };
  },
  /* Packing. The upper half trickles into the hollow of the lower one until no gap is left. A light passes over the
     heap and leaves a cut stone, half the size and solid. Then the walls grow out of it and close at the golden tip. */
  pack(t) {
    const u = t % 3.5, wipe = seg(u, 1.06, 1.76, linear), front = mix(-6, 34, wipe), up = 2.1, step = 0.0125;
    return { at: still,
      warp: u <= 0.16 || u >= 3.2 ? undefined : (p) => {
        const key = spot(p.x, p.y), heap = HEAPED.get(key), sand = FILLED.get(key)!;
        const set = (x: number, y: number) => (wipe ? clamp((front - (y - 15) * 0.25 - x) / 2) : 0);
        if (!heap) { // the lower half stays; its pale rim is coloured while it is covered
          const dry = up + step * (CLIMB.ebb.get(p.y) ?? 30), sunk = blend(p.c, PALE.has(p.c) ? sand : p.c, seg(u, 0.4, 0.95));
          return { ...p, c: blend(blend(sunk, CUT.get(key)!, set(p.x, p.y)), p.c, seg(u, dry, dry + 0.3)) };
        }
        if (u < 1.9) {
          const from = 0.18 + heap.n * 0.013, time = Math.sqrt(2 * (heap.y - p.y) / 190), k = clamp((u - from) / time);
          return { x: mix(p.x, heap.x, easeInOut(k)), y: mix(p.y, heap.y, k * k), z: 1,
            c: blend(blend(p.c, sand, k), CUT.get(spot(heap.x, heap.y))!, set(heap.x, heap.y)),
            lit: k === 1 ? 0.55 * Math.exp(-(u - from - time) * 9) : 0.2 * k };
        }
        // A cut stone looks the same whichever grain is where, so each may leave from the seat that suits it.
        const seat = CLIMB.from.get(key)!, from = up + seat.n * step, k = clamp((u - from) / (0.2 + 0.012 * Math.hypot(p.x - seat.x, p.y - seat.y)));
        return { x: mix(seat.x, p.x, easeOut(k)), y: mix(seat.y, p.y, easeInOut(k)), z: 1, c: blend(CUT.get(spot(seat.x, seat.y))!, p.c, k), lit: 0.2 * Math.sin(Math.PI * k) };
      },
      stars: [[20.4, 11.6, 1.15 * peak(u, 1.56, 1.74, 2.06)]],
      lit: (x, y, i) => sheen(wipe, x, y) + (u < 0.3 || u > 3.3 ? glint(t, i, 0.3) : 0) };
  },
  gone: () => ({ at: () => place(0, -4, { al: 0 }), lit: () => 0 }),
};
/** Seconds into each state that show it plainly when motion is reduced. */
const STILL: Record<CrystalState, number> = { think: 1, read: 0.8, search: 0.3, edit: 1.9, run: 1.1, compose: 1.95, reply: 0.7, wait: 2.7, pack: 1.95, gone: 0 };

/** Seconds the old shape takes to burst, then the time between one shard setting off and the next. */
const BURST = 0.14;
const STAGGER = 0.014;
const BACK = 2.2;
const spring = (x: number) => 1 + (BACK + 1) * (x - 1) ** 3 + BACK * (x - 1) ** 2;

export class CrystalMotion {
  state: CrystalState;
  slots: Slot[] = [];
  pose: Pose = POSES.gone(0);
  motes: Mote[] = [];
  /** The flash of a shape that has just come together. */
  lamp: Flash | null = null;
  /** How far the state's own light and additions have come up, 0 to 1. */
  open = 1;
  /** The stone pixel by pixel, while it is packed or on its way back from that; it replaces the shards. */
  grains: Packed[] | null = null;
  /** How far every pixel is from its place, by shard; and the same at the moment the packing ended. */
  private strayed: Packed[][] | null = null;
  private left: Packed[][] | null = null;
  private from: Slot[] | null = null;
  private age = 0;
  private settle = 0;

  constructor(state: CrystalState) {
    this.state = state;
    // A turn that starts by thinking breaks at once instead of resting first.
    this.age = state === 'think' ? REST : 0;
    this.arrange();
  }

  get focus(): Point { return SPRITES[this.state].focus; }

  go(state: CrystalState) {
    if (state === this.state) return;
    // What the old shape had added turns to dust and rises.
    const loose = (this.pose.extra ?? []).filter((p) => (p.al ?? 1) > 0.3), step = Math.max(1, Math.ceil(loose.length / 22));
    for (let i = 0; i < loose.length; i += step) {
      const { x, y, c } = loose[i];
      this.motes.push({ x, y, c, vx: (Math.random() - 0.5) * 16, vy: -4 - Math.random() * 14, age: 0, life: 0.25 + Math.random() * 0.35 });
    }
    this.from = this.slots;
    this.left = this.strayed;
    this.state = state;
    this.age = 0;
    const same = this.from.every((slot, i) => slot.key === SPRITES[state].shards[i].key);
    this.settle = same ? 0.34 : BURST + COUNT * STAGGER + 0.2;
    this.arrange();
  }

  /** The one frame that stands for a state when motion is reduced. */
  hold(state: CrystalState) {
    this.state = state;
    this.from = this.left = null;
    this.motes = [];
    this.settle = 0;
    this.age = STILL[state];
    this.arrange();
  }

  advance(seconds: number) {
    this.age += seconds;
    for (const mote of this.motes) {
      mote.age += seconds;
      mote.vy -= 14 * seconds;
      mote.x += mote.vx * seconds;
      mote.y += mote.vy * seconds;
    }
    this.motes = this.motes.filter((mote) => mote.age < mote.life);
    this.arrange();
    const { spark } = this.pose;
    if (spark && this.open === 1 && Math.random() < spark[0] * seconds) {
      const [, x, y, colours] = spark, c = PALETTE[colours[Math.floor(Math.random() * colours.length)]];
      this.motes.push({ x: x - 0.5 + (Math.random() - 0.5) * 3, y, c, vx: (Math.random() - 0.5) * 18, vy: -8 - Math.random() * 10, age: 0, life: 0.35 + Math.random() * 0.3 });
    }
  }

  /** Where every shard is right now: the pose, and for a moment after a change the way there from the last shape. */
  private arrange() {
    const { age, settle, from } = this, shape = SPRITES[this.state];
    const pose = this.pose = POSES[this.state](Math.max(0, age - settle));
    this.slots = shape.shards.map((to, i): Slot => {
      const p = pose.at(i), [gx, gy] = shape.off(i), cx = to.cx + gx + p.ox, cy = to.cy + gy + p.oy, was = from?.[i];
      if (!was || age > settle + 0.3) return { key: to.key, cx, cy, a: p.a, s: p.s, al: p.al, cells: to.cells, hot: 0 };
      if (was.key === to.key) { // the same shard in both shapes: it only moves over
        const d = spring(clamp((age - 0.02) / 0.32)), k = clamp(d);
        return { key: to.key, cx: mix(was.cx, cx, d), cy: mix(was.cy, cy, d), a: mix(was.a, p.a, k), s: mix(was.s, p.s, k), al: mix(was.al, p.al, k), cells: to.cells, hot: 0.16 * bump(age, 0.1, 0.5) };
      }
      const order = shape.rank[i], throwTo = SCATTER[order % PIECES], start = BURST + order * STAGGER, end = start + 0.2;
      const out = seg(age, 0, BURST, easeOut), d = seg(age, start, end, snap), recut = seg(age, start - 0.06, start + 0.1), loose = out * (1 - d);
      return {
        key: recut >= 1 ? to.key : null,
        cx: mix(was.cx + throwTo.dx * 0.75 * out, cx, d),
        cy: mix(was.cy + throwTo.dy * 0.75 * out, cy, d),
        a: mix(was.a, p.a, d) + throwTo.rot * 0.7 * loose,
        s: mix(was.s, p.s, d) * (1 - 0.15 * loose),
        al: mix(Math.max(was.al, 0.6 * out), p.al, d),
        cells: recut >= 1 ? to.cells : to.cells.map((cell, n) => {
          const old = was.cells[n % was.cells.length];
          return { dx: mix(old.dx, cell.dx, recut), dy: mix(old.dy, cell.dy, recut), c: [mix(old.c[0], cell.c[0], recut), mix(old.c[1], cell.c[1], recut), mix(old.c[2], cell.c[2], recut)] };
        }),
        hot: age > end ? 0.55 * Math.exp(-(age - end) * 9) : 0,
      };
    });
    this.lamp = from && this.state !== 'gone' ? flash(age - settle + 0.06, shape.focus, 0.9) : null;
    this.open = from ? seg(age, settle - 0.12, settle + 0.14) : 1;
    this.loosen();
  }

  /** Packing moves single pixels. When it ends, wherever it was, each of them goes straight back to its shard. */
  private loosen() {
    const { pose, age, open } = this, { warp } = pose, left = this.left;
    const far = left && age < 0.34 ? 1 - seg(age, 0.02, 0.34, easeOut) : 0;
    this.grains = this.strayed = null;
    if (!warp && !far) return;
    const grains: Packed[] = [];
    this.strayed = this.slots.map((slot, i) => slot.cells.map((cell, n) => {
      const cos = Math.cos(slot.a) * slot.s, sin = Math.sin(slot.a) * slot.s;
      const x = slot.cx + cell.dx * cos - cell.dy * sin - 0.5, y = slot.cy + cell.dx * sin + cell.dy * cos - 0.5;
      let at: Packed;
      if (warp) at = warp({ x: Math.round(x), y: Math.round(y), c: cell.c });
      else {
        const was = left![i][n % left![i].length], k = clamp(far);
        at = { x: x + was.x * far, y: y + was.y * far, c: blend(cell.c, was.c, k), lit: (was.lit ?? 0) * k, al: Math.max(slot.al, k), z: was.z };
      }
      grains.push({ ...at, lit: (at.lit ?? 0) + slot.hot + pose.lit(at.x + 0.5, at.y + 0.5, i) * open });
      return { ...at, x: at.x - x, y: at.y - y };
    }));
    this.grains = grains.sort((a, b) => (a.z ?? 0) - (b.z ?? 0));
  }
}
