import { useLayoutEffect, useRef } from 'react';
import { MarkMotion, type MarkState } from './lib-claude-mark.ts';
import { clamp, mix, onFrame } from './lib-motion.ts';

const NS = 'http://www.w3.org/2000/svg';
const f = (value: number) => value.toFixed(3);
const NECKS = [[0, 1], [0, 2], [0, 3], [1, 2], [1, 3], [2, 3]] as const;

/** Draws the motion by writing SVG geometry; nothing is transformed or scaled, so thin lines stay sharp. */
function createPainter(svg: SVGSVGElement) {
  const make = <K extends keyof SVGElementTagNameMap>(tag: K, attributes: Record<string, string> = {}) => {
    const node = document.createElementNS(NS, tag);
    for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value);
    return node;
  };
  const ink = make('path', { 'stroke-width': '1.3', opacity: '0.65' });
  const waves = [0, 1].map(() => make('circle', { cx: '10', cy: '10' }));
  const ring = make('circle', { cx: '10', cy: '10' });
  const tear = make('path', { 'stroke-width': '0.6', fill: 'currentColor' });
  const vane = make('path', { 'stroke-width': '0.5', fill: 'currentColor' });
  const shaft = make('path', { 'stroke-width': '1.5' });
  const necks = NECKS.map(() => make('line'));
  const lines = [0, 1, 2, 3].map(() => make('line'));
  svg.replaceChildren(ink, ...waves, ring, vane, shaft, ...necks, ...lines, tear);
  const show = (node: SVGElement, on: boolean) => { node.style.display = on ? '' : 'none'; };
  const line = (node: SVGLineElement, x1: number, y1: number, x2: number, y2: number, width: number) => {
    node.setAttribute('x1', f(x1));
    node.setAttribute('y1', f(y1));
    node.setAttribute('x2', f(x2));
    node.setAttribute('y2', f(y2));
    node.setAttribute('stroke-width', f(width));
  };
  return (motion: MarkMotion) => {
    const seen = motion.bodies.map((b, i) => {
      // Speed stretches a dot along its path and thins it, so it keeps its volume. Long strokes are left alone.
      const own = Math.hypot(b.qx, b.qy), speed = Math.hypot(b.v.x, b.v.y);
      const stretch = Math.min(1.5, b.w * 0.38, speed * 0.015) * clamp(1 - own / 1.6), along = 2 * Math.atan2(b.v.y, b.v.x);
      const qx = b.qx + stretch * Math.cos(along), qy = b.qy + stretch * Math.sin(along);
      const half = Math.max(0.004, Math.hypot(qx, qy)), angle = Math.atan2(qy, qx) / 2, width = Math.max(0, b.w * (1 - 0.17 * stretch));
      const dx = half * Math.cos(angle), dy = half * Math.sin(angle);
      line(lines[i]!, b.x - dx, b.y - dy, b.x + dx, b.y + dy, width);
      show(lines[i]!, width >= 0.02);
      return { x: b.x, y: b.y, r: width / 2, half, dx, dy };
    });
    // Neighbouring drops stay joined by a thinning neck for a moment, like liquid.
    NECKS.forEach(([a, b], i) => {
      const p = seen[a]!, q = seen[b]!, apart = Math.hypot(p.x - q.x, p.y - q.y), reach = (p.r + q.r) * 1.16;
      const joined = reach > 0 ? clamp((reach - apart) / (reach * 0.42)) : 0, on = joined > 0 && apart > 0.3 && p.half < 1.4 && q.half < 1.4;
      show(necks[i]!, on);
      if (on) line(necks[i]!, p.x, p.y, q.x, q.y, 2 * Math.min(p.r, q.r) * joined * 0.92);
    });
    // A water drop: the sides of the last body run up to a point, or while it still hangs, to what it hangs from.
    const wet = seen[3]!, point = motion.extra.tear, r = wet.r - 0.3, root = Math.max(0, motion.extra.root - 0.3), long = r + point;
    const drop = point > 0.06 && r > 0.3 && long > Math.abs(r - root) + 0.05;
    show(tear, drop);
    if (drop) {
      const upright = wet.half > 0 ? Math.abs(wet.dy) / wet.half : 1, x = wet.x - Math.sign(wet.dy) * wet.dx * upright, y = wet.y - Math.abs(wet.dy);
      const c = (r - root) / long, s = Math.sqrt(1 - c * c), hollow = 1 - clamp(root / r);
      const top = [root * s, y - long - root * c] as const, foot = [r * s + 0.8 * Math.abs(wet.dx) * (1 - upright), y - r * c] as const;
      const a = [mix(mix(top[0], foot[0], 0.4), 0, hollow), mix(top[1], foot[1], 0.4)] as const, b = [mix(foot[0], top[0], 0.42), mix(foot[1], top[1], 0.42)] as const;
      const at = ([dx, dy]: readonly [number, number], k: number) => f(x + k * dx) + ' ' + f(dy);
      tear.setAttribute('d', `M${at(top, 1)}C${at(a, 1)} ${at(b, 1)} ${at(foot, 1)}L${f(x)} ${f(y)}L${at(foot, -1)}C${at(b, -1)} ${at(a, -1)} ${at(top, -1)}Z`);
    }
    const { ring: radius, quill, lean, bend, curl } = motion.extra;
    show(ring, radius > 1.4);
    ring.setAttribute('r', f(Math.max(0, radius)));
    ring.setAttribute('stroke-width', f(1.55 * clamp((radius - 1.4) / 3)));
    waves.forEach((node, i) => {
      const wave = motion.waves[i];
      show(node, !!wave);
      if (!wave) return;
      node.setAttribute('r', f(wave[0]));
      node.setAttribute('stroke-width', f(wave[1]));
    });
    const feather = quill > 0.02;
    show(vane, feather);
    show(shaft, feather);
    if (feather) {
      const nib = motion.bodies[0]!, c = Math.cos(lean - 1), s = Math.sin(lean - 1);
      const at = (along: number, side: number, sway = bend) => {
        const u = along * quill, v = side * quill * quill + sway * (u / 15) ** 2;
        return f(nib.x + u * c - v * s) + ' ' + f(nib.y + u * s + v * c);
      };
      shaft.setAttribute('d', `M${at(0, 0)}L${at(5.4, 0)}`);
      vane.setAttribute('d', `M${at(4.4, -0.45)}C${at(5, -3.7)} ${at(10.6, -4.7)} ${at(15.6, -0.6)}Q${at(10, -0.6)} ${at(4.4, -0.45)}Z`
        + `M${at(5, 0.5)}C${at(6.2, 3.3, curl)} ${at(8.8, 3.9, curl)} ${at(10.4, 3.1, curl)}L${at(10.7, 2.3, curl)}C${at(12.4, 2.8, curl)} ${at(14.4, 1.9, curl)} ${at(15.6, 0.35)}Q${at(10, 0.45)} ${at(5, 0.5)}Z`);
    }
    ink.setAttribute('d', motion.trail.length > 1 ? 'M' + motion.trail.map(([x, y]) => f(x) + ' ' + f(y + 0.7)).join('L') : '');
  };
}

export function ClaudeMark({ state, still }: { state: MarkState; still: boolean }) {
  const ref = useRef<SVGSVGElement>(null);
  const parts = useRef<{ motion: MarkMotion; paint: (motion: MarkMotion) => void }>(null);
  useLayoutEffect(() => {
    if (!parts.current) {
      parts.current = { motion: new MarkMotion(state), paint: createPainter(ref.current!) };
      parts.current.paint(parts.current.motion);
    }
    const { motion, paint } = parts.current;
    if (still) {
      motion.hold(state);
      paint(motion);
    } else motion.go(state);
  }, [state, still]);
  useLayoutEffect(() => {
    if (still) return;
    return onFrame((ms) => {
      const { motion, paint } = parts.current!;
      motion.advance(ms / 1000);
      paint(motion);
    });
  }, [still]);
  return <svg ref={ref} className="claude-mark" data-state={state} width="20" height="20" viewBox="0 0 20 20"
    fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false" />;
}
