import { useLayoutEffect, type RefObject } from 'react';
import { newId } from './lib-api.ts';
import {
  createNativeBrowserDriver, nativeBrowserLayoutTarget, nativeBrowserMoving, nativeBrowserMutationRelevant,
  nativeBrowserOccluded, nativeBrowserRect, type NativeBrowserBridge,
} from './lib-browser-native.ts';
import type { TaskBrowserBase } from './ui-browser-live.tsx';

/** Only attach the selected, visible surface. React owns the attachment, not the page. */
export function useNativeBrowserView(
  ref: RefObject<HTMLDivElement | null>, bridge: NativeBrowserBridge | null,
  base: TaskBrowserBase, browserId: string, onReady: () => void, onFailure: (error: unknown) => void,
) {
  const { project_id, target: { kind, id } } = base;
  useLayoutEffect(() => {
    const element = ref.current;
    if (!bridge || !element) return;
    const driver = createNativeBrowserDriver(bridge, {
      project_id, target: { kind, id }, browser_id: browserId, mount_id: newId('browser-mount'),
    }, onReady, onFailure);
    let frame = 0;
    const park = () => driver.update({ x: 0, y: 0, width: 1, height: 1 }, false);
    const measure = () => {
      if (!document.hidden && nativeBrowserMoving(element)) { park(); schedule(); return; }
      const rect = nativeBrowserRect(element.getBoundingClientRect(), innerWidth, innerHeight);
      if (!rect || document.hidden || getComputedStyle(element).visibility === 'hidden' ||
          nativeBrowserOccluded(element, rect)) return park();
      driver.update(rect, true, devicePixelRatio);
    };
    const schedule = () => { if (!frame) frame = requestAnimationFrame(() => { frame = 0; measure(); }); };
    const layout = (event: Event) => {
      if (event.target === document || nativeBrowserLayoutTarget(element, event.target)) schedule();
    };
    // Layout is final here, so the page can move in the same frame as the panel around it. The next
    // frame checks again for a shift that changed no size.
    const size = new ResizeObserver(() => { measure(); schedule(); });
    for (let el: HTMLElement | null = element; el; el = el.parentElement) size.observe(el);
    const overlays = new MutationObserver((records) => {
      if (nativeBrowserMutationRelevant(element, records)) schedule();
    });
    overlays.observe(document.body, { subtree: true, childList: true, attributes: true, attributeOldValue: true,
      attributeFilter: ['open', 'class', 'style', 'hidden', 'role', 'aria-modal', 'aria-hidden', 'popover'] });
    const events = ['scroll', 'toggle', 'transitionrun', 'transitionend', 'transitioncancel', 'animationstart', 'animationend'];
    for (const event of events) document.addEventListener(event, layout, true);
    window.addEventListener('resize', schedule);
    window.addEventListener('pagehide', park);
    window.addEventListener('pageshow', schedule);
    window.visualViewport?.addEventListener('resize', schedule);
    measure();
    return () => {
      cancelAnimationFrame(frame);
      size.disconnect();
      overlays.disconnect();
      for (const event of events) document.removeEventListener(event, layout, true);
      window.removeEventListener('resize', schedule);
      window.removeEventListener('pagehide', park);
      window.removeEventListener('pageshow', schedule);
      window.visualViewport?.removeEventListener('resize', schedule);
      void driver.dispose();
    };
  }, [ref, bridge, project_id, kind, id, browserId, onReady, onFailure]);
}
