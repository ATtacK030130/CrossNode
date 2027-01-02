/**
 * CrossNode Artifact Plugin (M1a) — 产物指针协议。
 *
 * 纯 ESM、零外部依赖；host.mjs（Node）与 client.js（浏览器）共用同一份规则。
 * 完整规范见 docs/protocol-spec.md。
 *
 * 硬约束：
 *  - 指针围栏语言只认 cn-artifact / crossnode-artifact，围栏体最多 MAX_FENCE_LINES 行。
 *  - 围栏体只认 v / id / rev 三个键；其它键一律忽略，只把键名记进 ignoredUntrustedFields（绝不记值）。
 *  - 指针不带标题、路径、作者、联网标记；仓库里的任何标记都不可信。
 *  - 未闭合围栏只占位（status = 'streaming'），绝不产出 pointer。
 *  - 失败只给紧凑错误（code / message / fixPrompt），插件不自动重试。
 */

import {
  ARTIFACT_TYPES,
  ARTIFACTS_REL_DIR,
  ERROR_CODES,
  FENCE_LANGS,
  MAX_FENCE_LINES,
  PROTOCOL_VERSION,
  RENDERABLE_TYPES,
} from './contracts.mjs';

/** 围栏体允许的键。 */
export const POINTER_KEYS = Object.freeze(['v', 'id', 'rev']);

/** id：2 到 64 位，首字符小写字母或数字，其余为小写字母、数字、-、_。 */
export const ID_PATTERN = /^[a-z0-9][a-z0-9_-]{1,63}$/;

/** rev：1 到 999999 的正整数，不带前导零。 */
export const REV_PATTERN = /^[1-9][0-9]{0,5}$/;
export const MAX_REV = 999_999;

/** Windows 设备名：即使带扩展名也不能当文件名用。 */
export const WINDOWS_DEVICE_NAME_PATTERN = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;

/** 写文件时使用的规范扩展名（类型 -> 扩展名）。 */
export const CANONICAL_EXTENSIONS = Object.freeze({
  html: 'html',
  svg: 'svg',
  mermaid: 'mmd',
  markdown: 'md',
  declarative: 'json',
  react: 'jsx',
  unknown: 'unknown',
});

/** 读文件时接受的扩展名（扩展名 -> 类型）。写只写规范扩展名，读可以宽松。 */
export const RAW_EXTENSION_TYPES = Object.freeze({
  html: 'html',
  htm: 'html',
  svg: 'svg',
  mmd: 'mermaid',
  mermaid: 'mermaid',
  md: 'markdown',
  markdown: 'markdown',
  json: 'declarative',
  jsx: 'react',
  tsx: 'react',
  react: 'react',
  unknown: 'unknown',
});

/** 确定性文件名：<id>.r<rev>.<ext>。 */
export const ARTIFACT_FILENAME_PATTERN =
  /^([a-z0-9][a-z0-9_-]{1,63})\.r([1-9][0-9]{0,5})\.([a-z0-9]{1,16})$/;

/** ignoredUntrustedFields 最多记这么多个键名，避免异常输入变成日志炸弹。 */
export const MAX_IGNORED_FIELDS = 20;

/** 严格可折叠判定被拒的原因（只影响折叠判定，绝不影响兼容解析结果）。 */
export const FOLD_BLOCK_REASONS = Object.freeze({
  MALFORMED: 'malformed',
  UNCLOSED_OR_STREAMING: 'unclosed_or_streaming',
  EXTRA_INFO_TOKENS: 'extra_info_tokens',
  EXTRA_LINES_OR_COMMENTS: 'extra_lines_or_comments',
  NON_CANONICAL_LINE: 'non_canonical_line',
});

const STRICT_ID_LINE_PATTERN = /^id=([a-z0-9][a-z0-9_-]{1,63})$/;
const STRICT_REV_LINE_PATTERN = /^rev=([1-9][0-9]{0,5})$/;

/** 只归一 \r\n / \r -> \n；绝不 trim、绝不吞 BOM、绝不吞空白行。 */
function normalizeNewlinesOnly(value) {
  return typeof value === 'string' ? value.replace(/\r\n?/g, '\n') : '';
}

/**
 * 严格可折叠判定（与兼容解析完全解耦）。
 *
 * 只有同时满足下面全部条件才允许把原围栏折叠起来：
 * 1. 解析结果 ok（status === 'valid'）且围栏已闭合；
 * 2. 围栏语言精确为 cn-artifact / crossnode-artifact，且 info 里没有任何额外 token；
 * 3. 围栏正文（仅归一换行、允许末尾单个换行）严格只有三行：v=1、id=<id>、rev=<rev>；
 *    没有注释、没有空行杂行、没有额外字段、没有截断、没有非规范写法。
 *
 * 任何一条不满足都返回 strictlyFoldable = false 并给出原因，调用方必须保留原围栏。
 *
 * @param {{ tokens?: string[], body?: string, closed?: boolean, status?: string }} [input]
 * @returns {{ strictlyFoldable: boolean, foldBlockReason: string | null }}
 */
export function evaluateStrictFoldable({ tokens = [], body = '', closed = true, status = 'valid' } = {}) {
  if (status === 'malformed') {
    return { strictlyFoldable: false, foldBlockReason: FOLD_BLOCK_REASONS.MALFORMED };
  }
  if (!closed || status === 'streaming') {
    return { strictlyFoldable: false, foldBlockReason: FOLD_BLOCK_REASONS.UNCLOSED_OR_STREAMING };
  }
  const list = (Array.isArray(tokens) ? tokens : []).filter(Boolean);
  const langToken = String(list[0] ?? '').toLowerCase();
  if (!FENCE_LANGS.includes(langToken)) {
    return { strictlyFoldable: false, foldBlockReason: FOLD_BLOCK_REASONS.MALFORMED };
  }
  if (list.length > 1) {
    return { strictlyFoldable: false, foldBlockReason: FOLD_BLOCK_REASONS.EXTRA_INFO_TOKENS };
  }

  const text = normalizeNewlinesOnly(body);
  const withoutSingleTrailingNewline = text.endsWith('\n') ? text.slice(0, -1) : text;
  if (withoutSingleTrailingNewline.endsWith('\n')) {
    return { strictlyFoldable: false, foldBlockReason: FOLD_BLOCK_REASONS.EXTRA_LINES_OR_COMMENTS };
  }
  const lines = withoutSingleTrailingNewline.split('\n');
  if (lines.length !== 3) {
    return { strictlyFoldable: false, foldBlockReason: FOLD_BLOCK_REASONS.EXTRA_LINES_OR_COMMENTS };
  }
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith('//')) {
      return { strictlyFoldable: false, foldBlockReason: FOLD_BLOCK_REASONS.EXTRA_LINES_OR_COMMENTS };
    }
  }
  if (lines[0] !== `v=${PROTOCOL_VERSION}`) {
    return { strictlyFoldable: false, foldBlockReason: FOLD_BLOCK_REASONS.NON_CANONICAL_LINE };
  }
  const idMatch = lines[1].match(STRICT_ID_LINE_PATTERN);
  if (!idMatch || WINDOWS_DEVICE_NAME_PATTERN.test(idMatch[1])) {
    return { strictlyFoldable: false, foldBlockReason: FOLD_BLOCK_REASONS.NON_CANONICAL_LINE };
  }
  if (!STRICT_REV_LINE_PATTERN.test(lines[2])) {
    return { strictlyFoldable: false, foldBlockReason: FOLD_BLOCK_REASONS.NON_CANONICAL_LINE };
  }
  return { strictlyFoldable: true, foldBlockReason: null };
}

export const PROTOCOL_ERROR_CODES = Object.freeze({
  UNSUPPORTED_LANG: 'UNSUPPORTED_LANG',
  FENCE_TOO_LONG: 'FENCE_TOO_LONG',
  MISSING_FIELD: 'MISSING_FIELD',
  DUPLICATE_FIELD: 'DUPLICATE_FIELD',
  INVALID_LINE: 'INVALID_LINE',
  INVALID_ID: 'INVALID_ID',
  INVALID_REV: 'INVALID_REV',
  UNSUPPORTED_VERSION: 'UNSUPPORTED_VERSION',
  UNCLOSED_FENCE: 'UNCLOSED_FENCE',
  EMPTY_FILENAME: 'EMPTY_FILENAME',
  NOT_ARTIFACT_FILENAME: 'NOT_ARTIFACT_FILENAME',
  PATH_SEPARATOR: 'PATH_SEPARATOR',
  ADS_OR_DRIVE: 'ADS_OR_DRIVE',
  TRAILING_DOT_OR_SPACE: 'TRAILING_DOT_OR_SPACE',
  CONTROL_CHARACTER: 'CONTROL_CHARACTER',
  DEVICE_NAME: 'DEVICE_NAME',
  UNKNOWN_TYPE: 'UNKNOWN_TYPE',
});

const CONTROL_CHARACTER_PATTERN = /[\u0000-\u001f\u007f]/;
const KEY_VALUE_PATTERN = /^([A-Za-z_][A-Za-z0-9_.-]{0,39})\s*=\s*(.*)$/;
const KNOWN_KEY_LOOSE_PATTERN = /^(?:v|id|rev)\b\s*[:\s]/i;
const QUOTE_OR_SPACE_PATTERN = /[\s"'`]/;
const FENCE_OPEN_PATTERN = /^ {0,3}(`{3,}|~{3,})(.*)$/;
const FENCE_CLOSE_PATTERN = /^ {0,3}(`{3,}|~{3,})[ \t]*$/;

function normalizeText(value) {
  if (typeof value !== 'string') return '';
  return value.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
}

/** 只保留可安全展示的键名字符；值永远不进 ignoredUntrustedFields。 */
function sanitizeFieldName(raw) {
  const text = String(raw ?? '').toLowerCase();
  const match = text.match(/^[a-z0-9_.-]{1,40}/);
  return match ? match[0] : '';
}

function pushIgnored(list, name) {
  if (!name) return;
  if (list.length >= MAX_IGNORED_FIELDS) return;
  if (list.includes(name)) return;
  list.push(name);
}

/** 面向 AI 的纠错提示：确定性、不含任何被禁字眼、不要求自动重试。 */
export function buildPointerFixPrompt(code, extra = {}) {
  const lines = [
    '请重新输出产物指针：只用一个围栏，围栏内只写下面三行。',
    '```cn-artifact',
    `v=${PROTOCOL_VERSION}`,
    'id=<2 到 64 位小写字母、数字、- 或 _，且不是 Windows 设备名>',
    'rev=<1 到 999999 的正整数，不带前导零>',
    '```',
  ];
  const detail = {
    [PROTOCOL_ERROR_CODES.UNSUPPORTED_LANG]: `围栏语言只接受 ${FENCE_LANGS.join(' 或 ')}。`,
    [PROTOCOL_ERROR_CODES.FENCE_TOO_LONG]: `指针围栏最多 ${MAX_FENCE_LINES} 行，请只保留 v、id、rev 三行。`,
    [PROTOCOL_ERROR_CODES.MISSING_FIELD]: `缺少字段：${(extra.missing ?? []).join('、')}。`,
    [PROTOCOL_ERROR_CODES.DUPLICATE_FIELD]: `字段 ${extra.key ?? ''} 只能出现一次。`,
    [PROTOCOL_ERROR_CODES.INVALID_LINE]: `第 ${extra.line ?? '?'} 行必须写成 key=value。`,
    [PROTOCOL_ERROR_CODES.INVALID_ID]: 'id 只能是小写字母、数字、- 和 _，长度 2 到 64，且不能是 Windows 设备名。',
    [PROTOCOL_ERROR_CODES.INVALID_REV]: 'rev 必须是 1 到 999999 的正整数，不带前导零。',
    [PROTOCOL_ERROR_CODES.UNSUPPORTED_VERSION]: `当前只支持 v=${PROTOCOL_VERSION}。`,
    [PROTOCOL_ERROR_CODES.UNCLOSED_FENCE]: '指针围栏必须用同样的反引号或波浪线闭合。',
  }[code];
  if (detail) lines.push(detail);
  lines.push(
    '不要写标题、路径、作者、联网标记或任何其它字段；产物内容写进文件，不要写进围栏；先写完文件再输出指针。',
  );
  return lines.join('\n');
}

function makeError(code, message, extra = {}) {
  return {
    code,
    category: ERROR_CODES.MALFORMED_FENCE,
    message,
    fixPrompt: buildPointerFixPrompt(code, extra),
  };
}

function validatePointerField(key, value, lineNumber) {
  if (QUOTE_OR_SPACE_PATTERN.test(value)) {
    return makeError(
      PROTOCOL_ERROR_CODES.INVALID_LINE,
      `第 ${lineNumber} 行的值里不能有空白或引号。`,
      { line: lineNumber },
    );
  }
  if (key === 'v') {
    if (!REV_PATTERN.test(value) || Number(value) !== PROTOCOL_VERSION) {
      return makeError(
        PROTOCOL_ERROR_CODES.UNSUPPORTED_VERSION,
        `第 ${lineNumber} 行的 v 不合法，当前只支持 v=${PROTOCOL_VERSION}。`,
        { line: lineNumber },
      );
    }
    return null;
  }
  if (key === 'id') {
    if (!ID_PATTERN.test(value) || WINDOWS_DEVICE_NAME_PATTERN.test(value)) {
      return makeError(
        PROTOCOL_ERROR_CODES.INVALID_ID,
        `第 ${lineNumber} 行的 id 不合法。`,
        { line: lineNumber },
      );
    }
    return null;
  }
  if (key === 'rev') {
    if (!REV_PATTERN.test(value)) {
      return makeError(
        PROTOCOL_ERROR_CODES.INVALID_REV,
        `第 ${lineNumber} 行的 rev 不合法。`,
        { line: lineNumber },
      );
    }
    return null;
  }
  return null;
}

/**
 * 解析单个指针围栏。
 *
 * @param {string} lang 围栏 info 字符串（可能带额外 token，额外 token 一律视为不可信字段）。
 * @param {string} body 围栏体原文。
 * @param {{ closed?: boolean }} [options] closed=false 表示流式/未闭合。
 * @returns {{ status: 'valid'|'streaming'|'malformed', lang: string, pointer?: { v: number, id: string, rev: number }, ignoredUntrustedFields: string[], error?: { code: string, category: string, message: string, fixPrompt: string } }}
 */
function parseArtifactFenceCompat(lang, body, { closed = true } = {}) {
  const ignoredUntrustedFields = [];
  const tokens = normalizeText(typeof lang === 'string' ? lang : '')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  const langToken = (tokens[0] ?? '').toLowerCase();
  for (const token of tokens.slice(1)) {
    pushIgnored(ignoredUntrustedFields, `info:${sanitizeFieldName(token) || 'unknown'}`);
  }

  if (!FENCE_LANGS.includes(langToken)) {
    return {
      status: 'malformed',
      lang: langToken,
      ignoredUntrustedFields,
      error: makeError(
        PROTOCOL_ERROR_CODES.UNSUPPORTED_LANG,
        `不支持的围栏语言：${sanitizeFieldName(langToken) || '(空)'}。只接受 ${FENCE_LANGS.join(' 或 ')}。`,
      ),
    };
  }

  const text = normalizeText(typeof body === 'string' ? body : '');
  const endsWithNewline = text.endsWith('\n');
  const rawLines = text.split('\n');
  if (endsWithNewline) rawLines.pop();

  if (rawLines.length > MAX_FENCE_LINES) {
    return {
      status: 'malformed',
      lang: langToken,
      ignoredUntrustedFields,
      error: makeError(
        PROTOCOL_ERROR_CODES.FENCE_TOO_LONG,
        `指针围栏共 ${rawLines.length} 行，超过上限 ${MAX_FENCE_LINES} 行。`,
      ),
    };
  }

  // 未闭合时，最后一行可能还没写完：不校验、不记录，只占位。
  const provisionalIndex = !closed && !endsWithNewline ? rawLines.length - 1 : -1;
  const fields = new Map();
  let failure = null;

  for (let index = 0; index < rawLines.length; index += 1) {
    const lineNumber = index + 1;
    const trimmed = rawLines[index].trim();
    if (!trimmed) continue;
    if (trimmed.startsWith('#') || trimmed.startsWith('//')) {
      pushIgnored(ignoredUntrustedFields, `line-${lineNumber}`);
      continue;
    }
    const match = trimmed.match(KEY_VALUE_PATTERN);
    if (!match) {
      if (KNOWN_KEY_LOOSE_PATTERN.test(trimmed) && index !== provisionalIndex) {
        failure = makeError(
          PROTOCOL_ERROR_CODES.INVALID_LINE,
          `第 ${lineNumber} 行不是 key=value 形式。`,
          { line: lineNumber },
        );
        break;
      }
      pushIgnored(ignoredUntrustedFields, `line-${lineNumber}`);
      continue;
    }
    const key = match[1].toLowerCase();
    const value = match[2].trim();
    if (!POINTER_KEYS.includes(key)) {
      pushIgnored(ignoredUntrustedFields, key);
      continue;
    }
    if (index === provisionalIndex) continue;
    if (fields.has(key)) {
      failure = makeError(
        PROTOCOL_ERROR_CODES.DUPLICATE_FIELD,
        `字段 ${key} 重复出现。`,
        { key },
      );
      break;
    }
    const problem = validatePointerField(key, value, lineNumber);
    if (problem) {
      failure = problem;
      break;
    }
    fields.set(key, value);
  }

  if (failure) {
    return { status: 'malformed', lang: langToken, ignoredUntrustedFields, error: failure };
  }
  if (!closed) {
    return { status: 'streaming', lang: langToken, ignoredUntrustedFields };
  }

  const missing = POINTER_KEYS.filter((key) => !fields.has(key));
  if (missing.length > 0) {
    return {
      status: 'malformed',
      lang: langToken,
      ignoredUntrustedFields,
      error: makeError(
        PROTOCOL_ERROR_CODES.MISSING_FIELD,
        `指针缺少字段：${missing.join('、')}。`,
        { missing },
      ),
    };
  }

  return {
    status: 'valid',
    lang: langToken,
    pointer: {
      v: Number(fields.get('v')),
      id: fields.get('id'),
      rev: Number(fields.get('rev')),
    },
    ignoredUntrustedFields,
  };
}

/**
 * 解析单个指针围栏（兼容解析 + 严格可折叠判定）。
 *
 * 兼容解析行为与历史完全一致；额外在每条结果上给出 strictlyFoldable / foldBlockReason，
 * 供「是否允许把原围栏折叠起来」这一独立决策使用。折叠判定绝不改变 status / pointer / error。
 */
export function parseArtifactFence(lang, body, { closed = true } = {}) {
  const result = parseArtifactFenceCompat(lang, body, { closed });
  const tokens = normalizeText(typeof lang === 'string' ? lang : '')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  const fold = evaluateStrictFoldable({
    tokens,
    body: typeof body === 'string' ? body : '',
    closed,
    status: result.status,
  });
  return {
    ...result,
    strictlyFoldable: fold.strictlyFoldable,
    foldBlockReason: fold.foldBlockReason,
  };
}

function matchFenceOpen(line) {
  const match = line.match(FENCE_OPEN_PATTERN);
  if (!match) return null;
  const marker = match[1];
  const info = match[2] ?? '';
  // CommonMark：反引号围栏的 info 里不能再出现反引号。
  if (marker[0] === '`' && info.includes('`')) return null;
  return { char: marker[0], length: marker.length, info: info.trim() };
}

function matchFenceClose(line, open) {
  const match = line.match(FENCE_CLOSE_PATTERN);
  if (!match) return false;
  const marker = match[1];
  return marker[0] === open.char && marker.length >= open.length;
}

function buildFenceEntry(open, closed, endLine, isStreaming) {
  const body = open.bodyLines.join('\n');
  const parsed = parseArtifactFence([open.lang, ...open.infoTokens].join(' '), body, { closed });
  const entry = {
    index: 0,
    lang: open.lang,
    closed,
    status: parsed.status,
    ignoredUntrustedFields: parsed.ignoredUntrustedFields,
    startLine: open.startLine,
    endLine,
    lineCount: open.bodyLines.length,
    strictlyFoldable: parsed.strictlyFoldable === true,
    foldBlockReason: parsed.foldBlockReason ?? null,
  };
  if (parsed.pointer) entry.pointer = parsed.pointer;
  if (parsed.error) entry.error = parsed.error;
  if (!closed && !isStreaming && entry.status !== 'malformed') {
    entry.status = 'malformed';
    entry.error = makeError(PROTOCOL_ERROR_CODES.UNCLOSED_FENCE, '指针围栏没有闭合。');
    entry.strictlyFoldable = false;
    entry.foldBlockReason = FOLD_BLOCK_REASONS.MALFORMED;
  }
  return entry;
}

/**
 * 扫描整段 Markdown 里的全部指针围栏。
 *
 * 普通代码围栏（含 ```html、```markdown 等）整体跳过，裸 .html 路径永远不会被当成指针。
 *
 * @param {string} markdown
 * @param {{ isStreaming?: boolean }} [options]
 * @returns {Array<{ index: number, lang: string, closed: boolean, status: string, pointer?: object, ignoredUntrustedFields: string[], error?: object, startLine: number, endLine: number, lineCount: number }>}
 */
export function extractPointersFromMarkdown(markdown, { isStreaming = false } = {}) {
  const text = normalizeText(typeof markdown === 'string' ? markdown : '');
  const lines = text.split('\n');
  const entries = [];
  let open = null;

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    const lineNumber = index + 1;
    if (!open) {
      const fence = matchFenceOpen(line);
      if (!fence) continue;
      const tokens = fence.info.split(/\s+/).filter(Boolean);
      const langToken = (tokens[0] ?? '').toLowerCase();
      open = {
        char: fence.char,
        length: fence.length,
        lang: langToken,
        infoTokens: tokens.slice(1),
        startLine: lineNumber,
        bodyLines: [],
        isArtifact: FENCE_LANGS.includes(langToken),
      };
      continue;
    }
    if (matchFenceClose(line, open)) {
      if (open.isArtifact) entries.push(buildFenceEntry(open, true, lineNumber, isStreaming));
      open = null;
      continue;
    }
    open.bodyLines.push(line);
  }

  if (open && open.isArtifact) {
    entries.push(buildFenceEntry(open, false, lines.length, isStreaming));
  }

  entries.forEach((entry, index) => {
    entry.index = index;
  });
  return entries;
}

export function isValidArtifactId(id) {
  return typeof id === 'string' && ID_PATTERN.test(id) && !WINDOWS_DEVICE_NAME_PATTERN.test(id);
}

export function isValidRev(rev) {
  if (typeof rev === 'number') return Number.isInteger(rev) && rev >= 1 && rev <= MAX_REV;
  if (typeof rev === 'string') return REV_PATTERN.test(rev);
  return false;
}

/** 把类型名或扩展名归一到 ARTIFACT_TYPES 里的类型；认不出来返回 null。 */
export function normalizeArtifactType(value) {
  if (typeof value !== 'string') return null;
  const key = value.trim().toLowerCase().replace(/^\./, '');
  if (!key) return null;
  if (ARTIFACT_TYPES.includes(key)) return key;
  if (Object.prototype.hasOwnProperty.call(RAW_EXTENSION_TYPES, key)) return RAW_EXTENSION_TYPES[key];
  return null;
}

function protocolError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

/** 生成确定性文件名 <id>.r<rev>.<ext>；参数不合法直接抛错，绝不返回半成品路径。 */
export function buildArtifactFilename(id, rev, ext) {
  if (!isValidArtifactId(id)) {
    throw protocolError(PROTOCOL_ERROR_CODES.INVALID_ID, 'id 不合法。');
  }
  const revText = typeof rev === 'number' ? String(rev) : String(rev ?? '');
  if (!REV_PATTERN.test(revText)) {
    throw protocolError(PROTOCOL_ERROR_CODES.INVALID_REV, 'rev 不合法。');
  }
  const type = normalizeArtifactType(ext);
  if (!type) {
    throw protocolError(PROTOCOL_ERROR_CODES.UNKNOWN_TYPE, 'ext 不在支持列表内。');
  }
  return `${id}.r${revText}.${CANONICAL_EXTENSIONS[type]}`;
}

/** 项目内相对路径：<ARTIFACTS_REL_DIR>/<id>.r<rev>.<ext>。 */
export function buildArtifactRelPath(id, rev, ext) {
  return `${ARTIFACTS_REL_DIR}/${buildArtifactFilename(id, rev, ext)}`;
}

/**
 * 解析文件名。严格：只认 <id>.r<rev>.<ext>，且 id 小写、rev 无前导零、扩展名小写。
 *
 * @returns {{ ok: true, filename: string, id: string, rev: number, type: string, rawExt: string, renderable: boolean } | { ok: false, filename: string, error: { code: string, message: string } }}
 */
export function parseArtifactFilename(filename) {
  const name = typeof filename === 'string' ? filename : '';
  const fail = (code, message) => ({ ok: false, filename: name, error: { code, message } });
  if (!name) return fail(PROTOCOL_ERROR_CODES.EMPTY_FILENAME, '文件名为空。');
  if (name.includes('/') || name.includes('\\')) {
    return fail(PROTOCOL_ERROR_CODES.PATH_SEPARATOR, '文件名里不能有路径分隔符。');
  }
  if (name.includes(':')) {
    return fail(PROTOCOL_ERROR_CODES.ADS_OR_DRIVE, '文件名里不能有冒号（盘符或备用数据流）。');
  }
  if (/[. ]$/.test(name)) {
    return fail(PROTOCOL_ERROR_CODES.TRAILING_DOT_OR_SPACE, '文件名不能以点或空格结尾。');
  }
  if (CONTROL_CHARACTER_PATTERN.test(name)) {
    return fail(PROTOCOL_ERROR_CODES.CONTROL_CHARACTER, '文件名里不能有控制字符。');
  }
  const match = name.match(ARTIFACT_FILENAME_PATTERN);
  if (!match) {
    return fail(PROTOCOL_ERROR_CODES.NOT_ARTIFACT_FILENAME, '不是 <id>.r<rev>.<ext> 形式的产物文件名。');
  }
  const [, id, revText, rawExt] = match;
  if (WINDOWS_DEVICE_NAME_PATTERN.test(id)) {
    return fail(PROTOCOL_ERROR_CODES.DEVICE_NAME, 'id 是 Windows 设备名，不能当文件名。');
  }
  const type = Object.prototype.hasOwnProperty.call(RAW_EXTENSION_TYPES, rawExt)
    ? RAW_EXTENSION_TYPES[rawExt]
    : 'unknown';
  return {
    ok: true,
    filename: name,
    id,
    rev: Number(revText),
    type,
    rawExt,
    renderable: RENDERABLE_TYPES.has(type),
  };
}

/**
 * 在一批目录项里按 id/rev 选出一个产物文件。
 *
 * @param {string[]} filenames
 * @param {{ id: string, rev: number }} pointer
 * @returns {{ status: 'found'|'missing'|'ambiguous', entry: object|null, candidates: object[] }}
 */
export function selectArtifactEntry(filenames, { id, rev } = {}) {
  const candidates = [];
  for (const name of Array.isArray(filenames) ? filenames : []) {
    const parsed = parseArtifactFilename(name);
    if (!parsed.ok) continue;
    if (parsed.id !== id || parsed.rev !== rev) continue;
    candidates.push(parsed);
  }
  if (candidates.length === 0) return { status: 'missing', entry: null, candidates };
  const renderable = candidates.filter((candidate) => candidate.renderable);
  const pool = renderable.length > 0 ? renderable : candidates;
  if (pool.length > 1) return { status: 'ambiguous', entry: null, candidates: pool };
  return { status: 'found', entry: pool[0], candidates };
}

const POINTER_TAIL_LINES = Object.freeze([
  '写完文件后重新输出指针围栏，围栏内只写 v、id、rev 三行。',
  '不要重试旧文件，不要改写已存在的旧 rev 文件，不要把产物内容写进围栏。',
]);

const EXT_HINT = 'ext 取 html、svg、mmd、md 之一。';

/**
 * 失败原因规格表。
 *
 * kind 决定纠错提示的安全分支：
 * - write_missing：只有文件确实不存在时才允许提示写到 <id>.r<rev>.<ext>；
 * - new_rev：文件已存在（超限 / 哈希漂移 / 读不了 / 渲染失败），禁止覆写旧 rev，只能写新版本 r<rev+1>；
 * - no_write：当前环境根本不该动这个产物，只解释原因、不诱导任何写盘；
 * - rewrite_pointer：指针本身不合法，只要求重写指针。
 */
const REASON_SPECS = Object.freeze({
  [ERROR_CODES.MISSING_FILE]: {
    title: '产物文件缺失',
    detail: `在项目内 ${ARTIFACTS_REL_DIR}/ 下找不到对应文件`,
    kind: 'write_missing',
  },
  [ERROR_CODES.UNREADABLE]: {
    title: '产物文件无法读取',
    detail: '文件存在但读取失败',
    kind: 'new_rev',
  },
  [ERROR_CODES.PATH_DENIED]: {
    title: '产物路径被拒绝',
    detail: `目标文件不在项目内 ${ARTIFACTS_REL_DIR}/ 目录下，或路径不安全`,
    kind: 'new_rev',
  },
  [ERROR_CODES.FILE_TOO_LARGE]: {
    title: '产物文件超过体积上限',
    detail: '文件已存在且超过 2 MiB 上限',
    kind: 'new_rev',
  },
  [ERROR_CODES.HASH_MISMATCH]: {
    title: '产物内容与登记不一致',
    detail: '文件已被外部修改，内容与私有账本登记的哈希不一致',
    kind: 'new_rev',
  },
  [ERROR_CODES.REMOTE_NODE_UNSUPPORTED]: {
    title: '远程节点不支持产物预览',
    detail: '当前执行节点不是本机项目节点',
    kind: 'no_write',
  },
  [ERROR_CODES.CHECKOUT_MISMATCH]: {
    title: '产物属于另一个检出目录',
    detail: '指针指向的文件不在当前会话绑定的检出目录内',
    kind: 'no_write',
  },
  [ERROR_CODES.SCOPE_DENIED]: {
    title: '产物超出当前会话范围',
    detail: '指针不在当前会话允许的范围内',
    kind: 'no_write',
  },
  [ERROR_CODES.RENDER_BUDGET_EXCEEDED]: {
    title: '产物渲染超出预算',
    detail: '产物内容超出单次渲染预算，已放弃渲染',
    kind: 'new_rev',
  },
  [ERROR_CODES.RENDER_FAILED]: {
    title: '产物渲染失败',
    detail: '产物内容渲染失败，已放弃渲染',
    kind: 'new_rev',
  },
  [ERROR_CODES.MALFORMED_FENCE]: {
    title: '指针格式异常',
    detail: '指针围栏内容不合法，无法定位产物',
    kind: 'rewrite_pointer',
  },
  unknown_type: {
    title: '产物类型未登记',
    detail: '文件扩展名不在支持列表内',
    kind: 'new_rev',
  },
});

/** 历史小写原因别名，统一归一到 ERROR_CODES。 */
const LEGACY_REASON_ALIASES = Object.freeze({
  unreadable: ERROR_CODES.UNREADABLE,
});

const DEFAULT_REASON = Object.freeze({ title: '产物无法打开', detail: '原因未知', kind: 'unknown' });

const KNOWN_FAILURE_CODES = new Set([...Object.values(ERROR_CODES), 'unknown_type']);

/**
 * 把宿主 / 历史值归一成已知错误码；认不出来返回 null（调用方必须走不诱导覆写的兜底分支）。
 *
 * @param {unknown} code
 * @returns {string | null}
 */
export function normalizeFailureCode(code) {
  if (typeof code !== 'string') return null;
  const trimmed = code.trim();
  if (!trimmed) return null;
  if (Object.prototype.hasOwnProperty.call(LEGACY_REASON_ALIASES, trimmed)) {
    return LEGACY_REASON_ALIASES[trimmed];
  }
  const lower = trimmed.toLowerCase();
  if (Object.prototype.hasOwnProperty.call(LEGACY_REASON_ALIASES, lower)) {
    return LEGACY_REASON_ALIASES[lower];
  }
  const upper = trimmed.toUpperCase();
  if (KNOWN_FAILURE_CODES.has(upper)) return upper;
  if (KNOWN_FAILURE_CODES.has(lower)) return lower;
  return null;
}

function resolveReasonSpec(reason) {
  const normalized = normalizeFailureCode(reason);
  if (normalized && Object.prototype.hasOwnProperty.call(REASON_SPECS, normalized)) {
    return { code: normalized, spec: REASON_SPECS[normalized] };
  }
  return { code: normalized, spec: DEFAULT_REASON };
}

/** 下一个可用 rev 的文本；无法安全推导时返回 null（此时绝不输出任何具体路径）。 */
function nextRevText(rev) {
  if (!isValidRev(rev)) return null;
  const value = typeof rev === 'number' ? rev : Number(rev);
  if (!Number.isInteger(value) || value < 1 || value >= MAX_REV) return null;
  return String(value + 1);
}

function buildFixPrompt({ spec, idText, revText, nextRev, idValid, revValid }) {
  const head = `指针 id=${idText} rev=${revText} 指向的产物文件现在打不开（${spec.detail}）。`;

  if (spec.kind === 'write_missing') {
    const target = idValid && revValid
      ? `请把产物写到项目内 ${ARTIFACTS_REL_DIR}/${idText}.r${revText}.<ext>，${EXT_HINT}`
      : `请把产物写到项目内 ${ARTIFACTS_REL_DIR}/ 目录下，文件名形如 <id>.r<rev>.<ext>，${EXT_HINT}`;
    return [head, target, ...POINTER_TAIL_LINES].join('\n');
  }

  if (spec.kind === 'new_rev') {
    // id 或 rev 不可安全推导时绝不拼出任何具体文件名（占位符不得进路径）。
    const target = idValid && nextRev
      ? `请把修正后的产物写成新版本 ${ARTIFACTS_REL_DIR}/${idText}.r${nextRev}.<ext>，${EXT_HINT}`
      : '请把修正后的产物写成一个新版本（rev 取一个尚未使用的新编号），不要复用旧 rev。';
    return [
      head,
      '该 rev 的文件已经存在，禁止覆写旧 rev：请保留旧文件原样不动。',
      target,
      ...POINTER_TAIL_LINES,
    ].join('\n');
  }

  if (spec.kind === 'no_write') {
    return [
      head,
      '当前环境不能安全读取该产物，插件不会自动重试，也不会改动任何已有文件。',
      '请先让该产物回到当前会话可访问的检出目录，或在当前会话重新生成一个新版本并输出新指针。',
      ...POINTER_TAIL_LINES,
    ].join('\n');
  }

  if (spec.kind === 'rewrite_pointer') {
    return [head, '请重新输出一个合法的指针围栏，围栏内只写 v、id、rev 三行。', ...POINTER_TAIL_LINES].join('\n');
  }

  return [
    head,
    '原因未登记，插件不会自动重试，也不会改动任何已有文件。',
    '请把产物写成一个新版本（rev 取一个尚未使用的新编号）并输出新指针，不要复用旧 rev。',
    ...POINTER_TAIL_LINES,
  ].join('\n');
}

/**
 * 缺文件/打不开时的紧凑错误卡。只给文案，不自动重试，不含任何与界面呈现相关的字眼。
 *
 * @param {{ id?: string, rev?: number|string, reason?: string }} [input]
 * @returns {{ title: string, summary: string, fixPrompt: string }}
 */
export function formatMissingFileErrorCard({ id, rev, reason } = {}) {
  const idValid = isValidArtifactId(id);
  const revValid = isValidRev(rev);
  const idText = idValid ? id : '(未知 id)';
  const revText = revValid ? String(typeof rev === 'number' ? rev : Number(rev)) : '(未知 rev)';
  const { spec } = resolveReasonSpec(reason);
  return {
    title: spec.title,
    summary: `指针 id=${idText} rev=${revText}：${spec.detail}。插件不会自动重试，请把下面的提示复制给 AI 修正。`,
    fixPrompt: buildFixPrompt({
      spec,
      idText,
      revText,
      nextRev: nextRevText(rev),
      idValid,
      revValid,
    }),
  };
}

/**
 * 失败降级矩阵：六类可见降级（坏指针 / 缺文件 / 超限 / 哈希漂移 / 跨 checkout 拒绝 / 渲染失败）。
 * 文案只描述发生了什么、插件没有做什么，不含任何界面呈现相关的字眼。
 */
export const DEGRADATION_MATRIX = Object.freeze({
  bad_pointer: Object.freeze({
    codes: Object.freeze([ERROR_CODES.MALFORMED_FENCE]),
    line: '指针格式异常：围栏内容不合法，无法定位产物；原回复正文保持不变。',
  }),
  missing_file: Object.freeze({
    codes: Object.freeze([ERROR_CODES.MISSING_FILE]),
    line: `产物文件缺失：项目内 ${ARTIFACTS_REL_DIR}/ 下找不到对应文件；原回复正文保持不变。`,
  }),
  too_large: Object.freeze({
    codes: Object.freeze([ERROR_CODES.FILE_TOO_LARGE]),
    line: '产物文件超过 2 MiB 上限：不读取、不覆写；原回复正文保持不变。',
  }),
  hash_drift: Object.freeze({
    codes: Object.freeze([ERROR_CODES.HASH_MISMATCH]),
    line: '产物内容与登记哈希不一致：文件已被外部修改，不读取、不覆写；原回复正文保持不变。',
  }),
  cross_checkout_denied: Object.freeze({
    codes: Object.freeze([ERROR_CODES.CHECKOUT_MISMATCH]),
    line: '产物属于另一个检出目录：当前会话不读取、不覆写；原回复正文保持不变。',
  }),
  render_failed: Object.freeze({
    codes: Object.freeze([ERROR_CODES.RENDER_FAILED, ERROR_CODES.RENDER_BUDGET_EXCEEDED]),
    line: '产物渲染失败：不展示产物内容；原回复正文保持不变。',
  }),
});

const DEGRADATION_CATEGORY_BY_CODE = (() => {
  const map = new Map();
  for (const [category, entry] of Object.entries(DEGRADATION_MATRIX)) {
    for (const code of entry.codes) map.set(code, category);
  }
  return map;
})();

const DEFAULT_DEGRADATION_LINE = '产物暂时无法打开：插件不读取、不覆写任何已有文件；原回复正文保持不变。';

/** 诊断用：把自由文本压成安全短串，绝不进入任何面向 AI 的提示。 */
function sanitizeDetailText(detail) {
  if (typeof detail !== 'string') return null;
  const cleaned = detail.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  return cleaned ? cleaned.slice(0, 120) : null;
}

/**
 * 统一的失败降级出口：一次给出可见的一行降级说明与安全的纠错提示。
 *
 * @param {{ code?: string, id?: string, rev?: number|string, detail?: string }} [input]
 * @returns {{ code: string|null, category: string, line: string, title: string, summary: string, fixPrompt: string, overwritable: boolean, nextRev: number|null, detail: string|null }}
 */
export function formatFailureDegradation({ code, id, rev, detail } = {}) {
  const normalized = normalizeFailureCode(code);
  const card = formatMissingFileErrorCard({ id, rev, reason: normalized });
  const category = (normalized && DEGRADATION_CATEGORY_BY_CODE.get(normalized)) || 'other';
  const nextRev = nextRevText(rev);
  return {
    code: normalized,
    category,
    line: DEGRADATION_MATRIX[category]?.line || DEFAULT_DEGRADATION_LINE,
    title: card.title,
    summary: card.summary,
    fixPrompt: card.fixPrompt,
    overwritable: normalized === ERROR_CODES.MISSING_FILE,
    nextRev: nextRev === null ? null : Number(nextRev),
    detail: sanitizeDetailText(detail),
  };
}