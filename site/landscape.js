import { memo, useLayoutEffect, useRef } from 'react';
import { ramp, smooth } from './tour-renderer.js';

// The original print's contours in a 600×385 coordinate system. All geometry
// stays in CSS-independent scene space. No bitmap assets are used for the lake.
const pine = new Path2D(
  'M0 0V-68L-2 -55 -1 -56 -6 -48 -2 -49 -9 -38 -5 -39 -12 -30 -5 -32 -14 -19 -9 -21 -15 -11 -2 -14 -1 0H1L2 -14 15 -12 9 -19 12 -18 5 -31 11 -29 5 -39 8 -38 3 -50 6 -47 1 -57 2 -56 0 -68',
);
const clouds = new Path2D(
  'M47 92h116l23 3 119 4-85 3-49-3-124-2zM333 140l67-5 27-2h54l119-10v7l-50 4-79 4zM15 138l119-2 44-6 93 4-114 6zM400 68l70-5 130-1v4z',
);
const hills = new Path2D(
  'M0 136 76 180 102 174 196 212 247 202 272 178 454 209 487 179 514 170 586 148 600 146V320H0Z',
);
const summit = new Path2D(
  'M42 251 162 201 210 170 257 132 271 122 288 102 298 104 312 101 328 106 335 104 374 143 441 192 552 246Z',
);
const snow = new Path2D(
  'M187 190l70-58 14-10 17-20 10 2 14-3 16 5 7-2 39 39 40 31-51-27-25-22 12 22-22-17 1 10-15-24-8 21-3-8-12 28 3-27-22 18 9-18-32 37 8-18-28 19 11-15z',
);
const ridge = new Path2D(
  'm293 112-42 55 10-23-97 78 48-31-35 32-60 17-63 2 109-41 48-33 46-36 14-10 17-20z',
);
const fold = new Path2D(
  'M0 143 68 179 98 192 143 215 170 211 228 232 266 238 329 258 439 209 476 214 502 199 554 184 600 160V276H0Z',
);
const slope = new Path2D('m0 180 70 31 37 3 39 20 95 22 38 11h65l125-25 56-30 75-17v111H0z');
const shadow = new Path2D('M50 260h502l-78 5-61 8-39 3-50 12-49-7-115-5z');
const islands = new Path2D('M0 209l188 50 42 5-99 7-131 8zM600 210 401 266 310 274 600 285z');
const temple = new Path2D(
  'M420 246h48l-17-9-4-5-3-15-2 15-5 6zm-4 9h56l-14-6-1-4h-26l-1 4zm7 6h42l-7-3v-4h-28v4z',
);
const shore = new Path2D(
  'M0 250l134 54 40 16 66 6-50 8L0 375zM600 222l-71 71-110 27-138 48-106 17h425z',
);
const boat = new Path2D('m300 306 28 1-6 5h-15zm13-1v-23l-11 22zm2 0v-20l9 19z');
function grove(count, left, spread, ground, slope, size) {
  const group = new Path2D();
  for (let i = 0; i < count; i++) {
    const x = (i * spread) / count;
    const h = size * (0.45 + 0.52 * Math.sin(i * 8) ** 2 + 0.1 * Math.sin(i * 13));
    group.addPath(pine, new DOMMatrix([h, 0, 0, h, left + x, ground + x * slope]));
  }
  return group;
}
const distant = [grove(46, 0, 194, 227, 0.21, 0.61), grove(45, 384, 224, 275, -0.24, 0.55)];
const near = [
  grove(30, -10, 164, 276, 0.34, 1.05),
  grove(25, 450, 158, 330, -0.52, 1.25),
  grove(12, 509, 115, 353, -0.3, 2.14),
];
const afternoon = [
  [241, 186, 126],
  [255, 235, 188],
  [221, 75, 44],
  [232, 161, 94],
  [202, 99, 61],
  [150, 67, 54],
  [83, 41, 41],
  [40, 30, 36],
];
const evening = [
  [22, 18, 48],
  [142, 91, 130],
  [251, 164, 113],
  [151, 100, 129],
  [105, 66, 105],
  [73, 49, 82],
  [41, 31, 57],
  [21, 18, 41],
];
const mix = (a, b, k) =>
  'rgb(' + a.map((channel, i) => Math.round(channel + (b[i] - channel) * k)).join(',') + ')';

function render(g, seconds, dusk, live) {
  const { width, height } = g.canvas;
  const scale = Math.max(width / 600, height / 385);
  g.setTransform(scale, 0, 0, scale, (width - 600 * scale) / 2, (height - 385 * scale) / 2);
  const ink = afternoon.map((c, i) => mix(c, evening[i], dusk));
  function fill(color, ...pieces) {
    g.fillStyle = color;
    for (const piece of pieces) g.fill(piece);
  }
  function gradient(top, bottom, y, h) {
    const brush = g.createLinearGradient(0, y, 0, h);
    brush.addColorStop(0, top);
    brush.addColorStop(1, bottom);
    return brush;
  }
  function disc(x, y, r, color) {
    g.beginPath();
    g.arc(x, y, r, 0, Math.PI * 2);
    g.fillStyle = color;
    g.fill();
  }
  g.fillStyle = gradient(ink[0], ink[1], 0, 244);
  g.fillRect(0, 0, 600, 385);
  for (let i = 1; dusk > 0 && i <= 76; i++) {
    g.globalAlpha = dusk * (0.55 + 0.34 * Math.cos(i + seconds * 1.65));
    disc((i * 163) % 603, (i * 131) % 175, (i % 4) * 0.33 + 0.57, '#fff2ce');
  }
  g.globalAlpha = 1;
  // Sunset passes behind the ridge. The moon follows a separate arc.
  const sx = 421 + 44 * dusk;
  const sy = 106 + 139 * dusk + Math.sin(seconds * 0.39) * 3;
  const mx = 357 + 57 * dusk,
    my = 251 - 153 * dusk;
  const glow = g.createRadialGradient(sx, sy, 30, sx, sy, 170);
  glow.addColorStop(0, '#fff0ae9c');
  glow.addColorStop(1, '#f6250200');
  g.globalAlpha = 1 - dusk;
  disc(sx, sy, 170, glow);
  disc(sx, sy, 56, ink[2]);
  g.globalAlpha = dusk;
  const halo = g.createRadialGradient(mx, my, 32, mx, my, 100);
  halo.addColorStop(0, '#fff8dd57');
  halo.addColorStop(1, '#ffe1d200');
  disc(mx, my, 100, halo);
  disc(mx, my, 41, '#ffe5b5');
  g.save();
  g.translate(Math.sin(seconds * 0.13) * 38, 0);
  g.globalAlpha = 0.66 - 0.48 * dusk;
  fill('#fff2cb', clouds);
  g.restore();
  g.globalAlpha = 1;
  fill(ink[3], hills);
  fill(gradient(ink[6], ink[4], 105, 253), summit);
  fill(mix([255, 232, 183], [209, 173, 193], dusk), snow);
  g.globalAlpha = 0.68;
  fill(ink[3], ridge);
  g.globalAlpha = 1;
  fill(ink[4], fold);
  fill(ink[5], slope);

  // Sunlight skips across short, independently moving wave fronts. Draw the
  // reflected mountain from the sky above the waterline.
  g.fillStyle = gradient(ink[1], ink[3], 260, 385);
  g.fillRect(0, 260, 600, 125);
  g.globalAlpha = 0.2;
  fill(ink[5], shadow);
  g.globalAlpha = 1;
  if (live > 0) {
    g.save();
    g.beginPath();
    g.rect(0, 260, 600, 126);
    g.clip();
    g.globalAlpha = 0.29 * live;
    const shoreline = height / 2 + (260 - 192.5) * scale;
    // Flip the current sky around the lake horizon, compressing it in depth.
    g.translate(300, 260);
    g.scale(1, -0.55);
    g.drawImage(g.canvas, -width / (2 * scale), -shoreline / scale, width / scale, height / scale);
    g.restore();
  }
  const light = 422 - 71 * dusk;
  for (let i = 0; i < 96; i++) {
    const depth = ((i * 37) % 104) / 104;
    const phase = i * 41 + seconds * (0.94 + depth * 0.83);
    const x = ((i * 173) % 600) + Math.sin(phase) * 8;
    g.globalAlpha = (0.18 + 0.25 * live) * (0.68 + 0.32 * Math.cos(phase * 1.37));
    g.fillStyle = i % 3 ? ink[4] : '#fff2c9';
    g.fillRect(x, 264 + depth * 108 + Math.cos(phase * 0.72), 6 + depth * 40, 1 + depth);
    if (i < 42 && live > 0) {
      g.globalAlpha = live * (0.58 + 0.32 * Math.sin(phase * 1.5));
      g.fillStyle = '#ffe9b8';
      g.fillRect(
        light - 22 + Math.sin(phase * 0.6) * 14 - depth * 47,
        263 + depth * 76,
        9 + 24 * (0.5 + 0.5 * Math.cos(phase)),
        1.7,
      );
    }
  }
  g.globalAlpha = 1;
  fill(ink[6], islands, ...distant, temple);
  if (dusk > 0) {
    g.globalAlpha = dusk;
    g.fillStyle = '#ffdc8c';
    for (let i = 0; i < 4; i++) g.fillRect(433 + i * 6, 246, 3, 3);
    g.globalAlpha = 1;
  }
  g.save();
  const x = 314 + live * 53 * Math.sin(seconds * 0.37 - 3.24),
    y = 306 + live * Math.sin(2.1 * seconds) * 1.6;
  g.translate(x, y);
  g.rotate(live * 0.045 * Math.sin(seconds * 1.62));
  g.translate(-314, -306);
  g.globalAlpha = 0.7 * live;
  g.fillStyle = '#ffebc4';
  for (let i = 0; i < 5; i++)
    g.fillRect(296 - i * 5, 309 + i * 1.65, 15 + i * 8 + 3 * Math.cos(i + seconds * 2.6), 0.92);
  g.globalAlpha = 1;
  fill(ink[7], boat);
  g.restore();
  fill(ink[7], shore, ...near);

  g.lineWidth = 2;
  g.lineCap = 'round';
  g.strokeStyle = mix([93, 44, 38], [248, 204, 166], dusk);
  for (let i = 0; i < 3; i++) {
    const wing = 5.4 * Math.sin(seconds * 4.2 + i * 0.81),
      dx = 13 - i * 2;
    const x = 111 + 31 * i + 58 * Math.sin(seconds * 0.25 + i * 0.06),
      y = 107 - (i % 2) * 19 + Math.sin(seconds * 0.89 + i) * 6;
    g.beginPath();
    g.moveTo(x - dx, y - wing);
    g.quadraticCurveTo(x - dx * 0.31, y - 5, x, y + 2);
    g.quadraticCurveTo(x + dx * 0.29, y - 6, x + dx, y - wing - 2);
    g.stroke();
  }
}

export const Landscape = memo(function Landscape({ clock, night }) {
  const canvas = useRef(null),
    target = useRef(night);
  useLayoutEffect(() => {
    target.current = night;
    clock.redraw();
  }, [night, clock]);
  useLayoutEffect(() => {
    const el = canvas.current;
    // The reflection samples the same canvas every frame. Keep a consistent
    // backing surface for live paint and repeated seeks.
    const ctx = el.getContext('2d', { alpha: false, willReadFrequently: true });
    if (!ctx) return;
    let previous = -1,
      dusk = Number(target.current),
      drawLast,
      lastState,
      visible = false;
    const calm = matchMedia('(prefers-reduced-motion: reduce)');
    const resize = () => {
      const ratio = Math.min(devicePixelRatio || 1, 2.5);
      visible = el.clientWidth > 0;
      if (!visible) return;
      el.width = Math.round(el.clientWidth * ratio);
      el.height = Math.round(el.clientHeight * ratio);
      drawLast?.();
    };
    const watcher = new ResizeObserver(resize);
    resize();
    watcher.observe(el);
    const unwatch = clock.paint((s, seconds, state) => {
      // No extra timers. Seeking backwards reconstructs the exact same print.
      if (
        state !== 'paused' &&
        state !== 'scroll' &&
        lastState === state &&
        !calm.matches &&
        Math.abs(seconds - previous) < 1 / 36
      )
        return;
      const dt = Math.max(0, Math.min(0.1, seconds - previous));
      previous = seconds;
      lastState = state;
      if (state !== 'manual') dusk = smooth(ramp(s, 11, 13.55)) * (1 - smooth(ramp(s, 37, 38.35)));
      else if (calm.matches) dusk = +target.current;
      else dusk += (+target.current - dusk) * (1 - Math.exp(-dt * 5.4));
      if (Math.abs(dusk - Math.round(dusk)) < 0.001 && state === 'manual') dusk = Math.round(dusk);
      const motion = state === 'manual' || s >= 15 ? 1 : smooth(ramp(s, 8.04, 9.5));
      drawLast = () => render(ctx, seconds, dusk, motion);
      if (visible) drawLast();
    });
    return () => {
      unwatch();
      watcher.disconnect();
    };
  }, [clock]);
  return <canvas ref={canvas} className="landscape" aria-hidden="true" />;
});
