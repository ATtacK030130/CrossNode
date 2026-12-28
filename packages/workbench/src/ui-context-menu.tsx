import {
  useCallback, useEffect, useLayoutEffect, useRef, useState,
  type KeyboardEvent, type MouseEvent as ReactMouseEvent, type ReactNode, type RefObject,
} from 'react';
import { createPortal } from 'react-dom';
import { t } from './lib-i18n.ts';
import './styles-context-menu.css';

export interface ContextMenuItem {
  id: string;
  label: string;
  icon?: ReactNode;
  danger?: boolean;
  disabled?: boolean;
  /**
   * Present for a toggle item. A toggle with an icon keeps its icon and shows a tick at the row
   * end; without an icon (or as a `radio` choice) the tick takes the icon slot.
   */
  checked?: boolean;
  /** One choice among its siblings (menuitemradio). */
  radio?: boolean;
  /** Keyboard shortcut shown at the row end; display only. Use `shortcut()` for Ctrl/⌘. */
  shortcut?: string;
  /** A quieter second line, e.g. what a consequential action will do. */
  description?: string;
  /** Why the item is unavailable, or the full value of a shortened label. */
  title?: string;
  /** Items opened beside this one. One level deep. */
  submenu?: readonly ContextMenuItem[];
  onSelect?: () => void;
}

/** One line naming what was right-clicked, with an optional preview of it. */
export interface ContextMenuHeader {
  title: string;
  meta?: string;
  preview?: string;
}

export interface ContextMenuProps {
  anchor: { x: number; y: number };
  label: string;
  groups: readonly (readonly ContextMenuItem[])[];
  returnFocus: HTMLElement | null;
  /** Button that opened this menu via `openFrom`; clicking it again toggles the menu closed. */
  trigger?: HTMLElement | null;
  onClose: () => void;
  header?: ContextMenuHeader;
  /** A quiet hint under the items, e.g. how to reach the browser's own menu. */
  footer?: string;
}

export const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);

/** `shortcut('Mod+C')` reads `Ctrl+C`, or `⌘C` on a Mac. */
export function shortcut(keys: string) {
  return isMac ? keys.replace(/Mod\+/g, '⌘').replace(/Shift\+/g, '⇧').replace(/Alt\+/g, '⌥') : keys.replace(/Mod\+/g, 'Ctrl+');
}

type MenuEvent = ReactMouseEvent<Element> | MouseEvent;

/**
 * Release builds (native/desktop/protected-bridge.js) take away the browser's menu and its
 * shortcuts. Menus must not promise either there.
 */
export const browserMenuAvailable = () =>
  !(window as Window & { __crossnodeProtected?: boolean }).__crossnodeProtected;

/** Shift + right-click asks for the browser's menu, on everything. */
export const wantsNativeMenu = (event: MenuEvent) =>
  event.shiftKey && (event.button === 2 || event.ctrlKey) && browserMenuAvailable();

/** The hint that goes under a region's menu, where the browser's menu can be reached. */
export const nativeMenuHint = () =>
  browserMenuAvailable() ? t('Shift + 右键：浏览器菜单', 'Shift + right-click: browser menu') : undefined;

const EDITABLE = 'textarea, [contenteditable=""], [contenteditable="true"], [contenteditable="plaintext-only"], '
  + 'input:not([type="button"], [type="submit"], [type="reset"], [type="checkbox"], [type="radio"], [type="range"], [type="color"], [type="file"], [type="image"])';

/** Text fields keep the browser's menu (paste, spelling, undo). */
export const isEditableTarget = (target: EventTarget | null) => target instanceof Element && !!target.closest(EDITABLE);

/**
 * Events a menu has taken. `defaultPrevented` cannot say this: the release build's bridge and the
 * animated avatars prevent the browser's menu without opening one of ours.
 */
const claimed = new WeakSet<Event>();
const nativeEvent = (event: MenuEvent): Event => ('nativeEvent' in event ? event.nativeEvent : event);
export const isContextMenuClaimed = (event: MenuEvent) => claimed.has(nativeEvent(event));

export interface ClaimOptions {
  /** This menu is for text fields too (the terminal's input). */
  editable?: boolean;
  /** This menu is the selection's own; others give way to selected text under the pointer. */
  overSelection?: boolean;
}

const claimable = (event: MenuEvent, { editable, overSelection }: ClaimOptions = {}) =>
  !isContextMenuClaimed(event) && !wantsNativeMenu(event) && (editable || !isEditableTarget(event.target))
  && (overSelection || !selectionAt(event.clientX, event.clientY));

/**
 * Takes a right-click for the caller's menu. False when an inner element already has it, when it
 * belongs to selected text or a text field, or when the user asked for the browser's menu.
 */
export function claimContextMenu(event: MenuEvent, options?: ClaimOptions): boolean {
  if (!claimable(event, options)) return false;
  claimed.add(nativeEvent(event));
  event.preventDefault();
  return true;
}

/** Where a context menu opens for a mouse or keyboard (Menu key, Shift+F10) request. */
export function menuAnchor(event: MenuEvent, fallback?: Element | null) {
  const keyboard = event.button !== 2 && event.clientX === 0 && event.clientY === 0;
  if (!keyboard) return { x: event.clientX, y: event.clientY };
  const rect = (fallback ?? (event.currentTarget instanceof Element ? event.currentTarget : null))?.getBoundingClientRect();
  return rect ? { x: rect.left + 18, y: rect.top + Math.min(rect.height, 32) } : { x: 16, y: 16 };
}

/**
 * The page selection, when the pointer is on it. A right-click on selected text belongs to the
 * selection menu, not to the element under it.
 */
export function selectionAt(x: number, y: number, within?: Element | null): { text: string; range: Range } | null {
  const selection = window.getSelection();
  if (!selection || selection.isCollapsed || !selection.rangeCount) return null;
  const text = selection.toString();
  if (!text.trim()) return null;
  const range = selection.getRangeAt(0);
  if (within && !within.contains(range.commonAncestorContainer)) return null;
  const hit = Array.from(range.getClientRects()).some(rect =>
    x >= rect.left - 2 && x <= rect.right + 2 && y >= rect.top - 2 && y <= rect.bottom + 2);
  return hit ? { text, range } : null;
}

export interface ContextMenuSpec {
  label: string;
  groups: readonly (readonly ContextMenuItem[])[];
  header?: ContextMenuHeader;
  footer?: string;
}

export interface ShowOptions extends ClaimOptions {
  /** Marked with `data-menu-open` while the menu is open. */
  highlight?: HTMLElement | null;
  /** Gets focus back when the menu closes; the element with the handler by default. */
  origin?: HTMLElement | null;
  /** Where a menu opened from the keyboard sits; the origin by default. */
  at?: Element | null;
}

export interface OpenFromOptions {
  align?: 'start' | 'end';
  /** Open above the button (e.g. a docked bottom composer) instead of below it. */
  above?: boolean;
}

/**
 * Holds one open menu built at the moment of the right-click. `highlight` marks the element the
 * menu acts on (`data-menu-open`) until the menu closes.
 *
 * Regions use `show` for a right-click and `openFrom` for a button that opens the same menu.
 */
export function useContextMenuState() {
  const [state, setState] = useState<{
    anchor: { x: number; y: number };
    origin: HTMLElement | null;
    spec: ContextMenuSpec;
    trigger: HTMLElement | null;
  } | null>(null);
  const highlighted = useRef<HTMLElement | null>(null);
  const triggerRef = useRef<HTMLElement | null>(null);
  const unmark = () => {
    highlighted.current?.removeAttribute('data-menu-open');
    highlighted.current = null;
  };
  useEffect(() => () => {
    unmark();
    triggerRef.current = null;
  }, []);
  const open = useCallback((anchor: { x: number; y: number }, origin: HTMLElement | null, spec: ContextMenuSpec,
    highlight?: HTMLElement | null, trigger: HTMLElement | null = null) => {
    unmark();
    if (highlight) {
      highlight.setAttribute('data-menu-open', '');
      highlighted.current = highlight;
    }
    triggerRef.current = trigger;
    setState({ anchor, origin, spec, trigger });
  }, []);
  const close = useCallback(() => {
    unmark();
    triggerRef.current = null;
    setState(null);
  }, []);
  /** Opens the menu for a right-click; false when the event is not this menu's (see `claimContextMenu`). */
  const show = useCallback((event: MenuEvent, spec: ContextMenuSpec | null, options: ShowOptions = {}) => {
    if (!spec?.groups.some(group => group.length > 0) || !claimContextMenu(event, options)) return false;
    const origin = options.origin ?? (event.currentTarget instanceof HTMLElement ? event.currentTarget
      : event.target instanceof HTMLElement ? event.target : null);
    triggerRef.current = null;
    open(menuAnchor(event, options.at ?? origin), origin, spec, options.highlight, null);
    return true;
  }, [open]);
  /** Opens (or toggles closed) the menu anchored to a button. */
  const openFrom = useCallback((
    button: HTMLElement,
    spec: ContextMenuSpec,
    alignOrOptions: 'start' | 'end' | OpenFromOptions = 'start',
  ) => {
    if (triggerRef.current === button) {
      close();
      if (button.isConnected) button.focus({ preventScroll: true });
      return;
    }
    const align = typeof alignOrOptions === 'string' ? alignOrOptions : (alignOrOptions.align ?? 'start');
    const above = typeof alignOrOptions === 'object' && !!alignOrOptions.above;
    const rect = button.getBoundingClientRect();
    open(
      { x: align === 'end' ? rect.right : rect.left, y: above ? rect.top - 4 : rect.bottom + 4 },
      button,
      spec,
      null,
      button,
    );
  }, [close, open]);
  const element = state ? <ContextMenu anchor={state.anchor} label={state.spec.label} groups={state.spec.groups}
    header={state.spec.header} footer={state.spec.footer} returnFocus={state.origin} trigger={state.trigger} onClose={close} /> : null;
  return { open, show, openFrom, close, element, isOpen: !!state };
}

interface MenuPosition {
  left: number;
  top: number;
  maxWidth: number;
  maxHeight: number;
  transformOrigin: string;
}

type Placement = { kind: 'point'; x: number; y: number } | { kind: 'side'; rect: DOMRect };

const MENU_MAX_WIDTH = 320;
const ITEMS = ':scope > .context-menu-group > [role^="menuitem"]:not(:disabled)';

function viewportBox() {
  const viewport = window.visualViewport;
  const left = (viewport?.offsetLeft ?? 0) + 8;
  const top = (viewport?.offsetTop ?? 0) + 8;
  const width = Math.max(0, (viewport?.width ?? window.innerWidth) - 16);
  const height = Math.max(0, (viewport?.height ?? window.innerHeight) - 16);
  return { left, top, right: left + width, bottom: top + height, width, height };
}

function usePlacement(panel: RefObject<HTMLDivElement | null>, placement: Placement) {
  const box = viewportBox();
  const [position, setPosition] = useState<MenuPosition>(() => ({
    left: placement.kind === 'point' ? placement.x : placement.rect.right,
    top: placement.kind === 'point' ? placement.y : placement.rect.top,
    maxWidth: Math.min(MENU_MAX_WIDTH, box.width), maxHeight: box.height, transformOrigin: 'left top',
  }));
  const px = placement.kind === 'point' ? placement.x : placement.rect.left;
  const py = placement.kind === 'point' ? placement.y : placement.rect.top;
  const pr = placement.kind === 'side' ? placement.rect.right : 0;
  const kind = placement.kind;
  const place = useCallback(() => {
    const element = panel.current;
    if (!element) return;
    const edge = viewportBox();
    const maxWidth = Math.min(MENU_MAX_WIDTH, edge.width);
    const width = Math.min(element.offsetWidth, maxWidth);
    const height = Math.min(element.offsetHeight, edge.height);
    let left: number, top: number, originX = 'left', originY = 'top';
    if (kind === 'side') {
      // Beside the parent row, first item level with it (panel padding + border).
      left = pr + 2;
      top = py - 6;
      if (left + width > edge.right) { left = px - width - 2; originX = 'right'; }
    } else {
      const x = Number.isFinite(px) ? px : edge.left;
      const y = Number.isFinite(py) ? py : edge.top;
      left = x; top = y;
      if (x + width > edge.right) { left = x - width; originX = 'right'; }
      if (y + height > edge.bottom) { top = y - height; originY = 'bottom'; }
    }
    left = Math.max(edge.left, Math.min(left, edge.right - width));
    top = Math.max(edge.top, Math.min(top, edge.bottom - height));
    const transformOrigin = originX + ' ' + originY;
    setPosition(previous => previous.left === left && previous.top === top && previous.maxWidth === maxWidth
      && previous.maxHeight === edge.height && previous.transformOrigin === transformOrigin
      ? previous : { left, top, maxWidth, maxHeight: edge.height, transformOrigin });
  }, [panel, kind, px, py, pr]);
  useLayoutEffect(() => {
    place();
    const element = panel.current;
    if (!element) return;
    const observer = new ResizeObserver(place);
    observer.observe(element);
    return () => observer.disconnect();
  }, [panel, place]);
  return position;
}

const Tick = () => <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor"
  strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="m5 12.5 4.5 4.5L19 7.5" /></svg>;
const Chevron = () => <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor"
  strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="m9 6 6 6-6 6" /></svg>;

interface PanelProps {
  placement: Placement;
  label: string;
  groups: readonly (readonly ContextMenuItem[])[];
  header?: ContextMenuHeader;
  footer?: string;
  openSubId: string | null;
  onKeyDown: (event: KeyboardEvent<HTMLDivElement>) => void;
  onActivate: (item: ContextMenuItem, element: HTMLButtonElement) => void;
  onHover: (item: ContextMenuItem, element: HTMLButtonElement) => void;
  onPointerEnter?: () => void;
  panelRef: RefObject<HTMLDivElement | null>;
}

function MenuPanel({ placement, label, groups, header, footer, openSubId, onKeyDown, onActivate, onHover,
  onPointerEnter, panelRef }: PanelProps) {
  const position = usePlacement(panelRef, placement);
  const visibleGroups = groups.filter(group => group.length > 0);
  return <div ref={panelRef} className="context-menu" role="menu" aria-label={label} tabIndex={-1}
    style={position} onKeyDown={onKeyDown} onPointerEnter={onPointerEnter}
    // Keep the page selection a selection-menu acts on.
    onMouseDown={event => event.preventDefault()}>
    {header ? <div className="context-menu-head">
      <div className="context-menu-head-line">
        <span className="context-menu-head-title">{header.title}</span>
        {header.meta ? <span className="context-menu-head-meta">{header.meta}</span> : null}
      </div>
      {header.preview ? <div className="context-menu-head-preview">{header.preview}</div> : null}
    </div> : null}
    {visibleGroups.map((group, groupIndex) => <div className="context-menu-group" role="group" key={groupIndex}>
      {groupIndex > 0 || header ? <div className="context-menu-separator" role="separator" /> : null}
      {group.map(item => {
        const toggleWithIcon = item.checked !== undefined && !item.radio && !!item.icon;
        const icon = item.checked === undefined || toggleWithIcon ? item.icon : item.checked ? <Tick /> : null;
        return <button key={item.id} type="button" tabIndex={-1}
          role={item.radio ? 'menuitemradio' : item.checked === undefined ? 'menuitem' : 'menuitemcheckbox'}
          aria-checked={item.checked}
          aria-haspopup={item.submenu ? 'menu' : undefined}
          aria-expanded={item.submenu ? openSubId === item.id : undefined}
          className="context-menu-item" data-danger={item.danger || undefined} data-item-id={item.id}
          data-sub-open={item.submenu && openSubId === item.id ? '' : undefined}
          title={item.title} disabled={item.disabled}
          onPointerMove={event => onHover(item, event.currentTarget)}
          onClick={event => {
            event.stopPropagation();
            if (!item.disabled) onActivate(item, event.currentTarget);
          }}>
          <span className="context-menu-icon" aria-hidden="true">{icon}</span>
          <span className="context-menu-text">
            <span className="context-menu-label">{item.label}</span>
            {item.description ? <span className="context-menu-desc">{item.description}</span> : null}
          </span>
          {item.submenu ? <span className="context-menu-trail" aria-hidden="true"><Chevron /></span>
            : toggleWithIcon && item.checked ? <span className="context-menu-trail context-menu-tick" aria-hidden="true"><Tick /></span>
              : item.shortcut ? <kbd className="context-menu-shortcut">{item.shortcut}</kbd> : null}
        </button>;
      })}
    </div>)}
    {footer ? <>
      <div className="context-menu-separator" role="separator" />
      <div className="context-menu-foot">{footer}</div>
    </> : null}
  </div>;
}

const itemsOf = (panel: HTMLElement | null) => Array.from(panel?.querySelectorAll<HTMLButtonElement>(ITEMS) ?? []);

function moveFocus(panel: HTMLElement | null, key: string) {
  const items = itemsOf(panel);
  if (!items.length) return;
  const current = items.findIndex(item => item === document.activeElement);
  const next = key === 'Home' ? 0 : key === 'End' ? items.length - 1
    : key === 'ArrowDown' ? (current + 1) % items.length
      : (current < 0 ? items.length - 1 : (current - 1 + items.length) % items.length);
  items[next].focus({ preventScroll: true });
  items[next].scrollIntoView({ block: 'nearest' });
}

/** A context menu lives above scrolling/clipped lists; it does not select its source row. */
export function ContextMenu({ anchor, label, groups, returnFocus, trigger, onClose, header, footer }: ContextMenuProps) {
  const layer = useRef<HTMLDivElement>(null);
  const root = useRef<HTMLDivElement>(null);
  const sub = useRef<HTMLDivElement>(null);
  const closed = useRef(false);
  const callbacks = useRef({ onClose, returnFocus, trigger });
  callbacks.current = { onClose, returnFocus, trigger };
  const [submenu, setSubmenu] = useState<{ item: ContextMenuItem; rect: DOMRect; parent: HTMLButtonElement; focus: boolean } | null>(null);
  // A pending hover action: open a row's submenu, or close the open one.
  const timer = useRef<{ id: number; open: string | null } | null>(null);
  const clearTimer = () => {
    if (timer.current) window.clearTimeout(timer.current.id);
    timer.current = null;
  };
  const later = (open: string | null, run: () => void, delay: number) => {
    clearTimer();
    const id = window.setTimeout(() => { timer.current = null; run(); }, delay);
    timer.current = { id, open };
  };

  const dismiss = useCallback((restoreFocus: boolean) => {
    if (closed.current) return;
    closed.current = true;
    const target = callbacks.current.returnFocus;
    if (restoreFocus && target?.isConnected) target.focus({ preventScroll: true });
    callbacks.current.onClose();
  }, []);

  useLayoutEffect(() => {
    closed.current = false;
    setSubmenu(null);
    const first = itemsOf(root.current)[0];
    (first ?? root.current)?.focus({ preventScroll: true });
  }, [anchor.x, anchor.y, returnFocus]);

  // A submenu opened from the keyboard takes focus; one opened by hovering leaves it on its row.
  useLayoutEffect(() => {
    if (submenu?.focus) itemsOf(sub.current)[0]?.focus({ preventScroll: true });
  }, [submenu]);

  useEffect(() => clearTimer, []);

  useEffect(() => {
    const inside = (target: EventTarget | null) => target instanceof Node && !!layer.current?.contains(target);
    const onTrigger = (target: EventTarget | null) => {
      const button = callbacks.current.trigger;
      return !!button && target instanceof Node && button.contains(target);
    };
    const onPointerDown = (event: PointerEvent) => {
      if (inside(event.target)) return;
      if (event.button === 0 && onTrigger(event.target)) return;
      dismiss(false);
    };
    const onMouseDown = (event: MouseEvent) => {
      if (event.button === 0 && onTrigger(event.target)) event.preventDefault();
    };
    const onFocusIn = (event: FocusEvent) => {
      if (!inside(event.target)) dismiss(false);
    };
    // Only a scroll that moves the source closes the menu. A streaming transcript that keeps
    // following its bottom edge scrolls constantly and must not close a sidebar row's menu.
    const scroll = (event: Event) => {
      const target = event.target;
      if (inside(target)) return;
      const origin = callbacks.current.returnFocus;
      if (origin?.isConnected && target instanceof Element && !target.contains(origin)) return;
      dismiss(false);
    };
    const hide = () => dismiss(false);
    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('mousedown', onMouseDown, true);
    document.addEventListener('focusin', onFocusIn, true);
    document.addEventListener('scroll', scroll, true);
    window.addEventListener('resize', hide);
    window.addEventListener('blur', hide);
    const viewport = window.visualViewport;
    viewport?.addEventListener('resize', hide);
    viewport?.addEventListener('scroll', hide);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      document.removeEventListener('mousedown', onMouseDown, true);
      document.removeEventListener('focusin', onFocusIn, true);
      document.removeEventListener('scroll', scroll, true);
      window.removeEventListener('resize', hide);
      window.removeEventListener('blur', hide);
      viewport?.removeEventListener('resize', hide);
      viewport?.removeEventListener('scroll', hide);
    };
  }, [dismiss]);

  const openSub = (item: ContextMenuItem, element: HTMLButtonElement, focus: boolean) => {
    clearTimer();
    if (submenu?.item.id === item.id) {
      if (focus) itemsOf(sub.current)[0]?.focus({ preventScroll: true });
      return;
    }
    setSubmenu({ item, rect: element.getBoundingClientRect(), parent: element, focus });
  };

  const activate = (item: ContextMenuItem, element: HTMLButtonElement) => {
    if (closed.current) return;
    if (item.submenu) {
      openSub(item, element, true);
      return;
    }
    // Return focus before running the item, so a dialog it opens restores focus to the source.
    dismiss(true);
    item.onSelect?.();
  };

  const hover = (inSub: boolean) => (item: ContextMenuItem, element: HTMLButtonElement) => {
    if (!item.disabled && document.activeElement !== element) element.focus({ preventScroll: true });
    if (inSub) {
      clearTimer();
      return;
    }
    if (item.submenu && !item.disabled) {
      if (submenu?.item.id === item.id) clearTimer();
      else if (timer.current?.open !== item.id) later(item.id, () => openSub(item, element, false), 100);
    } else if (timer.current?.open) {
      clearTimer();
    } else if (submenu && !timer.current) {
      // A short grace period lets the pointer cross a neighbouring row on its way to the submenu.
      later(null, () => setSubmenu(null), 160);
    }
  };

  const keys = (level: 'root' | 'sub') => (event: KeyboardEvent<HTMLDivElement>) => {
    // Portal events still bubble through the owning list in React.
    event.stopPropagation();
    const key = event.key;
    if (key === 'Tab') {
      event.preventDefault();
      dismiss(true);
      return;
    }
    if (key === 'Escape' || (level === 'sub' && key === 'ArrowLeft')) {
      event.preventDefault();
      if (level === 'sub' && submenu) {
        const parent = submenu.parent;
        clearTimer();
        setSubmenu(null);
        parent.focus({ preventScroll: true });
      } else dismiss(true);
      return;
    }
    if (key === 'ContextMenu' || (event.shiftKey && key === 'F10')) {
      event.preventDefault();
      return;
    }
    if (level === 'root' && key === 'ArrowRight') {
      const element = document.activeElement;
      const id = element instanceof HTMLButtonElement && root.current?.contains(element) ? element.dataset.itemId : undefined;
      const item = id ? groups.flat().find(entry => entry.id === id && entry.submenu) : undefined;
      if (item && element instanceof HTMLButtonElement && !item.disabled) {
        event.preventDefault();
        openSub(item, element, true);
      }
      return;
    }
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(key)) return;
    event.preventDefault();
    if (level === 'root' && submenu) { clearTimer(); setSubmenu(null); }
    moveFocus(level === 'root' ? root.current : sub.current, key);
  };

  return createPortal(
    <div ref={layer} className="context-menu-layer" onClick={event => event.stopPropagation()}
      onContextMenu={event => { claimed.add(event.nativeEvent); event.preventDefault(); event.stopPropagation(); }}>
      <MenuPanel panelRef={root} placement={{ kind: 'point', x: anchor.x, y: anchor.y }} label={label}
        groups={groups} header={header} footer={footer} openSubId={submenu?.item.id ?? null}
        onKeyDown={keys('root')} onActivate={activate} onHover={hover(false)} />
      {submenu?.item.submenu ? <MenuPanel key={submenu.item.id} panelRef={sub}
        placement={{ kind: 'side', rect: submenu.rect }} label={submenu.item.label}
        groups={[submenu.item.submenu]} openSubId={null} onKeyDown={keys('sub')} onActivate={activate}
        onHover={hover(true)} onPointerEnter={clearTimer} /> : null}
    </div>,
    // A modal dialog makes everything outside it inert, so its menus live inside it.
    returnFocus?.closest('dialog[open]') ?? document.body,
  );
}
