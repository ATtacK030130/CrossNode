import { TAU, bump, clamp, easeInOut, mix, seg } from './lib-motion.ts';

/**
 * DeepSeek compacting its context: the whale dives, and the deeper it gets the harder the water presses its dots
 * together, until it is a small solid whale. Its breath goes up ahead of it, the bubbles growing as the water lets
 * go of them; the whale follows, unfolds and spouts.
 *
 * Motion only, in the pixels of the 27 x 21 glyph; ui-provider-spinner.tsx draws it.
 */
export const CYCLE = 4.5;
/** Seconds the tail is behind the nose, so that the body bends along its way. */
const BODY = 0.2;
const DEEP = 0.42;
/** Which way the whale looks. */
const AHEAD = -1;

type Swim = { x: number; y: number; turn: number; size: number; press: number };
function swim(u: number): Swim {
  const down = seg(u, 0.25, 1.4), up = seg(u, 2.5, 3.35), depth = down * (1 - up);
  const press = seg(u, 0.25, 1.4) * (1 - seg(u, 2.62, 3.55));
  // Forward into the dive, carried back a little by the current, and forward again to the surface.
  const x = 3.4 * seg(u, 0.3, 1.5) - 6.6 * seg(u, 1.4, 2.7) + 3.2 * seg(u, 2.6, 3.7);
  const breach = -1.5 * bump(u, 3.2, 3.8) + 0.9 * bump(u, 3.7, 4.25);
  return {
    x: AHEAD * x,
    y: 5.4 * depth + breach * 0.8 + 0.5 * bump(u, 1.4, 2.5),
    turn: AHEAD * (0.62 * bump(u, 0.2, 1.4) - 0.6 * bump(u, 2.42, 3.4) + 0.12 * bump(u, 3.4, 4.1)),
    size: mix(1, DEEP, press) * (1 + 0.05 * bump(u, 0, 0.5)) * (1 - 0.09 * bump(u, 3.3, 4.35)),
    press,
  };
}

/** Where the dive takes a dot that belongs at x, y (0..1 across the whale, centre 0.5), `much` of the way. */
export function dived(t: number, x: number, y: number, much: number) {
  const nose = AHEAD < 0 ? x : 1 - x, u = Math.max(0, (t % CYCLE) - BODY * nose), s = swim(u);
  // A swimming tail beats, and harder on the way up.
  const beat = nose ** 1.6 * (0.5 * bump(u, 0.1, 1.5) + 0.75 * bump(u, 2.4, 3.6) + 0.3 * s.press) * Math.sin(TAU * t / 0.62 - nose * 3.4);
  const turn = (s.turn + AHEAD * beat * 0.24) * much, size = mix(1, s.size, much);
  return { x: s.x * much, y: s.y * much, cos: Math.cos(turn) * size, sin: Math.sin(turn) * size, size, press: s.press * much };
}

export type Drop = { x: number; y: number; r: number; al: number; ring: boolean };
const BREATH = [[1.22, 0.6, 1], [1.5, -0.9, 0.75], [1.74, 0.3, 1.2], [2.06, -0.5, 0.85]] as const;
/** Drops of the spout: they leave one after the other, to both sides in turn. */
const SPOUT = Array.from({ length: 11 }, (_, i) => ({ side: (i % 2 ? 1 : -1) * (0.62 + 0.24 * (i % 3)), high: 1.22 - 0.09 * (i % 3) - 0.02 * i, at: 3.2 + 0.05 * i }));

/** The bubbles of the breath, and the spout. */
export function spray(t: number): Drop[] {
  const u = t % CYCLE, out: Drop[] = [];
  BREATH.forEach(([at, side, big], i) => {
    const k = (u - at) / 1.15;
    if (k <= 0 || k >= 1) return;
    const from = swim(at), rise = mix(k, easeInOut(k), 0.3);
    out.push({
      x: 13.5 + from.x + AHEAD * 4 + side * 2 * k + 0.75 * Math.sin(TAU * k * 1.6 + i * 2),
      y: mix(10.5 + from.y - 1.5, 0.4, rise),
      r: big * mix(0.45, 1.75, rise), al: clamp(k * 6) * (1 - seg(k, 0.86, 1)), ring: true,
    });
  });
  for (const { side, high, at } of SPOUT) {
    const w = u - at, k = w / 0.76;
    if (k > 0 && k < 1) out.push({ x: 13.5 + AHEAD * 4.4 + side * 5.6 * k, y: 3.6 - high * 18 * w + 25 * w * w, r: 0.78 * (1 - 0.3 * k), al: clamp((1 - k) * 3), ring: false });
  }
  return out;
}
