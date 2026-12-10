import { hash01, mixHex, type Pix } from './lib-pixel-art.ts';
import { CARD_HEAD_ROWS, type StoryChapter, type StoryLayout } from './lib-musk-story.ts';

/**
 * 1995, Zip2: a night in a Palo Alto office. Musk types the city-guide software on a beige CRT while the window
 * turns from night to dawn; the screen shows the finished map with its pins, he cheers, and the caption card
 * types out who founded it and what became of it. Everything is drawn for a strip 32 art rows tall.
 */

export const ZIP2_TIMELINE = {
  typeFrom: 900,
  typeTo: 8200,
  buildTo: 9000,
  logoTo: 9900,
  cheerFrom: 9600,
  settled: 12400,
  wipeFrom: 15200,
  loop: 16000,
} as const;
const TL = ZIP2_TIMELINE;

const C = {
  ink: '#0a0d18',
  frame: '#34467a',
  wall: '#1c2646',
  wallLine: '#212d52',
  wallDeep: '#151c36',
  floor: '#6b4733',
  floorHi: '#8a5d40',
  floorSeam: '#4d3224',
  skirting: '#2a2240',
  winFrame: '#cfd6ea',
  sill: '#a8b2d0',
  star: '#fff6d0',
  starDim: '#9aa6d8',
  moon: '#f6efc8',
  moonShade: '#cfc794',
  sun: '#ffe08a',
  sunHalo: '#ffb870',
  skyline: '#0a0f24',
  lit: '#ffd75e',
  desk: '#b3804e',
  deskHi: '#d3a06b',
  deskLo: '#7e5532',
  deskLeg: '#5b3b24',
  drawer: '#9a6a3f',
  handle: '#e8d8a8',
  chair: '#3d4c7c',
  chairHi: '#5a6fae',
  chairLo: '#27335a',
  wheel: '#2a2f45',
  crt: '#dad2b8',
  crtHi: '#f3edd9',
  crtLo: '#b5ac90',
  crtDark: '#7d7660',
  bezel: '#22232a',
  scr: '#07130f',
  scrLine: '#0b1b15',
  tower: '#d4ccb2',
  drive: '#b9b096',
  kb: '#cdc5ab',
  kbLo: '#9a927a',
  key: '#8d8670',
  mug: '#f2f2f2',
  coffee: '#5a3a24',
  steam: '#cfd6ea',
  skin: '#f1c496',
  skinLo: '#cf996f',
  hair: '#2b1e18',
  hairHi: '#53392b',
  tee: '#e9eef8',
  teeLo: '#b3bfd8',
  jeans: '#3b5c9c',
  jeansLo: '#2a4275',
  shoe: '#f5f5f5',
  sole: '#646b80',
  green: '#5af08c',
  cyan: '#9fe0ff',
  amber: '#ffcf5a',
  amberDeep: '#8a5a12',
  white: '#ffffff',
  grey: '#6f86a0',
  blue: '#1b3b9c',
  blueDeep: '#0e1f5c',
  land: '#6fb35a',
  land2: '#5ea04c',
  water: '#4aa0dc',
  road: '#f6f1de',
  block: '#cdbf8f',
  pin: '#e53935',
  card: '#121a30',
  cardHi: '#1c2848',
  cardEdge: '#33446f',
} as const;

// ---------------------------------------------------------------------------------------------------------
// The room

function drawRoom(g: Pix, layout: StoryLayout) {
  const { cols, rows, ground } = layout;
  g.rect(0, 0, cols, ground, C.wall);
  for (let x = 4; x < cols; x += 8) g.rect(x, 0, 1, ground, C.wallLine);
  g.rect(0, 0, cols, 3, C.wallDeep);
  g.rect(0, ground - 2, cols, 2, C.skirting);
  g.rect(0, ground, cols, 1, C.floorHi);
  g.rect(0, ground + 1, cols, rows - ground - 1, C.floor);
  for (let x = 6, k = 0; x < cols; x += 13, k++) {
    g.rect(x + (k & 1) * 5, ground + 1, 1, rows - ground - 1, C.floorSeam);
  }
}

const SKY = [
  { top: '#0b1230', mid: '#16214c', low: '#243060' },
  { top: '#111a40', mid: '#222b62', low: '#3a3f7c' },
  { top: '#24296a', mid: '#6a4f8e', low: '#e08a66' },
  { top: '#3c5aa8', mid: '#e8a182', low: '#ffd08a' },
] as const;
const skyStage = (t: number) => (t < 2600 ? 0 : t < 5200 ? 1 : t < 7800 ? 2 : 3);

const STARS: readonly (readonly [number, number])[] = [[3, 1], [9, 3], [16, 1], [21, 4], [6, 6], [19, 6]];
const MOON: readonly (readonly [number, number])[] = [[16, 1], [17, 3], [18, 5]];
const SKYLINE = [2, 2, 3, 3, 5, 5, 2, 2, 4, 4, 4, 2, 3, 3, 5, 5, 5, 3, 2, 2, 4, 4, 2, 2];
const LIT: readonly (readonly [number, number])[] = [[4, 3], [5, 1], [8, 2], [14, 3], [16, 2], [20, 2]];

/** The window onto the street: the sky goes from night to dawn while he works. */
function drawWindow(g: Pix, x: number, y: number, t: number) {
  const W = 24;
  const H = 13;
  const stage = skyStage(t);
  const sky = SKY[stage];
  g.rect(x - 1, y - 1, W + 2, H + 2, C.winFrame);
  g.rect(x, y, W, 5, sky.top);
  g.rect(x, y + 5, W, 4, sky.mid);
  g.rect(x, y + 9, W, H - 9, sky.low);
  const tick = Math.floor(t / 260);
  if (stage < 3) {
    STARS.forEach(([sx, sy], i) => {
      if (stage === 2 && i > 2) return;
      if ((tick + i * 3) % 9 === 0) return;
      g.dot(x + sx, y + sy, i % 2 ? C.starDim : C.star);
    });
    const [mx, my] = MOON[stage];
    g.blob(x + mx, y + my, 4, 4, C.moon);
    g.dot(x + mx + 2, y + my + 2, C.moonShade);
  } else {
    g.blob(x + 8, y + 5, 7, 7, C.sunHalo);
    g.blob(x + 9, y + 6, 5, 5, C.sun);
  }
  SKYLINE.forEach((h, i) => g.rect(x + i, y + H - h, 1, h, C.skyline));
  if (stage < 3) {
    for (const [col, up] of LIT) {
      if (stage === 2 && col % 2) continue;
      if (up < SKYLINE[col] - 1) g.dot(x + col, y + H - 1 - up, C.lit);
    }
  }
  g.rect(x + 11, y, 2, H, C.winFrame);
  g.rect(x, y + 6, W, 2, C.winFrame);
  g.rect(x - 3, y + H + 1, W + 6, 2, C.sill);
}

// ---------------------------------------------------------------------------------------------------------
// The screen

const CODE_COLORS = [C.green, C.cyan, C.amber, C.white, C.grey] as const;
const LINE_MS = 620;

interface Segment {
  len: number;
  color: string;
}

/** A made-up line of code: a few tokens after an indent. The same line number always gives the same line. */
function codeLine(index: number, room: number): { indent: number; segments: Segment[] } {
  const indent = Math.floor(hash01(index * 7 + 1) * 3) * 2;
  const count = 2 + Math.floor(hash01(index * 7 + 2) * 3);
  const segments: Segment[] = [];
  let used = indent;
  for (let s = 0; s < count; s++) {
    const len = 2 + Math.floor(hash01(index * 7 + 3 + s) * 5);
    if (used + len > room) break;
    segments.push({ len, color: CODE_COLORS[Math.floor(hash01(index * 11 + s * 3) * CODE_COLORS.length)] });
    used += len + 1;
  }
  return { indent, segments };
}

function drawCode(g: Pix, x: number, y: number, w: number, h: number, t: number) {
  g.rect(x, y, w, h, C.scr);
  for (let r = 0; r < h; r += 2) g.rect(x, y + r, w, 1, C.scrLine);
  const elapsed = t - TL.typeFrom;
  const current = Math.floor(elapsed / LINE_MS);
  const progress = (elapsed % LINE_MS) / LINE_MS;
  const visible = Math.floor(h / 2);
  const first = Math.max(0, current - (visible - 1));
  for (let i = first; i <= current; i++) {
    const row = y + 1 + (i - first) * 2;
    const line = codeLine(i, w - 2);
    const total = line.segments.reduce((sum, seg) => sum + seg.len + 1, 0);
    let budget = i === current ? Math.floor(total * progress) : Infinity;
    let cx = x + 1 + line.indent;
    for (const seg of line.segments) {
      if (budget <= 0) break;
      const len = Math.min(seg.len, budget);
      g.rect(cx, row, len, 1, seg.color);
      cx += len + (len === seg.len ? 1 : 0);
      budget -= seg.len + 1;
    }
    if (i === current && Math.floor(t / 300) % 2 === 0) g.rect(cx, row, 2, 1, C.white);
  }
}

function drawBuild(g: Pix, x: number, y: number, w: number, h: number, t: number) {
  const k = (t - TL.typeTo) / (TL.buildTo - TL.typeTo);
  g.rect(x, y, w, h, C.blue);
  const flicker = Math.floor(t / 90) % 2;
  g.rect(x + 1, y + 1, Math.round((w - 2) * (0.5 + 0.4 * hash01(Math.floor(t / 90)))), 1, C.cyan);
  g.rect(x + 1, y + 3, Math.round((w - 2) * 0.4), 1, C.white);
  g.dither(x, y + 4, w, 1, C.blueDeep, flicker);
  g.rect(x + 1, y + h - 3, w - 2, 3, C.white);
  g.rect(x + 2, y + h - 2, w - 4, 1, C.blueDeep);
  g.rect(x + 2, y + h - 2, Math.round((w - 4) * Math.min(1, k)), 1, C.green);
}

function drawLogo(g: Pix, x: number, y: number, w: number, h: number, t: number) {
  g.rect(x, y, w, h, C.blue);
  const left = x + Math.floor((w - 15) / 2);
  g.text('ZIP2', left + 1, y + 2, C.blueDeep, { font: 'small' });
  g.text('ZIP2', left, y + 1, C.amber, { font: 'small' });
  g.rect(x + 2, y + 7, w - 4, 1, C.amber);
  if (t < TL.buildTo + 120) g.rect(x, y, w, h, C.white);
}

const PIN = ['.rr.', 'rwwr', '.rr.', '..r.'];
const PINS: readonly (readonly [number, number, number])[] = [[4, 2, 250], [12, 3, 850], [8, 1, 1450]];
const PIN_DROP = [-3, -2, 0, -1] as const;

function drawMap(g: Pix, x: number, y: number, w: number, h: number, t: number) {
  g.rect(x, y, w, h, C.land);
  g.dither(x, y, w, h, C.land2);
  for (let r = 0; r < h; r++) g.rect(x + 2 + Math.floor(r * 1.9), y + r, 3, 1, C.water);
  g.rect(x, y + 3, w, 1, C.road);
  g.rect(x + 12, y, 1, h, C.road);
  g.rect(x + 17, y + 4, 1, h - 4, C.road);
  for (const [bx, by] of [[14, 1], [17, 1], [5, 5], [8, 5], [14, 5], [18, 6]]) g.rect(x + bx, y + by, 2, 2, C.block);
  const elapsed = t - TL.logoTo;
  PINS.forEach(([px, py, at]) => {
    const since = elapsed - at;
    if (since < 0) return;
    const drop = since < 360 ? PIN_DROP[Math.floor(since / 90)] : 0;
    g.sprite(PIN, { r: C.pin, w: C.white }, x + px, Math.max(y, y + py + drop));
  });
}

function drawScreen(g: Pix, x: number, y: number, w: number, h: number, t: number) {
  if (t < TL.typeFrom) {
    g.rect(x, y, w, h, C.scr);
    g.rect(x + 1, y + 1, 4, 1, C.green);
    if (Math.floor(t / 250) % 2 === 0) g.rect(x + 6, y + 1, 2, 1, C.green);
  } else if (t < TL.typeTo) drawCode(g, x, y, w, h, t);
  else if (t < TL.buildTo) drawBuild(g, x, y, w, h, t);
  else if (t < TL.logoTo) drawLogo(g, x, y, w, h, t);
  else drawMap(g, x, y, w, h, t);
}

/** The colour the screen throws onto the wall around it: its own light, half-way into the wall. */
function screenGlow(t: number): string {
  const light = t < TL.typeFrom ? '#2a5a4c' : t < TL.typeTo ? '#3d9a6c' : t < TL.logoTo ? '#4f6fe0' : '#7ac46a';
  return mixHex(C.wall, light, 0.5);
}

function drawCrt(g: Pix, x: number, y: number, t: number) {
  g.dither(x - 2, y - 2, 30, 19, screenGlow(t), 0);
  g.blob(x, y, 26, 15, C.crt);
  g.rect(x + 1, y, 24, 1, C.crtHi);
  g.rect(x + 1, y + 13, 24, 2, C.crtLo);
  g.rect(x + 2, y + 2, 22, 10, C.bezel);
  drawScreen(g, x + 3, y + 3, 20, 8, t);
  g.rect(x + 5, y + 13, 8, 1, C.crtDark);
  g.dot(x + 21, y + 13, t < TL.typeFrom ? C.pin : C.green);
}

// ---------------------------------------------------------------------------------------------------------
// Desk and things on it. Heights are counted in rows above the ground row G.

function drawDesk(g: Pix, gx: number, G: number, tower: boolean, t: number) {
  const X = (dx: number) => gx + dx;
  const Y = (dy: number) => G + dy;
  // Legs and the drawer unit, under the top.
  g.rect(X(26), Y(-9), 2, 9, C.deskLeg);
  g.rect(X(82), Y(-9), 2, 9, C.deskLeg);
  g.rect(X(60), Y(-9), 22, 8, C.drawer);
  g.rect(X(60), Y(-5), 22, 1, C.deskLo);
  g.rect(X(69), Y(-7), 4, 1, C.handle);
  g.rect(X(69), Y(-3), 4, 1, C.handle);
  // The top.
  g.rect(X(12), Y(-11), 72, 1, C.deskHi);
  g.rect(X(12), Y(-10), 72, 1, C.desk);
  g.rect(X(13), Y(-9), 70, 1, C.deskLo);

  drawCrt(g, X(38), Y(-26), t);

  // Keyboard.
  g.rect(X(23), Y(-13), 12, 2, C.kb);
  g.rect(X(23), Y(-12), 12, 1, C.kbLo);
  for (let i = 1; i < 11; i += 2) g.dot(X(23) + i, Y(-13), C.key);

  // Mug with a wisp of steam.
  g.rect(X(64), Y(-15), 3, 4, C.mug);
  g.dot(X(67), Y(-14), C.mug);
  g.rect(X(64), Y(-15), 3, 1, C.coffee);
  const wisp = Math.floor(t / 420) % 2;
  g.dot(X(65) + wisp, Y(-17), C.steam);
  g.dot(X(65) + 1 - wisp, Y(-19), C.steam);

  if (tower) {
    const px = X(69);
    const py = Y(-24);
    g.blob(px, py, 13, 13, C.tower);
    g.rect(px + 1, py, 11, 1, C.crtHi);
    g.rect(px, py + 11, 13, 2, C.crtLo);
    g.rect(px + 2, py + 2, 9, 3, C.drive);
    g.rect(px + 3, py + 3, 5, 1, C.bezel);
    g.rect(px + 2, py + 6, 9, 2, C.drive);
    g.rect(px + 3, py + 7, 5, 1, C.crtDark);
    g.dot(px + 9, py + 9, C.green);
    g.dot(px + 11, py + 9, C.pin);
  }
}

// ---------------------------------------------------------------------------------------------------------
// The person

interface Part {
  x: number;
  y: number;
  w: number;
  h: number;
  c: string;
}

/** Fills the parts with one dark outline around the whole shape, none between them. */
function silhouette(g: Pix, parts: readonly Part[]) {
  for (const p of parts) g.blob(p.x - 1, p.y - 1, p.w + 2, p.h + 2, C.ink);
  for (const p of parts) g.rect(p.x, p.y, p.w, p.h, p.c);
}

/** A limb as a chain of small squares along a line, so it can slope and bend without leaving the pixel grid. */
function limb(x0: number, y0: number, x1: number, y1: number, thick: number, c: string): Part[] {
  const steps = Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0), 1);
  const parts: Part[] = [];
  for (let i = 0; i <= steps; i++) {
    parts.push({
      x: Math.round(x0 + ((x1 - x0) * i) / steps),
      y: Math.round(y0 + ((y1 - y0) * i) / steps),
      w: thick,
      h: thick,
      c,
    });
  }
  return parts;
}

// Seen from the side, facing right: hair behind and above, the face on the right, a nose, an ear, an eye.
const HEAD = [
  '...oooooo....',
  '..ohhhhhhoo..',
  '.ohhgghhhhho.',
  'ohhhhhhhhsso.',
  'ohhhhhhhssso.',
  'ohhhkhssesso.',
  'ohhhkksssssso',
  '.ohhhsssmsso.',
  '..ohhssssoo..',
  '....oooooo...',
];

function drawChair(g: Pix, gx: number, G: number) {
  const X = (dx: number) => gx + dx;
  const Y = (dy: number) => G + dy;
  silhouette(g, [
    { x: X(0), y: Y(-16), w: 3, h: 10, c: C.chair },
    { x: X(0), y: Y(-6), w: 15, h: 2, c: C.chair },
    { x: X(6), y: Y(-4), w: 2, h: 1, c: C.chairLo },
    { x: X(2), y: Y(-3), w: 11, h: 1, c: C.chairLo },
    { x: X(1), y: Y(-2), w: 3, h: 2, c: C.wheel },
    { x: X(11), y: Y(-2), w: 3, h: 2, c: C.wheel },
  ]);
  g.rect(X(0), Y(-16), 1, 10, C.chairHi);
  g.rect(X(0), Y(-6), 15, 1, C.chairHi);
}

function drawMusk(g: Pix, gx: number, G: number, t: number) {
  const X = (dx: number) => gx + dx;
  const Y = (dy: number) => G + dy;
  const typing = t >= TL.typeFrom && t < TL.typeTo;
  const cheering = t >= TL.cheerFrom && t < TL.wipeFrom;
  const beat = Math.floor(t / 130) % 2;
  const dip = typing && Math.floor(t / 520) % 4 === 0 ? 1 : 0;
  const blink = !cheering && t % 3300 > 3150;

  if (cheering) {
    // The far arm goes up behind the head.
    silhouette(g, [
      ...limb(X(6), Y(-14), X(1), Y(-19), 3, C.teeLo),
      ...limb(X(1), Y(-19), X(-1 - beat), Y(-25), 3, C.skinLo),
    ]);
  }

  silhouette(g, [
    { x: X(4), y: Y(-8), w: 14, h: 3, c: C.jeans },
    { x: X(14), y: Y(-6), w: 4, h: 3, c: C.jeans },
    { x: X(14), y: Y(-3), w: 8, h: 3, c: C.shoe },
    { x: X(4), y: Y(-15), w: 8, h: 8, c: C.tee },
    { x: X(7), y: Y(-16), w: 3, h: 2, c: C.skin },
  ]);
  g.rect(X(4), Y(-6), 14, 1, C.jeansLo);
  g.rect(X(17), Y(-5), 1, 2, C.jeansLo);
  g.rect(X(14), Y(-1), 8, 1, C.sole);
  g.rect(X(4), Y(-14), 1, 7, C.teeLo);

  g.sprite(
    HEAD,
    {
      o: C.ink,
      h: C.hair,
      g: C.hairHi,
      s: C.skin,
      k: C.skinLo,
      e: blink ? C.skinLo : C.ink,
      m: cheering ? '#8a2f35' : C.skinLo,
    },
    X(3),
    Y(-25) + dip,
  );

  if (cheering) {
    silhouette(g, [
      ...limb(X(10), Y(-13), X(17), Y(-16), 3, C.tee),
      ...limb(X(17), Y(-16), X(20 + beat), Y(-25), 3, C.skin),
    ]);
  } else {
    const rise = typing ? beat : 0;
    silhouette(g, [
      ...limb(X(10), Y(-14), X(10), Y(-11), 3, C.tee),
      ...limb(X(11), Y(-11), X(21), Y(-12 - rise), 2, C.skin),
      { x: X(21), y: Y(-13 - rise), w: 3, h: 3, c: C.skin },
    ]);
  }
}

// ---------------------------------------------------------------------------------------------------------
// The card, the curtain and the frame

function drawCard(g: Pix, layout: StoryLayout, year: string, name: string) {
  const { x, y, w, h } = layout.card;
  if (w <= 0) return;
  g.rect(x, y, w, h, C.cardEdge);
  g.rect(x + 1, y + 1, w - 2, h - 2, C.card);
  g.rect(x + 1, y + 1, w - 2, 1, C.cardHi);
  const hx = x + 4;
  const hy = y + 2;
  const used = g.text(year, hx, hy, C.amber, { shadow: C.amberDeep });
  g.text(name, hx + used + 5, hy, C.white, { shadow: C.cardEdge });
  g.rect(hx, y + CARD_HEAD_ROWS - 1, w - 8, 1, C.cardEdge);
}

/** A curtain that sweeps down over the picture when the loop ends and lifts again when it restarts. */
function drawCurtain(g: Pix, layout: StoryLayout, t: number) {
  const CLOSE_MS = TL.loop - TL.wipeFrom;
  let edge: number;
  let covered: 'above' | 'below';
  if (t < CURTAIN_OPEN_MS) {
    edge = Math.round(layout.rows * (t / CURTAIN_OPEN_MS));
    covered = 'below';
  } else if (t >= TL.wipeFrom) {
    edge = Math.round(layout.rows * Math.min(1, (t - TL.wipeFrom) / CLOSE_MS));
    covered = 'above';
  } else return;
  if (covered === 'below') g.rect(0, edge, layout.cols, layout.rows - edge, C.ink);
  else g.rect(0, 0, layout.cols, edge, C.ink);
  if (edge > 0 && edge < layout.rows) g.rect(0, edge - (covered === 'above' ? 1 : 0), layout.cols, 1, C.cyan);
}

function drawFrame(g: Pix, layout: StoryLayout) {
  const { cols, rows } = layout;
  g.rect(0, 0, cols, 1, C.ink);
  g.rect(0, rows - 1, cols, 1, C.ink);
  g.rect(0, 0, 1, rows, C.ink);
  g.rect(cols - 1, 0, 1, rows, C.ink);
  g.rect(1, 1, cols - 2, 1, C.frame);
  g.rect(1, rows - 2, cols - 2, 1, C.frame);
  g.rect(1, 1, 1, rows - 2, C.frame);
  g.rect(cols - 2, 1, 1, rows - 2, C.frame);
  // Round the four corners by two pixels.
  for (const [cx, cy, sx, sy] of [[0, 0, 1, 1], [cols - 1, 0, -1, 1], [0, rows - 1, 1, -1], [cols - 1, rows - 1, -1, -1]] as const) {
    g.clear(cx, cy, 1, 1);
    g.clear(cx + sx, cy, 1, 1);
    g.clear(cx, cy + sy, 1, 1);
    g.rect(cx + sx * 2, cy, 1, 1, C.ink);
    g.rect(cx, cy + sy * 2, 1, 1, C.ink);
    g.rect(cx + sx, cy + sy, 1, 1, C.ink);
  }
}

// ---------------------------------------------------------------------------------------------------------

const HERO_W = 82;
const WINDOW_W = 34;
const CURTAIN_OPEN_MS = 500;

function draw(g: Pix, layout: StoryLayout, t: number) {
  const { x, w } = layout.stage;
  const hasWindow = w >= HERO_W + WINDOW_W + 6;
  const span = hasWindow ? HERO_W + WINDOW_W : HERO_W;
  const left = x + Math.max(0, Math.floor((w - span) / 2));
  const gx = left + (hasWindow ? WINDOW_W : 0);
  const G = layout.ground;

  drawRoom(g, layout);
  if (hasWindow) drawWindow(g, gx - 30, G - 25, t);
  drawChair(g, gx, G);
  drawDesk(g, gx, G, w >= HERO_W, t);
  drawMusk(g, gx, G, t);
  drawCard(g, layout, ZIP2_CHAPTER.year, ZIP2_CHAPTER.name);
  drawCurtain(g, layout, t);
  drawFrame(g, layout);
}

export const ZIP2_CHAPTER: StoryChapter = {
  id: 'zip2',
  year: '1995',
  name: 'ZIP2',
  loopMs: TL.loop,
  settledAt: 14000,
  captions: [
    {
      zh: '与弟弟 Kimbal、Greg Kouri 共同创立',
      en: 'Co-founded with his brother Kimbal and Greg Kouri',
      from: 1400,
      to: 4600,
      tone: 'body',
    },
    {
      zh: '1999.02 Compaq 以 3.07 亿美元现金收购',
      en: 'Feb 1999: bought by Compaq for $307M in cash',
      from: 10000,
      to: 12000,
      tone: 'result',
    },
    {
      zh: '持股约 7%，到手约 2200 万美元',
      en: 'He held about 7% and took home about $22M',
      from: 12000,
      to: 14000,
      tone: 'note',
    },
  ],
  draw,
  veiled: (t) => t < CURTAIN_OPEN_MS || t >= TL.wipeFrom,
};
