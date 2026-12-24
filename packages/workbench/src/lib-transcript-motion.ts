import { useLayoutEffect, useRef, type RefObject } from 'react';

/**
 * Motion for rows that enter a transcript. What was already on screen glides from where the reader last
 * saw it to where it now stands, and only the new rows fade in. The curves are the ones Claude Code uses:
 * a short glide without overshoot for rows, and a slight spring for a message leaving the composer.
 *
 * Scrolling stays instant and final. The glide only paints the way there, so whoever follows the bottom
 * of the transcript never has to know about it.
 */
const GLIDE: KeyframeAnimationOptions = { duration: 240, easing: 'cubic-bezier(0.165, 0.84, 0.44, 1)' };
/** New rows wait until the old ones have mostly left the space they appear in. */
const ENTER: KeyframeAnimationOptions = { duration: 220, delay: 60, easing: 'ease-out', fill: 'backwards' };
const LIFT: KeyframeAnimationOptions = { duration: 450, easing: 'cubic-bezier(0.34, 1.3, 0.64, 1)' };
/** A message rises from the composer, but never across a whole empty page. */
const LIFT_MAX = 140;

type Pose = { opacity?: string; translate?: string; scale?: string };
const REST: Required<Pose> = { opacity: '1', translate: '0 0', scale: '1' };
const glides = new WeakMap<HTMLElement, Animation>();
const entrances = new WeakMap<HTMLElement, Animation>();

const still = () => document.hidden || window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/**
 * Plays from `from` to the resting pose. A new animation is pending for its first frame, which would paint
 * the end once, so the start is also held inline until the animation has taken over.
 */
function play(running: WeakMap<HTMLElement, Animation>, element: HTMLElement, from: Pose, options: KeyframeAnimationOptions) {
  const names = Object.keys(from) as (keyof Pose)[];
  running.get(element)?.cancel();
  Object.assign(element.style, from);
  const animation = element.animate([from, Object.fromEntries(names.map((name) => [name, REST[name]]))], options);
  running.set(element, animation);
  const release = () => {
    if (running.get(element) === animation) for (const name of names) element.style[name] = '';
  };
  animation.ready.then(release, () => {});
  animation.onfinish = animation.oncancel = () => {
    release();
    if (running.get(element) === animation) running.delete(element);
  };
}

/** Glides an element to its place from `by` pixels below it, on top of what is left of a running glide. */
function glide(element: HTMLElement, by: number) {
  const left = glides.has(element) ? Number.parseFloat(getComputedStyle(element).translate.split(' ')[1] ?? '') || 0 : 0;
  if (Math.abs(left + by) >= 1) play(glides, element, { translate: `0 ${left + by}px` }, GLIDE);
  else glides.get(element)?.cancel();
}

/** A message the reader wrote leaves the composer (or the queue above it) and springs into its place. */
function lift(bubble: HTMLElement) {
  const composer = bubble.closest('.chat-pane')?.querySelector('.chat-queue-group');
  const way = composer ? composer.getBoundingClientRect().top - bubble.getBoundingClientRect().top : 0;
  play(entrances, bubble, { opacity: '0', translate: `0 ${Math.max(6, Math.min(LIFT_MAX, way))}px`, scale: '0.92' }, LIFT);
}

function scrollerOf(node: HTMLElement): HTMLElement | null {
  for (let at = node.parentElement; at; at = at.parentElement)
    if (/auto|scroll/.test(getComputedStyle(at).overflowY)) return at;
  return null;
}

/** Everything before or after `node` inside the scroller, nearest first. */
function* beside(node: HTMLElement, scroller: HTMLElement, side: 'previousElementSibling' | 'nextElementSibling') {
  for (let at: HTMLElement | null = node; at && at !== scroller; at = at.parentElement)
    for (let next = at[side]; next; next = next[side])
      if (next instanceof HTMLElement && next.offsetHeight) yield next;
}

/** Insertions of the frame being prepared. They share one scroll distance, so they are played as one. */
const preparing = new WeakMap<HTMLElement, { list: HTMLElement; rows: Set<Element>; at: number; drop: () => void }>();

/**
 * Call in the commit that inserted `fresh` among the children of `list`, before anything has scrolled.
 * A row for which `carried` holds is a new element that continues something already on screen: it moves,
 * but does not fade.
 */
export function animateInsertion(list: HTMLElement, fresh: ReadonlySet<Element>, carried?: (row: Element) => boolean) {
  if (!fresh.size || !list.offsetHeight || still() || typeof ResizeObserver === 'undefined' || !list.animate) return;
  const scroller = scrollerOf(list);
  if (!scroller) return;
  const joined = preparing.get(scroller);
  // A transcript hidden before its frame came never reports; what waited there is out of date.
  if (joined && performance.now() - joined.at > 1000) joined.drop();
  else if (joined) {
    if (joined.list === list) for (const row of fresh) joined.rows.add(row);
    return;
  }
  const added = new Set(fresh);
  const before = scroller.scrollTop;
  // Transcripts follow their bottom from resize observers. A new observer reports after the existing ones
  // and still before the paint, so by then the scroll position is the one the reader will see.
  const observer = new ResizeObserver(() => {
    observer.disconnect();
    preparing.delete(scroller);
    if (!list.isConnected) return;
    const scrolled = scroller.scrollTop - before, view = scroller.getBoundingClientRect();
    const rows = [...list.children].filter((row): row is HTMLElement => row instanceof HTMLElement && row.offsetHeight > 0);
    const moves: [row: HTMLElement, by: number][] = [], entering: HTMLElement[] = [];
    let inserted = 0;
    rows.forEach((row, index) => {
      if (!added.has(row)) moves.push([row, scrolled - inserted]);
      else {
        if (carried?.(row)) moves.push([row, scrolled - inserted]);
        else entering.push(row);
        const next = rows[index + 1];
        inserted += next ? next.offsetTop - row.offsetTop : row.offsetHeight;
      }
    });
    const reach = Math.abs(scrolled) + inserted;
    for (const row of beside(list, scroller, 'previousElementSibling')) {
      if (row.getBoundingClientRect().bottom < view.top - reach) break;
      moves.push([row, scrolled]);
    }
    for (const row of beside(list, scroller, 'nextElementSibling')) {
      if (row.getBoundingClientRect().top > view.bottom + reach) break;
      moves.push([row, scrolled - inserted]);
    }
    // Coming back from far up the transcript is a jump, not a glide.
    const visible = Math.abs(scrolled) > view.height ? [] : moves.filter(([row]) => {
      const box = row.getBoundingClientRect();
      return box.bottom >= view.top - reach && box.top <= view.bottom + reach;
    });
    for (const [row, by] of visible) glide(row, by);
    for (const row of entering) {
      const bubble = row.querySelector<HTMLElement>('.msg-user-row');
      if (bubble) lift(bubble);
      else play(entrances, row, { opacity: '0' }, ENTER);
    }
  });
  preparing.set(scroller, { list, rows: added, at: performance.now(), drop: () => observer.disconnect() });
  observer.observe(list);
}

/**
 * Announces what a running turn inserts above its live row. Rows that load with the history of the turn are
 * not news: only what arrives while `ready` already held is, and an earlier page put on top is not either.
 */
export function useLiveInsertions(list: RefObject<HTMLElement | null>, live: boolean, ready: boolean) {
  const seen = useRef(new WeakSet<Element>());
  const following = useRef(false);
  useLayoutEffect(() => {
    if (!list.current) return;
    const fresh = new Set<Element>();
    let first = true;
    for (const row of list.current.children) {
      if (seen.current.has(row)) {
        if (first && !row.matches('.turn-work[data-live]')) fresh.clear();
        first = false;
        continue;
      }
      seen.current.add(row);
      fresh.add(row);
    }
    const announce = following.current;
    following.current = live && ready;
    const liveRow = fresh.size ? list.current.querySelector(':scope > .turn-work[data-live]') : null;
    if (announce && liveRow && !fresh.has(liveRow)) animateInsertion(list.current, fresh, (row) => row.hasAttribute('data-carried'));
  });
}
