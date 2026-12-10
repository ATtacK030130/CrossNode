/** Pane outline as fractions of the split stage, plus whether the card was showing. */
export type PaneGeometry = { left: number; top: number; width: number; height: number; visible: boolean };

export const PANE_MOTION_ID = 'split-pane-layout';
export const PANE_MOTION_MS = 260;
const PANE_MOTION_EASE = 'cubic-bezier(0.16, 1, 0.3, 1)';

type Box = { l: number; t: number; w: number; h: number };

/** Offset on one axis that keeps the shrunk card against the side of the old outline it sits on. */
function anchoredOffset(oldStart: number, oldSize: number, newStart: number, newSize: number): number {
  const nearGap = Math.abs(newStart - oldStart);
  const farGap = Math.abs(oldStart + oldSize - (newStart + newSize));
  return nearGap <= farGap ? oldStart - newStart : oldStart + oldSize - (newStart + newSize);
}

/**
 * Replays a pane's move from `from` to `to` without animating layout. The card is already laid
 * out at its final size, so text wraps once; per frame only clip-path, transform and opacity
 * change. Returns the started animation, or null when nothing visible moved.
 */
export function animatePaneCell(
  el: HTMLElement,
  from: PaneGeometry,
  to: PaneGeometry,
  stage: { width: number; height: number },
): Animation | null {
  const options: KeyframeAnimationOptions = { duration: PANE_MOTION_MS, easing: PANE_MOTION_EASE, id: PANE_MOTION_ID };
  if (!from.visible) {
    return el.animate([{ opacity: 0 }, { opacity: 1 }], { ...options, duration: 180, easing: 'ease-out' });
  }
  const a: Box = { l: from.left * stage.width, t: from.top * stage.height, w: from.width * stage.width, h: from.height * stage.height };
  const b: Box = { l: to.left * stage.width, t: to.top * stage.height, w: to.width * stage.width, h: to.height * stage.height };
  const dl = a.l - b.l;
  const dt = a.t - b.t;
  if (Math.max(Math.abs(dl), Math.abs(dt), Math.abs(a.w - b.w), Math.abs(a.h - b.h)) < 1) return null;
  const radius = getComputedStyle(el).borderTopLeftRadius || '0px';
  const px = (value: number) => `${Math.max(0, Math.round(value))}px`;
  const fullClip = `inset(0px 0px 0px 0px round ${radius})`;
  const right = b.l + b.w - (a.l + a.w);
  const bottom = b.t + b.h - (a.t + a.h);
  if (dl >= -1 && dt >= -1 && right >= -1 && bottom >= -1) {
    // Grows in place (maximize, neighbour closed): reveal the final card from the old outline.
    return el.animate(
      [{ clipPath: `inset(${px(dt)} ${px(right)} ${px(bottom)} ${px(dl)} round ${radius})` }, { clipPath: fullClip }],
      options,
    );
  }
  if (a.w <= b.w + 1 && a.h <= b.h + 1) {
    // Moves and grows (swap, row change): travel from the old corner while the clip opens.
    return el.animate(
      [
        { transform: `translate(${dl}px, ${dt}px)`, clipPath: `inset(0px ${px(b.w - a.w)} ${px(b.h - a.h)} 0px round ${radius})` },
        { transform: 'translate(0px, 0px)', clipPath: fullClip },
      ],
      options,
    );
  }
  // Shrinks (restore, new neighbour): start against the edge of the old outline it belongs to,
  // slightly enlarged, and settle into its slot.
  const x = anchoredOffset(a.l, a.w, b.l, b.w);
  const y = anchoredOffset(a.t, a.h, b.t, b.h);
  const originX = x === dl ? 'left' : 'right';
  const originY = y === dt ? 'top' : 'bottom';
  return el.animate(
    [
      { transform: `translate(${x}px, ${y}px) scale(1.03)`, transformOrigin: `${originX} ${originY}`, opacity: 0.55 },
      { transform: 'translate(0px, 0px) scale(1)', transformOrigin: `${originX} ${originY}`, opacity: 1 },
    ],
    options,
  );
}
