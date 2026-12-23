import { useEffect, useId, useRef, type CSSProperties } from 'react';
import type { PiSpinnerShape, SpinnerShape } from './lib-provider-spinner.ts';
import { DS_FISH } from './member-card-deepseek-marks.ts';
import './styles-provider-spinner.css';

/** Codex: one breathing ink dot whose three parts open into the shape of the work. */
export function InkPoint({ shape }: { shape: SpinnerShape }) {
  return (
    <span className="pv-point" data-shape={shape} aria-hidden="true">
      <i />
      <i />
      <i />
    </span>
  );
}

type Dot = { x: number; y: number; coverage: number; seed: number };
const FISH_WIDTH = 23.16;
const FISH_HEIGHT = 17.04;
const COLUMNS = 17;
let whaleDots: Dot[] | null = null;

/** Samples the official whale outline on a grid; how much of a cell it covers becomes the dot size. */
function sampleWhale(context: CanvasRenderingContext2D): Dot[] {
  if (whaleDots) return whaleDots;
  const outline = new Path2D(DS_FISH);
  const step = FISH_WIDTH / COLUMNS;
  const rows = Math.ceil(FISH_HEIGHT / step);
  const dots: Dot[] = [];
  context.save();
  context.setTransform(1, 0, 0, 1, 0, 0);
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < COLUMNS; c++) {
      let hits = 0;
      for (let i = 0; i < 4; i++) {
        for (let j = 0; j < 4; j++) {
          if (context.isPointInPath(outline, (c + (i + 0.5) / 4) * step, (r + (j + 0.5) / 4) * step)) hits++;
        }
      }
      if (hits >= 3) {
        dots.push({ x: (c + 0.5) / COLUMNS, y: (r + 0.5) / rows, coverage: hits / 16, seed: Math.abs(Math.sin(c * 91.7 + r * 47.3)) });
      }
    }
  }
  context.restore();
  whaleDots = dots;
  return dots;
}

type Rgb = [number, number, number];

function rgb(value: string): Rgb {
  const n = Number.parseInt(value.trim().slice(1), 16);
  return Number.isFinite(n) ? [n >> 16, (n >> 8) & 255, n & 255] : [77, 107, 254];
}

function drawWhale(canvas: HTMLCanvasElement, tones: Rgb[], shape: SpinnerShape, time: number, still: boolean) {
  const width = canvas.clientWidth;
  const height = canvas.clientHeight;
  const context = canvas.getContext('2d');
  if (!width || !context) return;
  const ratio = Math.min(3, window.devicePixelRatio || 1);
  if (canvas.width !== Math.round(width * ratio)) {
    canvas.width = Math.round(width * ratio);
    canvas.height = Math.round(height * ratio);
  }
  const dots = sampleWhale(context);
  context.setTransform(ratio, 0, 0, ratio, 0, 0);
  context.clearRect(0, 0, width, height);
  const fishWidth = width * 0.92;
  const fishHeight = (fishWidth * FISH_HEIGHT) / FISH_WIDTH;
  const left = (width - fishWidth) / 2;
  const top = (height - fishHeight) / 2;
  const pitch = fishWidth / COLUMNS;
  const t = still ? 0 : time / 1000;
  for (const dot of dots) {
    let glow = 0.5;
    let dx = 0;
    let dy = 0;
    if (!still) {
      if (shape === 'think') glow = 0.5 + 0.5 * Math.sin(t * 3.2 + dot.x * 6 + dot.y * 2);
      else if (shape === 'read') glow = Math.max(0, 1 - Math.abs(dot.y - (((t * 0.9) % 1.3) - 0.15)) * 4.5);
      else if (shape === 'run') glow = Math.max(0, 1 - Math.abs(dot.x - (1.15 - ((t * 1.4) % 1.3))) * 4);
      else if (shape === 'edit') glow = Math.sin(t * 5 + dot.seed * 40) > 0.45 ? 1 : 0.2;
      else glow = 0.5 + 0.5 * Math.sin(Math.hypot(dot.x - 0.3, dot.y - 0.5) * 14 - t * 6);
      dy = Math.sin(t * 2.4 + dot.x * 4.5) * pitch * 0.38;
      // Every six seconds of thinking the school breaks apart and snaps back.
      const cycle = (t % 6) / 6;
      if (shape === 'think' && cycle > 0.82) {
        const burst = Math.sin(((cycle - 0.82) / 0.18) * Math.PI) ** 2;
        dx = (dot.seed - 0.5) * pitch * 4 * burst;
        dy -= (0.3 + ((dot.seed * 7) % 1)) * pitch * 2 * burst;
      }
    }
    // Brand blues run from tail to head.
    const half = dot.x < 0.5 ? 0 : 1;
    const f = dot.x * 2 - half;
    const [r, g, b] = tones[half].map((v, k) => Math.round(v + (tones[half + 1][k] - v) * f));
    context.fillStyle = `rgba(${r},${g},${b},${0.66 + 0.34 * glow})`;
    context.beginPath();
    context.arc(left + dot.x * fishWidth + dx, top + dot.y * fishHeight + dy, pitch * (0.3 + 0.26 * dot.coverage) * (0.82 + 0.28 * glow), 0, Math.PI * 2);
    context.fill();
  }
}

/** DeepSeek: the Harness home page's dotted whale, with light travelling through it. */
export function HalftoneWhale({ shape, reducedMotion }: { shape: SpinnerShape; reducedMotion: boolean }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const shapeRef = useRef(shape);
  shapeRef.current = shape;

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    // 30 fps is enough for dots this small; a still whale only needs to follow a theme change.
    const interval = reducedMotion ? 500 : 33;
    let frame = 0;
    let drawn = -Infinity;
    let toned = -Infinity;
    let tones: Rgb[] = [];
    const paint = (time: number) => {
      frame = window.requestAnimationFrame(paint);
      if (time - drawn < interval - 2) return;
      drawn = time;
      if (time - toned > 500) {
        toned = time;
        const style = getComputedStyle(canvas);
        tones = ['--pv-d1', '--pv-d2', '--pv-d3'].map((name) => rgb(style.getPropertyValue(name)));
      }
      drawWhale(canvas, tones, shapeRef.current, time, reducedMotion);
    };
    frame = window.requestAnimationFrame(paint);
    return () => window.cancelAnimationFrame(frame);
  }, [reducedMotion]);

  return <canvas ref={ref} className="pv-whale" data-shape={shape} aria-hidden="true" />;
}

const MINIMAX_WAVE_BARS: ReadonlyArray<{ x: number; y: number; h: number }> = [
  { x: 1.6, y: 7.0, h: 6.0 },
  { x: 5.0, y: 4.0, h: 12.0 },
  { x: 8.4, y: 1.5, h: 17.0 },
  { x: 11.8, y: 5.0, h: 10.0 },
  { x: 15.2, y: 1.5, h: 17.0 },
  { x: 18.6, y: 4.0, h: 12.0 },
  { x: 22.0, y: 7.0, h: 6.0 },
];

/** MiniMax: a 7-bar coral-magenta-to-orange waveform emblem echoing the official M wave,
 *  animated distinctly across think / read / run / edit / reply phases. */
export function MinimaxWaveGlyph({ shape, reducedMotion }: { shape: SpinnerShape; reducedMotion: boolean }) {
  const gradId = `pv-mm-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;
  return (
    <svg
      className="pv-minimax-wave"
      data-shape={shape}
      data-reduced={reducedMotion ? '1' : undefined}
      width="26"
      height="20"
      viewBox="0 0 26 20"
      aria-hidden="true"
      focusable="false"
    >
      <defs>
        <linearGradient id={gradId} x1="0%" y1="30%" x2="100%" y2="70%">
          <stop className="pv-mm-stop-start" offset="0%" stopColor="#EB2C6B" />
          <stop className="pv-mm-stop-mid" offset="52%" stopColor="#F4425B" />
          <stop className="pv-mm-stop-end" offset="100%" stopColor="#FB5A45" />
        </linearGradient>
      </defs>
      {MINIMAX_WAVE_BARS.map((bar, index) => (
        <rect
          key={index}
          className="pv-mm-bar"
          x={bar.x}
          y={bar.y}
          width="2.4"
          height={bar.h}
          rx="1.2"
          fill={`url(#${gradId})`}
        />
      ))}
    </svg>
  );
}

/** Grok: the slash through an event horizon. The slash and ring stay put; only a short arc of light travels
 *  the ring (stroke-dashoffset, never a transform), its pace and length set by the phase. */
export function GrokOrbitGlyph({ shape, reducedMotion }: { shape: SpinnerShape; reducedMotion: boolean }) {
  return (
    <svg
      className="pv-grok-orbit"
      data-shape={shape}
      data-reduced={reducedMotion ? '1' : undefined}
      width="20"
      height="20"
      viewBox="0 0 20 20"
      aria-hidden="true"
      focusable="false"
    >
      <circle className="pv-gk-track" cx="10" cy="10" r="7" />
      {/* A dash period of 50 on a 100-long ring gives the run phase its two opposed arcs. */}
      <circle className="pv-gk-arc" cx="10" cy="10" r="7" pathLength={100} transform="rotate(-90 10 10)" />
      <path className="pv-gk-slash" d="M4.2 15.8 15.8 4.2" />
    </svg>
  );
}

type Cell = readonly [x: number, y: number];
/** The ten cells of the Pi mark on its 4x4 grid: four coral, four blue, two gold. Every pose lists them in this order. */
const PI_HOME: readonly Cell[] = [[0, 0], [1, 0], [2, 0], [2, 1], [0, 1], [0, 2], [1, 2], [0, 3], [3, 2], [3, 3]];
const PI_POSES: Record<PiSpinnerShape, readonly Cell[]> = {
  think: PI_HOME,
  // Three lines of text, the last one short.
  read: [[0, 0], [1, 0], [2, 0], [3, 0], [0, 1.6], [1, 1.6], [2, 1.6], [3, 1.6], [0, 3], [1, 3]],
  // >_
  run: [[0, 0], [1, 0], [1, 1], [2, 1], [1, 2], [2, 2], [0, 3], [1, 3], [3, 3], [3, 3]],
  // A finished line, a line being typed, and the caret after it.
  edit: [[0, 0], [1, 0], [2, 0], [3, 0], [0, 2], [1, 2], [2, 2], [2, 2], [3, 2], [3, 3]],
  // Three level meters, filled from the bottom.
  reply: [[0, 3], [0, 2], [0, 1], [0, 0], [1.6, 3], [1.6, 2], [1.6, 1], [1.6, 0], [3, 3], [3, 2]],
  pack: PI_HOME,
  retry: PI_HOME,
};
/** The mark pressed flat into the two and a half bottom rows. */
const PI_PACKED: readonly Cell[] = [[0, 1], [1, 1], [2, 2], [3, 2], [0, 2], [0, 3], [1, 2], [1, 3], [2, 3], [3, 3]];
const PI_TURNS = [0, 1, 2, 3].map((turns) =>
  PI_HOME.map((cell) => {
    let [x, y] = cell;
    for (let i = 0; i < turns; i++) [x, y] = [3 - y, x];
    return [x, y] as const;
  }),
);
const piTone = (index: number) => (index < 4 ? 0 : index < 8 ? 1 : 2);

/** Pi: the ten cells of its three-colour mark, rebuilt into the shape of the work. The cells move by their
 *  x/y geometry on a whole-pixel grid (never a transform), so they stay sharp. */
export function PiBlocksGlyph({ shape, reducedMotion }: { shape: PiSpinnerShape; reducedMotion: boolean }) {
  return (
    <svg
      className="pv-pi-blocks"
      data-shape={shape}
      data-reduced={reducedMotion ? '1' : undefined}
      width="20"
      height="20"
      viewBox="0 0 20 20"
      aria-hidden="true"
      focusable="false"
    >
      {PI_POSES[shape].map(([x, y], index) => {
        const style: Record<string, string | number> = { '--i': index, '--tone': piTone(index), '--x0': `${x * 5}px`, '--y0': `${y * 5}px` };
        const later = shape === 'think' ? PI_TURNS.slice(1) : shape === 'pack' ? [PI_PACKED] : [];
        later.forEach((pose, at) => {
          style[`--x${at + 1}`] = `${pose[index]![0] * 5}px`;
          style[`--y${at + 1}`] = `${pose[index]![1] * 5}px`;
        });
        return (
          <rect key={index} className="pv-pi-cell" data-tone={piTone(index)} data-level={shape === 'reply' ? index % 4 : undefined}
            width="5" height="5" style={style as CSSProperties} />
        );
      })}
    </svg>
  );
}
