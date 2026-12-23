import { t as tr } from './lib-i18n.ts';
import type { TaskBrowserBase } from './ui-browser-live.tsx';

export type NativeBrowserRect = { x: number; y: number; width: number; height: number };
export type NativeBrowserScope = TaskBrowserBase & { mount_id: string; browser_id: string };
export type NativeBrowserAttachment = { attachment_epoch: number; visible: boolean; browser_id: string; sequence: number };
export type NativeBrowserLease = { mount_id: string; attachment_epoch: number; sequence: number };
export type NativeBrowserBridge = {
  setBrowserView(input: NativeBrowserScope & { sequence: number; rect: NativeBrowserRect; device_pixel_ratio: number; visible: boolean }): Promise<NativeBrowserAttachment>;
  releaseBrowserView(input: NativeBrowserLease): Promise<unknown>;
  focusBrowserView(input: NativeBrowserLease): Promise<unknown>;
};

export function nativeBrowserBridge(): NativeBrowserBridge | null {
  const bridge = (window as Window & { crossnodeDesktop?: Partial<NativeBrowserBridge> }).crossnodeDesktop;
  return typeof bridge?.setBrowserView === 'function' && typeof bridge.releaseBrowserView === 'function'
    && typeof bridge.focusBrowserView === 'function' ? bridge as NativeBrowserBridge : null;
}

export function nativeBrowserRect(rect: { left: number; top: number; width: number; height: number }, width: number, height: number) {
  const x = Math.max(0, rect.left), y = Math.max(0, rect.top);
  const right = Math.min(width, rect.left + rect.width), bottom = Math.min(height, rect.top + rect.height);
  if (![x, y, right, bottom].every(Number.isFinite) || right <= x || bottom <= y) return null;
  return { x, y, width: right - x, height: bottom - y };
}

export function browserRectsOverlap(a: NativeBrowserRect, b: NativeBrowserRect) {
  return a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
}

const overlaySelector='dialog, [aria-modal="true"], [role="menu"], [role="dialog"], [role="listbox"], [popover]';
const overlayRole=(value:string|null)=>value==='menu'||value==='dialog'||value==='listbox';
export function nativeBrowserLayoutTarget(surface:HTMLElement,target:EventTarget|null):boolean {
  return target instanceof Element&&(target===surface||target.contains(surface)||!!target.closest(overlaySelector)||!!target.querySelector(overlaySelector));
}
/** Observe portal/overlay lifecycle without measuring the browser for every
 * chat token, animation class or unrelated leaf update in the Owner document. */
export function nativeBrowserMutationRelevant(surface:HTMLElement,records:MutationRecord[]):boolean {
  const overlay=(node:Node)=>node instanceof Element&&(node.matches(overlaySelector)||!!node.querySelector(overlaySelector));
  for(const record of records){
    const target=record.target;
    if(target instanceof Element){
      if(target===surface||target.contains(surface)||target.closest(overlaySelector))return true;
      if(record.type==='attributes'){
        if(record.attributeName==='aria-modal'||record.attributeName==='popover'||record.attributeName==='open'||
          record.attributeName==='role'&&overlayRole(record.oldValue)||overlay(target))return true;
      }
    }
    if(record.type==='childList'&&[...record.addedNodes,...record.removedNodes].some(overlay))return true;
  }
  return false;
}

/** Older desktop builds omit reason but emit this same attachment receipt.
 * It describes geometry, not a navigation/focus/permission state change. */
export function nativeBrowserGeometryEvent(detail:Record<string,unknown>):boolean {
  if(detail.reason==='geometry')return true;
  return detail.reason===undefined&&Number.isFinite(detail.attachment_epoch)&&Number.isFinite(detail.sequence)&&
    typeof detail.visible==='boolean'&& !['url','page_revision','control_epoch','native_focused'].some(key=>key in detail);
}

/** Child WebViews sit above HTML. Hide them while the Owner's modal or overlapping menu is open. */
export function nativeBrowserOccluded(surface: HTMLElement, rect: NativeBrowserRect): boolean {
  const visible = (element: Element) => {
    const box = element.getBoundingClientRect();
    if(box.width<=0||box.height<=0||element.getAttribute('aria-hidden')==='true')return null;
    const style=getComputedStyle(element);
    return style.display !== 'none'&&style.visibility !== 'hidden'&&style.opacity !== '0'?box:null;
  };
  if ([...document.querySelectorAll('dialog[open], [aria-modal="true"]')].some(visible)) return true;
  for (const element of document.querySelectorAll('[role="menu"], [role="dialog"], [role="listbox"], [popover]')) {
    if (element === surface || element.contains(surface) || surface.contains(element)) continue;
    const box=visible(element);if(!box)continue;
    if (browserRectsOverlap(rect, { x: box.left, y: box.top, width: box.width, height: box.height })) return true;
  }
  return false;
}

const geometryProperties = ['transform', 'translate', 'scale', 'left', 'right', 'top', 'bottom', 'width', 'height'];
/** A panel sliding into place reports positions it only passes through. The native page waits for the
 * final one instead of being stranded, and re-laid out, half-way. Endless animations never settle. */
export function nativeBrowserMoving(surface: HTMLElement): boolean {
  for (let el: HTMLElement | null = surface; el; el = el.parentElement) {
    for (const animation of el.getAnimations()) {
      if (animation.playState !== 'running' || !(animation.effect instanceof KeyframeEffect)
        || animation.effect.getComputedTiming().endTime === Infinity) continue;
      if (animation.effect.getKeyframes().some((frame) => geometryProperties.some((name) => name in frame))) return true;
    }
  }
  return false;
}

/** Each React mount owns a display attachment, never the underlying browser Page. */
export function createNativeBrowserDriver(bridge: NativeBrowserBridge, scope: NativeBrowserScope,
  onState: (state: NativeBrowserAttachment) => void, onError: (error: unknown) => void) {
  let sequence = 0, closed = false;
  let attachment: NativeBrowserAttachment | null = null;
  let pending: { sequence: number; rect: NativeBrowserRect; device_pixel_ratio: number; visible: boolean } | null = null;
  let working: Promise<void> | null = null;
  let disposing: Promise<void> | null = null;
  let signature = '';
  const release = async () => {
    if (!attachment) return;
    const previous = attachment;
    attachment = null;
    await bridge.releaseBrowserView({ mount_id: scope.mount_id, attachment_epoch: previous.attachment_epoch, sequence: ++sequence });
  };
  const pump = () => {
    if (working || closed) return;
    working = (async () => {
      while (pending && !closed) {
        const next = pending;
        pending = null;
        const state = await bridge.setBrowserView({ ...scope, ...next });
        if (state.browser_id !== scope.browser_id || !Number.isFinite(state.attachment_epoch)
          || !Number.isFinite(state.sequence)) throw new Error(tr("浏览器窗口返回了无效状态", "The browser window returned an invalid state"));
        attachment = state;
        if (!closed) onState(state);
      }
    })().catch((error) => {
      if (!closed) { closed = true; pending = null; onError(error); }
    }).finally(async () => {
      working = null;
      if (closed) await release().catch(() => {});
      else if (pending) pump();
    });
  };
  return {
    update(rect: NativeBrowserRect, visible: boolean, displayScale = 1) {
      if (closed) return;
      const nextSignature = JSON.stringify({ rect, visible, displayScale });
      if (nextSignature === signature) return;
      signature = nextSignature;
      pending = { sequence: ++sequence, rect, device_pixel_ratio: displayScale, visible };
      pump();
    },
    async focus() {
      while (working) await working;
      if (closed || !attachment?.visible) return;
      await bridge.focusBrowserView({ mount_id: scope.mount_id, attachment_epoch: attachment.attachment_epoch, sequence: ++sequence });
    },
    dispose() {
      if (disposing) return disposing;
      closed = true; pending = null;
      disposing = (async () => { await working; await release().catch(() => {}); })();
      return disposing;
    },
  };
}
