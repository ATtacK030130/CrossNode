import { useEffect } from 'react';
import { useEventCallback } from './lib-store.ts';
import { selectionAt, useContextMenuState, wantsNativeMenu, isEditableTarget, isContextMenuClaimed } from './ui-context-menu.tsx';
import { linkMenu, selectionMenu } from './ui-menu-items.tsx';

/**
 * What a right-click does where no region has a menu of its own. The browser's menu belongs to
 * text fields and Shift + right-click only; selected text still offers Copy, an outside link
 * still opens and copies, and anywhere else nothing appears.
 */
export function ContextMenuPolicy() {
  const menu = useContextMenuState();
  const handle = useEventCallback((event: MouseEvent) => {
    if (isContextMenuClaimed(event) || wantsNativeMenu(event) || isEditableTarget(event.target)) return;
    event.preventDefault();
    const target = event.target instanceof Element ? event.target : null;
    const hit = selectionAt(event.clientX, event.clientY);
    if (hit) {
      menu.show(event, selectionMenu(hit.text), { overSelection: true });
      return;
    }
    const link = target?.closest<HTMLAnchorElement>('a[href]');
    if (link && /^https?:$/.test(link.protocol) && link.origin !== window.location.origin) menu.show(event, linkMenu(link.href), { origin: link });
  });
  useEffect(() => {
    // Bubble phase on window: every region's handler has run by now.
    window.addEventListener('contextmenu', handle);
    return () => window.removeEventListener('contextmenu', handle);
  }, [handle]);
  return menu.element;
}
