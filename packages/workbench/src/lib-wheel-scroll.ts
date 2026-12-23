/**
 * Window-level vertical wheel forwarding for nested scroll containers.
 *
 * CSS computes `overflow-y:auto` for a box that only sets `overflow-x:auto;
 * overflow-y:visible`. WebKit (macOS WKWebView) and Chromium (Windows WebView2)
 * can latch a vertical wheel gesture inside that non-scrolling box instead of
 * scrolling the real page scroller underneath it. These pure helpers find the
 * first genuine vertical scroller above such a trap so the DOM listener in
 * view-shell.tsx can scroll it directly with an instant, non-animated write.
 */

/** Largest vertical scroll range treated as a classic scrollbar or rounding artifact. */
export const TRAP_VERTICAL_RANGE_MAX_PX = 16;

export const WHEEL_SCROLL_BEHAVIOR = 'instant' as const;

export interface WheelNodeMetrics {
  overflowX?: string;
  overflowY: string;
  /** Computed `overscroll-behavior-y`; `contain`/`none` stops chaining into outer scrollers. */
  overscrollBehaviorY?: string;
  scrollHeight: number;
  clientHeight: number;
  scrollWidth: number;
  clientWidth: number;
  scrollTop: number;
}

export type WheelNodeRole = 'trap' | 'vertical-scroller' | 'other';

export interface WheelGesture {
  defaultPrevented?: boolean;
  ctrlKey?: boolean;
  metaKey?: boolean;
  shiftKey?: boolean;
  deltaX?: number;
  deltaY?: number;
}

/** Horizontal swipes, Shift+wheel, pinch-zoom and modified gestures stay native. */
export function isForwardableWheelGesture(gesture: WheelGesture): boolean {
  const deltaX = gesture.deltaX ?? 0;
  const deltaY = gesture.deltaY ?? 0;
  return (
    !gesture.defaultPrevented &&
    !gesture.ctrlKey &&
    !gesture.metaKey &&
    !gesture.shiftKey &&
    deltaY !== 0 &&
    Math.abs(deltaX) <= Math.abs(deltaY)
  );
}

export function classifyWheelNode(
  node: Pick<
    WheelNodeMetrics,
    'overflowX' | 'overflowY' | 'scrollHeight' | 'clientHeight' | 'scrollWidth' | 'clientWidth'
  >,
): WheelNodeRole {
  const scrollableX = node.overflowX === 'auto' || node.overflowX === 'scroll';
  if (node.overflowY !== 'auto' && node.overflowY !== 'scroll') {
    // A horizontal-only scroll container (overflow-x:auto with overflow-y:hidden/clip,
    // such as .md-table, .md-pre pre, .ext-matrix-scroll, or .um-scroll) still latches
    // vertical trackpad wheel gestures in WebKit (macOS WKWebView) unless forwarded.
    return scrollableX && (node.overflowY === 'hidden' || node.overflowY === 'clip')
      ? 'trap'
      : 'other';
  }
  const verticalRange = Math.max(0, node.scrollHeight - node.clientHeight);
  const horizontalRange = Math.max(0, node.scrollWidth - node.clientWidth);
  if (verticalRange <= 1) return 'trap';
  // A horizontal-only container can expose a scrollbar-height (classic scrollbars,
  // ~15px) or a 1-2px child overflow on the vertical axis while still being a
  // horizontal scroller in practice.
  if (horizontalRange > 1 && verticalRange <= TRAP_VERTICAL_RANGE_MAX_PX) return 'trap';
  return 'vertical-scroller';
}

export interface WheelResolutionInput {
  /** Ancestor metrics from the event target (index 0) outward. */
  chain: readonly WheelNodeMetrics[];
  deltaX?: number;
  deltaY: number;
  deltaMode: number;
  pageHeight: number;
}

export interface WheelResolutionMove {
  index: number;
  top: number;
}

export interface WheelResolution {
  /** Whether a real vertical scroller was found above a trap. */
  handled: boolean;
  trapped: boolean;
  moves: WheelResolutionMove[];
  /**
   * Whether the DOM listener should call preventDefault. A diagonal gesture that
   * cannot move the vertical scroller at all releases its horizontal component to
   * the native horizontal scroller instead of swallowing it.
   */
  preventDefault: boolean;
}

export function resolveWheelScroll(input: WheelResolutionInput): WheelResolution {
  const { chain, deltaMode, pageHeight } = input;
  let trapped = false;
  let firstScroller = -1;
  for (let index = 0; index < chain.length; index += 1) {
    const role = classifyWheelNode(chain[index]);
    if (role === 'trap') {
      trapped = true;
      continue;
    }
    if (role === 'vertical-scroller') {
      firstScroller = index;
      break;
    }
  }
  // Only intercept when a fake vertical container sits between the target and a
  // real vertical scroller. A direct genuine inner scroller keeps native behavior.
  if (!trapped || firstScroller < 0) {
    return { handled: false, trapped, moves: [], preventDefault: false };
  }

  const first = chain[firstScroller];
  const unit =
    deltaMode === 1 ? 16 : deltaMode === 2 ? first.clientHeight || pageHeight : 1;
  let remaining = input.deltaY * unit;
  const moves: WheelResolutionMove[] = [];
  if (remaining !== 0) {
    for (let index = firstScroller; index < chain.length && remaining !== 0; index += 1) {
      if (classifyWheelNode(chain[index]) !== 'vertical-scroller') continue;
      const node = chain[index];
      const maxScroll = Math.max(0, node.scrollHeight - node.clientHeight);
      const top = Math.min(maxScroll, Math.max(0, node.scrollTop + remaining));
      const applied = top - node.scrollTop;
      if (applied !== 0) {
        moves.push({ index, top });
        remaining -= applied;
      }
      // `overscroll-behavior-y: contain/none` owns the wheel boundary: never leak
      // the remaining delta into the background page below the component.
      if (node.overscrollBehaviorY === 'contain' || node.overscrollBehaviorY === 'none') break;
    }
  }
  return {
    handled: true,
    trapped,
    moves,
    preventDefault: moves.length > 0 || (input.deltaX ?? 0) === 0,
  };
}

export interface WheelScrollTarget {
  scrollTo(options: { top: number; behavior: typeof WHEEL_SCROLL_BEHAVIOR }): void;
}

export function applyWheelScrollPlan(
  targets: readonly WheelScrollTarget[],
  resolution: Pick<WheelResolution, 'moves'>,
): void {
  for (const move of resolution.moves) {
    targets[move.index]?.scrollTo({ top: move.top, behavior: WHEEL_SCROLL_BEHAVIOR });
  }
}
