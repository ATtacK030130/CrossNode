// Generates the DeepSeek composer mascot, drawn on Clawd's grid: one art pixel is 100 canvas
// units, flat colours, and a flip-book of poses switched by hold keyframes at 12fps.
// Run: node scripts/build-deepseek-whale.mjs
import { writeFileSync } from 'node:fs';

const OUTPUT = new URL('../packages/workbench/src/assets/deepseek/whale-composer.json', import.meta.url);
const WIDTH = 2750, HEIGHT = 1850, PIXEL = 100;
// Same footprint as Clawd: the rightmost art pixel ends 8.4px inside the composer, feet on its edge.
const LEFT = 614, BASELINE = 1850;
const COLORS = { K: '#000000', S: '#6FB1FF', W: '#C4DAFF', D: '#1D47A6', B: '#2F6BD8' };
const LAYERS = { K: 'eye', S: 'spout', W: 'belly', D: 'shade', B: 'body' };

// Rows run top to bottom and the last row stands on the baseline. Taken from the plush the whale
// girl hugs in idle-connecting.mp4: plump blue body, pale belly, darker flukes curling up behind.
const REST = [
  '...........D.D',
  '...BBBBBB..DDD',
  '..BBBBBBBB..D.',
  '.BBKBBBBBBB.B.',
  '.BBBBBBBBBBBB.',
  '.WWWWWBDBBBB..',
  '..WWWWWWBBB...',
];
const TAIL_LEFT = [
  '..........D.D.',
  '...BBBBBB.DDD.',
  '..BBBBBBBB.D..',
  '.BBKBBBBBBBB..',
  '.BBBBBBBBBBBB.',
  '.WWWWWBDBBBB..',
  '..WWWWWWBBB...',
];
const TAIL_DOWN = [
  '..............',
  '...BBBBBB.....',
  '..BBBBBBBB.D.D',
  '.BBKBBBBBBBDDD',
  '.BBBBBBBBBBBB.',
  '.WWWWWBDBBBB..',
  '..WWWWWWBBB...',
];
const SQUASH = [
  '..BBBBBBBB.D.D',
  '.BBBKBBBBB.DDD',
  'BBBBBBBBBBBBB.',
  'WWWWWWBDBBBBB.',
  '.WWWWWWWBBBB..',
];

// [column, height above the baseline]; heights assume the resting pose, before any hop.
const SPOUT = {
  rise1: [[5, 7]],
  rise2: [[5, 7], [5, 8]],
  fan: [[5, 7], [5, 8], [4, 9], [6, 9]],
  burst: [[5, 7], [4, 8], [6, 8], [3, 9], [7, 9]],
  fall: [[3, 8], [7, 8], [2, 7], [8, 7]],
  drip: [[1, 6], [9, 6]],
};

function pose(rows, { hop = 0, closed = false, spout = [] } = {}) {
  const cells = new Map();
  rows.forEach((row, index) => {
    const y = rows.length - index + hop;
    if (y < 1) return; // Below the composer's edge: the whale surfaces out of the message box.
    [...row].forEach((cell, x) => {
      if (cell !== '.') cells.set(`${x},${y}`, closed && cell === 'K' ? 'D' : cell);
    });
  });
  for (const [x, height] of spout) {
    const key = `${x},${height + hop}`;
    if (!cells.has(key)) cells.set(key, 'S');
  }
  return cells;
}
const run = (count, cells) => Array.from({ length: count }, () => cells);
const rest = pose(REST);

const arrival = [
  ...[-6, -5, -4, -3, -2, -1].map(hop => pose(REST, { hop })),
  pose(REST, { hop: 1 }),
  ...run(2, pose(SQUASH)),
  ...run(4, rest),
  ...run(2, pose(REST, { closed: true })),
  ...run(4, rest),
  ...run(2, pose(TAIL_LEFT)),
  ...run(2, rest),
  ...run(2, pose(TAIL_DOWN)),
  ...run(5, rest),
];
// Click: crouch, hop while blowing a spout that fans out, land, and shake off with the tail.
const click = [
  ...run(2, pose(SQUASH)),
  pose(REST, { hop: 1, closed: true, spout: SPOUT.rise1 }),
  ...run(2, pose(TAIL_LEFT, { hop: 1, closed: true, spout: SPOUT.rise2 })),
  ...run(2, pose(REST, { hop: 1, closed: true, spout: SPOUT.fan })),
  ...run(2, pose(TAIL_LEFT, { hop: 1, closed: true, spout: SPOUT.burst })),
  pose(REST, { closed: true, spout: SPOUT.fall }),
  ...run(2, pose(SQUASH, { spout: SPOUT.drip })),
  pose(TAIL_DOWN),
  rest,
  pose(TAIL_LEFT),
  ...run(3, rest),
];
const frames = [...arrival, ...click];

const fill = hex => [1, 3, 5].map(at => Number.parseInt(hex.slice(at, at + 2), 16) / 255).map(v => Number(v.toFixed(4)));
const rect = (x0, x1, top, bottom) => ({
  ty: 'sh',
  ks: { a: 0, k: { i: [[0, 0], [0, 0], [0, 0], [0, 0]], o: [[0, 0], [0, 0], [0, 0], [0, 0]], v: [[x0, top], [x1, top], [x1, bottom], [x0, bottom]], c: true } },
});
const identity = { ty: 'tr', p: { a: 0, k: [0, 0] }, a: { a: 0, k: [0, 0] }, s: { a: 0, k: [100, 100] }, r: { a: 0, k: 0 }, o: { a: 0, k: 100 } };

// One group per distinct pose, visible only on that pose's frames.
const poses = new Map();
frames.forEach((cells, frame) => {
  const key = [...cells].map(([at, cell]) => at + cell).sort().join(' ');
  if (!poses.has(key)) poses.set(key, { cells, frames: new Set() });
  poses.get(key).frames.add(frame);
});

const layers = Object.entries(LAYERS).map(([color, name], index) => {
  const shapes = [];
  for (const { cells, frames: visible } of poses.values()) {
    const rects = [];
    const heights = new Map();
    for (const [at, cell] of cells) {
      if (cell !== color) continue;
      const [x, y] = at.split(',').map(Number);
      heights.set(y, [...(heights.get(y) ?? []), x]);
    }
    for (const [y, columns] of heights) {
      columns.sort((a, b) => a - b);
      for (let start = 0; start < columns.length;) {
        let end = start;
        while (columns[end + 1] === columns[end] + 1) end += 1;
        rects.push(rect(LEFT + columns[start] * PIXEL, LEFT + (columns[end] + 1) * PIXEL, BASELINE - y * PIXEL, BASELINE - (y - 1) * PIXEL));
        start = end + 1;
      }
    }
    if (!rects.length) continue;
    const keys = [];
    for (let frame = 0, last = null; frame < frames.length; frame += 1) {
      const opacity = visible.has(frame) ? 100 : 0;
      if (opacity !== last) keys.push({ t: frame, s: [opacity], h: 1 });
      last = opacity;
    }
    shapes.push({ ty: 'gr', it: [...rects, { ty: 'fl', c: { a: 0, k: [...fill(COLORS[color]), 1] }, o: { a: 1, k: keys }, r: 1 }, identity] });
  }
  return {
    ddd: 0, ind: index + 1, ty: 4, nm: name, sr: 1,
    ks: { o: { a: 0, k: 100 }, r: { a: 0, k: 0 }, p: { a: 0, k: [0, 0, 0] }, a: { a: 0, k: [0, 0, 0] }, s: { a: 0, k: [100, 100, 100] } },
    ao: 0, shapes, ip: 0, op: frames.length, st: 0, bm: 0,
  };
});

const art = {
  v: '5.7.4', fr: 12, ip: 0, op: frames.length, w: WIDTH, h: HEIGHT, nm: 'DeepSeek-Whale', ddd: 0, assets: [], layers,
  markers: [
    { tm: 0, cm: 'arrival', dr: arrival.length },
    { tm: arrival.length, cm: 'click', dr: click.length },
  ],
};
writeFileSync(OUTPUT, JSON.stringify(art) + '\n');
console.log(`${frames.length} frames, ${poses.size} poses, ${JSON.stringify(art).length} bytes`);
