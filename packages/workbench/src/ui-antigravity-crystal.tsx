import { useLayoutEffect, useRef } from 'react';
import { CrystalMotion, HOLLOW, sheen, type CrystalState, type Pool, type Rgb, type Star } from './lib-antigravity-crystal.ts';
import { TAU, clamp, mix, onFrame } from './lib-motion.ts';

/** CSS pixels of the glyph; matches --live-icon. */
const SIZE = 21;
/** Light and shards may reach a little beyond the 30 x 30 field. */
const EDGE = 7, SPAN = 30 + 2 * EDGE;
type Stops = ReadonlyArray<readonly [at: number, colour: string, alpha: number]>;
const GLOW: Stops = [[0, '255,255,255', 0.62], [0.34, '147,213,255', 0.42], [0.64, '155,130,255', 0.22], [0.84, '255,215,112', 0.1], [1, '255,255,255', 0]];
const CORE: Stops = [[0, '255,255,255', 0.96], [0.42, '168,228,255', 0.65], [0.72, '196,166,255', 0.28], [1, '255,255,255', 0]];

function isDark(): boolean {
  const { theme } = document.documentElement.dataset;
  return theme === 'dark' || (theme === 'auto' && window.matchMedia('(prefers-color-scheme: dark)').matches);
}

/** Draws the pixels large and on whole device pixels first, then scales them down once, so the stone stays sharp. */
function createPainter(canvas: HTMLCanvasElement) {
  const big = document.createElement('canvas'), ctx = canvas.getContext('2d'), pen = big.getContext('2d');
  if (!ctx || !pen) return () => {};
  let ratio = 0, k = 1, q = 4;
  const fit = () => {
    ratio = window.devicePixelRatio || 1;
    k = SIZE * ratio / 30;
    // Whole device pixels per cell wherever that is close.
    const whole = Math.round(k);
    if (whole && Math.abs(k / whole - 1) < 0.08) k = whole;
    q = Number.isInteger(k) ? k * Math.max(1, Math.round(4 / k)) : Math.max(4, Math.ceil(k * 2));
    const px = Math.round(SPAN * k), shift = (SIZE - px / ratio) / 2 + 'px';
    canvas.width = canvas.height = px;
    big.width = big.height = SPAN * q;
    Object.assign(canvas.style, { width: px / ratio + 'px', height: px / ratio + 'px', left: shift, top: shift });
  };
  const fill = (c: Rgb, light: number, alpha: number) => {
    const lit = clamp(light, 0, 0.92);
    pen.globalAlpha = clamp(alpha);
    pen.fillStyle = `rgb(${Math.round(mix(c[0], 255, lit))},${Math.round(mix(c[1], 255, lit))},${Math.round(mix(c[2], 255, lit))})`;
  };
  const at = (value: number) => Math.round((value + EDGE) * q);
  const dot = (x: number, y: number) => pen.fillRect(at(x), at(y), q, q);
  const star = ([x, y, size, strong]: Star, open: number, dark: boolean) => {
    const much = size * open;
    if (much < 0.08) return;
    const reach = 2.6 * much, half = 0.55 * Math.min(1, 0.5 + much / 2);
    const cross = (grow: number) => {
      const a = half + grow, b = reach + grow;
      pen.fillRect((x - a + EDGE) * q, (y - b + EDGE) * q, 2 * a * q, 2 * b * q);
      pen.fillRect((x - b + EDGE) * q, (y - a + EDGE) * q, 2 * b * q, 2 * a * q);
    };
    if (!dark) { // on paper it needs a warm edge to be seen
      fill([255, 196, 60], 0, strong ? 0.75 : 0.4);
      cross(0.45);
    }
    fill([255, 255, 255], 0, 1);
    cross(0);
    fill([255, 244, 176], 0, 1);
    pen.fillRect((x - half + EDGE) * q, (y - half + EDGE) * q, 2 * half * q, 2 * half * q);
  };
  const pool = ([x, y, radius, strength]: Pool, stops: Stops, open: number) => {
    const much = clamp(strength * open);
    if (much < 0.01 || radius <= 0) return;
    const gradient = ctx.createRadialGradient(x, y, 0, x, y, radius);
    for (const [stop, colour, alpha] of stops) gradient.addColorStop(stop, `rgba(${colour},${alpha * much})`);
    ctx.fillStyle = gradient;
    ctx.beginPath();
    ctx.arc(x, y, radius, 0, TAU);
    ctx.fill();
  };
  return ({ pose, slots, grains, motes, lamp, open, focus }: CrystalMotion) => {
    if (ratio !== (window.devicePixelRatio || 1)) fit();
    pen.setTransform(1, 0, 0, 1, 0, 0);
    pen.clearRect(0, 0, big.width, big.height);
    if (pose.text && open > 0.02) { // the page, seen only through the lens
      const { grains, dx, dy } = pose.text;
      pen.save();
      pen.beginPath();
      for (const [x, y] of HOLLOW) pen.rect(at(x + dx), at(y + dy), q, q);
      pen.clip();
      for (const p of grains) {
        fill(p.c, p.lit ?? 0, (p.al ?? 1) * open);
        dot(p.x, p.y);
      }
      pen.restore();
    }
    if (grains) for (const p of grains) { // the stone, packed pixel by pixel
      fill(p.c, (p.lit ?? 0) + (lamp ? sheen(lamp.sheen, p.x + 0.5, p.y + 0.5, focus[0]) : 0), p.al ?? 1);
      dot(p.x, p.y);
    }
    else slots.forEach((slot, i) => {
      if (slot.al < 0.02) return;
      const turned = Math.abs(slot.a) > 0.004 || Math.abs(slot.s - 1) > 0.004;
      if (turned) {
        pen.setTransform(q * slot.s, 0, 0, q * slot.s, (slot.cx + EDGE) * q, (slot.cy + EDGE) * q);
        pen.rotate(slot.a);
      }
      for (const cell of slot.cells) {
        const x = slot.cx + cell.dx, y = slot.cy + cell.dy;
        fill(cell.c, slot.hot + pose.lit(x, y, i) * open + (lamp ? sheen(lamp.sheen, x, y, focus[0]) : 0), slot.al);
        if (turned) pen.fillRect(cell.dx - 0.54, cell.dy - 0.54, 1.08, 1.08);
        else dot(x - 0.5, y - 0.5);
      }
      if (turned) pen.setTransform(1, 0, 0, 1, 0, 0);
    });
    for (const p of pose.extra ?? []) {
      fill(p.c, (p.lit ?? 0) + 0.8 * (1 - open), (p.al ?? 1) * open);
      dot(p.x, p.y);
    }
    for (const mote of motes) {
      fill(mote.c, 0.2, 1.6 * (1 - mote.age / mote.life));
      dot(mote.x, mote.y);
    }
    const dark = isDark();
    for (const each of pose.stars ?? []) star(each, open, dark);
    for (const each of lamp?.stars ?? []) star(each, 1, dark);
    pen.globalAlpha = 1;

    // The light lies behind the stone.
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.setTransform(k, 0, 0, k, EDGE * k, EDGE * k);
    for (const each of pose.core ?? []) pool(each, CORE, open);
    for (const each of lamp?.core ?? []) pool(each, CORE, 1);
    for (const each of pose.glow ?? []) pool(each, GLOW, open);
    for (const each of lamp?.glow ?? []) pool(each, GLOW, 1);
    const bloom = (lamp?.bloom ?? 1) * (pose.bloom ?? 1), [fx, fy] = focus;
    ctx.translate(fx, fy);
    ctx.scale(bloom, bloom);
    ctx.translate(-fx, -fy);
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(big, -EDGE, -EDGE, SPAN, SPAN);
  };
}

export function AntigravityCrystal({ state, still }: { state: CrystalState; still: boolean }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const parts = useRef<{ motion: CrystalMotion; paint: (motion: CrystalMotion) => void }>(null);
  useLayoutEffect(() => {
    parts.current ??= { motion: new CrystalMotion(state), paint: createPainter(ref.current!) };
    const { motion, paint } = parts.current;
    if (still) motion.hold(state);
    else motion.go(state);
    paint(motion);
  }, [state, still]);
  useLayoutEffect(() => {
    if (still) return;
    return onFrame((ms) => {
      const { motion, paint } = parts.current!;
      motion.advance(ms / 1000);
      paint(motion);
    });
  }, [still]);
  return <span className="ag-crystal" data-state={state} aria-hidden="true"><canvas ref={ref} /></span>;
}
