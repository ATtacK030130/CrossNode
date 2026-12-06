import { t as tr } from './lib-i18n.ts';

/**
 * Copy and geometry for Claude's effort module. The drawing is a "thinking path": a hand-drawn
 * line from the question to Claude's spark that curls, checks and backtracks more as effort rises.
 */

/** Claude's effort scale, lowest first. */
export const CLAUDE_SCALE = ['low', 'medium', 'high', 'xhigh', 'max'] as const;

export type ClaudeLevelCopy = {
  name: string;
  story: string;
  pace: string;
  depth: string;
  usage: string;
};

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

/** Position on the 0 (low) … 4 (max) scale; unknown ids are spread by their place among the stops. */
export function claudeRank(id: string | null | undefined, index: number, count: number): number {
  const known = (CLAUDE_SCALE as readonly string[]).indexOf(id ?? '');
  if (known >= 0) return known;
  return count > 1 ? (clamp(index, 0, count - 1) / (count - 1)) * 4 : 2;
}

function knownCopy(id: string): ClaudeLevelCopy | null {
  switch (id) {
    case 'low':
      return {
        name: tr('速答', 'Quick'),
        story: tr(
          '简单问答和小改动。直接动手，少铺垫。',
          'Small questions and edits. Gets straight to it.',
        ),
        pace: tr('最快', 'Fastest'),
        depth: tr('轻', 'Light'),
        usage: tr('最省', 'Lowest'),
      };
    case 'medium':
      return {
        name: tr('斟酌', 'Balanced'),
        story: tr(
          '目标明确的任务。先看清关键处，再动手。',
          'Well-scoped work. Checks the key spots first.',
        ),
        pace: tr('较快', 'Fast'),
        depth: tr('适度', 'Moderate'),
        usage: tr('较省', 'Low'),
      };
    case 'high':
      return {
        name: tr('深思', 'Deep'),
        story: tr(
          '大多数开发任务。读懂相关代码，改完做核对。',
          'Most development work. Reads around, then verifies.',
        ),
        pace: tr('适中', 'Steady'),
        depth: tr('深入', 'In-depth'),
        usage: tr('适中', 'Moderate'),
      };
    case 'xhigh':
      return {
        name: tr('穷究', 'Thorough'),
        story: tr(
          '跨文件重构与复杂排查。比较几种做法再选。',
          'Refactors and hard bugs. Weighs several approaches.',
        ),
        pace: tr('较慢', 'Slower'),
        depth: tr('很深', 'Very deep'),
        usage: tr('较多', 'High'),
      };
    case 'max':
      return {
        name: tr('倾力', 'All out'),
        story: tr(
          '久攻不下的难题。反复推敲，直到有把握。',
          'The stubborn ones. Keeps at it until confident.',
        ),
        pace: tr('最慢', 'Slowest'),
        depth: tr('极深', 'Deepest'),
        usage: tr('最多', 'Highest'),
      };
    default:
      return null;
  }
}

export function claudeLevelCopy(
  id: string,
  fallback: { label: string; description?: string; rank: number },
): ClaudeLevelCopy {
  const known = knownCopy(id);
  if (known) return known;
  const near = knownCopy(CLAUDE_SCALE[Math.round(clamp(fallback.rank, 0, 4))]!)!;
  return { ...near, name: fallback.label, story: fallback.description ?? '' };
}

/* ---------- geometry ---------- */

/** Piecewise-linear lookup in a per-rank table, so drawings morph continuously while dragging. */
export function byRank(table: readonly number[], rank: number): number {
  const x = clamp(rank, 0, table.length - 1);
  const i = Math.min(table.length - 2, Math.floor(x));
  return lerp(table[i]!, table[i + 1]!, x - i);
}

const hash = (n: number) => {
  const s = Math.sin(n * 127.1 + 311.7) * 43758.5453;
  return s - Math.floor(s);
};
/** Smooth seeded noise in -1…1: the same hand every time. */
const noise = (x: number, seed: number) => {
  const i = Math.floor(x);
  const f = x - i;
  return lerp(hash(i + seed * 57.3), hash(i + 1 + seed * 57.3), f * f * (3 - 2 * f)) * 2 - 1;
};

export type PathSpec = {
  x0: number;
  x1: number;
  cy: number;
  loops: readonly number[];
  amp: readonly number[];
  curl: readonly number[];
  drift: readonly number[];
};

/** The large drawing (viewBox 360 × 148). */
export const ART: PathSpec = {
  x0: 40,
  x1: 302,
  cy: 76,
  loops: [0.5, 1, 3, 4.4, 6],
  amp: [5, 30, 29, 32, 35],
  curl: [0, 80, 30, 25, 22],
  drift: [0.5, 1.5, 4, 5.5, 7],
};
/** The chip glyph (viewBox 30 × 14): the same gesture, miniature. */
export const GLYPH: PathSpec = {
  x0: 2,
  x1: 28,
  cy: 7,
  loops: [0.5, 1, 2, 3, 4],
  amp: [1.5, 4.4, 4.9, 5.3, 5.6],
  curl: [0, 8, 3.5, 2.5, 2],
  drift: [0, 0, 0, 0, 0],
};

export function pathPoint(
  t: number,
  rank: number,
  spec: PathSpec,
  seed = 1,
  phase = 0,
  scale = 1,
): [number, number] {
  const env = Math.pow(Math.max(0, Math.sin(Math.PI * t)), 0.6);
  // Phased around the middle: a loop sits at the centre and more coil outwards as effort rises.
  const theta = 2 * Math.PI * byRank(spec.loops, rank) * (t - 0.5) + Math.PI + phase;
  const amp = byRank(spec.amp, rank) * scale * (1 + 0.2 * noise(t * 7, seed));
  const curl = byRank(spec.curl, rank) * scale * (1 + 0.14 * noise(t * 5, seed + 3));
  const drift = byRank(spec.drift, rank) * noise(t * 6, seed + 7);
  return [
    lerp(spec.x0, spec.x1, t) + curl * env * Math.sin(theta),
    spec.cy + env * (amp * Math.cos(theta) + amp * 0.16 * Math.sin(2 * theta + 0.9) + drift),
  ];
}

/** A drawn line with its running length, so a pen can travel along it. */
export type Trace = {
  d: string;
  points: ReadonlyArray<readonly [number, number]>;
  /** Length from the start to each point; the last entry is the whole line. */
  lengths: readonly number[];
};

const coords = (p: readonly [number, number]) => p[0].toFixed(1) + ' ' + p[1].toFixed(1);

export function tracePath(
  rank: number,
  spec: PathSpec,
  samples = 440,
  seed = 1,
  phase = 0,
  scale = 1,
): Trace {
  const points: Array<[number, number]> = [];
  const lengths: number[] = [];
  let d = '';
  for (let i = 0; i <= samples; i++) {
    const p = pathPoint(i / samples, rank, spec, seed, phase, scale);
    const q = points[i - 1];
    lengths.push(q ? lengths[i - 1]! + Math.hypot(p[0] - q[0], p[1] - q[1]) : 0);
    points.push(p);
    d += (i ? 'L' : 'M') + coords(p);
  }
  return { d, points, lengths };
}

export function pathData(
  rank: number,
  spec: PathSpec,
  samples = 440,
  seed = 1,
  phase = 0,
  scale = 1,
): string {
  return tracePath(rank, spec, samples, seed, phase, scale).d;
}

const totalLength = (line: Trace) => line.lengths[line.lengths.length - 1]! || 1;

/** First point at or beyond `length` along the line. */
function indexAt(line: Trace, length: number): number {
  let lo = 0;
  let hi = line.lengths.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (line.lengths[mid]! < length) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** Share of the line's length reached at curve parameter `t`. */
export function fractionAt(line: Trace, t: number): number {
  return line.lengths[Math.round(clamp(t, 0, 1) * (line.points.length - 1))]! / totalLength(line);
}

export function pointAt(line: Trace, fraction: number): [number, number] {
  const want = clamp(fraction, 0, 1) * totalLength(line);
  const i = Math.max(1, indexAt(line, want));
  const a = line.points[i - 1]!;
  const b = line.points[i]!;
  const step = line.lengths[i]! - line.lengths[i - 1]!;
  const k = step > 0 ? (want - line.lengths[i - 1]!) / step : 0;
  return [lerp(a[0], b[0], k), lerp(a[1], b[1], k)];
}

/** The stretch of the line between two shares of its length. */
export function slicePath(line: Trace, from: number, to: number): string {
  const a = clamp(from, 0, 1);
  const b = clamp(to, 0, 1);
  if (b <= a) return '';
  const end = b * totalLength(line);
  let d = 'M' + coords(pointAt(line, a));
  for (let i = indexAt(line, a * totalLength(line)); line.lengths[i]! < end; i++)
    d += 'L' + coords(line.points[i]!);
  return d + 'L' + coords(pointAt(line, b));
}

/** An organic wash behind the drawing: a closed Catmull-Rom blob that grows with effort. */
export function blobData(rank: number, cx: number, cy: number): string {
  const radius = byRank([32, 42, 50, 56, 61], rank);
  const wobble = byRank([0.17, 0.19, 0.2, 0.2, 0.2], rank);
  const n = 8;
  const points = Array.from({ length: n }, (_, i) => {
    const a = (i / n) * Math.PI * 2 - 0.4;
    const r = radius * (1 + wobble * noise(i * 2.7 + rank * 0.7, 8));
    return [cx + r * 1.55 * Math.cos(a), cy + r * 0.92 * Math.sin(a)] as const;
  });
  const f = (v: number) => v.toFixed(1);
  let d = `M${f(points[0]![0])} ${f(points[0]![1])}`;
  for (let i = 0; i < n; i++) {
    const [p0, p1, p2, p3] = [-1, 0, 1, 2].map((o) => points[(i + o + n) % n]!) as [
      readonly [number, number],
      readonly [number, number],
      readonly [number, number],
      readonly [number, number],
    ];
    d += `C${f(p1[0] + (p2[0] - p0[0]) / 6)} ${f(p1[1] + (p2[1] - p0[1]) / 6)} ${f(p2[0] - (p3[0] - p1[0]) / 6)} ${f(p2[1] - (p3[1] - p1[1]) / 6)} ${f(p2[0])} ${f(p2[1])}`;
  }
  return d + 'Z';
}

const BRANCHES = [
  { t: 0.33, dir: -1, from: 2.4, end: 'cross' },
  { t: 0.6, dir: 1, from: 3.05, end: 'cross' },
  { t: 0.78, dir: -1, from: 3.55, end: 'ring' },
] as const;

/** Side roads tried and dropped; they sprout from the upper levels (`k`: how established). */
export function branches(rank: number) {
  return BRANCHES.flatMap((b) => {
    const k = clamp((rank - b.from) / 0.45, 0, 1);
    return k > 0 ? [{ t: b.t, dir: b.dir, end: b.end, k }] : [];
  });
}

/** A side road grown to `reach` (0…1) from its fork at (x, y). */
export function branchShape(x: number, y: number, dir: number, reach: number) {
  const ex = x + 24 * reach;
  const ey = lerp(y, clamp(y + dir * 36, 25, 121), reach);
  const f = (v: number) => v.toFixed(1);
  return { d: `M${f(x)} ${f(y)}Q${f(x + 2 * reach)} ${f(ey)} ${f(ex)} ${f(ey)}`, x: ex, y: ey };
}

const CHECKS = [0.5, 0.26, 0.72, 0.15, 0.86, 0.39, 0.63];

/** Where the work is double-checked; more of them as effort rises. */
export function checkpoints(rank: number) {
  const count = byRank([0, 1, 2, 4, 6], rank);
  return CHECKS.slice(0, Math.ceil(count)).map((t, i) => ({ t, k: clamp(count - i, 0, 1) }));
}

/* ---------- choreography ---------- */

/** One frame of the module's motion. */
export type Motion = {
  /** Ruler position, in stop indices. */
  pos: number;
  /** Claude's spark on the path (share of its length) while it walks it, else null. */
  pen: number | null;
  /** Follows the pen and runs on past the end during the bloom, so the last details finish. */
  wake: number | null;
  /** Checkpoints and side roads up to here have been reached; 1 shows them all. */
  seen: number;
  /** Details are being laid down anew: they grow out of nothing instead of only swelling. */
  fresh: boolean;
  /** The ink only exists behind the pen (first drawing, replay, inking over a pencil sketch). */
  inking: boolean;
  /** Opacity of the previous details while they fade away. */
  leftover: number;
  /** A 0…1…0 bell while the knob travels, for the ruler's wave. */
  surge: number;
  /** 0…1 while the answer blooms after the pen arrives. */
  bloom: number | null;
};

export const restMotion = (pos: number): Motion => ({
  pos,
  pen: null,
  wake: null,
  seen: 1,
  fresh: false,
  inking: false,
  leftover: 0,
  surge: 0,
  bloom: null,
});

/**
 * draw: write the path from nothing · replay: the same, slowly, because someone asked to watch ·
 * change: a new level was picked · release: a drag ended.
 */
export type Cue = 'draw' | 'replay' | 'change' | 'release';
export type Script = {
  cue: Cue;
  from: number;
  to: number;
  glide: number;
  penAt: number;
  pen: number;
  bloom: number;
};

/*
 * Picking a level is the point; the motion only accompanies it. The switch itself (knob and text)
 * lands within about 0.3s; the spark then walks the path at a pace the eye can follow, and
 * everything is still after about 1.1s.
 */

/** Milliseconds to walk each level's path: more effort visibly takes longer. */
const PEN_MS = [340, 400, 480, 560, 640];
const BLOOM_MS = 300;
const REPLAY_STRETCH = 2.4;

export function scriptFor(cue: Cue, from: number, to: number, rank: number, tempo = 1): Script {
  const rate = cue === 'replay' ? tempo * REPLAY_STRETCH : tempo;
  const pen = byRank(PEN_MS, rank) * rate;
  const bloom = BLOOM_MS * rate;
  if (cue === 'draw' || cue === 'replay')
    return { cue, from: to, to, glide: 0, penAt: 60 * rate, pen, bloom };
  const steps = Math.abs(to - from);
  const glide =
    (cue === 'release' ? 110 + 70 * Math.min(1, steps) : Math.min(310, 210 + 28 * steps)) * tempo;
  return { cue, from, to, glide, penAt: glide * (cue === 'release' ? 0.6 : 0.4), pen, bloom };
}

const easeSine = (x: number) => 0.5 - Math.cos(Math.PI * x) / 2;

export function motionAt(s: Script, ms: number): { motion: Motion; done: boolean } {
  const g = s.glide > 0 ? clamp(ms / s.glide, 0, 1) : 1;
  const walk = clamp((ms - s.penAt) / s.pen, 0, 1);
  const pen = ms >= s.penAt && walk < 1 ? easeSine(walk) : null;
  const arrived = ms - s.penAt - s.pen;
  const bloom = arrived >= 0 && arrived < s.bloom ? arrived / s.bloom : null;
  return {
    motion: {
      pos: s.from + (s.to - s.from) * easeSine(g),
      pen,
      wake: pen ?? (bloom === null ? null : 1 + bloom * 0.6),
      // After a drag the details are already on screen; otherwise they wait for the pen.
      seen: s.cue === 'release' || arrived >= 0 ? 1 : (pen ?? 0),
      fresh: s.cue !== 'release',
      inking: s.cue === 'draw' || s.cue === 'replay',
      leftover: s.cue === 'change' ? clamp(1 - ms / (s.penAt * 0.8), 0, 1) : 0,
      surge: s.from === s.to ? 0 : Math.sin(Math.PI * g),
      bloom,
    },
    done: ms >= Math.max(s.glide, s.penAt + s.pen + s.bloom),
  };
}

const TINT_LIGHT = ['#cfe2d8', '#d5dfed', '#ede0c1', '#f1d3b5', '#f2bda6'];
const TINT_DARK = ['#2e433a', '#2f3d4e', '#4a412c', '#58402b', '#683927'];
const channel = (hex: string, c: number) => parseInt(hex.slice(1 + c * 2, 3 + c * 2), 16);

/** The wash colour: cactus → sky → oat → kraft → clay. */
export function mixTint(rank: number, dark: boolean): string {
  const table = dark ? TINT_DARK : TINT_LIGHT;
  const r = clamp(rank, 0, table.length - 1);
  const i = Math.min(table.length - 2, Math.floor(r));
  return `rgb(${[0, 1, 2].map((c) => Math.round(lerp(channel(table[i]!, c), channel(table[i + 1]!, c), r - i))).join(' ')})`;
}
