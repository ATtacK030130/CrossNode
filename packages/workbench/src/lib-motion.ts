/** Small maths shared by the drawn glyphs of the live row (lib-claude-mark, lib-antigravity-crystal). */
export const TAU = Math.PI * 2;
export const clamp = (x: number, a = 0, b = 1) => Math.max(a, Math.min(b, x));
export const mix = (a: number, b: number, k: number) => a + (b - a) * k;
export const easeInOut = (x: number) => (x < 0.5 ? 4 * x ** 3 : 1 - (-2 * x + 2) ** 3 / 2);
export const easeOut = (x: number) => 1 - (1 - x) ** 3;
export const easeIn = (x: number) => x ** 3;
/** Progress of `t` through a..b, eased. */
export const seg = (t: number, a: number, b: number, ease: (x: number) => number = easeInOut) => ease(clamp((t - a) / (b - a)));
/** Rises from 0 to 1 and back again between a and b. */
export const bump = (t: number, a: number, b: number) => Math.sin(Math.PI * clamp((t - a) / (b - a)));

const callbacks = new Set<(ms: number) => void>();
let frame = 0;
let last = 0;

function run(now: number) {
  // A tab that was in the background resumes where it stopped instead of jumping ahead.
  const ms = Math.min(64, now - last);
  last = now;
  for (const callback of callbacks) callback(ms);
  frame = callbacks.size ? requestAnimationFrame(run) : 0;
}

/** Calls back on every animation frame with the time since the last one; all glyphs share one loop. */
export function onFrame(callback: (ms: number) => void): () => void {
  callbacks.add(callback);
  if (!frame) {
    last = performance.now();
    frame = requestAnimationFrame(run);
  }
  return () => { callbacks.delete(callback); };
}
