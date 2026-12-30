import { useLayoutEffect, useRef } from 'react';
import { inkEdge, inkHome, inkPose, type InkPose } from './lib-codex-ink.ts';
import { clamp, onFrame } from './lib-motion.ts';

/** The field is one em of the ink point; a drop may reach a little beyond it. */
const FIELD = 20, EDGE = 2, SPAN = FIELD + 2 * EDGE;
/** The point of the other shapes, at the middle of its breath. */
const POINT = 4.9;
/** Seconds the ink takes to run together when the compaction is over. */
const HOME = 0.24;
/** The frame that stands for the whole when motion is reduced: threads pulling three drops together. */
const STILL = 1.72;

function createPainter(canvas: HTMLCanvasElement) {
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  let toned = -Infinity, tone = [0, 0, 0];
  return (pose: InkPose) => {
    if (!ctx) return;
    const px = Math.max(1, Math.round(canvas.clientWidth * (window.devicePixelRatio || 1))), now = performance.now();
    if (canvas.width !== px) canvas.width = canvas.height = px;
    if (now - toned > 500) { // follows a change of theme
      toned = now;
      ctx.fillStyle = getComputedStyle(canvas).color;
      ctx.fillRect(0, 0, 1, 1);
      tone = [...ctx.getImageData(0, 0, 1, 1).data];
    }
    const image = ctx.createImageData(px, px), k = px / SPAN;
    for (let row = 0, at = 0; row < px; row++) for (let column = 0; column < px; column++, at += 4) {
      const cover = clamp(0.5 - inkEdge(pose, (column + 0.5) / k - EDGE, (row + 0.5) / k - EDGE) * k);
      if (!cover) continue;
      image.data[at] = tone[0]!;
      image.data[at + 1] = tone[1]!;
      image.data[at + 2] = tone[2]!;
      image.data[at + 3] = Math.round(255 * cover * pose.ink);
    }
    ctx.putImageData(image, 0, 0);
  };
}

/** The ink of a compaction, over the ink point. It ends as the point again, and only then calls `onHome`. */
export function CodexInk({ leaving, still, onHome }: { leaving: boolean; still: boolean; onHome: () => void }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const parts = useRef<{ t: number; home: number; paint: (pose: InkPose) => void }>(null);
  const now = useRef({ leaving, onHome });
  now.current = { leaving, onHome };
  useLayoutEffect(() => {
    const part = parts.current ??= { t: 0, home: 0, paint: createPainter(ref.current!) };
    const draw = () => {
      const pose = inkPose(part.t, POINT);
      part.paint(part.home ? inkHome(pose, part.home / HOME, POINT) : pose);
    };
    if (still) part.t = STILL;
    draw();
    return onFrame((ms) => {
      if (now.current.leaving) {
        part.home += ms / 1000;
        if (still || part.home >= HOME) return now.current.onHome();
      } else {
        // Compacting again before the ink was home: it goes on from where it is.
        part.home = Math.max(0, part.home - ms / 1000);
        if (!still) part.t += ms / 1000;
      }
      draw();
    });
  }, [still]);
  return <canvas ref={ref} />;
}
