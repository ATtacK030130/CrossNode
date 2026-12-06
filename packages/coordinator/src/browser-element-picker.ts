import { randomUUID } from 'node:crypto';
import { sanitizeBrowserDisplayUrl } from './browser-diagnostics.ts';

export interface PickedElementRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface PickedElement {
  pick_id: string;
  browser_id: string;
  page_revision: number;
  viewport_epoch: number;
  viewport: { width: number; height: number; device_scale_factor: number };
  url: string;
  pathname: string;
  page_title: string;
  tag: string;
  role?: string;
  name: string;
  selector?: string;
  rect: PickedElementRect;
  cross_origin_frame?: boolean;
  captured_at: string;
}

export interface BrowserPickerState {
  active: boolean;
  strategy?: 'overlay' | 'dom' | 'stream';
  page_revision: number;
  viewport_epoch: number;
  picked: PickedElement | null;
}

export interface RawElementDescriptor {
  tag: string;
  role?: string;
  name: string;
  selector?: string;
  rect: PickedElementRect;
  cross_origin_frame?: boolean;
}

export const PICKER_BINDING_NAME = '__crossnodePickerReport';

export const OVERLAY_HIGHLIGHT_CONFIG = {
  showInfo: true,
  showStyles: false,
  showRulers: false,
  showExtensionLines: false,
  contentColor: { r: 217, g: 93, b: 57, a: 0.22 },
  paddingColor: { r: 217, g: 93, b: 57, a: 0.1 },
  borderColor: { r: 217, g: 93, b: 57, a: 0.92 },
  marginColor: { r: 217, g: 93, b: 57, a: 0.08 },
};

/**
 * Shared self-contained DOM descriptor logic executed inside the inspected page.
 * Strictly avoids reading `.value` on form controls / password inputs or returning raw HTML.
 */
const DESCRIBE_HELPER_SOURCE = `
  function describeCrossnodeElement(el, offsetX, offsetY, crossOriginFrame) {
    if (!el || el.nodeType !== 1) return null;
    const doc = el.ownerDocument || document;
    const tag = String(el.tagName || '').toLowerCase();
    if (!tag) return null;
    const clean = (value) => String(value || '').replace(/\\s+/g, ' ').trim().slice(0, 120);
    const isSecretOrInput = (node) => {
      if (!node || node.nodeType !== 1) return false;
      const t = String(node.tagName || '').toLowerCase();
      return t === 'input' || t === 'textarea' || t === 'select' || t === 'script' || t === 'style' || t === 'noscript';
    };
    const safeVisibleText = (root, depth) => {
      if (!root || depth > 6) return '';
      if (root.nodeType === 3) return root.textContent || '';
      if (root.nodeType !== 1) return '';
      if (isSecretOrInput(root)) return '';
      if (root.getAttribute && (root.getAttribute('aria-hidden') === 'true' || root.getAttribute('data-crossnode-picker-host') === '1')) return '';
      let out = '';
      const children = root.childNodes || [];
      for (let i = 0; i < children.length && out.length < 180; i++) {
        out += ' ' + safeVisibleText(children[i], depth + 1);
      }
      return out;
    };
    const labelledBy = (node) => {
      const ids = String(node.getAttribute('aria-labelledby') || '').trim();
      if (!ids) return '';
      const parts = [];
      for (const id of ids.split(/\\s+/)) {
        const ref = doc.getElementById(id);
        if (ref) parts.push(clean(safeVisibleText(ref, 0)));
      }
      return clean(parts.join(' '));
    };
    const labelForControl = (node) => {
      const id = node.getAttribute('id');
      if (id) {
        try {
          const esc = typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(id) : id.replace(/["\\\\]/g, '\\\\$&');
          const lbl = doc.querySelector('label[for="' + esc + '"]');
          if (lbl) {
            const text = clean(safeVisibleText(lbl, 0));
            if (text) return text;
          }
        } catch {}
      }
      const parentLabel = node.closest ? node.closest('label') : null;
      if (parentLabel) {
        const text = clean(safeVisibleText(parentLabel, 0));
        if (text) return text;
      }
      return '';
    };
    const implicitRole = (node) => {
      const explicit = clean(node.getAttribute('role')).toLowerCase();
      if (explicit) return explicit;
      if (tag === 'button') return 'button';
      if (tag === 'a' && node.hasAttribute('href')) return 'link';
      if (tag === 'textarea') return 'textbox';
      if (tag === 'select') return 'combobox';
      if (tag === 'img') return 'img';
      if (tag === 'nav') return 'navigation';
      if (tag === 'dialog') return 'dialog';
      if (tag === 'form') return 'form';
      if (/^h[1-6]$/.test(tag)) return 'heading';
      if (tag === 'input') {
        const type = String(node.getAttribute('type') || 'text').toLowerCase();
        if (type === 'button' || type === 'submit' || type === 'reset') return 'button';
        if (type === 'checkbox') return 'checkbox';
        if (type === 'radio') return 'radio';
        return 'textbox';
      }
      return undefined;
    };
    const extractName = (node) => {
      const aria = clean(node.getAttribute('aria-label'));
      if (aria) return aria;
      const by = labelledBy(node);
      if (by) return by;
      if (tag === 'input' || tag === 'textarea' || tag === 'select') {
        // NEVER read node.value (may contain passwords or user secrets).
        const type = tag === 'input' ? String(node.getAttribute('type') || 'text').toLowerCase() : tag;
        if (tag === 'input' && (type === 'button' || type === 'submit' || type === 'reset')) {
          const btnAttr = clean(node.getAttribute('value'));
          if (btnAttr) return btnAttr;
        }
        const lbl = labelForControl(node);
        if (lbl) return lbl;
        if (type !== 'password') {
          const ph = clean(node.getAttribute('placeholder'));
          if (ph) return ph;
        }
        const fieldName = clean(node.getAttribute('name'));
        if (fieldName) return fieldName;
        return '';
      }
      if (tag === 'img') {
        return clean(node.getAttribute('alt') || node.getAttribute('title'));
      }
      const text = clean(safeVisibleText(node, 0));
      if (text) return text;
      return clean(node.getAttribute('title'));
    };
    const buildSelector = (node) => {
      if (crossOriginFrame || doc !== document) return undefined;
      const esc = (s) => (typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(s) : s.replace(/[^a-zA-Z0-9_-]/g, '\\\\$&'));
      const isUnique = (sel) => {
        if (!sel || sel.length > 160) return false;
        try {
          const list = doc.querySelectorAll(sel);
          return list.length === 1 && list[0] === node;
        } catch {
          return false;
        }
      };
      const rawId = node.getAttribute('id');
      if (rawId && rawId.length <= 48 && !/\\s/.test(rawId)) {
        const sel = '#' + esc(rawId);
        if (isUnique(sel)) return sel;
      }
      for (const attr of ['data-testid', 'data-test', 'data-cy', 'name']) {
        const val = node.getAttribute(attr);
        if (val && val.length <= 64 && !/["\\\\\\r\\n]/.test(val)) {
          const sel = tag + '[' + attr + '="' + val + '"]';
          if (isUnique(sel)) return sel;
        }
      }
      const parts = [];
      let cur = node;
      for (let depth = 0; cur && cur.nodeType === 1 && depth < 4; depth++) {
        const cTag = String(cur.tagName || '').toLowerCase();
        if (!cTag || cTag === 'html') break;
        const cId = cur.getAttribute('id');
        if (cId && cId.length <= 48 && !/\\s/.test(cId)) {
          parts.unshift('#' + esc(cId));
          const candidate = parts.join(' > ');
          if (isUnique(candidate)) return candidate;
          break;
        }
        let seg = cTag;
        const classes = [...(cur.classList || [])]
          .filter((cls) => cls && cls.length <= 32 && /^[a-zA-Z_-][a-zA-Z0-9_-]*$/.test(cls))
          .slice(0, 2);
        if (classes.length) seg += classes.map((cls) => '.' + esc(cls)).join('');
        const parent = cur.parentElement;
        if (parent) {
          let index = 1;
          let sameTagCount = 0;
          for (const sib of parent.children) {
            if (sib.tagName === cur.tagName) {
              sameTagCount++;
              if (sib === cur) index = sameTagCount;
            }
          }
          if (sameTagCount > 1) seg += ':nth-of-type(' + index + ')';
        }
        parts.unshift(seg);
        const candidate = parts.join(' > ');
        if (isUnique(candidate)) return candidate;
        cur = cur.parentElement;
      }
      return undefined;
    };
    const box = el.getBoundingClientRect();
    const x = Math.max(0, Math.round((box.left + offsetX) * 100) / 100);
    const y = Math.max(0, Math.round((box.top + offsetY) * 100) / 100);
    const right = Math.min(window.innerWidth || box.right + offsetX, box.right + offsetX);
    const bottom = Math.min(window.innerHeight || box.bottom + offsetY, box.bottom + offsetY);
    const width = Math.max(0, Math.round((right - x) * 100) / 100);
    const height = Math.max(0, Math.round((bottom - y) * 100) / 100);
    const role = crossOriginFrame ? 'iframe' : implicitRole(el);
    const selector = buildSelector(el);
    const vv = window.visualViewport;
    const pageX = vv && Number.isFinite(vv.pageLeft) ? vv.pageLeft : (window.scrollX || window.pageXOffset || 0);
    const pageY = vv && Number.isFinite(vv.pageTop) ? vv.pageTop : (window.scrollY || window.pageYOffset || 0);
    const inTopDocument = el.ownerDocument === document && (typeof el.getRootNode !== 'function' || el.getRootNode() === document);
    return {
      tag,
      ...(role ? { role } : {}),
      name: extractName(el),
      ...(selector ? { selector } : {}),
      rect: { x, y, width, height },
      ...(crossOriginFrame ? { cross_origin_frame: true } : {}),
      _scroll: { page_x: pageX, page_y: pageY },
      _in_top_document: inTopDocument,
    };
  }
`;

/** Used with CDP Runtime.callFunctionOn after Overlay.inspectNodeRequested + DOM.resolveNode. */
export const ELEMENT_DESCRIPTOR_CALL_FN = `function() {
  ${DESCRIBE_HELPER_SOURCE}
  let offsetX = 0;
  let offsetY = 0;
  let win = this && this.ownerDocument ? this.ownerDocument.defaultView : null;
  let guard = 0;
  while (win && win !== window && guard++ < 4) {
    try {
      const frame = win.frameElement;
      if (!frame) break;
      const r = frame.getBoundingClientRect();
      offsetX += r.left + (frame.clientLeft || 0);
      offsetY += r.top + (frame.clientTop || 0);
      win = win.parent;
    } catch {
      break;
    }
  }
  let crossOrigin = false;
  if (this && String(this.tagName || '').toLowerCase() === 'iframe') {
    try {
      void this.contentDocument;
    } catch {
      crossOrigin = true;
    }
  }
  return describeCrossnodeElement(this, offsetX, offsetY, crossOrigin);
}`;

/** Used for streamed-browser hover & select hit-testing at CSS coordinates (x, y). */
export function buildElementAtPointExpression(x: number, y: number): string {
  return `(() => {
    ${DESCRIBE_HELPER_SOURCE}
    const targetX = ${JSON.stringify(x)};
    const targetY = ${JSON.stringify(y)};
    let doc = document;
    let localX = targetX;
    let localY = targetY;
    let offsetX = 0;
    let offsetY = 0;
    let hit = null;
    let crossOrigin = false;
    for (let depth = 0; depth < 4; depth++) {
      let el = doc.elementFromPoint(localX, localY);
      if (!el) break;
      let shadowGuard = 0;
      while (el && el.shadowRoot && typeof el.shadowRoot.elementFromPoint === 'function' && shadowGuard++ < 6) {
        const inner = el.shadowRoot.elementFromPoint(localX, localY);
        if (!inner || inner === el) break;
        el = inner;
      }
      hit = el;
      if (String(el.tagName || '').toLowerCase() === 'iframe') {
        let childDoc = null;
        try {
          childDoc = el.contentDocument;
        } catch {
          crossOrigin = true;
          break;
        }
        if (!childDoc) {
          crossOrigin = true;
          break;
        }
        const frameRect = el.getBoundingClientRect();
        const borderLeft = el.clientLeft || 0;
        const borderTop = el.clientTop || 0;
        offsetX += frameRect.left + borderLeft;
        offsetY += frameRect.top + borderTop;
        localX -= frameRect.left + borderLeft;
        localY -= frameRect.top + borderTop;
        doc = childDoc;
        continue;
      }
      break;
    }
    return hit ? describeCrossnodeElement(hit, offsetX, offsetY, crossOrigin) : null;
  })()`;
}

/**
 * Fallback isolated Shadow-DOM capture-shield element picker for native WebViews when
 * CDP Overlay.setInspectMode is unavailable or rejected. Uses an input-owning transparent
 * full-viewport capture shield so the entire gesture (press -> arbitrary hold -> release -> click)
 * across top-level DOM, same-origin iframes, and cross-origin iframes is consumed without ever
 * triggering underlying buttons or form submissions.
 */
export const INSTALL_DOM_PICKER_SCRIPT = `(() => {
  ${DESCRIBE_HELPER_SOURCE}
  if (typeof window.__crossnodePickerCleanup === 'function') {
    try { window.__crossnodePickerCleanup(); } catch {}
  }
  const host = document.createElement('div');
  host.setAttribute('data-crossnode-picker-host', '1');
  host.style.cssText = 'position:fixed;inset:0;z-index:2147483647;pointer-events:auto !important;cursor:crosshair !important;user-select:none !important;margin:0;padding:0;background:transparent !important;';
  const shadow = host.attachShadow({ mode: 'closed' });
  const box = document.createElement('div');
  box.style.cssText = 'position:fixed;display:none;box-sizing:border-box;border:2px solid #d95d39;background:rgba(217,93,57,0.16);border-radius:3px;pointer-events:none;transition:all 40ms ease-out;';
  const badge = document.createElement('div');
  badge.style.cssText = 'position:fixed;display:none;max-width:280px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;padding:2px 6px;border-radius:4px;background:#1f1c1a;color:#fff;font:11px/1.4 ui-monospace,Consolas,monospace;pointer-events:none;';
  shadow.appendChild(box);
  shadow.appendChild(badge);
  (document.documentElement || document.body).appendChild(host);

  const report = (payload) => {
    try {
      if (typeof window.${PICKER_BINDING_NAME} === 'function') {
        window.${PICKER_BINDING_NAME}(JSON.stringify(payload));
      }
    } catch {}
  };

  let state = 'hovering';
  let activePointerId = null;
  let pendingDesc = null;
  let finishTimer = null;
  const childWindows = [];

  const hitAt = (clientX, clientY) => {
    const restoreShield = state !== 'closed';
    host.style.setProperty('pointer-events', 'none', 'important');
    try {
      let doc = document;
      let localX = clientX;
      let localY = clientY;
      let offsetX = 0;
      let offsetY = 0;
      let hit = null;
      let crossOrigin = false;
      for (let depth = 0; depth < 4; depth++) {
        let el = doc.elementFromPoint(localX, localY);
        if (!el || el === host) break;
        let shadowGuard = 0;
        while (el && el.shadowRoot && typeof el.shadowRoot.elementFromPoint === 'function' && shadowGuard++ < 6) {
          const inner = el.shadowRoot.elementFromPoint(localX, localY);
          if (!inner || inner === el) break;
          el = inner;
        }
        hit = el;
        if (String(el.tagName || '').toLowerCase() === 'iframe') {
          let childDoc = null;
          try { childDoc = el.contentDocument; } catch { crossOrigin = true; break; }
          if (!childDoc) { crossOrigin = true; break; }
          const r = el.getBoundingClientRect();
          const borderLeft = el.clientLeft || 0;
          const borderTop = el.clientTop || 0;
          offsetX += r.left + borderLeft;
          offsetY += r.top + borderTop;
          localX -= r.left + borderLeft;
          localY -= r.top + borderTop;
          doc = childDoc;
          continue;
        }
        break;
      }
      return hit ? describeCrossnodeElement(hit, offsetX, offsetY, crossOrigin) : null;
    } finally {
      if (restoreShield && state !== 'closed') {
        host.style.setProperty('pointer-events', 'auto', 'important');
      }
    }
  };
  const renderBox = (desc) => {
    if (!desc || desc.rect.width <= 0 || desc.rect.height <= 0) {
      box.style.display = 'none';
      badge.style.display = 'none';
      return;
    }
    box.style.display = 'block';
    box.style.left = desc.rect.x + 'px';
    box.style.top = desc.rect.y + 'px';
    box.style.width = desc.rect.width + 'px';
    box.style.height = desc.rect.height + 'px';
    const label = desc.tag + (desc.name ? ' 「' + desc.name.slice(0, 32) + '」' : '');
    badge.textContent = label;
    badge.style.display = 'block';
    badge.style.left = Math.max(4, Math.min(window.innerWidth - 180, desc.rect.x)) + 'px';
    badge.style.top = (desc.rect.y > 26 ? desc.rect.y - 24 : Math.min(window.innerHeight - 24, desc.rect.y + desc.rect.height + 4)) + 'px';
  };

  const cleanup = () => {
    if (state === 'closed') return;
    state = 'closed';
    if (finishTimer !== null) {
      clearTimeout(finishTimer);
      finishTimer = null;
    }
    if (activePointerId !== null) {
      try { host.releasePointerCapture && host.releasePointerCapture(activePointerId); } catch {}
      activePointerId = null;
    }
    window.removeEventListener('pointermove', onMove, true);
    window.removeEventListener('pointerdown', onPointerDown, true);
    window.removeEventListener('pointerup', onPointerUp, true);
    window.removeEventListener('pointercancel', onPointerCancel, true);
    window.removeEventListener('mousedown', onMouseDown, true);
    window.removeEventListener('mouseup', onMouseUp, true);
    window.removeEventListener('click', onClick, true);
    window.removeEventListener('dblclick', blockEvent, true);
    window.removeEventListener('auxclick', blockEvent, true);
    window.removeEventListener('contextmenu', blockEvent, true);
    window.removeEventListener('submit', blockEvent, true);
    window.removeEventListener('keydown', onKeyDown, true);
    for (const cw of childWindows) {
      try { cw.removeEventListener('keydown', onKeyDown, true); } catch {}
    }
    childWindows.length = 0;
    host.remove();
    delete window.__crossnodePickerCleanup;
  };
  const blockEvent = (e) => {
    e.preventDefault();
    e.stopImmediatePropagation();
  };
  const onMove = (e) => {
    e.preventDefault();
    e.stopImmediatePropagation();
    if (state !== 'hovering' && state !== 'pressed') return;
    const desc = hitAt(e.clientX, e.clientY);
    if (state === 'pressed' && desc) pendingDesc = desc;
    renderBox(desc);
  };
  const beginPress = (clientX, clientY, pointerId) => {
    state = 'pressed';
    activePointerId = typeof pointerId === 'number' ? pointerId : null;
    if (activePointerId !== null) {
      try { host.setPointerCapture && host.setPointerCapture(activePointerId); } catch {}
    }
    pendingDesc = hitAt(clientX, clientY);
    renderBox(pendingDesc);
  };
  const finishSelection = (clientX, clientY) => {
    if (state !== 'pressed') return;
    if (activePointerId !== null) {
      try { host.releasePointerCapture && host.releasePointerCapture(activePointerId); } catch {}
      activePointerId = null;
    }
    const desc = hitAt(clientX, clientY) || pendingDesc;
    pendingDesc = null;
    state = 'finishing';
    box.style.display = 'none';
    badge.style.display = 'none';
    host.style.setProperty('cursor', 'default', 'important');
    if (desc) report({ kind: 'picked', element: desc });
    else report({ kind: 'canceled' });
    // Post-release safety net: if the browser synthesizes a trailing click (normal mouse/touch),
    // onClick consumes it and cleans up synchronously; otherwise this next-macrotask cleanup runs
    // after mouseup/pointerup finishes without using any press-time timeout.
    finishTimer = setTimeout(cleanup, 0);
  };
  const onPointerDown = (e) => {
    e.preventDefault();
    e.stopImmediatePropagation();
    if (state !== 'hovering') return;
    if (e.button !== 0) return;
    beginPress(e.clientX, e.clientY, e.pointerId);
  };
  const onMouseDown = (e) => {
    e.preventDefault();
    e.stopImmediatePropagation();
    if (state !== 'hovering') return;
    if (e.button !== 0) return;
    beginPress(e.clientX, e.clientY, null);
  };
  const onPointerUp = (e) => {
    e.preventDefault();
    e.stopImmediatePropagation();
    if (state !== 'pressed') return;
    if (activePointerId !== null && typeof e.pointerId === 'number' && e.pointerId !== activePointerId) return;
    finishSelection(e.clientX, e.clientY);
  };
  const onMouseUp = (e) => {
    e.preventDefault();
    e.stopImmediatePropagation();
    if (state !== 'pressed') return;
    finishSelection(e.clientX, e.clientY);
  };
  const onClick = (e) => {
    e.preventDefault();
    e.stopImmediatePropagation();
    if (state === 'finishing') {
      cleanup();
    }
  };
  const onPointerCancel = (e) => {
    e.preventDefault();
    e.stopImmediatePropagation();
    if (state === 'pressed') {
      cleanup();
      report({ kind: 'canceled' });
    }
  };
  const onKeyDown = (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopImmediatePropagation();
      cleanup();
      report({ kind: 'canceled' });
    }
  };
  const attachChildEscape = (doc, depth) => {
    if (!doc || depth > 4) return;
    const frames = doc.querySelectorAll ? doc.querySelectorAll('iframe') : [];
    for (const frame of frames) {
      try {
        const cw = frame.contentWindow;
        const cd = frame.contentDocument;
        if (cw && cd) {
          cw.addEventListener('keydown', onKeyDown, true);
          childWindows.push(cw);
          attachChildEscape(cd, depth + 1);
        }
      } catch {}
    }
  };
  attachChildEscape(document, 0);
  window.__crossnodePickerCleanup = cleanup;
  window.addEventListener('pointermove', onMove, true);
  window.addEventListener('pointerdown', onPointerDown, true);
  window.addEventListener('pointerup', onPointerUp, true);
  window.addEventListener('pointercancel', onPointerCancel, true);
  window.addEventListener('mousedown', onMouseDown, true);
  window.addEventListener('mouseup', onMouseUp, true);
  window.addEventListener('click', onClick, true);
  window.addEventListener('dblclick', blockEvent, true);
  window.addEventListener('auxclick', blockEvent, true);
  window.addEventListener('contextmenu', blockEvent, true);
  window.addEventListener('submit', blockEvent, true);
  window.addEventListener('keydown', onKeyDown, true);
  return true;
})()`;

export const REMOVE_DOM_PICKER_SCRIPT = `(() => {
  if (typeof window.__crossnodePickerCleanup === 'function') {
    try { window.__crossnodePickerCleanup(); } catch {}
  }
  for (const el of document.querySelectorAll('[data-crossnode-picker-host="1"]')) el.remove();
  return true;
})()`;

export function sanitizeRawElementDescriptor(
  raw: unknown,
  meta: {
    browser_id: string;
    page_revision: number;
    viewport_epoch: number;
    viewport: { width: number; height: number; device_scale_factor: number };
    display_url: string;
    page_title: string;
  },
): PickedElement | null {
  if (!raw || typeof raw !== 'object') return null;
  const item = raw as Record<string, unknown>;
  const tag = typeof item.tag === 'string' ? item.tag.trim().toLowerCase().slice(0, 40) : '';
  if (!tag) return null;
  const rectRaw = item.rect && typeof item.rect === 'object' ? (item.rect as Record<string, unknown>) : null;
  const x = Number(rectRaw?.x ?? 0);
  const y = Number(rectRaw?.y ?? 0);
  const width = Number(rectRaw?.width ?? 0);
  const height = Number(rectRaw?.height ?? 0);
  if (![x, y, width, height].every(Number.isFinite)) return null;

  const cleanUrl = sanitizeBrowserDisplayUrl(meta.display_url) ?? '';
  let pathname = '/';
  if (cleanUrl) {
    try {
      pathname = new URL(cleanUrl).pathname || '/';
    } catch {
      pathname = '/';
    }
  }
  const role = typeof item.role === 'string' && item.role.trim() ? item.role.trim().toLowerCase().slice(0, 40) : undefined;
  const name = typeof item.name === 'string' ? item.name.replace(/\s+/g, ' ').trim().slice(0, 120) : '';
  const selector =
    typeof item.selector === 'string' && item.selector.trim() && item.selector.length <= 160
      ? item.selector.trim()
      : undefined;
  const crossOrigin = Boolean(item.cross_origin_frame);

  return {
    pick_id: 'pick_' + randomUUID().replaceAll('-', '').slice(0, 16),
    browser_id: meta.browser_id,
    page_revision: meta.page_revision,
    viewport_epoch: meta.viewport_epoch,
    viewport: {
      width: meta.viewport.width,
      height: meta.viewport.height,
      device_scale_factor: meta.viewport.device_scale_factor,
    },
    url: cleanUrl,
    pathname,
    page_title: meta.page_title.slice(0, 160),
    tag,
    ...(role ? { role } : {}),
    name,
    ...(selector && !crossOrigin ? { selector } : {}),
    rect: {
      x: Math.max(0, Math.min(meta.viewport.width, x)),
      y: Math.max(0, Math.min(meta.viewport.height, y)),
      width: Math.max(0, Math.min(meta.viewport.width, width)),
      height: Math.max(0, Math.min(meta.viewport.height, height)),
    },
    ...(crossOrigin ? { cross_origin_frame: true } : {}),
    captured_at: new Date().toISOString(),
  };
}

export interface RawPickBaseline {
  pageX?: number;
  pageY?: number;
  inTopDocument: boolean;
}

export function extractRawPickBaseline(raw: unknown): RawPickBaseline {
  if (!raw || typeof raw !== 'object') return { inTopDocument: false };
  const item = raw as Record<string, unknown>;
  const scroll = item._scroll && typeof item._scroll === 'object' ? (item._scroll as Record<string, unknown>) : null;
  const pageX = Number(scroll?.page_x);
  const pageY = Number(scroll?.page_y);
  return {
    ...(Number.isFinite(pageX) ? { pageX } : {}),
    ...(Number.isFinite(pageY) ? { pageY } : {}),
    inTopDocument: item._in_top_document === true,
  };
}

/**
 * Expands an element bounding box by `padding` CSS pixels for visual context and clamps it
 * cleanly within the current CSS viewport. Returns null if the rect has no visible area.
 */
export function computeClippedElementRect(
  rect: PickedElementRect,
  viewportWidth: number,
  viewportHeight: number,
  padding = 16,
): PickedElementRect | null {
  if (![rect.x, rect.y, rect.width, rect.height, viewportWidth, viewportHeight].every(Number.isFinite)) {
    return null;
  }
  if (viewportWidth < 8 || viewportHeight < 8 || rect.width <= 0 || rect.height <= 0) return null;
  const x1 = Math.max(0, Math.floor(rect.x - padding));
  const y1 = Math.max(0, Math.floor(rect.y - padding));
  const x2 = Math.min(Math.floor(viewportWidth), Math.ceil(rect.x + rect.width + padding));
  const y2 = Math.min(Math.floor(viewportHeight), Math.ceil(rect.y + rect.height + padding));
  const width = x2 - x1;
  const height = y2 - y1;
  if (width < 4 || height < 4) return null;
  return { x: x1, y: y1, width, height };
}

/**
 * Translates a CSS-viewport-relative clipped element rect into document-space CSS coordinates
 * for CDP `Page.captureScreenshot.clip` using `cssVisualViewport` page offsets (never multiplied by DPR).
 */
export function toDocumentScreenshotClip(
  viewportClip: PickedElementRect,
  pageX: number,
  pageY: number,
): PickedElementRect {
  const offsetX = Number.isFinite(pageX) && pageX > 0 ? pageX : 0;
  const offsetY = Number.isFinite(pageY) && pageY > 0 ? pageY : 0;
  return {
    x: Math.round((offsetX + viewportClip.x) * 100) / 100,
    y: Math.round((offsetY + viewportClip.y) * 100) / 100,
    width: viewportClip.width,
    height: viewportClip.height,
  };
}
