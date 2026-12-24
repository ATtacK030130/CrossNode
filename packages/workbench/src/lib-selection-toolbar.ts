/**
 * Placement of the floating toolbar that follows selected message text while its log scrolls.
 * All coordinates are viewport pixels.
 */
export interface Box {
  top: number;
  bottom: number;
  left: number;
  right: number;
}

export type ToolbarSide = 'below' | 'above';

export interface ToolbarPlacement {
  left: number;
  top: number;
  side: ToolbarSide;
}

const GAP = 8;
const MARGIN = 10;

/**
 * Null when no selected line is in view. The toolbar sits by the last selected line and rests at
 * the edge of the view while that line is further out. Pass the previous `side` during a scroll:
 * re-choosing it there would make the toolbar jump over the text.
 */
export function placeSelectionToolbar(
  selection: { top: number; last: Box },
  view: Box,
  size: { width: number; height: number },
  side?: ToolbarSide,
): ToolbarPlacement | null {
  const { top: firstTop, last } = selection;
  if (last.bottom <= view.top || firstTop >= view.bottom) return null;
  const lowest = view.bottom - size.height;
  const below = last.bottom + GAP;
  const chosen = side ?? (below <= lowest || last.top >= view.bottom ? 'below' : 'above');
  const wanted = chosen === 'below' ? below : last.top - size.height - GAP;
  return {
    left: Math.max(view.left + MARGIN, Math.min(last.right - size.width + 16, view.right - size.width - MARGIN)),
    top: Math.max(view.top, Math.min(wanted, lowest)),
    side: chosen,
  };
}

/** The first selected line's top and the last line's box, or null when nothing is laid out. */
export function selectionExtent(range: Range): { top: number; last: DOMRect } | null {
  let top = Infinity;
  let last: DOMRect | null = null;
  for (const rect of range.getClientRects()) {
    if (rect.width === 0 && rect.height === 0) continue;
    top = Math.min(top, rect.top);
    last = rect;
  }
  return last ? { top, last } : null;
}

/** The part of a log its text is read in: its padding is reserved for the header and composer over it. */
export function readableView(container: HTMLElement): Box {
  const rect = container.getBoundingClientRect();
  const style = getComputedStyle(container);
  return {
    top: Math.max(0, rect.top + (parseFloat(style.paddingTop) || 0)),
    bottom: Math.min(window.innerHeight, rect.bottom - (parseFloat(style.paddingBottom) || 0)),
    left: Math.max(0, rect.left),
    right: Math.min(window.innerWidth, rect.right),
  };
}

/** Whether a press landed on an element's scrollbar, which leaves the text selection alone. */
export function isScrollbarPress(event: PointerEvent): boolean {
  const el = event.target;
  if (!(el instanceof HTMLElement) || !el.clientWidth || !el.clientHeight) return false;
  const rect = el.getBoundingClientRect();
  return (
    (el.scrollHeight > el.clientHeight && event.clientX >= rect.left + el.clientLeft + el.clientWidth) ||
    (el.scrollWidth > el.clientWidth && event.clientY >= rect.top + el.clientTop + el.clientHeight)
  );
}

export function sameRange(a: Range, b: Range): boolean {
  return (
    a.startContainer === b.startContainer &&
    a.startOffset === b.startOffset &&
    a.endContainer === b.endContainer &&
    a.endOffset === b.endOffset
  );
}
