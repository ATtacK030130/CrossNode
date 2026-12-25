import { useLayoutEffect, useRef } from 'react';
import { DotsMotion, type Dot, type DotsState } from './lib-zcode-dots.ts';
import { TAU, mix, onFrame } from './lib-motion.ts';

/** The field the dots live on; at the size of the live row one unit is one CSS pixel. */
const FIELD = 20;
/** Dots in flight may reach a little beyond the field. */
const EDGE = 3, SPAN = FIELD + 2 * EDGE;
/** The part of the field a canvas shows. */
export type DotsBox = { left: number; top: number; width: number; height: number };
const ROW_BOX: DotsBox = { left: -EDGE, top: -EDGE, width: SPAN, height: SPAN };
const SHADES = 12;

type Rgb = readonly [number, number, number];
const rgb = (value: string): Rgb => {
  // A minified stylesheet shortens #ffffff to #fff.
  const hex = value.trim().slice(1), n = Number.parseInt(hex.length === 3 ? hex.replace(/./g, '$&$&') : hex, 16);
  return Number.isFinite(n) ? [n >> 16, (n >> 8) & 255, n & 255] : [128, 128, 128];
};

type Paint = (dots: Dot[], retone?: boolean) => void;

/** Draws dots on a canvas showing `box`, `scale` CSS pixels to the unit. */
export function createPainter(canvas: HTMLCanvasElement, box: DotsBox, scale: number): Paint {
  const ctx = canvas.getContext('2d');
  if (!ctx) return () => {};
  let ratio = 0, toned = -Infinity, shades: string[] = [];
  const tone = () => {
    const style = getComputedStyle(canvas), base = rgb(style.getPropertyValue('--zd-base')), lit = rgb(style.getPropertyValue('--zd-lit'));
    shades = Array.from({ length: SHADES + 1 }, (_, i) => `rgb(${base.map((v, k) => Math.round(mix(v, lit[k]!, i / SHADES))).join(',')})`);
  };
  return (dots, retone = false) => {
    const now = performance.now();
    if (ratio !== (window.devicePixelRatio || 1)) {
      ratio = window.devicePixelRatio || 1;
      canvas.width = Math.round(box.width * scale * ratio);
      canvas.height = Math.round(box.height * scale * ratio);
    }
    if (retone || now - toned > 500) { // follows a change of theme
      toned = now;
      tone();
    }
    const k = canvas.width / box.width;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.setTransform(k, 0, 0, k, -box.left * k, -box.top * k);
    for (const d of dots) {
      if (d.a < 0.02) continue;
      ctx.globalAlpha = Math.min(1, d.a);
      ctx.fillStyle = shades[Math.round(Math.max(0, Math.min(1, d.lit)) * SHADES)]!;
      ctx.beginPath();
      ctx.arc(d.x, d.y, d.r, 0, TAU);
      ctx.fill();
    }
  };
}

/** ZCode: the dotted sphere of its own loader, whose dots rearrange into the shape of the work. */
export function ZcodeDots({ state, still, size = FIELD }: { state: DotsState; still: boolean; size?: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const parts = useRef<{ motion: DotsMotion; paint: Paint }>(null);
  useLayoutEffect(() => {
    parts.current ??= { motion: new DotsMotion(state), paint: createPainter(ref.current!, ROW_BOX, size / FIELD) };
    const { motion, paint } = parts.current;
    if (still) motion.hold(state);
    else motion.go(state);
    paint(motion.dots);
  }, [state, still, size]);
  useLayoutEffect(() => onFrame((ms) => {
    const { motion, paint } = parts.current!;
    if (!still) motion.advance(ms / 1000);
    paint(motion.dots);
  }), [still]);
  return (
    <span className="zcode-dots" data-state={state} aria-hidden="true" style={size === FIELD ? undefined : { width: size, height: size }}>
      <canvas ref={ref} style={{ width: SPAN * size / FIELD, height: SPAN * size / FIELD, left: -EDGE * size / FIELD, top: -EDGE * size / FIELD }} />
    </span>
  );
}
