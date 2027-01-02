/**
 * Zero-dependency offline Mermaid sanitizer & SVG renderer.
 * Supports flowchart/graph (TD/TB/LR/RL/BT), sequenceDiagram, and stateDiagram(-v2).
 * Never executes scripts, never loads external fonts/images, always escapes text.
 *
 * 无静默失真原则：
 * 1. 任何未渲染、被截断、被剥离的内容都必须写入 warnings（中文），绝不返回空 warnings 掩盖损失。
 * 2. warnings 只由本模块生成，绝不回显不可信源码片段，也绝不含等号、左括号、@ 等会触发
 *    sandbox-server staticBody 门禁的字符，避免告警本身把预览打成 fail-closed。
 * 3. 输出 SVG 只用原生属性（fill / stroke / stroke-width / stroke-dasharray / font-*），
 *    绝不产生外链函数、外链属性、事件处理器、style 标签、script 标签或 foreignObject。
 */

import { ERROR_CODES } from './contracts.mjs';

export const MERMAID_LIMITS = Object.freeze({
  sourceChars: 128 * 1024, lineChars: 4096, lines: 4096,
  nodes: 256, edges: 512, combinations: 256, subgraphDepth: 12, subgraphs: 128,
  canvasSide: 16384, canvasPixels: 32 * 1024 * 1024, outputChars: 256 * 1024,
});

class BudgetExceeded extends Error {}

function checkBudget(value, limit, label) {
  if (value > limit) throw new BudgetExceeded('Mermaid ' + label + '超出离线渲染预算（上限 ' + limit + '）');
}

function checkCanvas(width, height) {
  checkBudget(Math.ceil(Math.max(width, height)), MERMAID_LIMITS.canvasSide, '画布边长');
  checkBudget(Math.ceil(width) * Math.ceil(height), MERMAID_LIMITS.canvasPixels, '画布面积');
}

// Account per element, before joining large arrays of rendered strings.
function renderParts(items, ctx, render) {
  const parts = [];
  for (const item of items) {
    const chunk = render(item);
    ctx.outputChars += chunk.length;
    checkBudget(ctx.outputChars, MERMAID_LIMITS.outputChars, '输出字符数');
    parts.push(chunk);
  }
  return parts.join('');
}

const DQ = String.fromCharCode(34);
const SQ = String.fromCharCode(39);

const CHAR_PX = 7;
const LINE_H = 17;
const NODE_PAD_X = 14;
const NODE_PAD_Y = 10;
const LABEL_MAX_WIDTH = 26;
const LABEL_MAX_LINES = 6;
const EDGE_LABEL_MAX_WIDTH = 18;
const EDGE_LABEL_MAX_LINES = 3;

export function escapeXml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replaceAll(DQ, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Strip dangerous Mermaid directives (click javascript:, HTML tags, loose securityLevel init).
 * 同时中和静态预览门禁会命中的片段：未支持图表类型时源码会以文本形式回显。
 */
export function sanitizeMermaidSource(raw) {
  const warnings = [];
  const lines = String(raw ?? '').replace(/\r\n?/g, '\n').split('\n');
  const safeLines = [];

  for (const line of lines) {
    const trimmed = line.trim();
    if (/^%%\{[\s\S]*\}%%$/.test(trimmed)) {
      warnings.push('已移除 Mermaid %%{init}%% 指令块');
      continue;
    }
    if (/^click\s+/i.test(trimmed)) {
      warnings.push('已拦截 Mermaid click 交互跳转指令');
      continue;
    }
    let cleaned = line
      .replace(/<\s*\/?\s*(script|iframe|object|embed|svg|img|a|style|link|meta|form|input|button)[^>]*>/gi, '')
      .replace(/javascript\s*:/gi, 'blocked:')
      .replace(/vbscript\s*:/gi, 'blocked:')
      .replace(/on[a-z]+\s*=/gi, 'data-blocked=');
    if (cleaned !== line) {
      warnings.push('已清理 Mermaid 文本中的危险标签或脚本片段');
    }
    const gated = cleaned
      .replace(/\b(?:href|src|srcset)\s*=/gi, 'blockedRef=')
      .replace(/\bon[A-Za-z0-9_-]*\s*=/gi, 'blockedHandler=')
      .replace(/@import/gi, 'blockedImport')
      .replace(/url\s*\(/gi, 'blockedUri');
    if (gated !== cleaned) {
      warnings.push('已中和 Mermaid 源码中的外链与事件处理器片段');
      cleaned = gated;
    }
    safeLines.push(cleaned);
  }

  return {
    source: safeLines.join('\n').trim(),
    warnings: [...new Set(warnings)],
  };
}

/** 文本进入 SVG 前再做一次门禁收敛：等号、左括号、@ 一律实体化，渲染结果不变。 */
function gateSafeText(str) {
  return escapeXml(str)
    .replace(/=/g, '&#61;')
    .replace(/\(/g, '&#40;')
    .replace(/@/g, '&#64;');
}

const WIDE_RANGES = [
  [0x1100, 0x115f],
  [0x2e80, 0x303e],
  [0x3041, 0x33ff],
  [0x3400, 0x4dbf],
  [0x4e00, 0x9fff],
  [0xa000, 0xa4cf],
  [0xac00, 0xd7a3],
  [0xf900, 0xfaff],
  [0xfe30, 0xfe4f],
  [0xff00, 0xff60],
  [0xffe0, 0xffe6],
  [0x1f300, 0x1f64f],
  [0x1f900, 0x1f9ff],
  [0x20000, 0x3fffd],
];

function charWidth(ch) {
  const cp = ch.codePointAt(0) ?? 0;
  if (cp === 0x200b || cp === 0xfeff) return 0;
  for (const range of WIDE_RANGES) {
    if (cp >= range[0] && cp <= range[1]) return 2;
  }
  return 1;
}

function displayWidth(str) {
  let total = 0;
  for (const ch of String(str ?? '')) total += charWidth(ch);
  return total;
}

/** 全角字逐字可断，半角连续串（英文单词、数字、路径）尽量不拆。 */
function tokenizeLabel(str) {
  const tokens = [];
  let buffer = '';
  const flush = () => {
    if (buffer) {
      tokens.push(buffer);
      buffer = '';
    }
  };
  for (const ch of String(str ?? '')) {
    if (ch === ' ' || charWidth(ch) >= 2) {
      flush();
      tokens.push(ch);
      continue;
    }
    buffer += ch;
  }
  flush();
  return tokens;
}

function trimToWidth(str, maxWidth) {
  let out = '';
  let used = 0;
  for (const ch of String(str ?? '')) {
    const w = charWidth(ch);
    if (used + w > maxWidth) break;
    out += ch;
    used += w;
  }
  return out;
}

/** 按显示宽度换行；超过行数上限时截断并返回 truncated 标记，绝不静默丢字。 */
function wrapText(str, maxWidth = LABEL_MAX_WIDTH, maxLines = LABEL_MAX_LINES) {
  const tokens = tokenizeLabel(str);
  const lines = [];
  let current = '';
  let currentWidth = 0;

  const pushLine = () => {
    lines.push(current.replace(/ +$/, ''));
    current = '';
    currentWidth = 0;
  };

  for (const token of tokens) {
    const tokenWidth = displayWidth(token);
    if (current && currentWidth + tokenWidth > maxWidth) {
      pushLine();
      if (token === ' ') continue;
    }
    if (tokenWidth > maxWidth) {
      for (const ch of token) {
        const w = charWidth(ch);
        if (current && currentWidth + w > maxWidth) pushLine();
        current += ch;
        currentWidth += w;
      }
      continue;
    }
    current += token;
    currentWidth += tokenWidth;
  }
  if (current) pushLine();
  if (lines.length === 0) lines.push('');

  if (lines.length > maxLines) {
    const kept = lines.slice(0, maxLines);
    kept[maxLines - 1] = trimToWidth(kept[maxLines - 1], Math.max(1, maxWidth - 2)) + '…';
    return { lines: kept, truncated: true };
  }
  return { lines, truncated: false };
}

const NAMED_COLORS = new Set([
  'black', 'white', 'red', 'green', 'blue', 'yellow', 'orange', 'purple', 'gray', 'grey',
  'pink', 'brown', 'cyan', 'magenta', 'lime', 'navy', 'teal', 'olive', 'maroon', 'silver',
  'gold', 'aqua', 'fuchsia', 'indigo', 'violet', 'salmon', 'coral', 'crimson', 'khaki',
  'plum', 'tomato', 'turquoise', 'wheat', 'beige', 'ivory', 'lavender', 'lightblue',
  'lightgray', 'lightgrey', 'lightgreen', 'lightyellow', 'darkblue', 'darkgreen',
  'darkred', 'darkgray', 'darkgrey', 'transparent', 'none',
]);

const STYLE_KEYS = new Set(['fill', 'stroke', 'color', 'stroke-width', 'stroke-dasharray']);

function normalizeColor(value) {
  const text = String(value ?? '').trim();
  if (/^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.test(text)) return text.toLowerCase();
  const lower = text.toLowerCase();
  return NAMED_COLORS.has(lower) ? lower : null;
}

/** 只接受白名单颜色、线宽与虚线值；任何越界取值都剥离并写显式告警。 */
function parseStyleDecls(decl, ctx, where) {
  const out = {};
  for (const item of String(decl ?? '').split(/[,;]/)) {
    const trimmed = item.trim();
    if (!trimmed) continue;
    const colon = trimmed.indexOf(':');
    if (colon < 0) {
      ctx.warn(where + '：样式项缺少冒号，已剥离');
      continue;
    }
    const key = trimmed.slice(0, colon).trim().toLowerCase();
    const value = trimmed.slice(colon + 1).trim();
    if (!STYLE_KEYS.has(key)) {
      ctx.warn(where + '：不支持的样式属性，已剥离');
      continue;
    }
    if (/url\s*\(|@import|expression\s*\(|javascript\s*:/i.test(value)) {
      ctx.warn(where + '：检测到外链函数、样式导入或表达式等危险样式值，已剥离');
      continue;
    }
    if (key === 'fill' || key === 'stroke' || key === 'color') {
      const color = normalizeColor(value);
      if (!color) {
        ctx.warn(where + '：' + key + ' 取值不在颜色白名单内，已剥离');
        continue;
      }
      out[key] = color;
      continue;
    }
    if (key === 'stroke-width') {
      const m = /^(\d+(?:\.\d+)?)(?:px)?$/i.exec(value);
      if (!m || Number(m[1]) > 12) {
        ctx.warn(where + '：stroke-width 只接受 0 到 12 的数值，已剥离');
        continue;
      }
      out.strokeWidth = m[1];
      continue;
    }
    const parts = value.split(/[\s,]+/).filter(Boolean);
    const bad = parts.length === 0 || parts.length > 8
      || parts.some((p) => !/^\d+(?:\.\d+)?$/.test(p) || Number(p) > 100);
    if (bad) {
      ctx.warn(where + '：stroke-dasharray 只接受有限个 0 到 100 的数值，已剥离');
      continue;
    }
    out.strokeDasharray = parts.join(' ');
  }
  return out;
}

/** 最后一道安全收敛：正常情况下不会触发，触发即写告警，绝不让违规片段外泄。 */
function finalizeSvg(svg, ctx) {
  let out = String(svg ?? '');
  const before = out;
  out = out
    .replace(/<\s*(?:script|iframe|frame|meta|base|object|embed|link|form|foreignobject|animate|set)\b[^>]*>/gi, '')
    .replace(/\b(?:href|src|srcset)\s*=\s*(?:'[^']*'|[^\s>]+)/gi, '')
    .replace(/\bon[A-Za-z0-9_-]*\s*=\s*(?:'[^']*'|[^\s>]+)/gi, '')
    .replace(/@import/gi, 'blockedImport')
    .replace(/url\s*\(/gi, 'blockedUri');
  if (out !== before) {
    ctx.warn('已对渲染结果做最终安全收敛');
  }
  return out;
}

function stripQuotes(value) {
  const text = String(value ?? '').trim();
  if (text.length >= 2) {
    const first = text[0];
    const last = text[text.length - 1];
    if ((first === DQ || first === SQ) && first === last) return text.slice(1, -1).trim();
  }
  return text;
}

function parseNodeToken(token) {
  let text = String(token ?? '').trim();
  if (!text) return null;
  let cls = null;
  const clsMatch = /:::([A-Za-z0-9_.-]+)\s*$/.exec(text);
  if (clsMatch) {
    cls = clsMatch[1];
    text = text.slice(0, clsMatch.index).trim();
  }
  if (!text) return null;
  const patterns = [
    { re: /^([A-Za-z0-9_.-]+)\s*\(\(([\s\S]+?)\)\)$/, shape: 'circle' },
    { re: /^([A-Za-z0-9_.-]+)\s*\(\[([\s\S]+?)\]\)$/, shape: 'stadium' },
    { re: /^([A-Za-z0-9_.-]+)\s*\[\(([\s\S]+?)\)\]$/, shape: 'cylinder' },
    { re: /^([A-Za-z0-9_.-]+)\s*\{\{([\s\S]+?)\}\}$/, shape: 'diamond' },
    { re: /^([A-Za-z0-9_.-]+)\s*\{([\s\S]+?)\}$/, shape: 'diamond' },
    { re: /^([A-Za-z0-9_.-]+)\s*\[([\s\S]+?)\]$/, shape: 'rect' },
    { re: /^([A-Za-z0-9_.-]+)\s*\(([\s\S]+?)\)$/, shape: 'round' },
    { re: /^([A-Za-z0-9_.-]+)$/, shape: 'rect' },
  ];
  for (const entry of patterns) {
    const m = entry.re.exec(text);
    if (m) {
      const id = m[1];
      let label = stripQuotes((m[2] ?? id).trim());
      label = label.replace(/<br\s*\/?>/gi, ' / ').replace(/<[^>]+>/g, '').trim() || id;
      return { id, label, shape: entry.shape, cls };
    }
  }
  return null;
}

function renderTextLines(lines, x, topY, opts) {
  const fontSize = opts.fontSize ?? 13;
  const lineHeight = opts.lineHeight ?? LINE_H;
  const weight = opts.fontWeight ? ` font-weight='${opts.fontWeight}'` : '';
  const anchor = opts.anchor ?? 'middle';
  const tspans = lines
    .map((line, index) => `<tspan x='${x}' dy='${index === 0 ? 0 : lineHeight}'>${gateSafeText(line)}</tspan>`)
    .join('');
  return `<text x='${x}' y='${topY}' text-anchor='${anchor}' font-size='${fontSize}'${weight} fill='${opts.fill}'>${tspans}</text>`;
}

// 虚线带标签箭头 `-. "标签" .->` / `-. 标签 .->` 必须排在纯 `-.->` 之后，
// 否则 `A -.-> B -.-> C` 会被误判成「带标签虚线」。标签组为 m[9]（引号）与 m[10]（无引号）。
const EDGE_RE = /^(.+?)(--([^->]+?)-->|-->\|([^|]*)\||-\.->\|([^|]*)\||==>\|([^|]*)\||--x\|([^|]*)\||--o\|([^|]*)\||-->|-\.->|==>|---|--x|--o|-\.\s*"([^"]*)"\s*\.->|-\.\s*([^"|]+?)\s*\.->)\s*(.+)$/;

function renderFlowchartSvg(lines, header, ctx) {
  const dirMatch = /^(?:flowchart|graph)\s+(TD|TB|LR|RL|BT)/i.exec(header);
  const dir = (dirMatch ? dirMatch[1] : 'TD').toUpperCase();
  const horizontal = dir === 'LR' || dir === 'RL';

  const nodes = new Map();
  const edges = [];
  const subgraphs = [];
  const stack = [];
  const classDefs = new Map();
  const nodeClasses = new Map();
  const nodeStyles = new Map();
  const linkStyles = new Map();
  let linkStyleDefault = null;
  let unknownStatements = 0;

  const ensureNode = (parsed) => {
    if (!parsed) return null;
    const existing = nodes.get(parsed.id);
    if (!existing) {
      checkBudget(nodes.size + 1, MERMAID_LIMITS.nodes, '节点数');
      nodes.set(parsed.id, {
        id: parsed.id,
        label: parsed.label,
        shape: parsed.shape,
        group: stack.length ? stack[stack.length - 1] : null,
      });
    } else if (existing.label === existing.id && parsed.label !== parsed.id) {
      existing.label = parsed.label;
      existing.shape = parsed.shape;
    }
    const node = nodes.get(parsed.id);
    if (!node.group && stack.length) node.group = stack[stack.length - 1];
    if (parsed.cls) {
      const list = nodeClasses.get(parsed.id) ?? [];
      if (!list.includes(parsed.cls)) list.push(parsed.cls);
      nodeClasses.set(parsed.id, list);
    }
    return parsed.id;
  };

  for (let i = 1; i < lines.length; i++) {
    const raw = lines[i].trim();
    if (!raw || raw.startsWith('%%')) continue;

    if (/^subgraph\b/i.test(raw)) {
      const rest = raw.replace(/^subgraph\b/i, '').trim();
      let id = null;
      let title = rest;
      const idTitle = /^([A-Za-z0-9_.-]+)\s*\[([\s\S]*)\]$/.exec(rest);
      if (idTitle) {
        id = idTitle[1];
        title = stripQuotes(idTitle[2]);
      } else {
        title = stripQuotes(rest);
      }
      const group = {
        id,
        title: title || id || '未命名分组',
        members: [],
        parent: stack.length ? stack[stack.length - 1] : null,
      };
      checkBudget(stack.length + 1, MERMAID_LIMITS.subgraphDepth, '子图嵌套深度');
      checkBudget(subgraphs.length + 1, MERMAID_LIMITS.subgraphs, '子图数');
      subgraphs.push(group);
      stack.push(group);
      continue;
    }

    if (/^end$/i.test(raw)) {
      if (stack.length) stack.pop();
      else ctx.warn('出现未配对的 end 指令，已忽略');
      continue;
    }

    if (/^direction\b/i.test(raw)) {
      ctx.warn('未支持 subgraph 内的 direction 指令，已忽略');
      continue;
    }

    if (/^classDef\b/i.test(raw)) {
      const rest = raw.replace(/^classDef\b/i, '').trim();
      const space = rest.search(/\s/);
      const names = (space < 0 ? rest : rest.slice(0, space)).split(',').map((s) => s.trim()).filter(Boolean);
      const decl = space < 0 ? '' : rest.slice(space + 1).trim();
      if (names.length === 0) {
        ctx.warn('classDef 缺少类名，已忽略');
        continue;
      }
      if (!decl) {
        ctx.warn('classDef 缺少样式声明，已忽略');
        continue;
      }
      const style = parseStyleDecls(decl, ctx, 'classDef');
      for (const name of names) {
        if (!/^[A-Za-z0-9_.-]+$/.test(name)) {
          ctx.warn('classDef 类名不合法，已忽略');
          continue;
        }
        classDefs.set(name, { ...(classDefs.get(name) ?? {}), ...style });
      }
      continue;
    }

    if (/^class\s+/i.test(raw)) {
      const rest = raw.replace(/^class\s+/i, '').trim();
      const cut = rest.lastIndexOf(' ');
      if (cut < 0) {
        ctx.warn('class 指令缺少类名，已忽略');
        continue;
      }
      const ids = rest.slice(0, cut).split(',').map((s) => s.trim()).filter(Boolean);
      const name = rest.slice(cut + 1).trim();
      if (!/^[A-Za-z0-9_.-]+$/.test(name)) {
        ctx.warn('class 指令的类名不合法，已忽略');
        continue;
      }
      for (const id of ids) {
        if (!/^[A-Za-z0-9_.-]+$/.test(id)) {
          ctx.warn('class 指令的节点名不合法，已忽略');
          continue;
        }
        const list = nodeClasses.get(id) ?? [];
        if (!list.includes(name)) list.push(name);
        nodeClasses.set(id, list);
      }
      continue;
    }

    if (/^style\s+/i.test(raw)) {
      const rest = raw.replace(/^style\s+/i, '').trim();
      const space = rest.search(/\s/);
      if (space < 0) {
        ctx.warn('style 指令缺少样式声明，已忽略');
        continue;
      }
      const ids = rest.slice(0, space).split(',').map((s) => s.trim()).filter(Boolean);
      const decl = rest.slice(space + 1).trim();
      const style = parseStyleDecls(decl, ctx, 'style 指令');
      for (const id of ids) {
        if (!/^[A-Za-z0-9_.-]+$/.test(id)) {
          ctx.warn('style 指令的节点名不合法，已忽略');
          continue;
        }
        nodeStyles.set(id, { ...(nodeStyles.get(id) ?? {}), ...style });
      }
      continue;
    }

    if (/^linkStyle\b/i.test(raw)) {
      const rest = raw.replace(/^linkStyle\b/i, '').trim();
      const space = rest.search(/\s/);
      if (space < 0) {
        ctx.warn('linkStyle 指令缺少样式声明，已忽略');
        continue;
      }
      const targets = rest.slice(0, space).trim();
      const decl = rest.slice(space + 1).trim();
      const style = parseStyleDecls(decl, ctx, 'linkStyle 指令');
      if (targets.toLowerCase() === 'default') {
        linkStyleDefault = style;
        continue;
      }
      for (const target of targets.split(',').map((s) => s.trim()).filter(Boolean)) {
        if (!/^\d+$/.test(target)) {
          ctx.warn('linkStyle 的边序号不合法，已忽略');
          continue;
        }
        linkStyles.set(Number(target), style);
      }
      continue;
    }

    const m = EDGE_RE.exec(raw);
    if (m) {
      const fromPart = m[1].trim();
      const arrow = m[2];
      const label = stripQuotes((m[3] || m[4] || m[5] || m[6] || m[7] || m[8] || m[9] || m[10] || '').trim());
      const toPart = m[11].trim();
      const left = fromPart.split('&');
      const right = toPart.split('&');
      // Count even duplicate or unparseable endpoints before allocating any edge.
      const product = left.length * right.length;
      checkBudget(product, MERMAID_LIMITS.combinations, '单条组合展开数');
      checkBudget(edges.length + product, MERMAID_LIMITS.edges, '连线数');
      const fromIds = left.map((s) => ensureNode(parseNodeToken(s))).filter(Boolean);
      const toIds = right.map((s) => ensureNode(parseNodeToken(s))).filter(Boolean);
      for (const from of fromIds) {
        for (const to of toIds) {
          edges.push({
            from,
            to,
            label,
            dashed: arrow.includes('-.'),
            cross: arrow.includes('--x'),
            open: arrow.includes('--o') || arrow === '---',
            index: edges.length,
          });
        }
      }
      continue;
    }

    const parsed = parseNodeToken(raw);
    if (parsed) ensureNode(parsed);
    else unknownStatements += 1;
  }

  if (stack.length > 0) ctx.warn('存在未闭合的 subgraph，已按最后一个分组处理');
  if (unknownStatements > 0) ctx.warn('flowchart 中有 ' + unknownStatements + ' 行语句无法识别，已跳过');

  if (nodes.size === 0) {
    ctx.warn('flowchart 未解析到任何节点，无法渲染');
    return null;
  }

  for (const [id, list] of nodeClasses.entries()) {
    const node = nodes.get(id);
    if (!node) {
      ctx.warn('class 指令引用了不存在的节点，已忽略');
      continue;
    }
    node.classes = list;
  }

  for (const node of nodes.values()) {
    let group = node.group;
    while (group) {
      group.members.push(node.id);
      group = group.parent;
    }
  }

  for (const index of linkStyles.keys()) {
    if (index >= edges.length) ctx.warn('linkStyle 引用了不存在的连线序号，已忽略');
  }

  for (const node of nodes.values()) {
    const wrapped = wrapText(node.label);
    node.lines = wrapped.lines;
    if (wrapped.truncated) ctx.warn('存在超长节点标签，已按安全上限截断并标注省略号');
    const widest = Math.max(...node.lines.map((l) => displayWidth(l)), 1);
    node.w = Math.max(76, Math.ceil(widest * CHAR_PX) + NODE_PAD_X * 2);
    node.h = Math.max(40, node.lines.length * LINE_H + NODE_PAD_Y * 2);
  }

  let maxLabelW = 0;
  let maxLabelH = 0;
  for (const edge of edges) {
    if (!edge.label) {
      edge.lines = [];
      continue;
    }
    const wrapped = wrapText(edge.label, EDGE_LABEL_MAX_WIDTH, EDGE_LABEL_MAX_LINES);
    edge.lines = wrapped.lines;
    if (wrapped.truncated) ctx.warn('存在超长连线标签，已按安全上限截断并标注省略号');
    edge.boxW = Math.max(...edge.lines.map((l) => displayWidth(l)), 1) * 6 + 16;
    edge.boxH = edge.lines.length * 14 + 8;
    maxLabelW = Math.max(maxLabelW, edge.boxW);
    maxLabelH = Math.max(maxLabelH, edge.boxH);
  }

  const indeg = new Map();
  const adj = new Map();
  for (const id of nodes.keys()) {
    indeg.set(id, 0);
    adj.set(id, []);
  }
  for (const edge of edges) {
    if (edge.from !== edge.to && adj.has(edge.from) && indeg.has(edge.to)) {
      adj.get(edge.from).push(edge.to);
      indeg.set(edge.to, indeg.get(edge.to) + 1);
    }
  }

  const level = new Map();
  const queue = [];
  for (const [id, deg] of indeg.entries()) {
    if (deg === 0) {
      level.set(id, 0);
      queue.push(id);
    }
  }
  if (queue.length === 0) {
    const first = nodes.keys().next().value;
    level.set(first, 0);
    queue.push(first);
  }
  let guard = 0;
  while (queue.length > 0 && guard < nodes.size * 6) {
    guard += 1;
    const cur = queue.shift();
    const curLevel = level.get(cur) ?? 0;
    for (const next of adj.get(cur) ?? []) {
      const candidate = curLevel + 1;
      if ((level.get(next) ?? -1) < candidate && candidate < nodes.size) {
        level.set(next, candidate);
        queue.push(next);
      }
    }
  }
  for (const id of nodes.keys()) {
    if (!level.has(id)) level.set(id, 0);
  }

  const layers = new Map();
  for (const [id, lv] of level.entries()) {
    if (!layers.has(lv)) layers.set(lv, []);
    layers.get(lv).push(nodes.get(id));
  }
  const layerKeys = [...layers.keys()].sort((a, b) => a - b);
  if (dir === 'BT' || dir === 'RL') layerKeys.reverse();

  const baseGapMain = horizontal ? 78 : 60;
  const gapCross = horizontal ? 34 : 40;
  const gapMain = horizontal
    ? Math.max(baseGapMain + Math.ceil(maxLabelW / 2) + 12, maxLabelW + 40)
    : baseGapMain + maxLabelH + 14;
  const pad = 48;

  const metrics = layerKeys.map((key) => {
    const group = layers.get(key);
    const crossSizes = group.map((n) => (horizontal ? n.h : n.w));
    const crossTotal = crossSizes.reduce((sum, v) => sum + v, 0) + (group.length - 1) * gapCross;
    const mainSize = Math.max(...group.map((n) => (horizontal ? n.w : n.h)));
    return { group, crossTotal, mainSize };
  });
  const maxCross = Math.max(...metrics.map((m) => m.crossTotal), 1);

  const pos = new Map();
  let mainCursor = pad;
  for (const metric of metrics) {
    let crossCursor = pad + (maxCross - metric.crossTotal) / 2;
    for (const node of metric.group) {
      const crossSize = horizontal ? node.h : node.w;
      const x = horizontal ? mainCursor + (metric.mainSize - node.w) / 2 : crossCursor;
      const y = horizontal ? crossCursor : mainCursor + (metric.mainSize - node.h) / 2;
      pos.set(node.id, { x, y, w: node.w, h: node.h, cx: x + node.w / 2, cy: y + node.h / 2 });
      crossCursor += crossSize + gapCross;
    }
    mainCursor += metric.mainSize + gapMain;
  }

  // 跨层边沿节点区外侧绕行。主轴区间不重叠的线可以复用同一条通道。
  const layerIndex = new Map(layerKeys.map((key, i) => [key, i]));
  const lanes = [];
  const laneStep = Math.max(18, (horizontal ? maxLabelH : maxLabelW) + 8);
  for (const edge of edges) {
    const from = layerIndex.get(level.get(edge.from));
    const to = layerIndex.get(level.get(edge.to));
    if (Math.abs(from - to) < 2) continue;
    const start = Math.min(from, to), end = Math.max(from, to);
    let lane = lanes.findIndex(intervals => intervals.every(([a, b]) => end < a || b < start));
    if (lane < 0) lane = lanes.push([]) - 1;
    lanes[lane].push([start, end]);
    edge.via = pad + maxCross + 12 + (lane + 0.5) * laneStep;
  }
  const crossExtent = maxCross + pad * 2 + (lanes.length ? lanes.length * laneStep : 0);
  const width = horizontal ? mainCursor - gapMain + pad : crossExtent;
  const height = horizontal ? crossExtent : mainCursor - gapMain + pad;
  checkCanvas(width, height);

  const resolveStyle = (node) => {
    const style = {
      fill: '#fbf8f2',
      stroke: '#cbbea9',
      strokeWidth: '1.5',
      strokeDasharray: null,
      textFill: '#221f1b',
    };
    if (node.shape === 'diamond') {
      style.fill = '#f9e9c6';
      style.stroke = '#d9951f';
    } else if (node.shape === 'round' || node.shape === 'stadium' || node.shape === 'circle') {
      style.fill = '#e0ead2';
      style.stroke = '#4d7a39';
    } else if (node.shape === 'cylinder') {
      style.fill = '#ece0f2';
      style.stroke = '#774690';
    }
    const apply = (def) => {
      if (!def) return;
      if (def.fill) style.fill = def.fill;
      if (def.stroke) style.stroke = def.stroke;
      if (def.strokeWidth) style.strokeWidth = def.strokeWidth;
      if (def.strokeDasharray) style.strokeDasharray = def.strokeDasharray;
      if (def.color) style.textFill = def.color;
    };
    apply(classDefs.get('default'));
    for (const cls of node.classes ?? []) {
      const def = classDefs.get(cls);
      if (!def) {
        ctx.warn('引用了未定义的 classDef，已忽略该样式');
        continue;
      }
      apply(def);
    }
    apply(nodeStyles.get(node.id));
    return style;
  };

  const groupBoxes = [];
  for (const group of subgraphs) {
    const boxes = group.members.map((id) => pos.get(id)).filter(Boolean);
    if (boxes.length === 0) {
      ctx.warn('存在未包含任何节点的 subgraph，未绘制分组外框');
      continue;
    }
    const titleWrap = wrapText(group.title, 30, 2);
    if (titleWrap.truncated) ctx.warn('存在超长分组标题，已按安全上限截断并标注省略号');
    const titleH = titleWrap.lines.length * 14 + 6;
    const minX = Math.min(...boxes.map((b) => b.x));
    const minY = Math.min(...boxes.map((b) => b.y));
    const maxX = Math.max(...boxes.map((b) => b.x + b.w));
    const maxY = Math.max(...boxes.map((b) => b.y + b.h));
    groupBoxes.push({
      x: minX - 14,
      y: minY - titleH - 8,
      w: maxX - minX + 28,
      h: maxY - minY + titleH + 22,
      titleLines: titleWrap.lines,
    });
  }

  const svgGroups = renderParts(groupBoxes, ctx, (box) => {
    const rect = `<rect x='${box.x}' y='${box.y}' width='${box.w}' height='${box.h}' rx='10' fill='#efe5d4' fill-opacity='0.6' stroke='#b9a98d' stroke-width='1.4' stroke-dasharray='6 4'/>`;
    const title = renderTextLines(box.titleLines, box.x + 12, box.y + 16, {
      fontSize: 11.5,
      lineHeight: 14,
      fontWeight: '600',
      fill: '#6b6152',
      anchor: 'start',
    });
    return rect + title;
  });

  const labels = [];
  const svgEdges = renderParts(edges, ctx, (edge) => {
    const a = pos.get(edge.from);
    const b = pos.get(edge.to);
    if (!a || !b) return '';
    let x1 = a.cx;
    let y1 = a.cy;
    let x2 = b.cx;
    let y2 = b.cy;
    if (horizontal) {
      x1 = a.cx <= b.cx ? a.x + a.w : a.x;
      x2 = a.cx <= b.cx ? b.x : b.x + b.w;
    } else {
      y1 = a.cy <= b.cy ? a.y + a.h : a.y;
      y2 = a.cy <= b.cy ? b.y : b.y + b.h;
    }
    let mx = (x1 + x2) / 2;
    let my = (y1 + y2) / 2;
    const linkStyle = linkStyles.get(edge.index) ?? linkStyleDefault;
    const stroke = (linkStyle && linkStyle.stroke) || '#8a8275';
    const strokeWidth = (linkStyle && linkStyle.strokeWidth) || '1.6';
    const dash = (linkStyle && linkStyle.strokeDasharray) || (edge.dashed ? '5 4' : null);
    const dashAttr = dash ? ` stroke-dasharray='${dash}'` : '';
    let pathD = horizontal
      ? `M ${x1} ${y1} C ${mx} ${y1}, ${mx} ${y2}, ${x2} ${y2}`
      : `M ${x1} ${y1} C ${x1} ${my}, ${x2} ${my}, ${x2} ${y2}`;
    let headHorizontal = horizontal;
    if (edge.via !== undefined) {
      // 最外侧节点直接从侧边接出。其余节点先走到相邻层的间隙，避开同层兄弟。
      const sign = horizontal ? Math.sign(x2 - x1) : Math.sign(y2 - y1);
      const port = (id, p, x, y, direction) => {
        const layer = metrics[layerIndex.get(level.get(id))];
        const outer = layer.group.at(-1).id === id;
        const tip = nodes.get(id).shape === 'diamond' ? 4 : 0;
        const gap = (horizontal ? p.cx : p.cy) + direction * (layer.mainSize / 2 + 15);
        if (horizontal) {
          return outer ? [[p.cx, p.y + p.h + tip], [p.cx, edge.via]]
            : [[x, y], [gap, y], [gap, edge.via]];
        }
        return outer ? [[p.x + p.w + tip, p.cy], [edge.via, p.cy]]
          : [[x, y], [x, gap], [edge.via, gap]];
      };
      const start = port(edge.from, a, x1, y1, sign);
      const end = port(edge.to, b, x2, y2, -sign);
      mx = (start.at(-1)[0] + end.at(-1)[0]) / 2;
      my = (start.at(-1)[1] + end.at(-1)[1]) / 2;
      pathD = 'M ' + [...start, ...end.reverse()].map(point => point.join(' ')).join(' L ');
      [x1, y1] = end.at(-2);
      [x2, y2] = end.at(-1);
      headHorizontal = y1 === y2;
    }
    let head = '';
    if (edge.cross) {
      head = `<path d='M ${x2 - 5} ${y2 - 5} L ${x2 + 5} ${y2 + 5} M ${x2 - 5} ${y2 + 5} L ${x2 + 5} ${y2 - 5}' fill='none' stroke='${stroke}' stroke-width='${strokeWidth}'/>`;
    } else if (edge.open) {
      head = `<circle cx='${x2}' cy='${y2}' r='4' fill='none' stroke='${stroke}' stroke-width='${strokeWidth}'/>`;
    } else if (headHorizontal) {
      head = x1 <= x2
        ? `<polygon points='${x2},${y2} ${x2 - 8},${y2 - 4} ${x2 - 8},${y2 + 4}' fill='${stroke}'/>`
        : `<polygon points='${x2},${y2} ${x2 + 8},${y2 - 4} ${x2 + 8},${y2 + 4}' fill='${stroke}'/>`;
    } else {
      head = y1 <= y2
        ? `<polygon points='${x2},${y2} ${x2 - 4},${y2 - 8} ${x2 + 4},${y2 - 8}' fill='${stroke}'/>`
        : `<polygon points='${x2},${y2} ${x2 - 4},${y2 + 8} ${x2 + 4},${y2 + 8}' fill='${stroke}'/>`;
    }
    if (edge.lines.length) labels.push({ edge, mx, my });
    return `<path d='${pathD}' fill='none' stroke='${stroke}' stroke-width='${strokeWidth}'${dashAttr}/>${head}`;
  });

  // 最后叠加不透明标签，避免后续边在文字上方穿过。标签仍计入 SVG 输出预算。
  const svgLabels = renderParts(labels, ctx, ({ edge, mx, my }) =>
    `<g class='edge-label'><rect x='${mx - edge.boxW / 2}' y='${my - edge.boxH / 2}' width='${edge.boxW}' height='${edge.boxH}' rx='6' fill='#fbf8f2' stroke='#e0d6c5' stroke-width='1'/>`
    + renderTextLines(edge.lines, mx, my - ((edge.lines.length - 1) * 14) / 2 + 4, {
      fontSize: 11,
      lineHeight: 14,
      fill: '#5d564c',
    }) + '</g>');

  const svgNodes = renderParts([...nodes.values()], ctx, (node) => {
    const p = pos.get(node.id);
    if (!p) return '';
    const style = resolveStyle(node);
    const dashAttr = style.strokeDasharray ? ` stroke-dasharray='${style.strokeDasharray}'` : '';
    let shapeSvg = '';
    if (node.shape === 'diamond') {
      const pts = `${p.cx},${p.y - 4} ${p.x + p.w + 4},${p.cy} ${p.cx},${p.y + p.h + 4} ${p.x - 4},${p.cy}`;
      shapeSvg = `<polygon points='${pts}' fill='${style.fill}' stroke='${style.stroke}' stroke-width='${style.strokeWidth}'${dashAttr}/>`;
    } else if (node.shape === 'round' || node.shape === 'stadium' || node.shape === 'circle') {
      shapeSvg = `<rect x='${p.x}' y='${p.y}' width='${p.w}' height='${p.h}' rx='${p.h / 2}' fill='${style.fill}' stroke='${style.stroke}' stroke-width='${style.strokeWidth}'${dashAttr}/>`;
    } else if (node.shape === 'cylinder') {
      shapeSvg = `<rect x='${p.x}' y='${p.y}' width='${p.w}' height='${p.h}' rx='12' fill='${style.fill}' stroke='${style.stroke}' stroke-width='${style.strokeWidth}'${dashAttr}/>`;
    } else {
      shapeSvg = `<rect x='${p.x}' y='${p.y}' width='${p.w}' height='${p.h}' rx='9' fill='${style.fill}' stroke='${style.stroke}' stroke-width='${style.strokeWidth}'${dashAttr}/>`;
    }
    const textTop = p.cy + 4 - ((node.lines.length - 1) * LINE_H) / 2;
    return shapeSvg + renderTextLines(node.lines, p.cx, textTop, {
      fontSize: 13,
      lineHeight: LINE_H,
      fontWeight: '500',
      fill: style.textFill,
    });
  });

  return `<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 ${Math.ceil(width)} ${Math.ceil(height)}' width='100%'>`
    + `<rect x='0' y='0' width='${Math.ceil(width)}' height='${Math.ceil(height)}' rx='12' fill='#f5efe4'/>`
    + svgGroups + svgEdges + svgLabels + svgNodes
    + '</svg>';
}

function renderSequenceSvg(lines, ctx) {
  const participants = [];
  const participantMap = new Map();
  const messages = [];
  const unsupported = new Map();
  let unknownStatements = 0;

  const ensureActor = (id, alias) => {
    const cleanId = String(id ?? '').trim();
    if (!cleanId) return;
    const existing = participantMap.get(cleanId);
    if (!existing) {
      const item = { id: cleanId, label: String(alias ?? cleanId).trim() };
      checkBudget(participants.length + 1, MERMAID_LIMITS.nodes, '参与方数');
      participantMap.set(cleanId, item);
      participants.push(item);
    } else if (alias) {
      existing.label = String(alias).trim();
    }
  };

  for (let i = 1; i < lines.length; i++) {
    const raw = lines[i].trim();
    if (!raw || raw.startsWith('%%')) continue;
    const pMatch = /^(?:participant|actor)\s+([A-Za-z0-9_.-]+)(?:\s+as\s+([\s\S]+))?$/i.exec(raw);
    if (pMatch) {
      ensureActor(pMatch[1], pMatch[2]);
      continue;
    }
    const mMatch = /^([A-Za-z0-9_.-]+)\s*(-->>|->>|-->|->|--x|-x|->x|--\)|-\))\s*([A-Za-z0-9_.-]+)\s*:\s*([\s\S]*)$/.exec(raw);
    if (mMatch) {
      ensureActor(mMatch[1]);
      ensureActor(mMatch[3]);
      checkBudget(messages.length + 1, MERMAID_LIMITS.edges, '消息数');
      messages.push({
        from: mMatch[1],
        to: mMatch[3],
        dashed: mMatch[2].startsWith('--'),
        label: mMatch[4].trim(),
      });
      continue;
    }
    const blockMatch = /^(alt|else|opt|loop|par|and|critical|break|rect|note|activate|deactivate|autonumber|title|box|end)\b/i.exec(raw);
    if (blockMatch) {
      const kind = blockMatch[1].toLowerCase();
      unsupported.set(kind, (unsupported.get(kind) ?? 0) + 1);
      continue;
    }
    unknownStatements += 1;
  }

  for (const [kind, count] of unsupported.entries()) {
    ctx.warn('sequenceDiagram 中的 ' + kind + ' 指令共 ' + count + ' 行未渲染，离线渲染器暂不支持该块级语法');
  }
  if (unknownStatements > 0) {
    ctx.warn('sequenceDiagram 中有 ' + unknownStatements + ' 行语句无法识别，已跳过');
  }

  if (participants.length === 0) {
    ctx.warn('sequenceDiagram 未解析到任何参与方，无法渲染');
    return null;
  }

  let maxLines = 1;
  let maxWidth = 1;
  for (const p of participants) {
    const wrapped = wrapText(p.label, 16, 4);
    p.lines = wrapped.lines;
    if (wrapped.truncated) ctx.warn('存在超长参与方名称，已按安全上限截断并标注省略号');
    maxLines = Math.max(maxLines, p.lines.length);
    for (const line of p.lines) maxWidth = Math.max(maxWidth, displayWidth(line));
  }

  let rowH = 44;
  for (const m of messages) {
    const wrapped = wrapText(m.label, 30, 4);
    m.lines = wrapped.lines;
    if (wrapped.truncated) ctx.warn('存在超长消息文本，已按安全上限截断并标注省略号');
    m.boxH = m.lines.length * 14 + 8;
    rowH = Math.max(rowH, m.boxH + 26);
  }

  const colW = Math.max(150, Math.ceil(maxWidth * CHAR_PX) + 36);
  const pad = 28;
  const headerH = maxLines * LINE_H + 16;
  const width = pad * 2 + participants.length * colW;

  let cursorY = pad + headerH + 26;
  const rows = messages.map((m) => {
    const row = { m, y: cursorY };
    cursorY += rowH;
    return row;
  });
  const height = cursorY + pad;
  checkCanvas(width, height);

  const xOf = new Map();
  participants.forEach((p, i) => xOf.set(p.id, pad + i * colW + colW / 2));

  const lifelines = renderParts(participants, ctx, (p) => {
    const cx = xOf.get(p.id);
    const boxW = colW - 16;
    const textTop = pad + (headerH - p.lines.length * LINE_H) / 2 + 13;
    return `<line x1='${cx}' y1='${pad + headerH}' x2='${cx}' y2='${height - pad}' stroke='#cbbea9' stroke-width='1.4' stroke-dasharray='4 4'/>`
      + `<rect x='${cx - boxW / 2}' y='${pad}' width='${boxW}' height='${headerH}' rx='8' fill='#fbf8f2' stroke='#cbbea9' stroke-width='1.4'/>`
      + renderTextLines(p.lines, cx, textTop, {
        fontSize: 13,
        lineHeight: LINE_H,
        fontWeight: '600',
        fill: '#221f1b',
      });
  });

  const msgSvg = renderParts(rows, ctx, ({ m, y }) => {
    const x1 = xOf.get(m.from);
    const x2 = xOf.get(m.to);
    const dashAttr = m.dashed ? ` stroke-dasharray='5 4'` : '';
    const textTop = y - 8 - (m.lines.length - 1) * 14;
    if (x1 === x2) {
      return `<path d='M ${x1} ${y} C ${x1 + 48} ${y}, ${x1 + 48} ${y + 20}, ${x1 + 4} ${y + 20}' fill='none' stroke='#5d564c' stroke-width='1.5'${dashAttr}/>`
        + `<polygon points='${x1 + 4},${y + 20} ${x1 + 12},${y + 16} ${x1 + 12},${y + 24}' fill='#5d564c'/>`
        + renderTextLines(m.lines, x1 + 10, textTop, {
          fontSize: 11.5,
          lineHeight: 14,
          fill: '#221f1b',
          anchor: 'start',
        });
    }
    const mx = (x1 + x2) / 2;
    const tip = x1 < x2
      ? `<polygon points='${x2},${y} ${x2 - 8},${y - 4} ${x2 - 8},${y + 4}' fill='#5d564c'/>`
      : `<polygon points='${x2},${y} ${x2 + 8},${y - 4} ${x2 + 8},${y + 4}' fill='#5d564c'/>`;
    return `<line x1='${x1}' y1='${y}' x2='${x2}' y2='${y}' stroke='#5d564c' stroke-width='1.5'${dashAttr}/>${tip}`
      + renderTextLines(m.lines, mx, textTop, {
        fontSize: 11.5,
        lineHeight: 14,
        fill: '#221f1b',
      });
  });

  return `<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 ${Math.ceil(width)} ${Math.ceil(height)}' width='100%'>`
    + `<rect x='0' y='0' width='${Math.ceil(width)}' height='${Math.ceil(height)}' rx='12' fill='#f5efe4'/>`
    + lifelines + msgSvg
    + '</svg>';
}

function renderStateDiagramSvg(lines, ctx) {
  const converted = ['flowchart TD'];
  let unknownStatements = 0;
  for (let i = 1; i < lines.length; i++) {
    const raw = lines[i].trim();
    if (!raw || raw.startsWith('%%')) continue;
    const m = /^(\[\*\]|[A-Za-z0-9_.-]+)\s*-->\s*(\[\*\]|[A-Za-z0-9_.-]+)(?:\s*:\s*([\s\S]+))?$/.exec(raw);
    if (m) {
      const a = m[1] === '[*]' ? 'START((Start))' : m[1] + '(' + m[1] + ')';
      const b = m[2] === '[*]' ? 'END((End))' : m[2] + '(' + m[2] + ')';
      const label = m[3] ? '|' + m[3].trim().replace(/\|/g, '/') + '|' : '';
      converted.push(a + ' -->' + label + ' ' + b);
      continue;
    }
    unknownStatements += 1;
  }
  if (unknownStatements > 0) {
    ctx.warn('stateDiagram 中有 ' + unknownStatements + ' 行语句未渲染，离线渲染器仅支持状态迁移语句');
  }
  if (converted.length <= 1) {
    ctx.warn('stateDiagram 未解析到任何状态迁移，无法渲染');
    return null;
  }
  return renderFlowchartSvg(converted, 'flowchart TD', ctx);
}

/**
 * Renders sanitized Mermaid source to a clean offline SVG string, or null if syntax type is unsupported.
 * 任何降级、截断、剥离都会写进 warnings，绝不静默。
 */
export function renderMermaidOffline(rawSource) {
  try {
    const source = String(rawSource ?? '');
    checkBudget(source.length, MERMAID_LIMITS.sourceChars, '源字符数');
    let count = 0;
    for (const line of source.split(/\r\n?|\n/)) {
      checkBudget(++count, MERMAID_LIMITS.lines, '行数');
      checkBudget(line.length, MERMAID_LIMITS.lineChars, '单行长度');
    }
    return renderBounded(source);
  } catch (error) {
    const budgetExceeded = error instanceof BudgetExceeded;
    const code = budgetExceeded ? ERROR_CODES.RENDER_BUDGET_EXCEEDED : ERROR_CODES.RENDER_FAILED;
    const reason = budgetExceeded ? error.message : 'Mermaid 离线渲染失败';
    return { ok: false, budgetExceeded, code, reason, warnings: [reason],
      svg: null, sanitizedSource: '', diagramKind: 'unrendered' };
  }
}

function renderBounded(rawSource) {
  const sanitized = sanitizeMermaidSource(rawSource);
  const warnings = [...sanitized.warnings];
  const ctx = {
    outputChars: 0,
    warnings,
    warn(message) {
      if (message && !warnings.includes(message)) warnings.push(message);
    },
  };

  const source = sanitized.source;
  const lines = source.split('\n').map((l) => l.trim()).filter(Boolean);
  if (lines.length === 0) {
    ctx.warn('Mermaid 源为空，没有可渲染的内容');
    return { svg: null, sanitizedSource: source, warnings: [...warnings], diagramKind: 'empty' };
  }

  const header = lines[0];
  let svg = null;
  let diagramKind = 'unsupported';

  if (/^(?:flowchart|graph)\b/i.test(header)) {
    diagramKind = 'flowchart';
    svg = renderFlowchartSvg(lines, header, ctx);
  } else if (/^sequenceDiagram\b/i.test(header)) {
    diagramKind = 'sequenceDiagram';
    svg = renderSequenceSvg(lines, ctx);
  } else if (/^stateDiagram(?:-v2)?\b/i.test(header)) {
    diagramKind = 'stateDiagram';
    svg = renderStateDiagramSvg(lines, ctx);
  } else {
    const kindMatch = /^([A-Za-z][A-Za-z0-9_-]*)/.exec(header);
    const kind = kindMatch ? kindMatch[1] : 'unknown';
    ctx.warn('离线渲染器不支持的图表类型：' + kind + '，已改为展示安全源码');
  }

  if (svg) {
    checkBudget(svg.length, MERMAID_LIMITS.outputChars, '输出字符数');
    svg = finalizeSvg(svg, ctx);
  }

  return { svg, sanitizedSource: source, warnings: [...warnings], diagramKind };
}
