// The GPT white dragon, the speed companion of Codex sessions. It is drawn from simple shapes on a
// 32 x 20 design grid and rasterised at K = 2 pixels per unit, so outlines are half a unit thin.
// Idle it stands facing you, wings half spread, and every 8 s takes off, hovers and lands; generating
// it flies side-on with flapping wings; clearly faster it flies higher with speed lines; long unused
// it sits with its wings draped and sleeps. Interactive preview and frame sheet: _ref/gpt-mascot/.
import type { ClawdMood } from './lib-clawd.ts';

export type DragonInk = 'O' | 'W' | 'L' | 'M' | 'D' | 'E' | 'P' | 'S';
/** Pearl white with lilac shading and a violet-grey outline, the same in both themes. */
export const DRAGON_PALETTE: Record<DragonInk, string> = {
  O: '#4a4566', // outline
  W: '#ffffff', // body
  L: '#eeebf8', // light shade, belly
  M: '#d3ccef', // wing membrane, horns, belly plates
  D: '#a59ad8', // wing fingers, claws, nostrils
  E: '#6a6fd4', // eyes
  P: '#f7c9da', // blush
  S: '#c4bde4', // speed lines and z
};

/** Pixels per design unit on the fine grid. Detail stamps (eyes, claws, blush) are placed by fine index. */
const FINE = 2;
/**
 * The density frames are being built at: FINE where the screen has two device pixels per CSS pixel,
 * else 1, where the shapes are rasterised again at one pixel per unit rather than squeezing the
 * fine grid into half the pixels, which smears it.
 */
let K = FINE;
const W0 = 32, H0 = 20, ML = 9, MT = 7, MR = 2;
export const DRAGON_K = FINE;
/** The design box is W0 x H0 units; the canvas reaches ML/MT/MR units past it for wings, z and speed lines. */
export const DRAGON_BOX = { width: W0, height: H0, left: ML, top: MT, right: MR } as const;
/** The fine grid; at density 1 each side is halved. */
export const DRAGON_GRID = { width: (W0 + ML + MR) * FINE, height: (H0 + MT) * FINE } as const;
const gw = () => (W0 + ML + MR) * K, gh = () => (H0 + MT) * K;

export type DragonGrid = (DragonInk | null)[][];
type Cell = readonly [number, number];
interface Frame { g: DragonGrid; eyes: Cell[] }
type Shape = (x: number, y: number) => DragonInk | null | false | undefined;
type Pt = readonly [number, number];

const blank = (): DragonGrid => Array.from({ length: gh() }, () => new Array<DragonInk | null>(gw()).fill(null));
const at = (m: DragonGrid, x: number, y: number) => (y >= 0 && y < m.length && x >= 0 && x < m[0]!.length ? m[y]![x] : null);

/** Samples a shape into one layer: the outline goes on first, then the fill. */
function layer(g: DragonGrid, fn: Shape) {
  const m = blank(), GW = gw(), GH = gh();
  for (let y = 0; y < GH; y++) for (let x = 0; x < GW; x++) {
    const v = fn((x + 0.5) / K - ML, (y + 0.5) / K - MT);
    if (v) m[y]![x] = v;
  }
  for (let y = 0; y < GH; y++) for (let x = 0; x < GW; x++) {
    if (!m[y]![x] && (at(m, x - 1, y) || at(m, x + 1, y) || at(m, x, y - 1) || at(m, x, y + 1))) g[y]![x] = 'O';
  }
  for (let y = 0; y < GH; y++) for (let x = 0; x < GW; x++) if (m[y]![x]) g[y]![x] = m[y]![x]!;
}
/** Paints one pixel by its fine index on the design grid (i = x * FINE, j = y * FINE). */
function pxi(g: DragonGrid, i: number, j: number, c: DragonInk): Cell | null {
  const gx = Math.floor((i * K) / FINE) + ML * K, gy = Math.floor((j * K) / FINE) + MT * K;
  if (gx < 0 || gy < 0 || gx >= gw() || gy >= gh()) return null;
  g[gy]![gx] = c;
  return [gx, gy];
}
/** An eye of w x h pixels with a white highlight in its top-left corner. */
function eyeAt(g: DragonGrid, i: number, j: number, w = 2, h = 2): Cell[] {
  const out: Cell[] = [];
  for (let b = 0; b < h; b++) for (let a = 0; a < w; a++) {
    const cell = pxi(g, i + a, j + b, a === 0 && b === 0 && w * h > 2 ? 'W' : 'E');
    if (cell) out.push(cell);
  }
  return out;
}

const ell = (x: number, y: number, cx: number, cy: number, rx: number, ry: number) => ((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2 < 1;
function seg(x: number, y: number, ax: number, ay: number, bx: number, by: number) {
  const dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy || 1e-6;
  let u = ((x - ax) * dx + (y - ay) * dy) / l2;
  u = u < 0 ? 0 : u > 1 ? 1 : u;
  return Math.hypot(x - ax - u * dx, y - ay - u * dy);
}
function inPoly(x: number, y: number, poly: readonly Pt[]) {
  let c = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i]!, [xj, yj] = poly[j]!;
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) c = !c;
  }
  return c;
}
interface SpinePt { x: number; y: number; r: number }
/** Nearest point on a tapering polyline: k = distance / radius, s = signed distance to the belly side. */
function nearest(pts: readonly SpinePt[], x: number, y: number) {
  let best = { k: Infinity, r: 1, s: 0 };
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i]!, b = pts[i + 1]!;
    const dx = b.x - a.x, dy = b.y - a.y, l2 = dx * dx + dy * dy || 1e-6;
    let u = ((x - a.x) * dx + (y - a.y) * dy) / l2;
    u = u < 0 ? 0 : u > 1 ? 1 : u;
    const qx = a.x + u * dx, qy = a.y + u * dy, r = a.r + (b.r - a.r) * u, k = Math.hypot(x - qx, y - qy) / r;
    if (k < best.k) {
      const l = Math.sqrt(l2);
      best = { k, r, s: (x - qx) * (dy / l) + (y - qy) * (-dx / l) };
    }
  }
  return best;
}
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const lerpP = (a: Pt, b: Pt, t: number): Pt => [lerp(a[0], b[0], t), lerp(a[1], b[1], t)];
const ease = (s: number) => (s <= 0 ? 0 : s >= 1 ? 1 : s * s * (3 - 2 * s));
const clamp01 = (u: number) => Math.min(1, Math.max(0, u));
/** The front pose is symmetric about x = 16: shapes are written for the left half and mirrored. */
const fold = (x: number) => (x < 16 ? x : 32 - x);

// ---------- facing you: standing (idle) and sitting (sleep) ----------

type WingKey = 'R' | 'E' | 'T' | 'F1' | 'F2' | 'F3' | 'B';
/** Left wing key points. s: 0 folded to 1 spread; w: 1 raised to -1 beating down. */
function wingPts(s: number, w: number, oy: number, draped: boolean): Record<WingKey, Pt> {
  const S: Record<WingKey, Pt> = { R: [13.6, 7.6], E: [9.0, 3.0], T: [0.8, 0.6], F1: [1.4, 6.6], F2: [4.6, 9.8], F3: [8.6, 10.8], B: [12.8, 10.2] };
  // Folded the tips sit behind the shoulders; asleep they hang at the sides like a cape.
  const F: Record<WingKey, Pt> = draped
    ? { R: [13.6, 9.0], E: [11.4, 7.6], T: [10.8, 5.2], F1: [10.2, 11.0], F2: [10.6, 13.6], F3: [11.8, 15.0], B: [13.2, 13.4] }
    : { R: [13.6, 7.6], E: [11.6, 5.4], T: [10.4, 4.0], F1: [10.2, 9.0], F2: [10.8, 11.0], F3: [11.8, 11.8], B: [13.0, 10.6] };
  const P = {} as Record<WingKey, Pt>;
  for (const k of Object.keys(S) as WingKey[]) {
    const p = lerpP(F[k], S[k], s), reach = Math.max(0, 13.6 - p[0]) / 12.8;
    P[k] = [p[0], p[1] + oy - w * 3.4 * reach];
  }
  return P;
}
function wingFn(P: Record<WingKey, Pt>): Shape {
  const edge = [P.T, P.F1, P.F2, P.F3, P.B], poly: Pt[] = [P.R, P.E];
  edge.forEach((p, i) => { poly.push(p); if (i < 3) poly.push(lerpP(lerpP(p, edge[i + 1]!, 0.5), P.E, 0.3)); });
  return (x, y) => {
    const fx = fold(x);
    if (seg(fx, y, ...P.R, ...P.E) < 0.8 || seg(fx, y, ...P.E, ...P.T) < 0.55) return 'W';
    if (!inPoly(fx, y, poly)) return null;
    if ([P.F1, P.F2, P.F3].some(q => seg(fx, y, ...P.E, ...q) < 0.38)) return 'D';
    return 'M';
  };
}

function frontFrame(mood: 'idle' | 'sleep', f: number, nf: number): Frame {
  const g = blank(), t = f / nf, ph = 2 * Math.PI * t;
  let s = 0.75, w = 0, body = 0, legs = 0, headDrop = 0, sway = Math.sin(ph), breath = 0;
  const sit = mood === 'sleep';
  if (!sit) {
    // 8 s: stand and breathe with a gentle wing flutter, crouch, take off flapping, hover, land, settle.
    sway = Math.sin(ph * 2); w = 0.18 * Math.sin(ph * 6);
    if (t >= 0.5 && t < 0.58) { const u = clamp01((t - 0.5) / 0.08); body = Math.round(ease(u) * FINE) / FINE; s = 0.75 + 0.25 * ease(u); w = 0.4 * ease(u); }
    else if (t >= 0.58 && t < 0.88) {
      const u = (t - 0.58) / 0.3, up = ease(clamp01(u * 4)) * ease(clamp01((1 - u) * 4));
      body = legs = -Math.round(3 * up * FINE) / FINE; s = 1; w = Math.cos(2 * Math.PI * u * 6);
    } else if (t >= 0.88 && t < 0.93) { body = 1; s = 1; w = -0.3; }
    else if (t >= 0.93) s = 1 - 0.25 * ease((t - 0.93) / 0.07);
    else breath = f % 24 < 12 ? 0 : 0.2;
  } else {
    s = 0; headDrop = 1; body = 1; breath = f % 4 === 2 ? 0.25 : 0;
  }
  const hy = 4.1 + body + headDrop, ty = 11 + body;

  layer(g, wingFn(wingPts(s, w, body, sit)));
  // The tail sweeps out to the lower right and curls once.
  const tail = (sit
    ? [[17.4, 16.4, 1.25], [20.8, 18.5, 1.0], [24.6, 18.6, 0.8], [27.4, 17.2, 0.62], [27.6, 15.0, 0.5], [26.0, 14.2, 0.42], [25.2, 15.6, 0.36]]
    : [[17.6, 14.2, 1.25], [20.6, 17.0, 1.0], [24.4, 17.6, 0.8], [27.2, 15.8, 0.62], [27.4, 13.2, 0.5], [25.8, 12.2, 0.42], [24.8, 13.6, 0.36]])
    .map(([x, y, r], i) => ({ x: x! + sway * 0.45 * (i / 6), y: y! + legs, r: r! }));
  layer(g, (x, y) => { const n = nearest(tail, x, y); return n.k < 1 ? (n.s > 0.25 * n.r ? 'L' : 'W') : null; });
  // Head, horns, neck, torso, arms and legs share one silhouette and one outline.
  layer(g, (x, y) => {
    const fx = fold(x), yl = y - legs;
    if (seg(fx, y, 14.8, hy - 1.5, 13.6, hy - 2.7) < 0.52 || seg(fx, y, 13.6, hy - 2.7, 13.9, hy - 4.0) < 0.42) return 'M';
    const head = ell(x, y, 16, hy, 2.9, 2.1) || ell(x, y, 16, hy + 1.5, 1.7, 1.0);
    const neck = seg(x, y, 16, hy + 1.2, 16, ty - 2.6) < 1.35;
    const torso = sit ? ell(x, y, 16, ty + 1.4, 3.0 + breath, 4.6) : ell(x, y, 16, ty, 2.9 + breath, 3.4);
    const arm = sit ? seg(fx, y, 13.6, ty - 1.8, 14.2, ty + 1.4) < 0.72 : seg(fx, y, 13.5, ty - 2.4, 12.4, ty + 0.6) < 0.72;
    const leg = sit
      ? ell(fx, yl, 12.6, 16.6, 1.8, 1.9) || ell(fx, yl, 13.4, 19.1, 1.8, 0.72)
      : ell(fx, yl, 13.0, 14.6, 1.5, 2.0) || seg(fx, yl, 12.6, 15.8, 12.2, 18.3) < 0.78 || ell(fx, yl, 11.8, 19.1, 1.6, 0.72);
    if (!(head || neck || torso || arm || leg)) return null;
    if (torso || neck) {
      // Belly plates: a light band with chevrons down the middle.
      if (ell(x, y, 16, ty + 0.3, 1.5, 3.0) || (neck && Math.abs(x - 16) < 0.8 && y > hy + 2.4)) {
        const v = y - ty - 0.5 * Math.abs(x - 16);
        return ((v % 1.5) + 1.5) % 1.5 < 0.5 ? 'M' : 'L';
      }
      if (torso && x - 16 > 1.9) return 'L';
    }
    if (leg && !torso && x > 16) return 'L';
    return 'W';
  });

  const mirror = (i: number) => W0 * FINE - 1 - i;
  const claw = (x: number, y: number) => { const i = Math.floor(x * FINE), j = Math.floor(y * FINE); pxi(g, i, j, 'D'); pxi(g, mirror(i), j, 'D'); };
  [11.9, 12.4].forEach(x => claw(x, ty + 1.3));
  (sit ? [12.4, 13.2, 14.0] : [10.6, 11.4, 12.2]).forEach(x => claw(x, 19.6 + (sit ? 0 : legs)));
  // Open eyes are 2 x 2 with a highlight; asleep they close into a ᴗ.
  const eyes: Cell[] = [], ej = Math.floor((hy - 0.4) * FINE);
  // At density 1 a closed eye is a two-pixel dash; the ᴗ needs the fine grid.
  if (sit) (K === FINE ? [[27, 0], [30, 0], [28, 1], [29, 1]] : [[26, 1], [28, 1]]).forEach(([i, dj]) => { pxi(g, i!, ej + dj!, 'O'); pxi(g, mirror(i!), ej + dj!, 'O'); });
  else eyes.push(...eyeAt(g, 28, ej), ...eyeAt(g, 34, ej));
  const nj = Math.floor((hy + 1.5) * FINE);
  pxi(g, 30, nj, 'D'); pxi(g, mirror(30), nj, 'D');
  [26, 27].forEach(i => { pxi(g, i, ej + 3, 'P'); pxi(g, mirror(i), ej + 3, 'P'); });
  return { g, eyes };
}

// ---------- side-on flight: generating and dashing ----------

/** A wing seen from the side. th is the angle from straight back: positive raised, negative beating down. */
function sideWing(R: Pt, th: number, sc: number) {
  // Local axes: a runs out along the leading edge, b across it and always downwards, so the membrane
  // hangs below the leading edge at every angle.
  const ux = -Math.cos(th), uy = -Math.sin(th) * 0.92, ul = Math.hypot(ux, uy);
  const u: Pt = [ux / ul, uy / ul];
  let v: Pt = [u[1], -u[0]];
  if (v[1] < 0) v = [-v[0], -v[1]];
  const P = (a: number, b: number): Pt => [R[0] + (u[0] * a + v[0] * b) * sc, R[1] + (u[1] * a + v[1] * b) * sc];
  const E = P(4.2, -0.5), T = P(9.8, -0.2), F1 = P(7.4, 3.0), F2 = P(4.6, 3.9), B = P(0.6, 3.2);
  const edge = [T, F1, F2, B], poly: Pt[] = [R, E];
  edge.forEach((p, i) => { poly.push(p); if (i < 3) poly.push(lerpP(lerpP(p, edge[i + 1]!, 0.5), E, 0.22)); });
  return { R, E, T, F1, F2, poly };
}
function sideWingFn(P: ReturnType<typeof sideWing>, far: boolean): Shape {
  return (x, y) => {
    if (seg(x, y, ...P.R, ...P.E) < 0.62 || seg(x, y, ...P.E, ...P.T) < 0.42) return far ? 'M' : 'W';
    if (!inPoly(x, y, P.poly)) return null;
    if (!far && (seg(x, y, ...P.E, ...P.F1) < 0.24 || seg(x, y, ...P.E, ...P.F2) < 0.24)) return 'D';
    return far ? 'D' : 'M';
  };
}

function sideFrame(mood: 'run' | 'dash', f: number, nf: number): Frame {
  const g = blank(), ph = (2 * Math.PI * f) / nf, dash = mood === 'dash';
  const th = dash ? 0.3 + 0.7 * Math.cos(ph) : 0.2 + 1.05 * Math.cos(ph);
  // The body rises on the downstroke; dashing it flies a unit higher.
  const oy = Math.round(((dash ? -1 : 0) - 0.6 * Math.sin(ph)) * FINE) / FINE;
  const lift = (fn: Shape): Shape => (x, y) => fn(x, y - oy);

  layer(g, sideWingFn(sideWing([17.8, 8.6 + oy], th, 0.82), true));
  // Far horn and far legs, behind the body.
  layer(g, lift((x, y) => {
    if (seg(x, y, 24.7, 4.7, 23.4, 3.3) < 0.34 || seg(x, y, 23.4, 3.3, 22.3, 3.4) < 0.24) return 'D';
    if (ell(x, y, 14.2, 12.9, 1.4, 1.3) || seg(x, y, 13.9, 13.6, 12.6, 14.9) < 0.5 || seg(x, y, 17.6, 12.0, 18.0, 13.6) < 0.46) return 'L';
    return null;
  }));
  // The tail waves behind and ends in a diamond tip.
  const tail = Array.from({ length: 9 }, (_, i) => {
    const t = i / 8;
    return { x: 10.6 - t * 9.4, y: 11.3 + oy + t * 0.6 + (0.4 + 1.3 * t) * Math.sin(t * Math.PI * 1.4 - ph) * (dash ? 0.6 : 1), r: 1.35 * (1 - t) + 0.3 };
  });
  const tip = tail.at(-1)!;
  const spade: Pt[] = [[tip.x - 1.4, tip.y], [tip.x - 0.2, tip.y - 0.85], [tip.x + 0.3, tip.y], [tip.x - 0.2, tip.y + 0.85]];
  layer(g, (x, y) => {
    if (inPoly(x, y, spade)) return 'M';
    const n = nearest(tail, x, y);
    return n.k < 1 ? (n.s > 0.3 * n.r ? 'L' : 'W') : null;
  });
  // Torso, chest, neck, head, horn and back spikes share one silhouette.
  const neck = [{ x: 19.2, y: 10.0, r: 1.6 }, { x: 21.4, y: 8.4, r: 1.3 }, { x: 23.2, y: 6.9, r: 1.1 }];
  const spikes = [11.4, 13.2, 15.0, 16.8].map((sx): Pt[] => {
    const top = 10.9 - 2.4 * Math.sqrt(Math.max(0, 1 - ((sx - 14.8) / 5.0) ** 2));
    return [[sx - 0.65, top + 0.35], [sx - 0.1, top - 0.95], [sx + 0.55, top + 0.35]];
  });
  layer(g, lift((x, y) => {
    if (seg(x, y, 24.0, 4.8, 22.5, 3.7) < 0.42 || seg(x, y, 22.5, 3.7, 21.3, 4.1) < 0.3) return 'M';
    if (spikes.some(p => inPoly(x, y, p))) return 'M';
    const torso = ell(x, y, 14.8, 10.9, 5.0, 2.4) || ell(x, y, 18.6, 10.3, 2.3, 2.1);
    const n = nearest(neck, x, y), inNeck = n.k < 1;
    const head = ell(x, y, 24.7, 6.1, 1.95, 1.5) || ell(x, y, 26.9, 6.7, 1.75, 0.9);
    if (!(torso || inNeck || head)) return null;
    if (head) return y > 6.95 && x > 25.4 ? 'L' : 'W';
    // Belly plates: the lower half light, with upright seams.
    if ((torso && y > 11.6) || (inNeck && n.s < -0.25 * n.r)) return Math.floor(x * FINE + y) % 3 === 0 ? 'M' : 'L';
    return 'W';
  }));
  // Near legs, tucked under the belly in flight.
  layer(g, lift((x, y) => (ell(x, y, 12.4, 12.7, 1.75, 1.5) || seg(x, y, 12.0, 13.6, 10.4, 14.6) < 0.6 || ell(x, y, 9.9, 14.8, 0.95, 0.52)
    || seg(x, y, 18.8, 11.8, 19.6, 13.2) < 0.55 || ell(x, y, 19.9, 13.5, 0.75, 0.5)) && 'W'));
  layer(g, sideWingFn(sideWing([16.8, 9.2 + oy], th, 1.08), false));

  // Eye, blush, nostril, mouth line, claws.
  const Y = (v: number) => Math.floor((v + oy) * FINE), X = (v: number) => Math.floor(v * FINE);
  const eyes = eyeAt(g, X(25.0), Y(5.3));
  pxi(g, X(25.7), Y(6.5), 'P'); pxi(g, X(26.2), Y(6.5), 'P');
  pxi(g, X(28.2), Y(6.2), 'O');
  for (let x = 26.2; x < 28.4; x += 1 / FINE) pxi(g, X(x), Y(7.05), 'D');
  ([[9.0, 15.1], [9.5, 15.2], [20.3, 13.9], [19.8, 14.0]] as const).forEach(([x, y]) => pxi(g, X(x), Y(y), 'D'));
  return { g, eyes };
}

// ---------- animation ----------

/** Frames per cycle. Idle and sleep have fixed cycles; the flight cycles follow the stride. */
export const DRAGON_FRAMES: Record<ClawdMood, number> = { idle: 96, run: 12, dash: 10, sleep: 4 };
/** Seconds per cycle for a mood; flapping keeps pace with the stride as Clawd's legs do. */
export function dragonCycle(mood: ClawdMood, stride: number): number {
  return mood === 'idle' ? 8 : mood === 'sleep' ? 4 : stride * (mood === 'dash' ? 1.4 : 2.8);
}

const cache = new Map<string, Frame>();
function frame(mood: ClawdMood, f: number): Frame {
  const key = `${K}:${mood}:${f}`;
  let hit = cache.get(key);
  if (!hit) {
    const nf = DRAGON_FRAMES[mood];
    hit = mood === 'run' || mood === 'dash' ? sideFrame(mood, f, nf) : frontFrame(mood, f, nf);
    cache.set(key, hit);
  }
  return hit;
}

const Z: Record<number, readonly string[]> = { 2: ['SSSSS', '...S.', '..S..', '.S...', 'SSSSS'], 1: ['SSS', '.S.', 'SSS'] };
const STREAK_ROWS = [7, 10, 13], STREAK_LENGTHS = [5, 7, 4];
const Z_ORIGIN = [21, 2] as const;

/**
 * The grid to show at `time` seconds, with blinking, speed lines and sleep z's laid over the frame.
 * `key` changes only when the picture does; `grid()` builds it, so callers can skip both when it has not.
 * `density` is pixels per design unit: 2 (the fine grid) or 1.
 */
export function dragonPicture(mood: ClawdMood, time: number, stride: number, density: 1 | 2 = FINE): { key: string; grid: () => DragonGrid } {
  const k = density;
  const nf = DRAGON_FRAMES[mood], f = Math.floor((time / dragonCycle(mood, stride)) * nf) % nf;
  const blink = mood !== 'sleep' && time % 4.2 > 4.0;
  const streak = mood === 'dash' ? Math.floor(time / (0.06 / k)) % (4 * k) : -1;
  const zs = mood === 'sleep' ? [0, 1].map(i => ((time / 2.6) + i * 0.5) % 1) : [];
  const zKey = zs.map(p => (p > 0.85 ? 'x' : `${Math.round(p * 3 * k)},${Math.round(p * 6 * k)}`)).join('/');
  const key = `${k}:${mood}:${f}:${blink ? 1 : 0}:${streak}:${zKey}`;
  return {
    key,
    grid: () => {
      const previous = K;
      K = k;
      try { return compose(mood, f, blink, streak, zs); } finally { K = previous; }
    },
  };
}

function compose(mood: ClawdMood, f: number, blink: boolean, streak: number, zs: readonly number[]): DragonGrid {
  const GW = gw(), GH = gh();
  const base = frame(mood, f);
  const grid = base.g.map(row => row.slice());
  if (blink && base.eyes.length) {
    const bottom = Math.max(...base.eyes.map(([, y]) => y));
    for (const [x, y] of base.eyes) grid[y]![x] = y === bottom ? 'O' : 'W';
  }
  if (streak >= 0) {
    STREAK_ROWS.forEach((row, i) => {
      const len = STREAK_LENGTHS[i]! * K, end = K - streak - (i % 2) * K, gy = (row + MT) * K;
      for (let x = end - len; x < end; x++) { const gx = x + ML * K; if (gx >= 0 && !grid[gy]![gx]) grid[gy]![gx] = 'S'; }
    });
  }
  zs.forEach(p => {
    if (p > 0.85) return;
    const ox = (Z_ORIGIN[0] + ML) * K + Math.round(p * 3 * K), oy = (Z_ORIGIN[1] + MT) * K - Math.round(p * 6 * K);
    Z[K]!.forEach((row, y) => [...row].forEach((c, x) => {
      const gx = ox + x, gy = oy + y;
      if (c !== '.' && gx >= 0 && gy >= 0 && gx < GW && gy < GH && !grid[gy]![gx]) grid[gy]![gx] = 'S';
    }));
  });
  return grid;
}

/** Paints a grid onto a canvas at `scale` device pixels per grid pixel, snapping each cell to whole pixels. */
export function paintDragon(ctx: CanvasRenderingContext2D, grid: DragonGrid, scale: number) {
  ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height);
  for (let y = 0; y < grid.length; y++) for (let x = 0; x < grid[y]!.length; x++) {
    const c = grid[y]![x];
    if (!c) continue;
    ctx.fillStyle = DRAGON_PALETTE[c];
    const x0 = Math.round(x * scale), y0 = Math.round(y * scale);
    ctx.fillRect(x0, y0, Math.max(1, Math.round((x + 1) * scale) - x0), Math.max(1, Math.round((y + 1) * scale) - y0));
  }
}
