// Generates the Codex composer mascot: Tibo, stroke for stroke after the "6 Sol" scribble portrait.
// The art below is traced in the portrait's own coordinates. A bust behind the composer's top edge,
// which serves as his desk; his fist is drawn with the same pen. A flip-book of hold keyframes at
// 12fps; the canvas clips whatever sinks behind the desk.
// World units are CSS pixels: x from the 128x64 box's left, y up from the composer's edge.
// Run: node scripts/build-codex-tibo.mjs
import { mkdirSync, writeFileSync } from 'node:fs';

const OUTPUT = new URL('../packages/workbench/src/assets/codex/tibo-composer.json', import.meta.url);
mkdirSync(new URL('.', OUTPUT), { recursive: true });
const WIDTH = 4400, HEIGHT = 2200, UNIT = HEIGHT / 64;
const RIGHT_EDGE = 115 - 8.4; // He rests 8.4px inside the composer's right edge, like Clawd.
const HEADROOM = 57.5; // Must stay under the footer's padding-top.
const HOME = 86, BUTTON_X = 34, TEXT_AT = [29, 31];

const COLORS = {
  ink: '#16161C', line: '#1C1416', white: '#FFFFFF', red: '#F0413A', shade: '#A81F1B', base: '#6B7280',
  reset: '#E5322D', gold: '#F5A623', grey: '#A8A29E',
};
// Top to bottom.
const LAYERS = [
  'reset:reset', 'reset:white', 'fx:gold', 'fx:white', 'fx:grey', 'fx:line',
  'fist:ink', 'fist:white', 'flash:gold', 'flash:white', 'arm:ink', 'arm:white',
  'face:ink', 'hair:ink', 'head:ink', 'head:white', 'hair:white',
  'bust:ink', 'bust:white',
  'button:line', 'button:shade', 'button:red', 'button:base',
];

const random = seed => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

// Catmull-Rom through the points, so a few hand-placed points make a drawn curve.
function sample(points, steps) {
  if (points.length < 3 || steps < 2) return points;
  const out = [points[0]];
  for (let i = 0; i < points.length - 1; i += 1) {
    const [p0, p1, p2, p3] = [points[Math.max(0, i - 1)], points[i], points[i + 1], points[Math.min(points.length - 1, i + 2)]];
    for (let s = 1; s <= steps; s += 1) {
      const t = s / steps, t2 = t * t, t3 = t2 * t;
      out.push([0, 1].map(k => 0.5 * (2 * p1[k] + (p2[k] - p0[k]) * t + (2 * p0[k] - 5 * p1[k] + 4 * p2[k] - p3[k]) * t2 + (3 * p1[k] - p0[k] - 3 * p2[k] + p3[k]) * t3)));
    }
  }
  return out;
}
// A pen stroke as a filled outline; everything stays a fill so hidden shapes never take clicks.
function pen(points, width = 0.75, { taper = false, steps = 1 } = {}) {
  const line = sample(points, steps);
  const left = [], right = [];
  line.forEach(([x, y], i) => {
    const [ax, ay] = line[Math.max(0, i - 1)], [bx, by] = line[Math.min(line.length - 1, i + 1)];
    const length = Math.hypot(bx - ax, by - ay) || 1;
    const nx = -(by - ay) / length, ny = (bx - ax) / length;
    const t = line.length > 1 ? i / (line.length - 1) : 0;
    const half = (width / 2) * (taper ? 0.6 + 0.4 * Math.sin(Math.PI * t) : 1);
    left.push([x + nx * half, y + ny * half]);
    right.unshift([x - nx * half, y - ny * half]);
  });
  return [...left, ...right];
}
const oval = (cx, cy, rx, ry = rx, n = 10) => Array.from({ length: n }, (_, i) => [cx + Math.cos((i / n) * 2 * Math.PI) * rx, cy + Math.sin((i / n) * 2 * Math.PI) * ry]);
const shaky = (points, amount, rand) => points.map(([x, y]) => [x + (rand() - 0.5) * amount, y + (rand() - 0.5) * amount]);

// ---- The portrait, traced at 3x its pixels: x right, y down. ----
const TRACE = 0.082; // World pixels per traced unit.
const NECK = [245, 495], DESK = [245, 655]; // Pivots: the head turns on its neck, the bust on the desk.
const fromNeck = points => points.map(([x, y]) => [(x - NECK[0]) * TRACE, (NECK[1] - y) * TRACE]);
const fromDesk = points => points.map(([x, y]) => [(x - DESK[0]) * TRACE, (DESK[1] - y) * TRACE]);
const HEAD_UP = (DESK[1] - NECK[1]) * TRACE;

const HAIR = [
  [[120, 100], [230, 95], [330, 110]],
  [[68, 205], [130, 150], [220, 105], [320, 8]],
  [[70, 260], [140, 170], [190, 45]],
  [[190, 45], [215, 105], [290, 30], [270, 85]],
  [[270, 85], [345, 30], [420, 18], [355, 75], [435, 60], [400, 120], [475, 90], [440, 170]],
  [[140, 240], [200, 135], [300, 100], [390, 130], [440, 210], [445, 320]],
  [[215, 200], [250, 130], [340, 110], [420, 165], [510, 160]],
  [[90, 300], [130, 220], [200, 160], [290, 160], [370, 200], [415, 300]],
  [[345, 65], [420, 120], [470, 190], [490, 260], [460, 300]],
  [[445, 320], [510, 200]],
  [[110, 290], [150, 190]], [[170, 240], [195, 190]],
  [[440, 330], [420, 230], [380, 140]],
  [[60, 210], [190, 120]], [[100, 165], [240, 180]], [[130, 100], [300, 190]],
  [[195, 45], [190, 160]], [[320, 8], [200, 130]], [[420, 18], [280, 130]], [[435, 60], [330, 160]],
  [[475, 90], [370, 190]], [[510, 160], [400, 180]], [[515, 200], [420, 150]], [[490, 260], [400, 170]],
  [[470, 300], [430, 180]], [[70, 260], [170, 130]], [[90, 300], [150, 170]], [[125, 100], [210, 130]],
  [[240, 70], [300, 170]], [[160, 200], [310, 110]], [[330, 60], [430, 200]],
  // The dark crown, and the column of hair down the right of his face.
  [[180, 120], [330, 100]], [[200, 150], [360, 130]], [[400, 200], [430, 320]], [[410, 190], [440, 300]],
];
const JAW = [[140, 300], [125, 370], [135, 430], [165, 470], [210, 492], [270, 492], [320, 465], [370, 420], [395, 360], [405, 300]];
const HAIRLINE = [[170, 240], [225, 190], [300, 175], [370, 205]];
const EAR_L = [[108, 305], [80, 318], [75, 355], [100, 368], [128, 360]];
const EAR_R = [[418, 345], [395, 365], [390, 405], [420, 418], [445, 395], [460, 355], [440, 340]];
const BROW_L = [[178, 262], [215, 243], [282, 245]], BROW_R = [[318, 262], [355, 280], [388, 300]];
const ALMOND_L = [[186, 293], [215, 280], [250, 292], [220, 306]], ALMOND_R = [[308, 308], [340, 306], [368, 328], [335, 336]];
const NOSE = [[272, 310], [250, 345], [235, 368], [258, 380], [285, 372], [292, 330]];
const GRIN_LOW = [[178, 372], [175, 420], [205, 440], [260, 460], [300, 440], [332, 410]];
const GRIN_TOP = [[175, 385], [220, 392], [270, 405], [332, 410]];
const TEETH = [[[205, 392], [207, 440]], [[238, 398], [238, 450]], [[270, 405], [265, 458]], [[298, 410], [295, 445]]];
const NECK_LINES = [[[185, 480], [170, 530], [160, 575]], [[310, 475], [295, 520], [275, 600]]];
const SHOULDERS = [
  [[20, 600], [70, 545], [25, 640], [105, 510], [50, 655], [150, 550], [95, 660], [190, 585], [140, 665], [235, 605], [190, 670]],
  [[230, 665], [290, 575], [265, 665], [345, 525], [310, 670], [395, 550], [355, 670], [435, 575], [400, 670], [475, 600], [445, 670], [495, 650]],
  [[15, 610], [120, 575], [200, 600], [260, 612], [340, 585], [450, 625]],
  [[20, 640], [130, 615], [260, 640], [400, 620], [490, 645]],
  [[60, 660], [180, 635], [300, 650], [440, 645]],
  [[40, 600], [130, 560], [85, 650], [175, 590], [130, 655], [215, 610]],
  [[300, 610], [370, 560], [330, 655], [420, 585], [380, 660], [465, 610]],
  [[25, 625], [150, 590], [240, 625], [350, 600], [480, 625]],
];

function head(seed) {
  const rand = random(seed);
  const wobble = points => (seed ? shaky(points, 0.3, rand) : points);
  const outline = [...JAW, ...[...HAIRLINE].reverse()];
  return {
    white: [fromNeck(outline), pen(fromNeck(outline), 2.2), oval(-11.8, 14.6, 3.6, 3.4, 8), oval(15.4, 11.6, 3.6, 4, 8)],
    ink: [
      pen(wobble(fromNeck(JAW)), 1, { steps: 3 }),
      pen(wobble(fromNeck(HAIRLINE)), 0.9, { steps: 3 }),
      pen(wobble(fromNeck(EAR_L)), 0.9, { steps: 3 }),
      pen(wobble(fromNeck(EAR_R)), 0.9, { steps: 3 }),
    ],
  };
}
// Blown back, the strands lean away from the button the higher they are.
function hair(seed, blown = false) {
  const rand = random(seed);
  const strands = HAIR.map(points => fromNeck(blown ? points.map(([x, y]) => [x + (NECK[1] - y) * 0.26, y]) : points)).map(points => (seed ? shaky(points, 0.5, rand) : points));
  return {
    ink: strands.map(points => pen(points, 0.82, { taper: true, steps: 2 })),
    white: strands.map(points => pen(points, 2.2, { steps: 1 })),
  };
}
const centre = points => [0, 1].map(k => points.reduce((sum, point) => sum + point[k], 0) / points.length);
const shifted = (points, dx) => points.map(([x, y]) => [x + dx, y]);
const opened = points => { const [cx, cy] = centre(points); return points.map(([x, y]) => [cx + (x - cx) * 1.1, cy + (y - cy) * 1.5]); };
const EYE_L = opened(fromNeck(ALMOND_L)), EYE_R = opened(fromNeck(ALMOND_R));
const enlarged = eye => { const [cx, cy] = centre(eye); return eye.map(([x, y]) => [cx + (x - cx) * 1.2, cy + (y - cy) * 1.7]); };
const arcOver = eye => { const [x, y] = centre(eye); return pen([[x - 2.6, y - 0.5], [x, y + 0.6], [x + 2.6, y - 0.3]], 0.9, { steps: 2 }); };
const squint = (eye, side) => { const [x, y] = centre(eye); return pen([[x + side * 2.6, y + 1.5], [x - side * 2, y], [x + side * 2.6, y - 1.5]], 0.95); };
const EYES = {
  // The portrait's own eyes; a glance slides them along.
  side: () => [EYE_L, EYE_R],
  front: () => [shifted(EYE_L, 0.5), shifted(EYE_R, 0.5)],
  right: () => [shifted(EYE_L, 1), shifted(EYE_R, 1)],
  wide: () => [enlarged(EYE_L), enlarged(EYE_R)],
  closed: () => [arcOver(EYE_L), arcOver(EYE_R)],
  squeeze: () => [squint(EYE_L, -1), squint(EYE_R, 1)],
};
function face(eyes) {
  const lift = eyes === 'wide' ? 1.2 : 0.3;
  const raised = points => fromNeck(points).map(([x, y]) => [x, y + lift]);
  return {
    ink: [
      ...EYES[eyes](),
      pen(raised(BROW_L), 1.4, { steps: 2 }), pen(raised(BROW_R), 1.4, { steps: 2 }),
      pen(fromNeck(NOSE), 0.95, { steps: 2 }),
      pen(fromNeck(GRIN_LOW), 0.95, { steps: 2 }), pen(fromNeck(GRIN_TOP), 0.95, { steps: 2 }),
      ...TEETH.map(points => pen(fromNeck(points), 0.62)),
    ],
  };
}
function bust() {
  const scrawl = SHOULDERS.map(fromDesk);
  const neck = NECK_LINES.map(fromDesk);
  return {
    white: [
      fromDesk([[175, 480], [310, 480], [275, 620], [160, 620]]),
      fromDesk([[15, 615], [495, 625], [495, 680], [15, 680]]),
      ...scrawl.map(points => pen(points, 2.4)),
      ...neck.map(points => pen(points, 2.4)),
    ],
    ink: [...scrawl.map(points => pen(points, 0.95)), ...neck.map(points => pen(points, 1, { steps: 2 }))],
  };
}

// ---- Arm and fist, same pen. The sleeve points along +x and stretches to reach. ----
const ARM_LENGTH = 24;
function arm(seed) {
  const rand = random(seed);
  const zigzag = (offset, teeth) => Array.from({ length: teeth * 2 + 1 }, (_, i) => [(ARM_LENGTH * i) / (teeth * 2) + (rand() - 0.5) * 0.8, (i % 2 ? 1 : -1) * (3.3 + (rand() - 0.5) * 0.8) + offset]);
  return {
    white: [[[0, -4.2], [ARM_LENGTH, -3.8], [ARM_LENGTH, 3.8], [0, 4.2]]],
    ink: [pen(zigzag(0, 7), 0.9), pen(zigzag(0.3, 5), 0.8), pen(zigzag(-0.3, 6), 0.7), pen(shaky([[0, 0.8], [8, -0.8], [16, 0.6], [ARM_LENGTH, -0.4]], 0.5, rand), 0.75)],
  };
}
// Pivot at the wrist, knuckles towards +x, thumb up.
function fist(seed) {
  const rand = random(seed);
  const outline = [[0, 3], [2.6, 4.7], [6.4, 5.1], [10, 4.2], [11.4, 1.4], [11.2, -2], [9.2, -4.6], [5, -5.2], [1.6, -4.4], [0, -3]];
  return {
    white: [oval(5.6, 0, 7.2, 6.4, 12)],
    ink: [
      pen(shaky(outline, 0.4, rand), 0.95, { steps: 2 }),
      pen(shaky(outline.slice(1, -1), 0.8, rand), 0.55, { steps: 2, taper: true }),
      // Curled fingers, then the thumb across them.
      pen([[11, 1.8], [7.4, 1.6], [6.2, 2.8]], 0.72, { steps: 2, taper: true }),
      pen([[11.2, -0.8], [7.2, -1], [6, 0]], 0.72, { steps: 2, taper: true }),
      pen([[10.2, -3.2], [7, -3.4], [6, -2.4]], 0.72, { steps: 2, taper: true }),
      pen([[2.2, 2], [5, 3.4], [8.8, 3.6]], 0.85, { steps: 2 }),
      pen([[0.2, 2.8], [0, 0], [0.2, -2.8]], 0.85),
    ],
  };
}

// ---- Button: pivot at the middle of its foot; red, gone over with the same pen. ----
function button(capHeight, seed = 61) {
  const rand = random(seed);
  const dome = extra => Array.from({ length: 9 }, (_, i) => {
    const angle = Math.PI * (i / 8);
    return [Math.cos(angle) * (8.5 + extra), 4 + Math.sin(angle) * (capHeight + extra)];
  });
  const hatch = capHeight > 3 ? [0, 1, 2, 3].map(i => pen([[2.2 + i * 1.5, 4.6], [3.2 + i * 1.5, 4 + capHeight * (0.72 - i * 0.14)]], 0.6, { taper: true })) : [];
  return {
    base: [[[-12, 0], [12, 0], [11, 4.4], [-11, 4.4]]],
    red: [dome(0)],
    shade: capHeight > 3 ? [[[-8.5, 4], [8.5, 4], [8, 5.4], [-8, 5.4]]] : [],
    line: [
      pen(shaky([[-12, 0], [-11, 4.4], [11, 4.4], [12, 0], [-12, 0]], 0.3, rand), 0.85),
      pen(shaky(dome(0.2).filter((_, i) => i % 2 === 0), 0.3, rand), 0.9, { steps: 2 }),
      ...hatch,
    ],
  };
}

// ---- Effects. ----
const rays = (from, to, width, count, start, end, rand) => Array.from({ length: count }, (_, i) => {
  const angle = start + ((end - start) * i) / (count - 1) + (rand() - 0.5) * 0.12;
  return pen([[Math.cos(angle) * from, Math.sin(angle) * from], [Math.cos(angle) * to, Math.sin(angle) * to]], width);
});
const star = (outer, inner, points) => Array.from({ length: points * 2 }, (_, i) => {
  const radius = i % 2 ? inner : outer, angle = (i / (points * 2)) * 2 * Math.PI + 0.2;
  return [Math.cos(angle) * radius, Math.sin(angle) * radius];
});
const IMPACT = { gold: [star(12, 4.6, 8)], white: [star(6, 2.2, 8)] };
const SHOCK = { gold: rays(12, 22, 2, 9, 0.1, Math.PI - 0.1, random(8)), line: rays(9, 15, 0.8, 5, 0.4, Math.PI - 0.4, random(9)) };
const SHARDS = { gold: rays(20, 26, 1.5, 7, 0.1, Math.PI - 0.1, random(10)) };
const PUFF = { grey: [oval(-5, 1.6, 2.2, 1.6, 7), oval(-10, 1, 1.4, 1, 6), oval(5, 1.6, 2.2, 1.6, 7), oval(10, 1, 1.4, 1, 6)] };
const WHOOSH = { line: [
  pen([[0, 0], [9, 8], [20, 12]], 0.8, { steps: 2, taper: true }), pen([[3, -5], [13, 3], [24, 7]], 0.65, { steps: 2, taper: true }), pen([[-3, 4], [5, 12], [16, 17]], 0.65, { steps: 2, taper: true }),
] };
const BREATH = { grey: [oval(0, 0, 1.2, 1, 6), oval(-3.4, 1.8, 1.6, 1.3, 6)] };

// ---- "Reset!", hand-lettered, pivot at its centre. ----
const RESET_STROKES = [
  [[0, 0], [0.2, 14]], [[0, 14], [6, 14], [7.6, 10.6], [5.8, 7.6], [0.2, 7]], [[2.6, 7], [8.2, 0]],
  [[10.6, 4.6], [17, 5], [16, 8.5], [13.5, 9.2], [11, 7.5], [10.3, 4], [11.8, 0.9], [15, 0.3], [17.2, 2]],
  [[25, 8], [22, 9.2], [19.8, 7.2], [22, 4.7], [24.8, 2.6], [22.5, 0.2], [19.2, 1.5]],
  [[27.6, 4.6], [34, 5], [33, 8.5], [30.5, 9.2], [28, 7.5], [27.3, 4], [28.8, 0.9], [32, 0.3], [34.2, 2]],
  [[38.3, 13], [38.3, 2], [39.5, 0.3], [41.5, 1]], [[36, 9], [41.4, 9]],
  [[45, 14], [44.7, 4.4]],
].map(points => points.map(([x, y]) => [x - 23, y - 7]));
const RESET = {
  reset: [...RESET_STROKES.map(points => pen(points, 2.3, { steps: 2 })), oval(21.6, -6, 1.3, 1.3, 7)],
  white: [...RESET_STROKES.map(points => pen(points, 4.6, { steps: 2 })), oval(21.6, -6, 2.4, 2.4, 7)],
};

const SPRITES = {
  head: [head(0), head(22)],
  hair: [hair(0), hair(32)],
  blown: hair(0, true),
  bust: bust(),
  face: Object.fromEntries(Object.keys(EYES).map(eyes => [eyes, face(eyes)])),
  arm: arm(71),
  fist: fist(72),
  button: { full: button(7), half: button(4.5), flat: button(1.6) },
};

// ---- Rig. A frame is a list of placed sprites. ----
const radians = degrees => (degrees * Math.PI) / 180;
const degrees = value => (value * 180) / Math.PI;
function place(list, part, id, art, { at, rotate = 0, scale = [1, 1] }) {
  list.push({ part, id, art, at, rotate, scale });
}
// The portrait's tilt is in the drawing, so at rest nothing turns. `lean` tips the whole bust about the
// desk and `tilt` turns the head on top of that; both positive means clockwise, as in the portrait.
function figure(list, { x = HOME, y = 0, lean = 0, tilt = 0, sx = 1, sy = 1, eyes = 'side', hand, boil = 0, blown = false }) {
  const theta = radians(lean);
  const up = [Math.sin(theta), Math.cos(theta)], side = [Math.cos(theta), -Math.sin(theta)];
  const along = (u, v) => [x + up[0] * u + side[0] * v, y + up[1] * u + side[1] * v];
  place(list, 'bust', 'bust', SPRITES.bust, { at: [x, y], rotate: lean, scale: [sx, sy] });
  const shape = { at: along(HEAD_UP * sy, 0), rotate: lean + tilt, scale: [1 + (sx - 1) * 0.6, 1 + (sy - 1) * 0.6] };
  place(list, 'head', boil, SPRITES.head[boil], shape);
  place(list, 'hair', blown ? 'blown' : boil, blown ? SPRITES.blown : SPRITES.hair[boil], shape);
  place(list, 'face', eyes, SPRITES.face[eyes], shape);
  if (!hand) return;
  // The sleeve runs from his shoulder to the wrist; the fist sits on the end, thumb always up.
  const shoulder = along(3 * sy, -15 * sx);
  const dx = hand[0] - shoulder[0], dy = hand[1] - shoulder[1];
  const angle = degrees(Math.atan2(-dy, dx));
  place(list, 'arm', 'sleeve', SPRITES.arm, { at: shoulder, rotate: angle, scale: [Math.hypot(dx, dy) / ARM_LENGTH, 1] });
  place(list, 'fist', 'fist', SPRITES.fist, { at: hand, rotate: angle, scale: [1, dx < 0 ? -1 : 1] });
}

// One beat: { body, button, reset, fx }.
function frame({ body = {}, button: held, reset, fx = [], still = false }, index) {
  const list = [];
  figure(list, { ...body, boil: still ? 0 : Math.floor(index / 2) % 2 });
  if (held) {
    const kind = held.kind ?? 'full';
    place(list, 'button', kind, SPRITES.button[kind], { at: [held.x, held.y], rotate: held.r ?? 0, scale: held.s ?? [1, 1] });
  }
  for (const [id, art, at, options] of fx) place(list, id === 'impact' ? 'flash' : 'fx', id, art, { at, ...options });
  if (reset) place(list, 'reset', 'text', RESET, { at: TEXT_AT, rotate: reset.r ?? -4, scale: [reset.s * 0.92, reset.s * 0.92] });
  return list;
}
const repeat = (count, beat) => Array.from({ length: count }, () => beat);
const onDesk = { x: BUTTON_X, y: 0 };

// He rises from behind the composer, overshoots, then settles into the portrait's look.
const arrival = [
  ...[-54, -42, -30, -17, -6, 2, -1].map(y => ({ body: { y, eyes: 'front' } })),
  ...repeat(6, { body: { eyes: 'front' } }),
  ...repeat(2, { body: { eyes: 'closed' } }),
  ...repeat(5, { body: { eyes: 'right' } }),
  ...repeat(5, { body: {}, still: true }),
];

const windUp = { lean: 11, tilt: 6, sy: 0.97, eyes: 'squeeze' };
// Click. The composer's edge is his desk:
// a raised-eyebrow glance at you, a duck behind the desk, the button slapped down on the left, a look
// at it and at you, the fist wound up overhead, a whole-body hammer blow with a hit-stop, then "Reset!"
// bursts out, the shock blows his hair back and throws him upright. He blows on his fist; the button sinks.
const click = [
  // The glance.
  ...repeat(2, { body: { eyes: 'front', tilt: 5 } }),
  ...repeat(2, { body: { eyes: 'wide', tilt: 7 } }),
  // Duck behind the desk to fetch it.
  { body: { y: -5, lean: 3, eyes: 'right' } },
  { body: { y: -11, lean: 4, eyes: 'right' } },
  { body: { y: -13, lean: 4, eyes: 'closed' } },
  // Up with the button in his fist.
  { body: { y: -9, lean: -2, eyes: 'wide', hand: [68, -4] }, button: { x: 62, y: 3, s: [0.85, 0.85] } },
  { body: { y: -1, lean: -6, eyes: 'wide', hand: [60, 13] }, button: { x: 54, y: 21, s: [0.92, 0.92], r: -8 } },
  { body: { y: 1, lean: -8, hand: [50, 21] }, button: { x: 44, y: 28, r: -14 } },
  // Slap it down on the desk.
  { body: { lean: -10, hand: [42, 20] }, button: { x: 36, y: 14, r: -10 } },
  { body: { lean: -12, hand: [40, 12] }, button: { ...onDesk, kind: 'half', s: [1.14, 0.86] }, fx: [['puff', PUFF, [BUTTON_X, 0]]] },
  { body: { lean: -9, hand: [40, 18] }, button: onDesk },
  { body: { lean: -4, hand: [54, 14] }, button: onDesk },
  { body: { hand: [66, -5] }, button: onDesk },
  // The look: at the button, at you, a blink.
  ...repeat(2, { body: {}, button: onDesk }),
  ...repeat(3, { body: { eyes: 'front', tilt: 5 }, button: onDesk }),
  { body: { eyes: 'closed', tilt: 5 }, button: onDesk },
  { body: {}, button: onDesk },
  // Wind up: leaning away, fist high over his head, trembling.
  { body: { lean: 4, tilt: 3, hand: [64, 20] }, button: onDesk },
  { body: { lean: 8, tilt: 5, sy: 0.98, eyes: 'wide', hand: [66, 28] }, button: onDesk },
  { body: { ...windUp, hand: [66, 35] }, button: onDesk },
  { body: { ...windUp, x: HOME + 0.7, hand: [66.7, 35.5] }, button: onDesk },
  { body: { ...windUp, x: HOME - 0.7, hand: [65.3, 34.6] }, button: onDesk },
  // The blow: one stretched smear with pen lines behind it, then the whole body behind the fist.
  { body: { lean: -10, tilt: 3, sy: 1.05, eyes: 'squeeze', hand: [50, 30] }, button: onDesk, fx: [['whoosh', WHOOSH, [44, 24]]] },
  { body: { x: HOME - 5, lean: -23, tilt: 5, sy: 0.96, sx: 1.04, eyes: 'squeeze', hand: [40, 11] }, button: { ...onDesk, kind: 'flat', s: [1.12, 0.84] }, fx: [['impact', IMPACT, [BUTTON_X, 10], { scale: [1.5, 1] }]] },
  { body: { x: HOME - 5, lean: -23, tilt: 5, sy: 0.95, sx: 1.05, eyes: 'squeeze', hand: [40, 11] }, button: { ...onDesk, kind: 'flat', s: [1.12, 0.84] }, fx: [['shock', SHOCK, [BUTTON_X, 8]], ['impact', IMPACT, [BUTTON_X, 10], { scale: [1.1, 0.8] }]] },
  // Reset! The button springs back, the shock blows his hair and throws him upright.
  { body: { x: HOME - 1, lean: 10, tilt: 9, sy: 1.04, blown: true, eyes: 'squeeze', hand: [58, 20] }, button: { ...onDesk, s: [1, 1.3] }, fx: [['shock', SHOCK, [BUTTON_X, 8]]], reset: { s: 0.34 } },
  { body: { lean: 15, tilt: 10, sy: 1.02, blown: true, eyes: 'wide', hand: [66, 12] }, button: { ...onDesk, kind: 'half', s: [1.06, 0.95] }, fx: [['shards', SHARDS, [BUTTON_X, 8]]], reset: { s: 0.86, r: -8 } },
  { body: { lean: 8, tilt: 6, blown: true, eyes: 'wide', hand: [72, 2] }, button: { ...onDesk, s: [0.96, 1.1] }, fx: [['shards', SHARDS, [BUTTON_X, 8], { scale: [1.15, 1.15] }]], reset: { s: 1.06, r: 3 } },
  { body: { lean: -3, tilt: 2, eyes: 'wide' }, button: onDesk, reset: { s: 0.95, r: -7 } },
  { body: { lean: 2, eyes: 'front' }, button: onDesk, reset: { s: 1.04, r: -2 } },
  { body: { eyes: 'front' }, button: onDesk, reset: { s: 1, r: -5 } },
  // Blows on his fist, then that look again.
  { body: { lean: -2, tilt: -2, hand: [73, 3] }, button: onDesk, reset: { s: 1, r: -3 } },
  ...repeat(2, { body: { lean: -3, tilt: -3, eyes: 'closed', hand: [73, 9] }, button: onDesk, reset: { s: 1, r: -5 }, fx: [['breath', BREATH, [78, 24]]] }),
  { body: { lean: -3, tilt: -3, eyes: 'closed', hand: [73, 9] }, button: onDesk, reset: { s: 1, r: -3 }, fx: [['breath', BREATH, [76, 27], { scale: [1.3, 1.3] }]] },
  { body: { lean: -2, tilt: -1, hand: [73, 3] }, button: onDesk, reset: { s: 1, r: -5 } },
  { body: { hand: [73, -8] }, button: onDesk, reset: { s: 1, r: -3 } },
  ...repeat(2, { body: { eyes: 'front', tilt: 5 }, button: onDesk, reset: { s: 1, r: -5 } }),
  { body: { eyes: 'closed', tilt: 5 }, button: onDesk, reset: { s: 1.1 } },
  { body: { eyes: 'front', tilt: 5 }, button: onDesk, reset: { s: 0.25, r: 8 } },
  // The button sinks behind the desk.
  { body: {}, button: { x: BUTTON_X, y: -3 } },
  { body: {}, button: { x: BUTTON_X, y: -8 } },
  { body: {}, button: { x: BUTTON_X, y: -13 } },
  ...repeat(4, { body: {}, still: true }),
];
const beats = [...arrival, ...click];
const frames = beats.map(frame);

// ---- Output. The whole drawing is shifted so the resting pose sits exactly on its mark. ----
// Lottie's positive rotation is clockwise on screen, and y runs up here.
const worldPoints = ({ art, at, rotate, scale }) => {
  const cos = Math.cos(radians(rotate)), sin = Math.sin(radians(rotate));
  return Object.values(art).flat(2).map(([x, y]) => [at[0] + x * scale[0] * cos + y * scale[1] * sin, at[1] - x * scale[0] * sin + y * scale[1] * cos]);
};
const restRight = Math.max(...frames.at(-1).flatMap(worldPoints).map(([x]) => x));
const SHIFT_X = RIGHT_EDGE - restRight;

// Nothing may rise past the footer's headroom or run off the canvas.
frames.forEach((list, index) => {
  for (const item of list) {
    const points = worldPoints(item);
    const high = Math.max(...points.map(([, y]) => y)), left = Math.min(...points.map(([x]) => x)) + SHIFT_X, right = Math.max(...points.map(([x]) => x)) + SHIFT_X;
    if (high > HEADROOM || left < 0 || right > 128) console.log(`out of bounds at frame ${index}: ${item.part} high ${high.toFixed(1)} x ${left.toFixed(1)}..${right.toFixed(1)}`);
  }
});

const fill = hex => [1, 3, 5].map(at => Number.parseInt(hex.slice(at, at + 2), 16) / 255).map(v => Number(v.toFixed(4)));
const vertex = ([x, y]) => [Math.round(x * UNIT), Math.round(-y * UNIT)];
const shape = poly => {
  const zero = poly.map(() => [0, 0]);
  return { ty: 'sh', ks: { a: 0, k: { i: zero, o: zero, v: poly.map(vertex), c: true } } };
};
// Lottie's keyframed values need at least two keys, so a value that never changes goes static.
const holdKeys = (values, encode, still = encode) => {
  const keys = [];
  let last = null;
  for (const [frame, value] of values) {
    const text = String(value);
    if (text !== last) keys.push({ t: frame, s: encode(value), h: 1 });
    last = text;
  }
  return keys.length === 1 ? { a: 0, k: still(values[0][1]) } : { a: 1, k: keys };
};
const round = (value, places = 1) => Number(value.toFixed(places));

function groupsOf(part, paint) {
  const groups = new Map();
  frames.forEach((list, index) => {
    for (const { part: owner, id, art, at, rotate, scale } of list) {
      if (owner !== part || !art[paint]?.length) continue;
      if (!groups.has(id)) groups.set(id, { polys: art[paint], visible: new Map() });
      groups.get(id).visible.set(index, {
        p: [Math.round((at[0] + SHIFT_X) * UNIT), Math.round((HEIGHT / UNIT - at[1]) * UNIT)],
        r: round(rotate),
        s: [round(scale[0] * 100), round(scale[1] * 100)],
      });
    }
  });
  return [...groups.values()].map(({ polys, visible }) => {
    const opacity = [];
    for (let index = 0, last = null; index < frames.length; index += 1) {
      const value = visible.has(index) ? 100 : 0;
      if (value !== last) opacity.push({ t: index, s: [value], h: 1 });
      last = value;
    }
    const placed = [...visible.entries()];
    return {
      ty: 'gr',
      it: [
        ...polys.map(shape),
        { ty: 'fl', c: { a: 0, k: [...fill(COLORS[paint]), 1] }, o: opacity.length === 1 ? { a: 0, k: opacity[0].s[0] } : { a: 1, k: opacity }, r: 1 },
        {
          ty: 'tr',
          p: holdKeys(placed.map(([f, v]) => [f, v.p]), v => v),
          a: { a: 0, k: [0, 0] },
          s: holdKeys(placed.map(([f, v]) => [f, v.s]), v => v),
          r: holdKeys(placed.map(([f, v]) => [f, v.r]), v => [v], v => v),
          o: { a: 0, k: 100 },
        },
      ],
    };
  });
}

const layers = LAYERS.map((name, index) => {
  const [part, paint] = name.split(':');
  return {
    ddd: 0, ind: index + 1, ty: 4, nm: name, sr: 1,
    ks: { o: { a: 0, k: 100 }, r: { a: 0, k: 0 }, p: { a: 0, k: [0, 0, 0] }, a: { a: 0, k: [0, 0, 0] }, s: { a: 0, k: [100, 100, 100] } },
    ao: 0, shapes: groupsOf(part, paint), ip: 0, op: frames.length, st: 0, bm: 0,
  };
});

const art = {
  v: '5.7.4', fr: 12, ip: 0, op: frames.length, w: WIDTH, h: HEIGHT, nm: 'Codex-Tibo', ddd: 0, assets: [], layers,
  markers: [
    { tm: 0, cm: 'arrival', dr: arrival.length },
    { tm: arrival.length, cm: 'click', dr: click.length },
  ],
};
writeFileSync(OUTPUT, JSON.stringify(art) + '\n');
console.log(`${arrival.length}+${click.length} frames, ${JSON.stringify(art).length} bytes, shift ${SHIFT_X.toFixed(2)}`);
