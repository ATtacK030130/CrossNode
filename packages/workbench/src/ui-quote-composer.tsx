import {
  Fragment,
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
  type ClipboardEvent as ReactClipboardEvent,
  type DragEvent as ReactDragEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
} from 'react';
import { createPortal } from 'react-dom';
import { newId } from './lib-api.ts';
import { t as tr, useLocale } from './lib-i18n.ts';
import {
  COMPOSER_SEGMENTS_MIME,
  MAX_COMPOSER_QUOTES,
  composerSegmentsEqual,
  composerSegmentsHasRawContent,
  composerSegmentsAtoms,
  composerSegmentsLength,
  composerSegmentsModelText,
  composerSegmentsPlainText,
  composerSegmentsQuotes,
  computeComposerDeleteRange,
  deleteComposerRange,
  formatComposerSegments,
  insertQuoteIntoSegments,
  insertSegmentsAtRange,
  normalizeComposerSegments,
  normalizeQuoteText,
  parseComposerMention,
  parseQuotedMessageSegments,
  quoteAtModelOffset,
  quoteHasMultiLineOrLongText,
  quoteInlinePreview,
  quoteSingleLinePreview,
  removeQuoteFromSegments,
  sliceComposerSegments,
  type ComposerDeleteDirection,
  type ComposerDeleteUnit,
  type ComposerQuoteItem,
  type ComposerSegment,
  type ComposerSelectionRange,
  type SelectionQuoteCapture,
} from './lib-quote.ts';
import { Icon } from './ui-icons.tsx';
import { directoryBaseName, splitDirectoryRefs } from './lib-directory-refs.ts';
import { pixelMascotUrl } from './ui-pixel-mascot.tsx';
import { providerLabel } from './lib-labels.ts';
import { parseSentSlashCommand, type SentSlashCommandInfo } from './lib-composer-slash.ts';
import {
  hasStrayArrowControlChars,
  stripStrayArrowControlChars,
  stripStrayCharsWithOffset,
} from './lib-composer-keys.ts';
import { splitTextWithSentMentions, type SentMentionInfo } from './lib-swarm-core.ts';
import {
  isScrollbarPress,
  placeSelectionToolbar,
  readableView,
  sameRange,
  selectionExtent,
  type ToolbarSide,
} from './lib-selection-toolbar.ts';
import './styles-side-questions.css';

const isMac =
  typeof navigator !== 'undefined' &&
  /mac|iphone|ipad|ipod/i.test(navigator.platform || navigator.userAgent || '');

const BLOCK_TAGS = new Set(['DIV', 'P', 'LI', 'BLOCKQUOTE', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6']);
const MAX_UNDO_HISTORY = 60;

function isBlockElement(node: Node | null): node is HTMLElement {
  return node instanceof HTMLElement && BLOCK_TAGS.has(node.tagName);
}

function isSentinelBr(node: Node | null): node is HTMLBRElement {
  return node instanceof HTMLBRElement && node.dataset.quoteSentinel === '1';
}

function findQuoteElement(node: Node | null, root: HTMLElement): HTMLElement | null {
  let current: Node | null = node;
  while (current && current !== root) {
    if (current instanceof HTMLElement && current.dataset.quoteId) return current;
    current = current.parentNode;
  }
  return null;
}

/** Inline `@Agent` capsule: an atomic token that sits in the text flow like a word. */
function createMentionSpan(
  quote: ComposerQuoteItem,
  interactive: boolean,
  isOpen: boolean,
): HTMLSpanElement {
  const mention = quote.mention!;
  const span = document.createElement('span');
  span.className = 'composer-mention-inline';
  span.contentEditable = 'false';
  span.draggable = false;
  span.dataset.quoteId = quote.id;
  span.dataset.mention = '1';
  span.dataset.provider = mention.provider;
  if (interactive) {
    span.dataset.interactive = '1';
    span.dataset.open = isOpen ? '1' : '0';
    span.setAttribute('role', 'button');
    span.setAttribute('tabindex', '-1');
    span.setAttribute('aria-haspopup', 'menu');
    span.setAttribute('aria-expanded', isOpen ? 'true' : 'false');
    span.title = tr('{0} · 点击设置模型与推理强度', '{0} · Click to set model and effort', {
      0: mention.name,
    });
  } else {
    span.title = mention.name;
  }
  const face = pixelMascotUrl(mention.provider);
  if (face) {
    const img = document.createElement('img');
    img.className = 'composer-mention-face';
    img.src = face;
    img.alt = '';
    img.draggable = false;
    span.append(img);
  }
  const name = document.createElement('span');
  name.className = 'composer-mention-name';
  name.textContent = (face ? '' : '@') + mention.name;
  span.append(name);
  const effortLabel = mention.effort || null;
  const metaText = [mention.model ?? null, effortLabel].filter(Boolean).join(' · ');
  if (metaText) {
    const meta = document.createElement('span');
    meta.className = 'composer-mention-meta';
    meta.textContent = metaText;
    span.append(meta);
  }
  if (interactive) {
    const caret = document.createElement('span');
    caret.className = 'composer-mention-caret';
    caret.setAttribute('aria-hidden', 'true');
    caret.textContent = '▾';
    span.append(caret);
  }
  return span;
}

function createQuoteSpan(
  quote: ComposerQuoteItem,
  isOpen: boolean,
  title: string,
  mentionInteractive: boolean,
  mentionOpen: boolean,
): HTMLSpanElement {
  if (quote.mention) return createMentionSpan(quote, mentionInteractive, mentionOpen);
  const span = document.createElement('span');
  span.className = 'composer-quote-inline';
  span.contentEditable = 'false';
  span.draggable = false;
  span.dataset.quoteId = quote.id;
  span.dataset.open = isOpen ? '1' : '0';
  span.setAttribute('role', 'button');
  span.setAttribute('tabindex', '-1');
  span.setAttribute('aria-expanded', isOpen ? 'true' : 'false');
  span.title = title;

  const mark = document.createElement('span');
  mark.className = 'composer-quote-mark';
  mark.setAttribute('aria-hidden', 'true');
  mark.textContent = '“';

  const preview = document.createElement('span');
  preview.className = 'composer-quote-preview';
  preview.textContent = quoteInlinePreview(quote.text);

  span.append(mark, preview);
  return span;
}

function createSentinelBr(): HTMLBRElement {
  const br = document.createElement('br');
  br.dataset.quoteSentinel = '1';
  return br;
}

function renderSegmentsToDom(
  root: HTMLElement,
  segments: readonly ComposerSegment[],
  openQuoteId: string | null,
  quoteTitle: (open: boolean) => string,
  mentionInteractive = false,
  activeMentionId: string | null = null,
): void {
  const fragment = document.createDocumentFragment();
  for (const seg of segments) {
    if (seg.type === 'text') {
      if (seg.text) fragment.appendChild(document.createTextNode(seg.text));
    } else {
      const isOpen = openQuoteId === seg.quote.id;
      const isMentionOpen = activeMentionId === seg.quote.id;
      fragment.appendChild(
        createQuoteSpan(seg.quote, isOpen, quoteTitle(isOpen), mentionInteractive, isMentionOpen),
      );
    }
  }
  const last = segments.at(-1);
  if (segments.length === 0 || (last?.type === 'text' && last.text.endsWith('\n'))) {
    fragment.appendChild(createSentinelBr());
  }
  root.replaceChildren(fragment);
}

function isQuoteElement(node: Node | null | undefined): node is HTMLElement {
  return node instanceof HTMLElement && Boolean(node.dataset.quoteId);
}

/**
 * Identifies `<br>` elements that exist purely as browser caret placeholders and must NOT
 * be promoted into logical `'\n'` characters:
 * - our own trailing sentinel `<br data-quote-sentinel="1">`
 * - sole `<br>` inside the root or an empty block element
 * - any trailing `<br>` at the end of a container (line-terminating placeholder)
 * - any bare `<br>` synthesized by Blink directly adjacent to an atomic `[data-quote-id]` token
 */
function isIgnoredPlaceholderBr(
  br: HTMLBRElement,
  container: Node,
  root: HTMLElement,
  children: NodeListOf<ChildNode>,
  index: number,
): boolean {
  if (isSentinelBr(br)) return true;
  if (children.length === 1 && (container === root || isBlockElement(container))) return true;
  const prev = index > 0 ? children[index - 1] : null;
  const next = index + 1 < children.length ? children[index + 1] : null;
  if (!next) return true;
  if (isQuoteElement(prev) || isQuoteElement(next)) return true;
  return false;
}

/** Returns true if `root` contains any non-canonical element (bare `<br>`, displaced sentinel, `<div>`, etc.). */
function hasNonCanonicalDom(root: HTMLElement): boolean {
  const children = root.childNodes;
  for (let i = 0; i < children.length; i++) {
    const child = children[i]!;
    if (child.nodeType === Node.TEXT_NODE) continue;
    if (child instanceof HTMLElement) {
      if (child.dataset.quoteId) continue;
      if (isSentinelBr(child)) {
        const isValidTrailing =
          i === children.length - 1 &&
          (i === 0 ||
            (children[i - 1]!.nodeType === Node.TEXT_NODE &&
              Boolean(children[i - 1]!.nodeValue?.endsWith('\n'))));
        if (isValidTrailing) continue;
        return true;
      }
      return true;
    }
    return true;
  }
  return false;
}

function maintainTrailingSentinel(root: HTMLElement): void {
  // Clean up any stale sentinel `<br>` that is no longer the valid trailing sentinel.
  const sentinels = root.querySelectorAll<HTMLBRElement>('br[data-quote-sentinel="1"]');
  for (const br of sentinels) {
    const isValidLast =
      br.parentNode === root &&
      br === root.lastChild &&
      (!br.previousSibling ||
        (br.previousSibling.nodeType === Node.TEXT_NODE &&
          Boolean(br.previousSibling.nodeValue?.endsWith('\n'))));
    if (!isValidLast) {
      br.remove();
    }
  }
  const last = root.lastChild;
  if (isSentinelBr(last)) return;
  if (!last || (last.nodeType === Node.TEXT_NODE && last.nodeValue?.endsWith('\n'))) {
    root.appendChild(createSentinelBr());
  }
}

function readSegmentsFromDom(
  root: HTMLElement,
  quoteMap: ReadonlyMap<string, ComposerQuoteItem>,
): ComposerSegment[] {
  const out: ComposerSegment[] = [];
  const pushText = (raw: string) => {
    const text = stripStrayArrowControlChars(raw).replace(/\u00a0/g, ' ').replace(/\r\n?/g, '\n');
    if (!text) return;
    const prev = out.at(-1);
    if (prev?.type === 'text') prev.text += text;
    else out.push({ type: 'text', text });
  };

  const walk = (container: Node) => {
    const children = container.childNodes;
    for (let i = 0; i < children.length; i++) {
      const child = children[i]!;
      if (child.nodeType === Node.TEXT_NODE) {
        pushText(child.nodeValue ?? '');
      } else if (child instanceof HTMLElement) {
        const quoteId = child.dataset.quoteId;
        if (quoteId) {
          const item = quoteMap.get(quoteId);
          if (item) out.push({ type: 'quote', quote: item });
        } else if (child instanceof HTMLBRElement) {
          if (!isIgnoredPlaceholderBr(child, container, root, children, i)) {
            pushText('\n');
          }
        } else if (isBlockElement(child)) {
          if (i > 0) pushText('\n');
          walk(child);
        } else {
          walk(child);
        }
      }
    }
  };

  walk(root);
  return normalizeComposerSegments(out);
}

function domPointToModelOffset(
  root: HTMLElement,
  targetNode: Node,
  targetOffset: number,
  stripStray = false,
): number {
  let offset = 0;
  let found = false;

  const walk = (container: Node) => {
    const children = container.childNodes;
    for (let i = 0; i <= children.length; i++) {
      if (container === targetNode && i === targetOffset) {
        found = true;
        return;
      }
      if (i === children.length) break;
      const child = children[i]!;
      if (child.nodeType === Node.TEXT_NODE) {
        const raw = child.nodeValue ?? '';
        if (child === targetNode) {
          offset += stripStray
            ? stripStrayCharsWithOffset(raw, targetOffset).offset
            : Math.min(targetOffset, raw.length);
          found = true;
          return;
        }
        offset += stripStray ? stripStrayArrowControlChars(raw).length : raw.length;
      } else if (child instanceof HTMLElement) {
        if (child.dataset.quoteId) {
          if (child === targetNode) {
            offset += targetOffset > 0 ? 1 : 0;
            found = true;
            return;
          }
          if (child.contains(targetNode)) {
            offset += 1;
            found = true;
            return;
          }
          offset += 1;
        } else if (child instanceof HTMLBRElement) {
          if (child === targetNode) {
            found = true;
            return;
          }
          if (!isIgnoredPlaceholderBr(child, container, root, children, i)) {
            offset += 1;
          }
        } else if (isBlockElement(child)) {
          if (i > 0) offset += 1;
          walk(child);
          if (found) return;
        } else {
          walk(child);
          if (found) return;
        }
      }
    }
  };

  walk(root);
  return offset;
}

function modelOffsetToDomPoint(
  root: HTMLElement,
  targetOffset: number,
): { node: Node; offset: number } {
  let remaining = Math.max(0, targetOffset);
  let resolved: { node: Node; offset: number } | null = null;

  const walk = (container: Node) => {
    const children = container.childNodes;
    for (let i = 0; i < children.length; i++) {
      const child = children[i]!;
      if (child.nodeType === Node.TEXT_NODE) {
        const len = (child.nodeValue ?? '').length;
        if (remaining <= len) {
          resolved = { node: child, offset: remaining };
          return;
        }
        remaining -= len;
      } else if (child instanceof HTMLElement) {
        if (child.dataset.quoteId) {
          if (remaining === 0) {
            resolved = { node: container, offset: i };
            return;
          }
          if (remaining === 1) {
            const next = children[i + 1];
            if (next?.nodeType === Node.TEXT_NODE) {
              resolved = { node: next, offset: 0 };
            } else {
              resolved = { node: container, offset: i + 1 };
            }
            return;
          }
          remaining -= 1;
        } else if (child instanceof HTMLBRElement) {
          if (isSentinelBr(child)) {
            if (remaining === 0) {
              resolved = { node: container, offset: i };
              return;
            }
            continue;
          }
          if (!isIgnoredPlaceholderBr(child, container, root, children, i)) {
            if (remaining === 0) {
              resolved = { node: container, offset: i };
              return;
            }
            remaining -= 1;
          }
        } else if (isBlockElement(child)) {
          if (i > 0) {
            if (remaining === 0) {
              resolved = { node: container, offset: i };
              return;
            }
            remaining -= 1;
          }
          walk(child);
          if (resolved) return;
        } else {
          walk(child);
          if (resolved) return;
        }
      }
    }
  };

  walk(root);
  if (resolved) return resolved;

  const last = root.lastChild;
  if (isSentinelBr(last)) {
    const prev = last.previousSibling;
    if (prev?.nodeType === Node.TEXT_NODE) {
      return { node: prev, offset: (prev.nodeValue ?? '').length };
    }
    return { node: root, offset: Math.max(0, root.childNodes.length - 1) };
  }
  if (last?.nodeType === Node.TEXT_NODE) {
    return { node: last, offset: (last.nodeValue ?? '').length };
  }
  return { node: root, offset: root.childNodes.length };
}

function readDomSelectionRange(
  root: HTMLElement,
  stripStray = false,
): { start: number; end: number; anchor: number; focus: number } | null {
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0 || !sel.anchorNode || !sel.focusNode) return null;
  if (!root.contains(sel.anchorNode) || !root.contains(sel.focusNode)) return null;
  const anchor = domPointToModelOffset(root, sel.anchorNode, sel.anchorOffset, stripStray);
  const focus = domPointToModelOffset(root, sel.focusNode, sel.focusOffset, stripStray);
  return {
    start: Math.min(anchor, focus),
    end: Math.max(anchor, focus),
    anchor,
    focus,
  };
}

function collectDirtyStrayTextNodes(container: Node, out: Text[]): void {
  const children = container.childNodes;
  for (let i = 0; i < children.length; i++) {
    const child = children[i]!;
    if (child.nodeType === Node.TEXT_NODE) {
      if (hasStrayArrowControlChars(child.nodeValue ?? '')) {
        out.push(child as Text);
      }
    } else if (child instanceof HTMLElement) {
      if (child.dataset.quoteId) continue;
      collectDirtyStrayTextNodes(child, out);
    }
  }
}

/**
 * Strips stray macOS arrow-key control/PUA characters from editable Text nodes inside `root`.
 * Computes the post-strip model selection BEFORE mutating any `Text.nodeValue` so browser
 * selection resets cannot collapse the caret back to 0.
 */
function cleanStrayArrowCharsInDom(
  root: HTMLElement,
): { start: number; end: number; anchor: number; focus: number } | null {
  const dirtyNodes: Text[] = [];
  collectDirtyStrayTextNodes(root, dirtyNodes);
  if (dirtyNodes.length === 0) return null;
  const preservedSelection = readDomSelectionRange(root, true);
  for (const node of dirtyNodes) {
    const cleaned = stripStrayArrowControlChars(node.nodeValue ?? '');
    if (cleaned.length > 0) {
      node.nodeValue = cleaned;
    } else {
      node.remove();
    }
  }
  return preservedSelection;
}

function applyDomSelection(root: HTMLElement, anchorOffset: number, focusOffset = anchorOffset): void {
  const sel = window.getSelection();
  if (!sel) return;
  const anchorPoint = modelOffsetToDomPoint(root, anchorOffset);
  const focusPoint =
    focusOffset === anchorOffset ? anchorPoint : modelOffsetToDomPoint(root, focusOffset);
  try {
    if (typeof sel.setBaseAndExtent === 'function') {
      sel.setBaseAndExtent(anchorPoint.node, anchorPoint.offset, focusPoint.node, focusPoint.offset);
      return;
    }
  } catch {
    // Fall back to Range API.
  }
  const range = document.createRange();
  const forward = anchorOffset <= focusOffset;
  const startPoint = forward ? anchorPoint : focusPoint;
  const endPoint = forward ? focusPoint : anchorPoint;
  range.setStart(startPoint.node, startPoint.offset);
  range.setEnd(endPoint.node, endPoint.offset);
  sel.removeAllRanges();
  sel.addRange(range);
}

function rectIsNonEmpty(rect: DOMRect | undefined | null): rect is DOMRect {
  return Boolean(rect && (rect.height > 0 || rect.top !== 0 || rect.bottom !== 0));
}

function measureCaretVerticalBounds(
  root: HTMLElement,
): { top: number; bottom: number } | null {
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0 || !sel.focusNode || !root.contains(sel.focusNode)) {
    return null;
  }
  const focusNode = sel.focusNode;
  const focusOffset = sel.focusOffset;

  const caretRange = document.createRange();
  try {
    caretRange.setStart(focusNode, focusOffset);
    caretRange.collapse(true);
  } catch {
    return null;
  }

  const rects = caretRange.getClientRects();
  const lastRect = rects.length > 0 ? rects[rects.length - 1] : null;
  if (rectIsNonEmpty(lastRect)) {
    return { top: lastRect.top, bottom: lastRect.bottom };
  }
  const bounding = caretRange.getBoundingClientRect();
  if (rectIsNonEmpty(bounding)) {
    return { top: bounding.top, bottom: bounding.bottom };
  }

  // Collapsed ranges right after a newline or at an element boundary can report 0x0 in Chromium.
  // Measure adjacent characters/elements without mutating the DOM.
  if (focusNode.nodeType === Node.TEXT_NODE) {
    const text = focusNode.nodeValue ?? '';
    if (focusOffset < text.length) {
      const nextRange = document.createRange();
      nextRange.setStart(focusNode, focusOffset);
      nextRange.setEnd(focusNode, focusOffset + 1);
      const nextRect = nextRange.getClientRects()[0] ?? nextRange.getBoundingClientRect();
      if (rectIsNonEmpty(nextRect)) {
        return { top: nextRect.top, bottom: nextRect.bottom };
      }
    }
    if (focusOffset > 0) {
      const prevRange = document.createRange();
      prevRange.setStart(focusNode, focusOffset - 1);
      prevRange.setEnd(focusNode, focusOffset);
      const prevRect = prevRange.getClientRects()[0] ?? prevRange.getBoundingClientRect();
      if (rectIsNonEmpty(prevRect)) {
        if (text[focusOffset - 1] === '\n') {
          const lineHeight = parseFloat(getComputedStyle(root).lineHeight) || prevRect.height || 22;
          return { top: prevRect.top + lineHeight, bottom: prevRect.bottom + lineHeight };
        }
        return { top: prevRect.top, bottom: prevRect.bottom };
      }
    }
  } else if (focusNode === root) {
    const child = root.childNodes[focusOffset] ?? root.childNodes[focusOffset - 1];
    if (child instanceof HTMLElement) {
      const childRect = child.getBoundingClientRect();
      if (rectIsNonEmpty(childRect)) {
        return { top: childRect.top, bottom: childRect.bottom };
      }
    }
  }
  return null;
}

/** Keeps the editable caret inside `root`'s visible scroll viewport, including newly added trailing blank lines. */
function scrollCaretIntoView(root: HTMLElement, caretOffset?: number, docLen?: number): void {
  if (root.scrollHeight <= root.clientHeight) return;

  if (
    typeof caretOffset === 'number' &&
    typeof docLen === 'number' &&
    caretOffset >= docLen
  ) {
    root.scrollTop = root.scrollHeight;
    return;
  }

  const caret = measureCaretVerticalBounds(root);
  if (!caret) return;

  const rootRect = root.getBoundingClientRect();
  const style = getComputedStyle(root);
  const padTop = parseFloat(style.paddingTop) || 0;
  const padBottom = parseFloat(style.paddingBottom) || 0;
  const visibleTop = rootRect.top + padTop;
  const visibleBottom = rootRect.bottom - padBottom;

  if (caret.bottom > visibleBottom) {
    root.scrollTop += Math.ceil(caret.bottom - visibleBottom);
  } else if (caret.top < visibleTop) {
    root.scrollTop -= Math.ceil(visibleTop - caret.top);
  }
}

interface HistorySnapshot {
  segments: ComposerSegment[];
  selection: ComposerSelectionRange;
}

export interface InlineQuoteInputHandle {
  focus: (caret?: number) => void;
  focusEnd: () => void;
  insertQuote: (quote: ComposerQuoteItem) => void;
  insertTextAtCaret: (text: string) => void;
  getSelectionRange: () => ComposerSelectionRange;
  getElement: () => HTMLDivElement | null;
}

export interface InlineQuoteInputProps {
  segments: readonly ComposerSegment[];
  onChange: (next: ComposerSegment[], selection?: ComposerSelectionRange) => void;
  onSelectionChange?: (selection: ComposerSelectionRange) => void;
  className?: string;
  placeholder?: string;
  disabled?: boolean;
  ariaLabel?: string;
  ariaAutocomplete?: 'list' | 'none' | 'inline' | 'both';
  ariaControls?: string;
  ariaActivedescendant?: string;
  maxLength?: number;
  maxQuotes?: number;
  onKeyDown?: (
    event: ReactKeyboardEvent<HTMLDivElement>,
    meta: {
      caret: number;
      selectionEnd: number;
      docLength: number;
      collapsed: boolean;
      atStart: boolean;
      atEnd: boolean;
      /** Whether the caret sits on the first visual row, where ArrowUp has nowhere left to go. */
      onFirstRow: () => boolean;
    },
  ) => boolean | void;
  onKeyUp?: (event: ReactKeyboardEvent<HTMLDivElement>) => void;
  onCompositionStart?: () => void;
  onCompositionEnd?: () => void;
  onBlur?: () => void;
  onPasteFiles?: (data: DataTransfer) => boolean;
  onTextEdited?: (info: {
    element: HTMLDivElement;
    previousPlain: string;
    nextPlain: string;
    inserted?: string | null;
    caret: number;
    hasQuotes: boolean;
  }) => void;
  /** Optional click handler for inline `@Agent` pills (e.g. `/swarm` model & effort picker). */
  onMentionClick?: (quote: ComposerQuoteItem, element: HTMLElement) => void;
  /** Quote ID of the currently open inline `@Agent` pill menu, if any. */
  activeMentionId?: string | null;
  /** Resets undo/redo history when the logical editing context changes (e.g. slash chip toggle or draft switch). */
  historyScopeKey?: string;
}

/**
 * Antigravity-style inline rich-text composer where quoted excerpts live directly inside the
 * text flow as atomic inline tokens — equal to typed prose. Supports inserting quotes at any
 * caret position, multiline full-width wrapping, Backspace/Delete atomic removal, Arrow/Shift+Arrow
 * traversal, Copy/Cut/Paste preserving inline quotes, Undo/Redo, CJK IME, and click-to-peek cards.
 */
export const InlineQuoteInput = forwardRef<InlineQuoteInputHandle, InlineQuoteInputProps>(
  function InlineQuoteInput(
    {
      segments,
      onChange,
      onSelectionChange,
      className = 'chat-input',
      placeholder,
      disabled = false,
      ariaLabel,
      ariaAutocomplete,
      ariaControls,
      ariaActivedescendant,
      maxLength = 100000,
      maxQuotes = MAX_COMPOSER_QUOTES,
      onKeyDown,
      onKeyUp,
      onCompositionStart,
      onCompositionEnd,
      onBlur,
      onPasteFiles,
      onTextEdited,
      onMentionClick,
      activeMentionId = null,
      historyScopeKey,
    },
    ref,
  ) {
    const locale = useLocale();
    const editorRef = useRef<HTMLDivElement>(null);
    const peekRef = useRef<HTMLDivElement>(null);
    const onChangeRef = useRef(onChange);
    onChangeRef.current = onChange;
    const onSelectionChangeRef = useRef(onSelectionChange);
    onSelectionChangeRef.current = onSelectionChange;
    const quoteMapRef = useRef<Map<string, ComposerQuoteItem>>(new Map());
    const segmentsRef = useRef<readonly ComposerSegment[]>(segments);
    segmentsRef.current = segments;
    const lastEmittedRef = useRef<readonly ComposerSegment[] | null>(null);
    const lastSelectionRef = useRef<ComposerSelectionRange | null>(null);
    const pendingSelectionRef = useRef<ComposerSelectionRange | null>(null);
    const pendingFocusRef = useRef(false);
    const keepHistoryOnSyncRef = useRef(false);
    const isComposingRef = useRef(false);
    const compositionStartPlainRef = useRef<string | null>(null);
    const compositionStartSnapshotRef = useRef<HistorySnapshot | null>(null);
    const pendingExternalSegmentsRef = useRef<readonly ComposerSegment[] | null>(null);
    const lastHistoryScopeKeyRef = useRef<string | undefined>(historyScopeKey);
    const lastMentionInteractiveRef = useRef<boolean>(Boolean(onMentionClick));
    const lastLocaleRef = useRef(locale);
    const undoStackRef = useRef<HistorySnapshot[]>([]);
    const redoStackRef = useRef<HistorySnapshot[]>([]);
    const lastTypingSnapshotAtRef = useRef(0);
    const lastEditKindRef = useRef<'insert' | 'delete' | null>(null);
    const observerRef = useRef<MutationObserver | null>(null);
    const syncFromDomInputRef = useRef<
      ((
        allowSentinelCleanup: boolean,
        inserted: string | null,
        previousPlainOverride?: string,
        undoSnapshotOverride?: HistorySnapshot | null,
      ) => void) | null
    >(null);
    const applyModelDeletionRef = useRef<
      ((
        direction: ComposerDeleteDirection,
        unit: ComposerDeleteUnit,
        explicitRange?: ComposerSelectionRange | null,
      ) => boolean) | null
    >(null);
    const performHistoryStepRef = useRef<
      ((kind: 'undo' | 'redo', explicitSelection?: ComposerSelectionRange | null) => void) | null
    >(null);

    const [openQuoteId, setOpenQuoteId] = useState<string | null>(null);
    const [peekCoords, setPeekCoords] = useState<{ left: number; top: number; width: number } | null>(
      null,
    );

    const quoteTitle = useCallback(
      (open: boolean) => (open ? tr('收起引用', 'Hide quote') : tr('查看完整引用', 'Show full quote')),
      [locale],
    );

    const openQuote = openQuoteId
      ? composerSegmentsQuotes(segments).find((item) => item.id === openQuoteId) ?? null
      : null;

    // Seed quote map synchronously so DOM reads and undo always resolve metadata.
    for (const quote of composerSegmentsAtoms(segments)) {
      quoteMapRef.current.set(quote.id, quote);
    }

    const pushUndo = useCallback(
      (snapshotSegments: readonly ComposerSegment[], selection: ComposerSelectionRange) => {
        const stack = undoStackRef.current;
        const top = stack.at(-1);
        if (top && composerSegmentsEqual(top.segments, snapshotSegments)) return;
        stack.push({
          segments: normalizeComposerSegments(snapshotSegments),
          selection: { ...selection },
        });
        if (stack.length > MAX_UNDO_HISTORY) stack.shift();
        redoStackRef.current = [];
      },
      [],
    );

    const currentRangeOrEnd = useCallback((): ComposerSelectionRange => {
      const root = editorRef.current;
      const len = composerSegmentsLength(segmentsRef.current);
      if (root) {
        const live = readDomSelectionRange(root);
        if (live) {
          const clamped = {
            start: Math.min(live.start, len),
            end: Math.min(live.end, len),
          };
          lastSelectionRef.current = clamped;
          return clamped;
        }
      }
      if (lastSelectionRef.current) {
        const start = Math.max(0, Math.min(lastSelectionRef.current.start, len));
        const end = Math.max(start, Math.min(lastSelectionRef.current.end, len));
        return { start, end };
      }
      return { start: len, end: len };
    }, []);

    const commitProgrammatic = useCallback(
      (
        nextSegments: ComposerSegment[],
        nextSelection: ComposerSelectionRange,
        options?: { focus?: boolean; recordUndo?: boolean; prevSelection?: ComposerSelectionRange },
      ) => {
        const prev = segmentsRef.current;
        if (options?.recordUndo !== false) {
          pushUndo(prev, options?.prevSelection ?? currentRangeOrEnd());
        }
        for (const quote of composerSegmentsAtoms(nextSegments)) {
          quoteMapRef.current.set(quote.id, quote);
        }
        lastTypingSnapshotAtRef.current = 0;
        lastEditKindRef.current = null;
        pendingSelectionRef.current = nextSelection;
        lastSelectionRef.current = nextSelection;
        keepHistoryOnSyncRef.current = true;
        if (options?.focus) pendingFocusRef.current = true;
        onChangeRef.current(nextSegments, nextSelection);
      },
      [currentRangeOrEnd, pushUndo],
    );

    const focusAt = useCallback(
      (caret?: number) => {
        const root = editorRef.current;
        if (!root || disabled) return;
        const len = composerSegmentsLength(segmentsRef.current);
        const target = Math.max(0, Math.min(caret ?? len, len));
        root.focus({ preventScroll: true });
        applyDomSelection(root, target, target);
        scrollCaretIntoView(root, target, len);
        const nextSelection = { start: target, end: target };
        lastSelectionRef.current = nextSelection;
        onSelectionChangeRef.current?.(nextSelection);
      },
      [disabled],
    );

    useImperativeHandle(
      ref,
      () => ({
        focus: (caret?: number) => focusAt(caret),
        focusEnd: () => focusAt(composerSegmentsLength(segmentsRef.current)),
        insertQuote: (quote: ComposerQuoteItem) => {
          const normalizedText = normalizeQuoteText(quote.text);
          if (!normalizedText) return;
          const item: ComposerQuoteItem =
            normalizedText === quote.text ? quote : { ...quote, text: normalizedText };
          quoteMapRef.current.set(item.id, item);
          const range = currentRangeOrEnd();
          const result = insertQuoteIntoSegments(segmentsRef.current, item, range, maxQuotes);
          commitProgrammatic(
            result.segments,
            { start: result.caret, end: result.caret },
            { focus: true, recordUndo: true, prevSelection: range },
          );
        },
        insertTextAtCaret: (text: string) => {
          if (!text) return;
          const range = currentRangeOrEnd();
          const result = insertSegmentsAtRange(
            segmentsRef.current,
            [{ type: 'text', text }],
            range,
            { maxLength, maxQuotes },
          );
          commitProgrammatic(
            result.segments,
            { start: result.caret, end: result.caret },
            { focus: true, recordUndo: true, prevSelection: range },
          );
        },
        getSelectionRange: () => currentRangeOrEnd(),
        getElement: () => editorRef.current,
      }),
      [commitProgrammatic, currentRangeOrEnd, focusAt, maxLength, maxQuotes],
    );

    // Sync external model updates into the imperative DOM without disturbing native typing/IME.
    useLayoutEffect(() => {
      const root = editorRef.current;
      if (!root) return;

      const scopeChanged = lastHistoryScopeKeyRef.current !== historyScopeKey;
      if (scopeChanged) {
        lastHistoryScopeKeyRef.current = historyScopeKey;
        undoStackRef.current = [];
        redoStackRef.current = [];
        lastTypingSnapshotAtRef.current = 0;
        lastEditKindRef.current = null;
      }

      const mentionInteractive = Boolean(onMentionClick);
      const mentionInteractiveChanged = lastMentionInteractiveRef.current !== mentionInteractive;
      const localeChanged = lastLocaleRef.current !== locale;
      const segmentsMatchDom =
        lastEmittedRef.current !== null && composerSegmentsEqual(lastEmittedRef.current, segments);
      const sameAsDom =
        segmentsMatchDom &&
        !mentionInteractiveChanged &&
        !(localeChanged && composerSegmentsAtoms(segments).length > 0);
      if (isComposingRef.current) {
        if (!segmentsMatchDom) {
          pendingExternalSegmentsRef.current = segments;
        }
        return;
      }
      pendingExternalSegmentsRef.current = null;

      if (!sameAsDom) {
        const prevEmitted = lastEmittedRef.current;
        const prevSelection = lastSelectionRef.current;
        const keepHistory = keepHistoryOnSyncRef.current;
        keepHistoryOnSyncRef.current = false;
        lastMentionInteractiveRef.current = mentionInteractive;
        lastLocaleRef.current = locale;

        if (
          !segmentsMatchDom &&
          !scopeChanged &&
          !keepHistory &&
          prevEmitted !== null &&
          segments.length > 0
        ) {
          const prevLen = composerSegmentsLength(prevEmitted);
          pushUndo(
            prevEmitted,
            prevSelection
              ? {
                  start: Math.min(prevSelection.start, prevLen),
                  end: Math.min(prevSelection.end, prevLen),
                }
              : { start: prevLen, end: prevLen },
          );
        }

        renderSegmentsToDom(
          root,
          segments,
          openQuoteId,
          quoteTitle,
          mentionInteractive,
          activeMentionId,
        );
        observerRef.current?.takeRecords();
        lastEmittedRef.current = segments;
        compositionStartPlainRef.current = null;
        compositionStartSnapshotRef.current = null;
        if (!segmentsMatchDom) {
          lastTypingSnapshotAtRef.current = 0;
          lastEditKindRef.current = null;
        }
        if (!segments.length) {
          lastSelectionRef.current = null;
          root.scrollTop = 0;
          if (!keepHistory) {
            undoStackRef.current = [];
            redoStackRef.current = [];
          }
        }
        const pending = pendingSelectionRef.current;
        const shouldFocus = pendingFocusRef.current;
        pendingSelectionRef.current = null;
        pendingFocusRef.current = false;
        if (shouldFocus && !disabled) {
          root.focus({ preventScroll: true });
        }
        if (pending && (shouldFocus || document.activeElement === root)) {
          const len = composerSegmentsLength(segments);
          const start = Math.max(0, Math.min(pending.start, len));
          const end = Math.max(start, Math.min(pending.end, len));
          applyDomSelection(root, start, end);
          scrollCaretIntoView(root, end, len);
          lastSelectionRef.current = { start, end };
        } else if (document.activeElement === root && lastSelectionRef.current) {
          const len = composerSegmentsLength(segments);
          const start = Math.max(0, Math.min(lastSelectionRef.current.start, len));
          const end = Math.max(start, Math.min(lastSelectionRef.current.end, len));
          applyDomSelection(root, start, end);
          scrollCaretIntoView(root, end, len);
          lastSelectionRef.current = { start, end };
        }
      } else {
        // Pure attribute toggle when only the open peek card changed (zero caret disruption).
        const spans = root.querySelectorAll<HTMLElement>('.composer-quote-inline[data-quote-id]');
        for (const span of spans) {
          const isOpen = openQuoteId === span.dataset.quoteId;
          span.dataset.open = isOpen ? '1' : '0';
          span.setAttribute('aria-expanded', isOpen ? 'true' : 'false');
          span.title = quoteTitle(isOpen);
        }
        const mentionSpans = root.querySelectorAll<HTMLElement>(
          '.composer-mention-inline[data-quote-id]',
        );
        for (const span of mentionSpans) {
          if (mentionInteractive) {
            const isOpen = activeMentionId === span.dataset.quoteId;
            span.dataset.open = isOpen ? '1' : '0';
            span.setAttribute('aria-expanded', isOpen ? 'true' : 'false');
          }
        }
        if (pendingFocusRef.current && !disabled) {
          pendingFocusRef.current = false;
          root.focus({ preventScroll: true });
          const target = pendingSelectionRef.current ?? lastSelectionRef.current;
          pendingSelectionRef.current = null;
          if (target) {
            const len = composerSegmentsLength(segments);
            const start = Math.max(0, Math.min(target.start, len));
            const end = Math.max(start, Math.min(target.end, len));
            applyDomSelection(root, start, end);
            scrollCaretIntoView(root, end, len);
          }
        }
      }
    }, [segments, openQuoteId, activeMentionId, disabled, quoteTitle, onMentionClick, historyScopeKey, locale, pushUndo]);

    // Track live selection inside the editor so Quote (Ctrl+L / click) inserts at the exact saved caret.
    useEffect(() => {
      const handleSelectionChange = () => {
        const root = editorRef.current;
        if (!root || isComposingRef.current) return;
        const live = readDomSelectionRange(root);
        if (live) {
          const next = { start: live.start, end: live.end };
          const prev = lastSelectionRef.current;
          lastSelectionRef.current = next;
          if (!prev || prev.start !== next.start || prev.end !== next.end) {
            onSelectionChangeRef.current?.(next);
          }
        }
      };
      document.addEventListener('selectionchange', handleSelectionChange);
      return () => document.removeEventListener('selectionchange', handleSelectionChange);
    }, []);

    // Close peek card if its quote was deleted or on outside click / Escape.
    useEffect(() => {
      if (openQuoteId && !openQuote) {
        setOpenQuoteId(null);
      }
    }, [openQuoteId, openQuote]);

    useEffect(() => {
      if (!openQuote) return;
      const onPointerDown = (event: PointerEvent) => {
        const target = event.target as Node | null;
        if (peekRef.current && target && peekRef.current.contains(target)) return;
        const root = editorRef.current;
        if (root && target && findQuoteElement(target, root)?.dataset.quoteId === openQuote.id) {
          return;
        }
        setOpenQuoteId(null);
      };
      const onWindowKeyDown = (event: KeyboardEvent) => {
        if (event.key !== 'Escape') return;
        event.preventDefault();
        event.stopPropagation();
        setOpenQuoteId(null);
      };
      document.addEventListener('pointerdown', onPointerDown, true);
      window.addEventListener('keydown', onWindowKeyDown, true);
      return () => {
        document.removeEventListener('pointerdown', onPointerDown, true);
        window.removeEventListener('keydown', onWindowKeyDown, true);
      };
    }, [openQuote]);

    // Position the portal peek card neatly above (or below) the clicked inline quote token.
    useLayoutEffect(() => {
      if (!openQuote) {
        setPeekCoords(null);
        return;
      }
      const place = () => {
        const root = editorRef.current;
        if (!root) return;
        const span = root.querySelector<HTMLElement>(
          `.composer-quote-inline[data-quote-id="${CSS.escape(openQuote.id)}"]`,
        );
        const anchorRect = span?.getBoundingClientRect() ?? root.getBoundingClientRect();
        const boxRect = root.closest('.chat-composer-box, .sq-composer-box')?.getBoundingClientRect();
        const margin = 10;
        const gap = 8;
        const preferredWidth = Math.min(
          520,
          Math.max(280, boxRect ? boxRect.width : 420),
          window.innerWidth - margin * 2,
        );
        const peekHeight = peekRef.current?.offsetHeight || 160;
        const preferredLeft = boxRect
          ? Math.max(boxRect.left, Math.min(anchorRect.left, boxRect.right - preferredWidth))
          : anchorRect.left;
        const left = Math.max(
          margin,
          Math.min(preferredLeft, window.innerWidth - preferredWidth - margin),
        );
        const topEdge = boxRect ? Math.min(anchorRect.top, boxRect.top) : anchorRect.top;
        const bottomEdge = boxRect ? Math.max(anchorRect.bottom, boxRect.bottom) : anchorRect.bottom;
        const aboveTop = topEdge - peekHeight - gap;
        const top =
          aboveTop >= margin
            ? aboveTop
            : Math.min(window.innerHeight - peekHeight - margin, bottomEdge + gap);
        setPeekCoords({ left, top, width: preferredWidth });
      };
      place();
      window.addEventListener('resize', place);
      document.addEventListener('scroll', place, true);
      return () => {
        window.removeEventListener('resize', place);
        document.removeEventListener('scroll', place, true);
      };
    }, [openQuote]);

    const syncFromDomInput = useCallback(
      (
        allowSentinelCleanup: boolean,
        inserted: string | null,
        previousPlainOverride?: string,
        undoSnapshotOverride?: HistorySnapshot | null,
      ) => {
        const root = editorRef.current;
        if (!root) return;
        // Once an external `segments` update arrives mid-composition, ignore further preedit
        // `input` frames until `compositionend` / `blur` reconciles against the external state.
        if (!allowSentinelCleanup && pendingExternalSegmentsRef.current !== null) return;
        const prevSelectionBeforeInput = lastSelectionRef.current;
        const preservedSelection = cleanStrayArrowCharsInDom(root);
        if (allowSentinelCleanup) {
          maintainTrailingSentinel(root);
        }
        if (preservedSelection) {
          applyDomSelection(root, preservedSelection.anchor, preservedSelection.focus);
        }
        const prevSegments = segmentsRef.current;
        // Model text keeps character positions aligned with caret offsets (atoms count as one).
        const prevPlain = previousPlainOverride ?? composerSegmentsModelText(prevSegments);
        let nextSegments = readSegmentsFromDom(root, quoteMapRef.current);

        // Enforce plain-text maxLength if exceeded via typing.
        const nextPlainRaw = composerSegmentsPlainText(nextSegments);
        const exceededMax = nextPlainRaw.length > maxLength;
        if (exceededMax) {
          const clamped = insertSegmentsAtRange([], nextSegments, { start: 0, end: 0 }, {
            maxLength,
            maxQuotes,
          });
          nextSegments = clamped.segments;
        }

        const liveRange = readDomSelectionRange(root);
        const nextLen = composerSegmentsLength(nextSegments);
        const caret = Math.min(liveRange?.end ?? nextLen, nextLen);
        const nextSelection = { start: Math.min(liveRange?.start ?? caret, caret), end: caret };

        // Reconcile empty DOM, rejected maxLength overflow, or Blink-injected non-canonical nodes
        // (such as bare `<br>` placeholders synthesized after cancelling IME next to a quote token).
        if (allowSentinelCleanup) {
          if (nextSegments.length === 0) {
            // Restore data-empty explicitly in case IME cancelled on an empty editor (no React re-render).
            root.dataset.empty = '1';
            if (!(root.childNodes.length === 1 && isSentinelBr(root.firstChild))) {
              root.replaceChildren(createSentinelBr());
              if (document.activeElement === root) {
                applyDomSelection(root, 0, 0);
              }
            }
          } else if (exceededMax || hasNonCanonicalDom(root)) {
            renderSegmentsToDom(
              root,
              nextSegments,
              openQuoteId,
              quoteTitle,
              Boolean(onMentionClick),
              activeMentionId,
            );
            if (document.activeElement === root) {
              if (exceededMax || !liveRange) {
                applyDomSelection(root, caret, caret);
              } else {
                applyDomSelection(
                  root,
                  Math.min(liveRange.anchor, nextLen),
                  Math.min(liveRange.focus, nextLen),
                );
              }
            }
          }
        }

        if (liveRange) {
          lastSelectionRef.current = nextSelection;
        }
        if (allowSentinelCleanup) {
          scrollCaretIntoView(root, caret, nextLen);
        }

        // Record periodic typing undo checkpoints (and pre-composition IME snapshots) so Ctrl+Z
        // cleanly undoes typing, CJK IME commits, and quote edits alike.
        const now = Date.now();
        const segmentsChanged = !composerSegmentsEqual(prevSegments, nextSegments);
        if (allowSentinelCleanup) {
          if (undoSnapshotOverride) {
            if (!composerSegmentsEqual(undoSnapshotOverride.segments, nextSegments)) {
              pushUndo(undoSnapshotOverride.segments, undoSnapshotOverride.selection);
              lastTypingSnapshotAtRef.current = 0;
              lastEditKindRef.current = null;
            }
          } else if (segmentsChanged) {
            const editKind =
              composerSegmentsLength(nextSegments) < composerSegmentsLength(prevSegments)
                ? 'delete'
                : 'insert';
            if (
              lastEditKindRef.current !== editKind ||
              now - lastTypingSnapshotAtRef.current > 650
            ) {
              const prevLen = composerSegmentsLength(prevSegments);
              pushUndo(
                prevSegments,
                prevSelectionBeforeInput
                  ? {
                      start: Math.min(prevSelectionBeforeInput.start, prevLen),
                      end: Math.min(prevSelectionBeforeInput.end, prevLen),
                    }
                  : { start: prevLen, end: prevLen },
              );
            }
            lastTypingSnapshotAtRef.current = now;
            lastEditKindRef.current = editKind;
          }
        }

        observerRef.current?.takeRecords();
        segmentsRef.current = nextSegments;
        lastEmittedRef.current = nextSegments;
        if (segmentsChanged) {
          onChange(nextSegments, nextSelection);
        }

        if (allowSentinelCleanup && onTextEdited) {
          // Comparing model text also drops cancelled composition and unchanged trailing input.
          const nextPlain = composerSegmentsModelText(nextSegments);
          if (nextPlain !== prevPlain) {
            onTextEdited({
              element: root,
              previousPlain: prevPlain,
              nextPlain,
              inserted,
              caret,
              hasQuotes: composerSegmentsQuotes(nextSegments).length > 0,
            });
          }
        }
      },
      [maxLength, maxQuotes, onChange, onTextEdited, pushUndo, openQuoteId, quoteTitle, onMentionClick, activeMentionId],
    );
    syncFromDomInputRef.current = syncFromDomInput;

    const applyModelDeletion = useCallback(
      (
        direction: ComposerDeleteDirection,
        unit: ComposerDeleteUnit,
        explicitRange?: ComposerSelectionRange | null,
      ): boolean => {
        const root = editorRef.current;
        if (!root || disabled) return false;
        const prevSegments = segmentsRef.current;
        const docLen = composerSegmentsLength(prevSegments);
        const live = readDomSelectionRange(root);
        const range: ComposerSelectionRange = explicitRange
          ? {
              start: Math.max(0, Math.min(explicitRange.start, docLen)),
              end: Math.max(
                Math.max(0, Math.min(explicitRange.start, docLen)),
                Math.min(explicitRange.end, docLen),
              ),
            }
          : live
            ? { start: Math.min(live.start, docLen), end: Math.min(live.end, docLen) }
            : currentRangeOrEnd();

        const deleteRange = computeComposerDeleteRange(prevSegments, range, direction, unit, {
          isMac,
        });
        if (!deleteRange) return true;

        const result = deleteComposerRange(prevSegments, deleteRange);
        const nextSegments = result.segments;
        const nextSelection: ComposerSelectionRange = {
          start: result.caret,
          end: result.caret,
        };

        const now = Date.now();
        const isCoalesceableCharDelete =
          unit === 'char' &&
          range.start === range.end &&
          result.removedQuoteIds.length === 0 &&
          !result.removedText.includes('\n');
        if (
          !isCoalesceableCharDelete ||
          lastEditKindRef.current !== 'delete' ||
          now - lastTypingSnapshotAtRef.current > 650
        ) {
          pushUndo(prevSegments, range);
        }
        lastTypingSnapshotAtRef.current = isCoalesceableCharDelete ? now : 0;
        lastEditKindRef.current = isCoalesceableCharDelete ? 'delete' : null;

        const nextOpenQuoteId =
          openQuoteId && result.removedQuoteIds.includes(openQuoteId) ? null : openQuoteId;
        if (openQuoteId && nextOpenQuoteId === null) {
          setOpenQuoteId(null);
        }

        for (const quote of composerSegmentsAtoms(nextSegments)) {
          quoteMapRef.current.set(quote.id, quote);
        }

        const prevPlain = composerSegmentsModelText(prevSegments);
        renderSegmentsToDom(
          root,
          nextSegments,
          nextOpenQuoteId,
          quoteTitle,
          Boolean(onMentionClick),
          activeMentionId,
        );
        observerRef.current?.takeRecords();
        segmentsRef.current = nextSegments;
        lastEmittedRef.current = nextSegments;
        lastSelectionRef.current = nextSelection;
        pendingSelectionRef.current = null;
        pendingFocusRef.current = false;
        keepHistoryOnSyncRef.current = true;

        const nextLen = composerSegmentsLength(nextSegments);
        if (document.activeElement !== root) {
          root.focus({ preventScroll: true });
        }
        applyDomSelection(root, result.caret, result.caret);
        if (!nextSegments.length) {
          root.scrollTop = 0;
        } else {
          scrollCaretIntoView(root, result.caret, nextLen);
        }

        onChangeRef.current(nextSegments, nextSelection);
        onSelectionChangeRef.current?.(nextSelection);

        if (onTextEdited) {
          const nextPlain = composerSegmentsModelText(nextSegments);
          if (nextPlain !== prevPlain) {
            onTextEdited({
              element: root,
              previousPlain: prevPlain,
              nextPlain,
              inserted: null,
              caret: result.caret,
              hasQuotes: composerSegmentsQuotes(nextSegments).length > 0,
            });
          }
        }
        return true;
      },
      [
        activeMentionId,
        currentRangeOrEnd,
        disabled,
        onMentionClick,
        onTextEdited,
        openQuoteId,
        pushUndo,
        quoteTitle,
      ],
    );
    applyModelDeletionRef.current = applyModelDeletion;

    const applyModelTextInsert = useCallback(
      (text: string, range: ComposerSelectionRange) => {
        const root = editorRef.current;
        if (!root || disabled || !text) return;
        const prevSegments = segmentsRef.current;
        const prevPlain = composerSegmentsModelText(prevSegments);
        const cleanText = text.replace(/\r\n?/g, '\n');
        const result = insertSegmentsAtRange(
          prevSegments,
          [{ type: 'text', text: cleanText }],
          range,
          { maxLength, maxQuotes },
        );
        const nextSegments = result.segments;
        const nextSelection: ComposerSelectionRange = {
          start: result.caret,
          end: result.caret,
        };
        const now = Date.now();
        if (
          lastEditKindRef.current !== 'insert' ||
          now - lastTypingSnapshotAtRef.current > 650 ||
          range.start !== range.end ||
          cleanText.includes('\n')
        ) {
          pushUndo(prevSegments, range);
        }
        lastTypingSnapshotAtRef.current = cleanText.includes('\n') ? 0 : now;
        lastEditKindRef.current = cleanText.includes('\n') ? null : 'insert';

        renderSegmentsToDom(
          root,
          nextSegments,
          openQuoteId,
          quoteTitle,
          Boolean(onMentionClick),
          activeMentionId,
        );
        observerRef.current?.takeRecords();
        segmentsRef.current = nextSegments;
        lastEmittedRef.current = nextSegments;
        lastSelectionRef.current = nextSelection;
        pendingSelectionRef.current = null;
        pendingFocusRef.current = false;
        keepHistoryOnSyncRef.current = true;

        const nextLen = composerSegmentsLength(nextSegments);
        if (document.activeElement !== root) {
          root.focus({ preventScroll: true });
        }
        applyDomSelection(root, result.caret, result.caret);
        scrollCaretIntoView(root, result.caret, nextLen);

        if (!composerSegmentsEqual(prevSegments, nextSegments)) {
          onChangeRef.current(nextSegments, nextSelection);
        }
        onSelectionChangeRef.current?.(nextSelection);

        if (onTextEdited) {
          const nextPlain = composerSegmentsModelText(nextSegments);
          if (nextPlain !== prevPlain) {
            onTextEdited({
              element: root,
              previousPlain: prevPlain,
              nextPlain,
              inserted: text,
              caret: result.caret,
              hasQuotes: composerSegmentsQuotes(nextSegments).length > 0,
            });
          }
        }
      },
      [
        activeMentionId,
        disabled,
        maxLength,
        maxQuotes,
        onMentionClick,
        onTextEdited,
        openQuoteId,
        pushUndo,
        quoteTitle,
      ],
    );
    const applyModelTextInsertRef = useRef(applyModelTextInsert);
    applyModelTextInsertRef.current = applyModelTextInsert;

    const performHistoryStep = useCallback(
      (kind: 'undo' | 'redo', explicitSelection?: ComposerSelectionRange | null) => {
        if (disabled) return;
        const sourceStack = kind === 'undo' ? undoStackRef.current : redoStackRef.current;
        const targetStack = kind === 'undo' ? redoStackRef.current : undoStackRef.current;
        const snapshot = sourceStack.pop();
        if (!snapshot) return;
        const currentSel = explicitSelection ?? currentRangeOrEnd();
        targetStack.push({
          segments: normalizeComposerSegments(segmentsRef.current),
          selection: { start: currentSel.start, end: currentSel.end },
        });
        lastTypingSnapshotAtRef.current = 0;
        lastEditKindRef.current = null;
        commitProgrammatic(snapshot.segments, snapshot.selection, {
          focus: true,
          recordUndo: false,
        });
      },
      [commitProgrammatic, currentRangeOrEnd, disabled],
    );
    performHistoryStepRef.current = performHistoryStep;

    // Intercept native `beforeinput` undo/redo and deletions (e.g. context-menu Delete/Cut/Undo,
    // macOS Ctrl+H/D/K, touch keyboards) so browser native mutations never desync the DOM/history.
    useEffect(() => {
      const root = editorRef.current;
      if (!root || disabled) return;
      const handleBeforeInput = (event: InputEvent) => {
        if (isComposingRef.current || event.isComposing) return;
        if (event.inputType === 'historyUndo' || event.inputType === 'historyRedo') {
          if (event.cancelable) {
            event.preventDefault();
            performHistoryStepRef.current?.(event.inputType === 'historyUndo' ? 'undo' : 'redo');
          }
          return;
        }
        // Block rich-text formatting commands (`Ctrl+B/I/U`, etc.) and native drag mutations so
        // `<b>`/`<i>`/`<span style>` or duplicated quote spans can never pollute the DOM.
        if (
          event.inputType.startsWith('format') ||
          event.inputType === 'insertFromDrop' ||
          event.inputType === 'deleteByDrag'
        ) {
          if (event.cancelable) event.preventDefault();
          return;
        }
        if (event.inputType === 'insertLineBreak' || event.inputType === 'insertParagraph') {
          if (event.cancelable) {
            event.preventDefault();
            const live = readDomSelectionRange(root);
            const range = live
              ? { start: live.start, end: live.end }
              : currentRangeOrEnd();
            applyModelTextInsertRef.current('\n', range);
          }
          return;
        }
        if (composerSegmentsAtoms(segmentsRef.current).length === 0) return;

        // Blink misplaces `insertText` typed at `\n|[token]` (dropping the char or pushing it past
        // the `contenteditable="false"` token). Insert the first char cleanly in the model so
        // subsequent characters flow natively inside the resulting text node before the token.
        if (
          event.inputType === 'insertText' &&
          typeof event.data === 'string' &&
          event.data.length > 0 &&
          event.cancelable
        ) {
          const live = readDomSelectionRange(root);
          if (live && live.start === live.end && live.start > 0) {
            const modelText = composerSegmentsModelText(segmentsRef.current);
            if (
              modelText[live.start - 1] === '\n' &&
              Boolean(quoteAtModelOffset(segmentsRef.current, live.start))
            ) {
              event.preventDefault();
              applyModelTextInsertRef.current(event.data, { start: live.start, end: live.end });
              return;
            }
          }
          return;
        }

        let plan: { direction: ComposerDeleteDirection; unit: ComposerDeleteUnit; rangeOnly?: boolean } | null = null;
        switch (event.inputType) {
          case 'deleteContentBackward':
            plan = { direction: 'backward', unit: 'char' };
            break;
          case 'deleteContentForward':
            plan = { direction: 'forward', unit: 'char' };
            break;
          case 'deleteWordBackward':
            plan = { direction: 'backward', unit: 'word' };
            break;
          case 'deleteWordForward':
            plan = { direction: 'forward', unit: 'word' };
            break;
          case 'deleteSoftLineBackward':
          case 'deleteHardLineBackward':
            plan = { direction: 'backward', unit: 'line' };
            break;
          case 'deleteSoftLineForward':
          case 'deleteHardLineForward':
            plan = { direction: 'forward', unit: 'line' };
            break;
          case 'deleteContent':
          case 'deleteByCut':
            plan = { direction: 'backward', unit: 'char', rangeOnly: true };
            break;
          default:
            return;
        }
        if (plan.rangeOnly) {
          const live = readDomSelectionRange(root);
          if (!live || live.start === live.end) return;
        }
        if (event.cancelable) {
          event.preventDefault();
          applyModelDeletionRef.current?.(plan.direction, plan.unit);
        }
      };
      root.addEventListener('beforeinput', handleBeforeInput);
      return () => root.removeEventListener('beforeinput', handleBeforeInput);
    }, [disabled]);

    // Reconcile external DOM mutations (e.g. UIA or automation scripts mutating contentEditable
    // without dispatching an input event) so React state and send-button visibility stay in sync.
    useEffect(() => {
      const root = editorRef.current;
      if (!root || disabled || typeof MutationObserver === 'undefined') return;
      const observer = new MutationObserver(() => {
        if (isComposingRef.current) return;
        const currentModel = lastEmittedRef.current ?? segmentsRef.current;
        const domSegments = readSegmentsFromDom(root, quoteMapRef.current);
        if (composerSegmentsEqual(currentModel, domSegments) && !hasNonCanonicalDom(root)) return;
        syncFromDomInputRef.current?.(true, null);
      });
      observer.observe(root, { childList: true, characterData: true, subtree: true });
      observerRef.current = observer;
      return () => {
        observer.disconnect();
        if (observerRef.current === observer) observerRef.current = null;
      };
    }, [disabled]);

    const removeQuoteById = useCallback(
      (quoteId: string) => {
        if (disabled) return;
        const prev = segmentsRef.current;
        const { segments: next, caret } = removeQuoteFromSegments(prev, quoteId);
        if (caret === null) return;
        if (openQuoteId === quoteId) setOpenQuoteId(null);
        commitProgrammatic(
          next,
          { start: caret, end: caret },
          { focus: true, recordUndo: true, prevSelection: currentRangeOrEnd() },
        );
      },
      [commitProgrammatic, currentRangeOrEnd, disabled, openQuoteId],
    );

    const handleKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
      if (disabled) return;
      const root = editorRef.current;
      const composing =
        isComposingRef.current || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229;

      const docLen = composerSegmentsLength(segmentsRef.current);
      const live = root ? readDomSelectionRange(root) : null;
      const selStart = live ? live.start : currentRangeOrEnd().start;
      const selEnd = live ? live.end : currentRangeOrEnd().end;
      const collapsed = selStart === selEnd;

      const handledByParent = onKeyDown?.(event, {
        caret: selStart,
        selectionEnd: selEnd,
        docLength: docLen,
        collapsed,
        atStart: collapsed && selStart === 0,
        atEnd: collapsed && selEnd === docLen,
        onFirstRow: () => {
          if (!collapsed || selStart === 0) return collapsed;
          if (!root) return false;
          if (composerSegmentsModelText(segmentsRef.current).slice(0, selStart).includes('\n')) {
            return false;
          }
          const caretBounds = measureCaretVerticalBounds(root);
          if (!caretBounds) return false;
          const all = document.createRange();
          all.selectNodeContents(root);
          const rects = Array.from(all.getClientRects()).filter((r) => r.height > 0);
          if (!rects.length) return false;
          const firstTop = Math.min(...rects.map((r) => r.top));
          const lineHeight = parseFloat(getComputedStyle(root).lineHeight) || 22;
          const firstRowBottom = Math.max(
            ...rects.filter((r) => r.top < firstTop + lineHeight * 0.6).map((r) => r.bottom),
            firstTop + lineHeight,
          );
          return (caretBounds.top + caretBounds.bottom) / 2 < firstRowBottom;
        },
      });
      if (handledByParent || event.defaultPrevented || composing) return;

      // Handle newline insertion explicitly (e.g. Shift+Enter / Alt+Enter) so we always insert
      // a single '\n' with a visible trailing blank line and immediately scroll the caret into view.
      if (event.key === 'Enter' && !event.ctrlKey && !event.metaKey) {
        event.preventDefault();
        lastTypingSnapshotAtRef.current = 0;
        const range = { start: selStart, end: selEnd };
        const result = insertSegmentsAtRange(
          segmentsRef.current,
          [{ type: 'text', text: '\n' }],
          range,
          { maxLength, maxQuotes },
        );
        commitProgrammatic(
          result.segments,
          { start: result.caret, end: result.caret },
          { focus: true, recordUndo: true, prevSelection: range },
        );
        return;
      }

      const mod = isMac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;

      // Undo / Redo across mixed typing + quote edits (always preventDefault so an empty stack
      // never falls back to Chromium's native contentEditable undo and resurrects stale DOM).
      if (mod && !event.altKey) {
        const lower = event.key.toLowerCase();
        if (lower === 'z' && !event.shiftKey) {
          event.preventDefault();
          performHistoryStep('undo', { start: selStart, end: selEnd });
          return;
        }
        if ((lower === 'z' && event.shiftKey) || (!isMac && lower === 'y' && !event.shiftKey)) {
          event.preventDefault();
          performHistoryStep('redo', { start: selStart, end: selEnd });
          return;
        }
        if (!event.shiftKey && (lower === 'b' || lower === 'i' || lower === 'u')) {
          event.preventDefault();
          return;
        }
      }

      // Model-driven Backspace / Delete whenever atomic quote/mention tokens are present.
      // Prevents Blink from injecting placeholder `<br>` ghost lines or swallowing tokens on
      // newline / word / range deletions around `contenteditable="false"` spans.
      if (
        (event.key === 'Backspace' || event.key === 'Delete') &&
        composerSegmentsAtoms(segmentsRef.current).length > 0
      ) {
        const direction: ComposerDeleteDirection =
          event.key === 'Backspace' ? 'backward' : 'forward';
        let unit: ComposerDeleteUnit | null = null;
        if (isMac) {
          if (event.metaKey && !event.ctrlKey && !event.altKey) unit = 'line';
          else if (event.altKey && !event.ctrlKey && !event.metaKey) unit = 'word';
          else if (!event.ctrlKey && !event.altKey && !event.metaKey) unit = 'char';
        } else {
          if (event.ctrlKey && event.shiftKey && !event.altKey && !event.metaKey) unit = 'line';
          else if (event.ctrlKey && !event.altKey && !event.metaKey) unit = 'word';
          else if (
            !event.ctrlKey &&
            !event.altKey &&
            !event.metaKey &&
            !(event.key === 'Delete' && event.shiftKey)
          ) {
            unit = 'char';
          }
        }
        if (unit !== null) {
          event.preventDefault();
          applyModelDeletion(direction, unit, { start: selStart, end: selEnd });
          return;
        }
      }

      // Clean single-step ArrowLeft / ArrowRight traversal, newline+token boundary stepping,
      // and standard non-collapsed selection collapsing around atomic quote/mention spans.
      if (
        root &&
        (event.key === 'ArrowLeft' || event.key === 'ArrowRight') &&
        !event.ctrlKey &&
        !event.metaKey &&
        !event.altKey &&
        live
      ) {
        const hasAtoms = composerSegmentsAtoms(segmentsRef.current).length > 0;
        if (hasAtoms) {
          const applyArrowSelection = (nextAnchor: number, nextFocus: number) => {
            event.preventDefault();
            applyDomSelection(root, nextAnchor, nextFocus);
            const nextRange = {
              start: Math.min(nextAnchor, nextFocus),
              end: Math.max(nextAnchor, nextFocus),
            };
            lastSelectionRef.current = nextRange;
            onSelectionChangeRef.current?.(nextRange);
            scrollCaretIntoView(root, nextFocus, docLen);
          };

          // Without Shift, collapse non-collapsed selection to its start/end edge.
          if (!collapsed && !event.shiftKey) {
            const target = event.key === 'ArrowLeft' ? live.start : live.end;
            applyArrowSelection(target, target);
            return;
          }

          const modelText = composerSegmentsModelText(segmentsRef.current);
          if (event.key === 'ArrowLeft' && live.focus > 0) {
            const leftIsToken = Boolean(quoteAtModelOffset(segmentsRef.current, live.focus - 1));
            const leftIsNewlineNextToToken =
              modelText[live.focus - 1] === '\n' &&
              (Boolean(quoteAtModelOffset(segmentsRef.current, live.focus)) ||
                (live.focus >= 2 && Boolean(quoteAtModelOffset(segmentsRef.current, live.focus - 2))));
            if (leftIsToken || leftIsNewlineNextToToken) {
              const nextFocus = live.focus - 1;
              const nextAnchor = event.shiftKey ? live.anchor : nextFocus;
              applyArrowSelection(nextAnchor, nextFocus);
              return;
            }
          }
          if (event.key === 'ArrowRight' && live.focus < docLen) {
            const rightIsToken = Boolean(quoteAtModelOffset(segmentsRef.current, live.focus));
            const rightIsNewlineBeforeToken =
              modelText[live.focus] === '\n' &&
              Boolean(quoteAtModelOffset(segmentsRef.current, live.focus + 1));
            if (rightIsToken || rightIsNewlineBeforeToken) {
              const nextFocus = live.focus + 1;
              const nextAnchor = event.shiftKey ? live.anchor : nextFocus;
              applyArrowSelection(nextAnchor, nextFocus);
              return;
            }
          }
        }
      }

      // On macOS WKWebView, unmodified arrow keys at an editor boundary can leak legacy
      // AppKit control characters (e.g. U+001D on ArrowRight at end of input).
      if (
        isMac &&
        live &&
        collapsed &&
        !event.shiftKey &&
        !event.ctrlKey &&
        !event.metaKey &&
        !event.altKey
      ) {
        if (
          (event.key === 'ArrowRight' && live.focus >= docLen) ||
          (event.key === 'ArrowLeft' && live.focus <= 0) ||
          (event.key === 'ArrowDown' && live.focus >= docLen) ||
          (event.key === 'ArrowUp' && live.focus <= 0)
        ) {
          event.preventDefault();
          return;
        }
      }
    };

    const handleCopyOrCut = (event: ReactClipboardEvent<HTMLDivElement>, isCut: boolean) => {
      const root = editorRef.current;
      if (!root) return;
      const live = readDomSelectionRange(root);
      if (!live || live.start === live.end) return;
      const selected = sliceComposerSegments(segmentsRef.current, live.start, live.end);
      const selectedHasAtom = selected.some((seg) => seg.type === 'quote');
      const docHasAtom = composerSegmentsAtoms(segmentsRef.current).length > 0;
      if (!selectedHasAtom && !(isCut && !disabled && docHasAtom)) return;

      event.preventDefault();
      if (selectedHasAtom) {
        const plainClipboard =
          composerSegmentsQuotes(selected).length > 0
            ? formatComposerSegments(selected)
            : composerSegmentsPlainText(selected);
        event.clipboardData.setData('text/plain', plainClipboard);
        event.clipboardData.setData(COMPOSER_SEGMENTS_MIME, JSON.stringify(selected));
      } else {
        event.clipboardData.setData('text/plain', composerSegmentsPlainText(selected));
      }
      if (isCut && !disabled) {
        applyModelDeletion('backward', 'char', { start: live.start, end: live.end });
      }
    };

    const handlePaste = (event: ReactClipboardEvent<HTMLDivElement>) => {
      if (disabled) return;
      if (onPasteFiles?.(event.clipboardData)) {
        event.preventDefault();
        return;
      }
      event.preventDefault();
      const range = currentRangeOrEnd();

      const rawCustom = event.clipboardData.getData(COMPOSER_SEGMENTS_MIME);
      if (rawCustom) {
        try {
          const parsed = JSON.parse(rawCustom) as unknown;
          if (Array.isArray(parsed)) {
            const incoming: ComposerSegment[] = [];
            for (const entry of parsed) {
              if (!entry || typeof entry !== 'object') continue;
              const typed = entry as {
                type?: unknown;
                text?: unknown;
                quote?: {
                  text?: unknown;
                  sourceTurnId?: unknown;
                  sourceRole?: unknown;
                  mention?: unknown;
                };
              };
              if (typed.type === 'text' && typeof typed.text === 'string') {
                incoming.push({ type: 'text', text: typed.text });
              } else if (
                typed.type === 'quote' &&
                typed.quote &&
                typeof typed.quote.text === 'string'
              ) {
                const parsedMention =
                  typed.quote.mention !== undefined
                    ? parseComposerMention(typed.quote.mention)
                    : null;
                const quoteText = parsedMention
                  ? '@' + parsedMention.name
                  : normalizeQuoteText(typed.quote.text);
                if (!quoteText) continue;
                const fresh: ComposerQuoteItem = {
                  id: newId('quote'),
                  text: quoteText,
                  ...(parsedMention ? { mention: parsedMention } : {}),
                  ...(typeof typed.quote.sourceTurnId === 'string' && typed.quote.sourceTurnId
                    ? { sourceTurnId: typed.quote.sourceTurnId }
                    : {}),
                  ...(typed.quote.sourceRole === 'user' || typed.quote.sourceRole === 'assistant'
                    ? { sourceRole: typed.quote.sourceRole }
                    : {}),
                };
                quoteMapRef.current.set(fresh.id, fresh);
                incoming.push({ type: 'quote', quote: fresh });
              }
            }
            if (incoming.length) {
              lastTypingSnapshotAtRef.current = 0;
              const result = insertSegmentsAtRange(segmentsRef.current, incoming, range, {
                maxLength,
                maxQuotes,
              });
              commitProgrammatic(
                result.segments,
                { start: result.caret, end: result.caret },
                { focus: true, recordUndo: true, prevSelection: range },
              );
              return;
            }
          }
        } catch {
          // Fall back to plain text paste below.
        }
      }

      const plain = event.clipboardData.getData('text/plain');
      if (!plain) return;
      const prevSegments = segmentsRef.current;
      const prevPlain = composerSegmentsModelText(prevSegments);
      lastTypingSnapshotAtRef.current = 0;
      const result = insertSegmentsAtRange(
        prevSegments,
        [{ type: 'text', text: plain.replace(/\r\n?/g, '\n') }],
        range,
        { maxLength, maxQuotes },
      );
      commitProgrammatic(
        result.segments,
        { start: result.caret, end: result.caret },
        { focus: true, recordUndo: true, prevSelection: range },
      );
      const root = editorRef.current;
      if (root && onTextEdited && !composerSegmentsEqual(prevSegments, result.segments)) {
        const nextPlain = composerSegmentsModelText(result.segments);
        onTextEdited({
          element: root,
          previousPlain: prevPlain,
          nextPlain,
          inserted: plain,
          caret: result.caret,
          hasQuotes: composerSegmentsQuotes(result.segments).length > 0,
        });
      }
    };

    const handleDragStart = (event: ReactDragEvent<HTMLDivElement>) => {
      const root = editorRef.current;
      if (!root) return;
      if (findQuoteElement(event.target as Node | null, root)) {
        event.preventDefault();
      }
    };

    const handleDrop = (event: ReactDragEvent<HTMLDivElement>) => {
      if (disabled) return;
      const root = editorRef.current;
      if (!root) return;
      const dt = event.dataTransfer;
      // Preserve file attachment and split-pane drops handled by outer containers.
      const hasExternalDropPayload =
        dt.files.length > 0 ||
        Array.from(dt.types).some(
          (type) =>
            type === 'Files' ||
            (type.startsWith('application/x-crossnode-') && type !== COMPOSER_SEGMENTS_MIME),
        );
      if (hasExternalDropPayload) return;

      event.preventDefault();
      const plain = dt.getData('text/plain');
      if (!plain) return;

      let dropOffset: number | null = null;
      const doc = document as Document & {
        caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null;
      };
      if (typeof document.caretRangeFromPoint === 'function') {
        const dropRange = document.caretRangeFromPoint(event.clientX, event.clientY);
        if (dropRange && root.contains(dropRange.startContainer)) {
          dropOffset = domPointToModelOffset(root, dropRange.startContainer, dropRange.startOffset);
        }
      } else if (typeof doc.caretPositionFromPoint === 'function') {
        const pos = doc.caretPositionFromPoint(event.clientX, event.clientY);
        if (pos && root.contains(pos.offsetNode)) {
          dropOffset = domPointToModelOffset(root, pos.offsetNode, pos.offset);
        }
      }
      const range =
        dropOffset !== null ? { start: dropOffset, end: dropOffset } : currentRangeOrEnd();
      applyModelTextInsert(plain, range);
    };

    const handleMouseDown = (event: ReactMouseEvent<HTMLDivElement>) => {
      const root = editorRef.current;
      if (!root || !onMentionClick) return;
      const quoteEl = findQuoteElement(event.target as Node | null, root);
      if (quoteEl?.dataset.mention === '1') {
        event.preventDefault();
      }
    };

    const handleClick = (event: ReactMouseEvent<HTMLDivElement>) => {
      const root = editorRef.current;
      if (!root) return;
      const quoteEl = findQuoteElement(event.target as Node | null, root);
      if (!quoteEl) return;
      const id = quoteEl.dataset.quoteId;
      if (!id) return;
      if (quoteEl.dataset.mention === '1') {
        if (!onMentionClick) return;
        const item = composerSegmentsAtoms(segmentsRef.current).find((entry) => entry.id === id);
        if (!item?.mention) return;
        event.preventDefault();
        event.stopPropagation();
        onMentionClick(item, quoteEl);
        return;
      }
      const sel = window.getSelection();
      if (sel && !sel.isCollapsed && !quoteEl.contains(sel.anchorNode)) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      setOpenQuoteId((current) => (current === id ? null : id));
    };

    const isEmpty = !composerSegmentsHasRawContent(segments);

    return (
      <>
        <div
          ref={editorRef}
          className={`${className} composer-rich-input`}
          contentEditable={!disabled}
          suppressContentEditableWarning
          role="textbox"
          aria-multiline="true"
          aria-label={ariaLabel}
          aria-disabled={disabled ? 'true' : undefined}
          aria-autocomplete={ariaAutocomplete}
          aria-controls={ariaControls}
          aria-activedescendant={ariaActivedescendant}
          data-empty={isEmpty ? '1' : '0'}
          data-has-quote={composerSegmentsQuotes(segments).length > 0 ? '1' : '0'}
          data-placeholder={isEmpty && placeholder ? placeholder : undefined}
          spellCheck={true}
          onInput={(event) => syncFromDomInput(!isComposingRef.current, (event.nativeEvent as InputEvent).data)}
          onKeyDown={handleKeyDown}
          onKeyUp={(event) => {
            const root = editorRef.current;
            if (root && !isComposingRef.current) {
              const live = readDomSelectionRange(root);
              if (live) lastSelectionRef.current = { start: live.start, end: live.end };
            }
            onKeyUp?.(event);
          }}
          onMouseDown={handleMouseDown}
          onMouseUp={() => {
            const root = editorRef.current;
            if (root && !isComposingRef.current) {
              const live = readDomSelectionRange(root);
              if (live) lastSelectionRef.current = { start: live.start, end: live.end };
            }
          }}
          onClick={handleClick}
          onCopy={(event) => handleCopyOrCut(event, false)}
          onCut={(event) => handleCopyOrCut(event, true)}
          onPaste={handlePaste}
          onDragStart={handleDragStart}
          onDrop={handleDrop}
          onCompositionStart={() => {
            isComposingRef.current = true;
            compositionStartPlainRef.current = composerSegmentsModelText(segmentsRef.current);
            compositionStartSnapshotRef.current = {
              segments: normalizeComposerSegments(segmentsRef.current),
              selection: currentRangeOrEnd(),
            };
            if (editorRef.current) editorRef.current.dataset.empty = '0';
            onCompositionStart?.();
          }}
          onCompositionEnd={(event) => {
            isComposingRef.current = false;
            const startPlain = compositionStartPlainRef.current;
            const startSnapshot = compositionStartSnapshotRef.current;
            const pendingExternal = pendingExternalSegmentsRef.current;
            compositionStartPlainRef.current = null;
            compositionStartSnapshotRef.current = null;
            pendingExternalSegmentsRef.current = null;
            onCompositionEnd?.();

            const root = editorRef.current;
            if (pendingExternal !== null && root) {
              // An external `segments` update arrived mid-composition (e.g. draft clear/switch or
              // external quote insertion). Reconcile against `pendingExternal` instead of letting
              // stale pre-composition DOM overwrite React state.
              const pendingSel = pendingSelectionRef.current;
              const shouldFocus = pendingFocusRef.current;
              pendingSelectionRef.current = null;
              pendingFocusRef.current = false;
              const keepHistory = keepHistoryOnSyncRef.current;
              keepHistoryOnSyncRef.current = false;

              if (pendingExternal.length > 0 && pendingSel && event.data) {
                const insertedText = event.data.replace(/\r\n?/g, '\n');
                const result = insertSegmentsAtRange(
                  pendingExternal,
                  [{ type: 'text', text: insertedText }],
                  pendingSel,
                  { maxLength, maxQuotes },
                );
                const prevPlain = composerSegmentsModelText(pendingExternal);
                renderSegmentsToDom(
                  root,
                  result.segments,
                  openQuoteId,
                  quoteTitle,
                  Boolean(onMentionClick),
                  activeMentionId,
                );
                observerRef.current?.takeRecords();
                segmentsRef.current = result.segments;
                lastEmittedRef.current = result.segments;
                root.dataset.empty = composerSegmentsHasRawContent(result.segments) ? '0' : '1';
                const nextSel = { start: result.caret, end: result.caret };
                lastSelectionRef.current = nextSel;
                if ((shouldFocus || document.activeElement === root) && !disabled) {
                  if (shouldFocus) root.focus({ preventScroll: true });
                  applyDomSelection(root, result.caret, result.caret);
                  scrollCaretIntoView(root, result.caret, composerSegmentsLength(result.segments));
                }
                pushUndo(pendingExternal, pendingSel);
                onChangeRef.current(result.segments, nextSel);
                if (onTextEdited) {
                  const nextPlain = composerSegmentsModelText(result.segments);
                  if (nextPlain !== prevPlain) {
                    onTextEdited({
                      element: root,
                      previousPlain: prevPlain,
                      nextPlain,
                      inserted: event.data,
                      caret: result.caret,
                      hasQuotes: composerSegmentsQuotes(result.segments).length > 0,
                    });
                  }
                }
              } else {
                renderSegmentsToDom(
                  root,
                  pendingExternal,
                  openQuoteId,
                  quoteTitle,
                  Boolean(onMentionClick),
                  activeMentionId,
                );
                observerRef.current?.takeRecords();
                segmentsRef.current = pendingExternal;
                lastEmittedRef.current = pendingExternal;
                root.dataset.empty = composerSegmentsHasRawContent(pendingExternal) ? '0' : '1';
                lastTypingSnapshotAtRef.current = 0;
                lastEditKindRef.current = null;
                if (!pendingExternal.length) {
                  lastSelectionRef.current = null;
                  root.scrollTop = 0;
                  if (!keepHistory) {
                    undoStackRef.current = [];
                    redoStackRef.current = [];
                  }
                }
                const targetSel = pendingSel ?? lastSelectionRef.current;
                if (shouldFocus && !disabled) {
                  root.focus({ preventScroll: true });
                }
                if (targetSel && (shouldFocus || document.activeElement === root)) {
                  const len = composerSegmentsLength(pendingExternal);
                  const start = Math.max(0, Math.min(targetSel.start, len));
                  const end = Math.max(start, Math.min(targetSel.end, len));
                  applyDomSelection(root, start, end);
                  scrollCaretIntoView(root, end, len);
                  lastSelectionRef.current = { start, end };
                }
              }
              return;
            }

            syncFromDomInput(true, event.data, startPlain ?? undefined, startSnapshot);
          }}
          onBlur={() => {
            isComposingRef.current = false;
            compositionStartPlainRef.current = null;
            compositionStartSnapshotRef.current = null;
            const pendingExternal = pendingExternalSegmentsRef.current;
            pendingExternalSegmentsRef.current = null;
            const root = editorRef.current;
            if (root) {
              if (pendingExternal !== null) {
                const keepHistory = keepHistoryOnSyncRef.current;
                keepHistoryOnSyncRef.current = false;
                pendingSelectionRef.current = null;
                pendingFocusRef.current = false;
                renderSegmentsToDom(
                  root,
                  pendingExternal,
                  openQuoteId,
                  quoteTitle,
                  Boolean(onMentionClick),
                  activeMentionId,
                );
                observerRef.current?.takeRecords();
                segmentsRef.current = pendingExternal;
                lastEmittedRef.current = pendingExternal;
                root.dataset.empty = composerSegmentsHasRawContent(pendingExternal) ? '0' : '1';
                lastTypingSnapshotAtRef.current = 0;
                lastEditKindRef.current = null;
                if (!pendingExternal.length) {
                  lastSelectionRef.current = null;
                  root.scrollTop = 0;
                  if (!keepHistory) {
                    undoStackRef.current = [];
                    redoStackRef.current = [];
                  }
                }
              } else {
                root.dataset.empty = composerSegmentsHasRawContent(segmentsRef.current) ? '0' : '1';
              }
            }
            onBlur?.();
          }}
        />
        {openQuote
          ? createPortal(
              <div
                ref={peekRef}
                className="composer-quote-peek"
                role="dialog"
                aria-label={tr('引用内容', 'Quoted excerpt')}
                style={{
                  left: peekCoords?.left ?? 0,
                  top: peekCoords?.top ?? 0,
                  width: peekCoords?.width ?? 360,
                  visibility: peekCoords ? 'visible' : 'hidden',
                }}
              >
                <div className="composer-quote-peek-head">
                  <span className="composer-quote-peek-mark" aria-hidden="true">
                    “
                  </span>
                  <span className="composer-quote-peek-title">{tr('引用', 'Quote')}</span>
                  {!disabled ? (
                    <button
                      type="button"
                      className="composer-quote-peek-remove"
                      onMouseDown={(event) => event.preventDefault()}
                      onClick={() => removeQuoteById(openQuote.id)}
                    >
                      {tr('移除', 'Remove')}
                    </button>
                  ) : null}
                  <button
                    type="button"
                    className="composer-quote-peek-close"
                    aria-label={tr('收起引用', 'Hide quote')}
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => setOpenQuoteId(null)}
                  >
                    <Icon name="close" size={12} />
                  </button>
                </div>
                <div className="composer-quote-full">{openQuote.text}</div>
              </div>,
              document.body,
            )
          : null}
      </>
    );
  },
);

/**
 * Legacy standalone inline token strip retained for backwards compatibility.
 */
export function ComposerQuoteTokens({
  quotes,
  disabled = false,
  onRemove,
}: {
  quotes: readonly ComposerQuoteItem[];
  disabled?: boolean;
  onRemove: (id: string) => void;
}) {
  useLocale();
  const [openId, setOpenId] = useState<string | null>(null);
  const rootRef = useRef<HTMLSpanElement>(null);
  const open = openId ? quotes.find((item) => item.id === openId) ?? null : null;

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (rootRef.current && target && rootRef.current.contains(target)) return;
      setOpenId(null);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      setOpenId(null);
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [open]);

  if (!quotes.length) return null;

  return (
    <span ref={rootRef} className="composer-quote-tokens" aria-label={tr('已引用内容', 'Quoted excerpts')}>
      {quotes.map((item) => {
        const isOpen = openId === item.id;
        return (
          <span key={item.id} className="composer-quote-token" data-open={isOpen ? '1' : '0'}>
            <button
              type="button"
              className="composer-quote-body"
              aria-expanded={isOpen}
              title={isOpen ? tr('收起引用', 'Hide quote') : tr('查看完整引用', 'Show full quote')}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => setOpenId(isOpen ? null : item.id)}
            >
              <span className="composer-quote-mark" aria-hidden="true">
                “
              </span>
              <span className="composer-quote-preview">{quoteSingleLinePreview(item.text)}</span>
            </button>
            <button
              type="button"
              className="composer-quote-dismiss"
              aria-label={tr('移除引用', 'Remove quote')}
              title={tr('移除引用', 'Remove quote')}
              disabled={disabled}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => {
                if (isOpen) setOpenId(null);
                onRemove(item.id);
              }}
            >
              <Icon name="close" size={11} />
            </button>
          </span>
        );
      })}
    </span>
  );
}

function UserSlashChip({
  name,
  canonical,
  description,
  provider,
  solo = false,
}: {
  name: string;
  canonical: string;
  description?: string;
  provider?: string;
  solo?: boolean;
}) {
  const triggerRef = useRef<HTMLSpanElement>(null);
  const timerRef = useRef<number | null>(null);
  const [open, setOpen] = useState(false);
  const [place, setPlace] = useState<{ left: number; top: number; side: 'top' | 'bottom' }>({
    left: 0,
    top: 0,
    side: 'top',
  });

  const measure = useCallback(() => {
    const rect = triggerRef.current?.getBoundingClientRect();
    if (!rect) return;
    const maxWidth = Math.min(340, window.innerWidth - 24);
    const side: 'top' | 'bottom' = rect.top < 72 ? 'bottom' : 'top';
    const left = Math.max(12, Math.min(rect.left, window.innerWidth - maxWidth - 12));
    const top = side === 'top' ? rect.top - 8 : rect.bottom + 8;
    setPlace({ left, top, side });
  }, []);

  const show = () => {
    if (!description) return;
    if (timerRef.current) window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => {
      measure();
      setOpen(true);
    }, 120);
  };

  const hide = () => {
    if (timerRef.current) window.clearTimeout(timerRef.current);
    timerRef.current = null;
    setOpen(false);
  };

  useEffect(
    () => () => {
      if (timerRef.current) window.clearTimeout(timerRef.current);
    },
    [],
  );

  return (
    <>
      <span
        ref={triggerRef}
        className="msg-user-slash"
        data-command={canonical}
        data-provider={provider || undefined}
        data-solo={solo ? '1' : undefined}
        tabIndex={description ? 0 : undefined}
        role="note"
        aria-label={description ? `/${name}: ${description}` : `/${name}`}
        onPointerEnter={show}
        onPointerLeave={hide}
        onPointerDown={hide}
        onFocus={show}
        onBlur={hide}
      >
        <Icon name={canonical === 'swarm' ? 'squads' : 'bolt'} size={13} className="msg-user-slash-icon" />
        <span className="msg-user-slash-name">{name}</span>
      </span>
      {open && description
        ? createPortal(
            <span
              className="msg-user-slash-tip"
              role="tooltip"
              data-provider={provider || undefined}
              data-side={place.side}
              style={{
                left: place.left,
                top: place.top,
                transform: place.side === 'top' ? 'translateY(-100%)' : undefined,
              }}
            >
              {description}
            </span>,
            document.body,
          )
        : null}
    </>
  );
}

/** `tip` replaces the Swarm-slot wording when the capsule stands for something else (e.g. a Call). */
export function UserMentionChip({ mention, tip }: { mention: SentMentionInfo; tip?: string }) {
  useLocale();
  const triggerRef = useRef<HTMLSpanElement>(null);
  const timerRef = useRef<number | null>(null);
  const [open, setOpen] = useState(false);
  const [place, setPlace] = useState<{ left: number; top: number; side: 'top' | 'bottom' }>({
    left: 0,
    top: 0,
    side: 'top',
  });

  const face = pixelMascotUrl(mention.provider);
  const effortLabel = mention.effort || null;
  const metaText = [mention.model ?? null, effortLabel].filter(Boolean).join(' · ');
  const providerName = providerLabel[mention.provider] ?? mention.provider;
  const tipText = tip ?? (metaText
    ? tr(
        '已授权 Agent 槽位 · {provider} · {meta}',
        'Authorized Agent slot · {provider} · {meta}',
        { provider: providerName, meta: metaText },
      )
    : tr(
        '已授权 Agent 槽位 · {provider}',
        'Authorized Agent slot · {provider}',
        { provider: providerName },
      ));

  const measure = useCallback(() => {
    const rect = triggerRef.current?.getBoundingClientRect();
    if (!rect) return;
    const maxWidth = Math.min(340, window.innerWidth - 24);
    const side: 'top' | 'bottom' = rect.top < 72 ? 'bottom' : 'top';
    const left = Math.max(12, Math.min(rect.left, window.innerWidth - maxWidth - 12));
    const top = side === 'top' ? rect.top - 8 : rect.bottom + 8;
    setPlace({ left, top, side });
  }, []);

  const show = () => {
    if (timerRef.current) window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => {
      measure();
      setOpen(true);
    }, 120);
  };

  const hide = () => {
    if (timerRef.current) window.clearTimeout(timerRef.current);
    timerRef.current = null;
    setOpen(false);
  };

  useEffect(
    () => () => {
      if (timerRef.current) window.clearTimeout(timerRef.current);
    },
    [],
  );

  return (
    <>
      <span
        ref={triggerRef}
        className="msg-user-mention"
        data-provider={mention.provider || undefined}
        tabIndex={0}
        role="note"
        aria-label={`@${mention.label}: ${tipText}`}
        onPointerEnter={show}
        onPointerLeave={hide}
        onPointerDown={hide}
        onFocus={show}
        onBlur={hide}
      >
        {face ? (
          <img className="msg-user-mention-face" src={face} alt="" draggable={false} />
        ) : null}
        <span className="msg-user-mention-name">{(face ? '' : '@') + mention.label}</span>
        {metaText ? <span className="msg-user-mention-meta">{metaText}</span> : null}
      </span>
      {open
        ? createPortal(
            <span
              className="msg-user-slash-tip msg-user-mention-tip"
              role="tooltip"
              data-provider={mention.provider || undefined}
              data-side={place.side}
              style={{
                left: place.left,
                top: place.top,
                transform: place.side === 'top' ? 'translateY(-100%)' : undefined,
              }}
            >
              {tipText}
            </span>,
            document.body,
          )
        : null}
    </>
  );
}

/**
 * A sent user message: its text (see `UserQuotedMessageBody`) followed by the folders it
 * referenced by path, shown as chips rather than the tagged block the Agent reads.
 */
export function UserQuotedMessage(props: {
  text: string;
  provider?: string;
  slashCommands?: readonly SentSlashCommandInfo[];
  mentions?: readonly SentMentionInfo[];
}) {
  const { text, paths } = splitDirectoryRefs(props.text);
  if (!paths.length) return <UserQuotedMessageBody {...props} />;
  return (
    <>
      {text ? <UserQuotedMessageBody {...props} text={text} /> : null}
      <UserDirectoryRefs paths={paths} />
    </>
  );
}

export function UserDirectoryRefs({ paths }: { paths: readonly string[] }) {
  useLocale();
  return (
    <span className="msg-user-dirs" role="list" aria-label={tr('引用的文件夹', 'Referenced folders')}>
      {paths.map((value) => (
        <span key={value} role="listitem" className="msg-user-dir" title={value}>
          <Icon name="folder" size={13} />
          <b>{directoryBaseName(value)}</b>
        </span>
      ))}
    </span>
  );
}

/**
 * Renders leading slash commands, `@Agent` Swarm mention capsules, and quoted blocks inside a sent
 * user message bubble in their exact narrative order.
 */
function UserQuotedMessageBody({
  text,
  provider,
  slashCommands,
  mentions,
}: {
  text: string;
  provider?: string;
  slashCommands?: readonly SentSlashCommandInfo[];
  mentions?: readonly SentMentionInfo[];
}) {
  const locale = useLocale();
  const [expanded, setExpanded] = useState<Record<number, boolean>>({});
  const slash = parseSentSlashCommand(text, slashCommands, locale);
  const bodyText = slash ? slash.rest : text;
  const segments = bodyText ? parseQuotedMessageSegments(bodyText) : [];
  const hasQuote = segments.some((seg) => seg.type === 'quote');

  useEffect(() => {
    setExpanded({});
  }, [text]);

  const renderTextWithMentions = (body: string) => {
    if (!mentions || mentions.length === 0 || !body) return body;
    const parts = splitTextWithSentMentions(body, mentions);
    if (parts.length === 1 && parts[0]?.type === 'text') return body;
    return parts.map((part, idx) =>
      part.type === 'mention' ? (
        <UserMentionChip key={`m-${idx}-${part.mention.label}`} mention={part.mention} />
      ) : (
        <Fragment key={`t-${idx}`}>{part.text}</Fragment>
      ),
    );
  };

  if (!hasQuote) {
    if (!slash) {
      return <>{renderTextWithMentions(text)}</>;
    }
    if (!slash.rest) {
      return (
        <UserSlashChip
          name={slash.name}
          canonical={slash.canonical}
          description={slash.description}
          provider={provider}
          solo
        />
      );
    }
    if (slash.separatedByNewline) {
      return (
        <div className="msg-user-flow" data-solo="0">
          <div className="msg-user-slash-row">
            <UserSlashChip
              name={slash.name}
              canonical={slash.canonical}
              description={slash.description}
              provider={provider}
              solo
            />
          </div>
          <div className="msg-user-text-body">{renderTextWithMentions(slash.rest)}</div>
        </div>
      );
    }
    return (
      <>
        <UserSlashChip
          name={slash.name}
          canonical={slash.canonical}
          description={slash.description}
          provider={provider}
        />
        {renderTextWithMentions(slash.rest)}
      </>
    );
  }

  const inlineSlashInFirstText = Boolean(
    slash && !slash.separatedByNewline && segments[0]?.type === 'text',
  );

  return (
    <div
      className="msg-user-flow"
      data-solo={!slash && segments.every((seg) => seg.type === 'quote') ? '1' : '0'}
    >
      {slash && !inlineSlashInFirstText ? (
        <div className="msg-user-slash-row">
          <UserSlashChip
            name={slash.name}
            canonical={slash.canonical}
            description={slash.description}
            provider={provider}
            solo
          />
        </div>
      ) : null}
      {segments.map((seg, index) => {
        if (seg.type === 'text') {
          return (
            <div key={`t-${index}`} className="msg-user-text-body">
              {inlineSlashInFirstText && index === 0 && slash ? (
                <UserSlashChip
                  name={slash.name}
                  canonical={slash.canonical}
                  description={slash.description}
                  provider={provider}
                />
              ) : null}
              {renderTextWithMentions(seg.text)}
            </div>
          );
        }
        const isLong = quoteHasMultiLineOrLongText(seg.text, 72);
        const isOpen = !!expanded[index];
        return (
          <button
            key={`q-${index}`}
            type="button"
            className="msg-user-quote"
            data-expandable={isLong ? '1' : '0'}
            aria-expanded={isLong ? isOpen : undefined}
            title={
              isLong
                ? isOpen
                  ? tr('点击收起引用', 'Click to collapse quote')
                  : tr('点击展开完整引用', 'Click to expand full quote')
                : undefined
            }
            onClick={() => {
              if (!isLong) return;
              setExpanded((previous) => ({ ...previous, [index]: !previous[index] }));
            }}
          >
            <span className="msg-user-quote-mark" aria-hidden="true">
              “
            </span>
            <span className="msg-user-quote-text" data-expanded={isOpen ? '1' : '0'}>
              {seg.text}
            </span>
          </button>
        );
      })}
    </div>
  );
}

function elementFromNode(node: Node | null): HTMLElement | null {
  if (!node) return null;
  if (node instanceof HTMLElement) return node;
  return node.parentElement;
}

function isSelectableMessageNode(node: Node | null, container: HTMLElement): boolean {
  const el = elementFromNode(node);
  if (!el || !container.contains(el)) return false;
  if (el.closest('input, textarea, select, button, [contenteditable="true"], .msg-agent-actions, .msg-user-meta, .msg-agent-head, .msg-user-slash, .msg-user-mention')) {
    return false;
  }
  return !!el.closest('.msg-body, .msg-user-bubble, .timeline-message, .assistant-output-part, .reply-segment, .md');
}

export function captureMessageSelection(container: HTMLElement): {
  capture: SelectionQuoteCapture;
  range: Range;
} | null {
  const selection = window.getSelection();
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) return null;
  if (
    !isSelectableMessageNode(selection.anchorNode, container) ||
    !isSelectableMessageNode(selection.focusNode, container)
  ) {
    return null;
  }
  const text = normalizeQuoteText(selection.toString());
  if (!text) return null;
  const range = selection.getRangeAt(0).cloneRange();
  if (!selectionExtent(range)) return null;

  const anchorEl = elementFromNode(selection.anchorNode);
  const turnEl = anchorEl?.closest<HTMLElement>('[data-turn-id]');
  const turnId = turnEl?.dataset.turnId || undefined;
  const role: 'user' | 'assistant' | undefined = anchorEl?.closest('.msg-user')
    ? 'user'
    : anchorEl?.closest('.msg-agent, .timeline-message, .assistant-output-part')
      ? 'assistant'
      : undefined;

  return {
    capture: {
      text,
      ...(turnId ? { turnId } : {}),
      ...(role ? { role } : {}),
    },
    range,
  };
}

/**
 * Floating `[ Quote Ctrl+L | Side Question Ctrl+E ]` pill anchored near the selected message text.
 * It stays with the selection while the log scrolls, and hides only while no selected line is in view.
 */
export function TextSelectionQuotePopover({
  containerRef,
  enabled,
  onQuote,
  onSideQuestion,
}: {
  containerRef: React.RefObject<HTMLElement | null>;
  enabled: boolean;
  onQuote: (capture: SelectionQuoteCapture) => void;
  onSideQuestion: (capture: SelectionQuoteCapture) => void;
}) {
  useLocale();
  const [active, setActive] = useState<{
    capture: SelectionQuoteCapture;
    range: Range;
  } | null>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const activeRef = useRef(active);
  activeRef.current = active;
  const onQuoteRef = useRef(onQuote);
  onQuoteRef.current = onQuote;
  const onSideQuestionRef = useRef(onSideQuestion);
  onSideQuestionRef.current = onSideQuestion;

  const clearSelectionAndClose = () => {
    setActive(null);
    try {
      window.getSelection()?.removeAllRanges();
    } catch {
      /* Ignore selection clear errors. */
    }
  };

  useEffect(() => {
    if (!enabled) {
      setActive(null);
      return;
    }

    let frame = 0;
    const evaluate = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const container = containerRef.current;
        if (!container) {
          setActive(null);
          return;
        }
        const next = captureMessageSelection(container);
        setActive((previous) => (previous && next && sameRange(previous.range, next.range) ? previous : next));
      });
    };

    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (popoverRef.current && target && popoverRef.current.contains(target)) return;
      if (isScrollbarPress(event)) return;
      if (activeRef.current) setActive(null);
    };

    const onMouseUp = (event: MouseEvent) => {
      const target = event.target as Node | null;
      if (popoverRef.current && target && popoverRef.current.contains(target)) return;
      const container = containerRef.current;
      if (!container) return;
      evaluate();
    };

    const onKeyUp = (event: KeyboardEvent) => {
      if (
        event.shiftKey &&
        ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)
      ) {
        evaluate();
      }
    };

    const onSelectionChange = () => {
      const selection = window.getSelection();
      if (!selection || selection.isCollapsed) {
        setActive(null);
      }
    };

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && activeRef.current) {
        // A check still queued by the last mouseup would open it again.
        cancelAnimationFrame(frame);
        setActive(null);
        return;
      }
      const mod = isMac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
      if (!mod || event.altKey || event.shiftKey) return;
      const key = event.key.toLowerCase();
      if (key !== 'l' && key !== 'e') return;
      const container = containerRef.current;
      if (!container) return;
      const current = activeRef.current ?? captureMessageSelection(container);
      if (!current) return;
      event.preventDefault();
      event.stopPropagation();
      const capture = current.capture;
      clearSelectionAndClose();
      if (key === 'l') onQuoteRef.current(capture);
      else onSideQuestionRef.current(capture);
    };

    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('mouseup', onMouseUp, true);
    document.addEventListener('keyup', onKeyUp, true);
    document.addEventListener('selectionchange', onSelectionChange);
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener('pointerdown', onPointerDown, true);
      document.removeEventListener('mouseup', onMouseUp, true);
      document.removeEventListener('keyup', onKeyUp, true);
      document.removeEventListener('selectionchange', onSelectionChange);
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [enabled, containerRef]);

  useLayoutEffect(() => {
    const container = containerRef.current;
    if (!enabled || !active || !container) return;
    let side: ToolbarSide | undefined;
    // Written straight to the element: a render per scroll event would trail behind the text.
    const place = () => {
      const pop = popoverRef.current;
      if (!pop) return;
      const extent = selectionExtent(active.range);
      const spot = extent && placeSelectionToolbar(
        extent,
        readableView(container),
        { width: pop.offsetWidth, height: pop.offsetHeight },
        side,
      );
      side = spot?.side;
      pop.dataset.away = spot ? '0' : '1';
      if (!spot) return;
      pop.style.left = `${spot.left}px`;
      pop.style.top = `${spot.top}px`;
    };
    place();
    // Capture also hears code blocks and tables that scroll inside the log.
    container.addEventListener('scroll', place, { capture: true, passive: true });
    window.addEventListener('resize', place);
    // Panels, the composer and unfolding steps move the text without a scroll.
    const resized = new ResizeObserver(place);
    resized.observe(container);
    for (const child of container.children) resized.observe(child);
    return () => {
      container.removeEventListener('scroll', place, { capture: true });
      window.removeEventListener('resize', place);
      resized.disconnect();
    };
  }, [active, enabled, containerRef]);

  if (!enabled || !active) return null;

  const quoteKey = isMac ? '⌘L' : 'Ctrl+L';
  const sideKey = isMac ? '⌘E' : 'Ctrl+E';

  return createPortal(
    <div
      ref={popoverRef}
      className="quote-selection-popover"
      role="toolbar"
      aria-label={tr('选中内容操作', 'Selection actions')}
      onMouseDown={(event) => event.preventDefault()}
    >
      <button
        type="button"
        className="quote-selection-btn"
        onClick={() => {
          const capture = active.capture;
          clearSelectionAndClose();
          onQuote(capture);
        }}
      >
        <span>{tr('引用', 'Quote')}</span>
        <span className="quote-selection-kbd">{quoteKey}</span>
      </button>
      <span className="quote-selection-divider" aria-hidden="true" />
      <button
        type="button"
        className="quote-selection-btn"
        onClick={() => {
          const capture = active.capture;
          clearSelectionAndClose();
          onSideQuestion(capture);
        }}
      >
        <span>{tr('旁路提问', 'Side Question')}</span>
        <span className="quote-selection-kbd">{sideKey}</span>
      </button>
    </div>,
    document.body,
  );
}
