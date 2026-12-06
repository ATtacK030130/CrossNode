/**
 * Virtualized row-offset math for large code files in the Files pane.
 * Mirrors CCD's `@pierre/diffs` virtualizer (`bufferBefore` / `bufferAfter`)
 * so multi-megabyte files keep line numbers, syntax highlighting and instant scrolling.
 */

export const VIRTUALIZE_MIN_LINES = 400;
export const VIRTUALIZE_MIN_CHARS = 64 * 1024;
export const DEFAULT_LINE_HEIGHT = 21;
export const VIRTUALIZE_OVERSCAN = 28;

export function shouldVirtualizeCode(lineCount: number, charCount: number): boolean {
  return lineCount > VIRTUALIZE_MIN_LINES || charCount > VIRTUALIZE_MIN_CHARS;
}

/** Estimate how many visual rows a single logical line occupies under soft wrap. */
export function estimateWrappedRows(lineLength: number, charsPerLine: number): number {
  if (charsPerLine <= 0 || lineLength <= charsPerLine) return 1;
  return Math.max(1, Math.ceil(lineLength / charsPerLine));
}

/**
 * Build cumulative vertical offsets (`offsets[i]` = top of line `i`, `offsets[n]` = total height).
 * Measured heights override estimates for rows that have been laid out at the current width.
 */
export function buildLineOffsets(
  lines: readonly string[],
  lineHeight: number,
  wrapped: boolean,
  charsPerLine: number,
  measured?: ReadonlyMap<number, number>,
): Float64Array {
  const count = lines.length;
  const offsets = new Float64Array(count + 1);
  let y = 0;
  for (let i = 0; i < count; i++) {
    offsets[i] = y;
    const exact = measured?.get(i);
    if (exact !== undefined) {
      y += exact;
    } else if (wrapped) {
      y += estimateWrappedRows(lines[i].length, charsPerLine) * lineHeight;
    } else {
      y += lineHeight;
    }
  }
  offsets[count] = y;
  return offsets;
}

/** Binary search the first line whose bottom edge is below `targetY`. */
export function lineIndexAtOffset(offsets: Float64Array, targetY: number): number {
  const count = offsets.length - 1;
  if (count <= 0 || targetY <= 0) return 0;
  const total = offsets[count];
  if (targetY >= total) return count - 1;
  let low = 0;
  let high = count - 1;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (offsets[mid + 1] <= targetY) low = mid + 1;
    else high = mid;
  }
  return low;
}

/** Compute the visible slice `[start, end)` (exclusive end) plus top/bottom buffer heights. */
export function visibleLineWindow(
  offsets: Float64Array,
  scrollTop: number,
  viewportHeight: number,
  overscan = VIRTUALIZE_OVERSCAN,
): { start: number; end: number; topHeight: number; bottomHeight: number; totalHeight: number } {
  const count = offsets.length - 1;
  const totalHeight = offsets[count] ?? 0;
  if (count <= 0) {
    return { start: 0, end: 0, topHeight: 0, bottomHeight: 0, totalHeight: 0 };
  }
  const safeTop = Math.max(0, scrollTop);
  const safeHeight = Math.max(viewportHeight, DEFAULT_LINE_HEIGHT * 10);
  const firstVisible = lineIndexAtOffset(offsets, safeTop);
  const lastVisible = lineIndexAtOffset(offsets, safeTop + safeHeight);
  const start = Math.max(0, firstVisible - overscan);
  const end = Math.min(count, lastVisible + 1 + overscan);
  const topHeight = offsets[start];
  const bottomHeight = Math.max(0, totalHeight - offsets[end]);
  return { start, end, topHeight, bottomHeight, totalHeight };
}
