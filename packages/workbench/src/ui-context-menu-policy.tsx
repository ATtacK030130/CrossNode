import { useEffect } from 'react';
import { useEventCallback } from './lib-store.ts';
import { selectionAt, useContextMenuState, wantsNativeMenu, isEditableTarget, isContextMenuClaimed } from './ui-context-menu.tsx';
import { linkMenu, selectionMenu } from './ui-menu-items.tsx';

const isMacPlatform = () =>
  typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);

/**
 * macOS WebKit auto-selects the word under the pointer on right-click `mousedown` before
 * dispatching `contextmenu`, which leaves stray highlights and causes `selectionAt()` to hijack
 * region/message context menus. Preventing the `mousedown` default suppresses that selection while
 * keeping `contextmenu` and any pre-existing user selection intact.
 */
export function shouldPreventContextMouseDown(event: MouseEvent): boolean {
  if (!isMacPlatform()) return false;
  const rightClick = event.button === 2 || (event.button === 0 && event.ctrlKey && !event.metaKey && !event.altKey);
  if (!rightClick) return false;
  if (wantsNativeMenu(event) || isEditableTarget(event.target)) return false;
  if (event.target instanceof Element && event.target.closest('.xterm')) return false;
  return true;
}

/**
 * What a right-click does where no region has a menu of its own. The browser's menu belongs to
 * text fields and Shift + right-click only; selected text still offers Copy, an outside link
 * still opens and copies, and anywhere else nothing appears.
 */
export function ContextMenuPolicy() {
  const menu = useContextMenuState();
  const handleMouseDown = useEventCallback((event: MouseEvent) => {
    if (shouldPreventContextMouseDown(event)) event.preventDefault();
  });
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
    // Capture phase on window: suppress macOS WebKit right-click word selection before default action.
    window.addEventListener('mousedown', handleMouseDown, true);
    // Bubble phase on window: every region's handler has run by now.
    window.addEventListener('contextmenu', handle);
    return () => {
      window.removeEventListener('mousedown', handleMouseDown, true);
      window.removeEventListener('contextmenu', handle);
    };
  }, [handle, handleMouseDown]);
  return menu.element;
}
