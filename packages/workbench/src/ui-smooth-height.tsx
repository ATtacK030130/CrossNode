import { useLayoutEffect, useRef, type ReactNode } from 'react';
import { useReducedMotion } from './lib-hooks.ts';

const DURATION = 220;
const EASING = 'cubic-bezier(.2, .8, .2, 1)';

export interface SmoothHeightBox {
  style: { overflow: string; height?: string };
  getBoundingClientRect(): { height: number };
  animate?: (
    keyframes: Keyframe[] | PropertyIndexedKeyframes | null,
    options?: number | KeyframeAnimationOptions,
  ) => Animation;
}

export interface SmoothHeightContent {
  readonly offsetWidth: number;
  readonly offsetHeight: number;
}

export interface SmoothHeightEnv {
  readonly document: Pick<Document, 'hidden' | 'addEventListener' | 'removeEventListener'>;
  readonly window: Pick<Window, 'addEventListener' | 'removeEventListener'>;
  readonly createResizeObserver: (callback: () => void) => {
    observe(target: SmoothHeightContent): void;
    disconnect(): void;
  };
  readonly requestAnimationFrame: (callback: FrameRequestCallback) => number;
  readonly cancelAnimationFrame: (handle: number) => void;
}

function defaultSmoothHeightEnv(): SmoothHeightEnv {
  return {
    document,
    window,
    createResizeObserver: (callback) => {
      const observer = new ResizeObserver(callback);
      return {
        observe: (target) => observer.observe(target as unknown as Element),
        disconnect: () => observer.disconnect(),
      };
    },
    requestAnimationFrame: (callback) => window.requestAnimationFrame(callback),
    cancelAnimationFrame: (handle) => window.cancelAnimationFrame(handle),
  };
}

/**
 * Attaches height-easing observation to a SmoothHeight container while suppressing animations
 * across hidden/collapsed states, visibility restores, window resizes, and horizontal reflows.
 */
export function attachSmoothHeight(
  box: SmoothHeightBox,
  content: SmoothHeightContent,
  env: SmoothHeightEnv = defaultSmoothHeightEnv(),
): () => void {
  const { document: doc, window: win } = env;
  let width = !doc.hidden && content.offsetWidth > 0 ? content.offsetWidth : 0;
  let height = width > 0 ? content.offsetHeight : 0;
  let animation: Animation | null = null;
  let suppressed = false;
  let raf1: number | null = null;
  let raf2: number | null = null;

  const settle = () => {
    animation = null;
    box.style.overflow = '';
    box.style.height = '';
  };

  const cancelAnimation = () => {
    const current = animation;
    animation = null;
    current?.cancel();
    box.style.overflow = '';
    box.style.height = '';
  };

  const cancelFrames = () => {
    if (raf1 !== null) {
      env.cancelAnimationFrame(raf1);
      raf1 = null;
    }
    if (raf2 !== null) {
      env.cancelAnimationFrame(raf2);
      raf2 = null;
    }
  };

  const syncDimensions = () => {
    if (doc.hidden) return;
    const nextWidth = content.offsetWidth;
    if (nextWidth > 0) {
      width = nextWidth;
      height = content.offsetHeight;
    }
  };

  const suppressFrames = () => {
    suppressed = true;
    cancelFrames();
    raf1 = env.requestAnimationFrame(() => {
      raf1 = null;
      raf2 = env.requestAnimationFrame(() => {
        raf2 = null;
        suppressed = false;
        syncDimensions();
      });
    });
  };

  const onResize = () => {
    cancelAnimation();
    suppressFrames();
  };

  const onVisibilityChange = () => {
    cancelAnimation();
    if (doc.hidden) {
      cancelFrames();
      suppressed = false;
      return;
    }
    syncDimensions();
    suppressFrames();
  };

  const observer = env.createResizeObserver(() => {
    const nextWidth = content.offsetWidth;
    const nextHeight = content.offsetHeight;
    if (doc.hidden || nextWidth === 0) {
      cancelAnimation();
      return;
    }
    const widthChanged = width > 0 && Math.abs(nextWidth - width) >= 1;
    if (suppressed || widthChanged || width === 0) {
      cancelAnimation();
      width = nextWidth;
      height = nextHeight;
      return;
    }
    // An interrupted ease continues from the height currently painted.
    const from = animation ? box.getBoundingClientRect().height : height;
    width = nextWidth;
    height = nextHeight;
    const previous = animation;
    animation = null;
    previous?.cancel();
    if (Math.abs(nextHeight - from) < 2 || !box.animate) return settle();
    box.style.overflow = 'clip';
    // A new Web Animation is pending for its first frame, which would otherwise paint the
    // content's new height once before easing from the old one. Hold the old height inline
    // until the animation takes over; settle() releases it.
    box.style.height = from + 'px';
    animation = box.animate(
      [{ height: from + 'px' }, { height: nextHeight + 'px' }],
      { duration: DURATION, easing: EASING },
    );
    const current = animation;
    current.onfinish = current.oncancel = () => {
      if (animation === current) settle();
    };
  });

  observer.observe(content);
  win.addEventListener('resize', onResize);
  doc.addEventListener('visibilitychange', onVisibilityChange);

  return () => {
    observer.disconnect();
    win.removeEventListener('resize', onResize);
    doc.removeEventListener('visibilitychange', onVisibilityChange);
    cancelFrames();
    cancelAnimation();
  };
}

/**
 * Lets a box ease to its new height when its content appears, disappears or changes size,
 * instead of jumping. Layout settles immediately; only the outer box's painted height eases,
 * and it returns to `auto` when done, so later content and the scroll follower are unaffected.
 */
export function SmoothHeight({ children, className, enabled = true }: {
  children?: ReactNode;
  className?: string;
  /** Off while content streams: growth there is continuous, not a change of state. */
  enabled?: boolean;
}) {
  const outer = useRef<HTMLDivElement>(null);
  const inner = useRef<HTMLDivElement>(null);
  const reducedMotion = useReducedMotion();
  const active = enabled && !reducedMotion;
  useLayoutEffect(() => {
    const box = outer.current, content = inner.current;
    if (!box || !content || !active || typeof ResizeObserver === 'undefined') return;
    return attachSmoothHeight(box, content);
  }, [active]);
  return <div ref={outer} className={'smooth-height' + (className ? ' ' + className : '')}>
    <div ref={inner} className="smooth-height-content">{children}</div>
  </div>;
}
