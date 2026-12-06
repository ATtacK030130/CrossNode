import { performance } from 'node:perf_hooks';
import { z } from 'zod';

/** Null is explicitly unlimited. Omitted values retain the legacy ten minute limit. */
export const sessionTimeoutSchema = z
  .number()
  .int()
  .min(1000)
  .max(Number.MAX_SAFE_INTEGER)
  .nullable()
  .default(600000);

/** Schedule elapsed time in safe chunks: Node treats an overflowing delay as 1 ms. */
export function startSessionDeadline(timeoutMs: number | null, onTimeout: () => void): () => void {
  if (timeoutMs === null) return () => {};
  const duration = sessionTimeoutSchema.parse(timeoutMs)!;
  const started = performance.now();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let disposed = false;
  const step = () => {
    if (disposed) return;
    const remaining = duration - (performance.now() - started);
    if (remaining <= 0) {
      disposed = true;
      onTimeout();
      return;
    }
    timer = setTimeout(step, Math.min(remaining, 0x7fffffff));
  };
  step();
  return () => {
    disposed = true;
    clearTimeout(timer);
  };
}
