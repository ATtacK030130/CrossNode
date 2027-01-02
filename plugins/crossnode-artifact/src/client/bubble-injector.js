/**
 * Minimal static bubble card injector for CrossNode 0.6.3 (M1a / E10 real-shell fix / M2a fence takeover).
 *
 * Real CrossNode 0.6.3 DOM contract (verified against dist/workbench chunks):
 * - Path A (timeline):  div.chat-turn[data-turn-id] > .turn-timeline > .timeline-message[data-final="1"] > .assistant-output-part
 * - Path B (output v1): div.chat-turn[data-turn-id] > article.msg-agent > .assistant-output > .assistant-output-replies > .assistant-output-part
 * - Path C (legacy Bu): div.chat-turn[data-turn-id] > (article.msg-agent >) .msg-body-wrap (may contain .smooth-height > .smooth-height-content > .msg-body[.is-clipped])
 *
 * Hard constraints:
 * - Independent kill switch (settings.bubbleInjectionEnabled).
 * - Fail-closed circuit breaker: selector/DOM errors trip breaker and stop touching chat DOM.
 * - Role-scoped scanning ONLY: never blind turn-wide scans; excludes .msg-user, native question cards,
 *   .assistant-process/.assistant-process-list, .turn-steps/.turn-work, [data-progress="1"], non-final .timeline-message.
 * - Inserts strictly AFTER the owning assistant content anchor (outside .msg-body.is-clipped in legacy path).
 * - Idempotent per (turnId, anchorKey, signature) — zero duplicate cards, zero cross-talk on fast scroll/route switch.
 * - ZERO innerHTML: all DOM nodes created with createElement + textContent.
 * - ZERO video, ZERO constant animation, ZERO primary action button, ZERO pending red dot.
 * - Streaming / unclosed fence -> inert placeholder only (never calls RESOLVE_POINTER while live).
 * - Malformed / missing file -> compact error card + copyable fix prompt + manual recheck (never auto-retries).
 *
 * M2a fence takeover state machine:
 * - Folding is NON-DESTRUCTIVE: we only ever add/remove data-cn-art-folded / data-cn-art-user-expanded
 *   attributes on the single owning <figure class="md-pre">. React nodes are never removed, moved or re-parented.
 * - Fold requires ALL of: parsed.ok && parsed.strictlyFoldable === true && host RESOLVE_POINTER ok &&
 *   host explicitly returned foldable === true && DOM re-verification && card already inserted && post-await re-validation.
 * - Any failure / unclosed / malformed / missing / cross-checkout / switch off / route change / virtual-list reuse /
 *   card gone / breaker / first exception / dispose immediately restores the original fence.
 * - Clicking any injected card element never counts as approval.
 */

import {
  ERROR_CODES,
  FENCE_LANGS,
  HOST_METHODS,
  INLINE_COLLAPSE_THRESHOLDS,
  PLUGIN_BUILD_TAG,
  PLUGIN_VERSION,
  RENDERABLE_TYPES,
  normalizeProviderKey,
} from '../shared/contracts.mjs';
import {
  formatFailureDegradation,
  normalizeFailureCode,
  parseArtifactFence,
} from '../shared/protocol.mjs';
import { formatPanelStatusPresentation, OFFLINE_HINT_TITLE } from '../shared/ui-copy.mjs';
import { createGallery, mountAttachmentGrid } from './gallery.js';
import { mountDeclarativeArtifact } from './declarative-renderer.js';
import { mountLiveIsolatedArtifact } from './live-renderer.js';
import { humanizeArtifactId, sanitizePlainDisplayText } from '../shared/metadata.mjs';
import { createProviderBadgeDom, resolveProviderVisual } from './style-theme.js';

const SLOT_CLASS = 'cn-art-bubble-slot';
/** 兼容旧版容器类名：新 slot 与旧 deck 都必须被扫描 / 清理 / 排除逻辑覆盖。 */
const LEGACY_DECK_CLASS = 'cn-art-bubble-deck';
const INJECTED_CONTAINER_CLASS = SLOT_CLASS;
const INJECTED_CONTAINER_SELECTOR = '.cn-art-bubble-slot, .cn-art-bubble-deck';
const MAX_CONSECUTIVE_ERRORS = 3;
const REASON_PILL_CLASS = 'cn-art-bubble-reason';

const FOLDED_ATTR = 'data-cn-art-folded';
const USER_EXPANDED_ATTR = 'data-cn-art-user-expanded';
const FOLDED_SELECTOR = '.md-pre[data-cn-art-folded]';
const TOGGLE_BTN_CLASS = 'cn-art-toggle-fence';
const DEGRADE_LINE_CLASS = 'cn-art-bubble-degrade';
const BAD_POINTER_SOURCE_CLASS = 'cn-art-bad-pointer-source';
const CONVERT_BAR_CLASS = 'cn-art-convert-bar';
const CONVERT_BTN_CLASS = 'cn-art-convert-btn';
const CONVERTIBLE_LANGS = new Set(['html', 'htm', 'svg', 'mermaid', 'mmd', 'markdown', 'md', 'json']);
const CONVERT_MIN_LINES = 5;
const CONVERT_MIN_CHARS = 180;
const REPLY_ICON_CLASS = 'cn-art-reply-convert-btn';

/* ================= M2b：气泡内直接渲染 / 长内容折叠 / 有界懒挂载 ================= */

const INLINE_HEAD_CLASS = 'cn-art-inline-head';
const INLINE_BODY_CLASS = 'cn-art-inline-body';
const INLINE_BODY_EXPANDED_CLASS = 'cn-art-inline-body--expanded';
const INLINE_BODY_COLLAPSED_CLASS = 'cn-art-inline-body--collapsed';
const INLINE_FRAME_CLASS = 'cn-art-inline-frame';
const INLINE_FADE_CLASS = 'cn-art-inline-fade';
const INLINE_EXPAND_BAR_CLASS = 'cn-art-inline-expand-bar';
const INLINE_EXPAND_BTN_CLASS = 'cn-art-inline-expand-btn';
const INLINE_DEGRADE_BAR_CLASS = 'cn-art-inline-degrade-bar';
const INLINE_FALLBACK_CLASS = 'cn-art-inline-fallback';
const INLINE_SOURCE_CLASS = 'cn-art-inline-source';
const INLINE_LAZY_ATTR = 'data-cn-art-lazy';
const ZOOM_BTN_CLASS = 'cn-art-zoom-btn';
const SOURCE_TOGGLE_CLASS = 'cn-art-source-toggle';
const CANVAS_TOGGLE_CLASS = 'cn-art-canvas-toggle';
const EXPANDED_STORE_KEY = 'cn-art-inline-expanded-v1';
const EXPANDED_STATE_LIMIT = 200;
const INLINE_RESULT_LIMIT = 64;
const INLINE_ROOT_MARGIN = '400px 0px';
const CANVAS_MODE_CYCLE = Object.freeze(['follow', 'light', 'dark']);
const CANVAS_MODE_LABEL = Object.freeze({ follow: '跟随', light: '亮色', dark: '暗色' });

function createEl(doc, tag, className, text = null) {
  const el = doc.createElement(tag);
  if (className) el.className = className;
  if (text !== null && text !== undefined) el.textContent = String(text);
  return el;
}

function hasClass(el, cls) {
  if (!el) return false;
  if (typeof el.classList?.contains === 'function') {
    return el.classList.contains(cls);
  }
  const raw = typeof el.className === 'string' ? el.className : (el.getAttribute?.('class') || '');
  return raw.split(/\s+/).includes(cls);
}

function hasAttr(el, name) {
  if (!el) return false;
  if (typeof el.hasAttribute === 'function') return el.hasAttribute(name);
  const val = el.getAttribute?.(name);
  return val !== null && val !== undefined;
}

function getAttr(el, name) {
  if (!el) return null;
  try {
    if (typeof el.getAttribute === 'function') return el.getAttribute(name);
  } catch {
    // ignore
  }
  return null;
}

function setAttr(el, name, value) {
  if (!el || typeof el.setAttribute !== 'function') return;
  try {
    el.setAttribute(name, String(value));
  } catch {
    // ignore
  }
}

function removeAttr(el, name) {
  if (!el) return;
  try {
    if (typeof el.removeAttribute === 'function') {
      el.removeAttribute(name);
      return;
    }
    if (el.attributes && typeof el.attributes.delete === 'function') {
      el.attributes.delete(name);
    }
  } catch {
    // ignore
  }
}

function getTagUpper(el) {
  return typeof el?.tagName === 'string' ? el.tagName.toUpperCase() : '';
}

function readText(el) {
  const text = el?.textContent;
  return typeof text === 'string' ? text : '';
}

/** 只归一换行，绝不 trim —— 折叠判定必须看到宿主原始代码文本。 */
function normalizeNewlines(value) {
  return typeof value === 'string' ? value.replace(/\r\n?/g, '\n') : '';
}

function queryAll(el, selector) {
  if (!el || typeof el.querySelectorAll !== 'function') return [];
  try {
    const list = el.querySelectorAll(selector);
    if (!list || typeof list.length !== 'number') return [];
    return Array.from(list);
  } catch {
    return [];
  }
}

function formatByteSize(bytes) {
  if (!Number.isFinite(bytes) || bytes < 0) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function copyTextSafe(text, cn, okMessage = '已复制纠错提示') {
  try {
    if (globalThis.navigator?.clipboard?.writeText) {
      globalThis.navigator.clipboard.writeText(text).then(
        () => cn?.toast?.(okMessage, 'ok'),
        () => cn?.toast?.('复制失败，请手动复制', 'bad'),
      );
      return;
    }
  } catch {
    // ignore
  }
  cn?.toast?.('当前环境不支持自动剪贴板写入', 'info');
}

function isQuestionOrElicitationNode(el) {
  if (!el) return false;
  return Boolean(
    hasAttr(el, 'data-question-card') ||
    hasClass(el, 'question-card') ||
    hasClass(el, 'question-entry') ||
    hasClass(el, 'user-question-entry') ||
    hasClass(el, 'user-question-entry--async') ||
    hasClass(el, 'user-question-card') ||
    hasClass(el, 'user-question-card--async') ||
    hasAttr(el, 'data-question-id') ||
    hasAttr(el, 'data-async-question') ||
    hasAttr(el, 'data-elicitation-id') ||
    hasClass(el, 'elicitation-entry') ||
    hasClass(el, 'elicitation-card'),
  );
}

// 只用简单选择器（无后代/子代组合），保证在严格选择器引擎与简化 DOM 替身里语义一致。
const QUESTION_CARD_SELECTOR =
  '[data-question-card], .question-card, .question-entry, .user-question-entry, .user-question-entry--async, .user-question-card, .user-question-card--async, [data-question-id], [data-async-question], [data-elicitation-id], .elicitation-entry, .elicitation-card';

function isTurnStreamingDom(turnEl) {
  return Boolean(
    turnEl?.getAttribute?.('data-streaming') === 'true' ||
    hasClass(turnEl, 'is-streaming') ||
    turnEl?.querySelector?.('.is-streaming, [data-streaming="true"]'),
  );
}

/**
 * Walk ancestors of a `.md-pre-lang` node up to `turnEl` (inclusive) to determine:
 * 1) whether it is inside an excluded region (user/question/process/steps/progress/non-final),
 * 2) which confirmed CrossNode 0.6.3 assistant reply path owns it (`timeline` | `output` | `legacy`),
 * 3) the exact safe insertion anchor element and streaming state.
 */
function classifyFenceInTurn(langEl, turnEl) {
  let preWrap = null;
  let timelineMessageEl = null;
  let turnTimelineEl = null;
  let assistantOutputPartEl = null;
  let assistantRepliesEl = null;
  let assistantOutputEl = null;
  let msgBodyWrapEl = null;
  let msgAgentEl = null;

  let cur = langEl;
  while (cur) {
    if (hasClass(cur, SLOT_CLASS) || hasClass(cur, LEGACY_DECK_CLASS)) {
      return { excluded: true, reason: 'injected_deck' };
    }
    if (hasClass(cur, 'msg-user')) {
      return { excluded: true, reason: 'user_message' };
    }
    if (isQuestionOrElicitationNode(cur)) {
      return { excluded: true, reason: 'question_card' };
    }
    if (hasClass(cur, 'assistant-process') || hasClass(cur, 'assistant-process-list')) {
      return { excluded: true, reason: 'assistant_process' };
    }
    if (hasClass(cur, 'turn-steps') || hasClass(cur, 'turn-work')) {
      return { excluded: true, reason: 'turn_steps' };
    }

    if (!preWrap && (hasClass(cur, 'md-pre') || hasClass(cur, 'md-code-block') || getTagUpper(cur) === 'PRE')) {
      preWrap = cur;
    }
    if (!timelineMessageEl && hasClass(cur, 'timeline-message')) {
      timelineMessageEl = cur;
    }
    if (!turnTimelineEl && hasClass(cur, 'turn-timeline')) {
      turnTimelineEl = cur;
    }
    if (!assistantOutputPartEl && hasClass(cur, 'assistant-output-part')) {
      assistantOutputPartEl = cur;
    }
    if (!assistantRepliesEl && hasClass(cur, 'assistant-output-replies')) {
      assistantRepliesEl = cur;
    }
    if (!assistantOutputEl && hasClass(cur, 'assistant-output')) {
      assistantOutputEl = cur;
    }
    if (!msgBodyWrapEl && hasClass(cur, 'msg-body-wrap')) {
      msgBodyWrapEl = cur;
    }
    if (!msgAgentEl && getTagUpper(cur) === 'ARTICLE' && hasClass(cur, 'msg-agent')) {
      msgAgentEl = cur;
    }

    if (cur === turnEl) break;
    cur = cur.parentElement || cur.parentNode || null;
  }

  // Also check ancestors above turnEl for question-card / elicitation container
  let outer = turnEl?.parentElement || turnEl?.parentNode || null;
  while (outer) {
    if (isQuestionOrElicitationNode(outer)) {
      return { excluded: true, reason: 'question_card' };
    }
    outer = outer.parentElement || outer.parentNode || null;
  }

  // Timeline message strict role & finality filter
  if (timelineMessageEl) {
    if (timelineMessageEl.getAttribute?.('data-progress') === '1') {
      return { excluded: true, reason: 'timeline_progress' };
    }
    if (timelineMessageEl.getAttribute?.('data-final') !== '1') {
      return { excluded: true, reason: 'timeline_non_final' };
    }
  }

  const effectivePreWrap = preWrap || langEl.parentElement || langEl.parentNode;
  const isLiveFence = Boolean(effectivePreWrap?.querySelector?.('.md-pre-live'));
  const turnStreaming = isTurnStreamingDom(turnEl);

  // Path A: Real CrossNode 0.6.3 timeline final reply (requires full chain: .turn-timeline > .timeline-message[data-final="1"] > .assistant-output-part)
  if (turnTimelineEl && timelineMessageEl && assistantOutputPartEl) {
    const isTimelineLive = turnTimelineEl.getAttribute?.('data-live') === '1';
    if (!(assistantOutputPartEl.parentElement || assistantOutputPartEl.parentNode)) {
      return { excluded: true, reason: 'missing_anchor_parent' };
    }
    const msgId = assistantOutputPartEl.getAttribute?.('data-message-id') || '';
    return {
      excluded: false,
      pathKind: 'timeline',
      anchorEl: assistantOutputPartEl,
      anchorKey: `timeline:${msgId || 'final'}`,
      preWrap: effectivePreWrap,
      isStreaming: Boolean(isTimelineLive || isLiveFence || turnStreaming),
    };
  }

  // Path B: Real CrossNode 0.6.3 structured output v1 (requires full chain: article.msg-agent > .assistant-output > .assistant-output-replies > .assistant-output-part)
  if (msgAgentEl && assistantOutputEl && assistantRepliesEl && assistantOutputPartEl) {
    const outputStatus = (assistantOutputEl.getAttribute?.('data-output-status') || '').toLowerCase();
    // Only completed output is settled; streaming/interrupted/unknown stay inert placeholders and never call RESOLVE_POINTER
    const isUnsettledOutput = outputStatus !== 'completed';
    if (!(assistantOutputPartEl.parentElement || assistantOutputPartEl.parentNode)) {
      return { excluded: true, reason: 'missing_anchor_parent' };
    }
    const msgId = assistantOutputPartEl.getAttribute?.('data-message-id') || '';
    return {
      excluded: false,
      pathKind: 'output',
      anchorEl: assistantOutputPartEl,
      anchorKey: `output:${msgId || 'part'}`,
      preWrap: effectivePreWrap,
      isStreaming: Boolean(isUnsettledOutput || isLiveFence || turnStreaming),
    };
  }

  // Path C: Legacy plain-text Bu fallback (requires article.msg-agent > .msg-body-wrap; tolerates .smooth-height > .smooth-height-content inside)
  if (msgAgentEl && msgBodyWrapEl) {
    if (!(msgBodyWrapEl.parentElement || msgBodyWrapEl.parentNode)) {
      return { excluded: true, reason: 'missing_anchor_parent' };
    }
    return {
      excluded: false,
      pathKind: 'legacy',
      anchorEl: msgBodyWrapEl,
      anchorKey: 'legacy:wrap',
      preWrap: effectivePreWrap,
      isStreaming: Boolean(isLiveFence || turnStreaming),
    };
  }

  // Any fence outside the 3 positively-verified real CrossNode 0.6.3 assistant reply chains is strictly ignored
  return { excluded: true, reason: 'outside_assistant_area' };
}

/**
 * Inspects a single chat turn DOM element for custom `cn-artifact` / `crossnode-artifact` fences
 * strictly within confirmed CrossNode 0.6.3 assistant reply regions.
 * CrossNode 0.6.3 drops unknown `data-lang` on `<figure class="md-pre">` but preserves visible text inside `.md-pre-lang`.
 *
 * M2a: the raw (untrimmed) code text is kept so the strict foldability verdict can see the host text verbatim.
 */
export function scanTurnElementForFences(turnEl, { collectStats = false } = {}) {
  const found = [];
  const excluded = [];
  if (!turnEl || typeof turnEl.querySelectorAll !== 'function') {
    return collectStats ? { found, excluded } : found;
  }

  // Never touch native question card / elicitation containers
  if (isQuestionOrElicitationNode(turnEl) || turnEl.closest?.(QUESTION_CARD_SELECTOR)) {
    return collectStats ? { found, excluded } : found;
  }

  const langNodes = queryAll(turnEl, '.md-pre-lang');
  let index = 0;
  for (const langEl of langNodes) {
    const rawLang = readText(langEl).trim();
    const langTokens = rawLang.toLowerCase().split(/\s+/).filter(Boolean);
    const lang = langTokens[0] || '';
    if (!FENCE_LANGS.includes(lang)) continue;

    // Defense in depth: a fence nested inside a native question card is never touched.
    if (langEl.closest?.(QUESTION_CARD_SELECTOR)) {
      excluded.push({ lang, reason: 'question_card' });
      continue;
    }

    const classification = classifyFenceInTurn(langEl, turnEl);
    if (classification.excluded) {
      excluded.push({ lang, reason: classification.reason });
      continue;
    }

    const preWrap = classification.preWrap;
    const codeEl = queryAll(preWrap, 'code')[0] || preWrap;
    const rawBody = readText(codeEl);
    const parsed = parseArtifactFence(rawLang, rawBody, { closed: !classification.isStreaming });

    found.push({
      index: index++,
      lang,
      rawLang,
      langEl,
      preWrap,
      codeEl,
      body: rawBody,
      rawBody,
      parsed,
      strictlyFoldable: parsed.strictlyFoldable === true,
      foldBlockReason: parsed.foldBlockReason ?? null,
      pathKind: classification.pathKind,
      anchorEl: classification.anchorEl,
      anchorKey: classification.anchorKey,
      isStreaming: classification.isStreaming,
      signature: `${classification.pathKind}:${classification.anchorKey}:${rawLang.toLowerCase()}:${parsed.status}:${parsed.pointer?.id || ''}:${parsed.pointer?.rev || ''}:${rawBody.length}`,
    });
  }

  return collectStats ? { found, excluded } : found;
}

/**
 * 精确核对「对应的那一个 <figure class="md-pre">」：
 * 语言标签、原始代码文本必须与扫描结果一一对应，且不得含流式/截断/更多/未知子节点。
 * 任何不确定一律返回 false —— 宁可不折叠，绝不误藏。
 */
function verifyFenceDomForFold(item) {
  const preWrap = item?.preWrap;
  if (!preWrap) return false;
  if (preWrap.isConnected === false) return false;
  if (!hasClass(preWrap, 'md-pre')) return false;
  if (getAttr(preWrap, 'data-live') === 'true') return false;
  if (queryAll(preWrap, '.md-pre-live').length > 0) return false;
  if (queryAll(preWrap, '[data-live="true"]').length > 0) return false;
  if (queryAll(preWrap, '.file-pane-truncated').length > 0) return false;
  if (queryAll(preWrap, '.md-pre-more').length > 0) return false;

  const codeEls = queryAll(preWrap, 'code');
  if (codeEls.length !== 1) return false;
  const langEls = queryAll(preWrap, '.md-pre-lang');
  if (langEls.length !== 1) return false;

  const langEl = langEls[0];
  const langText = readText(langEl).trim();
  if (langText !== item.rawLang) return false;
  const langTokens = langText.toLowerCase().split(/\s+/).filter(Boolean);
  if ((langTokens[0] || '') !== item.lang) return false;
  if (item.langEl && item.langEl !== langEl) return false;
  if (normalizeNewlines(readText(codeEls[0])) !== normalizeNewlines(item.rawBody)) return false;

  return true;
}

/** 子节点列表：真实 DOM 是 HTMLCollection，各测试替身是数组，统一成数组。 */
function childList(el) {
  const kids = el?.children;
  if (!kids) return [];
  try {
    return Array.from(kids);
  } catch {
    return [];
  }
}

function getPrevElementSibling(el) {
  const parent = el?.parentNode;
  if (!parent) return null;
  const kids = childList(parent);
  const idx = kids.indexOf(el);
  return idx > 0 ? kids[idx - 1] : null;
}

function getNextElementSibling(el) {
  const parent = el?.parentNode;
  if (!parent) return null;
  const kids = childList(parent);
  const idx = kids.indexOf(el);
  return idx >= 0 ? (kids[idx + 1] || null) : null;
}

/** 围栏是否位于被裁切的旧纯文本正文里（.msg-body.is-clipped）。 */
function isInsideClippedBody(el) {
  let cur = el;
  while (cur) {
    if (hasClass(cur, 'msg-body') && hasClass(cur, 'is-clipped')) return true;
    cur = cur.parentElement || cur.parentNode || null;
  }
  return false;
}

// Only a legacy clipped body containing *nothing but the fence* needs
// an external card. Never move a card across prose or another fence.
function resolveSlotMode(item) {
  if (item.pathKind !== 'legacy' || !isInsideClippedBody(item.preWrap)) return 'inplace';
  for (let node = item.preWrap; node && node !== item.anchorEl; node = node.parentNode) {
    const parent = node.parentNode;
    if (!parent) return 'inplace';
    for (const sibling of parent.childNodes || childList(parent)) {
      if (sibling === node || sibling.nodeType === 8 ||
          (sibling.nodeType === 3 && !readText(sibling).trim()) ||
          hasClass(sibling, SLOT_CLASS) || hasClass(sibling, LEGACY_DECK_CLASS) ||
          hasClass(sibling, 'msg-expand')) continue;
      return 'inplace';
    }
  }
  return 'anchor';
}

function collectTurnContainers(turnEl) {
  // A virtualized turn element may be reused with a new data-turn-id.
  return queryAll(turnEl, INJECTED_CONTAINER_SELECTOR).filter(el => {
    let parent = el.parentNode;
    while (parent && parent !== turnEl && !hasClass(parent, 'chat-turn')) parent = parent.parentNode;
    return parent === turnEl;
  });
}

function findTurnSlot(turnEl, slotKey) {
  for (const node of collectTurnContainers(turnEl)) {
    if (getAttr(node, 'data-cn-art-slot') === slotKey) return node;
  }
  return null;
}

/** 就地嵌位铁律：slot 必须仍然紧贴在它自己的那一个围栏之后。 */
function slotMatchesFence(item, slotEl) {
  if (!item || !slotEl) return false;
  const mode = getAttr(slotEl, 'data-cn-art-mode') || 'inplace';
  if (mode === 'anchor') return getPrevElementSibling(slotEl) === item.anchorEl;
  return getPrevElementSibling(slotEl) === item.preWrap;
}

/** 归属原因：宿主明确给出就原样展示，否则按来源码映射成明确中文，绝不静默只写「未认证来源」。 */
const ATTRIBUTION_REASON_MAP = Object.freeze({
  neutral_unverified: '未认证来源·宿主未确认作者',
  hash_drift_unverified: '内容已漂移·作者不可信',
  type_drift_unverified: '类型已漂移·作者不可信',
  unclaimed_drift_history: '关联轮次前内容曾漂移·作者不可信',
  quoted_by_session: '多会话引用·原作者未知',
  disk_scan_unclaimed: '磁盘发现·未关联轮次',
  disk_unclaimed: '磁盘发现·未关联轮次',
  unclaimed_disk_record: '磁盘发现·未关联轮次',
  host_missing_provider: '宿主未返回模型来源',
  unmapped_provider: '宿主未返回可识别的模型来源',
  conversation_lookup_failed: '宿主会话查询失败·作者未确认',
  profile_lookup_failed: '宿主代理解档查询失败·作者未确认',
  ambiguous_profile_provider: '宿主返回多个模型来源·无法唯一确认作者',
  missing_context: '缺少宿主会话上下文·作者未确认',
});

const ATTRIBUTION_FALLBACK_REASON = '宿主未返回模型来源';

function resolveAttributionReason(record) {
  if (!record) return '';
  const detail = typeof record.attributionDetail === 'string' ? record.attributionDetail.trim() : '';
  if (detail) return detail;
  const raw = [record.attributionReason, record.attributionSource]
    .map((v) => (typeof v === 'string' ? v.trim() : ''))
    .find((v) => v.length > 0) || '';
  if (!raw) return ATTRIBUTION_FALLBACK_REASON;
  if (ATTRIBUTION_REASON_MAP[raw]) return ATTRIBUTION_REASON_MAP[raw];
  const lower = raw.toLowerCase();
  if (lower.includes('drift')) return '内容已漂移·作者不可信';
  if (lower.includes('disk')) return '磁盘发现·未关联轮次';
  if (lower.includes('quot') || lower.includes('referenc')) return '多会话引用·原作者未知';
  if (lower.includes('unverified') || lower.includes('unknown')) return '未认证来源·宿主未确认作者';
  return ATTRIBUTION_FALLBACK_REASON;
}

function createSlotElement(doc, { turnId, anchorKey, slotKey, mode, pathKind, slotSig }) {
  const slot = createEl(doc, 'div', `${SLOT_CLASS} ${LEGACY_DECK_CLASS}`);
  setAttr(slot, 'data-cn-art-injected', '1');
  setAttr(slot, 'data-turn-id', turnId);
  setAttr(slot, 'data-cn-art-anchor', anchorKey);
  setAttr(slot, 'data-cn-art-slot', slotKey);
  setAttr(slot, 'data-cn-art-path', pathKind);
  setAttr(slot, 'data-cn-art-mode', mode);
  setAttr(slot, 'data-slot-sig', slotSig);
  setAttr(slot, 'data-deck-sig', slotSig);
  setAttr(slot, 'data-cn-art-build', PLUGIN_BUILD_TAG);
  return slot;
}

/* ---------- M2b 模块级纯函数工具（零 innerHTML / 零外部依赖） ---------- */

function addClassSafe(el, cls) {
  if (!el || !cls) return;
  const raw = typeof el.className === 'string' ? el.className : (getAttr(el, 'class') || '');
  if (raw.split(/\s+/).includes(cls)) return;
  const next = `${raw} ${cls}`.trim();
  if (typeof el.className === 'string') el.className = next;
  else setAttr(el, 'class', next);
}

function removeClassSafe(el, cls) {
  if (!el || !cls) return;
  const raw = typeof el.className === 'string' ? el.className : (getAttr(el, 'class') || '');
  const next = raw.split(/\s+/).filter((x) => x && x !== cls).join(' ');
  if (typeof el.className === 'string') el.className = next;
  else setAttr(el, 'class', next);
}

function clampInt(n, min, max) {
  const v = Math.round(Number(n) || 0);
  return Math.max(min, Math.min(max, v));
}

/** 有界 LRU：任何缓存都绝不允许无界增长。 */
function createBoundedLru(limit) {
  const map = new Map();
  return {
    has: (key) => map.has(key),
    get(key) {
      if (!map.has(key)) return undefined;
      const value = map.get(key);
      map.delete(key);
      map.set(key, value);
      return value;
    },
    set(key, value) {
      if (map.has(key)) map.delete(key);
      map.set(key, value);
      while (map.size > limit) {
        const oldest = map.keys().next().value;
        if (oldest === undefined) break;
        map.delete(oldest);
      }
    },
    delete: (key) => map.delete(key),
    clear: () => map.clear(),
    get size() { return map.size; },
  };
}

/**
 * 展开态记忆：键严格为
 * `${projectId}::${checkoutId}::${conversationId}::${turnId}::${id}::r${rev}::${sha256}`，
 * 换会话 / 换轮次 / 换 rev / 内容变化后的新 sha256 一律不串态。
 * 内存态是唯一权威，sessionStorage 只是尽力而为的镜像（任何异常都静默退化）。
 */
function createExpandedStateStore(storageKey, limit = EXPANDED_STATE_LIMIT) {
  const map = new Map();
  let storage = null;
  try { storage = globalThis.sessionStorage || null; } catch { storage = null; }

  const persist = () => {
    if (!storage) return;
    try { storage.setItem(storageKey, JSON.stringify([...map.keys()])); } catch { /* 镜像失败绝不影响内存态 */ }
  };

  if (storage) {
    try {
      const raw = storage.getItem(storageKey);
      const parsed = raw ? JSON.parse(raw) : null;
      if (Array.isArray(parsed)) {
        for (const key of parsed.slice(-limit)) {
          if (typeof key === 'string' && key) map.set(key, true);
        }
      }
    } catch { /* 损坏镜像直接丢弃 */ }
  }

  return {
    has(key) {
      if (!map.has(key)) return false;
      map.delete(key);
      map.set(key, true);
      return true;
    },
    set(key) {
      if (map.has(key)) map.delete(key);
      map.set(key, true);
      while (map.size > limit) {
        const oldest = map.keys().next().value;
        if (oldest === undefined) break;
        map.delete(oldest);
      }
      persist();
    },
    delete(key) {
      if (map.delete(key)) persist();
    },
    clear() { map.clear(); persist(); },
    get size() { return map.size; },
  };
}

function buildInlineStateKey({ projectId, checkoutId, conversationId, turnId, id, rev, sha256 }) {
  return `${projectId || ''}::${checkoutId || ''}::${conversationId || ''}::${turnId || ''}::${id}::r${rev}::${sha256 || ''}`;
}

/** 传给宿主的 expectedSha256 必须是裸 64 位十六进制（宿主侧会强校验）。 */
function normalizeShaForHost(raw) {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  const stripped = /^sha256:/i.test(trimmed) ? trimmed.slice(7) : trimmed;
  return /^[a-f0-9]{64}$/i.test(stripped) ? stripped.toLowerCase() : '';
}

/** 宿主主题：documentElement[data-theme] 优先；auto / 缺省时回落到 prefers-color-scheme。 */
function detectHostTheme(docRef) {
  let attr = null;
  try {
    const de = docRef?.documentElement;
    if (de && typeof de.getAttribute === 'function') attr = de.getAttribute('data-theme');
  } catch { attr = null; }
  if (attr === 'dark') return 'dark';
  if (attr === 'light') return 'light';
  try {
    const mm = globalThis.matchMedia;
    if (typeof mm === 'function') {
      const m = mm('(prefers-color-scheme: dark)');
      if (m && m.matches === true) return 'dark';
      if (m && m.matches === false) return 'light';
    }
  } catch { /* ignore */ }
  return 'light';
}

function resolveWorkbenchOrigin() {
  try {
    const loc = globalThis.location;
    if (loc && typeof loc.origin === 'string' && loc.origin && loc.origin !== 'null') return loc.origin;
  } catch { /* ignore */ }
  return null;
}

/** 宿主 metrics 缺失（旧 mock / 旧宿主）时按类型给确定性兜底，绝不无谓折叠。 */
function normalizeInlineMetrics(raw, type) {
  const T = INLINE_COLLAPSE_THRESHOLDS;
  const m = raw && typeof raw === 'object' ? raw : null;
  const collapsedDefault = type === 'markdown'
    ? T.MARKDOWN_COLLAPSED_HEIGHT_PX
    : (type === 'html' ? T.HTML_COLLAPSED_HEIGHT_PX : T.DIAGRAM_COLLAPSED_HEIGHT_PX);
  const expandedMax = type === 'markdown'
    ? T.MARKDOWN_EXPANDED_MAX_HEIGHT_PX
    : (type === 'html' ? T.HTML_EXPANDED_MAX_HEIGHT_PX : T.DIAGRAM_EXPANDED_MAX_HEIGHT_PX);
  const estimated = Number.isFinite(m?.estimatedHeightPx) ? Math.round(m.estimatedHeightPx) : collapsedDefault;
  const shouldCollapse = m?.shouldCollapse === true;
  const collapsedHeightPx = Number.isFinite(m?.collapsedHeightPx)
    ? Math.round(m.collapsedHeightPx)
    : (shouldCollapse ? collapsedDefault : clampInt(estimated, T.SHORT_MIN_HEIGHT_PX, collapsedDefault));
  const expandedHeightPx = Number.isFinite(m?.expandedHeightPx)
    ? Math.round(m.expandedHeightPx)
    : clampInt(estimated, T.SHORT_MIN_HEIGHT_PX, expandedMax);
  return {
    shouldCollapse,
    collapsedHeightPx,
    expandedHeightPx,
    collapseHint: typeof m?.collapseHint === 'string' ? sanitizePlainDisplayText(m.collapseHint, 60) : '',
    lineCount: Number.isFinite(m?.lineCount) ? Math.round(m.lineCount) : null,
  };
}

/** 内嵌隔离框：严格空 sandbox（零 allow-scripts / 零 allow-same-origin / 零弹窗），零视频零常驻动画。 */
function createIsolatedFrame(docRef, { src, title }) {
  const frame = createEl(docRef, 'iframe', INLINE_FRAME_CLASS);
  setAttr(frame, 'sandbox', '');
  setAttr(frame, 'referrerpolicy', 'no-referrer');
  setAttr(frame, 'loading', 'lazy');
  setAttr(frame, 'title', String(title || '产物内嵌隔离预览'));
  setAttr(frame, 'src', String(src));
  return frame;
}

function expandButtonLabel(type, metrics, expanded) {
  if (expanded) return '收起';
  const hint = metrics.collapseHint ? ` · ${metrics.collapseHint}` : '';
  if (type === 'markdown') return `展开全文${hint}`;
  if (type === 'html') return `展开完整预览${hint}`;
  return `展开完整图表${hint}`;
}

export function createBubbleInjector({
  cn,
  getSettings,
  getContext,
  onSelectArtifact,
  onOpenArtifact,
  onOpenGallery,
  doc = globalThis.document,
  IntersectionObserverCtor = null,
  inlineLoadTimeoutMs = 8000,
}) {
  const gallery = createGallery({ cn, doc, getContext, onOpen: onOpenGallery });
  let enabled = true;
  let tripped = false;
  let trippedReason = null;
  let disposed = false;
  let consecutiveErrors = 0;
  let observer = null;
  let scanTimer = null;
  let cacheEpoch = 0;
  let totalScans = 0;
  const resolvedCache = new Map(); // `${projectId}:${workspaceId}:${conversationId}:${turnId}:${id}:r${rev}` -> verified snapshot or explicit deletion
  const latestScanByTurn = new WeakMap();
  const foldedRegistry = new Map(); // preWrap -> fold record

  let lastScan = null;
  let lastChatScan = null;

  /* ---------- M2b 状态：折叠记忆 / 内嵌结果缓存 / 有界懒挂载管理器 ---------- */

  const expandedState = createExpandedStateStore(EXPANDED_STORE_KEY);
  const inlineResults = createBoundedLru(INLINE_RESULT_LIMIT);
  const canvasModes = createBoundedLru(EXPANDED_STATE_LIMIT);
  // Values stay in this client only. Keep mounted views pinned and bound
  // the history retained across conversation switches.
  const parameterStates = new Map();
  function parametersFor(entry) {
    if (entry.type !== 'declarative') return undefined;
    const key = JSON.stringify([entry.projectId, entry.checkoutId || entry.workspaceId,
      entry.conversationId, entry.turnId, entry.slotKey, entry.id, entry.rev, entry.sha256]);
    const state = parameterStates.get(key) || { values: null, listeners: new Set() };
    parameterStates.delete(key);
    parameterStates.set(key, state);
    if (parameterStates.size > EXPANDED_STATE_LIMIT) {
      for (const [oldKey, old] of parameterStates) {
        if (parameterStates.size <= EXPANDED_STATE_LIMIT) break;
        if (old !== state && !old.listeners.size) parameterStates.delete(oldKey);
      }
    }
    return state;
  }
  const inlineEntries = new Map(); // bodyEl -> entry
  let intersectionObserver = null;
  let themeObserver = null;
  let mountSeq = 0;
  let entryOrderSeq = 0;
  let currentTheme = detectHostTheme(doc);
  let inlinePreviewRequests = 0;
  let scanMsSum = 0;
  let scanCount = 0;
  let maxScanMs = 0;

  function nowMs() {
    try {
      if (typeof globalThis.performance?.now === 'function') return globalThis.performance.now();
    } catch { /* ignore */ }
    return Date.now();
  }

  function resolveIoCtor() {
    if (typeof IntersectionObserverCtor === 'function') return IntersectionObserverCtor;
    try {
      if (typeof globalThis.IntersectionObserver === 'function') return globalThis.IntersectionObserver;
    } catch { /* ignore */ }
    return null;
  }

  function ensureIntersectionObserver() {
    if (intersectionObserver) return intersectionObserver;
    const Ctor = resolveIoCtor();
    if (!Ctor) return null;
    try {
      intersectionObserver = new Ctor((records) => handleIntersections(records), {
        root: null,
        rootMargin: INLINE_ROOT_MARGIN,
        threshold: 0,
      });
    } catch {
      intersectionObserver = null;
    }
    return intersectionObserver;
  }

  function teardownIntersectionObserver() {
    if (!intersectionObserver) return;
    try { intersectionObserver.disconnect(); } catch { /* ignore */ }
    intersectionObserver = null;
  }

  function handleIntersections(records) {
    if (!records || typeof records.length !== 'number') return;
    let changed = false;
    for (const rec of Array.from(records)) {
      const entry = inlineEntries.get(rec?.target);
      if (!entry) continue;
      const visible = rec.isIntersecting !== false;
      if (visible) {
        entry.visible = true;
        entry.lastSeen = ++mountSeq;
      } else {
        entry.visible = false;
      }
      changed = true;
    }
    if (changed) reconcileMounts();
  }

  function mountDeclarativeWidget(entry) {
    if (!entry || entry.sourceMode === 'source') return;
    if (entry.renderMode !== 'declarative' && entry.renderMode !== 'declarative_invalid') return;
    const samePayload = Boolean(
      entry.declarativeController &&
      entry.declarativeMountedMode === entry.renderMode &&
      entry.declarativeMountedSpec === (entry.declarativeSpec || null) &&
      entry.declarativeMountedErrors === (entry.declarativeErrors || null) &&
      entry.declarativeMountedReason === (entry.downgradedReason || null),
    );
    if (samePayload && entry.declarativeMountedTheme === currentTheme) {
      return;
    }
    const payload = samePayload && entry.declarativeMountedPayload
      ? entry.declarativeMountedPayload
      : {
          renderMode: entry.renderMode,
          spec: entry.declarativeSpec || null,
          errors: entry.declarativeErrors || [],
          reason: entry.downgradedReason || null,
        };
    if (entry.declarativeController) {
      entry.declarativeController.update(payload, { doc, theme: currentTheme });
    } else {
      entry.declarativeController = mountDeclarativeArtifact(entry.bodyEl, payload, {
        parameterState: parametersFor(entry),
        doc,
        theme: currentTheme,
      });
    }
    entry.declarativeMountedPayload = payload;
    entry.declarativeMountedMode = entry.renderMode;
    entry.declarativeMountedSpec = entry.declarativeSpec || null;
    entry.declarativeMountedErrors = entry.declarativeErrors || null;
    entry.declarativeMountedReason = entry.downgradedReason || null;
    entry.declarativeMountedTheme = currentTheme;
  }

  function unmountDeclarativeWidget(entry) {
    if (!entry?.declarativeController) return;
    try { entry.declarativeController.destroy(); } catch { /* ignore */ }
    entry.declarativeController = null;
    entry.declarativeMountedPayload = null;
    entry.declarativeMountedMode = '';
    entry.declarativeMountedSpec = null;
    entry.declarativeMountedErrors = null;
    entry.declarativeMountedReason = null;
    entry.declarativeMountedTheme = '';
  }

  function mountLiveWidget(entry) {
    if (!entry || entry.renderMode !== 'live_isolated' || entry.liveFallbackStatic || entry.sourceMode === 'source') return;
    if (entry.liveController && entry.liveMountedSha === entry.sha256) return;
    if (entry.liveController) unmountLiveWidget(entry);
    const liveHost = createEl(doc, 'div', 'cn-art-inline-live-host');
    setAttr(liveHost, 'data-cn-art-live-inline', '1');
    entry.bodyEl.appendChild(liveHost);
    entry.liveHostEl = liveHost;
    entry.liveMountedSha = entry.sha256;
    const initH = Math.max(440, Math.min(720, entry.metrics?.expandedHeightPx || 520));
    entry.liveController = mountLiveIsolatedArtifact(liveHost, {
      cn,
      projectId: entry.projectId,
      workspaceId: entry.workspaceId,
      conversationId: entry.conversationId,
      artifactId: entry.id,
      rev: entry.rev,
      expectedSha256: normalizeShaForHost(entry.sha256) || null,
      title: entry.title,
      initialWidth: 760,
      initialHeight: initH - 56,
      compact: true,
      onPresentationChange: (presentation) => {
        if (entry.liveHostEl !== liveHost || (entry.livePresentation?.state === presentation.state &&
            entry.livePresentation?.hintText === presentation.hintText &&
            entry.livePresentation?.barText === presentation.barText)) return;
        entry.livePresentation = presentation;
        renderStatusHint(entry);
      },
      onFallbackStatic: (reason) => {
        if (!isInlineEntryAlive(entry)) return;
        entry.liveFallbackStatic = true;
        entry.downgraded = true;
        entry.downgradedReason = sanitizePlainDisplayText(reason || '隔离交互不可用，已降级静态预览', 140);
        unmountLiveWidget(entry);
        renderInlineEntry(entry);
        reconcileMounts();
      },
      onViewSource: () => {
        if (!isInlineEntryAlive(entry)) return;
        if (entry.sourceMode !== 'source') {
          toggleSourceMode(entry);
        }
      },
    });
  }

  function unmountLiveWidget(entry) {
    if (!entry) return;
    if (entry.liveController) {
      try { entry.liveController.destroy(); } catch { /* ignore */ }
      entry.liveController = null;
    }
    if (entry.liveHostEl) {
      try { entry.liveHostEl.remove(); } catch { /* ignore */ }
      entry.liveHostEl = null;
    }
    entry.liveMountedSha = '';
    if (entry.livePresentation) {
      entry.livePresentation = null;
      renderStatusHint(entry);
    }
  }

  function mountFrame(entry) {
    const url = entry.inlineUrl;
    if (!url || entry.sourceMode === 'source' || entry.frameError) return;
    if (entry.frameEl && entry.mountedUrl === url) {
      entry.frameLoad?.setVisible(entry.visible);
      return;
    }
    unmountFrame(entry);
    const frame = createIsolatedFrame(doc, { src: url, title: entry.title });
    entry.frameEl = frame;
    entry.mountedUrl = url;
    entry.mounted = true; // 插入即计入 8 帧上限，显示状态由 frameLoad 单独管理。
    // 无浏览上下文的静态 DOM 适配器只支持同步插入，不会触发导航事件。
    if (!('contentWindow' in frame || 'contentDocument' in frame)) {
      entry.bodyEl.appendChild(frame);
      return;
    }

    let timer = null;
    const current = () => entry.frameEl === frame && entry.frameLoad === load &&
      entry.inlineUrl === url && entry.sourceMode !== 'source' &&
      inlineEntries.get(entry.bodyEl) === entry && isInlineEntryAlive(entry);
    function ready() {
      if (!current()) return;
      // sandbox 下跨源文档不可读，此时只信当前框的 load。可读时排除初始空文档。
      const page = frame.contentDocument;
      if (page && (page.URL === 'about:blank' || page.readyState !== 'complete')) return;
      load.dispose();
      setAttr(entry.bodyEl, INLINE_LAZY_ATTR, 'mounted');
    }
    function fail() {
      if (!current()) return;
      unmountFrame(entry);
      entry.frameError = true;
      renderStatusHint(entry);
      renderInlineContent(entry);
      reconcileMounts();
    }
    const load = {
      setVisible(visible) {
        // loading=lazy 的离屏预挂框可能尚未发起请求，不能把浏览器的延迟当成失败。
        if (visible && timer === null) timer = setTimeout(fail, inlineLoadTimeoutMs);
        if (!visible && timer !== null) {
          clearTimeout(timer);
          timer = null;
        }
      },
      dispose() {
        load.setVisible(false);
        frame.removeEventListener('load', ready);
        frame.removeEventListener('error', fail);
        entry.frameLoad = null;
      },
    };
    entry.frameLoad = load;
    setAttr(entry.bodyEl, INLINE_LAZY_ATTR, 'loading');
    frame.addEventListener('load', ready);
    frame.addEventListener('error', fail);
    load.setVisible(entry.visible);
    entry.bodyEl.appendChild(frame);
    const page = frame.contentDocument;
    if (page?.readyState === 'complete' && page.URL && page.URL !== 'about:blank') ready();
  }

  function unmountFrame(entry) {
    entry.frameLoad?.dispose();
    if (entry.frameEl) {
      try { entry.frameEl.remove(); } catch { /* ignore */ }
      entry.frameEl = null;
    }
    entry.mountedUrl = '';
    entry.mounted = false;
  }

  function lazyState(entry) {
    if (entry.sourceMode === 'source') return 'source';
    if (entry.renderMode === 'declarative' || entry.renderMode === 'declarative_invalid') return 'declarative';
    if (entry.renderMode === 'live_isolated' && !entry.liveFallbackStatic) {
      return entry.liveController ? 'live_isolated' : 'unloaded';
    }
    if (entry.frameError || !entry.inlineUrl) return 'fallback';
    if (entry.frameLoad) return 'loading';
    return entry.mounted ? 'mounted' : 'unloaded';
  }

  /**
   * 有界活跃帧管理：任何时刻已挂载 iframe <= INLINE_MAX_MOUNTED_FRAMES。
   * 优先级 = 可见优先 + 最近被看到优先；最久未见的离屏帧先卸载，body 保留精确占位高度，绝不引起滚动跳动。
   */
  function reconcileMounts() {
    const max = INLINE_COLLAPSE_THRESHOLDS.INLINE_MAX_MOUNTED_FRAMES;
    const mountable = [];
    for (const entry of inlineEntries.values()) {
      const isDecl = entry.renderMode === 'declarative' || entry.renderMode === 'declarative_invalid';
      const isLive = entry.renderMode === 'live_isolated' && !entry.liveFallbackStatic;
      if (isDecl) {
        unmountFrame(entry);
        unmountLiveWidget(entry);
        if (entry.sourceMode === 'source') {
          unmountDeclarativeWidget(entry);
        } else {
          mountDeclarativeWidget(entry);
        }
        continue;
      }
      if (isLive) {
        unmountFrame(entry);
        unmountDeclarativeWidget(entry);
        if (entry.sourceMode === 'source') {
          unmountLiveWidget(entry);
        } else if (entry.visible) {
          mountLiveWidget(entry);
        }
        // 已挂载的 live widget 离屏/折叠时保留 DOM，由 live-renderer 自主暂停并保留末帧
        continue;
      }
      unmountDeclarativeWidget(entry);
      unmountLiveWidget(entry);
      if (!entry.inlineUrl || entry.frameError || entry.sourceMode === 'source') {
        unmountFrame(entry);
        continue;
      }
      mountable.push(entry);
    }
    mountable.sort((a, b) => {
      if (a.visible !== b.visible) return a.visible ? -1 : 1;
      if (a.lastSeen !== b.lastSeen) return b.lastSeen - a.lastSeen;
      return a.order - b.order;
    });
    // 先释放淘汰的框及其监听，再挂载新框，换页瞬间也不突破上限。
    for (const entry of mountable.slice(max)) unmountFrame(entry);
    for (const entry of mountable.slice(0, max)) mountFrame(entry);
    for (const entry of inlineEntries.values()) {
      setAttr(entry.bodyEl, INLINE_LAZY_ATTR, lazyState(entry));
    }
  }

  function registerInlineEntry(entry) {
    if (!inlineEntries.has(entry.bodyEl)) {
      inlineEntries.set(entry.bodyEl, entry);
      entry.order = ++entryOrderSeq;
      const io = ensureIntersectionObserver();
      if (io) {
        try { io.observe(entry.bodyEl); } catch { /* ignore */ }
      } else {
        // 无 IntersectionObserver 环境：按需直挂，但仍受活跃上限保护
        entry.visible = true;
        entry.lastSeen = ++mountSeq;
      }
    }
    reconcileMounts();
  }

  function unregisterInlineEntry(entry) {
    if (!entry) return;
    entry.releaseAttachments?.();
    entry.releaseAttachments = null;
    if (openMenu?.card === entry.cardEl) closeBubbleMenu();
    if (intersectionObserver) {
      try { intersectionObserver.unobserve(entry.bodyEl); } catch { /* ignore */ }
    }
    unmountFrame(entry);
    unmountDeclarativeWidget(entry);
    unmountLiveWidget(entry);
    inlineEntries.delete(entry.bodyEl);
  }

  function pruneInlineEntries() {
    if (openMenu?.card.isConnected === false) closeBubbleMenu();
    for (const entry of [...inlineEntries.values()]) {
      const card = entry.cardEl;
      const slot = entry.slotEl;
      const alive = Boolean(
        card && card.isConnected !== false &&
        slot && slot.isConnected !== false &&
        childList(slot)[0] === card,
      );
      if (!alive) unregisterInlineEntry(entry);
    }
  }

  function clearAllInline() {
    closeBubbleMenu();
    for (const entry of [...inlineEntries.values()]) unregisterInlineEntry(entry);
    inlineEntries.clear();
    teardownIntersectionObserver();
  }

  function countMountedFrames() {
    let n = 0;
    for (const entry of inlineEntries.values()) if (entry.mounted) n += 1;
    return n;
  }

  function countUnloadedPlaceholders() {
    let n = 0;
    for (const entry of inlineEntries.values()) if (entry.inlineUrl && !entry.frameError && !entry.mounted) n += 1;
    return n;
  }

  function isInlineEntryAlive(entry) {
    if (!entry || disposed || tripped || !enabled) return false;
    const card = entry.cardEl;
    const slot = entry.slotEl;
    if (!card || card.isConnected === false) return false;
    if (!slot || slot.isConnected === false) return false;
    if (childList(slot)[0] !== card) return false;
    if (!contextsMatch(entry.ctx, ctxSnapshotOf(getContext?.() || {}))) return false;
    return true;
  }

  function syncExpandedState(entry) {
    entry.expanded = entry.metrics.shouldCollapse ? expandedState.has(entry.stateKey) : true;
  }

  function renderInlineHead(entry) {
    entry.titleEl.textContent = entry.title;
    entry.summaryEl.textContent = entry.summary;
    const parts = [entry.type, `r${entry.rev}`, entry.id];
    const sizeLabel = entry.record?.size ? formatByteSize(entry.record.size) : '';
    if (sizeLabel) parts.push(sizeLabel);
    entry.metaEl.textContent = parts.join(' · ');
    setAttr(entry.titleEl, 'title', [
      entry.title, entry.providerLabel, ...parts, entry.relPath || entry.localPath, entry.summary,
    ].filter(Boolean).join(' · '));
  }

  function renderStatusHint(entry) {
    const live = entry.renderMode === 'live_isolated' && !entry.liveFallbackStatic;
    const presentation = (live && entry.livePresentation) || formatPanelStatusPresentation({
      dangling: entry.record.dangling || entry.record.status === 'missing',
      previewError: entry.fallbackText,
      sourceError: entry.sourceMode === 'source' ? entry.sourceError : '',
      frameStatus: entry.frameError ? 'error' : 'ready',
      showDowngradeBar: !live && Boolean(entry.jsDependent || entry.downgraded || entry.downgradedReason),
      downgradedReason: entry.jsDependent
        ? '此 HTML 依赖脚本交互，当前仅提供离线静态预览，可查看源码或复制路径'
        : entry.downgradedReason,
    });
    const { state, hintText, barText } = presentation;
    entry.hintEl.className = `cn-art-status-hint cn-art-status-hint--${state}`;
    entry.hintEl.textContent = hintText;
    setAttr(entry.hintEl, 'title', barText || OFFLINE_HINT_TITLE);
    return presentation;
  }

  function renderDegradeBar(entry) {
    const status = renderStatusHint(entry);
    // Live controls and inline fallback cards already explain their respective states.
    const text = status.showBar && !entry.livePresentation && !entry.frameError && !entry.fallbackText &&
      !(entry.sourceMode === 'source' && entry.sourceError)
      ? status.barText : '';
    entry.degradeBarEl.textContent = text;
    setAttr(entry.degradeBarEl, 'data-cn-art-degrade', text ? '1' : '0');
    try { entry.degradeBarEl.style.setProperty('display', text ? '' : 'none'); } catch { /* ignore */ }
  }

  function renderInlineBody(entry) {
    const m = entry.metrics;
    const isLiveActive = entry.renderMode === 'live_isolated' && !entry.liveFallbackStatic && entry.sourceMode !== 'source';
    const collapsible = isLiveActive ? false : (m.shouldCollapse === true);
    const height = isLiveActive
      ? Math.max(460, Math.min(760, m.expandedHeightPx || 540))
      : (collapsible
          ? (entry.expanded ? m.expandedHeightPx : m.collapsedHeightPx)
          : m.expandedHeightPx);
    const body = entry.bodyEl;
    // Only native declarative content needs an outer scrollport. Frames handle
    // their own scrolling, and collapsing must return to the start of the card.
    const collapsed = collapsible && !entry.expanded;
    const scrollable = !collapsed && entry.sourceMode !== 'source' &&
      (entry.renderMode === 'declarative' || entry.renderMode === 'declarative_invalid');
    // The estimate reserves space before mount. Wrapped controls can grow up
    // to the existing declarative ceiling without creating an inner scrollbar.
    const limit = scrollable ? INLINE_COLLAPSE_THRESHOLDS.DECLARATIVE_EXPANDED_MAX_HEIGHT_PX : height;
    body.style.setProperty('height', scrollable ? 'auto' : `${height}px`);
    body.style.setProperty('min-height', scrollable ? `${Math.min(height, limit)}px` : '');
    body.style.setProperty('max-height', `${limit}px`);
    setAttr(body, 'data-cn-art-height', String(height));
    if (scrollable) addClassSafe(body, INLINE_BODY_EXPANDED_CLASS);
    else {
      removeClassSafe(body, INLINE_BODY_EXPANDED_CLASS);
      if (body.scrollTop) body.scrollTop = 0;
    }
    if (collapsed) {
      addClassSafe(body, INLINE_BODY_COLLAPSED_CLASS);
      setAttr(entry.fadeEl, 'data-cn-art-fade', '1');
      try { entry.fadeEl.style.setProperty('display', ''); } catch { /* ignore */ }
    } else {
      removeClassSafe(body, INLINE_BODY_COLLAPSED_CLASS);
      setAttr(entry.fadeEl, 'data-cn-art-fade', '0');
      try { entry.fadeEl.style.setProperty('display', 'none'); } catch { /* ignore */ }
    }
    setAttr(body, 'data-cn-art-expanded', collapsible ? (entry.expanded ? '1' : '0') : '1');
  }

  function renderExpandBar(entry) {
    const collapsible = entry.metrics.shouldCollapse === true;
    if (!collapsible) {
      // 短内容绝不渲染无谓的折叠条
      if (entry.expandBarEl.parentNode) {
        try { entry.expandBarEl.remove(); } catch { /* ignore */ }
      }
      entry.expandBtnEl.textContent = '';
      return;
    }
    if (!entry.expandBarEl.parentNode) {
      if (entry.attachmentEl?.parentNode === entry.cardEl) entry.cardEl.insertBefore(entry.expandBarEl, entry.attachmentEl);
      else entry.cardEl.appendChild(entry.expandBarEl);
    }
    entry.expandBtnEl.textContent = expandButtonLabel(entry.type, entry.metrics, entry.expanded);
    setAttr(entry.expandBtnEl, 'aria-expanded', entry.expanded ? 'true' : 'false');
  }

  function renderCanvasButton(entry) {
    const btn = entry.canvasBtnEl;
    if (!btn) return;
    btn.textContent = `画布：${CANVAS_MODE_LABEL[entry.canvasMode] || '跟随'}`;
    setAttr(btn, 'data-cn-art-canvas', entry.canvasMode);
  }

  function applySourceMode(entry) {
    if (entry.attachmentEl) entry.attachmentEl.hidden = entry.sourceMode === 'source';
    const body = entry.bodyEl;
    if (entry.sourceMode === 'source') {
      let pre = entry.sourceEl;
      if (!pre) {
        pre = createEl(doc, 'pre', INLINE_SOURCE_CLASS);
        entry.sourceEl = pre;
      }
      pre.textContent = entry.sourceText === null
        ? '正在读取源码…'
        : (entry.sourceTruncated ? `${entry.sourceText}\n\n…（源码超过内联上限，仅显示前段）` : entry.sourceText);
      if (pre.parentNode !== body) body.appendChild(pre);
      return;
    }
    if (entry.sourceEl) {
      try { entry.sourceEl.remove(); } catch { /* ignore */ }
      entry.sourceEl = null;
    }
  }

  function renderInlineContent(entry) {
    const body = entry.bodyEl;
    const hasContent = Boolean(
      entry.inlineUrl ||
      entry.renderMode === 'live_isolated' ||
      entry.renderMode === 'declarative' ||
      entry.renderMode === 'declarative_invalid',
    );
    if ((!hasContent || entry.frameError) && entry.sourceMode !== 'source') {
      let note = entry.fallbackEl;
      if (!note) {
        note = createEl(doc, 'div', INLINE_FALLBACK_CLASS);
        entry.fallbackEl = note;
      }
      if (entry.frameError) {
        note.textContent = '离线预览加载失败或超时。';
        const retry = createEl(doc, 'button', 'cn-art-quiet-btn', '重试预览');
        retry.type = 'button';
        retry.addEventListener('click', (event) => {
          event.stopPropagation?.();
          if (!entry.frameError || entry.fallbackEl !== note || !isInlineEntryAlive(entry)) return;
          entry.frameError = false;
          renderStatusHint(entry);
          renderInlineContent(entry);
          reconcileMounts();
        });
        note.appendChild(retry);
      } else {
        note.textContent = entry.fallbackText || '气泡内隔离预览准备中…';
      }
      setAttr(body, INLINE_LAZY_ATTR, entry.frameError || entry.fallbackText ? 'fallback' : 'pending');
      if (note.parentNode !== body) body.appendChild(note);
    } else if (entry.fallbackEl) {
      try { entry.fallbackEl.remove(); } catch { /* ignore */ }
      entry.fallbackEl = null;
    }
    applySourceMode(entry);
  }

  function renderInlineEntry(entry) {
    renderInlineHead(entry);
    renderDegradeBar(entry);
    renderInlineBody(entry);
    renderInlineContent(entry);
    renderExpandBar(entry);
    renderCanvasButton(entry);
    if (entry.cardEl) {
      const collapsible = entry.metrics.shouldCollapse === true;
      setAttr(entry.cardEl, 'data-cn-art-expanded', collapsible ? (entry.expanded ? '1' : '0') : '0');
      setAttr(entry.cardEl, 'data-cn-art-source-open', entry.sourceMode === 'source' ? '1' : '0');
      setAttr(
        entry.cardEl,
        'data-cn-art-dangling',
        entry.record?.dangling === true || entry.record?.status === 'missing' ? '1' : '0',
      );
    }
    if (entry.sourceBtnEl) {
      entry.sourceBtnEl.textContent = entry.sourceMode === 'source' ? '返回预览' : '源码';
      setAttr(entry.sourceBtnEl, 'data-cn-art-source-mode', entry.sourceMode);
    }
  }

  function buildInlineUnavailableText(res) {
    if (res === null || res === undefined) {
      return '当前宿主未提供气泡内隔离预览，可在气泡内查看源码、复制本地路径，或点「放大」到侧栏查看';
    }
    if (res.ok === false) {
      const reason = typeof res.reason === 'string' && res.reason
        ? sanitizePlainDisplayText(res.reason, 140)
        : '宿主未返回原因';
      return `气泡内隔离预览不可用：${reason}（可查看源码、复制本地路径或点「放大」）`;
    }
    return '气泡内隔离预览不可用（可查看源码、复制本地路径或点「放大」）';
  }

  function applyInlineResult(entry, res) {
    entry.frameError = false;
    entry.releaseAttachments?.();
    const images = res?.ok && (res.attachments?.length ? res.attachments :
      res.declarativeSpec?.images?.map(path => ({ path })));
    if (images?.length) {
      const container = createEl(doc, 'div', 'cn-art-gallery-attachments');
      entry.cardEl.appendChild(container);
      const release = mountAttachmentGrid({
        cn, doc, container, onOpen: onOpenGallery, projectId: entry.projectId,
        deferredImages: res.deferredImages,
        workspaceId: entry.workspaceId, paths: images.map(i => i.path), captions: images.map(i => i.caption),
      });
      entry.attachmentEl = container;
      entry.releaseAttachments = () => { release(); container.remove(); entry.attachmentEl = null; };
    }
    const isDeclOk = Boolean(
      res &&
      res.ok === true &&
      (res.renderMode === 'declarative' || res.renderMode === 'declarative_invalid'),
    );
    const isLiveOk = Boolean(
      res &&
      res.ok === true &&
      res.renderMode === 'live_isolated' &&
      res.liveIsolatedAvailable === true,
    );
    const isIframeOk = Boolean(
      res &&
      res.ok === true &&
      typeof res.inlineUrl === 'string' &&
      res.inlineUrl.length > 0,
    );
    if (!isDeclOk && !isLiveOk && !isIframeOk) {
      entry.renderMode = 'iframe';
      entry.liveFallbackStatic = false;
      entry.declarativeSpec = null;
      entry.declarativeErrors = [];
      entry.inlineUrl = '';
      entry.mountable = false;
      entry.fallbackText = buildInlineUnavailableText(res);
      renderInlineEntry(entry);
      reconcileMounts();
      return;
    }
    if (isDeclOk) {
      entry.renderMode = res.renderMode;
      entry.liveFallbackStatic = false;
      entry.declarativeSpec = res.declarativeSpec || null;
      entry.declarativeErrors = Array.isArray(res.declarativeErrors) ? res.declarativeErrors : [];
      entry.inlineUrl = '';
      entry.sandboxOrigin = '';
    } else if (isLiveOk) {
      entry.renderMode = 'live_isolated';
      entry.liveFallbackStatic = false;
      entry.declarativeSpec = null;
      entry.declarativeErrors = [];
      entry.inlineUrl = typeof res.inlineUrl === 'string' ? res.inlineUrl : '';
      entry.sandboxOrigin = typeof res.sandboxOrigin === 'string' ? res.sandboxOrigin : '';
    } else {
      entry.renderMode = 'iframe';
      entry.liveFallbackStatic = false;
      entry.declarativeSpec = null;
      entry.declarativeErrors = [];
      entry.inlineUrl = res.inlineUrl;
      entry.sandboxOrigin = typeof res.sandboxOrigin === 'string' ? res.sandboxOrigin : '';
    }
    entry.jsDependent = res.jsDependent === true;
    entry.downgraded = res.downgraded === true;
    entry.downgradedReason = typeof res.downgradedReason === 'string'
      ? sanitizePlainDisplayText(res.downgradedReason, 140)
      : '';
    entry.hasSelfDesign = res.hasSelfDesign === true;
    if (typeof res.localPath === 'string' && res.localPath) entry.localPath = res.localPath;
    if (typeof res.relPath === 'string' && res.relPath) entry.relPath = res.relPath;
    if (Array.isArray(res.warnings)) {
      entry.warnings = res.warnings.filter((w) => typeof w === 'string').slice(0, 8);
    }
    if (typeof res.type === 'string' && res.type) entry.type = res.type.toLowerCase();
    const nextTitle = sanitizePlainDisplayText(res.title, 72);
    if (nextTitle) entry.title = nextTitle;
    const nextSummary = sanitizePlainDisplayText(res.summary, 140);
    if (nextSummary) entry.summary = nextSummary;
    entry.metrics = normalizeInlineMetrics(res.metrics ?? entry.record?.metrics, entry.type);

    // 内容快照变化 → 状态键必须重算，绝不把旧展开态串到新内容上
    const nextSha = typeof res.sha256 === 'string' && res.sha256.trim() ? res.sha256.trim() : entry.sha256;
    if (nextSha !== entry.sha256) {
      unmountDeclarativeWidget(entry);
      entry.sha256 = nextSha;
      entry.stateKey = buildInlineStateKey(entry);
      entry.sourceText = null;
      entry.sourceError = '';
      entry.sourceTruncated = false;
    }
    syncExpandedState(entry);
    entry.fallbackText = '';
    renderInlineEntry(entry);
    registerInlineEntry(entry);
  }

  async function requestInlinePreview(entry, { force = false } = {}) {
    if (!entry || !entry.mountable) return;
    if (typeof cn?.host !== 'function') {
      applyInlineResult(entry, null);
      return;
    }
    const cacheKey = [
      entry.projectId || '', entry.conversationId || '', entry.turnId || '',
      entry.id, `r${entry.rev}`, entry.sha256 || '', entry.canvasMode, currentTheme,
    ].join('::');
    if (!force) {
      const cached = inlineResults.get(cacheKey);
      if (cached !== undefined) {
        applyInlineResult(entry, cached);
        return;
      }
    }
    const request = ++entry.previewRequest;
    entry.hydrating = true;
    inlinePreviewRequests += 1;
    let res = null;
    try {
      res = await cn.host(HOST_METHODS.OPEN_INLINE_PREVIEW, {
        projectId: entry.projectId,
        workspaceId: entry.workspaceId,
        conversationId: entry.conversationId,
        artifactId: entry.id,
        rev: entry.rev,
        expectedSha256: normalizeShaForHost(entry.sha256) || null,
        workbenchOrigin: resolveWorkbenchOrigin(),
        theme: currentTheme,
        canvasMode: entry.canvasMode,
      });
    } catch {
      // 宿主未实现 / 抛错一律优雅降级，绝不触发熔断
      res = null;
    }
    if (request !== entry.previewRequest) return;
    entry.hydrating = false;
    if (!isInlineEntryAlive(entry)) return;
    const normalized = res === undefined ? null : res;
    inlineResults.set(cacheKey, normalized);
    applyInlineResult(entry, normalized);
  }

  async function loadInlineSource(entry) {
    const requestedSha = entry.sha256;
    let res = null;
    try {
      res = await cn.host(HOST_METHODS.READ_SOURCE, {
        projectId: entry.projectId,
        workspaceId: entry.workspaceId,
        artifactId: entry.id,
        rev: entry.rev,
        expectedSha256: normalizeShaForHost(entry.sha256) || null,
      });
    } catch {
      res = null;
    }
    if (!isInlineEntryAlive(entry) || entry.sha256 !== requestedSha) return;
    entry.sourceError = '';
    if (res && res.ok === true && typeof res.text === 'string') {
      entry.sourceText = res.text;
      entry.sourceTruncated = res.truncated === true;
      if (typeof res.localPath === 'string' && res.localPath) entry.localPath = res.localPath;
      if (typeof res.relPath === 'string' && res.relPath) entry.relPath = res.relPath;
    } else {
      const reason = typeof res?.reason === 'string' && res.reason
        ? sanitizePlainDisplayText(res.reason, 140)
        : '宿主未返回源码';
      entry.sourceError = `源码读取失败：${reason}`;
      entry.sourceText = entry.sourceError;
      entry.sourceTruncated = false;
    }
    if (entry.sourceMode === 'source') renderStatusHint(entry);
    applySourceMode(entry);
  }

  function toggleSourceMode(entry) {
    if (entry.sourceMode === 'source') {
      entry.sourceMode = 'preview';
      renderInlineEntry(entry);
      reconcileMounts();
      return;
    }
    entry.sourceMode = 'source';
    renderInlineEntry(entry);
    reconcileMounts();
    if (entry.sourceText === null || entry.sourceError) void loadInlineSource(entry);
  }

  async function handleCopySource(entry) {
    if (entry.sourceText === null || entry.sourceError) await loadInlineSource(entry);
    if (!isInlineEntryAlive(entry)) return;
    if (entry.sourceError) {
      cn?.toast?.(entry.sourceError, 'bad');
      return;
    }
    if (typeof entry.sourceText === 'string' && entry.sourceText) {
      copyTextSafe(entry.sourceText, cn, '已复制当前快照源码');
    }
  }

  async function handleDownload(entry) {
    const sha = normalizeShaForHost(entry.sha256);
    if (!sha) {
      cn?.toast?.('缺少已验证快照哈希，已阻止导出', 'bad');
      return;
    }
    let res = null;
    try {
      res = await cn.host(HOST_METHODS.READ_DOWNLOAD_BYTES, {
        projectId: entry.projectId,
        workspaceId: entry.workspaceId,
        artifactId: entry.id,
        rev: entry.rev,
        expectedSha256: sha,
      });
    } catch {
      res = null;
    }
    if (!res || res.ok !== true || typeof res.base64 !== 'string') {
      cn?.toast?.(typeof res?.reason === 'string' ? res.reason : '导出失败', 'bad');
      return;
    }
    try {
      const binary = globalThis.atob(res.base64);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
      const blob = new globalThis.Blob([bytes], { type: 'application/octet-stream' });
      const url = globalThis.URL.createObjectURL(blob);
      const link = doc.createElement('a');
      link.setAttribute('href', url);
      link.setAttribute('download', `${entry.id}.r${entry.rev}.${res.ext || 'txt'}`);
      link.click(); // 绝不 window.open / 绝不自动打开浏览器
      setTimeout(() => { try { globalThis.URL.revokeObjectURL(url); } catch { /* ignore */ } }, 0);
      cn?.toast?.('已导出完整字节', 'ok');
    } catch {
      cn?.toast?.('当前环境不支持导出下载', 'info');
    }
  }

  function syncHostTheme() {
    const theme = detectHostTheme(doc);
    if (theme === currentTheme) return;
    currentTheme = theme;
    inlineResults.clear();
    for (const entry of [...inlineEntries.values()]) {
      if (entry.mountable) void requestInlinePreview(entry, { force: true });
    }
  }

  function unfoldRecord(rec) {
    if (!rec) return;
    removeAttr(rec.preWrap, FOLDED_ATTR);
    removeAttr(rec.preWrap, USER_EXPANDED_ATTR);
    const btn = rec.toggleBtn;
    if (btn) {
      try {
        if (typeof btn.remove === 'function') btn.remove();
      } catch {
        // ignore
      }
    }
  }

  function unfoldPreWrap(preWrap) {
    if (!preWrap) return;
    const rec = foldedRegistry.get(preWrap);
    if (rec) {
      unfoldRecord(rec);
      foldedRegistry.delete(preWrap);
      return;
    }
    removeAttr(preWrap, FOLDED_ATTR);
    removeAttr(preWrap, USER_EXPANDED_ATTR);
  }

  /** 立即还原红线：任何状态变化都先把所有折叠无条件还原，再按最新状态重新折叠。 */
  function unfoldAll() {
    for (const rec of [...foldedRegistry.values()]) unfoldRecord(rec);
    foldedRegistry.clear();
    if (!doc || typeof doc.querySelectorAll !== 'function') return;
    try {
      for (const el of queryAll(doc, FOLDED_SELECTOR)) {
        removeAttr(el, FOLDED_ATTR);
        removeAttr(el, USER_EXPANDED_ATTR);
      }
    } catch {
      // ignore
    }
  }

  function clearAllInjected() {
    clearAllInline();
    if (!doc || typeof doc.querySelectorAll !== 'function') return;
    for (const node of queryAll(doc, INJECTED_CONTAINER_SELECTOR)) {
      node.remove();
    }
    for (const node of queryAll(doc, `.${CONVERT_BAR_CLASS}`)) {
      node.remove();
    }
    unfoldAll();
  }

  function tripBreaker(reason) {
    tripped = true;
    trippedReason = reason || 'DOM 锚点异常';
    clearAllInjected();
    unfoldAll();
    if (observer) {
      observer.disconnect();
      observer = null;
    }
    if (themeObserver) {
      try { themeObserver.disconnect(); } catch { /* ignore */ }
      themeObserver = null;
    }
    cn?.toast?.(`Artifact 气泡注入已安全降级（${trippedReason}），请改用右侧预览面板`, 'info');
  }

  function contextsMatch(a, b) {
    if (!a || !b) return false;
    if ((a.projectId || null) !== (b.projectId || null)) return false;
    if ((a.workspaceId || null) !== (b.workspaceId || null)) return false;
    if ((a.conversationId || null) !== (b.conversationId || null)) return false;
    if (a.view && b.view && a.view !== b.view) return false;
    return true;
  }

  function ctxSnapshotOf(ctx) {
    return {
      projectId: ctx?.projectId || null,
      workspaceId: ctx?.workspaceId || null,
      conversationId: ctx?.conversationId || null,
      view: ctx?.view || null,
    };
  }

  function isFoldStillValid(rec) {
    if (!enabled || tripped || disposed) return false;
    if (!rec) return false;
    if (!rec.preWrap || rec.preWrap.isConnected === false) return false;
    if (!rec.preWrap.parentNode) return false;
    if (!rec.turnEl || rec.turnEl.isConnected === false) return false;
    if (getAttr(rec.turnEl, 'data-turn-id') !== rec.turnId) return false;
    if (!rec.slotEl || rec.slotEl.isConnected === false) return false;
    if (!rec.cardEl || rec.cardEl.isConnected === false) return false;
    if (!slotMatchesFence(rec.item, rec.slotEl)) return false;
    if (rec.cacheEpoch !== cacheEpoch) return false;
    const currentCtx = getContext?.() || {};
    if (!contextsMatch(rec.ctx, ctxSnapshotOf(currentCtx))) return false;
    if (!verifyFenceDomForFold(rec.item)) return false;
    return true;
  }

  function pruneFolds() {
    for (const [preWrap, rec] of [...foldedRegistry.entries()]) {
      if (!isFoldStillValid(rec)) {
        unfoldRecord(rec);
        foldedRegistry.delete(preWrap);
      }
    }
  }

  // Only the open menu needs document listeners, even in long conversations.
  let openMenu = null;

  function closeBubbleMenu(restoreFocus = false) {
    if (!openMenu) return;
    const { card, button, menu } = openMenu;
    openMenu = null;
    menu.hidden = true;
    setAttr(button, 'aria-expanded', 'false');
    removeAttr(card, 'data-cn-art-menu-open');
    doc.removeEventListener?.('click', onOutsideClick, true);
    doc.removeEventListener?.('keydown', onMenuKey, true);
    doc.defaultView?.removeEventListener?.('blur', onPreviewFocus);
    if (restoreFocus) button.focus?.();
  }

  function onOutsideClick(event) {
    if (openMenu && !openMenu.wrap.contains(event.target)) closeBubbleMenu();
  }

  // Clicks inside a sandboxed preview never bubble to the host document.
  function onPreviewFocus() {
    closeBubbleMenu();
  }

  function onMenuKey(event) {
    if (event.key !== 'Escape' || !openMenu) return;
    event.preventDefault?.();
    event.stopPropagation?.();
    closeBubbleMenu(true);
  }

  function createBubbleMenu(card, actions) {
    const wrap = createEl(doc, 'div', 'cn-art-bubble-more-wrap');
    const button = createEl(doc, 'button', 'cn-art-quiet-btn cn-art-bubble-more-btn', '···');
    button.type = 'button';
    setAttr(button, 'aria-label', '更多操作');
    setAttr(button, 'aria-haspopup', 'menu');
    setAttr(button, 'aria-expanded', 'false');
    const menu = createEl(doc, 'div', 'cn-art-more-menu');
    setAttr(menu, 'role', 'menu');
    setAttr(menu, 'aria-label', '产物操作');
    menu.hidden = true;
    button.addEventListener('click', (event) => {
      event?.stopPropagation?.();
      const wasOpen = !menu.hidden;
      closeBubbleMenu();
      if (wasOpen || disposed || !enabled || tripped) return;
      openMenu = { card, button, menu, wrap };
      menu.hidden = false;
      setAttr(button, 'aria-expanded', 'true');
      setAttr(card, 'data-cn-art-menu-open', '1');
      doc.addEventListener?.('click', onOutsideClick, true);
      doc.addEventListener?.('keydown', onMenuKey, true);
      doc.defaultView?.addEventListener?.('blur', onPreviewFocus);
      queryAll(menu, '.cn-art-more-item')[0]?.focus?.();
    });
    wrap.appendChild(button);
    wrap.appendChild(menu);
    actions.appendChild(wrap);
    return menu;
  }

  function bubbleMenuItem(menu, label, action, extraClass = '') {
    const btn = createEl(doc, 'button', `cn-art-more-item ${extraClass}`.trim(), label);
    btn.type = 'button';
    setAttr(btn, 'role', 'menuitem');
    btn.addEventListener('click', (event) => {
      event?.stopPropagation?.();
      if (openMenu?.menu === menu) closeBubbleMenu(true);
      action();
    });
    menu.appendChild(btn);
    return btn;
  }

  function setToggleLabel(btn, expanded) {
    if (!btn) return;
    btn.textContent = expanded ? '收起原指针' : '查看原指针';
    setAttr(btn, 'aria-expanded', expanded ? 'true' : 'false');
  }

  function ensureToggleButton(rec) {
    const { cardEl } = rec;
    if (!cardEl) return null;
    const existing = queryAll(cardEl, `.${TOGGLE_BTN_CLASS}`)[0];
    if (existing) return existing;

    const menu = queryAll(cardEl, '.cn-art-more-menu')[0];
    if (!menu) return null;
    const btn = bubbleMenuItem(menu, '查看原指针', () => {
      const current = foldedRegistry.get(rec.preWrap);
      if (current !== rec) return; // 陈旧按钮不得再动宿主 DOM
      if (!isFoldStillValid(rec)) {
        unfoldRecord(rec);
        foldedRegistry.delete(rec.preWrap);
        return;
      }
      const expanded = getAttr(rec.preWrap, USER_EXPANDED_ATTR) === '1';
      if (expanded) {
        removeAttr(rec.preWrap, USER_EXPANDED_ATTR);
        setAttr(rec.preWrap, FOLDED_ATTR, '1');
      } else {
        setAttr(rec.preWrap, USER_EXPANDED_ATTR, '1');
        setAttr(rec.preWrap, FOLDED_ATTR, '0');
      }
      setToggleLabel(btn, !expanded);
    }, TOGGLE_BTN_CLASS);
    setAttr(btn, 'aria-expanded', 'false');
    return btn;
  }

  /**
   * 折叠状态机唯一入口：只有在卡片已实际插入 DOM 之后才允许折叠原围栏。
   * 任何一项不满足都立即还原该围栏，绝不留下陈旧折叠。
   */
  function applyFoldState({ item, resolved, cardEl, slotEl, deckEl, turnEl, turnId, ctx, epochAtStart, foldedThisPass }) {
    const preWrap = item?.preWrap;
    if (!preWrap) return false;
    const slot = slotEl || deckEl || null;

    const shouldFold = Boolean(
      enabled &&
      !tripped &&
      !disposed &&
      item.parsed?.status === 'valid' &&
      item.strictlyFoldable === true &&
      item.isStreaming !== true &&
      resolved?.ok === true &&
      resolved.record &&
      resolved.foldable === true &&
      cardEl &&
      slot &&
      turnEl &&
      turnEl.isConnected !== false &&
      preWrap.isConnected !== false &&
      getAttr(turnEl, 'data-turn-id') === turnId &&
      epochAtStart === cacheEpoch &&
      getAttr(cardEl, 'data-cn-art-state') === 'ready' &&
      cardEl.isConnected !== false &&
      slot.isConnected !== false,
    );

    if (!shouldFold) {
      if (foldedRegistry.has(preWrap)) unfoldPreWrap(preWrap);
      return false;
    }

    if (!verifyFenceDomForFold(item)) {
      if (foldedRegistry.has(preWrap)) unfoldPreWrap(preWrap);
      return false;
    }

    if (!slotMatchesFence(item, slot)) {
      if (foldedRegistry.has(preWrap)) unfoldPreWrap(preWrap);
      return false;
    }

    const ctxSnap = ctxSnapshotOf(ctx);

    if (foldedThisPass && foldedThisPass.has(preWrap)) {
      // 同一轮里两个候选指向同一个围栏 = 冲突，宁可不动
      return Boolean(foldedRegistry.get(preWrap));
    }

    const prev = foldedRegistry.get(preWrap);
    if (prev && prev.slotEl === slot && prev.cardEl === cardEl && prev.turnId === turnId) {
      prev.cacheEpoch = cacheEpoch;
      prev.ctx = ctxSnap;
      prev.item = item;
      foldedThisPass?.add(preWrap);
      return true;
    }
    if (prev) unfoldPreWrap(preWrap);

    setAttr(preWrap, FOLDED_ATTR, '1');
    const rec = {
      preWrap,
      turnEl,
      turnId,
      slotEl: slot,
      deckEl: slot,
      cardEl,
      item,
      cacheEpoch,
      ctx: ctxSnap,
      toggleBtn: null,
    };
    foldedRegistry.set(preWrap, rec);
    rec.toggleBtn = ensureToggleButton(rec);
    foldedThisPass?.add(preWrap);
    return true;
  }

  function recheckPointer({ id, rev } = {}) {
    if (!id || !rev) return;
    const suffix = `:${id}:r${rev}`;
    for (const key of [...resolvedCache.keys()]) {
      if (key.endsWith(suffix)) resolvedCache.delete(key);
    }
    inlineResults.clear();
    cacheEpoch++;
    scheduleScan();
  }

  function buildCardDom({ item, resolved, styleMode, ctx, turnId, slotKey, onRecheck }) {
    const { parsed } = item;

    if (parsed.status === 'streaming' || resolved?.unclosed === true) {
      const card = createEl(doc, 'div', 'cn-art-bubble cn-art-bubble--streaming');
      card.setAttribute('data-cn-art-state', 'streaming');
      card.appendChild(createEl(doc, 'span', 'cn-art-bubble-badge', 'Artifact'));
      card.appendChild(createEl(
        doc,
        'span',
        'cn-art-bubble-title',
        resolved?.unclosed ? '产物围栏尚未闭合或未落盘，暂保留原始占位…' : '产物生成中，等待围栏闭合…',
      ));
      return { cardEl: card, inlineEntry: null };
    }

    function formatRawPointerSource(fenceItem) {
      const lang = String(fenceItem?.rawLang || fenceItem?.lang || 'cn-artifact').trim() || 'cn-artifact';
      const body = normalizeNewlines(String(fenceItem?.rawBody || '')).replace(/\n+$/, '');
      return `\`\`\`${lang}\n${body}\n\`\`\``;
    }

    if (parsed.status === 'malformed') {
      const degradation = formatFailureDegradation({ code: ERROR_CODES.MALFORMED_FENCE });
      const rawFenceText = formatRawPointerSource(item);
      const card = createEl(doc, 'div', 'cn-art-bubble cn-art-bubble--error');
      card.hidden = true; // The original fence remains readable. Keep diagnostics out of the conversation.
      card.setAttribute('data-cn-art-state', 'malformed');
      card.setAttribute('data-cn-art-reason', degradation.code || 'unknown');
      const header = createEl(doc, 'div', 'cn-art-bubble-row');
      header.appendChild(createEl(doc, 'span', 'cn-art-bubble-badge cn-art-bubble-badge--err', '指针格式异常 · 已降级源码块'));
      header.appendChild(createEl(doc, 'span', 'cn-art-bubble-title', parsed.error?.message || '围栏指针格式不合法'));
      card.appendChild(header);
      card.appendChild(createEl(doc, 'div', DEGRADE_LINE_CLASS, degradation.line));

      const rawPre = createEl(doc, 'pre', BAD_POINTER_SOURCE_CLASS, rawFenceText);
      setAttr(rawPre, 'data-cn-art-bad-pointer-fallback', 'source');
      card.appendChild(rawPre);

      const actions = createEl(doc, 'div', 'cn-art-bubble-actions');
      const copyRawBtn = createEl(doc, 'button', 'cn-art-quiet-btn', '复制原指针');
      copyRawBtn.type = 'button';
      copyRawBtn.addEventListener('click', () => copyTextSafe(rawFenceText, cn, '已复制原指针源码'));
      actions.appendChild(copyRawBtn);
      if (parsed.error?.fixPrompt) {
        const btn = createEl(doc, 'button', 'cn-art-quiet-btn', '复制纠错提示');
        btn.type = 'button';
        btn.addEventListener('click', () => copyTextSafe(parsed.error.fixPrompt, cn));
        actions.appendChild(btn);
      }
      card.appendChild(actions);
      return { cardEl: card, inlineEntry: null };
    }

    const { id, rev } = parsed.pointer;
    if (resolved?.deleted === true && resolved.code === ERROR_CODES.MISSING_FILE) {
      const card = createEl(doc, 'div', 'cn-art-deleted', `已删除 Artifact · ${id} r${rev}`);
      setAttr(card, 'data-cn-art-state', 'deleted');
      return { cardEl: card, inlineEntry: null };
    }
    if (resolved && resolved.ok === false) {
      const code = normalizeFailureCode(resolved.code);
      const isDangling = code === ERROR_CODES.MISSING_FILE || code === ERROR_CODES.DANGLING_RECORD || resolved.dangling === true;
      const degradation = formatFailureDegradation({
        code,
        id,
        rev,
        detail: typeof resolved.reason === 'string' ? resolved.reason : null,
      });
      const rawFenceText = formatRawPointerSource(item);
      const card = createEl(doc, 'div', 'cn-art-bubble cn-art-bubble--error');
      card.setAttribute('data-cn-art-state', 'missing');
      card.setAttribute('data-cn-art-reason', degradation.code || 'unknown');
      if (isDangling) {
        card.hidden = true;
        card.setAttribute('data-cn-art-dangling', '1');
      }
      const header = createEl(doc, 'div', 'cn-art-bubble-row');
      header.appendChild(createEl(doc, 'span', 'cn-art-bubble-badge cn-art-bubble-badge--err', isDangling ? `${degradation.title} · 已降级源码块` : degradation.title));
      header.appendChild(createEl(doc, 'span', 'cn-art-bubble-title', `${id} · r${rev}`));
      card.appendChild(header);
      card.appendChild(createEl(doc, 'div', DEGRADE_LINE_CLASS, degradation.line));

      const rawPre = createEl(doc, 'pre', BAD_POINTER_SOURCE_CLASS, rawFenceText);
      setAttr(rawPre, 'data-cn-art-bad-pointer-fallback', 'source');
      card.appendChild(rawPre);

      const actions = createEl(doc, 'div', 'cn-art-bubble-actions');
      const copyBtn = createEl(doc, 'button', 'cn-art-quiet-btn', '复制纠错提示');
      copyBtn.type = 'button';
      copyBtn.addEventListener('click', () => copyTextSafe(degradation.fixPrompt, cn));
      actions.appendChild(copyBtn);

      const recheckBtn = createEl(doc, 'button', 'cn-art-quiet-btn', '重新检查');
      recheckBtn.type = 'button';
      recheckBtn.addEventListener('click', () => onRecheck?.({ id, rev }));
      actions.appendChild(recheckBtn);

      const copyRawBtn = createEl(doc, 'button', 'cn-art-quiet-btn', '复制原指针');
      copyRawBtn.type = 'button';
      copyRawBtn.addEventListener('click', () => copyTextSafe(rawFenceText, cn, '已复制原指针源码'));
      actions.appendChild(copyRawBtn);

      card.appendChild(actions);
      return { cardEl: card, inlineEntry: null };
    }

    const record = resolved?.record || null;
    const providerKey = normalizeProviderKey(record?.creatorProvider || 'neutral');
    const visual = resolveProviderVisual(providerKey, { styleMode });

    // pending：宿主已受理但记录尚未就绪 —— 绝不提供任何可点击入口（形态与旧版完全一致，零回归）
    if (!record) {
      const pendingCard = createEl(doc, 'div', 'cn-art-bubble');
      pendingCard.setAttribute('data-cn-art-state', 'pending');
      pendingCard.setAttribute('data-cn-art-id', id);
      pendingCard.setAttribute('data-cn-art-rev', String(rev));
      const prow = createEl(doc, 'div', 'cn-art-bubble-row');
      prow.appendChild(createEl(doc, 'span', 'cn-art-bubble-badge', 'Artifact'));
      prow.appendChild(createEl(doc, 'span', 'cn-art-bubble-title', `${id} · r${rev}`));
      const disabledBtn = createEl(doc, 'button', 'cn-art-quiet-btn', '放大');
      disabledBtn.type = 'button';
      setAttr(disabledBtn, 'aria-disabled', 'true');
      setAttr(disabledBtn, 'data-cn-art-disabled', '1');
      prow.appendChild(disabledBtn);
      pendingCard.appendChild(prow);
      return { cardEl: pendingCard, inlineEntry: null };
    }

    const type = String(record.type || 'unknown').toLowerCase();
    const card = createEl(doc, 'div', `cn-art-bubble cn-art-bubble--inline ${visual.motifClass}`);
    card.setAttribute('data-cn-art-state', 'ready');
    card.setAttribute('data-cn-art-id', id);
    card.setAttribute('data-cn-art-rev', String(rev));
    card.setAttribute('data-cn-art-inline', '1');
    // Keep the ledger identity intact when the user disables provider styling.
    card.setAttribute('data-provider-key', visual.providerKey);
    card.setAttribute('data-provider', visual.effectiveKey);
    card.setAttribute('data-style-mode', visual.isUnified ? 'unified' : 'provider');
    card.style.setProperty('--cn-art-accent', visual.accent);
    card.style.setProperty('--cn-art-tint', visual.tintBg);
    card.style.setProperty('--cn-art-border', visual.borderColor);

    const head = createEl(doc, 'div', INLINE_HEAD_CLASS);
    const left = createEl(doc, 'div', 'cn-art-bubble-head-left');
    left.appendChild(createProviderBadgeDom(doc, visual, { size: 18 }));
    const titleEl = createEl(doc, 'span', 'cn-art-bubble-title');
    left.appendChild(titleEl);
    const hintEl = createEl(doc, 'span', 'cn-art-status-hint');
    left.appendChild(hintEl);
    head.appendChild(left);
    const actions = createEl(doc, 'div', 'cn-art-bubble-head-actions');
    head.appendChild(actions);
    card.appendChild(head);
    setAttr(card, 'data-cn-art-provider', providerKey);
    if (providerKey === 'neutral') {
      const reason = createEl(doc, 'span', REASON_PILL_CLASS, resolveAttributionReason(record));
      setAttr(reason, 'data-cn-art-reason-source', record.attributionSource || record.attributionReason || 'unspecified');
      card.appendChild(reason);
    }

    const copyBtn = createEl(doc, 'button', 'cn-art-quiet-btn cn-art-bubble-copy-btn', '复制');
    copyBtn.type = 'button';
    copyBtn.addEventListener('click', (event) => {
      event?.stopPropagation?.();
      void handleCopySource(entry);
    });
    actions.appendChild(copyBtn);
    const menu = createBubbleMenu(card, actions);
    const meta = createEl(doc, 'div', 'cn-art-more-meta');
    meta.appendChild(createEl(doc, 'span', 'cn-art-bubble-provider', visual.label));
    const metaEl = createEl(doc, 'span', 'cn-art-bubble-meta');
    const summaryEl = createEl(doc, 'span', 'cn-art-bubble-summary');
    meta.appendChild(metaEl);
    meta.appendChild(summaryEl);
    menu.appendChild(meta);

    const degradeBarEl = createEl(doc, 'div', INLINE_DEGRADE_BAR_CLASS, '');
    setAttr(degradeBarEl, 'data-cn-art-degrade', '0');
    card.appendChild(degradeBarEl);

    const bodyEl = createEl(doc, 'div', INLINE_BODY_CLASS);
    setAttr(bodyEl, INLINE_LAZY_ATTR, 'pending');
    card.appendChild(bodyEl);

    const fadeEl = createEl(doc, 'div', INLINE_FADE_CLASS);
    setAttr(fadeEl, 'data-cn-art-fade', '0');
    card.appendChild(fadeEl);

    const expandBarEl = createEl(doc, 'div', INLINE_EXPAND_BAR_CLASS);
    const expandBtnEl = createEl(doc, 'button', INLINE_EXPAND_BTN_CLASS, '');
    expandBtnEl.type = 'button';
    expandBarEl.appendChild(expandBtnEl);
    card.appendChild(expandBarEl);

    const entry = {
      id,
      rev,
      type,
      record,
      ctx: ctxSnapshotOf(ctx),
      turnId: turnId || '',
      slotKey,
      projectId: ctx?.projectId || null,
      workspaceId: ctx?.workspaceId || null,
      conversationId: ctx?.conversationId || null,
      checkoutId: record?.checkoutId ?? ctx?.checkoutId ?? null,
      sha256: typeof record.sha256 === 'string' ? record.sha256.trim() : '',
      title: sanitizePlainDisplayText(record.title, 72) || humanizeArtifactId(id),
      summary: sanitizePlainDisplayText(record.summary, 140),
      metrics: normalizeInlineMetrics(record.metrics, type),
      hasSelfDesign: record.hasSelfDesign === true,
      jsDependent: false,
      downgraded: false,
      downgradedReason: '',
      warnings: [],
      renderMode: 'iframe',
      declarativeSpec: null,
      declarativeErrors: [],
      declarativeController: null,
      inlineUrl: '',
      sandboxOrigin: '',
      localPath: typeof record.localPath === 'string' ? record.localPath : '',
      relPath: typeof record.relPath === 'string' ? record.relPath : '',
      canvasMode: 'follow',
      sourceMode: 'preview',
      sourceText: null,
      sourceError: '',
      sourceTruncated: false,
      expanded: false,
      mounted: false,
      mountedUrl: '',
      hydrating: false,
      frameEl: null,
      frameLoad: null,
      frameError: false,
      previewRequest: 0,
      sourceEl: null,
      fallbackEl: null,
      fallbackText: '',
      visible: false,
      lastSeen: 0,
      order: 0,
      stateKey: '',
      mountable: RENDERABLE_TYPES.has(type),
      cardEl: card,
      slotEl: null,
      bodyEl,
      fadeEl,
      titleEl,
      summaryEl,
      metaEl,
      degradeBarEl,
      expandBarEl,
      expandBtnEl,
      hintEl,
      providerLabel: visual.label,
      sourceBtnEl: null,
      canvasBtnEl: null,
    };
    entry.stateKey = buildInlineStateKey(entry);

    const cachedCanvas = canvasModes.get(entry.stateKey);
    if (typeof cachedCanvas === 'string' && CANVAS_MODE_CYCLE.includes(cachedCanvas)) {
      entry.canvasMode = cachedCanvas;
    }
    syncExpandedState(entry);

    // 「放大」：侧栏只作放大 / 全屏，绝不是看内容的必经一步
    const zoomBtn = createEl(doc, 'button', `cn-art-quiet-btn cn-art-bubble-expand-btn ${ZOOM_BTN_CLASS}`, '放大');
    zoomBtn.type = 'button';
    zoomBtn.addEventListener('click', (event) => {
      event?.stopPropagation?.();
      const payload = {
        artifactId: id,
        rev,
        record,
        projectId: ctx?.projectId || null,
        workspaceId: ctx?.workspaceId || null,
        checkoutId: record?.checkoutId ?? ctx?.checkoutId ?? null,
        conversationId: ctx?.conversationId || null,
        expectedSha256: entry.sha256 || null,
        ...(entry.type === 'declarative' ? { parameterState: parametersFor(entry) } : {}),
      };
      onSelectArtifact?.(payload);
      onOpenArtifact?.(payload);
    });
    actions.appendChild(zoomBtn);

    entry.sourceBtnEl = bubbleMenuItem(menu, '源码', () => toggleSourceMode(entry), SOURCE_TOGGLE_CLASS);
    bubbleMenuItem(menu, '复制路径', () => {
      const target = entry.localPath || entry.relPath;
      if (!target) {
        cn?.toast?.('宿主未返回产物本地路径', 'info');
        return;
      }
      copyTextSafe(target, cn, '已复制产物本地路径');
    });
    bubbleMenuItem(menu, '下载', () => void handleDownload(entry));

    if (type === 'html') {
      entry.canvasBtnEl = bubbleMenuItem(menu, '', () => {
        const idx = CANVAS_MODE_CYCLE.indexOf(entry.canvasMode);
        entry.canvasMode = CANVAS_MODE_CYCLE[(idx + 1) % CANVAS_MODE_CYCLE.length];
        canvasModes.set(entry.stateKey, entry.canvasMode);
        renderCanvasButton(entry);
        void requestInlinePreview(entry, { force: true });
      }, CANVAS_TOGGLE_CLASS);
    }

    expandBtnEl.addEventListener('click', (event) => {
      event?.stopPropagation?.();
      if (!entry.metrics.shouldCollapse) return;
      const next = !entry.expanded;
      entry.expanded = next;
      if (next) expandedState.set(entry.stateKey);
      else expandedState.delete(entry.stateKey);
      // 展开 / 收起永远只在气泡内原地切换，绝不触发 onSelectArtifact、绝不跳侧栏
      renderInlineEntry(entry);
    });

    if (!entry.mountable) {
      entry.fallbackText = '此产物类型暂不支持气泡内直接渲染，可在气泡内查看源码、复制本地路径，或点「放大」到侧栏查看';
    }

    renderInlineEntry(entry);
    return { cardEl: card, inlineEntry: entry };
  }

  function makeCacheKey({ projectId, workspaceId, conversationId, turnId, id, rev }) {
    return `${projectId || ''}:${workspaceId || ''}:${conversationId || ''}:${turnId || ''}:${id}:r${rev}`;
  }

  async function resolvePointerWithHost({ projectId, workspaceId, conversationId, turnId, id, rev }) {
    const cacheKey = makeCacheKey({ projectId, workspaceId, conversationId, turnId, id, rev });
    if (resolvedCache.has(cacheKey)) {
      return resolvedCache.get(cacheKey);
    }
    if (typeof cn?.host !== 'function' || !projectId) {
      return null;
    }
    try {
      const epoch = cacheEpoch;
      const res = await cn.host(HOST_METHODS.RESOLVE_POINTER, {
        projectId,
        workspaceId: workspaceId || null,
        conversationId,
        turnId,
        id,
        rev,
      });
      if ((res?.ok === true || res?.deleted === true) && epoch === cacheEpoch) {
        resolvedCache.set(cacheKey, res);
      }
      return res;
    } catch (err) {
      return { ok: false, code: ERROR_CODES.UNREADABLE, reason: err?.message ?? '宿主解析失败' };
    }
  }

  function normalizeConvertLang(rawLang) {
    const token = String(rawLang || '').trim().toLowerCase().split(/\s+/)[0] || '';
    if (!CONVERTIBLE_LANGS.has(token)) return null;
    if (token === 'htm') return 'html';
    if (token === 'mmd') return 'mermaid';
    if (token === 'md') return 'markdown';
    return token;
  }

  function isConvertibleCodeBody(text) {
    const normalized = normalizeNewlines(String(text || '')).trim();
    if (!normalized) return false;
    const lines = normalized.split('\n').filter((line) => line.trim().length > 0);
    return lines.length >= CONVERT_MIN_LINES || normalized.length >= CONVERT_MIN_CHARS;
  }

  const conversionState = new WeakMap();

  function buildManualConvertBar({ turnId, convertKey, kind, lang, content, title, ctx }) {
    const bar = createEl(doc, 'div', CONVERT_BAR_CLASS);
    setAttr(bar, 'data-cn-art-convert-bar', '1');
    setAttr(bar, 'data-cn-art-convert-kind', kind);
    setAttr(bar, 'data-cn-art-convert-key', convertKey);
    setAttr(bar, 'data-turn-id', turnId);

    const label = kind === 'reply' ? '将此回复转为 Artifact' : '转为 Artifact';
    const reply = kind === 'reply';
    const btn = reply
      ? createEl(doc, 'button', `msg-action ${CONVERT_BTN_CLASS} ${REPLY_ICON_CLASS}`)
      : createEl(doc, 'button', `cn-art-quiet-btn ${CONVERT_BTN_CLASS}`, label);
    if (reply) {
      setAttr(btn, 'title', label);
      setAttr(btn, 'aria-label', label);
      const svg = doc.createElementNS('http://www.w3.org/2000/svg', 'svg');
      for (const [name, value] of Object.entries({
        width: '16', height: '16', viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor',
        'stroke-width': '1.7', 'stroke-linejoin': 'round', 'stroke-linecap': 'round', 'aria-hidden': 'true',
      })) setAttr(svg, name, value);
      const path = doc.createElementNS('http://www.w3.org/2000/svg', 'path');
      setAttr(path, 'd', 'M12 2 3 7v10l9 5 9-5V7L12 2ZM3 7l9 5 9-5M12 12v10M7.5 4.5l9 5');
      svg.appendChild(path);
      btn.appendChild(svg);
    }
    btn.type = 'button';
    setAttr(btn, 'data-cn-art-convert-lang', lang);

    const statusEl = createEl(doc, 'span', 'cn-art-convert-status', '');
    bar.appendChild(btn);
    if (!reply) bar.appendChild(statusEl);
    function reportError(message) {
      if (reply) cn?.toast?.(message, 'bad');
      else statusEl.textContent = message;
    }
    const state = { content, ctx, record: null };
    conversionState.set(bar, state);
    function open(record) {
      onSelectArtifact?.({ ...record, projectId: ctx.projectId, workspaceId: ctx.workspaceId,
        conversationId: ctx.conversationId, expectedSha256: record.sha256 });
      onOpenArtifact?.(record);
    }
    let busy = false;
    btn.addEventListener('click', async (event) => {
      event?.stopPropagation?.();
      if (busy) return;
      if (state.record) {
        open(state.record);
        return;
      }
      if (typeof cn?.host !== 'function' || !ctx?.projectId) {
        reportError('当前未关联本地项目，无法落盘');
        return;
      }
      busy = true;
      btn.disabled = true;
      if (!reply) btn.textContent = '正在转换…';
      statusEl.textContent = '';
      try {
        const res = await cn.host(HOST_METHODS.CREATE_MANUAL_ARTIFACT, {
          projectId: ctx.projectId,
          workspaceId: ctx.workspaceId || null,
          conversationId: ctx.conversationId || null,
          turnId,
          lang,
          content,
          title: title || null,
          sourceKind: kind,
        });
        if (!res || res.ok !== true || !res.record) {
          reportError(typeof res?.reason === 'string' && res.reason ? res.reason : '转换失败');
          btn.disabled = false;
          if (!reply) btn.textContent = label;
          return;
        }
        state.record = res.record;
        btn.disabled = false;
        if (!reply) btn.textContent = '打开预览';
        statusEl.textContent = res.deduped
          ? `已复用相同快照 · ${res.record.artifactId}.r${res.record.rev}`
          : `已转为 Artifact · ${res.record.artifactId}.r${res.record.rev}`;
        cn?.toast?.(statusEl.textContent, 'ok');
        open(res.record);
      } catch (err) {
        reportError(err?.message || '转换失败');
        btn.disabled = false;
        if (!reply) btn.textContent = label;
      } finally {
        busy = false;
      }
    });
    return bar;
  }

  function syncManualConvertControlsForTurn(turnEl, turnId, ctx) {
    if (!turnEl || typeof turnEl.querySelectorAll !== 'function') return;
    if (typeof cn?.host !== 'function' || !ctx?.projectId) return;
    if (isQuestionOrElicitationNode(turnEl) || turnEl.closest?.(QUESTION_CARD_SELECTOR)) return;

    const existingBars = new Map();
    for (const node of queryAll(turnEl, `.${CONVERT_BAR_CLASS}`)) {
      if (getAttr(node, 'data-turn-id') === turnId) {
        const key = getAttr(node, 'data-cn-art-convert-key');
        if (key) existingBars.set(key, node);
      }
    }

    const activeKeys = new Set();

    // 1. Eligible ordinary fenced code blocks (never cn-artifact, never streaming/truncated)
    const langNodes = queryAll(turnEl, '.md-pre-lang');
    let ordinal = 0;
    for (const langEl of langNodes) {
      const rawLang = readText(langEl).trim();
      const firstToken = rawLang.toLowerCase().split(/\s+/)[0] || '';
      if (FENCE_LANGS.includes(firstToken)) continue;
      const lang = normalizeConvertLang(rawLang);
      if (!lang) continue;

      const classification = classifyFenceInTurn(langEl, turnEl);
      if (classification.excluded || classification.isStreaming) continue;
      const preWrap = classification.preWrap;
      if (!preWrap || !preWrap.parentNode || typeof preWrap.insertAdjacentElement !== 'function') continue;
      if (getAttr(preWrap, 'data-live') === 'true') continue;
      if (queryAll(preWrap, '.md-pre-live, [data-live="true"], .file-pane-truncated, .md-pre-more').length > 0) continue;

      const codeEl = queryAll(preWrap, 'code')[0] || preWrap;
      const rawBody = readText(codeEl);
      if (!isConvertibleCodeBody(rawBody)) continue;

      const convertKey = `code:${classification.anchorKey}:${ordinal++}:${lang}:${rawBody.length}`;
      activeKeys.add(convertKey);
      if (existingBars.has(convertKey)) continue;

      const bar = buildManualConvertBar({
        turnId,
        convertKey,
        kind: 'code',
        lang,
        content: rawBody,
        title: `${lang.toUpperCase()} 代码块快照`,
        ctx,
      });
      preWrap.insertAdjacentElement('afterend', bar);
    }

    // The final answer and its action row can be in separate timeline articles.
    const row = queryAll(turnEl, 'article.msg-agent .msg-agent-actions .msg-actions').at(-1);
    if (row && !isTurnStreamingDom(turnEl) && !turnEl.querySelector('.turn-timeline[data-live="1"]')) {
      const parts = queryAll(turnEl,
        '.turn-timeline .timeline-message[data-final="1"] .assistant-output-part, article.msg-agent .assistant-output[data-output-status="completed"] .assistant-output-part');
      if (!parts.length) {
        const legacy = queryAll(turnEl, 'article.msg-agent .msg-body-wrap').at(-1);
        if (legacy) parts.push(legacy);
      }
      // Exclude mounted previews and our own controls from the snapshot.
      const skip = `${INJECTED_CONTAINER_SELECTOR}, .${CONVERT_BAR_CLASS}, .md-pre-head, .cn-art-gallery`;
      function replyText(node) {
        if (node.matches?.(skip)) return '';
        if (!node.childNodes || !node.querySelector?.(skip)) return readText(node);
        return Array.from(node.childNodes, replyText).join('');
      }
      const content = parts.map(replyText).map(normalizeNewlines).join('\n\n').trim();
      if (content) {
        const convertKey = `reply:${turnId}`;
        activeKeys.add(convertKey);
        let bar = existingBars.get(convertKey);
        const prior = conversionState.get(bar);
        if (prior?.content !== content || !contextsMatch(prior.ctx, ctx)) {
          bar?.remove();
          const title = sanitizePlainDisplayText(content.split('\n')[0].replace(/^#+\s*/, ''), 48) || '助手回复快照';
          bar = buildManualConvertBar({ turnId, convertKey, kind: 'reply', lang: 'markdown', content, title, ctx });
        }
        const link = row.querySelector('a.msg-action[aria-label="执行记录"], a.msg-action[aria-label="Execution records"]');
        let anchor = link;
        while (anchor && anchor.parentNode !== row) anchor = anchor.parentNode;
        const children = Array.from(row.children);
        if (anchor) {
          if (children[children.indexOf(anchor) + 1] !== bar) anchor.insertAdjacentElement('afterend', bar);
        } else if (children.at(-1) !== bar) {
          row.appendChild(bar);
        }
      }
    }

    for (const [key, node] of existingBars.entries()) {
      if (!activeKeys.has(key)) {
        try { node.remove(); } catch { /* ignore */ }
      }
    }
  }

  async function scanNow() {
    if (tripped || disposed) return;
    const settings = getSettings?.() || {};
    const route = getContext?.();
    if (route?.view && route.view !== 'sessions') gallery.clear();
    else for (const turn of queryAll(doc, 'div.chat-turn[data-turn-id]')) {
      try { gallery.scan(turn); } catch { /* Keep unresolved paths as ordinary text. */ }
    }
    if (!enabled) return;
    if (settings.bubbleInjectionEnabled === false) {
      clearAllInjected();
      unfoldAll();
      return;
    }

    pruneFolds();
    syncHostTheme();

    const scanStartedMs = nowMs();
    const pendingInline = [];
    const startedAt = new Date().toISOString();
    totalScans++;
    const epochAtStart = cacheEpoch;

    const ctx = getContext?.() || {};
    const snapshot = {
      at: startedAt,
      projectId: ctx.projectId || null,
      workspaceId: ctx.workspaceId || null,
      conversationId: ctx.conversationId || null,
      view: ctx.view || null,
      turnsScanned: 0,
      candidateFences: 0,
      excludedFences: 0,
      validFences: 0,
      injectedSlots: 0,
      injectedDecks: 0,
      injectedCards: 0,
      foldedFences: 0,
      pathCounts: { timeline: 0, output: 0, legacy: 0 },
      fenceResults: [],
      error: null,
    };
    const foldedThisPass = new Set();

    try {
      if (!doc || typeof doc.querySelectorAll !== 'function') {
        lastScan = snapshot;
        return;
      }

      // If route explicitly specifies a non-sessions view (e.g. plugin diagnostics page), skip chat DOM mutation
      if (ctx.view && ctx.view !== 'sessions') {
        clearAllInjected();
        unfoldAll();
        lastScan = snapshot;
        return;
      }

      const turns = doc.querySelectorAll('div.chat-turn[data-turn-id]');
      snapshot.turnsScanned = turns.length;

      for (const turnEl of turns) {
        const turnId = turnEl.getAttribute('data-turn-id');
        if (!turnId) continue;

        const scan = {};
        latestScanByTurn.set(turnEl, scan);
        const { found: fences, excluded } = scanTurnElementForFences(turnEl, { collectStats: true });
        snapshot.excludedFences += excluded.length;
        snapshot.candidateFences += fences.length;

        if (fences.length === 0) {
          for (const stale of collectTurnContainers(turnEl)) {
            stale.remove();
          }
          for (const rec of [...foldedRegistry.values()]) {
            if (rec.turnEl === turnEl) {
              unfoldRecord(rec);
              foldedRegistry.delete(rec.preWrap);
            }
          }
          syncManualConvertControlsForTurn(turnEl, turnId, ctx);
          continue;
        }

        for (const item of fences) {
          if (item.parsed.status === 'valid') snapshot.validFences++;
          if (snapshot.pathCounts[item.pathKind] !== undefined) {
            snapshot.pathCounts[item.pathKind]++;
          }
        }

        // Bug #2：每个围栏独立成卡，紧贴它自己的 <figure class="md-pre"> 之后就地嵌位，
        // 绝不把同一 anchor 里的多张卡合并堆到整条回复末尾。
        const plans = fences.map((item, ordinal) => ({
          item,
          ordinal,
          anchorEl: item.anchorEl,
          anchorKey: item.anchorKey,
          pathKind: item.pathKind,
          slotKey: `${item.anchorKey}#${ordinal}`,
          mode: resolveSlotMode(item),
        }));

        // 幂等与清理：旧版 deck（无 data-cn-art-slot）、已无对应围栏的 slot、位置漂移的 slot 一律移除。
        for (const node of collectTurnContainers(turnEl)) {
          const slotKey = getAttr(node, 'data-cn-art-slot');
          if (!slotKey || getAttr(node, 'data-turn-id') !== turnId) {
            node.remove();
            continue;
          }
          const plan = plans.find((p) => p.slotKey === slotKey);
          if (!plan) {
            node.remove();
            continue;
          }
          if ((getAttr(node, 'data-cn-art-mode') || 'inplace') !== plan.mode) {
            node.remove();
            continue;
          }
          if (!slotMatchesFence(plan.item, node)) node.remove();
        }

        const projectKey = ctx.projectId || '';
        const workspaceKey = ctx.workspaceId || '';
        const convKey = ctx.conversationId || '';
        const styleMode = settings.styleMode || 'provider';

        const planStates = plans.map((plan) => {
          const slotSig = `${turnId}|${plan.anchorKey}|${plan.slotKey}|${plan.mode}|${projectKey}|${workspaceKey}|${convKey}|${cacheEpoch}|${styleMode}|${plan.item.signature}`;
          const existing = findTurnSlot(turnEl, plan.slotKey);
          const reusable = Boolean(existing) && getAttr(existing, 'data-slot-sig') === slotSig;
          return { plan, slotSig, existing: reusable ? existing : null };
        });

        const toResolve = planStates.filter((state) => !state.existing);
        const resolvedNew = await Promise.all(
          toResolve.map((state) =>
            state.plan.item.parsed.status === 'valid'
              ? resolvePointerWithHost({
                  projectId: ctx.projectId,
                  workspaceId: ctx.workspaceId,
                  conversationId: ctx.conversationId,
                  turnId,
                  id: state.plan.item.parsed.pointer.id,
                  rev: state.plan.item.parsed.pointer.rev,
                })
              : Promise.resolve(null),
          ),
        );
        const freshResolved = new Map(toResolve.map((state, i) => [state.plan.slotKey, resolvedNew[i]]));

        // Strict post-await re-verification: enabled, connected, same route/context, same fence signatures
        if (latestScanByTurn.get(turnEl) !== scan) continue;
        const currentCtx = getContext?.() || {};
        const stale =
          !enabled ||
          tripped ||
          disposed ||
          turnEl.isConnected === false ||
          getAttr(turnEl, 'data-turn-id') !== turnId ||
          !contextsMatch(ctx, currentCtx) ||
          epochAtStart !== cacheEpoch;
        if (stale) {
          // 立即还原红线：异步结果过期时绝不留下任何旧折叠
          for (const item of fences) {
            if (foldedRegistry.has(item.preWrap)) unfoldPreWrap(item.preWrap);
          }
          continue;
        }

        const latestFences = scanTurnElementForFences(turnEl);
        // History remounts can replace the DOM with identical text. A matching
        // pointer alone does not authorize folding the old or recycled nodes.
        if (latestFences.length !== fences.length || planStates.some(({plan, existing}, i) => {
          const now = latestFences[i], old = plan.item;
          return now.preWrap !== old.preWrap || now.anchorEl !== old.anchorEl ||
            now.rawBody !== old.rawBody || now.signature !== old.signature ||
            resolveSlotMode(now) !== plan.mode || (existing && !slotMatchesFence(now, existing));
        })) {
          scheduleScan();
          for (const item of fences) {
            if (foldedRegistry.has(item.preWrap)) unfoldPreWrap(item.preWrap);
          }
          continue;
        }

        for (const state of planStates) {
          const { plan, slotSig, existing } = state;
          const item = plan.item;
          const id = item.parsed.pointer?.id || '-';
          const rev = item.parsed.pointer?.rev || null;

          if (existing) {
            const cardEl = childList(existing)[0] || null;
            const cached = item.parsed.status === 'valid'
              ? resolvedCache.get(makeCacheKey({
                  projectId: ctx.projectId,
                  workspaceId: ctx.workspaceId,
                  conversationId: ctx.conversationId,
                  turnId,
                  id,
                  rev,
                }))
              : null;
            const domState = getAttr(cardEl, 'data-cn-art-state');
            const domReason = getAttr(cardEl, 'data-cn-art-reason');
            snapshot.injectedSlots++;
            snapshot.injectedCards++;
            const folded = applyFoldState({
              item,
              resolved: cached,
              cardEl,
              slotEl: existing,
              turnEl,
              turnId,
              ctx,
              epochAtStart,
              foldedThisPass,
            });
            // 复扫时以 DOM 里真实渲染的卡片状态为准，绝不把 missing / 未闭合写回 valid
            snapshot.fenceResults.push({
              turnId,
              pathKind: item.pathKind,
              id,
              rev,
              state: domState || (cached?.ok ? 'ready' : item.parsed.status),
              reason: domReason || (cached?.ok ? 'cached_ok' : (item.parsed.error?.message || null)),
              foldable: cached?.foldable === true,
              folded,
              foldBlockReason: item.foldBlockReason ?? null,
              creatorProvider: cached?.record?.creatorProvider || null,
            });
            continue; // Idempotent: already rendered with exact signature
          }

          const resolved = freshResolved.get(plan.slotKey) || null;
          const { cardEl, inlineEntry } = buildCardDom({
            item,
            resolved,
            styleMode,
            ctx,
            turnId,
            slotKey: plan.slotKey,
            onRecheck: recheckPointer,
          });
          const slotEl = createSlotElement(doc, {
            turnId,
            anchorKey: plan.anchorKey,
            slotKey: plan.slotKey,
            mode: plan.mode,
            pathKind: plan.pathKind,
            slotSig,
          });
          slotEl.appendChild(cardEl);

          const staleExisting = findTurnSlot(turnEl, plan.slotKey);
          const target = plan.mode === 'inplace' ? item.preWrap : plan.anchorEl;
          if (!target?.parentNode) continue;
          if (staleExisting && slotMatchesFence(item, staleExisting)) staleExisting.replaceWith(slotEl);
          else {
            staleExisting?.remove();
            target.insertAdjacentElement('afterend', slotEl);
          }

          snapshot.injectedSlots++;
          snapshot.injectedCards++;
          // 卡片已实际插入 DOM 之后才允许折叠原围栏
          const folded = applyFoldState({
            item,
            resolved,
            cardEl,
            slotEl,
            turnEl,
            turnId,
            ctx,
            epochAtStart,
            foldedThisPass,
          });
          snapshot.fenceResults.push({
            turnId,
            pathKind: item.pathKind,
            id,
            rev,
            state: cardEl.getAttribute('data-cn-art-state') || item.parsed.status,
            reason: resolved?.ok === false ? (normalizeFailureCode(resolved.code) || resolved.reason || 'resolve_failed') : 'ok',
            foldable: resolved?.foldable === true,
            folded,
            foldBlockReason: item.foldBlockReason ?? null,
            creatorProvider: resolved?.record?.creatorProvider || null,
          });

          if (inlineEntry) {
            inlineEntry.cardEl = cardEl;
            inlineEntry.slotEl = slotEl;
            if (inlineEntry.mountable) pendingInline.push(requestInlinePreview(inlineEntry));
          }
        }
        syncManualConvertControlsForTurn(turnEl, turnId, ctx);
      }

      if (pendingInline.length > 0) {
        try {
          await Promise.all(pendingInline);
        } catch {
          // 单个内嵌预览失败绝不影响整轮扫描
        }
      }
      pruneInlineEntries();

      snapshot.injectedDecks = snapshot.injectedSlots;
      pruneFolds();
      snapshot.foldedFences = foldedRegistry.size;
      consecutiveErrors = 0;
    } catch (err) {
      snapshot.error = err?.message || String(err);
      consecutiveErrors++;
      // 首个异常立即还原全部折叠，绝不吞回复正文
      unfoldAll();
      if (consecutiveErrors >= MAX_CONSECUTIVE_ERRORS) {
        tripBreaker(err?.message || 'DOM 锚点异常');
      }
    } finally {
      const durationMs = nowMs() - scanStartedMs;
      scanCount += 1;
      scanMsSum += durationMs;
      if (durationMs > maxScanMs) maxScanMs = durationMs;
      lastScan = snapshot;
      if (snapshot.turnsScanned > 0 || snapshot.candidateFences > 0 || snapshot.error) {
        lastChatScan = snapshot;
      }
    }
  }

  function scheduleScan() {
    if (tripped || disposed) return;
    if (scanTimer) clearTimeout(scanTimer);
    scanTimer = setTimeout(() => {
      scanTimer = null;
      void scanNow();
    }, 120);
  }

  function start() {
    if (disposed) return;
    if (!doc?.body || typeof globalThis.MutationObserver !== 'function') return;
    if (observer) return;
    const docEl = doc?.documentElement;
    if (docEl && !themeObserver) {
      try {
        themeObserver = new globalThis.MutationObserver(() => syncHostTheme());
        themeObserver.observe(docEl, { attributes: true, attributeFilter: ['data-theme'] });
      } catch {
        themeObserver = null;
      }
    }
    observer = new globalThis.MutationObserver(() => scheduleScan());
    observer.observe(doc.body, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
      attributeFilter: ['data-turn-id', 'data-streaming', 'data-live', 'data-final', 'data-progress', 'data-output-status', 'class'],
    });
    scheduleScan();
  }

  function setEnabled(nextEnabled) {
    enabled = Boolean(nextEnabled);
    if (!enabled) {
      if (scanTimer) clearTimeout(scanTimer);
      clearAllInjected();
      unfoldAll();
    } else if (!tripped && !disposed) {
      scheduleScan();
    }
  }

  function recordDiffersFromEvent(record, eventPayload) {
    if (!record) return true;
    if (typeof eventPayload.sha256 === 'string' && eventPayload.sha256.length > 0 &&
        record.sha256 !== eventPayload.sha256) return true;
    if (eventPayload.creatorProvider !== undefined &&
        normalizeProviderKey(record.creatorProvider || 'neutral') !==
          normalizeProviderKey(eventPayload.creatorProvider || 'neutral')) return true;
    if (eventPayload.attributionSource !== undefined &&
        (record.attributionSource || null) !== (eventPayload.attributionSource || null)) return true;
    if (eventPayload.attributionReason !== undefined &&
        (record.attributionReason || null) !== (eventPayload.attributionReason || null)) return true;
    if (eventPayload.attributionDetail !== undefined &&
        (record.attributionDetail || null) !== (eventPayload.attributionDetail || null)) return true;
    return false;
  }

  function invalidateCache(eventPayload = null) {
    // Bug #3：归属晋升（neutral -> 真实模型）即使 sha256 不变也必须失效缓存并刷新卡片显示。
    // 同时保留「同一条记录重复广播不自我失效重扫」的防循环语义。
    const eventRecord = eventPayload?.record && typeof eventPayload.record === 'object' ? eventPayload.record : null;
    const effective = eventRecord ? { ...eventRecord, ...eventPayload } : eventPayload;
    if (effective?.deleted) {
      for (const bar of queryAll(doc, `.${CONVERT_BAR_CLASS}`)) {
        const state = conversionState.get(bar);
        const rec = state?.record;
        if (rec && rec.projectId === effective.projectId && rec.artifactId === effective.artifactId &&
            (!rec.checkoutId || !effective.checkoutId || rec.checkoutId === effective.checkoutId) &&
            rec.rev === effective.rev && rec.sha256 === effective.sha256) bar.remove();
      }
    }
    const hasComparable = Boolean(
      effective && (
        (typeof effective.sha256 === 'string' && effective.sha256.length > 0) ||
        effective.creatorProvider !== undefined ||
        effective.attributionSource !== undefined ||
        effective.attributionReason !== undefined ||
        effective.attributionDetail !== undefined
      ),
    );
    if (effective && effective.artifactId && effective.rev && hasComparable) {
      let anyChanged = false;
      const suffix = `:${effective.artifactId}:r${effective.rev}`;
      for (const [key, val] of [...resolvedCache.entries()]) {
        if (!key.endsWith(suffix)) continue;
        if (effective.deleted || recordDiffersFromEvent(val?.record || null, effective)) {
          resolvedCache.delete(key);
          anyChanged = true;
        }
      }
      if (!anyChanged && !effective.deleted) {
        return;
      }
      inlineResults.clear();
      cacheEpoch++;
      pruneFolds();
      scheduleScan();
      return;
    }

    inlineResults.clear();
    cacheEpoch++;
    resolvedCache.clear();
    pruneFolds();
    scheduleScan();
  }

  function dispose() {
    enabled = false;
    disposed = true;
    gallery.dispose();
    if (scanTimer) clearTimeout(scanTimer);
    if (observer) {
      observer.disconnect();
      observer = null;
    }
    if (themeObserver) {
      try { themeObserver.disconnect(); } catch { /* ignore */ }
      themeObserver = null;
    }
    clearAllInjected();
    unfoldAll();
    parameterStates.clear();
  }

  // The toolbar and panel switcher don't identify a fence. Only bind when
  // exactly one live occurrence matches the selected ledger record.
  function uniqueParametersFor(record, conversationId) {
    if (record?.type !== 'declarative' || !record.sha256) return undefined;
    let match;
    for (const entry of inlineEntries.values()) {
      if (entry.projectId !== record.projectId || entry.conversationId !== conversationId ||
          entry.id !== record.artifactId || Number(entry.rev) !== Number(record.rev) ||
          entry.sha256 !== record.sha256 || entry.checkoutId !== record.checkoutId ||
          !isInlineEntryAlive(entry)) continue;
      if (match) return undefined;
      match = entry;
    }
    return match && parametersFor(match);
  }

  function getDiagnostics() {
    return {
      pluginVersion: PLUGIN_VERSION,
      buildTag: PLUGIN_BUILD_TAG,
      enabled,
      tripped,
      trippedReason,
      disposed,
      observerActive: Boolean(observer),
      consecutiveErrors,
      cachedPointers: resolvedCache.size,
      foldedFences: foldedRegistry.size,
      totalScans,
      mountedInlineFrames: countMountedFrames(),
      unloadedInlinePlaceholders: countUnloadedPlaceholders(),
      inlinePreviewRequests,
      avgScanMs: scanCount > 0 ? Math.round((scanMsSum / scanCount) * 100) / 100 : 0,
      maxScanMs: Math.round(maxScanMs * 100) / 100,
      lastScan,
      lastChatScan,
    };
  }

  return {
    start,
    scanNow,
    scheduleScan,
    setEnabled,
    invalidateCache,
    recheckPointer,
    uniqueParametersFor,
    dispose,
    getDiagnostics,
  };
}