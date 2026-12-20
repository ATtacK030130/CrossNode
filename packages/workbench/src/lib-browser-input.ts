import { t as tr, useLocale } from './lib-i18n.ts';
export interface BrowserImageGeometry {
  width: number;
  height: number;
  viewport_width: number;
  viewport_height: number;
}

export function browserSearchUrl(query: string): string {
  return `https://www.bing.com/search?${new URLSearchParams({ q: query.trim() })}`;
}

export function browserAddress(value: string, currentUrl?: string): string {
  return resolveBrowserAddress(value, currentUrl).url;
}

export function resolveBrowserAddress(value: string, currentUrl?: string): { url: string; search: boolean } {
  const text = value.trim();
  if (!text) throw new Error(tr("请输入网址", "Enter a URL"));
  const relative = /^[/?#]/.test(text) && !text.startsWith('//');
  if (relative && !currentUrl) throw new Error(tr("请输入完整网址", "Enter a complete URL"));
  // Decide before parsing: an invalid address (especially one with credentials) is never a search fallback.
  const authority = text.split(/[/?#\\]/, 1)[0].replace(/[\t\r\n]/g, '');
  const hasScheme = /^[a-z][a-z0-9+.-]*:/i.test(authority);
  const address = text.startsWith('//') ? text.slice(2) : text;
  const local = /^(?:localhost|127(?:\.\d{1,3}){3}|0\.0\.0\.0|\[::1\]|\[::\])(?::\d+)?(?:[/?#]|$)/i.test(address);
  // @scope/package and words followed by @mentions are queries. Never turn
  // userinfo@host (including a pasted password with spaces) into a query.
  const at = authority.lastIndexOf('@');
  const userinfo = authority.slice(0, at);
  const host = authority.slice(at + 1);
  const credentials = at > 0 && (!/\s/.test(userinfo) || userinfo.includes(':')
    || /^(?:localhost$|\[)|[.:。．｡]/i.test(host));
  const looksLikeAddress = !authority || hasScheme || local || credentials
    || (!authority.startsWith('@') && !/\s/.test(authority) && /[.:。．｡]/.test(authority));
  let url: URL;
  try {
    if (!looksLikeAddress) url = new URL(browserSearchUrl(text));
    else if (relative && currentUrl) url = new URL(text, currentUrl);
    else url = new URL(/^https?:\/\//i.test(text) ? text : (local ? 'http://' : 'https://') + address);
  } catch { throw new Error(tr("请输入有效的网址", "Enter a valid URL")); }
  if (!['http:', 'https:'].includes(url.protocol) || !url.hostname || url.username || url.password
    || (hasScheme && !/^https?:/i.test(text) && !/^[^/:]+:\d+(?:[/?#]|$)/.test(text)))
    throw new Error(tr("请输入 HTTP 或 HTTPS 网址", "Enter an HTTP or HTTPS URL"));
  if (url.href.length > 2000) throw new Error(tr("网址过长", "URL is too long"));
  return { url: url.href, search: !looksLikeAddress };
}

/** Map the painted image, including contain-letterboxing, to the page's CSS viewport. */
export function browserPoint(
  clientX: number,
  clientY: number,
  rect: { left: number; top: number; width: number; height: number },
  frame: BrowserImageGeometry,
  clamp = false,
): { x: number; y: number } | null {
  if (![clientX, clientY, rect.left, rect.top, rect.width, rect.height, frame.width,
    frame.height, frame.viewport_width, frame.viewport_height].every(Number.isFinite)
    || rect.width <= 0 || rect.height <= 0 || frame.width <= 0 || frame.height <= 0
    || frame.viewport_width <= 0 || frame.viewport_height <= 0) return null;
  const scale = Math.min(rect.width / frame.width, rect.height / frame.height);
  const width = frame.width * scale;
  const height = frame.height * scale;
  const localX = clientX - rect.left - (rect.width - width) / 2;
  const localY = clientY - rect.top - (rect.height - height) / 2;
  if (!clamp && (localX < 0 || localY < 0 || localX >= width || localY >= height)) return null;
  return {
    x: Math.min(frame.viewport_width - 0.001, Math.max(0, localX / width * frame.viewport_width)),
    y: Math.min(frame.viewport_height - 0.001, Math.max(0, localY / height * frame.viewport_height)),
  };
}

/** Inverse of browserPoint: maps a CSS-viewport element box onto the contain-letterboxed canvas. */
export function browserRectToCanvas(
  cssRect: { x: number; y: number; width: number; height: number },
  container: { width: number; height: number },
  frame: BrowserImageGeometry,
): { left: number; top: number; width: number; height: number } | null {
  if (
    ![
      cssRect.x,
      cssRect.y,
      cssRect.width,
      cssRect.height,
      container.width,
      container.height,
      frame.width,
      frame.height,
      frame.viewport_width,
      frame.viewport_height,
    ].every(Number.isFinite) ||
    container.width <= 0 ||
    container.height <= 0 ||
    frame.width <= 0 ||
    frame.height <= 0 ||
    frame.viewport_width <= 0 ||
    frame.viewport_height <= 0 ||
    cssRect.width <= 0 ||
    cssRect.height <= 0
  ) {
    return null;
  }
  const scale = Math.min(container.width / frame.width, container.height / frame.height);
  const paintedWidth = frame.width * scale;
  const paintedHeight = frame.height * scale;
  const offsetX = (container.width - paintedWidth) / 2;
  const offsetY = (container.height - paintedHeight) / 2;
  return {
    left: offsetX + (cssRect.x / frame.viewport_width) * paintedWidth,
    top: offsetY + (cssRect.y / frame.viewport_height) * paintedHeight,
    width: (cssRect.width / frame.viewport_width) * paintedWidth,
    height: (cssRect.height / frame.viewport_height) * paintedHeight,
  };
}

export function browserButton(button: number): 'left' | 'middle' | 'right' | null {
  return button === 0 ? 'left' : button === 1 ? 'middle' : button === 2 ? 'right' : null;
}

/** Physical codes keep modified printable keys paired across keydown/keyup. */
export function browserKey(key: string, code: string): string | null {
  if (/^(Key[A-Z]|Digit[0-9]|Numpad[0-9])$/.test(code)) return code;
  const named = new Set([
    'Alt', 'Control', 'Meta', 'Shift', 'Enter', 'Tab', 'Backspace', 'Delete', 'Escape',
    'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown',
    'CapsLock', 'NumLock', 'Insert', 'Pause', 'ScrollLock', 'ContextMenu',
  ]);
  if (named.has(key) || /^F([1-9]|1[0-2])$/.test(key)) return key;
  const punctuation: Record<string, string> = {
    Space: 'Space', Minus: 'Minus', Equal: 'Equal', BracketLeft: 'BracketLeft',
    BracketRight: 'BracketRight', Backslash: 'Backslash', Semicolon: 'Semicolon',
    Quote: 'Quote', Backquote: 'Backquote', Comma: 'Comma', Period: 'Period', Slash: 'Slash',
  };
  return punctuation[code] ?? null;
}

function clampWheelDelta(delta: number): number {
  return Math.max(-1600, Math.min(1600, Number.isFinite(delta) ? delta : 0));
}

/** WheelEvent can use pixels, lines, or pages; the backend accepts bounded CSS pixels. */
export function browserWheel(delta: number, mode: number, viewport: number) {
  const pixels = delta * (mode === 1 ? 16 : mode === 2 ? viewport : 1);
  return clampWheelDelta(pixels);
}

export type BrowserInput =
  | { type: 'move' | 'down' | 'up'; x: number; y: number; button?: 'left' | 'middle' | 'right' }
  | { type: 'wheel'; x: number; y: number; delta_x: number; delta_y: number }
  | { type: 'key_down' | 'key_up'; key: string }
  | { type: 'text'; text: string }
  | { type: 'copy' | 'cut' }
  | { type: 'release' }
  | { type: 'history'; direction: 'back' | 'forward' | 'reload' }
  | { type: 'resize'; width: number; height: number }
  | { type: 'navigate'; url: string };

/** Coalesce adjacent pointer moves and wheel scrolls. Never drop or reorder clicks, text, or key transitions. */
export interface CapturedBrowserInput {
  input: BrowserInput;
  control_epoch: number;
  viewport_epoch: number;
  page_revision?: number;
}
export function appendBrowserInput(queue: CapturedBrowserInput[], entry: CapturedBrowserInput) {
  const previous = queue.at(-1);
  if (entry.input.type === 'move' && previous?.input.type === 'move'
    && previous.control_epoch === entry.control_epoch && previous.viewport_epoch === entry.viewport_epoch) {
    queue[queue.length - 1] = entry;
  } else if (entry.input.type === 'wheel' && previous?.input.type === 'wheel'
    && previous.control_epoch === entry.control_epoch && previous.viewport_epoch === entry.viewport_epoch) {
    queue[queue.length - 1] = {
      ...entry,
      input: {
        type: 'wheel',
        x: entry.input.x,
        y: entry.input.y,
        delta_x: clampWheelDelta(previous.input.delta_x + entry.input.delta_x),
        delta_y: clampWheelDelta(previous.input.delta_y + entry.input.delta_y),
      },
    };
  } else {
    queue.push(entry);
  }
}
