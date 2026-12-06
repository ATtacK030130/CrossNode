// The Antigravity prism cat. It is drawn from simple shapes (round head, triangular ears,
// pear body, bending legs, a curved tail) and rasterised to 1px cells, so a head tilt or a
// gait frame is real pixel art rather than a scaled bitmap. Eyes, nose and blush are fixed
// stamps placed after rasterising, so they keep their exact pixels while the head moves.
// Interactive preview, frame sheet and pixel data: assets/antigravity/ (exported by _ref/usage-panel/cat-export.ts).

export type CatInk = 'body' | 'shade' | 'light' | 'outline' | 'pink' | 'eye' | 'hl' | 'whisker' | 'tip';
/** One rasterised frame: `cells` is row-major, `w` x `h`, starting at cell (i0, j0). */
export interface CatFrame {
  i0: number;
  j0: number;
  w: number;
  h: number;
  cells: ReadonlyArray<CatInk | null>;
}
/** Idle poses, in the order the idle timeline uses them. */
export type CatIdlePose = 'upright' | 'blink' | 'tilting' | 'tilted' | 'tiltedBlink';
export interface CatFrames {
  walk: CatFrame[];
  gallop: CatFrame[];
  idle: Record<CatIdlePose, CatFrame>;
  sleep: CatFrame[];
}

/** Cells per shape unit: the sitting cat is about 34 units, so 30 cells, tall. */
export const CAT_SCALE = 30 / 34;
/** The ground in shape units; frames are anchored on it. */
export const CAT_GROUND = 18;
export const CAT_WALK_FRAMES = 8;
export const CAT_GALLOP_FRAMES = 6;

type Point = readonly [number, number];
type Ellipse = { t: 'e'; cx: number; cy: number; rx: number; ry: number; c: CatInk; rot: number; over?: boolean; edge?: boolean };
type Poly = { t: 'p'; pts: Point[]; c: CatInk; over?: boolean; edge?: boolean };
type Segment = { t: 'l'; a: Point; b: Point; w: number; c: CatInk; over?: boolean; edge?: boolean };
type Shape = Ellipse | Poly | Segment;
/** A 1-cell line, drawn only on empty cells unless `over` (whiskers). */
type Line = { t: 'b'; a: Point; b: Point; c: CatInk; over?: boolean };
/** A fixed pixel stamp centred on (x, y). */
type Stamp = { t: 's'; x: number; y: number; rows: readonly string[] };
type Overlay = Line | Stamp;
interface Scene {
  box: readonly [number, number, number, number];
  shapes: Shape[];
  overlays: Overlay[];
}
type ShapeOptions = { over?: boolean; edge?: boolean };

const E = (cx: number, cy: number, rx: number, ry: number, c: CatInk, opts: ShapeOptions = {}): Ellipse =>
  ({ t: 'e', cx, cy, rx, ry, c, rot: 0, ...opts });
const P = (pts: Point[], c: CatInk): Poly => ({ t: 'p', pts, c });
const L = (a: Point, b: Point, w: number, c: CatInk, opts: ShapeOptions = {}): Segment => ({ t: 'l', a, b, w, c, ...opts });
const B = (a: Point, b: Point, over = false): Line => ({ t: 'b', a, b, c: 'whisker', over });
const S = (x: number, y: number, rows: readonly string[]): Stamp => ({ t: 's', x, y, rows });

const EYE = ['hk', 'kk', 'kk'], BLINK = ['kk'], SLEEP_EYE = ['kkk'], NOSE = ['ii'], BLUSH = ['ii'];
const STAMP_INK: Record<string, CatInk> = { k: 'eye', h: 'hl', i: 'pink' };

function bezier(p0: Point, p1: Point, p2: Point, p3: Point, t: number): Point {
  const u = 1 - t;
  const at = (k: 0 | 1) => u * u * u * p0[k] + 3 * u * u * t * p1[k] + 3 * u * t * t * p2[k] + t * t * t * p3[k];
  return [at(0), at(1)];
}
/** A tapering tail along a cubic curve; its last quarter takes the prism tip colour. */
function tail(p0: Point, p1: Point, p2: Point, p3: Point, w: number, c: CatInk, n = 18): Segment[] {
  return Array.from({ length: n }, (_, i) =>
    L(bezier(p0, p1, p2, p3, i / n), bezier(p0, p1, p2, p3, (i + 1) / n), w * (1 - (0.3 * i) / n), i / n > 0.74 ? 'tip' : c));
}
function shrink(pts: Point[], f: number, dy: number): Point[] {
  const cx = pts.reduce((s, p) => s + p[0], 0) / pts.length, cy = pts.reduce((s, p) => s + p[1], 0) / pts.length;
  return pts.map(([x, y]) => [cx + (x - cx) * f, cy + (y - cy) * f + dy]);
}
function transform<T extends Shape | Overlay>(items: T[], move: (p: Point) => Point, angle = 0): T[] {
  return items.map(it => {
    if (it.t === 'e') { const [cx, cy] = move([it.cx, it.cy]); return { ...it, cx, cy, rot: it.rot + angle }; }
    if (it.t === 'p') return { ...it, pts: it.pts.map(move) };
    if (it.t === 's') { const [x, y] = move([it.x, it.y]); return { ...it, x, y }; }
    return { ...it, a: move(it.a), b: move(it.b) };
  });
}
const translate = <T extends Shape | Overlay>(items: T[], dx: number) => transform(items, ([x, y]) => [x + dx, y]);
function rotate<T extends Shape | Overlay>(items: T[], angle: number, [px, py]: Point): T[] {
  if (!angle) return items;
  const c = Math.cos(angle), s = Math.sin(angle);
  return transform(items, ([x, y]) => [px + (x - px) * c - (y - py) * s, py + (x - px) * s + (y - py) * c], angle);
}

/** The front-facing face shared by sitting and sleeping, centred on (0, hy). */
function face(hy: number, eyes: 'open' | 'blink' | 'sleep') {
  const earL: Point[] = [[-8.8, hy - 1.3], [-3.2, hy - 5.4], [-8.4, hy - 10.8]];
  const earR: Point[] = earL.map(([x, y]) => [-x, y]);
  const shapes: Shape[] = [
    P(earL, 'body'), P(earR, 'body'), P(shrink(earL, 0.5, 0.5), 'pink'), P(shrink(earR, 0.5, 0.5), 'pink'),
    E(0, hy, 9.2, 7.2, 'body'),
    E(0, hy + 3.8, 4.3, 2.8, 'light', { over: true }),
  ];
  const eye = eyes === 'open' ? EYE : eyes === 'sleep' ? SLEEP_EYE : BLINK;
  const overlays: Overlay[] = [
    S(-3.7, hy + 0.6, eye), S(3.7, hy + 0.6, eye), S(0, hy + 2.9, NOSE), S(-6.2, hy + 3.3, BLUSH), S(6.2, hy + 3.3, BLUSH),
    B([-9.4, hy + 3.2], [-13.4, hy + 2.2]), B([-9.4, hy + 4.4], [-13.4, hy + 5.2]),
    B([9.4, hy + 3.2], [13.4, hy + 2.2]), B([9.4, hy + 4.4], [13.4, hy + 5.2]),
  ];
  return { shapes, overlays };
}

/** Idle: sitting, facing you; the head tilts around the neck. */
function sitting(tilt: number, eyes: 'open' | 'blink'): Scene {
  const head = face(-3.4, eyes);
  return {
    box: [-15, -16, 16, 18],
    shapes: [
      ...tail([5, 16.4], [12.5, 17], [13.8, 8], [10.6, 3.4], 2.7, 'body'),
      E(-5.9, 14.6, 4.4, 3.5, 'body'), E(5.9, 14.6, 4.4, 3.5, 'body'),
      E(0, 10.4, 7.3, 7.6, 'body'),
      E(5.6, 12.4, 1.7, 4.4, 'shade', { over: true }),
      E(0, 9.6, 4, 5.6, 'light', { over: true }),
      E(-2.6, 16.8, 2.1, 1.3, 'light'), E(2.6, 16.8, 2.1, 1.3, 'light'),
      ...rotate(head.shapes, tilt, [0, 4]),
    ],
    overlays: rotate(head.overlays, tilt, [0, 4]),
  };
}

/** Asleep: a loaf, head sunk low on the left, rump on the right, tail wrapped around the front. */
function sleeping(breath: 0 | 1, k: number): Scene {
  const head = face(5.8 - breath / k, 'sleep'); // breathing lifts the head exactly one pixel
  return {
    box: [-18, -16, 17, 18],
    shapes: [
      E(9.6, 13.4, 4.8, 4.6 + breath * 0.3, 'body'),
      E(2.5, 13.2, 10.5, 5 + breath * 0.4, 'body'),
      E(11.4, 14, 2, 3.2, 'shade', { over: true }),
      ...tail([13, 16.4], [14, 18.6], [3, 18.8], [-7, 17.4], 2.4, 'shade'),
      ...translate(head.shapes, -3.5),
    ],
    overlays: translate(head.overlays, -3.5),
  };
}

function footPos(phase: number, beta: number, stride: number, lift: number): Point {
  const p = ((phase % 1) + 1) % 1;
  if (p < beta) return [stride / 2 - (p / beta) * stride, 0];
  const u = (p - beta) / (1 - beta);
  return [-stride / 2 + u * stride, -lift * Math.sin(Math.PI * u)];
}

/** Side view facing right with a 3/4 head; the legs follow a lateral walk or a rotary gallop. */
function side(phase: number, run: boolean, k: number): Scene {
  const tau = Math.PI * 2;
  // Body and head move in whole pixels only, so their outlines never shimmer between frames.
  const q = (v: number) => Math.round(v * k) / k;
  // A running cat barely changes length; its spine bends instead. flex: +1 stretched out, -1 legs gathered under.
  const flex = run ? Math.cos(tau * phase) : 0;
  const hipX = q(-6 - 0.6 * flex), shX = q(5 + 0.6 * flex);
  const air = run ? Math.max(0, Math.sin(tau * (phase - 0.05))) : 0;
  const bob = run ? 0 : Math.cos(2 * tau * phase) < -0.3 ? 1 / k : 0; // the walk dips one pixel between steps
  const by = q((run ? 8.4 : 7) - air) + bob;
  // Pitch: the front rises while the hind legs push off, the hips rise while the front paws land.
  const pitch = run ? Math.sin(tau * phase) : 0, arch = run ? Math.max(0, -flex) : 0;
  const hipY = q(by + 1.3 * pitch), shY = q(by - 1.3 * pitch);
  const legs = (run
    ? [[false, false, 0], [true, false, 0.5], [false, true, 0.1], [true, true, 0.6]]
    : [[false, false, 0], [true, false, 0.25], [false, true, 0.5], [true, true, 0.75]]) as Array<[front: boolean, near: boolean, off: number]>;
  const beta = run ? 0.38 : 0.62, stride = run ? 10 : 6;
  const legShapes = ([front, near, off]: [boolean, boolean, number]): Shape[] => {
    const [fx, fy] = footPos(phase + off, beta, stride, run ? 3.4 : front ? 3.6 : 1.8);
    const x = front ? shX : hipX;
    const joint: Point = [x, (front ? shY : hipY) + 2], foot: Point = [x + fx, 17.3 + fy];
    const bend = Math.max(0, 17.3 - joint[1] - Math.hypot(foot[0] - joint[0], foot[1] - joint[1])) * 0.9 + 0.3;
    const knee: Point = [(joint[0] + foot[0]) / 2 + (front ? bend : -bend), (joint[1] + foot[1]) / 2];
    const c: CatInk = near ? 'body' : 'shade';
    // Near legs get a dark edge where they cross the body or the far legs.
    return [L(joint, knee, 2.7, c), L(knee, foot, 2.3, c, { edge: near }), E(foot[0] + 0.4, foot[1], 1.5, 0.9, near ? 'light' : 'shade', { edge: near })];
  };
  const mid = (hipX + shX) / 2, half = (shX - hipX) / 2;
  const backY = q((hipY + shY) / 2 - 1.6 * arch); // the back rounds up when the legs gather
  const sw = Math.sin(tau * phase), base: Point = [hipX - 3.2, hipY - 1.2];
  const tailShapes = run
    ? tail(base, [hipX - 8, hipY - 1.5], [hipX - 12, hipY - 3 + sw], [hipX - 15.5, hipY - 5.5 + sw], 2.5, 'body')
    : tail(base, [hipX - 7.5, by - 3], [hipX - 8.5 + sw * 1.2, by - 12], [hipX - 4.8 + sw * 1.2, by - 14], 2.5, 'body');
  const hx = q(shX + 4.8 + (run ? 1 : 0)), hy = q(shY - 6.6 + (run ? 1.8 : 0));
  const back = run ? [-1.6, 1.4] : [0, 0];
  const earB: Point[] = [[hx - 5.6, hy - 1.8], [hx - 1.6, hy - 4.6], [hx - 4.8 + back[0]!, hy - 9.8 + back[1]!]];
  const earF: Point[] = [[hx + 0.6, hy - 4.8], [hx + 5.2, hy - 2.2], [hx + 3.4 + back[0]!, hy - 9.6 + back[1]!]];
  return {
    box: [-26, -12, 22, 18],
    shapes: [
      ...legs.filter(leg => !leg[1]).flatMap(legShapes),
      ...tailShapes,
      E(hipX - 0.5, hipY + 0.4, 4, 4, 'body'), E(mid, backY, half + 3.4 - arch, 3.9 + 0.6 * arch, 'body'), E(shX + 0.8, shY + 0.2, 4, 4.3, 'body'),
      E(mid + 1, backY + 3 + 0.6 * arch, half, 1.3, 'light', { over: true }), E(shX + 2.6, shY + 1.4, 2.2, 3, 'light', { over: true }),
      ...legs.filter(leg => leg[1]).flatMap(legShapes),
      P(earB, 'body'), P(earF, 'body'), P(shrink(earB, 0.5, 0.5), 'pink'), P(shrink(earF, 0.5, 0.5), 'pink'),
      E(hx, hy, 6.2, 5.3, 'body'),
      E(hx + 1.7, hy + 2.2, 3.1, 2, 'light', { over: true }),
    ],
    overlays: [
      S(hx - 1.2, hy - 0.4, EYE), S(hx + 3.3, hy - 0.4, EYE), S(hx + 2, hy + 1.8, NOSE), S(hx - 3.7, hy + 1.8, BLUSH),
      B([hx + 5.8, hy + 1.6], [hx + 10, hy + 0.8]), B([hx + 5.8, hy + 2.6], [hx + 10, hy + 3.4]),
      // Running, the head drops to the line of the back, so the far whiskers sweep up and cross it.
      ...(run
        ? [B([hx - 6.8, hy - 0.4], [hx - 9.8, hy - 1.8], true), B([hx - 6.8, hy + 0.6], [hx - 10, hy - 0.2], true)]
        : [B([hx - 5.8, hy + 1.6], [hx - 9.6, hy + 0.8]), B([hx - 5.8, hy + 2.6], [hx - 9.6, hy + 3.4])]),
    ],
  };
}

function hit(s: Shape, x: number, y: number) {
  if (s.t === 'e') {
    let dx = x - s.cx, dy = y - s.cy;
    if (s.rot) { const c = Math.cos(-s.rot), n = Math.sin(-s.rot); [dx, dy] = [dx * c - dy * n, dx * n + dy * c]; }
    return (dx / s.rx) ** 2 + (dy / s.ry) ** 2 <= 1;
  }
  if (s.t === 'p') {
    let inside = false;
    for (let i = 0, j = s.pts.length - 1; i < s.pts.length; j = i++) {
      const [xi, yi] = s.pts[i]!, [xj, yj] = s.pts[j]!;
      if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
    }
    return inside;
  }
  const [ax, ay] = s.a, [bx, by] = s.b, vx = bx - ax, vy = by - ay;
  const t = Math.max(0, Math.min(1, ((x - ax) * vx + (y - ay) * vy) / (vx * vx + vy * vy || 1)));
  return Math.hypot(x - ax - t * vx, y - ay - t * vy) <= s.w / 2;
}

function raster(scene: Scene, k: number): CatFrame {
  const [x0, y0, x1, y1] = scene.box;
  const i0 = Math.floor(x0 * k), j0 = Math.floor(y0 * k), w = Math.ceil(x1 * k) - i0, h = Math.ceil(y1 * k) - j0;
  const cells: Array<CatInk | null> = new Array(w * h).fill(null), edges: boolean[] = new Array(w * h).fill(false);
  for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
    const x = (i0 + i + 0.5) / k, y = (j0 + j + 0.5) / k;
    let c: CatInk | null = null, edge = false;
    for (const s of scene.shapes) if ((!s.over || c) && hit(s, x, y)) { c = s.c; edge = !!s.edge; }
    cells[j * w + i] = c;
    edges[j * w + i] = edge;
  }
  const out = cells.slice();
  for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
    if (!edges[j * w + i]) continue;
    for (const n of [i - 1, i + 1]) if (n >= 0 && n < w && cells[j * w + n] && !edges[j * w + n]) out[j * w + n] = 'outline';
  }
  for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
    if (cells[j * w + i]) continue;
    const near = ([[1, 0], [-1, 0], [0, 1], [0, -1]] as const).some(([di, dj]) => {
      const ni = i + di, nj = j + dj;
      return ni >= 0 && nj >= 0 && ni < w && nj < h && cells[nj * w + ni];
    });
    if (near) out[j * w + i] = 'outline';
  }
  const put = (ci: number, cj: number, c: CatInk, onlyEmpty: boolean) => {
    const i = ci - i0, j = cj - j0;
    if (i < 0 || j < 0 || i >= w || j >= h || (onlyEmpty && cells[j * w + i])) return;
    out[j * w + i] = c;
  };
  for (const o of scene.overlays) {
    if (o.t === 's') {
      const left = Math.round(o.x * k - o.rows[0]!.length / 2), top = Math.round(o.y * k - o.rows.length / 2);
      o.rows.forEach((row, r) => [...row].forEach((ch, c) => { if (ch !== '.') put(left + c, top + r, STAMP_INK[ch]!, false); }));
      continue;
    }
    let ax = Math.floor(o.a[0] * k), ay = Math.floor(o.a[1] * k);
    const bx = Math.floor(o.b[0] * k), by = Math.floor(o.b[1] * k);
    const dx = Math.abs(bx - ax), dy = -Math.abs(by - ay), sx = ax < bx ? 1 : -1, sy = ay < by ? 1 : -1;
    let err = dx + dy;
    for (;;) {
      put(ax, ay, o.c, !o.over);
      if (ax === bx && ay === by) break;
      const e2 = 2 * err;
      if (e2 >= dy) { err += dy; ax += sx; }
      if (e2 <= dx) { err += dx; ay += sy; }
    }
  }
  return { i0, j0, w, h, cells: out };
}

let frames: CatFrames | undefined;
/** Every frame the speed card uses, rasterised once on first use. */
export function catFrames(): CatFrames {
  const k = CAT_SCALE;
  frames ??= {
    walk: Array.from({ length: CAT_WALK_FRAMES }, (_, i) => raster(side(i / CAT_WALK_FRAMES, false, k), k)),
    gallop: Array.from({ length: CAT_GALLOP_FRAMES }, (_, i) => raster(side(i / CAT_GALLOP_FRAMES, true, k), k)),
    idle: {
      upright: raster(sitting(0, 'open'), k),
      blink: raster(sitting(0, 'blink'), k),
      tilting: raster(sitting(-0.16, 'open'), k),
      tilted: raster(sitting(-0.3, 'open'), k),
      tiltedBlink: raster(sitting(-0.3, 'blink'), k),
    },
    sleep: [raster(sleeping(0, k), k), raster(sleeping(1, k), k)],
  };
  return frames;
}

/** One SVG path per ink, cells merged into horizontal runs. `x`/`y` place unit x = 0 and the ground. */
export function catPaths(frame: CatFrame, x: number, y: number): Array<[CatInk, string]> {
  const ground = Math.round(CAT_GROUND * CAT_SCALE);
  const paths = new Map<CatInk, string>();
  for (let j = 0; j < frame.h; j++) {
    for (let i = 0; i < frame.w;) {
      const ink = frame.cells[j * frame.w + i];
      if (!ink) { i++; continue; }
      let n = 1;
      while (i + n < frame.w && frame.cells[j * frame.w + i + n] === ink) n++;
      paths.set(ink, `${paths.get(ink) ?? ''}M${x + frame.i0 + i} ${y + frame.j0 + j - ground}h${n}v1h${-n}z`);
      i += n;
    }
  }
  return [...paths];
}
