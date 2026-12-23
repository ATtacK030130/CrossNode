import { TAU, bump, clamp, easeIn, easeInOut, easeOut, mix, seg } from './lib-motion.ts';
import type { LiveState } from './lib-live-row.ts';

/**
 * Claude's working mark: four soft bodies on springs, drawn on a 20 x 20 field. A body is a capsule:
 * at zero length a dot, long it is a stroke. Poses only say where each body wants to be; the springs
 * supply lag, overshoot and stretch, so the motion stays continuous even when the state changes half
 * way through a move. Every change of state passes through one point in the middle.
 *
 * This file is motion only; ui-claude-mark.tsx draws it.
 */
export type MarkState = Exclude<LiveState, 'reply'> | 'gone';

/** Centre, thickness and direction. Direction is stored doubled, because a stroke looks the same upside down. */
export type Body = { x: number; y: number; w: number; qx: number; qy: number };
type Pose = {
  b: Body[];
  /** Seconds each body starts after the one before it. */
  lag?: number;
  ring?: number;
  /** The feather: how far it is open, how far it leans, and whether its nib is on the paper. */
  quill?: number;
  lean?: number;
  pen?: boolean;
  /** Ripples as [radius, line width]. */
  waves?: Array<readonly [number, number] | null>;
};

const body = (x: number, y: number, w: number, angle = 0, half = 0): Body =>
  ({ x, y, w, qx: half * Math.cos(2 * angle), qy: half * Math.sin(2 * angle) });
const four = (make: (index: number) => Body) => [0, 1, 2, 3].map(make);

const LINES = [1, 0.66, 0.88, 0.5, 0.8];
const ROWS = [4.4, 10, 15.6];

const POSES: Record<MarkState, (t: number) => Pose> = {
  /* The star blooms arm by arm, drifts, winds up and folds; every second time it opens as a four-point glint first. */
  think(t) {
    const beat = Math.floor(t / 2.3), u = t - beat * 2.3, glint = beat % 2 === 1, way = glint ? -1 : 1;
    const shut = 1.62, rest = bump(u, 2, 2.3);
    return { b: four((i) => {
      const order = glint ? (i % 2) * 2 + (i >> 1) : i;
      const open = seg(u, order * 0.035, 0.42 + order * 0.035, easeOut) * (1 - seg(u, shut + (3 - order) * 0.03, shut + 0.28 + (3 - order) * 0.03, easeIn));
      const swap = glint ? seg(u, 0.72, 1.12) : 1;
      const length = i % 2 ? mix(0.3, 5.7, swap) : mix(7.7, 6.9, swap);
      const ripple = 0.75 * Math.sin(TAU * u / 0.95 - i * TAU / 4) * open * (i % 2 ? swap : 1); // a breath running round the arms
      const turn = way * (-0.7 * (1 - seg(u, 0, 0.7, easeOut)) + 0.16 * u + 0.95 * seg(u, 1.4, 1.98, easeIn));
      return body(10, 10, mix(3 + 0.9 * rest, 1.85, clamp(open * 2.2)), i * Math.PI / 4 + turn, length * open + ripple);
    }) };
  },
  /* A page of text. Reading the top line rolls it up into a drop; the drop swings round to the foot of the page and
     unrolls as the next line, while the others move up. Two quick lines, then a pause on the third. */
  read(t) {
    const round = Math.floor(t / 3), u = t - round * 3, n = Math.min(2, Math.floor(u / 0.86)), k = round * 3 + n, v = u - n * 0.86;
    const f = clamp((n < 2 ? v : v < 0.2 ? v : Math.max(0.2, v - 0.42)) / 0.86);
    return { b: [0, 1, 2, 0].map((i) => { // three lines; the fourth body rides with the first
      const p = ((i - k) % 3 + 3) % 3, right = 2.9 + 14.2 * LINES[(k + p) % 5]!;
      if (p === 0) {
        const roll = seg(f, 0.2, 0.54), fall = seg(f, 0.54, 1, (x) => mix(x, x * x, 0.45)), q = 1 - fall;
        if (fall <= 0) {
          const left = mix(2.9, right, roll);
          return body((left + right) / 2, ROWS[0]!, mix(2, 4, roll), 0, (right - left) / 2);
        }
        const c0 = q ** 3, c1 = 3 * q * q * fall, c2 = 3 * q * fall * fall, c3 = fall ** 3;
        return body(c0 * right + c1 * Math.max(17.5, right + 3) + c2 * 17 + c3 * 3.6, c0 * ROWS[0]! + c1 * 5.2 + c2 * 17.4 + c3 * ROWS[2]!, 4);
      }
      const out = p === 2 ? seg(f, 0, 0.4, easeOut) : 1, end = mix(3.6, right, out), up = seg(f, 0.4 + p * 0.08, 0.72 + p * 0.08);
      return body((2.9 + end) / 2, mix(ROWS[p]!, ROWS[p - 1]!, up), mix(4, 2, clamp(out * 1.3)), -0.13 * Math.sin(Math.PI * up), (end - 2.9) / 2);
    }), lag: 0 };
  },
  /* Four moons on a tilting orbit: large in front, tiny behind, bunching up and running apart. */
  search(t) {
    const p = TAU * t / 1.8, lead = p + 0.5 * Math.sin(p) + 0.4, gap = 1.2 + 0.34 * Math.sin(TAU * t / 3.6), tilt = 0.5 * Math.sin(TAU * t / 7.2 + 0.5);
    return { b: four((i) => {
      const a = lead - i * gap, near = Math.cos(a), x = 7 * Math.sin(a), y = 2.7 * near;
      return body(10 + x * Math.cos(tilt) - y * Math.sin(tilt), 10 + x * Math.sin(tilt) + y * Math.cos(tilt), (3 + 1.6 * near) * (1.1 - i * 0.1));
    }) };
  },
  /* A caret types three letters in an uneven rhythm, blinks, then runs back and swallows them. */
  edit(t) {
    const u = t % 3.1, stops = [3.5, 7.6, 11.7, 15.9], keys = [0.12, 0.42, 0.86];
    const back = seg(u, 1.98, 2.5), typed = keys.reduce((n, at) => n + seg(u, at, at + 0.2), 0), k = Math.min(2, Math.floor(typed));
    const cx = mix(typed >= 3 ? stops[3]! : mix(stops[k]!, stops[k + 1]!, typed - k), stops[0]!, back);
    const hop = keys.reduce((n, at) => n + bump(u, at, at + 0.22), 0), blink = bump(u, 1.42, 1.72), full = bump(u, 2.3, 2.85);
    const caret = body(cx, 10 + 1.3 * blink, 1.95 + 1.5 * full + 0.5 * blink, Math.PI / 2 + 0.3 * hop - 0.5 * bump(u, 1.98, 2.5), 4.5 - 0.7 * hop - 3.3 * blink - 1.5 * full);
    return { b: [caret, ...keys.map((at, j) => {
      const p = seg(u, at, at + 0.3, easeOut), gone = back > 0 && cx < stops[j]! + 1.2;
      if (p <= 0 || gone) return body(cx, 10, 1.6);
      const land = bump(u, at + 0.24, at + 0.52);
      return body(mix(cx, stops[j]!, p), 12.7 - 5 * Math.sin(Math.PI * p) * (1 - p * 0.3), 3.1 - 0.6 * land, 0, 0.7 * land);
    })], lag: 0 };
  },
  /* A prompt. The chevron draws back and kicks a dot at the cursor, the cursor runs out, and the dot hops home to reload it. */
  run(t) {
    const u = t % 2.5, back = bump(u, 0, 0.42), kick = bump(u, 0.3, 0.62), caught = bump(u, 2.02, 2.4);
    const dx = -1.3 * back + 1.7 * kick - 0.7 * caught, angle = 0.82 + 0.16 * back - 0.2 * kick + 0.1 * caught, l = 3.15, tip = 8.6 + dx;
    const go = seg(u, 0.4, 0.72, (x) => x), home = seg(u, 1.66, 2.06, (x) => mix(x, easeInOut(x), 0.6));
    const reel = 3.8 * seg(u, 2, 2.36), left = mix(11.9, 15.9, seg(u, 1.36, 1.68)) - 4 * seg(u, 2, 2.36);
    const right = Math.max(left, mix(13.6, 17.4, seg(u, 0.7, 1, easeOut)) - reel);
    const [fx, fy] = home > 0 ? [mix(16.6, tip, home), mix(14.3, 10, home) - 6.2 * Math.sin(Math.PI * home)]
      : go >= 1 ? [(left + right) / 2, 14.3] : [mix(tip, 12.8, go), mix(10, 14.3, go) - 2.6 * Math.sin(Math.PI * go)];
    return { b: [
      body(tip - l * Math.cos(angle), 10 - l * Math.sin(angle), 2, angle, l),
      body(tip - l * Math.cos(angle), 10 + l * Math.sin(angle), 2, -angle, l),
      body((left + right) / 2, 14.3, 2 + 0.5 * bump(u, 0.68, 0.9), 0, (right - left) / 2),
      body(fx!, fy!, go > 0 && home < 1 && (go < 1 || home > 0) ? 2.9 : 2),
    ] };
  },
  /* A feather writing by hand. At the end of the line the ink runs together into a drop, the drop rolls back,
     and the nib catches it and starts again. */
  compose(t) {
    const u = t % 3.1, w = clamp((u - 0.25) / 1.45), p = w + 0.03 * Math.sin(w * TAU * 2), lift = seg(u, 1.78, 2.3), s = Math.sin(w * TAU * 2);
    const arc = Math.sin(Math.PI * lift), dip = bump(u, 2.56, 2.86), busy = w > 0 && w < 1 ? 1 : 0;
    const nib = body(mix(2.8 + 6.5 * p, 2.8, lift), 15.9 - 1.9 * s * clamp(w * 6) * (1 - 0.55 * w) * clamp((1 - w) * 6) - 2.6 * arc + 0.9 * dip, 1.5);
    const pool = seg(u, 1.72, 2.02, easeOut), roll = seg(u, 2.06, 2.58, (x) => mix(x, easeInOut(x), 0.7));
    const drop = pool > 0 && roll < 1 ? body(mix(9.3, 2.8, roll), 16.6, mix(1.4, 3.5, pool)) : nib;
    return { b: [nib, nib, nib, drop], quill: 1 - 0.1 * dip, pen: u > 0.25 && u < 1.72,
      lean: (0.13 * Math.sin(w * TAU * 2 + 0.9) + 0.02) * busy - 0.34 * arc + 0.24 * dip };
  },
  /* Your turn: a knock. The point beats twice, each beat sends out a ripple and nudges the ring. */
  wait(t) {
    const u = t % 2.6, hit = bump(u, 0.1, 0.34) + 0.75 * bump(u, 0.4, 0.62);
    const wave = (at: number, big: number) => {
      const k = clamp((u - at) / 0.85);
      return k > 0 && k < 1 ? [mix(2.6, 9.6, easeOut(k)), big * (1 - k) ** 1.4] as const : null;
    };
    return { b: four(() => body(10, 10, 4.6 + 2.6 * hit - 1.2 * bump(u, 0, 0.12))),
      ring: 7.4 + 0.9 * bump(u, 0.26, 0.5) + 0.6 * bump(u, 0.56, 0.8), waves: [wave(0.2, 1.5), wave(0.5, 1.2)] };
  },
  gone: () => ({ b: four(() => body(10, 10, 0)) }),
};

const NEAR: Pose = { b: four(() => body(10, 10, 4)) }; // slightly swollen as everything lands in it
const HOME: Pose = { b: four(() => body(10, 10, 3.1)) };
/** Seconds into each state that show it plainly when motion is reduced. */
const STILL: Record<MarkState, number> = { think: 1.3, read: 0.16, search: 1.05, edit: 1.3, run: 1.2, compose: 1.5, wait: 2.4, gone: 2 };
/** Seconds everything takes to gather in the middle before a new state opens. */
const GATHER = 0.14;
const SUBSTEP = 1 / 240;
const KEYS = ['x', 'y', 'w', 'qx', 'qy'] as const;

type Extra = { ring: number; quill: number; lean: number; bend: number; curl: number };
const noExtra = (): Extra => ({ ring: 0, quill: 0, lean: 0, bend: 0, curl: 0 });

export class MarkMotion {
  state: MarkState;
  bodies: Array<Body & { v: Body }> = [];
  extra: Extra = noExtra();
  waves: NonNullable<Pose['waves']> = [];
  /** The ink line: the path the nib really took, so it always starts exactly at the tip. */
  trail: Array<[number, number]> = [];
  private pull = noExtra();
  private t = 0;
  private age = 0;
  private gather = 0;
  private eaten = 0;

  constructor(state: MarkState) {
    this.state = state;
    this.reset();
  }

  private reset() {
    this.bodies = HOME.b.map((home) => ({ ...home, v: { x: 0, y: 0, w: 0, qx: 0, qy: 0 } }));
    this.extra = noExtra();
    this.pull = noExtra();
    this.waves = [];
    this.trail = [];
    this.t = this.age = this.gather = this.eaten = 0;
  }

  go(state: MarkState) {
    if (state === this.state) return;
    this.state = state;
    this.gather = GATHER;
    for (const b of this.bodies) { // a little swirl on the way in
      b.v.x += (10 - b.y) * 9;
      b.v.y -= (10 - b.x) * 9;
    }
  }

  /** The one frame that stands for a state when motion is reduced. */
  hold(state: MarkState) {
    this.state = state;
    this.reset();
    this.advance(STILL[state]);
  }

  advance(seconds: number) {
    for (let left = seconds; left > 1e-6; left -= SUBSTEP) this.step(Math.min(left, SUBSTEP));
  }

  private step(h: number) {
    const inward = this.gather > 0;
    if (inward) {
      this.gather -= h;
      if (this.gather <= 0) this.t = this.age = 0;
    } else {
      this.t += h;
      this.age += h;
    }
    const to = inward ? NEAR : POSES[this.state](this.t);
    // Loose while the shape opens, firm once it is there.
    const firm = clamp((this.age - 0.3) / 0.25), om = inward ? 36 : mix(25, 42, firm), damping = inward ? 0.82 : mix(0.675, 0.8, firm);
    this.bodies.forEach((b, i) => {
      const goal = (!inward && this.age < i * (to.lag ?? 0.02) ? HOME : to).b[i]!;
      for (const key of KEYS) {
        b.v[key] += (om * om * (goal[key] - b[key]) - 2 * damping * om * b.v[key]) * h;
        b[key] += b.v[key] * h;
      }
    });
    const spring = (key: keyof Extra, goal: number, o: number, d: number) => {
      this.pull[key] += (o * o * (goal - this.extra[key]) - 2 * d * o * this.pull[key]) * h;
      this.extra[key] += this.pull[key] * h;
    };
    spring('ring', to.ring ?? 0, inward ? 30 : 19, inward ? 1 : 0.5);
    spring('quill', to.quill ?? 0, inward ? 34 : 13, 1);
    // The two halves of the feather catch the air separately, so they open and ruffle when it swings.
    const nib = this.bodies[0]!, air = clamp(-nib.v.x * 0.1 - nib.v.y * 0.05, -3.4, 3.4);
    spring('lean', to.lean ?? 0, 19, 0.5);
    spring('bend', air, 15, 0.36);
    spring('curl', air * 1.25, 10.5, 0.3);
    this.waves = to.waves ?? [];
    if (to.pen && this.age > 0.3) {
      const last = this.trail.at(-1);
      if (!last || Math.hypot(nib.x - last[0], nib.y - last[1]) > 0.12) this.trail.push([nib.x, nib.y]);
    } else if (this.trail.length) {
      this.eaten += h * (inward ? 700 : 420);
      for (; this.eaten >= 1; this.eaten--) this.trail.shift();
    }
  }
}
