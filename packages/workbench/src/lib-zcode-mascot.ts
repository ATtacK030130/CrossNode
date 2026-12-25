import { TAU, bump, clamp, easeIn, easeOut, mix, seg } from './lib-motion.ts';
import { ARRIVE, DotFlow, SPHERE, Z as LETTER, dot, type Crossing, type Dot, type Pose } from './lib-zcode-dots.ts';

/**
 * ZCode's companion on an empty conversation: the dotted Z of its working mark, standing on the composer. Its dots
 * rearrange into small scenes and always come back to the letter. Every scene has to be told at a glance, so each
 * is a plain picture on the letter's own grid, moving the way the real thing moves.
 *
 * This file is motion only; ui-zcode-mascot.tsx draws it.
 */
export type MascotScene = 'light' | 'code' | 'coffee' | 'snake' | 'hourglass' | 'rain' | 'roll' | 'rocket' | 'heart' | 'fireworks' | 'bounce';
export type MascotState = MascotScene | 'arrive' | 'z';

/** What the canvas shows: the letter is 20 wide and stands on 19.3, with room to its left and above it. Its right edge is the composer's. */
export const MASCOT_BOX = { left: -14, top: -8.7, width: 38, height: 28 } as const;
/** The pictures it shows by itself; between two of them only a light runs through the letter. */
export const IDLE_SCENES: readonly MascotScene[] = ['code', 'coffee', 'snake', 'hourglass', 'rain', 'roll'];
export const CLICK_SCENES: readonly MascotScene[] = ['rocket', 'heart', 'fireworks', 'bounce'];

const N = 72;
const X = (c: number) => 1.25 + 2.5 * c, Y = (row: number) => 3.2 + 2.5 * row;
const GROUND = Y(6), PLAIN = 0.12;
const Z = LETTER.map(({ x, y, pen }) => ({ x, y: y + 0.7, pen }));
/** Dots a scene has no use for wait unseen behind the letter. */
const rest = (dots: Dot[]) => {
  while (dots.length < N) {
    const { x, y } = Z[dots.length % Z.length]!;
    dots.push(dot(x, y, 0.3, 0));
  }
  return dots;
};
/** A picture on the grid: `#` a dot, `o` a bright one. The first character is at column `left` and row `top`. */
const picture = (left: number, top: number, rows: string[]) => rows.flatMap((line, row) => [...line].flatMap((mark, c) =>
  (mark === '#' || mark === 'o' ? [{ x: X(left + c), y: Y(top + row), lit: mark === 'o' ? 1 : PLAIN }] : [])));
const linear = (x: number) => x;

/** The sphere, moved by `dx`, lifted by `up`, rolled in the plane and pressed flat against the ground by `squash`. */
const ball = (dx: number, up: number, roll: number, spin = 0, squash = 0) => {
  const cr = Math.cos(roll), sr = Math.sin(roll), cs = Math.cos(spin), ss = Math.sin(spin);
  return rest(SPHERE.map(([bx, by, bz]) => {
    const sx = bx * cs + bz * ss, sz = bz * cs - bx * ss, near = (sz + 1) / 2;
    const x = (sx * cr - by * sr) * (1 + 0.7 * squash), y = (sx * sr + by * cr) * (1 - squash);
    return dot(10 + dx + 7.4 * x, GROUND - 7.4 * (1 - squash) - up + 7.4 * y, mix(0.5, 1.15, near), mix(0.25, 1, near), 0.8 * near ** 2);
  }));
};
const arc = (t: number, from: number, to: number, height: number) => {
  const k = (t - from) / (to - from);
  return k < 0 || k > 1 ? 0 : 4 * height * k * (1 - k);
};
const letter = (light: number) => rest(Z.map(({ x, y, pen }) => {
  const glow = clamp(1 - Math.abs(light - pen) / 0.17);
  return dot(x, y, 0.98 + 0.28 * glow, 1, PLAIN + (1 - PLAIN) * glow);
}));

const PROMPT = picture(-1, 1, ['##..', '.##.', '..##', '.##.', '##..']);

const CUP = picture(0, 2, ['.oooooo..', '.########', '.######.#', '.########', '.######..']);

/** The way the snake crawls, corner to corner, in columns and rows. */
const CORNERS = [[8, 6], [-3, 6], [-3, 3], [3, 3], [3, 0], [8, 0]] as const;
const PATH = CORNERS.flatMap(([c, r], i) => {
  const next = CORNERS[i + 1];
  if (!next) return [[c, r] as const];
  const steps = Math.abs(next[0] - c) + Math.abs(next[1] - r);
  return Array.from({ length: steps }, (_, k) => [c + Math.sign(next[0] - c) * k, r + Math.sign(next[1] - r) * k] as const);
});
const onPath = (s: number) => {
  const i = Math.max(0, Math.min(PATH.length - 1, Math.floor(s))), a = PATH[i]!, b = PATH[Math.min(PATH.length - 1, i + 1)]!, k = clamp(s - i);
  return [X(mix(a[0], b[0], k)), Y(mix(a[1], b[1], k))] as const;
};
const FOOD = [11, 17, 23];

const GLASS = picture(0.5, -2, ['#######', '#.....#', '.#...#.', '..#.#..', '...#...', '..#.#..', '.#...#.', '#.....#', '#######']);
const WAIST = Y(2);
/** Grains above the waist, in the order they leave, and below it, in the order they fill. */
const SAND = picture(0.5, -1, ['.ooooo.', '..ooo..', '...o...']);
const HEAP = [...picture(0.5, 5, ['.ooooo.']), ...picture(0.5, 4, ['..ooo..']), ...picture(0.5, 3, ['...o...'])];
const FALL_FROM = 0.55, FALL_EACH = 0.17, FALL = 0.42, FLIP = FALL_FROM + FALL_EACH * SAND.length + FALL + 0.15;

const CLOUD = picture(0, -2, ['..###...', '.######.', '########', '.######.']);
const DROPS = [[1.3, 0], [2.4, 0.5], [3.5, 0.17], [4.6, 0.67], [5.7, 0.33], [6.8, 0.84]] as const;

const ROCKET = picture(1.5, -2, ['..#..', '.###.', '.#o#.', '.###.', '.###.', '#####', '#...#']);
const HEART = picture(0.5, 0, ['.##.##.', '#o#####', '#######', '.#####.', '..###..', '...#...']);

/** Where a rocket of the fireworks opens, how wide, and when it is lit. */
const SHELLS = [{ x: 12, y: 1.6, reach: 9.6, at: 0.4 }, { x: -2.5, y: 3.6, reach: 7, at: 1.05 }];
const CLIMB = 0.45, RAYS = 12, RINGS = 3;

const POSES: Record<MascotState, Pose> = {
  z: () => letter(-1),
  /* The dotted ball rolls in from the right; from there it gathers into the letter. */
  arrive(t) {
    const dx = 26 * (1 - seg(t, 0, 1.1, easeOut));
    return ball(dx, 0, dx / 7.4);
  },
  /* A light writes the letter. */
  light: (t) => letter(mix(-0.2, 1.2, seg(t, 0.1, 1.3, linear))),
  /* A prompt with its cursor blinking. */
  code(t) {
    const on = t < 0.75 || (t - 0.75) % 0.7 > 0.32;
    return rest([...PROMPT.map((p) => dot(p.x, p.y, 1.05, 1, p.lit)), ...[4, 5, 6, 7].map((c) => dot(X(c), Y(5), 1.05, on ? 1 : 0, 0.9))]);
  },
  /* A cup of coffee, steaming. */
  coffee(t) {
    const dots = CUP.map((p) => dot(p.x, p.y, 1.05, 1, p.lit));
    for (const [side, x] of [X(2.4), X(4.6)].entries()) for (let i = 0; i < 5; i++) {
      const p = (t * 0.5 + i / 5 + side * 0.1) % 1;
      dots.push(dot(x + 1.25 * Math.sin(TAU * (p * 1.1 - t * 0.25)), Y(1.1) - 9.5 * p, mix(0.95, 0.5, p), 0.85 * Math.sin(Math.PI * p) ** 0.7, 0.05));
    }
    return rest(dots);
  },
  /* The game: a snake goes round its corners cell by cell, eats three pellets and grows. */
  snake(t) {
    const p = 7 + Math.max(0, t - 0.5) * 9.2, head = Math.min(PATH.length - 1, Math.floor(p) + seg(p % 1, 0, 0.75));
    const length = 7 + 2 * FOOD.filter((at) => head >= at).length;
    const dots: Dot[] = [];
    for (let i = 0; i < 13; i++) {
      const [x, y] = onPath(head - Math.min(i, length - 1));
      dots.push(dot(x, y, i ? 1.1 : 1.4, i < length ? 1 : 0, i ? PLAIN : 1));
    }
    for (const at of FOOD) {
      const [x, y] = onPath(at);
      dots.push(dot(x, y, 0.85 + 0.2 * Math.sin(TAU * t * 2.2), clamp((at - head) * 2), 1));
    }
    return rest(dots);
  },
  /* Sand runs through the glass grain by grain; then the glass is turned over. */
  hourglass(t) {
    const turn = Math.PI * seg(t, FLIP, FLIP + 0.55), cos = Math.cos(turn), sin = Math.sin(turn);
    const put = (x: number, y: number, r: number, lit: number) => dot(10 + (x - 10) * cos - (y - WAIST) * sin, WAIST + (x - 10) * sin + (y - WAIST) * cos, r, 1, lit);
    const dots = GLASS.map((p) => put(p.x, p.y, 0.95, 0));
    SAND.forEach((from, i) => {
      const to = HEAP[i]!, u = clamp((t - FALL_FROM - FALL_EACH * i) / FALL), sink = clamp(u / 0.45), drop = clamp((u - 0.45) / 0.55);
      const x = drop ? mix(10, to.x, drop ** 3) : mix(from.x, 10, sink), y = drop ? mix(WAIST, to.y, easeIn(drop) * 0.6 + drop * 0.4) : mix(from.y, WAIST, sink);
      dots.push(put(x, y, 0.95, 1));
    });
    return rest(dots);
  },
  /* A cloud, raining. */
  rain(t) {
    const sway = 0.8 * Math.sin(TAU * t / 3), dots = CLOUD.map((p) => dot(p.x + sway, p.y, 1.1, 1, PLAIN));
    for (const [c, at] of DROPS) {
      const p = (t * 1.5 + at) % 1, y = mix(Y(1.8), GROUND, p / 0.8), falls = p < 0.8 ? 1 : 0, splash = clamp((p - 0.8) / 0.2);
      for (const tail of [0, 1]) dots.push(dot(X(c - 0.5), y - 1.6 * tail, 0.95 - 0.25 * tail, falls * clamp(p * 8) * (1 - 0.35 * tail), 1));
      for (const side of [-1, 1]) dots.push(dot(X(c - 0.5) + side * 1.9 * splash, GROUND + 0.3 - 1.3 * Math.sin(Math.PI * splash), 0.5, falls ? 0 : 1 - splash, 0.8));
    }
    return rest(dots);
  },
  /* The ball rolls off to the left and back. */
  roll(t) {
    const dx = -11 * bump(seg(t, 0.35, 2.35), 0, 1);
    return ball(dx, 0, dx / 7.4);
  },
  /* A rocket shakes, lifts off, comes back down on its flame and lands. */
  rocket(t) {
    const away = seg(t, 0.95, 1.75, easeIn), back = seg(t, 2.15, 3.25, easeOut), up = 32 * (away - back);
    const shake = t < 0.95 ? 0.35 * Math.sin(TAU * t * 14) * seg(t, 0.35, 0.8, linear) : 0;
    const power = seg(t, 0.2, 0.7, linear) * (1 - seg(t, 3.1, 3.35, linear)), dots = ROCKET.map((p) => dot(p.x + shake, p.y - up, 1.05, 1, p.lit));
    [[0, 0], [-0.5, 0.6], [0.5, 0.6], [0, 1.1], [-0.3, 1.7], [0.3, 1.7], [0, 2.4], [0, 3.2]].forEach(([c, row], i) => {
      const flicker = 0.85 + 0.15 * Math.sin(TAU * t * 11 + i * 2.1);
      const y = Math.min(GROUND + (up > 1 ? 9 : 0), Y(4.1 + row! * 0.95) - up);
      dots.push(dot(X(3.5 + c!) + shake, y, mix(1.3, 0.75, row! / 3.2) * flicker, power * flicker, 1));
    });
    for (const [at, reach] of [[0.75, 14], [2.95, 10]] as const) for (let i = 0; i < 10; i++) {
      const side = i % 2 ? 1 : -1, share = (Math.floor(i / 2) + 1) / 5, u = clamp((t - at - 0.05 * share) / 0.85), out = easeOut(u);
      dots.push(dot(10 + side * (2.5 + reach * share * out), GROUND - (i % 4 < 2 ? 2.6 : 0.4) * out * (1 - share * 0.4), 0.7 + 0.35 * out, u > 0 ? 0.75 * (1 - u) : 0, 0));
    }
    return rest(dots);
  },
  /* A heart, beating twice. */
  heart(t) {
    const beat = [0.5, 1.35].reduce((sum, at) => sum + bump(t, at, at + 0.24) + 0.6 * bump(t, at + 0.26, at + 0.52), 0), size = 1 + 0.17 * beat;
    return rest(HEART.map((p) => dot(10 + (p.x - 10) * size, 10 + (p.y - 10) * size, 1.08 * size, 1, Math.max(p.lit, PLAIN + 0.55 * beat))));
  },
  /* Two fireworks: a spark climbs, opens into an even flower, and fades as it sinks. */
  fireworks(t) {
    const dots: Dot[] = [];
    for (const { x, y, reach, at } of SHELLS) {
      const climb = (t - at) / CLIMB, u = Math.max(0, t - at - CLIMB), open = easeOut(clamp(u / 0.55)), fade = 1 - seg(u, 0.45, 0.95, linear);
      const flown = easeOut(clamp(climb)), from = mix(10, x, 0.6);
      for (let i = 0; i < RAYS * RINGS; i++) {
        const ring = i % RINGS, turn = TAU * Math.floor(i / RINGS) / RAYS, far = reach * open * (1 - 0.32 * ring);
        if (climb < 1) { // one spark with a short tail; the rest wait on it unseen
          const tail = i < 5 ? i : 0, k = easeOut(clamp(climb - 0.09 * tail));
          dots.push(dot(mix(from, x, k), mix(GROUND, y, k), 1.15 - 0.15 * tail, i < 5 && (climb > 0 || (at < 0.5 && i === 0)) ? 1 - 0.18 * tail : 0, 1 - 0.2 * tail));
        } else dots.push(dot(mix(from, x, flown) + far * Math.sin(turn), y - far * Math.cos(turn) + 3.2 * u ** 2, mix(1.05, 0.6, ring / 2), fade * (1 - 0.2 * ring), ring ? 0.1 : 1));
      }
    }
    return dots;
  },
  /* The ball bounces, lower each time. */
  bounce(t) {
    const up = arc(t, 0.5, 1.15, 8.5) + arc(t, 1.23, 1.73, 5) + arc(t, 1.79, 2.13, 2.2);
    const squash = 0.3 * bump(t, 0.34, 0.5) + 0.26 * bump(t, 1.15, 1.23) + 0.18 * bump(t, 1.73, 1.79);
    return ball(0, up, 0, 3 * t, squash);
  },
};

/** Where in its own time each scene ends; it begins at ARRIVE, when its picture stands. */
const SCENE_ENDS: Record<Exclude<MascotState, 'z'>, number> = {
  arrive: 1.15, light: 1.45, code: 3.1, coffee: 3.4, snake: 2.95, hourglass: FLIP + 0.75, rain: 3.2, roll: 2.4, rocket: 3.45, heart: 2.1, fireworks: 2.45, bounce: 2.2,
};
const STILL: Record<MascotState, number> = { ...SCENE_ENDS, z: 0 };

/** By itself it takes its time: the dots cross in order from left to right, and the scene plays slowly. A click is answered at once. */
const CALM = { move: 0.62, spread: 0.38, bow: 0.04, sweep: true, tempo: 0.68 };
const BRISK = { move: 0.42, spread: 0.16, bow: 0.06, sweep: true, tempo: 1 };
const mannerOf = (state: MascotState): Crossing & { tempo: number } => (CLICK_SCENES.includes(state as MascotScene) ? BRISK : CALM);
const crossingTime = ({ move, spread }: Crossing) => move + spread;
/** A scene waits as a still picture until its last dot has arrived. */
const paced = (state: MascotState): Pose => {
  const manner = mannerOf(state), pose = POSES[state];
  return state === 'arrive' || state === 'z' ? pose : (t) => pose(ARRIVE + Math.max(0, t - crossingTime(manner)) * manner.tempo);
};
const PACED = Object.fromEntries((Object.keys(POSES) as MascotState[]).map((state) => [state, paced(state)])) as Record<MascotState, Pose>;
export const sceneSeconds = (state: Exclude<MascotState, 'z'>) => {
  const manner = mannerOf(state);
  return state === 'arrive' ? SCENE_ENDS.arrive : crossingTime(manner) + (SCENE_ENDS[state] - ARRIVE) / manner.tempo;
};

/** What it does next when left alone: a light, a picture, a light, ... Every picture has its turn before one comes again. */
export function idleOrder(random: () => number = Math.random): () => MascotScene {
  let bag: MascotScene[] = [], last: MascotScene | null = null, picture = false;
  return () => {
    picture = !picture;
    if (!picture) return 'light';
    if (!bag.length) bag = [...IDLE_SCENES];
    const options = bag.filter((name) => name !== last);
    last = options[Math.floor(random() * options.length)]!;
    bag = bag.filter((name) => name !== last);
    return last;
  };
}

type Point = { x: number; y: number };
/** How far the pointer parts the dots, and how far around it. */
const PART = 2, AROUND = 6.5;

export class MascotMotion extends DotFlow<MascotState> {
  /** The pointer on the field while it is near the letter. */
  pointer: Point | null = null;
  /** The dots as they are to be drawn: moved by ripples and the pointer, fading towards the edges of the canvas. */
  view: Dot[] = [];
  private offsets = Array.from({ length: N }, () => ({ x: 0, y: 0, vx: 0, vy: 0 }));
  private ripples: number[] = [];
  private uneasy = false;

  constructor(state: MascotState) {
    super(state, (name) => PACED[name], STILL);
    this.crossing = CALM;
    this.render();
  }

  /** Back to the letter the dots go in the manner of the scene they come from. */
  override go(state: MascotState) {
    if (state === this.state) return;
    this.crossing = mannerOf(state === 'z' ? this.state : state);
    super.go(state);
  }

  /** Whether there is anything left to animate. */
  get moving() { return this.state !== 'z' || this.elapsed < crossingTime(this.crossing) || this.ripples.length > 0 || this.uneasy; }

  /** A keystroke: a small wave runs through the letter from the side of the text. */
  ripple() {
    if (this.state === 'z' && (this.ripples.at(-1) ?? 1) > 0.16) this.ripples.push(0);
  }

  touch(pointer: Point | null) {
    this.pointer = pointer;
    this.uneasy = true;
  }

  tick(seconds: number) {
    this.advance(seconds);
    if (this.state !== 'z' && this.elapsed >= sceneSeconds(this.state)) this.go('z');
    this.ripples = this.ripples.map((age) => age + seconds).filter((age) => age < 0.95);
    const near = this.state === 'z' ? this.pointer : null, dt = Math.min(0.034, Math.max(0, seconds));
    this.uneasy = false;
    this.offsets.forEach((o, i) => {
      const d = this.dots[i]!, dx = near ? d.x - near.x : 0, dy = near ? d.y - near.y : 0, far = Math.hypot(dx, dy) || 1;
      const push = near ? PART * clamp(1 - far / AROUND) : 0, tx = push * dx / far, ty = push * dy / far;
      o.vx += ((tx - o.x) * 190 - o.vx * 15) * dt;
      o.vy += ((ty - o.y) * 190 - o.vy * 15) * dt;
      o.x += o.vx * dt;
      o.y += o.vy * dt;
      if (Math.abs(tx - o.x) + Math.abs(ty - o.y) > 0.03 || Math.abs(o.vx) + Math.abs(o.vy) > 0.2) this.uneasy = true;
    });
    this.render();
  }

  render() {
    const { left, top, width } = MASCOT_BOX;
    this.view = this.dots.map((d, i) => {
      const o = this.offsets[i]!, wave = this.ripples.reduce((sum, age) => sum + bump(age - Math.hypot(d.x, d.y - GROUND) / 45, 0, 0.3), 0);
      const x = d.x + o.x, y = Math.min(GROUND + 0.3, d.y + o.y - 1.5 * Math.min(1.3, wave));
      const edge = clamp((x - left) / 4) * clamp((left + width - x - 0.5) / 2.2) * clamp((y - top) / 4);
      return { x, y, r: d.r, a: d.a * edge, lit: Math.max(d.lit, 0.9 * clamp(wave)) };
    });
  }
}
