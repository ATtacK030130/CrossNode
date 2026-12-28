import { useLayoutEffect, useRef, type ReactNode } from 'react';
import { isForwardableWheelGesture } from './lib-wheel-scroll.ts';

/** Room kept beside the selected tab so the edge fade never covers it. */
const REVEAL_MARGIN_PX = 24;

/**
 * The row of open tabs in a side panel (browser pages, files, side questions).
 * Tabs shrink evenly down to a readable width; past that the row scrolls: the mouse wheel
 * moves it sideways, the selected tab is kept in view, and an edge with more tabs fades out.
 */
export function TabStrip({ className, label, children }: { className: string; label: string; children: ReactNode }) {
  const strip = useRef<HTMLDivElement>(null);
  const revealed = useRef<Element | null>(null);

  const markEdges = () => {
    const row = strip.current;
    if (!row) return;
    const hidden = row.scrollWidth - row.clientWidth;
    row.toggleAttribute('data-more-before', hidden > 1 && row.scrollLeft > 1);
    row.toggleAttribute('data-more-after', hidden > 1 && row.scrollLeft < hidden - 1);
  };

  const reveal = (behavior: ScrollBehavior) => {
    const row = strip.current;
    const tab = row?.querySelector('[role="tab"][aria-selected="true"]')?.parentElement ?? null;
    revealed.current = tab;
    if (!row || !tab) return;
    const view = row.getBoundingClientRect();
    const box = tab.getBoundingClientRect();
    const before = box.left - view.left - REVEAL_MARGIN_PX;
    const after = box.right - view.right + REVEAL_MARGIN_PX;
    if (before < 0) row.scrollBy({ left: before, behavior });
    else if (after > 0) row.scrollBy({ left: Math.min(after, before), behavior });
  };

  // Runs after every render: tabs come, go and get their titles without this component knowing.
  useLayoutEffect(() => {
    const selected = strip.current?.querySelector('[role="tab"][aria-selected="true"]')?.parentElement ?? null;
    if (selected !== revealed.current) {
      const still = !revealed.current || window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      reveal(still ? 'instant' : 'smooth');
    }
    markEdges();
  });

  useLayoutEffect(() => {
    const row = strip.current;
    if (!row) return;
    const onWheel = (event: WheelEvent) => {
      if (!isForwardableWheelGesture(event) || row.scrollWidth - row.clientWidth <= 1) return;
      event.preventDefault();
      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? row.clientWidth : 1;
      row.scrollBy({ left: event.deltaY * unit, behavior: 'instant' });
    };
    const resized = new ResizeObserver(() => {
      reveal('instant');
      markEdges();
    });
    // React registers wheel listeners as passive, which cannot stop the page from scrolling too.
    row.addEventListener('wheel', onWheel, { passive: false });
    row.addEventListener('scroll', markEdges, { passive: true });
    resized.observe(row);
    return () => {
      row.removeEventListener('wheel', onWheel);
      row.removeEventListener('scroll', markEdges);
      resized.disconnect();
    };
  }, []);

  return <div ref={strip} className={className} role="tablist" aria-label={label}>{children}</div>;
}
