import { HOST_METHODS } from '../shared/contracts.mjs';
import { imageError as failure } from '../shared/image-errors.mjs';

// Never set a file path, a page-provided URL or original bytes as img.src.
// The host checks paths, formats and budgets again on every request.
const GRID = 'cn-art-gallery';
const TAKEN = 'data-cn-art-gallery-covered';
const ROOT = [
  '.turn-timeline .timeline-message[data-final="1"] .assistant-output-part',
  'article.msg-agent .assistant-output-replies .assistant-output-part',
  'article.msg-agent .msg-body-wrap',
].join(',');
const EXCLUDED = [
  'pre', 'code', 'kbd', 'samp', 'script', 'style', 'textarea', 'svg', '.md-code', '.md-pre',
  '[data-inline-code]', '.msg-user', '.turn-work', '.turn-steps', '.assistant-process',
  '.assistant-process-list', '[data-progress="1"]', '.timeline-message:not([data-final="1"])',
  '.question-card', '.question-entry', '.user-question-entry', '.user-question-card',
  '.elicitation-entry', '.elicitation-card', '[data-question-id]', '[data-question-card]',
  '[data-async-question]', '[data-elicitation-id]', '.cn-art-bubble-slot', '.cn-art-bubble-deck',
  '.cn-art-convert-bar', '.' + GRID,
].join(',');

function localPath(input) {
  let value = String(input || '').trim();
  if (!value || value.length > 2048) return null;
  // Resolve only hostless file URLs. Never strip an authority or normalize
  // away '..' before the host has had a chance to reject the original path.
  if (/^file:\/\/\/(?!\/)/i.test(value)) value = value.slice(7).replace(/^\/(?=[a-z]:\/)/i, '');
  try { value = decodeURIComponent(value); } catch { return null; }
  if (!/\.(?:png|jpe?g|gif|webp)$/i.test(value) ||
      /[\x00-\x1f<>"|?*#]|^[\\/]{2}|(?:^|[\\/])\.\.(?:[\\/]|$)/.test(value) ||
      value.replace(/^[a-z]:[\\/]/i, '').includes(':')) return null;
  return value;
}

function ref(input, caption) {
  const path = localPath(input);
  return path ? { path, caption: String(caption || '').trim().slice(0, 256) } : null;
}

// Consume whole tokens, including rejected URLs, so their last component is
// never retried as a bare filename. Handle literal Markdown in plain replies.
function parseText(text, add, boundary) {
  if (!/\.(?:png|jpe?g|gif|webp)/i.test(text)) {
    if (text.trim()) boundary();
    return;
  }
  let fence = '', inline = '';
  for (const line of text.split(/\r?\n/)) {
    const marker = /^\s*(`{3,}|~{3,})/.exec(line)?.[1];
    if (fence) {
      if (marker?.startsWith(fence) && marker === line.trim()) fence = '';
      continue;
    }
    if (marker && !inline) { fence = marker; boundary(); continue; }
    if (/^(?: {4}|\t)/.test(line)) { boundary(); continue; }
    const tokens = /`+|!?\[([^\]\n]{0,512})\]\((<[^>\n]{1,2048}>|[^()\n]{1,2048})\)|"([^"\n]{1,2048})"|'([^'\n]{1,2048})'|[^\s`"'<>\[\]()，。；！？、：“”‘’（）,;]+/g;
    for (const m of line.matchAll(tokens)) {
      if (m[0][0] === '`') {
        if (!inline) inline = m[0];
        else if (inline === m[0]) inline = '';
        boundary();
        continue;
      }
      if (inline) continue;
      const destination = m[2]?.trim().replace(/\s+["'][^"']*["']$/, '').replace(/^<(.+)>$/, '$1');
      const item = ref(destination ?? m[3] ?? m[4] ?? m[0].replace(/\.$/, ''), m[1]);
      if (item) add(item);
      else boundary();
    }
  }
}

export function parseImageReferences(text) {
  const refs = [];
  if (typeof text === 'string' && text.length <= 2 * 1024 * 1024) {
    parseText(text, item => refs.push(item), () => {});
  }
  return refs;
}

function collect(turn) {
  const items = [];
  if (turn.matches?.('.is-streaming,[data-streaming="true"]') ||
      turn.querySelector?.('.is-streaming,[data-streaming="true"],.turn-timeline[data-live="1"],[data-output-status="streaming"]')) return items;
  let group = 0;
  const boundary = () => { group++; };
  function walk(node, anchor) {
    const add = (item, native = null) => {
      if (item) items.push({ ...item, anchor, native, group });
      else boundary();
    };
    if (node.nodeType === 3) {
      parseText(node.nodeValue || '', add, boundary);
      return;
    }
    if (node.nodeType !== 1 || node.matches('.' + GRID)) return;
    if (node.matches(EXCLUDED)) return boundary();
    if (node.matches('[data-image-path]')) {
      const delegated = node.hasAttribute('data-image-caption');
      const caption = delegated ? node.getAttribute('data-image-caption') : node.querySelector('.md-file-name')?.textContent;
      return add(ref(node.getAttribute('data-image-path'), caption), delegated ? node : null);
    }
    if (node.matches('.md-image')) {
      if (node.hasAttribute('data-image-static')) return boundary();
      const image = node.querySelector('img[data-image-file-name]');
      const path = node.getAttribute('data-image-path') || image?.getAttribute('data-image-file-name');
      return add(ref(path, image?.getAttribute('alt')), node);
    }
    if (node.matches('.md-img-card')) {
      if (node.querySelector('a[href]')) return boundary();
      return add(ref(node.querySelector('.mono')?.textContent, node.querySelector('b')?.textContent));
    }
    // Older workbenches also emit .md-file for inline code.
    if (node.matches('.md-file')) return boundary();
    if (node.matches('a,span[title]')) {
      if (node.querySelector('code,.md-code')) return boundary();
      return add(ref(node.getAttribute('href') || node.getAttribute('title'), node.textContent));
    }
    if (node.matches('img,button')) return boundary();
    for (const child of node.childNodes) {
      walk(child, node.matches('.md') && child.nodeType === 1 ? child : anchor);
    }
  }
  for (const root of turn.querySelectorAll(ROOT)) {
    if (root.closest(EXCLUDED) || root.closest('.chat-turn') !== turn) continue;
    boundary();
    walk(root, root);
  }
  return items;
}

export function collectImageReferences(turnEl) {
  return collect(turnEl).map(({ path, caption }) => ({ path, caption }));
}


// One path per call keeps both the RPC payload and a failure local to one tile.
async function request(cn, projectId, workspaceId, path, full = false) {
  if (!projectId) return { error: failure('unavailable') };
  if (!path) return { error: failure('denied') };
  try {
    const { images, errors } = await cn.host(HOST_METHODS.PREVIEW_IMAGES, {
      projectId, workspaceId: workspaceId || null, paths: [path],
      ...(full ? { fullIndex: 0 } : {}),
    });
    const src = images?.[0]?.dataUrl;
    return typeof src === 'string' && /^data:image\/(?:webp|png|jpeg|gif);base64,[a-z0-9+/]+=*$/i.test(src)
      ? { src } : { error: failure(errors?.[0]) };
  } catch { return { error: failure('unavailable') }; }
}

function element(doc, tag, cls, label) {
  const el = doc.createElement(tag);
  el.className = cls;
  if (label) el.textContent = label;
  return el;
}

function paint({ cn, doc, items, projectId, workspaceId, onOpen, place, current = () => true }) {
  const groups = new Map();
  const entries = [];
  const pending = new Map();
  const ready = new Set();
  let stopped = false, inFlight = 0;
  const live = () => !stopped && current();
  const Observer = doc.defaultView?.IntersectionObserver || globalThis.IntersectionObserver;
  const observer = Observer && new Observer(changes => {
    for (const { target, isIntersecting } of changes) {
      if (isIntersecting && pending.has(target)) ready.add(target);
      else ready.delete(target);
    }
    pump();
  }, { rootMargin: '600px' });

  function pump() {
    // Bound concurrent work, never the number of images a report can contain.
    while (live() && inFlight < 2 && ready.size) {
      const tile = ready.values().next().value;
      ready.delete(tile);
      observer?.unobserve(tile);
      const entry = pending.get(tile);
      pending.delete(tile);
      inFlight++;
      request(cn, projectId, workspaceId, entry.path).then(result => {
        if (live()) display(entry, result);
      }).finally(() => { inFlight--; pump(); });
    }
  }
  function display(entry, { src, error }) {
    const { tile, message, label } = entry;
    const fail = reason => {
      if (!live()) return;
      entry.failed = true;
      tile.disabled = true;
      tile.removeAttribute('aria-busy');
      tile.setAttribute('aria-label', label + ' · ' + reason);
      message.textContent = reason;
      message.hidden = false;
      message.className = GRID + '-error';
    };
    if (!src) return fail(error);
    const image = element(doc, 'img', GRID + '-thumbnail');
    image.alt = label;
    image.loading = 'lazy';
    image.decoding = 'async';
    image.addEventListener('error', () => {
      image.remove();
      fail(failure('decode'));
    }, { once: true });
    message.hidden = true;
    tile.appendChild(image);
    tile.removeAttribute('aria-busy');
    tile.disabled = false;
    tile.setAttribute('aria-label', '查看大图 · ' + label);
    image.src = src;
  }
  function cleanup() {
    stopped = true;
    observer?.disconnect();
    pending.clear();
    ready.clear();
    for (const { native } of entries) native?.removeAttribute(TAKEN);
    for (const { grid } of groups.values()) grid.remove();
  }
  try {
    for (const [i, item] of items.entries()) {
      if (!groups.has(item.group)) groups.set(item.group, { grid: element(doc, 'div', GRID) });
      const group = groups.get(item.group);
      group.anchor = item.anchor;
      const tile = element(doc, 'button', GRID + '-tile');
      const label = item.caption || item.path.split(/[\\/]/).pop() || '图片 ' + (i + 1);
      const message = element(doc, 'span', GRID + '-pending', '正在加载图片…');
      const entry = { ...item, tile, message, label };
      entries.push(entry);
      tile.type = 'button';
      tile.disabled = true;
      tile.title = label;
      tile.setAttribute('aria-busy', 'true');
      tile.appendChild(message);
      if (items.length > 1 || item.number) tile.appendChild(element(doc, 'span', GRID + '-number', String(item.number || i + 1)));
      if (item.caption) tile.appendChild(element(doc, 'span', GRID + '-caption', item.caption));
      tile.addEventListener('click', event => {
        event.stopPropagation();
        if (!live() || tile.disabled) return;
        const active = entries.filter(it => !it.failed && it.path && it.tile.parentNode?.parentNode);
        const index = active.indexOf(entry);
        if (index >= 0) onOpen?.(entry.selection || {
          projectId, workspaceId, index,
          paths: active.map(it => it.path), captions: active.map(it => it.caption),
        });
      });
      group.grid.appendChild(tile);
      pending.set(tile, entry);
    }
    for (const { grid, anchor } of groups.values()) place(grid, anchor);
    for (const { tile, native } of entries) {
      native?.setAttribute(TAKEN, '1');
      if (observer) observer.observe(tile);
      else ready.add(tile);
    }
    pump();
  } catch { cleanup(); }
  return { cleanup, mounted: () => !stopped && [...groups.values()].every(({ grid }) => grid.parentNode) };
}

function sameContent(a, b) {
  return a.length === b.length && a.every((item, i) => {
    const next = b[i];
    return item.path === next.path && item.caption === next.caption && item.group === next.group &&
      item.anchor === next.anchor && item.native === next.native;
  });
}

export function createGallery({ cn, doc, getContext, onOpen }) {
  const records = new Map();
  let disposed = false, sweepPending = false;
  const Observer = doc?.defaultView?.IntersectionObserver || globalThis.IntersectionObserver;
  const observer = Observer && new Observer((changes) => {
    for (const { target, isIntersecting } of changes) {
      const rec = records.get(target);
      if (!rec) continue;
      rec.visible = isIntersecting;
      if (isIntersecting) scan(target);
    }
  }, { rootMargin: '240px' });

  // Workbench opt-in: only claim local bitmap slots in assistant replies.
  // Legacy workbenches have no such event and keep their native previews.
  function claim(event) {
    const node = event.target;
    if (node.closest?.('.chat-turn') && node.closest(ROOT) && !node.closest(EXCLUDED) &&
        getContext?.()?.projectId) event.preventDefault();
  }
  function notify() {
    const EventCtor = doc?.defaultView?.Event || globalThis.Event;
    if (EventCtor) doc?.dispatchEvent?.(new EventCtor('crossnode:reply-image-provider-change'));
  }
  doc?.addEventListener?.('crossnode:reply-image-request', claim);
  notify();

  function drop(turn) {
    observer?.unobserve(turn);
    records.get(turn)?.view?.cleanup();
    records.delete(turn);
  }
  function clear() {
    for (const turn of records.keys()) drop(turn);
  }
  function scope(turn) {
    const { projectId, workspaceId, conversationId } = getContext?.() || {};
    return JSON.stringify([projectId, workspaceId, conversationId, turn.getAttribute('data-turn-id')]);
  }
  function scan(turn) {
    if (disposed || !doc || !turn?.querySelectorAll || typeof cn?.host !== 'function') return;
    if (!sweepPending) {
      sweepPending = true;
      queueMicrotask(() => {
        sweepPending = false;
        for (const el of records.keys()) if (el.isConnected === false) drop(el);
      });
    }
    const { projectId, workspaceId } = getContext?.() || {};
    if (!projectId || turn.isConnected === false) return drop(turn);
    const key = scope(turn);
    let rec = records.get(turn);
    if (rec?.key !== key) {
      if (rec) drop(turn);
      rec = { key, visible: !observer, items: [] };
      records.set(turn, rec);
      observer?.observe(turn);
    }
    if (!rec.visible) return;
    const items = collect(turn);
    if (sameContent(rec.items, items) && (!rec.view || rec.view.mounted())) return;
    rec.view?.cleanup();
    rec.view = null;
    rec.items = items;
    if (!items.length) return;
    const current = () => records.get(turn) === rec && rec.items === items &&
      turn.isConnected !== false && key === scope(turn);
    rec.view = paint({
      cn, doc, projectId, workspaceId, items, current, onOpen,
      place: (grid, anchor) => anchor.insertAdjacentElement('afterend', grid),
    });
  }
  return {
    scan, clear,
    dispose() {
      if (disposed) return;
      disposed = true;
      doc?.removeEventListener?.('crossnode:reply-image-request', claim);
      notify();
      clear();
      observer?.disconnect();
    },
  };
}

export function mountAttachmentGrid({ cn, doc, container, paths, captions, projectId, workspaceId, onOpen, deferredImages }) {
  if (!container || !Array.isArray(paths) || !paths.length) return () => {};
  doc ||= container.ownerDocument;
  // Markdown owns its thumbnails. Keep the full selection for the viewer,
  // including positions beyond the static document's byte budget.
  const embedded = Number.isInteger(deferredImages) && deferredImages >= 0 && deferredImages <= paths.length;
  const start = embedded ? paths.length - deferredImages : 0;
  const selection = { projectId, workspaceId, paths, captions };
  let button;
  if (embedded) {
    const label = '查看全部图片（' + paths.length + '）' +
      (deferredImages ? ' · 下方另有 ' + deferredImages + ' 张' : '');
    button = element(doc, 'button', 'cn-art-quiet-btn cn-art-picture-link', label);
    button.type = 'button';
    button.addEventListener('click', event => {
      event.stopPropagation();
      onOpen?.({ ...selection, index: 0 });
    });
    container.appendChild(button);
  }
  const items = paths.slice(start).map((path, i) => {
    const index = start + i;
    const item = ref(path, captions?.[index]) || { path: '', caption: captions?.[index] || '' };
    return embedded ? { ...item, number: index + 1, selection: { ...selection, index } } : item;
  });
  const mount = items.length && paint({ cn, doc, projectId, workspaceId, items, onOpen,
    place: grid => container.appendChild(grid) });
  return () => { button?.remove(); if (mount) mount.cleanup(); };
}

export function createAttachmentGrid(cn) {
  const { React, h } = cn;
  return function AttachmentGrid({ projectId, workspaceId, paths, captions, onOpen, deferredImages }) {
    const root = React.useRef(null);
    const open = React.useRef(onOpen);
    open.current = onOpen;
    React.useEffect(() => mountAttachmentGrid({
      cn, container: root.current, projectId, workspaceId, paths, captions, deferredImages,
      onOpen: (selection) => open.current?.(selection),
    }), [projectId, workspaceId, deferredImages, JSON.stringify(paths), JSON.stringify(captions)]);
    return h('div', { ref: root, className: GRID + '-attachments' });
  };
}

export function createGalleryViewer(cn) {
  const { React, h } = cn;
  return function GalleryViewer({ selection, onClose }) {
    const [position, move] = React.useState(null);
    const [result, setResult] = React.useState(null);
    const index = position?.selection === selection ? position.index : selection?.index ?? 0;
    const total = selection?.paths?.length || 0;
    const active = result?.selection === selection && result?.index === index;
    React.useEffect(() => {
      if (!total) return;
      let ignore = false;
      request(cn, selection.projectId, selection.workspaceId, selection.paths[index], true).then(result => {
        if (!ignore) setResult({ selection, index, ...result });
      });
      return () => { ignore = true; };
    }, [selection, index]);
    if (!total) return null;
    const step = (delta) => move({ selection, index: (index + delta + total) % total });
    const caption = selection.captions?.[index] || selection.paths[index].split(/[\\/]/).pop();
    const button = (name, title, label, onClick) => h('button', {
      type: 'button', title, 'aria-label': title, className: GRID + '-' + name, onClick,
    }, label);
    return h('section', {
      className: GRID + '-viewer', 'aria-label': '图片预览', tabIndex: 0,
      onKeyDown(event) {
        if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
        if (event.key === 'Escape') onClose?.();
        else if (total > 1 && event.key === 'ArrowLeft') step(-1);
        else if (total > 1 && event.key === 'ArrowRight') step(1);
        else return;
        event.preventDefault();
        event.stopPropagation();
      },
    },
    h('header', { className: GRID + '-tools' },
      total > 1 && button('prev', '上一张', '‹', () => step(-1)),
      h('span', { 'aria-live': 'polite' }, (index + 1) + ' / ' + total),
      total > 1 && button('next', '下一张', '›', () => step(1)),
      button('close', '关闭图片预览', '×', () => onClose?.())),
    h('div', { className: GRID + '-stage', 'aria-busy': !active },
      active && result.src && h('img', {
        key: index, src: result.src, alt: caption, decoding: 'async',
        onError: () => setResult((r) => r === result ? { selection, index, error: failure('decode') } : r),
      }),
      active && result.error && h('span', { className: GRID + '-error' }, result.error)),
    h('div', { className: GRID + '-label' }, caption));
  };
}
