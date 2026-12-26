import { TAU, bump, clamp, easeIn, easeInOut, easeOut, mix, seg } from './lib-motion.ts';
import type { LiveState } from './lib-live-row.ts';

/**
 * ZCode's working mark: forty dots on a 20 x 20 field. ZCode's own app shows a dotted sphere that gathers into
 * a dotted Z while it works; here the same dots also rearrange into the shape of each operation. A pose says
 * where every dot is at a moment; a change of state only carries the dots across, each to the nearest free place.
 *
 * This file is motion only; ui-zcode-dots.tsx draws it. lib-zcode-mascot.ts carries its own dots the same way.
 */
export type DotsState = Exclude<LiveState, 'pack'> | 'gone';
/** Centre, radius, opacity, and how far the colour has gone from the base tone to the bright one. */
export type Dot = { x: number; y: number; r: number; a: number; lit: number };

export const COUNT = 40;
export const dot = (x: number, y: number, r: number, a: number, lit = 0): Dot => ({ x, y, r, a, lit });
const hidden = (x = 10, y = 10): Dot => dot(x, y, 0.3, 0);
const fill = (dots: Dot[]) => {
  while (dots.length < COUNT) dots.push(hidden());
  return dots;
};
/** 1 inside the edge, 0 a soft step beyond it. */
const within = (distance: number, edge: number, soft = 1.6) => clamp((edge - distance) / soft + 0.5);
const column = (c: number) => 1.25 + 2.5 * c;
const ROWS = [3.25, 7.75, 12.25, 16.75];

/** The Z of ZCode's loader, column by row: two bars, each with a break where the slash passes, as in the logo. */
const Z_ROWS = [[0, 1, 2, 3, 5, 6, 7], [4, 5, 6], [3, 4, 5], [3, 4], [2, 3, 4], [1, 2, 3], [0, 1, 2, 4, 5, 6, 7]];
export const Z = Z_ROWS.flatMap((columns, row) => columns.map((c) => ({
  x: column(c), y: 2.5 + 2.5 * row, row,
  /** Where a pen writing the letter would be, 0..1. */
  pen: row === 0 ? 0.3 * c / 7 : row === 6 ? 0.7 + 0.3 * c / 7 : 0.3 + 0.4 * row / 6,
})));
/** The letter's places, spread evenly over the sphere; the other dots fade while it stands. */
const Z_OF = new Map(Z.map((place, j) => [Math.floor(j * COUNT / Z.length), place]));

export const SPHERE = Array.from({ length: COUNT }, (_, i) => {
  const y = 1 - 2 * (i + 0.5) / COUNT, ring = Math.sqrt(1 - y * y), turn = Math.PI * (3 - Math.sqrt(5)) * i;
  return [Math.cos(turn) * ring, y, Math.sin(turn) * ring] as const;
});
const TILT = [Math.cos(0.38), Math.sin(0.38)] as const;

/** A sheet of paper with a turned-down corner, clockwise from the top left, and the lines of text on it. */
const SHEET = [[4, 2], [6.1, 2], [8.2, 2], [10.3, 2], [12.2, 2], [14.1, 3.9], [16, 5.8], [12.2, 5.8], [16, 8.2], [16, 10.6], [16, 13], [16, 15.4],
  [16, 18], [13.6, 18], [11.2, 18], [8.8, 18], [6.4, 18], [4, 18], [4, 15.7], [4, 13.4], [4, 11.1], [4, 8.8], [4, 6.5], [4, 4.2]] as const;
const GLANCE = 0.055;
const TEXT = [4, 3, 4, 2].flatMap((length, row, all) => Array.from({ length }, (_, c) => ({
  x: 6.9 + 2.07 * c, y: 8.2 + 2.45 * row, at: GLANCE * (all.slice(0, row).reduce((sum, n) => sum + n, 0) + c) + 0.08 * row,
})));
/** For each place, the one that takes its spot when the sheet has turned round, so that a turn moves every dot smoothly. */
const facing = (places: Array<readonly [number, number]>) => {
  const other: number[] = [];
  places.flatMap((a, i) => places.slice(i).map((b, k) => [Math.hypot(20 - a[0] - b[0], 3 * (a[1] - b[1])), i, i + k] as const))
    .sort((a, b) => a[0] - b[0])
    .forEach(([, i, j]) => { if (other[i] === undefined && other[j] === undefined) { other[i] = j; other[j] = i; } });
  return other;
};
const SHEET_BACK = facing([...SHEET]), TEXT_BACK = facing(TEXT.map(({ x, y }) => [x, y]));
const TURN_AT = 1.12, PAGE = 1.66;

/** Four lines of code: where each starts, and its two lengths, before and after a rewrite. */
const CODE = [[0, 4, 6], [1, 6, 4], [2, 5, 3], [0, 3, 5]] as const;
const VISITS = [0, 1, 2, 3, 2, 1];
const REWRITE = 1.5;
const KEYS = [0, 0.1, 0.26, 0.36, 0.54];
/** Opacity of the lines nobody is working on. */
const REST = 0.48;

/** The direction of the logo's slash. */
const SLASH = [0.576, -0.817] as const;
const LANES = [{ at: -5.7, v: 23, from: 3 }, { at: -1.9, v: 29, from: 13 }, { at: 1.9, v: 26, from: 0 }, { at: 5.7, v: 21, from: 9 }];

const POSES: Record<Exclude<DotsState, 'compose'>, (t: number) => Dot[]> = {
  /* A turning sphere. Every few seconds it gathers into the Z, a light writes through the letter, and it opens again. */
  think(t) {
    const u = t % 7.4, angle = TAU * t / 3.4, cos = Math.cos(angle), sin = Math.sin(angle);
    return SPHERE.map(([sx, sy, sz], i) => {
      const x = sx * cos + sz * sin, z = sz * cos - sx * sin;
      const y = sy * TILT[0] - z * TILT[1], near = (sy * TILT[1] + z * TILT[0] + 1) / 2;
      const place = Z_OF.get(i), late = (place?.row ?? 3) * 0.045;
      const k = seg(u, 3.5 + late, 4.3 + late) * (1 - seg(u, 5.9 + late, 6.5 + late));
      const ball = dot(10 + 8.7 * x, 10 - 8.7 * y, mix(0.45, 1.18, near), mix(0.24, 1, near), 0.8 * near ** 2);
      if (!place) return { ...ball, a: ball.a * (1 - k) };
      const swing = 1.1 * Math.sin(Math.PI * k) * (i % 2 ? 1 : -1);
      const light = bump(u, 4.45 + 0.8 * place.pen, 4.85 + 0.8 * place.pen);
      return dot(mix(ball.x, place.x, k) + swing, mix(ball.y, place.y, k) + swing * 0.6,
        mix(ball.r, 0.9 + 0.22 * light, k), mix(ball.a, 0.9, k), mix(ball.lit, 0.35 + 0.65 * light, k));
    });
  },
  /* A file. Its lines light up word by word; then the sheet spins round and the next page faces the reader. */
  read(t) {
    const n = Math.floor(t / PAGE), u = t - n * PAGE, k = seg(u, TURN_AT, PAGE), angle = Math.PI * k, hop = Math.sin(angle);
    const put = (from: readonly [number, number], to: readonly [number, number], r: number, a: number, lit: number) => {
      const x = mix(from[0] - 10, 10 - to[0], k), z = x * Math.sin(angle), near = 1 + 0.03 * z;
      return dot(10 + x * Math.cos(angle) * near, 10 + (mix(from[1], to[1], k) - 10) * near - 0.9 * hop, r * near, a * mix(1, clamp(0.75 + 0.05 * z), hop), lit);
    };
    const dots = SHEET.map((_, i) => {
      const [now, next] = n % 2 ? [SHEET_BACK[i]!, i] : [i, SHEET_BACK[i]!];
      return put(SHEET[now]!, SHEET[next]!, 0.88, 0.8, 0.1 + 0.4 * hop);
    });
    TEXT.forEach((_, i) => {
      const [now, next] = n % 2 ? [TEXT_BACK[i]!, i] : [i, TEXT_BACK[i]!], a = TEXT[now]!, b = TEXT[next]!;
      const read = seg(u, a.at, a.at + 0.09) * (1 - k), fresh = read * (1 - seg(u, a.at + 0.12, a.at + 0.55));
      dots.push(put([a.x, a.y], [b.x, b.y], mix(0.6, 0.92, read) + 0.28 * fresh, mix(0.42, 0.95, read), 0.5 * read + 0.5 * fresh));
    });
    return fill(dots);
  },
  /* A lens drifting over lines of text, which run past beneath it and swell in its middle. */
  search(t) {
    const p = TAU * t / 3.2, cx = 8.1 + 0.9 * Math.cos(p), cy = 8.1 + 0.8 * Math.sin(p);
    const dots: Dot[] = [];
    for (let i = 0; i < 16; i++) {
      const a = TAU * i / 16 + 0.39, glint = Math.max(0, Math.cos(a - TAU * t / 1.5)) ** 4;
      dots.push(dot(cx + 6.4 * Math.cos(a), cy + 6.4 * Math.sin(a), 0.82 + 0.25 * glint, 0.8 + 0.2 * glint, 0.2 + 0.8 * glint));
    }
    for (let i = 0; i < 4; i++) {
      const reach = (8.15 + 1.75 * i) * Math.SQRT1_2;
      dots.push(dot(cx + reach, cy + reach, 1.05, 1, 0.5));
    }
    for (let row = 0; row < 3; row++) for (let c = 0; c < 6; c++) {
      const y = (row - 1) * 2.9, x = (((c * 2.6 + row * 1.3 - t * (row === 1 ? 6.5 : 5)) % 15.6) + 15.6) % 15.6 - 7.8;
      const off = Math.hypot(x, y), close = clamp(1 - off / 4.6);
      dots.push(dot(cx + x, cy + y, 0.5 + 0.75 * close, within(off, 4, 1.4) * mix(0.45, 1, close), close));
    }
    return fill(dots);
  },
  /* Lines of code. The caret runs back over one, the old dots drop out, and it types the line anew. */
  edit(t) {
    const n = Math.floor(t / REWRITE), u = t - n * REWRITE, now = VISITS[n % 6]!, next = VISITS[(n + 1) % 6]!;
    const done = [0, 0, 0, 0];
    for (let i = 0; i < n % 12; i++) done[VISITS[i % 6]!]!++;
    const dots: Dot[] = [], ends = CODE.map(([, a, b], row) => (done[row]! % 2 ? b : a));
    const [indent, a, b] = CODE[now]!, old = ends[now]!, fresh = old === a ? b : a, typed = fresh - 1;
    const at = (key: number) => 0.46 + (key < KEYS.length ? KEYS[key]! : KEYS.at(-1)! + 0.1);
    const back = seg(u, 0.06, 0.36, (x) => x);
    let head = mix(old, 1, back);
    for (let key = 0; key < typed; key++) head += seg(u, at(key), at(key) + 0.09, easeOut);
    const go = seg(u, REWRITE - 0.26, REWRITE);
    for (let row = 0; row < 4; row++) for (let c = 0; c < 8; c++) {
      const start = CODE[row]![0], x = column(Math.min(7, start + c)), y = ROWS[row]!; // unused places stay in the field
      if (row !== now) {
        dots.push(c < ends[row]! ? dot(x, y, 0.9, REST) : hidden(x, y));
        continue;
      }
      const struck = 0.06 + 0.3 * (old - c - 0.5) / Math.max(1, old - 1), landed = at(c - 1);
      if (c === 0) dots.push(dot(x, y, 0.9, mix(REST, 0.95, seg(u, 0, 0.15) - go)));
      else if (c < old && u < struck) dots.push(dot(x, y, 0.9, mix(REST, 0.95, seg(u, 0, 0.15))));
      else if (c < old && u < struck + 0.2) { // struck out: it drops from the line
        const fall = (u - struck) / 0.2;
        dots.push(dot(x + 0.5 * fall, y + 2.6 * easeIn(fall) + 0.6 * fall, 0.9 - 0.4 * fall, 0.95 * (1 - fall)));
      } else if (c <= typed && u >= landed) {
        const fresher = 1 - seg(u, landed, landed + 0.4, easeOut);
        dots.push(dot(x, y, 0.9 + 0.4 * fresher, mix(0.95, REST, go), Math.max(fresher, 0.35 * (1 - go))));
      } else dots.push(hidden(x, y));
    }
    const [toIndent] = CODE[next]!, cx = mix(column(indent + head), column(toIndent + ends[next]!), go) - 0.35;
    const cy = mix(ROWS[now]!, ROWS[next]!, go);
    for (let i = 0; i < 4; i++) dots.push(dot(cx, cy + (i - 1.5) * 1.35, 0.8, 1, 1));
    return fill(dots);
  },
  /* Execution: the dots race along the slash of the logo in four lanes, each a run of comets. */
  run(t) {
    const dots: Dot[] = [];
    for (const { at, v, from } of LANES) {
      // Out of sight by `out`; dots wait there, so that a change of state never sends one far outside the field.
      const half = Math.sqrt(9.9 ** 2 - at ** 2), span = 2 * half + 9, out = half + 0.9;
      for (let i = 0; i < 10; i++) {
        const comet = i < 5 ? 0 : 1, tail = i % 5;
        const s = Math.max(-out, Math.min(out, ((t * v + from + comet * span / 2) % span) - half - tail * 1.9));
        const inside = within(Math.abs(s), half - 0.6, 3);
        dots.push(dot(10 + at * -SLASH[1] + s * SLASH[0], 10 + at * SLASH[0] + s * SLASH[1],
          mix(1.2, 0.55, tail / 4) * mix(0.45, 1, inside), inside * mix(1, 0.34, tail / 4), (1 - tail / 4) ** 2));
      }
    }
    return dots;
  },
  /* The answer: a cloth of four strands waving to the right, bright along its crest. */
  reply(t) {
    const dots: Dot[] = [];
    for (let row = 0; row < 4; row++) for (let c = 0; c < 10; c++) {
      const phase = 0.66 * c - 5 * t + 0.3 * row, crest = (1 + Math.sin(phase + 0.5)) / 2;
      dots.push(dot(1 + 2 * c, 10 + (row - 1.5) * 3 - 2.6 * Math.sin(phase), mix(0.5, 1.12, crest), mix(0.34, 1, crest), crest ** 2));
    }
    return dots;
  },
  /* Your turn: the Z stands still and only breathes, as ZCode's logo does on its start screen. */
  wait(t) {
    const breath = (1 + Math.cos(TAU * t / 1.8)) / 2;
    return fill(Z.map(({ x, y }) => dot(x, y, 0.95, mix(0.4, 1, breath), 0.5 * breath)));
  },
  gone: () => fill([]),
};

const poseOf = (state: DotsState) => POSES[state === 'compose' ? 'edit' : state];
/** Seconds into each state that show it plainly when motion is reduced. */
const STILL: Record<DotsState, number> = { think: 5.8, read: 0.5, search: 0.2, edit: 1.1, compose: 1.1, run: 0.3, reply: 0.15, wait: 0, gone: 0 };
/** Seconds one dot takes to its new place, and by how much the last ones start after the first. */
const MOVE = 0.3, SPREAD = 0.08;
export const ARRIVE = MOVE + SPREAD;

export type Pose = (t: number) => Dot[];
/** How dots cross to their next places: seconds for one, seconds between the first and the last to leave, and the bow of their way. */
export type Crossing = {
  move: number; spread: number; bow: number;
  /** Leave in order from left to right and meet places that hold still, instead of in no order and in motion. */
  sweep?: boolean;
};

/** Dots that hold one pose at a time and flow across to the next. Every pose has the same number of dots. */
export class DotFlow<S extends string> {
  state: S;
  dots: Dot[];
  /** Which place of the pose each dot holds. */
  private place: number[];
  /** A change of state under way: where each dot was, where its place will be on arrival, and how fast that moves. */
  private move: { from: Dot[]; to: Dot[]; drift: Array<readonly [number, number]> } | null = null;
  protected crossing: Crossing = { move: MOVE, spread: SPREAD, bow: 0.14 };
  private t = 0;
  private poseOf: (state: S) => Pose;
  private still: Record<S, number>;

  constructor(state: S, poseOf: (state: S) => Pose, still: Record<S, number>) {
    this.state = state;
    this.poseOf = poseOf;
    this.still = still;
    this.dots = poseOf(state)(0);
    this.place = this.dots.map((_, i) => i);
  }

  /** Seconds since the last change of state. */
  get elapsed() { return this.t; }

  go(state: S) {
    if (state === this.state) return;
    const pose = this.poseOf(state), same = pose === this.poseOf(this.state);
    this.state = state;
    if (same) return;
    const { move, spread, sweep } = this.crossing, arrive = move + spread;
    const goals = pose(arrive), soon = sweep ? goals : pose(arrive + 0.01);
    this.assign(goals);
    this.t = 0;
    this.move = {
      from: this.dots, to: this.place.map((j) => goals[j]!),
      // Only a place that is plainly seen is met in motion, and not one that just then goes round from end to start.
      drift: this.place.map((j) => {
        const vx = (soon[j]!.x - goals[j]!.x) / 0.01, vy = (soon[j]!.y - goals[j]!.y) / 0.01;
        return goals[j]!.a > 0.3 && Math.hypot(vx, vy) < 60 ? [vx, vy] : [0, 0];
      }),
    };
  }

  /** Shortest ways first, so the dots flow across instead of crossing each other; seen dots go to seen places. */
  private assign(goals: Dot[]) {
    const pairs: Array<readonly [cost: number, dot: number, place: number]> = [];
    this.dots.forEach((d, i) => goals.forEach((goal, j) =>
      pairs.push([Math.hypot(d.x - goal.x, d.y - goal.y) + (d.a > 0.1 === goal.a > 0.1 ? 0 : 30), i, j])));
    pairs.sort((a, b) => a[0] - b[0]);
    const taken = new Set<number>(), settled = new Set<number>();
    for (const [, i, j] of pairs) {
      if (settled.has(i) || taken.has(j)) continue;
      this.place[i] = j;
      settled.add(i);
      taken.add(j);
    }
  }

  /** The one frame that stands for a state when motion is reduced. */
  hold(state: S) {
    this.state = state;
    this.move = null;
    this.t = this.still[state];
    this.place = this.place.map((_, i) => i);
    this.dots = this.poseOf(state)(this.t);
  }

  advance(seconds: number) {
    // The first frame of a loop can carry a time slightly before the moment it was asked for.
    this.t += Math.max(0, seconds);
    const { move } = this, { move: time, spread, bow: bend, sweep } = this.crossing, left = this.t - time - spread;
    if (!move || left >= 0) {
      const goals = this.poseOf(this.state)(this.t);
      this.move = null;
      this.dots = this.place.map((j) => goals[j]!);
      return;
    }
    this.dots = move.from.map((a, i) => {
      const b = move.to[i]!, start = spread * (sweep ? clamp(b.x / 20) : i / this.dots.length), k = seg(this.t, start, start + time, easeInOut);
      // The place is met in motion; on the way there, a slight bow to alternate sides.
      const bx = b.x + move.drift[i]![0] * left, by = b.y + move.drift[i]![1] * left;
      const bow = Math.sin(Math.PI * k) * bend * (i % 2 ? 1 : -1), dx = bx - a.x, dy = by - a.y;
      return dot(mix(a.x, bx, k) - dy * bow, mix(a.y, by, k) + dx * bow, mix(a.r, b.r, k), mix(a.a, b.a, k), mix(a.lit, b.lit, k));
    });
  }
}

export class DotsMotion extends DotFlow<DotsState> {
  constructor(state: DotsState) {
    super(state, poseOf, STILL);
  }
}
