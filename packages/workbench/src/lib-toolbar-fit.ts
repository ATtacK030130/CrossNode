import { useLayoutEffect, type RefObject } from 'react';

/** Highest compaction level. CSS keyed on `[data-fit='0'..'4']` decides what each level hides. */
export const TOOLBAR_FIT_MAX = 4;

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
 * Every level is tried as it is and then with `data-slim`, which drops ornament that only repeats a
 * label, so no reading is given up (or shortened, at the last level) for decoration.
 */
export function useToolbarFit(ref: RefObject<HTMLElement | null>) {
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const fits = () => el.scrollWidth <= el.clientWidth + 1;
    const measure = () => {
      for (let level = 0; level < TOOLBAR_FIT_MAX; level++) {
        el.dataset.fit = String(level);
        delete el.dataset.slim;
        if (fits()) return;
        el.dataset.slim = '';
        if (fits()) return;
      }
      el.dataset.fit = String(TOOLBAR_FIT_MAX);
      el.dataset.slim = '';
    };
    measure();
    // Width of the pane changed (window resize, side panel toggled, sidebar dragged).
    const resize = new ResizeObserver(measure);
    resize.observe(el);
    // Content of any control changed (a new reading, another model name, a language switch).
    // Attributes are deliberately not observed: `data-fit` itself is one.
    const content = new MutationObserver(measure);
    content.observe(el, { childList: true, characterData: true, subtree: true });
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
