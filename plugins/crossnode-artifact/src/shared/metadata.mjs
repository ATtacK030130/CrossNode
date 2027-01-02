/**
 * Host-side deterministic human title, summary & inline layout metric derivation (M2b).
 *
 * Security & design rules:
 * - Pure JS, zero LLM calls, zero external dependencies.
 * - Derived strictly from verified local disk bytes on host (NEVER from untrusted fence fields).
 * - Strips control characters & Unicode BiDi override/isolate controls; outputs bounded plain text only.
 * - Computes deterministic collapse/height metrics using INLINE_COLLAPSE_THRESHOLDS so short content
 *   never collapses unnecessarily and long content defaults to a scannable preview viewport.
 */

import { INLINE_COLLAPSE_THRESHOLDS } from './contracts.mjs';

const BIDI_AND_CONTROL_RE = /[\u0000-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;
const MAX_TITLE_CHARS = 72;
const MAX_SUMMARY_CHARS = 140;

export function sanitizePlainDisplayText(raw, maxLen = MAX_SUMMARY_CHARS) {
  if (typeof raw !== 'string') return '';
  const cleaned = raw
    .replace(BIDI_AND_CONTROL_RE, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return '';
  if (cleaned.length <= maxLen) return cleaned;
  return cleaned.slice(0, Math.max(1, maxLen - 1)).trimEnd() + '…';
}

function decodeBasicHtmlEntities(text) {
  return String(text ?? '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => {
      const cp = Number.parseInt(hex, 16);
      return Number.isFinite(cp) && cp >= 32 && cp <= 0x10ffff ? String.fromCodePoint(cp) : ' ';
    })
    .replace(/&#([0-9]+);/g, (_, dec) => {
      const cp = Number.parseInt(dec, 10);
      return Number.isFinite(cp) && cp >= 32 && cp <= 0x10ffff ? String.fromCodePoint(cp) : ' ';
    });
}

function stripMarkdownInline(raw) {
  return String(raw ?? '')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/__([^_]+)__/g, '$1')
    .replace(/\*([^*]+)\*/g, '$1')
    .replace(/~~([^~]+)~~/g, '$1')
    .replace(/^[-*+]\s+\[[ xX]\]\s*/, '')
    .replace(/^[-*+]\s+/, '')
    .replace(/^\d+\.\s+/, '')
    .replace(/^>\s*/, '')
    .trim();
}

export function humanizeArtifactId(artifactId) {
  const cleaned = sanitizePlainDisplayText(String(artifactId || ''), 64);
  if (!cleaned) return '未命名产物';
  return cleaned
    .split(/[-_]+/)
    .filter(Boolean)
    .map((w) => (w.length > 0 ? w[0].toUpperCase() + w.slice(1) : w))
    .join(' ');
}

function parseSvgDimensions(svgText) {
  if (typeof svgText !== 'string' || !svgText) return null;
  const vb = /viewBox\s*=\s*["']\s*([+-]?[\d.]+)[,\s]+([+-]?[\d.]+)[,\s]+([+-]?[\d.]+)[,\s]+([+-]?[\d.]+)\s*["']/i.exec(svgText);
  if (vb) {
    const w = Number(vb[3]);
    const h = Number(vb[4]);
    if (Number.isFinite(w) && Number.isFinite(h) && w > 0 && h > 0) {
      return { width: w, height: h };
    }
  }
  const wm = /\bwidth\s*=\s*["']\s*(\d+(?:\.\d+)?)(?:px)?\s*["']/i.exec(svgText);
  const hm = /\bheight\s*=\s*["']\s*(\d+(?:\.\d+)?)(?:px)?\s*["']/i.exec(svgText);
  if (wm && hm) {
    const w = Number(wm[1]);
    const h = Number(hm[1]);
    if (Number.isFinite(w) && Number.isFinite(h) && w > 0 && h > 0) {
      return { width: w, height: h };
    }
  }
  return null;
}

function clampInt(n, min, max) {
  const v = Math.round(Number(n) || 0);
  return Math.max(min, Math.min(max, v));
}

function deriveMarkdownMetadata(text, artifactId) {
  const lines = String(text ?? '').replace(/\r\n?/g, '\n').split('\n');
  let h1 = '';
  let firstHeading = '';
  let summary = '';
  let headingCount = 0;
  let tableRows = 0;
  let codeLines = 0;
  let nonEmptyLines = 0;
  let inCode = false;

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (/^```/.test(trimmed)) {
      inCode = !inCode;
      continue;
    }
    if (inCode) {
      codeLines++;
      nonEmptyLines++;
      continue;
    }
    if (!trimmed) continue;
    nonEmptyLines++;

    const hm = /^(#{1,6})\s+(.+)$/.exec(trimmed);
    if (hm) {
      headingCount++;
      const cleanH = sanitizePlainDisplayText(stripMarkdownInline(hm[2]), MAX_TITLE_CHARS);
      if (!firstHeading && cleanH) firstHeading = cleanH;
      if (!h1 && hm[1].length === 1 && cleanH) h1 = cleanH;
      continue;
    }
    if (/^[-*_]{3,}$/.test(trimmed)) continue;
    if (/^\|?[\s:-]+\|[\s|:-]*$/.test(trimmed)) continue;
    if (trimmed.includes('|')) {
      tableRows++;
      if (!summary) {
        const cells = trimmed.replace(/^\||\|$/g, '').split('|').map((c) => stripMarkdownInline(c)).filter(Boolean);
        if (cells.length >= 2) {
          summary = sanitizePlainDisplayText(cells.join(' · '), MAX_SUMMARY_CHARS);
        }
      }
      continue;
    }
    if (!summary) {
      const candidate = sanitizePlainDisplayText(stripMarkdownInline(trimmed), MAX_SUMMARY_CHARS);
      if (candidate && candidate !== h1) summary = candidate;
    }
  }

  const charCount = String(text ?? '').trim().length;
  // Estimate rendered vertical height at ~640px inline bubble width
  const wrappedLines = lines.reduce((acc, line) => {
    const len = line.trim().length;
    if (!len) return acc + 0.35;
    return acc + Math.max(1, Math.ceil(len / 44));
  }, 0);
  const estimatedHeightPx = clampInt(
    44 + wrappedLines * 25 + headingCount * 18 + tableRows * 10 + codeLines * 4,
    INLINE_COLLAPSE_THRESHOLDS.SHORT_MIN_HEIGHT_PX,
    2400,
  );

  const shouldCollapse =
    nonEmptyLines > INLINE_COLLAPSE_THRESHOLDS.MARKDOWN_MAX_LINES ||
    charCount > INLINE_COLLAPSE_THRESHOLDS.MARKDOWN_MAX_CHARS ||
    estimatedHeightPx > INLINE_COLLAPSE_THRESHOLDS.MARKDOWN_COLLAPSE_THRESHOLD_PX;

  const title = h1 || firstHeading || humanizeArtifactId(artifactId);
  if (!summary) {
    summary = headingCount > 1
      ? `Markdown 文档 · ${headingCount} 节 · 约 ${nonEmptyLines} 行`
      : `Markdown 文档 · 约 ${nonEmptyLines} 行`;
  }

  const collapseHint = headingCount > 1
    ? `约 ${nonEmptyLines} 行 · ${headingCount} 节`
    : `约 ${nonEmptyLines} 行`;

  return {
    title,
    summary,
    hasSelfDesign: false,
    metrics: {
      lineCount: nonEmptyLines,
      charCount,
      headingCount,
      hasTable: tableRows > 0,
      estimatedHeightPx,
      shouldCollapse,
      collapsedHeightPx: shouldCollapse
        ? INLINE_COLLAPSE_THRESHOLDS.MARKDOWN_COLLAPSED_HEIGHT_PX
        : clampInt(estimatedHeightPx, INLINE_COLLAPSE_THRESHOLDS.SHORT_MIN_HEIGHT_PX, INLINE_COLLAPSE_THRESHOLDS.MARKDOWN_COLLAPSE_THRESHOLD_PX),
      expandedHeightPx: clampInt(
        estimatedHeightPx,
        INLINE_COLLAPSE_THRESHOLDS.SHORT_MIN_HEIGHT_PX,
        INLINE_COLLAPSE_THRESHOLDS.MARKDOWN_EXPANDED_MAX_HEIGHT_PX,
      ),
      collapseHint,
    },
  };
}

function deriveMermaidMetadata(text, artifactId, renderedSvg = null) {
  const lines = String(text ?? '').replace(/\r\n?/g, '\n').split('\n').map((l) => l.trim()).filter(Boolean);
  let kindLabel = 'Mermaid 图表';
  let firstCommentTitle = '';
  const subgraphs = [];

  for (const line of lines) {
    if (line.startsWith('%%')) {
      const c = sanitizePlainDisplayText(line.replace(/^%+\s*/, '').replace(/^\{.*\}$/, ''), MAX_TITLE_CHARS);
      if (c && !firstCommentTitle && !c.startsWith('init')) firstCommentTitle = c;
      continue;
    }
    if (/^(?:flowchart|graph)\b/i.test(line)) kindLabel = '流程图';
    else if (/^sequenceDiagram\b/i.test(line)) kindLabel = '时序图';
    else if (/^stateDiagram/i.test(line)) kindLabel = '状态图';
    else if (/^classDiagram\b/i.test(line)) kindLabel = '类图';
    else if (/^erDiagram\b/i.test(line)) kindLabel = 'ER 关系图';

    const sg = /^subgraph\s+(?:[A-Za-z0-9_]+\s*\[([^\]]+)\]|"([^"]+)"|(.+))$/i.exec(line);
    if (sg) {
      const label = sanitizePlainDisplayText(sg[1] || sg[2] || sg[3] || '', 40);
      if (label) subgraphs.push(label);
    }
  }

  const dims = parseSvgDimensions(renderedSvg);
  const targetWidth = 640;
  let estimatedHeightPx;
  if (dims) {
    const scaled = dims.width > targetWidth ? (dims.height * targetWidth) / dims.width : dims.height;
    estimatedHeightPx = clampInt(scaled + 48, 180, 1800);
  } else {
    estimatedHeightPx = clampInt(160 + lines.length * 16, 180, 1400);
  }

  const shouldCollapse = estimatedHeightPx > INLINE_COLLAPSE_THRESHOLDS.DIAGRAM_COLLAPSE_THRESHOLD_PX;
  const title = firstCommentTitle || `${humanizeArtifactId(artifactId)}（${kindLabel}）`;
  const summary = subgraphs.length > 0
    ? sanitizePlainDisplayText(`${kindLabel} · 阶段：${subgraphs.slice(0, 3).join(' → ')}`, MAX_SUMMARY_CHARS)
    : sanitizePlainDisplayText(
        dims ? `${kindLabel} · 离线 SVG（${Math.round(dims.width)}×${Math.round(dims.height)}）` : `${kindLabel} · ${lines.length} 行定义`,
        MAX_SUMMARY_CHARS,
      );

  return {
    title,
    summary,
    hasSelfDesign: false,
    metrics: {
      lineCount: lines.length,
      charCount: String(text ?? '').trim().length,
      svgWidth: dims?.width ?? null,
      svgHeight: dims?.height ?? null,
      estimatedHeightPx,
      shouldCollapse,
      collapsedHeightPx: shouldCollapse
        ? INLINE_COLLAPSE_THRESHOLDS.DIAGRAM_COLLAPSED_HEIGHT_PX
        : clampInt(estimatedHeightPx, INLINE_COLLAPSE_THRESHOLDS.SHORT_MIN_HEIGHT_PX, INLINE_COLLAPSE_THRESHOLDS.DIAGRAM_COLLAPSE_THRESHOLD_PX),
      expandedHeightPx: clampInt(
        estimatedHeightPx,
        INLINE_COLLAPSE_THRESHOLDS.SHORT_MIN_HEIGHT_PX,
        INLINE_COLLAPSE_THRESHOLDS.DIAGRAM_EXPANDED_MAX_HEIGHT_PX,
      ),
      collapseHint: dims ? `${kindLabel} · ${Math.round(dims.width)}×${Math.round(dims.height)}` : `${kindLabel} · ${lines.length} 行`,
    },
  };
}

function deriveSvgMetadata(text, artifactId) {
  const src = String(text ?? '');
  const titleMatch = /<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(src);
  const descMatch = /<desc\b[^>]*>([\s\S]*?)<\/desc>/i.exec(src);
  const textMatch = /<text\b[^>]*>([\s\S]*?)<\/text>/i.exec(src);
  const dims = parseSvgDimensions(src);

  const rawTitle = titleMatch ? decodeBasicHtmlEntities(titleMatch[1]) : (textMatch ? decodeBasicHtmlEntities(textMatch[1].replace(/<[^>]+>/g, ' ')) : '');
  const rawDesc = descMatch ? decodeBasicHtmlEntities(descMatch[1]) : '';
  const title = sanitizePlainDisplayText(rawTitle, MAX_TITLE_CHARS) || `${humanizeArtifactId(artifactId)}（SVG 图表）`;
  const summary = sanitizePlainDisplayText(rawDesc, MAX_SUMMARY_CHARS) ||
    (dims ? `矢量图形 · 离线静态 SVG（${Math.round(dims.width)}×${Math.round(dims.height)}）` : '矢量图形 · 离线静态 SVG');

  const targetWidth = 640;
  const estimatedHeightPx = dims
    ? clampInt((dims.width > targetWidth ? (dims.height * targetWidth) / dims.width : dims.height) + 44, 160, 1400)
    : 320;
  const shouldCollapse = estimatedHeightPx > INLINE_COLLAPSE_THRESHOLDS.DIAGRAM_COLLAPSE_THRESHOLD_PX;

  return {
    title,
    summary,
    hasSelfDesign: false,
    metrics: {
      lineCount: src.split('\n').length,
      charCount: src.trim().length,
      svgWidth: dims?.width ?? null,
      svgHeight: dims?.height ?? null,
      estimatedHeightPx,
      shouldCollapse,
      collapsedHeightPx: shouldCollapse
        ? INLINE_COLLAPSE_THRESHOLDS.DIAGRAM_COLLAPSED_HEIGHT_PX
        : clampInt(estimatedHeightPx, INLINE_COLLAPSE_THRESHOLDS.SHORT_MIN_HEIGHT_PX, INLINE_COLLAPSE_THRESHOLDS.DIAGRAM_COLLAPSE_THRESHOLD_PX),
      expandedHeightPx: clampInt(
        estimatedHeightPx,
        INLINE_COLLAPSE_THRESHOLDS.SHORT_MIN_HEIGHT_PX,
        INLINE_COLLAPSE_THRESHOLDS.DIAGRAM_EXPANDED_MAX_HEIGHT_PX,
      ),
      collapseHint: dims ? `SVG · ${Math.round(dims.width)}×${Math.round(dims.height)}` : 'SVG 矢量图',
    },
  };
}

function deriveHtmlMetadata(text, artifactId) {
  const src = String(text ?? '');
  const noScriptStyle = src
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ');

  const titleMatch = /<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(src);
  const h1Match = /<h1\b[^>]*>([\s\S]*?)<\/h1>/i.exec(noScriptStyle);
  const subMatch = /<p\b[^>]*class=["'][^"']*(?:subtitle|lead|desc)[^"']*["'][^>]*>([\s\S]*?)<\/p>/i.exec(noScriptStyle);
  const pMatch = /<p\b[^>]*>([\s\S]*?)<\/p>/i.exec(noScriptStyle);

  const rawTitle = titleMatch
    ? decodeBasicHtmlEntities(titleMatch[1].replace(/<[^>]+>/g, ' '))
    : (h1Match ? decodeBasicHtmlEntities(h1Match[1].replace(/<[^>]+>/g, ' ')) : '');
  const rawSummary = subMatch
    ? decodeBasicHtmlEntities(subMatch[1].replace(/<[^>]+>/g, ' '))
    : (pMatch ? decodeBasicHtmlEntities(pMatch[1].replace(/<[^>]+>/g, ' ')) : '');

  const hasSelfDesign = /<style\b/i.test(src);
  const visibleText = sanitizePlainDisplayText(decodeBasicHtmlEntities(noScriptStyle.replace(/<[^>]+>/g, ' ')), 4000);
  const blockCount = (noScriptStyle.match(/<(?:section|article|div|p|h[1-6]|tr|li|header|footer|main)\b/gi) || []).length;
  const estimatedHeightPx = clampInt(
    140 + Math.min(blockCount, 45) * 22 + Math.ceil(visibleText.length / 70) * 18,
    200,
    1400,
  );
  const shouldCollapse = estimatedHeightPx > INLINE_COLLAPSE_THRESHOLDS.HTML_COLLAPSE_THRESHOLD_PX;

  const title = sanitizePlainDisplayText(rawTitle, MAX_TITLE_CHARS) || humanizeArtifactId(artifactId);
  const summary = sanitizePlainDisplayText(rawSummary, MAX_SUMMARY_CHARS) ||
    (visibleText ? sanitizePlainDisplayText(visibleText, MAX_SUMMARY_CHARS) : 'HTML 离线静态预览');

  return {
    title,
    summary,
    hasSelfDesign,
    metrics: {
      lineCount: src.split('\n').length,
      charCount: src.trim().length,
      visibleChars: visibleText.length,
      estimatedHeightPx,
      shouldCollapse,
      collapsedHeightPx: shouldCollapse
        ? INLINE_COLLAPSE_THRESHOLDS.HTML_COLLAPSED_HEIGHT_PX
        : clampInt(estimatedHeightPx, INLINE_COLLAPSE_THRESHOLDS.SHORT_MIN_HEIGHT_PX, INLINE_COLLAPSE_THRESHOLDS.HTML_COLLAPSE_THRESHOLD_PX),
      expandedHeightPx: clampInt(
        estimatedHeightPx,
        INLINE_COLLAPSE_THRESHOLDS.SHORT_MIN_HEIGHT_PX,
        INLINE_COLLAPSE_THRESHOLDS.HTML_EXPANDED_MAX_HEIGHT_PX,
      ),
      collapseHint: hasSelfDesign ? '自带排版 HTML 静态预览' : 'HTML 静态预览',
    },
  };
}

function deriveDeclarativeMetadata(text, artifactId) {
  const src = String(text ?? '');
  let parsed = null;
  try {
    if (src.length <= 128 * 1024) {
      const obj = JSON.parse(src);
      if (obj && typeof obj === 'object' && !Array.isArray(obj)) parsed = obj;
    }
  } catch {
    parsed = null;
  }

  const kind = parsed?.kind === 'calculator'
    ? 'calculator'
    : (parsed?.kind === 'param-chart' ? 'param-chart' : 'unknown');
  const kindLabel = kind === 'calculator'
    ? '交互测算器'
    : (kind === 'param-chart' ? '参数图表' : '声明式交互产物');

  const rawTitle = typeof parsed?.title === 'string' ? parsed.title : '';
  const rawSummary = typeof parsed?.summary === 'string'
    ? parsed.summary
    : (typeof parsed?.subtitle === 'string' ? parsed.subtitle : '');
  const controlsCount = Array.isArray(parsed?.controls) ? parsed.controls.length : 0;
  const metricsCount = Array.isArray(parsed?.metrics) ? parsed.metrics.length : 0;
  const hasTable = Boolean(parsed?.table && typeof parsed.table === 'object');
  const hasChart = Boolean(parsed?.chart && typeof parsed.chart === 'object');
  const presetsCount = Array.isArray(parsed?.presets) ? parsed.presets.length : 0;

  const estimatedHeightPx = clampInt(
    140 +
      Math.ceil(Math.min(controlsCount, 16) / 2) * 58 +
      (presetsCount > 0 ? 44 : 0) +
      Math.ceil(Math.min(metricsCount, 12) / 3) * 74 +
      (hasChart ? 260 : 0) +
      (hasTable ? 190 : 0),
    INLINE_COLLAPSE_THRESHOLDS.SHORT_MIN_HEIGHT_PX,
    1200,
  );
  const shouldCollapse = estimatedHeightPx > INLINE_COLLAPSE_THRESHOLDS.DECLARATIVE_COLLAPSE_THRESHOLD_PX;

  const title = sanitizePlainDisplayText(rawTitle, MAX_TITLE_CHARS) || `${humanizeArtifactId(artifactId)}（${kindLabel}）`;
  const defaultSummary = controlsCount > 0
    ? `${kindLabel} · ${controlsCount} 个可调参数${hasChart ? ' · 实时联动图表' : ''}${metricsCount > 0 ? ` · ${metricsCount} 项指标` : ''}`
    : `${kindLabel} · 气泡内原生交互`;
  const summary = sanitizePlainDisplayText(rawSummary, MAX_SUMMARY_CHARS) || defaultSummary;

  return {
    title,
    summary,
    hasSelfDesign: false,
    metrics: {
      lineCount: src.split('\n').length,
      charCount: src.trim().length,
      declarativeKind: kind,
      controlsCount,
      metricsCount,
      estimatedHeightPx,
      shouldCollapse,
      collapsedHeightPx: shouldCollapse
        ? INLINE_COLLAPSE_THRESHOLDS.DECLARATIVE_COLLAPSED_HEIGHT_PX
        : clampInt(estimatedHeightPx, INLINE_COLLAPSE_THRESHOLDS.SHORT_MIN_HEIGHT_PX, INLINE_COLLAPSE_THRESHOLDS.DECLARATIVE_COLLAPSE_THRESHOLD_PX),
      expandedHeightPx: clampInt(
        estimatedHeightPx,
        INLINE_COLLAPSE_THRESHOLDS.SHORT_MIN_HEIGHT_PX,
        INLINE_COLLAPSE_THRESHOLDS.DECLARATIVE_EXPANDED_MAX_HEIGHT_PX,
      ),
      collapseHint: `${kindLabel} · ${controlsCount} 参数`,
    },
  };
}

export function deriveArtifactMetadata({ type, text, artifactId, rev = 1, renderedSvg = null } = {}) {
  const safeType = String(type || 'unknown').toLowerCase();
  if (safeType === 'markdown') return deriveMarkdownMetadata(text, artifactId);
  if (safeType === 'mermaid') return deriveMermaidMetadata(text, artifactId, renderedSvg);
  if (safeType === 'svg') return deriveSvgMetadata(text, artifactId);
  if (safeType === 'html') return deriveHtmlMetadata(text, artifactId);
  if (safeType === 'declarative') return deriveDeclarativeMetadata(text, artifactId);

  const lines = String(text ?? '').replace(/\r\n?/g, '\n').split('\n').filter((l) => l.trim());
  const estimatedHeightPx = clampInt(120 + lines.length * 20, INLINE_COLLAPSE_THRESHOLDS.SHORT_MIN_HEIGHT_PX, 720);
  const shouldCollapse = lines.length > INLINE_COLLAPSE_THRESHOLDS.MARKDOWN_MAX_LINES;
  return {
    title: humanizeArtifactId(artifactId),
    summary: sanitizePlainDisplayText(lines[0] || `${safeType} 产物 · r${rev}`, MAX_SUMMARY_CHARS),
    hasSelfDesign: false,
    metrics: {
      lineCount: lines.length,
      charCount: String(text ?? '').trim().length,
      estimatedHeightPx,
      shouldCollapse,
      collapsedHeightPx: shouldCollapse ? INLINE_COLLAPSE_THRESHOLDS.MARKDOWN_COLLAPSED_HEIGHT_PX : estimatedHeightPx,
      expandedHeightPx: estimatedHeightPx,
      collapseHint: `约 ${lines.length} 行源码`,
    },
  };
}
