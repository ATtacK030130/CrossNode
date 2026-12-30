export const CHAT_SCROLL_BOTTOM_EPSILON = 2;
export const CHAT_SCROLL_REATTACH_DISTANCE = 16;
export const CHAT_SCROLL_JUMP_DISTANCE = 240;

export interface ChatScrollMetrics {
  scrollTop: number;
  scrollHeight: number;
  clientHeight: number;
}

export interface ChatScrollTransitionInput extends ChatScrollMetrics {
  stayAtBottom: boolean;
  lastScrollTop: number;
  lastDistance?: number;
  restoring: boolean;
  /** True while a programmatic bottom pin is still settling and no user input has cancelled it. */
  programmaticPin?: boolean;
}

export interface ChatScrollTransitionResult {
  stayAtBottom: boolean;
  pinToBottom: boolean;
  jumpVisible: boolean;
  clearFresh: boolean;
  lastScrollTop: number;
  lastDistance: number;
}

export function resolveChatScroll(input: ChatScrollTransitionInput): ChatScrollTransitionResult {
  const { scrollTop, scrollHeight, clientHeight, lastScrollTop, restoring } = input;
  const distance = scrollHeight - scrollTop - clientHeight;
  const fitsViewport = scrollHeight <= clientHeight + CHAT_SCROLL_BOTTOM_EPSILON;
  const movedUp = scrollTop < lastScrollTop - 0.5;
  const movedDown = scrollTop > lastScrollTop + 0.5;
  // Native scroll anchoring increases scrollTop and scrollHeight by the same delta when
  // above-viewport content grows, leaving distance unchanged; only genuine downward scrolling
  // reduces distance toward the bottom.
  const distanceDecreased =
    input.lastDistance === undefined ? movedDown : distance < input.lastDistance - 0.5;

  if (fitsViewport) {
    return {
      stayAtBottom: true,
      pinToBottom: false,
      jumpVisible: false,
      clearFresh: true,
      lastScrollTop: scrollTop,
      lastDistance: distance,
    };
  }

  // Keep bottom pin when already pinned and still at the bottom (including when content
  // shrinks and the browser clamps scrollTop downward to the new max scrollTop).
  if (input.stayAtBottom && distance <= CHAT_SCROLL_BOTTOM_EPSILON) {
    return {
      stayAtBottom: true,
      pinToBottom: false,
      jumpVisible: false,
      clearFresh: true,
      lastScrollTop: scrollTop,
      lastDistance: distance,
    };
  }

  // While a programmatic bottom pin is still settling (e.g. offscreen `content-visibility: auto`
  // turns expanding or shrinking as the viewport jumps to the bottom on conversation switch),
  // layout shifts can move scrollTop before the async scroll event arrives. Keep following and
  // re-pin; any user input (wheel, pointer/scrollbar drag, scroll keys) clears programmaticPin first.
  if (input.stayAtBottom && input.programmaticPin && !restoring) {
    return {
      stayAtBottom: true,
      pinToBottom: true,
      jumpVisible: false,
      clearFresh: true,
      lastScrollTop: scrollTop,
      lastDistance: 0,
    };
  }

  // Any upward scroll detaches auto-follow immediately, including a single wheel notch
  // or the early frames of a smooth wheel scroll while still near the bottom.
  if (movedUp) {
    return {
      stayAtBottom: false,
      pinToBottom: false,
      jumpVisible: distance > CHAT_SCROLL_JUMP_DISTANCE,
      clearFresh: false,
      lastScrollTop: scrollTop,
      lastDistance: distance,
    };
  }

  // Re-attach only when the reader actively scrolls downward back to the bottom.
  if (!input.stayAtBottom && movedDown && distanceDecreased && distance <= CHAT_SCROLL_REATTACH_DISTANCE) {
    return {
      stayAtBottom: true,
      pinToBottom: false,
      jumpVisible: false,
      clearFresh: true,
      lastScrollTop: scrollTop,
      lastDistance: distance,
    };
  }

  // Async images, changes cards, fonts or floating header/footer measurements can grow
  // scrollHeight before a queued programmatic scroll event fires. Never detach a reader
  // who was pinned to the bottom unless scrollTop actually moved upward.
  if (input.stayAtBottom && !restoring) {
    return {
      stayAtBottom: true,
      pinToBottom: true,
      jumpVisible: false,
      clearFresh: true,
      lastScrollTop: scrollTop,
      lastDistance: 0,
    };
  }

  return {
    stayAtBottom: false,
    pinToBottom: false,
    jumpVisible: distance > CHAT_SCROLL_JUMP_DISTANCE,
    clearFresh: false,
    lastScrollTop: scrollTop,
    lastDistance: distance,
  };
}

export function resolveChatWheel(
  metrics: ChatScrollMetrics,
  event: { deltaY: number; deltaX?: number; ctrlKey: boolean; metaKey: boolean; shiftKey?: boolean },
  stayAtBottom: boolean,
  /** The last position seen; omit when unknown. */
  lastScrollTop?: number,
): boolean {
  // macOS WKWebView can scroll up before the wheel event arrives. Notice it even on a zero or
  // sideways frame, or the next scroll event misses the move and snaps back to the bottom.
  // Shrinking content also lowers scrollTop, but leaves the reader at the bottom.
  if (
    lastScrollTop !== undefined &&
    event.deltaY <= 0 &&
    metrics.scrollTop < lastScrollTop - 0.5 &&
    metrics.scrollHeight - metrics.scrollTop - metrics.clientHeight > CHAT_SCROLL_BOTTOM_EPSILON
  ) {
    return false;
  }
  if (
    event.ctrlKey ||
    event.metaKey ||
    event.shiftKey ||
    event.deltaY === 0 ||
    // Trackpad swipes drift sideways; only a clearly horizontal one is not a vertical scroll.
    Math.abs(event.deltaX ?? 0) > Math.abs(event.deltaY) * 1.5
  ) {
    return stayAtBottom;
  }
  if (event.deltaY < 0 && metrics.scrollTop > 0) return false;
  if (
    event.deltaY > 0 &&
    metrics.scrollHeight - metrics.scrollTop - metrics.clientHeight <= CHAT_SCROLL_BOTTOM_EPSILON
  ) {
    return true;
  }
  return stayAtBottom;
}
