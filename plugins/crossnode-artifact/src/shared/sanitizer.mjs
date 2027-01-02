/**
 * Strict allowlist sanitizer & offline static preview renderer for CrossNode Artifact (M1a).
 * - Never trusts untrusted HTML/SVG/Markdown/Mermaid.
 * - Blocks all script execution, event handlers, SMIL animation smuggling, dangerous URIs, and external auto-fetches.
 * - Output is ALWAYS rendered inside an isolated loopback iframe (never via host innerHTML).
 */

import { ERROR_CODES } from './contracts.mjs';
import { escapeXml, renderMermaidOffline } from './mermaid-offline.mjs';

const DANGEROUS_URL_SCHEMES = new Set([
  'javascript',
  'vbscript',
  'data',
  'file',
  'blob',
  'about',
  'filesystem',
  'chrome',
  'edge',
  'tauri',
]);

function decodeEntitiesMinimal(str) {
  return String(str ?? '')
    .replace(/&#x([0-9a-f]+);?/gi, (_, hex) => {
      const cp = Number.parseInt(hex, 16);
      return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : '';
    })
    .replace(/&#([0-9]+);?/g, (_, dec) => {
      const cp = Number.parseInt(dec, 10);
      return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : '';
    })
    .replace(/&colon;/gi, ':')
    .replace(/&tab;/gi, '\t')
    .replace(/&newline;/gi, '\n');
}

/**
 * Validates URLs strictly. Rejects javascript:, vbscript:, data:, file:, obfuscated control chars, etc.
 */
export function sanitizeUrl(rawUrl, { allowFragmentOnly = false, allowDataImage = false } = {}) {
  if (typeof rawUrl !== 'string') return { ok: false, reason: 'invalid_type' };
  const decoded = decodeEntitiesMinimal(rawUrl);
  // Strip ASCII control characters & whitespace used in obfuscation (`java\tscript:`)
  const compact = decoded.replace(/[\u0000-\u0020\u007f]+/g, '').trim();
  if (!compact) return { ok: false, reason: 'empty' };

  if (compact.startsWith('#')) {
    return /^#[A-Za-z0-9_.:-]+$/.test(compact)
      ? { ok: true, href: compact, external: false }
      : { ok: false, reason: 'invalid_fragment' };
  }
  if (allowFragmentOnly) {
    return { ok: false, reason: 'fragment_only_required' };
  }
  if (compact.startsWith('//')) {
    return { ok: false, reason: 'protocol_relative_blocked' };
  }

  const schemeMatch = /^([a-z][a-z0-9+.-]*):/i.exec(compact);
  if (!schemeMatch) {
    return { ok: false, reason: 'relative_or_unknown_scheme_blocked' };
  }
  const scheme = schemeMatch[1].toLowerCase();

  if (scheme === 'data' && allowDataImage) {
    if (/^data:image\/(png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=]+$/i.test(compact)) {
      return { ok: true, href: compact, external: false };
    }
    return { ok: false, reason: 'unsafe_data_uri' };
  }

  if (DANGEROUS_URL_SCHEMES.has(scheme)) {
    return { ok: false, reason: `dangerous_scheme:${scheme}` };
  }

  if (scheme === 'https' || scheme === 'http') {
    return { ok: true, href: rawUrl.trim(), external: true };
  }

  return { ok: false, reason: `disallowed_scheme:${scheme}` };
}

const SAFE_SVG_TAGS = new Set([
  'svg', 'g', 'path', 'circle', 'ellipse', 'rect', 'line', 'polyline', 'polygon',
  'text', 'tspan', 'defs', 'lineargradient', 'radialgradient', 'stop', 'clippath',
  'mask', 'pattern', 'marker', 'title', 'desc', 'symbol', 'use',
]);

const SAFE_SVG_ATTRS = new Set([
  'xmlns', 'viewbox', 'width', 'height', 'preserveaspectratio', 'id', 'class',
  'd', 'cx', 'cy', 'r', 'rx', 'ry', 'x', 'y', 'x1', 'y1', 'x2', 'y2', 'points',
  'fill', 'stroke', 'stroke-width', 'stroke-linecap', 'stroke-linejoin',
  'stroke-dasharray', 'stroke-dashoffset', 'opacity', 'fill-opacity', 'stroke-opacity',
  'fill-rule', 'clip-rule', 'transform', 'font-size', 'font-family', 'font-weight',
  'text-anchor', 'dominant-baseline', 'dx', 'dy', 'offset', 'stop-color',
  'stop-opacity', 'gradientunits', 'gradienttransform', 'clip-path', 'mask',
  'marker-start', 'marker-mid', 'marker-end', 'refx', 'refy', 'markerwidth',
  'markerheight', 'orient', 'patternunits', 'href', 'xlink:href',
]);

const SAFE_HTML_TAGS = new Set([
  'div', 'span', 'p', 'br', 'hr', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
  'ul', 'ol', 'li', 'dl', 'dt', 'dd', 'blockquote', 'pre', 'code',
  'strong', 'b', 'em', 'i', 'u', 's', 'del', 'ins', 'mark', 'small', 'sub', 'sup',
  'table', 'thead', 'tbody', 'tfoot', 'tr', 'th', 'td', 'caption', 'colgroup', 'col',
  'section', 'article', 'header', 'footer', 'main', 'aside', 'nav', 'figure', 'figcaption',
  'details', 'summary', 'a', 'img', 'meter', 'progress', 'time', 'abbr', 'kbd', 'samp',
]);

const SAFE_HTML_ATTRS = new Set([
  'class', 'id', 'title', 'alt', 'colspan', 'rowspan', 'scope', 'align',
  'open', 'value', 'min', 'max', 'width', 'height', 'aria-label', 'role',
]);

const HIDDEN_BLOCKS = new Set([
  'script', 'style', 'iframe', 'object', 'applet', 'textarea', 'select', 'button',
  'audio', 'video', 'canvas', 'template', 'noscript', 'foreignobject',
]);

const SVG_REFERENCE = /^url\(#[A-Za-z0-9_.:-]+\)$/i;
const SVG_PAINT = new Set(['fill', 'stroke', 'clip-path', 'mask', 'marker-start', 'marker-mid', 'marker-end']);
const JS_FEATURES = new Set(['script', 'canvas', 'button', 'select']);

function safeAttribute(tag, name, value, svg) {
  if (!svg) return SAFE_HTML_ATTRS.has(name) || (tag === 'pre' && name === 'data-lang');
  if (!SAFE_SVG_ATTRS.has(name)) return false;
  if (name === 'href') return tag === 'use' && /^#[A-Za-z0-9_.:-]+$/.test(value);
  if (name === 'xlink:href') return false;
  if (name === 'xmlns') return tag === 'svg' && value === 'http://www.w3.org/2000/svg';
  // CSS presentation attributes can contain resource functions. Permit exactly one
  // local paint server, never CSS escapes, character references, comments or schemes.
  if (SVG_PAINT.has(name) && SVG_REFERENCE.test(value)) return true;
  if (name === 'id' || name === 'class') return /^[\w .:-]+$/.test(value);
  return /^[a-zA-Z0-9_.,#()+%\- \t\n\r]*$/.test(value) && !/(?:url|expression)\s*\(/i.test(value);
}

// A token can never span another '<'. Reconstruct every allowed tag from known
// names and quoted values. Unmatched markup is always emitted as escaped text.
function cleanMarkup(raw, svg) {
  // Discard comment bodies before recognizing tags or interaction hints.
  const rawText = String(raw ?? '');
  const segments = [];
  let start = 0;
  for (let index = rawText.indexOf('<!--'); index !== -1; index = rawText.indexOf('<!--', start)) {
    segments.push(rawText.slice(start, index));
    const end = rawText.indexOf('-->', index + 4);
    start = end < 0 ? rawText.length : end + 3;
  }
  segments.push(rawText.slice(start));
  const source = segments.join(' ');
  const tags = svg ? SAFE_SVG_TAGS : SAFE_HTML_TAGS;
  const jsHints = new Set();
  const output = [];
  let removedCount = 0;
  let skip = null;
  let cursor = 0;
  const emitText = text => {
    if (!skip) output.push(text.replace(/</g, '&lt;').replace(/>/g, '&gt;'));
  };
  const token = /<(?:[^<>"']|"[^"<]*"|'[^'<]*')*>/g;
  for (const match of source.matchAll(token)) {
    emitText(source.slice(cursor, match.index));
    cursor = match.index + match[0].length;
    const parsed = /^<(\/?)([A-Za-z][A-Za-z0-9:_-]*)([\s\S]*)>$/.exec(match[0]);
    if (!parsed) {
      removedCount++;
      continue;
    }
    const [, closing, rawTag, attrs] = parsed;
    const tag = rawTag.toLowerCase();
    const selfClose = /\/\s*$/.test(attrs);
    if (!svg && !closing && JS_FEATURES.has(tag)) jsHints.add(tag);
    const kept = new Map();
    const attr = /([a-zA-Z_:][a-zA-Z0-9_.:-]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>\x60]+)))?/g;
    for (const a of closing ? [] : attrs.matchAll(attr)) {
      const rawName = a[1];
      let name = rawName.toLowerCase();
      const value = a[2] ?? a[3] ?? a[4] ?? '';
      if (!svg && name.startsWith('on')) jsHints.add('on*');
      if (!svg && tag === 'input' && name === 'type' && value.replace(/\/$/, '').toLowerCase() === 'range') jsHints.add('input:range');
      if (skip || !tags.has(tag)) continue;
      if (svg && name === 'xlink:href') name = 'href';
      if (kept.has(name) || !safeAttribute(tag, name, value, svg)) {
        removedCount++;
        continue;
      }
      const spelling = svg && name !== 'href' ? rawName : name;
      kept.set(name, spelling + '="' + escapeXml(value) + '"');
    }
    if (skip) {
      if ((closing && tag === skip) || (skip === 'head' && tag === 'body')) skip = null;
      continue;
    }
    if (!tags.has(tag)) {
      if (!closing && !selfClose && (HIDDEN_BLOCKS.has(tag) || (!svg && (tag === 'head' || tag === 'svg')))) {
        skip = tag;
      }
      removedCount++;
      continue;
    }
    const spelling = svg ? rawTag : tag;
    const attributes = kept.size ? ' ' + [...kept.values()].join(' ') : '';
    output.push(closing ? '</' + spelling + '>' : '<' + spelling + attributes + (selfClose ? ' /' : '') + '>');
  }
  emitText(source.slice(cursor));
  const warnings = removedCount ? ['已移除 ' + removedCount + ' 个非白名单标签或属性'] : [];
  return { cleaned: output.join('').trim(), warnings, removedCount, jsFeatureHints: [...jsHints] };
}

export function sanitizeSvg(rawSvg) {
  const { cleaned: svg, warnings, removedCount } = cleanMarkup(rawSvg, true);
  return { svg, warnings, removedCount };
}

export function sanitizeHtmlStatic(rawHtml) {
  const { cleaned: html, warnings, removedCount, jsFeatureHints } = cleanMarkup(rawHtml, false);
  const jsDependent = jsFeatureHints.length > 0;
  const downgradedReason = jsDependent ? '离线静态锁定下，交互与脚本动态内容已停用。' : null;
  if (downgradedReason) warnings.push(downgradedReason);
  return { html, warnings, removedCount, jsDependent, jsFeatureHints, downgradedReason };
}

function renderInlineMarkdown(text, stats) {
  let out = escapeXml(text).replaceAll('\u0000', '\ufffd');

  // Inline code first (placeholder protection)
  const codeSlots = [];
  out = out.replace(/`([^`]+)`/g, (_, code) => {
    const idx = codeSlots.length;
    codeSlots.push(`<code>${code}</code>`);
    return `\u0000CODE${idx}\u0000`;
  });

  // Images: ![alt](url) -> never auto-fetch external images in offline preview
  out = out.replace(/!\[([^\[\]]*)\]\(([^)]+)\)/g, (_, alt, ref) => {
    if (ref.length <= 2048 && /\.(?:png|jpe?g|webp|gif)$/i.test(ref) &&
        !/^(?:[a-z]{2,}:|[\\/]{2})|(?:^|[\\/])\.\.(?:[\\/]|$)|[\0-\x1f]/i.test(ref)) {
      const decode = s => s.replaceAll('&quot;', '"').replaceAll('&#39;', "'")
        .replaceAll('&gt;', '>').replaceAll('&lt;', '<').replaceAll('&amp;', '&');
      stats.attachments.push({ path: decode(ref), caption: decode(alt).slice(0, 160) });
      // NUL is removed from the entire source (including code fences) before parsing.
      return '\u0000IMG' + (stats.attachments.length - 1) + '\u0000';
    }
    stats.blockedImages++;
    return '<span class="cn-blocked-link">[离线模式已阻止外链图片 ' + (alt || 'image') + ']</span>';
  });

  out = out.replace(/\[([^\[\]]+)\]\(([^)]+)\)/g, (_, label, rawUrl) => {
    const checked = sanitizeUrl(rawUrl.trim());
    if (!checked.ok) {
      stats.blockedLinks++;
      return '<span class="cn-blocked-link">' + label + ' [已拦截危险链接]</span>';
    }
    return '<span class="cn-ext-link">' + label + (checked.external ? ' ↗' : '') + '</span>';
  });

  // Bold, italic, strikethrough
  out = out.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  out = out.replace(/\*([^*]+)\*/g, '<em>$1</em>');
  out = out.replace(/~~([^~]+)~~/g, '<del>$1</del>');

  // Restore inline code
  out = out.replace(/\u0000CODE(\d+)\u0000/g, (_, i) => codeSlots[Number(i)] ?? '');
  return out;
}

/**
 * Pure-JS safe Markdown renderer with dangerous link & raw HTML blocking.
 */
export function renderSafeMarkdown(rawMarkdown, imageSlot) {
  const lines = String(rawMarkdown ?? '').replaceAll('\u0000', '\ufffd').replace(/\r\n?/g, '\n').split('\n');
  const stats = { blockedLinks: 0, blockedImages: 0, attachments: [] };
  const html = [];
  let inCode = false;
  let codeLang = '';
  let codeBuf = [];
  let listType = null;
  let figures = [];
  function flushPictures() {
    if (!figures.length) return;
    const layout = figures.length > 1 ? 'cn-md-grid' : 'cn-md-single';
    html.push(`<div class="${layout}">${figures.join('')}</div>`);
    figures = [];
  }
  function picture(index, block) {
    const item = stats.attachments[index];
    if (!item) return '<span class="cn-md-error">缺少图片引用</span>';
    const label = escapeXml(item.caption || '图片 ' + (index + 1));
    const image = imageSlot?.(index, block) ?? '<span class="cn-md-error">图片 ' + (index + 1) + '</span>';
    if (!block) return '<span class="cn-md-inline">' + image + (item.caption ? '<span>' + label + '</span>' : '') + '</span>';
    return '<figure>' + image + (item.caption ? '<figcaption>' + label + '</figcaption>' : '') + '</figure>';
  }

  const closeList = () => {
    if (listType) {
      html.push(`</${listType}>`);
      listType = null;
    }
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    // A blank line may separate neighbouring image blocks, but never cross a text block.
    if (!inCode && line.trim() && !/^!\[/.test(line.trim())) flushPictures();

    const fenceMatch = /^```([a-zA-Z0-9_-]*)\s*$/.exec(line.trim());
    if (fenceMatch) {
      closeList();
      if (!inCode) {
        inCode = true;
        codeLang = fenceMatch[1] || '';
        codeBuf = [];
      } else {
        html.push(`<pre data-lang="${escapeXml(codeLang)}"><code>${escapeXml(codeBuf.join('\n'))}</code></pre>`);
        inCode = false;
        codeLang = '';
        codeBuf = [];
      }
      continue;
    }
    if (inCode) {
      codeBuf.push(line);
      continue;
    }

    const trimmed = line.trim();
    if (!trimmed) {
      closeList();
      continue;
    }

    if (/^[-*_]{3,}$/.test(trimmed)) {
      closeList();
      html.push('<hr />');
      continue;
    }

    const hMatch = /^(#{1,6})\s+(.+)$/.exec(trimmed);
    if (hMatch) {
      closeList();
      const lvl = hMatch[1].length;
      html.push(`<h${lvl}>${renderInlineMarkdown(hMatch[2], stats)}</h${lvl}>`);
      continue;
    }

    if (trimmed.startsWith('>')) {
      closeList();
      html.push(`<blockquote>${renderInlineMarkdown(trimmed.replace(/^>\s?/, ''), stats)}</blockquote>`);
      continue;
    }

    // Simple Markdown table detection
    if (trimmed.includes('|') && i + 1 < lines.length && /^\|?[\s:-]+\|[\s|:-]*$/.test(lines[i + 1].trim())) {
      closeList();
      flushPictures();
      const splitRow = (r) => r.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim());
      const headers = splitRow(trimmed);
      i++; // skip separator
      const rows = [];
      while (i + 1 < lines.length && lines[i + 1].trim().includes('|')) {
        i++;
        rows.push(splitRow(lines[i]));
      }
      const thead = `<thead><tr>${headers.map((h) => `<th>${renderInlineMarkdown(h, stats)}</th>`).join('')}</tr></thead>`;
      const tbody = `<tbody>${rows.map((r) => `<tr>${r.map((c) => `<td>${renderInlineMarkdown(c, stats)}</td>`).join('')}</tr>`).join('')}</tbody>`;
      html.push(`<div class="cn-table-wrap"><table>${thead}${tbody}</table></div>`);
      continue;
    }

    const ulMatch = /^[-*+]\s+(.+)$/.exec(trimmed);
    if (ulMatch) {
      if (listType !== 'ul') {
        closeList();
        listType = 'ul';
        html.push('<ul>');
      }
      html.push(`<li>${renderInlineMarkdown(ulMatch[1], stats)}</li>`);
      continue;
    }

    const olMatch = /^\d+\.\s+(.+)$/.exec(trimmed);
    if (olMatch) {
      if (listType !== 'ol') {
        closeList();
        listType = 'ol';
        html.push('<ol>');
      }
      html.push(`<li>${renderInlineMarkdown(olMatch[1], stats)}</li>`);
      continue;
    }

    closeList();
    const rendered = renderInlineMarkdown(trimmed, stats);
    if (/^(?:\u0000IMG\d+\u0000\s*)+$/.test(rendered)) {
      for (const match of rendered.matchAll(/\u0000IMG(\d+)\u0000/g)) {
        figures.push(picture(Number(match[1]), true));
      }
    } else {
      flushPictures();
      html.push('<p>' + rendered + '</p>');
    }
  }

  if (inCode) {
    html.push(`<pre data-lang="${escapeXml(codeLang)}"><code>${escapeXml(codeBuf.join('\n'))}</code></pre>`);
  }
  closeList();
  flushPictures();

  const warnings = [];
  if (stats.blockedLinks > 0) warnings.push(`已拦截 ${stats.blockedLinks} 个危险协议链接`);
  if (stats.blockedImages > 0) warnings.push(`离线模式已阻止 ${stats.blockedImages} 个外链图片`);

  return {
    html: html.join('\n').replace(/\u0000IMG(\d+)\u0000/g, (_, i) => picture(Number(i), false)),
    warnings,
    stats,
  };
}

// Keep only a small, reconstructable CSS grammar. Every selector targets the
// paper or its descendants, never the renderer's warnings or the viewport.
const MAX_DESIGN_BYTES = 64 * 1024;
// cleanMarkup never copies data-canvas from user HTML. A matching class alone
// cannot opt siblings of the paper into the design stylesheet.
const DESIGN_SCOPE = '.cn-html-canvas[data-canvas]';
const DESIGN_PROPERTIES = new Set((
  'display box-sizing position overflow overflow-x overflow-y width height min-width min-height max-width max-height ' +
  'flex flex-flow flex-basis flex-direction flex-wrap flex-grow flex-shrink align-content align-items align-self ' +
  'justify-content justify-items justify-self place-items place-content gap row-gap column-gap order ' +
  'grid-template-columns grid-template-rows grid-auto-flow grid-auto-columns grid-auto-rows grid-column grid-row ' +
  'color background background-color background-image opacity box-shadow text-shadow border-collapse border-spacing ' +
  'font font-family font-size font-weight font-style font-variant-numeric line-height letter-spacing word-spacing ' +
  'text-align text-decoration text-transform text-indent text-overflow vertical-align white-space word-break ' +
  'overflow-wrap table-layout list-style-type'
).split(' '));
const DESIGN_FUNCTIONS = new Set([
  'var', 'calc', 'min', 'max', 'clamp', 'minmax', 'repeat', 'fit-content',
  'rgb', 'rgba', 'hsl', 'hsla', 'linear-gradient', 'radial-gradient',
]);
const DESIGN_MEDIA = /^@media\s+(?:screen\s+and\s+)?\((?:min|max)-width\s*:\s*\d{1,5}(?:px|em|rem)\)$/i;
const FORBIDDEN_DESIGN = /(?:animation|transition|behavior|-moz-binding|expression|(?:javascript|vbscript|data|file|https?)\s*:|\/\/|\/\*|[\\<>])/i;

function scopedSelectors(header) {
  if (!header || header.length > 512 || FORBIDDEN_DESIGN.test(header)) return '';
  const selectors = [];
  for (let part of header.split(',')) {
    part = part.trim().replace(/\s+/g, ' ');
    if (!part) return '';
    // Accept the generated prefix on revalidation. No sibling combinators,
    // selector functions, user-controlled attribute selectors or pseudo-elements.
    if (part === DESIGN_SCOPE || part.startsWith(DESIGN_SCOPE + ' ')) part = part.slice(DESIGN_SCOPE.length).trim();
    else part = part.replace(/^(?::root|html|body)(?: body)?(?= |$)/i, '').trim();
    const simple = part.replace(/:(?:root|first-child|last-child|last-of-type|first-of-type)\b/g, '');
    if (!/^[\w.#* -]*$/.test(simple)) return '';
    part = part ? DESIGN_SCOPE + ' ' + part : DESIGN_SCOPE;
    selectors.push(part);
  }
  const scoped = selectors.join(', ');
  return scoped.length <= 512 ? scoped : '';
}

function designDeclaration(input) {
  const colon = input.indexOf(':');
  if (colon < 1 || input.length > 1024 || FORBIDDEN_DESIGN.test(input)) return '';
  const name = input.slice(0, colon).trim();
  if (!DESIGN_PROPERTIES.has(name) && !/^--[a-zA-Z][\w-]{0,63}$/.test(name) &&
      !/^(?:margin|padding)(?:-(?:top|bottom|left|right|block|inline))?$/.test(name) &&
      !/^border(?:-(?:top|bottom|left|right|block|inline))?(?:-(?:width|style|color|radius))?$/.test(name)) return '';
  let value = input.slice(colon + 1).trim().replace(/\s*!important$/i, '').trim();
  if (name === 'position') {
    if (/^fixed$/i.test(value)) value = 'relative';
    if (!/^(?:static|relative)$/.test(value)) return '';
  }
  // Only font names may be quoted. No strings as image sources, CSS escapes,
  // punctuation for new declarations, selectors or at-rules, or unknown functions.
  const tokens = name === 'font' || name === 'font-family'
    ? value.replace(/"[\w -]+"|'[\w -]+'/g, 'font') : value;
  if (!tokens || !/^[\w\s.,#%+*/()-]+$/.test(tokens)) return '';
  let depth = 0;
  for (const match of tokens.matchAll(/([\w-]*)\(|\)/g)) {
    if (match[0] === ')') {
      if (--depth < 0) return '';
    } else if (!DESIGN_FUNCTIONS.has(match[1].toLowerCase()) || ++depth > 8) return '';
  }
  const declaration = name + ': ' + value;
  return depth === 0 && declaration.length <= 1024 ? declaration + ';' : '';
}

function withinDesignBudget(css) {
  return typeof css === 'string' && css.length <= MAX_DESIGN_BYTES &&
    new TextEncoder().encode(css).length <= MAX_DESIGN_BYTES;
}

// Rebuild flat rules and one level of responsive media queries. Unknown block
// types are discarded as a unit. Never emit the original unmatched text.
export function sanitizeSafeDesignCss(rawCss) {
  if (!withinDesignBudget(rawCss)) return '';
  const source = rawCss.replace(/\/\*[\s\S]*?(?:\*\/|$)/g, ' ');
  const output = [];
  let media = '', selector = '', discardedDepth = 0, start = 0;
  let declarations = [];
  for (const token of source.matchAll(/[{};]/g)) {
    const chunk = source.slice(start, token.index).trim();
    start = token.index + 1;
    const mark = token[0];
    if (discardedDepth) {
      if (mark === '{') discardedDepth++;
      if (mark === '}') discardedDepth--;
    } else if (mark === '{') {
      if (!media && !selector && DESIGN_MEDIA.test(chunk)) {
        media = chunk;
        output.push(media + ' {');
      } else if (selector) {
        discardedDepth = 1;
      } else {
        selector = scopedSelectors(chunk);
        if (!selector) discardedDepth = 1;
      }
    } else if (selector) {
      const declaration = designDeclaration(chunk);
      if (declaration) declarations.push(declaration);
      if (mark === '}') {
        if (declarations.length) output.push(selector + ' { ' + declarations.join(' ') + ' }');
        declarations = [];
        selector = '';
      }
    } else if (mark === '}' && media) {
      if (output.at(-1) === media + ' {') output.pop();
      else output.push('}');
      media = '';
    }
  }
  if (media || selector || discardedDepth) return '';
  const css = output.join('\n');
  return withinDesignBudget(css) ? css : '';
}

// The final validator accepts only the canonical, scoped serialization.
export function isSafeDesignCss(cssText) {
  return Boolean(cssText) && sanitizeSafeDesignCss(cssText) === cssText;
}

function extractDesignCss(html) {
  const styles = [];
  const tags = /<style(?:\s[^<>]*)?>|<\/style\s*>/gi;
  let start = -1, size = 0;
  for (const tag of String(html ?? '').matchAll(tags)) {
    if (tag[0][1] !== '/') {
      if (start === -1) start = tag.index + tag[0].length;
    } else if (start !== -1) {
      size += tag.index - start + (styles.length ? 1 : 0);
      if (size > MAX_DESIGN_BYTES) return '';
      styles.push(html.slice(start, tag.index));
      start = -1;
    }
  }
  return sanitizeSafeDesignCss(styles.join('\n'));
}

const STATIC_FRAME_BASE_CSS = `
  :root { color-scheme: light; }
  * { box-sizing: border-box; }
  html {
    background: #fbf8f2;
    overflow-x: hidden;
  }
  body {
    margin: 0;
    padding: 20px 24px;
    background: #fbf8f2;
    color: #221f1b;
    font: 14px/1.65 system-ui, -apple-system, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
    word-break: break-word;
    overflow-wrap: anywhere;
  }
  .cn-art-static-root { max-width: 100%; overflow-wrap: anywhere; }
  .cn-md-single, .cn-md-grid { display:grid; margin:1em 0; gap:16px 12px; }
  .cn-md-grid { grid-template-columns:repeat(auto-fit,minmax(min(100%,190px),1fr)); }
  .cn-md-single figure, .cn-md-grid figure { margin:0; min-width:0; }
  .cn-md-single img, .cn-md-grid img { display:block; object-fit:contain; width:100%; height:auto; max-height:560px; border-radius:7px; }
  .cn-md-grid img { max-height:300px; }
  .cn-md-inline { display:inline-flex; vertical-align:middle; flex-direction:column; max-width:min(100%,16em); }
  .cn-md-inline img { width:auto; height:auto; max-width:100%; max-height:12em; object-fit:contain; }
  .cn-md-inline span, .cn-md-single figcaption, .cn-md-grid figcaption { font-size:.88em; margin:.35em 0 0; line-height:1.45; text-align:center; overflow-wrap:anywhere; }
  .cn-md-error { display:block; padding:.85em; border:1px dashed currentColor; border-radius:7px; }
  h1, h2, h3, h4 { margin: 1.1em 0 0.5em; line-height: 1.35; color: #221f1b; }
  h1 { font-size: 1.55em; border-bottom: 1px solid #e0d6c5; padding-bottom: 0.3em; }
  h2 { font-size: 1.28em; }
  p { margin: 0.6em 0; }
  pre { background: #f5efe4; border: 1px solid #e0d6c5; border-radius: 8px; padding: 12px 14px; overflow-x: auto; }
  code { font-family: ui-monospace, "Cascadia Mono", Consolas, monospace; font-size: 0.92em; background: #f5efe4; padding: 1px 5px; border-radius: 4px; }
  pre code { background: transparent; padding: 0; }
  blockquote { margin: 0.8em 0; padding: 6px 14px; border-left: 3px solid #cbbea9; color: #5d564c; background: #f5efe4; border-radius: 0 6px 6px 0; }
  .cn-table-wrap { width: 100%; overflow-x: auto; margin: 0.8em 0; }
  table { border-collapse: collapse; width: 100%; margin: 0; font-size: 13px; }
  th, td { border: 1px solid #e0d6c5; padding: 7px 10px; text-align: left; vertical-align: top; }
  th { background: #f5efe4; font-weight: 600; }
  hr { border: none; border-top: 1px solid #e0d6c5; margin: 16px 0; }
  .cn-warn-banner {
    margin-bottom: 14px; padding: 8px 12px; border-radius: 8px;
    background: #f9e9c6; border: 1px solid #d9951f; color: #8f5f08; font-size: 12px;
  }
  .cn-blocked-link {
    display: inline-block; padding: 1px 6px; border-radius: 4px;
    background: #f5dbd5; color: #b0382a; font-size: 12px;
  }
  .cn-ext-link {
    color: #5d564c; text-decoration: underline dotted; cursor: not-allowed;
  }
  .cn-svg-stage {
    display: flex; justify-content: center; align-items: flex-start; min-height: 120px;
  }
  .cn-svg-stage svg { max-width: 100%; height: auto; }
  progress:indeterminate { display: none !important; }
  .cn-html-paper { contain: paint; overflow: auto; }
  .cn-html-canvas { background: #fbf8f2; color: #221f1b; }
  .cn-html-canvas :where(h1,h2,h3,h4) { color: inherit; }
`;

// Generate both immutable variants once. The offline Mermaid renderer paints
// dark labels on transparent SVG, so retain a light diagram surface.
const DARK_FRAME_BASE_CSS = STATIC_FRAME_BASE_CSS
  .replace('color-scheme: light', 'color-scheme: dark')
  .replaceAll('#fbf8f2', '#1f1c18').replaceAll('#221f1b', '#f2ece3')
  .replaceAll('#e0d6c5', '#514a40').replaceAll('#f5efe4', '#302b25')
  .replaceAll('#cbbea9', '#94856e').replaceAll('#5d564c', '#d2c7b5')
  .replaceAll('#f9e9c6', '#44351e').replaceAll('#8f5f08', '#ffda8e')
  .replaceAll('#f5dbd5', '#4b2924').replaceAll('#b0382a', '#ffb2a5') + `
  .cn-svg-stage svg:not([fill]) { fill: currentColor; }
  .cn-mermaid-stage svg { background: #fbf8f2; color: #221f1b; }
  .cn-html-canvas[data-canvas="dark"] { color-scheme: dark; }
  /* Transform foreground and background together on designed paper only. */
  .cn-designed:has(> [data-canvas="dark"]) {
    background: #fbf8f2; color: #221f1b; filter: invert(1) hue-rotate(180deg);
  }
  :where(.cn-designed) .cn-html-canvas { background: transparent; color: inherit; }
`;

const TRUSTED_STYLES = Object.freeze({
  light: '<style>' + STATIC_FRAME_BASE_CSS + '</style>',
  dark: '<style>' + DARK_FRAME_BASE_CSS + '</style>',
});
const CANVAS_OPEN = Object.freeze({
  light: '<div class="cn-html-canvas" data-canvas="light">',
  dark: '<div class="cn-html-canvas" data-canvas="dark">',
});
const DESIGN_OPEN = '<style data-cn-safe-design="1">';
const STYLE_END = '</style>';

/**
 * Produces a complete, script-free static HTML document suitable for sandbox="" inner iframe.
 */
export function buildStaticPreviewDocument({ type, text, fallbackReason = null,
  theme = 'light', canvasMode = 'auto', preserveSafeDesignCss = false, imageSlot }) {
  const canvas = (canvasMode === 'auto' ? theme : canvasMode) === 'dark' ? 'dark' : 'light';
  let design = '';
  let attachments = [];
  let renderedSvg = null;
  const warnings = [];
  let bodyHtml = '';
  let jsDependent = false;
  let jsFeatureHints = [];
  let downgradedReason = fallbackReason || null;
  let budgetExceeded = false;
  let code = null;

  if (fallbackReason) {
    warnings.push(fallbackReason);
  }

  if (type === 'svg') {
    const res = sanitizeSvg(text);
    warnings.push(...res.warnings);
    renderedSvg = res.svg || null;
    bodyHtml = res.svg
      ? `<div class="cn-svg-stage">${res.svg}</div>`
      : '<p>SVG 内容在安全清洗后为空，请切换至“源码”视图查看。</p>';
  } else if (type === 'mermaid') {
    const res = renderMermaidOffline(text);
    warnings.push(...res.warnings);
    if (res.svg) {
      renderedSvg = res.svg;
      bodyHtml = `<div class="cn-svg-stage cn-mermaid-stage">${res.svg}</div>`;
    } else if (res.code) {
      code = res.code;
      budgetExceeded = res.budgetExceeded;
      downgradedReason = res.reason;
      bodyHtml = '<p>此图未能生成离线预览，请查看源码或简化图表后重试。</p>';
    } else {
      code = ERROR_CODES.RENDER_FAILED;
      downgradedReason = 'Mermaid 图表未能渲染，已展示安全源码。';
      warnings.push(`离线渲染器暂未覆盖该 Mermaid 图表类型（${res.diagramKind}），已以安全源码形式展示`);
      bodyHtml = `<pre data-lang="mermaid"><code>${escapeXml(res.sanitizedSource)}</code></pre>`;
    }
  } else if (type === 'markdown') {
    const res = renderSafeMarkdown(text, imageSlot);
    attachments = res.stats.attachments;
    warnings.push(...res.warnings);
    bodyHtml = res.html || '<p>（空文档）</p>';
  } else if (type === 'html') {
    const res = sanitizeHtmlStatic(text);
    warnings.push(...res.warnings);
    jsDependent = res.jsDependent;
    jsFeatureHints = res.jsFeatureHints;
    downgradedReason = res.downgradedReason || downgradedReason;
    const visible = res.html.replace(/<[^>]*>/g, '').replace(/&(?:nbsp|#\d+|#x[\da-f]+);/gi, '')
      .replace(/[\s\u200b-\u200f\u2060\ufeff]/g, '');
    bodyHtml = res.html;
    if (preserveSafeDesignCss === true) {
      design = extractDesignCss(text);
      const paper = design ? 'cn-html-paper cn-designed' : 'cn-html-paper';
      bodyHtml = '<div class="' + paper + '">' + CANVAS_OPEN[canvas] + bodyHtml + '</div></div>';
    }
    if (!visible || (jsDependent && visible.length < 8)) {
      const note = jsDependent || fallbackReason
        ? '此页面可能依赖脚本动态渲染。离线静态锁定下，交互与动态内容已停用。'
        : '静态清洗后没有可展示的正文。';
      downgradedReason = note;
      bodyHtml = '<section class="cn-warn-banner"><strong>离线静态预览</strong><p>' + note +
        '请查看源码，或复制本地路径自行处理。</p></section>' + bodyHtml;
    }
  } else {
    bodyHtml = `<div class="cn-warn-banner">未知或暂未启用渲染的产物类型（${escapeXml(type)}），以下为安全转义文本预览：</div><pre><code>${escapeXml(text)}</code></pre>`;
  }

  const bannerHtml = warnings.length > 0
    ? `<div class="cn-warn-banner">${warnings.map((w) => `<div>• ${escapeXml(w)}</div>`).join('')}</div>`
    : '';

  const html = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="referrer" content="no-referrer" />
${TRUSTED_STYLES[canvas]}${design ? DESIGN_OPEN + design + STYLE_END : ''}
</head>
<body>
${bannerHtml}
${bodyHtml}
</body>
</html>`;

  return { html, warnings, jsDependent, jsFeatureHints, downgraded: Boolean(downgradedReason),
    downgradedReason, budgetExceeded, code, renderedSvg, attachments, hasSafeDesignCss: Boolean(design) };
}

export function buildStaticPreviewFragment(options) {
  const doc = buildStaticPreviewDocument(options);
  const inner = doc.html.slice(doc.html.indexOf('<body>') + 6, doc.html.lastIndexOf('</body>')).trim();
  const styles = doc.html.slice(doc.html.indexOf('<style>'), doc.html.indexOf('</head>')).trim();
  return { ...doc, html: styles + '<div class="cn-art-static-root">' + inner + '</div>' };
}

/** Accept only the renderer's restricted grammar. Free text (including code examples)
 * cannot contain a literal '<'. Only exact base styles and one scoped, revalidated design
 * sheet may appear at the beginning of the document. */
export function isSafeStaticFragment(html, imageTags = []) {
  let nextImage = 0;
  if (typeof html !== 'string' || !html.trim()) return false;
  const theme = Object.keys(TRUSTED_STYLES).find(key => html.startsWith(TRUSTED_STYLES[key]));
  let cursor = TRUSTED_STYLES[theme]?.length ?? 0;
  let canvasOpen = CANVAS_OPEN[theme];
  if (cursor && html.startsWith(DESIGN_OPEN, cursor)) {
    const start = cursor + DESIGN_OPEN.length;
    const end = html.indexOf(STYLE_END, start);
    if (end < 0 || !isSafeDesignCss(html.slice(start, end))) return false;
    cursor = end + STYLE_END.length;
  }
  const tagStart = /<(\/?)([a-zA-Z][a-zA-Z0-9-]*)/y;
  const attr = /\s+([A-Za-z][\w:-]*)=(?:"([^"<>]*)"|'([^'<>]*)')/y;
  const end = /\s*\/?>/y;
  while ((cursor = html.indexOf('<', cursor)) !== -1) {
    if (canvasOpen && html.startsWith(canvasOpen, cursor)) {
      cursor += canvasOpen.length;
      canvasOpen = null;
      continue;
    }
    // Exact ordered matches only. The generic grammar never accepts src.
    if (nextImage < imageTags.length && html.startsWith(imageTags[nextImage], cursor)) {
      const tag = imageTags[nextImage++];
      if (!/^<img src="data:image\/webp;base64,UklGR[A-Za-z0-9+/]+=*" width="[1-9]\d*" height="[1-9]\d*" alt="[^"<>]*">$/.test(tag)) return false;
      cursor += tag.length;
      continue;
    }
    tagStart.lastIndex = cursor;
    const match = tagStart.exec(html);
    if (!match) return false;
    const tag = match[2].toLowerCase();
    const svg = SAFE_SVG_TAGS.has(tag);
    if (!svg && !SAFE_HTML_TAGS.has(tag)) return false;
    cursor = tagStart.lastIndex;
    if (!match[1]) {
      while (true) {
        attr.lastIndex = cursor;
        const a = attr.exec(html);
        if (!a) break;
        if (!safeAttribute(tag, a[1].toLowerCase(), a[2] ?? a[3], svg)) return false;
        cursor = attr.lastIndex;
      }
    }
    end.lastIndex = cursor;
    if (!end.test(html)) return false;
    cursor = end.lastIndex;
  }
  return nextImage === imageTags.length;
}
