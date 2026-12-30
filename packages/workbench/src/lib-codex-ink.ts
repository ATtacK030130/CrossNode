import { TAU, bump, clamp, easeInOut, easeOut, mix, seg } from './lib-motion.ts';

/**
 * Codex compacting its context: the ink point runs out thin into three drops, threads pull them together again, and
 * the ink thickens into one small, dark point that sinks, springs up and runs out anew. Drawn on a 20 x 20 field.
 *
 * This file is motion only; ui-codex-ink.tsx draws it.
 */
/** A stroke with round ends; at zero length a drop. */
export type Blob = { x0: number; y0: number; x1: number; y1: number; r: number };
export type InkPose = {
  blobs: Blob[];
  /** How far apart two edges still run together. */
  sticky: number;
  /** Thin ink is pale, thick ink is solid. */
  ink: number;
  /** How flat it is pressed, about the height `at`; below zero it is drawn tall. */
  flat: number;
  at: number;
};

export const CYCLE = 3.6;
/** The radius of all the ink run out thin, and of the same ink thickened. */
const THIN = 5, THICK = 3.2;
const HOME = [-TAU / 4, -TAU / 4 + TAU / 3, -TAU / 4 + 2 * TAU / 3];
/** Leaves fast, goes a little too far and settles. */
const flung = (x: number) => 1 + 2.4 * (x - 1) ** 3 + 1.4 * (x - 1) ** 2;
/** Hesitates, then falls inwards. */
const drawnIn = (x: number) => mix(x * x, easeInOut(x), 0.35);
const arrives = (i: number) => 2.12 + 0.13 * i;

/** `t` seconds into the compaction; `from` is the radius of the point it starts as. */
export function inkPose(t: number, from = THICK): InkPose {
  const u = t % CYCLE, turn = 0.85 * u + 2.3 * seg(u, 1.2, 2.5);
  const size = mix(mix(THICK, THIN, seg(u, 0, 0.42, easeOut)), THICK, seg(u, 2.3, 2.95));
  const drops = HOME.map((home, i) => {
    const out = seg(u, 0.04, 0.82, flung), back = seg(u, 1.28 + 0.13 * i, arrives(i), drawnIn);
    // The ink itself moves over into the drop, and back into the middle when the drop arrives.
    const share = seg(u, 0.02, 0.4) * (1 - seg(back, 0.62, 1));
    const reach = (6.3 + 0.35 * Math.sin(TAU * u / 1.3 + i * 2)) * out * (1 - back), a = home + turn - 0.5 * back;
    // The thread it left on snaps; a new one feels its way to the middle and pulls.
    const thread = Math.max(1.5 * (1 - seg(u, 0.3, 0.72)), 1.05 * seg(u, 1.12 + 0.13 * i, 1.7 + 0.13 * i)) * clamp(share * 3);
    const grown = seg(u, 1.05 + 0.13 * i, 1.42 + 0.13 * i);
    return { x: Math.cos(a) * reach, y: Math.sin(a) * reach, share, thread, near: u < 0.9 ? 0 : 1 - grown, a };
  });
  const middle = size * Math.sqrt(Math.max(0, 1 - drops.reduce((n, d) => n + d.share, 0) / 3));
  // Every drop that arrives makes the point wobble along the way it came.
  let wx = 0, wy = 0;
  drops.forEach((drop, i) => {
    const v = u - arrives(i) + 0.06;
    if (v <= 0) return;
    const much = 1.15 * Math.exp(-4.4 * v) * Math.sin(13 * v);
    wx += much * Math.cos(2 * drop.a);
    wy += much * Math.sin(2 * drop.a);
  });
  // It sinks under its weight, is pressed flat, and springs up into the next round.
  const sink = 3 * seg(u, 2.68, 3.06, (x) => x * x) - 3 * seg(u, 3.14, CYCLE, easeOut) - 1.1 * bump(u, 3.24, CYCLE);
  const flat = 0.36 * bump(u, 3, 3.3) - 0.2 * bump(u, 3.24, 3.56) - 0.16 * bump(u, 2.76, 3.08);
  const half = Math.hypot(wx, wy), way = Math.atan2(wy, wx) / 2, hx = Math.cos(way) * half, hy = Math.sin(way) * half;
  const radius = mix(from, middle, seg(t, 0, 0.3)) - 0.42 * half, blobs: Blob[] = [];
  if (radius > 0.2) blobs.push({ x0: 10 - hx, y0: 10 + sink - hy, x1: 10 + hx, y1: 10 + sink + hy, r: radius });
  for (const { x, y, share, thread, near } of drops) {
    const r = size * Math.sqrt(share / 3);
    if (r > 0.2) blobs.push({ x0: 10 + x, y0: 10 + y, x1: 10 + x, y1: 10 + y, r });
    if (thread > 0.12 && near < 1) blobs.push({ x0: 10 + x * near, y0: 10 + y * near, x1: 10 + x, y1: 10 + y, r: thread / 2 });
  }
  return { blobs, sticky: 2.6, ink: mix(mix(1, 0.56, seg(u, 0.08, 0.8)), 1, seg(u, 2.05, 2.85)), flat, at: 10 + sink };
}

/** The compaction is over: the ink runs together into the point that the next shape opens from. */
export function inkHome(pose: InkPose, k: number, radius: number): InkPose {
  const q = easeInOut(clamp(k)), to = (v: number) => mix(v, 10, q);
  const blobs = pose.blobs.map((b) => ({ x0: to(b.x0), y0: to(b.y0), x1: to(b.x1), y1: to(b.y1), r: b.r * (1 - 0.3 * q) }));
  return { blobs: [...blobs, { x0: 10, y0: 10, x1: 10, y1: 10, r: radius * q }], sticky: pose.sticky * (1 - q) + 0.01, ink: mix(pose.ink, 1, q), flat: pose.flat * (1 - q), at: to(pose.at) };
}

/** Distance from a point to the edge of the ink; negative inside. */
export function inkEdge({ blobs, sticky, flat, at }: InkPose, px: number, py: number): number {
  const x = 10 + (px - 10) / (1 + flat), y = at + (py - at) * (1 + flat);
  let edge = Infinity;
  for (const { x0, y0, x1, y1, r } of blobs) {
    const dx = x1 - x0, dy = y1 - y0, long = dx * dx + dy * dy;
    const k = long ? clamp(((x - x0) * dx + (y - y0) * dy) / long) : 0;
    const d = Math.hypot(x - x0 - dx * k, y - y0 - dy * k) - r, h = Math.max(0, 1 - Math.abs(edge - d) / sticky);
    edge = Math.min(edge, d) - (h * h * sticky) / 4;
  }
  return edge / (1 + Math.abs(flat));
}
