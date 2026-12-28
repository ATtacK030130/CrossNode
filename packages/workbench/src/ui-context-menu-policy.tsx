import { useEffect } from 'react';
import { useEventCallback } from './lib-store.ts';
import { selectionAt, useContextMenuState, wantsNativeMenu, isEditableTarget, isContextMenuClaimed, isMac } from './ui-context-menu.tsx';
import { linkMenu, selectionMenu } from './ui-menu-items.tsx';

/**
 * On a Mac, a right-click selects the word under the pointer just before `contextmenu`, so every
 * menu would open as the selected text's. Preventing `mousedown` does not stop that; cancelling
 * `selectstart` does. Text fields, the terminal and the browser's own menu keep the selection.
 */
function useNoWordSelectionOnMenuPress() {
  useEffect(() => {
    if (!isMac) return;
    let press: MouseEvent | null = null;
    const onMouseDown = (event: MouseEvent) => {
      const opensMenu = event.button === 2 || (event.button === 0 && event.ctrlKey);
      const keepsSelection = wantsNativeMenu(event) || isEditableTarget(event.target)
        || (event.target instanceof Element && !!event.target.closest('.xterm'));
      press = opensMenu && !keepsSelection ? event : null;
    };
    const onSelectStart = (event: Event) => {
      if (!press) return;
      event.preventDefault();
      // The cancelled selection would have replaced an older one elsewhere on the page.
      const selection = window.getSelection();
      if (selection && !selection.isCollapsed && !selectionAt(press.clientX, press.clientY)) selection.removeAllRanges();
    };
    const onPressDone = () => { press = null; };
    window.addEventListener('mousedown', onMouseDown, true);
    window.addEventListener('selectstart', onSelectStart, true);
    window.addEventListener('contextmenu', onPressDone, true);
    window.addEventListener('mouseup', onPressDone, true);
    return () => {
      window.removeEventListener('mousedown', onMouseDown, true);
      window.removeEventListener('selectstart', onSelectStart, true);
      window.removeEventListener('contextmenu', onPressDone, true);
      window.removeEventListener('mouseup', onPressDone, true);
    };
  }, []);
}

/**
 * What a right-click does where no region has a menu of its own. The browser's menu belongs to
 * text fields and Shift + right-click only; selected text still offers Copy, an outside link
 * still opens and copies, and anywhere else nothing appears.
 */
export function ContextMenuPolicy() {
  const menu = useContextMenuState();
  useNoWordSelectionOnMenuPress();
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
