import { useLayoutEffect, type RefObject } from 'react';

/** Highest compaction level. CSS keyed on `[data-fit='0'..'4']` decides what each level hides. */
export const TOOLBAR_FIT_MAX = 4;

/** Set on content whose first reading is still on its way: its size says nothing yet. */
export const TOOLBAR_PENDING = 'data-toolbar-pending';

type Layout = { fit: string; terse: boolean; slim: boolean; tight: boolean };
/** The last settled layouts by toolbar width, kept across conversations. */
const settled = new Map<number, Layout>();
const SETTLED_MAX = 8;

/**
 * Progressive compaction for a single-row toolbar.
 *
 * The toolbar must never wrap. Instead it is measured against its own width (which follows the
 * real composer pane, not the window) and `data-fit` is raised until the content stops
 * overflowing. The attribute is written straight to the DOM from a layout effect / observers, so
 * the correct level is in place before paint, and React never owns (or resets) it.
 *
 * Level 0 is the full layout; each higher level only removes detail. The last level also lets the
 * flex children shrink with ellipsis, so the row stays on one line even when nothing is left to drop.
 *
 * Two attributes give up secondary detail before any reading goes:
 * - `data-terse` turns the model trigger's setting tags (output style, advisor) into small marks.
 *   It is the first thing tried and stays on from then on.
 * - `data-slim` drops ornament that only repeats a label. Every level is tried without it first.
 *
 * `data-tight` belongs to the last level: the model's name is being cut short, so whatever still
 * stands there without being a control goes too.
 *
 * Opening a conversation mounts a new toolbar, and its readings may arrive a moment later. While
 * something is marked TOOLBAR_PENDING the toolbar takes the layout it last settled on at this
 * width, so the controls that are already known don't unfold and then fold back.
 *
 * How much air the row must keep is the toolbar's own CSS `column-gap`: a gap that no longer fits
 * overflows, so it counts here like any other content.
 */
export function useToolbarFit(ref: RefObject<HTMLElement | null>) {
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const fits = () => el.scrollWidth <= el.clientWidth + 1;
    const apply = ({ fit, terse, slim, tight }: Layout) => {
      el.dataset.fit = fit;
      el.toggleAttribute('data-terse', terse);
      el.toggleAttribute('data-slim', slim);
      el.toggleAttribute('data-tight', tight);
    };
    const measure = () => {
      const pending = el.querySelector(`[${TOOLBAR_PENDING}]`) !== null;
      const width = el.clientWidth;
      const last = pending ? settled.get(width) : undefined;
      if (last) {
        apply(last);
        if (fits()) return;
      }
      choose();
      if (pending || !width) return;
      settled.delete(width);
      settled.set(width, {
        fit: el.dataset.fit ?? '0',
        terse: el.hasAttribute('data-terse'),
        slim: el.hasAttribute('data-slim'),
        tight: el.hasAttribute('data-tight'),
      });
      if (settled.size > SETTLED_MAX) settled.delete(settled.keys().next().value!);
    };
    const choose = () => {
      delete el.dataset.tight;
      delete el.dataset.slim;
      delete el.dataset.terse;
      el.dataset.fit = '0';
      if (fits()) return;
      el.dataset.terse = '';
      for (let level = 0; level < TOOLBAR_FIT_MAX; level++) {
        el.dataset.fit = String(level);
        delete el.dataset.slim;
        if (fits()) return;
        el.dataset.slim = '';
        if (fits()) return;
      }
      el.dataset.fit = String(TOOLBAR_FIT_MAX);
      el.dataset.slim = '';
      const name = el.querySelector('.model-trigger-name');
      if (name && name.scrollWidth > name.clientWidth) el.dataset.tight = '';
    };
    measure();
    // Width of the pane changed (window resize, side panel toggled, sidebar dragged).
    const resize = new ResizeObserver(measure);
    resize.observe(el);
    // Content of any control changed (a new reading, another model name, a language switch).
    // No other attribute is observed: `data-fit` itself is one.
    const content = new MutationObserver(measure);
    content.observe(el, {
      childList: true,
      characterData: true,
      subtree: true,
      attributeFilter: [TOOLBAR_PENDING],
    });
    // Web fonts arrive after first paint and change every text width.
    let disposed = false;
    void document.fonts?.ready.then(() => {
      if (!disposed) measure();
    });
    return () => {
      disposed = true;
      resize.disconnect();
      content.disconnect();
    };
  }, [ref]);
}
