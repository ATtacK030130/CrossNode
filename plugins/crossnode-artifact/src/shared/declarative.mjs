/**
 * CrossNode Artifact Plugin (M3a / L1) — Declarative Interactive Artifact Schema & Safe Evaluator.
 *
 * Strictly limited to `calculator` and `param-chart` (NO dashboard/kanban filters).
 * Security guarantees:
 * - Pure JSON schema allowlist (rejects unknown keys, Chart.js/ECharts/raw HTML pass-through,
 *   prototype-pollution keys, excessive nesting depth, and >128 KiB payloads).
 * - Zero eval / zero Function / zero dynamic property access / zero regex DoS.
 * - Safe recursive-descent expression compiler with strict length, AST depth, AST node,
 *   runtime op budget, and acyclic DAG topological sort.
 * - Strips control characters & Unicode BiDi overrides from every display string.
 */

import {
  DECLARATIVE_CHART_TYPES,
  DECLARATIVE_KINDS,
  DECLARATIVE_SCHEMA_ID,
  ERROR_CODES,
  LIMITS,
} from './contracts.mjs';
import { sanitizePlainDisplayText } from './metadata.mjs';

const SAFE_IDENT_RE = /^[a-zA-Z_][a-zA-Z0-9_]{0,31}$/;
const RESERVED_IDENT_WORDS = new Set([
  'true', 'false', 'null', 'undefined', 'NaN', 'Infinity',
  'window', 'document', 'globalThis', 'process', 'eval', 'Function',
  'constructor', 'prototype', '__proto__', 'this', 'new', 'return',
]);

const FORBIDDEN_PROTO_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const RAW_PROTO_KEY_RE = /"(?:__proto__|constructor|prototype)"\s*:/;

const ALLOWED_TOP_KEYS = new Set([
  'schema', 'kind', 'title', 'summary', 'subtitle',
  'controls', 'presets', 'formulas', 'metrics',
  'notice', 'breakdown', 'table', 'chart', 'images',
]);

const ALLOWED_RANGE_CONTROL_KEYS = new Set(['id', 'label', 'type', 'min', 'max', 'step', 'default', 'unit']);
const ALLOWED_SELECT_CONTROL_KEYS = new Set(['id', 'label', 'type', 'options', 'default', 'unit']);
const ALLOWED_CONTROL_TYPES = new Set(['slider', 'number', 'select']);
const ALLOWED_OPTION_KEYS = new Set(['label', 'value']);
const ALLOWED_PRESET_KEYS = new Set(['label', 'values']);
const ALLOWED_FORMULA_KEYS = new Set(['id', 'expr']);
const ALLOWED_METRIC_KEYS = new Set(['label', 'expr', 'unit', 'format', 'decimals', 'emphasis']);
const ALLOWED_FORMATS = new Set(['number', 'integer', 'percent', 'currency', 'duration_ms', 'ratio']);
const ALLOWED_EMPHASIS = new Set(['primary', 'neutral', 'warn', 'good']);
const ALLOWED_NOTICE_KEYS = new Set(['when', 'text', 'tone']);
const ALLOWED_NOTICE_TONES = new Set(['info', 'warn']);
const ALLOWED_BREAKDOWN_KEYS = new Set(['title', 'items']);
const ALLOWED_BREAKDOWN_ITEM_KEYS = new Set(['label', 'expr', 'tone']);
const ALLOWED_TONES = new Set(['a', 'b', 'c', 'd']);
const ALLOWED_TABLE_KEYS = new Set(['title', 'sweepControl', 'values', 'includeCurrent', 'columns']);
const ALLOWED_TABLE_COL_KEYS = new Set(['label', 'expr', 'format', 'unit', 'decimals']);
const ALLOWED_CHART_KEYS = new Set(['type', 'title', 'x', 'yLabel', 'yUnit', 'yFormat', 'series', 'markerControl']);
const ALLOWED_CHART_X_KEYS = new Set(['param', 'label', 'min', 'max', 'steps', 'unit']);
const ALLOWED_CHART_SERIES_KEYS = new Set(['name', 'expr', 'tone']);

const SAFE_MATH_FNS = Object.freeze({
  min: { minArgs: 1, maxArgs: 8, fn: (...a) => Math.min(...a) },
  max: { minArgs: 1, maxArgs: 8, fn: (...a) => Math.max(...a) },
  abs: { minArgs: 1, maxArgs: 1, fn: (x) => Math.abs(x) },
  round: { minArgs: 1, maxArgs: 1, fn: (x) => Math.round(x) },
  floor: { minArgs: 1, maxArgs: 1, fn: (x) => Math.floor(x) },
  ceil: { minArgs: 1, maxArgs: 1, fn: (x) => Math.ceil(x) },
  sqrt: { minArgs: 1, maxArgs: 1, fn: (x) => (x < 0 ? Number.NaN : Math.sqrt(x)) },
  log: { minArgs: 1, maxArgs: 1, fn: (x) => (x <= 0 ? Number.NaN : Math.log(x)) },
  log10: { minArgs: 1, maxArgs: 1, fn: (x) => (x <= 0 ? Number.NaN : Math.log10(x)) },
  exp: { minArgs: 1, maxArgs: 1, fn: (x) => (x > 300 ? Number.NaN : Math.exp(x)) },
  pow: {
    minArgs: 2,
    maxArgs: 2,
    fn: (base, exp) => (Math.abs(exp) > 100 ? Number.NaN : Math.pow(base, exp)),
  },
  clamp: {
    minArgs: 3,
    maxArgs: 3,
    fn: (v, lo, hi) => (lo <= hi ? Math.min(hi, Math.max(lo, v)) : Number.NaN),
  },
  if: {
    minArgs: 3,
    maxArgs: 3,
    fn: (cond, tVal, fVal) => (cond ? tVal : fVal),
  },
});

const UTF8_ENCODER = typeof TextEncoder === 'function' ? new TextEncoder() : null;

function utf8ByteLength(str) {
  if (typeof str !== 'string') return 0;
  if (UTF8_ENCODER) return UTF8_ENCODER.encode(str).byteLength;
  if (typeof Buffer !== 'undefined' && typeof Buffer.byteLength === 'function') {
    return Buffer.byteLength(str, 'utf8');
  }
  return str.length * 3;
}

function safeLabelValue(v) {
  if (typeof v === 'string') return sanitizePlainDisplayText(v, 48);
  if (typeof v === 'number' || typeof v === 'boolean' || v === null || v === undefined) return String(v);
  return Array.isArray(v) ? '[array]' : `[${typeof v}]`;
}

function isPlainObject(v) {
  return Boolean(v && typeof v === 'object' && !Array.isArray(v));
}

function isFiniteNum(v) {
  return typeof v === 'number' && Number.isFinite(v);
}

function checkUnknownKeys(obj, allowSet, pathLabel, errors) {
  for (const key of Object.getOwnPropertyNames(obj)) {
    if (FORBIDDEN_PROTO_KEYS.has(key)) {
      errors.push(`${pathLabel} 包含禁止的原型键 "${key}"`);
    } else if (!allowSet.has(key)) {
      errors.push(`${pathLabel} 包含未允许的字段 "${key}"（已拒绝透传任意配置/富文本/看板字段）`);
    }
  }
}

function checkJsonSafety(value, depth, errors) {
  if (depth > LIMITS.DECLARATIVE_MAX_JSON_DEPTH) {
    errors.push(`JSON 嵌套深度超过上限（>${LIMITS.DECLARATIVE_MAX_JSON_DEPTH}）`);
    return;
  }
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      checkJsonSafety(value[i], depth + 1, errors);
      if (errors.length >= 16) return;
    }
    return;
  }
  if (isPlainObject(value)) {
    for (const key of Object.getOwnPropertyNames(value)) {
      if (FORBIDDEN_PROTO_KEYS.has(key)) {
        errors.push(`检测到禁止的原型污染键 "${key}"`);
        return;
      }
      checkJsonSafety(value[key], depth + 1, errors);
      if (errors.length >= 16) return;
    }
  }
}

function isValidIdent(name) {
  return typeof name === 'string' && SAFE_IDENT_RE.test(name) && !RESERVED_IDENT_WORDS.has(name);
}

function tokenizeExpression(expr) {
  if (typeof expr !== 'string') {
    throw new Error('表达式必须为字符串');
  }
  const src = expr.trim();
  if (!src) throw new Error('表达式不能为空');
  if (src.length > LIMITS.DECLARATIVE_MAX_EXPR_LENGTH) {
    throw new Error(`表达式超过最大长度 ${LIMITS.DECLARATIVE_MAX_EXPR_LENGTH} 字符`);
  }

  const tokens = [];
  let i = 0;
  while (i < src.length) {
    const ch = src[i];
    if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r') {
      i += 1;
      continue;
    }
    // Number literal (integer or decimal)
    if (ch >= '0' && ch <= '9') {
      const start = i;
      let dots = 0;
      while (i < src.length && ((src[i] >= '0' && src[i] <= '9') || src[i] === '.')) {
        if (src[i] === '.') {
          dots += 1;
          if (dots > 1) throw new Error(`非法数字字面量（位置 ${start}）`);
        }
        i += 1;
      }
      const raw = src.slice(start, i);
      const num = Number(raw);
      if (!Number.isFinite(num)) throw new Error(`非法数值 "${raw}"`);
      tokens.push({ kind: 'num', value: num });
      continue;
    }
    // Identifier
    if ((ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z') || ch === '_') {
      const start = i;
      while (
        i < src.length &&
        ((src[i] >= 'a' && src[i] <= 'z') ||
          (src[i] >= 'A' && src[i] <= 'Z') ||
          (src[i] >= '0' && src[i] <= '9') ||
          src[i] === '_')
      ) {
        i += 1;
      }
      const ident = src.slice(start, i);
      if (ident.length > 32) throw new Error(`标识符过长 "${ident.slice(0, 16)}…"`);
      if (FORBIDDEN_PROTO_KEYS.has(ident)) throw new Error(`禁止使用标识符 "${ident}"`);
      tokens.push({ kind: 'ident', value: ident });
      continue;
    }
    // Two-character operators
    const two = src.slice(i, i + 2);
    if (two === '>=' || two === '<=' || two === '==' || two === '!=' || two === '&&' || two === '||') {
      tokens.push({ kind: 'op', value: two });
      i += 2;
      continue;
    }
    // Single-character operators and punctuation
    if ('+-*/%><!?:(),'.includes(ch)) {
      tokens.push({ kind: ch === '(' || ch === ')' || ch === ',' || ch === '?' || ch === ':' ? ch : 'op', value: ch });
      i += 1;
      continue;
    }
    throw new Error(`表达式包含禁止字符 "${ch}"（禁止属性访问/字符串/赋值/脚本语法）`);
  }
  return tokens;
}

function measureAstDepth(node) {
  if (!node || typeof node !== 'object') return 0;
  switch (node.type) {
    case 'num':
    case 'ident':
      return 1;
    case 'unary':
      return 1 + measureAstDepth(node.arg);
    case 'binary':
      return 1 + Math.max(measureAstDepth(node.left), measureAstDepth(node.right));
    case 'ternary':
      return 1 + Math.max(
        measureAstDepth(node.cond),
        measureAstDepth(node.consequent),
        measureAstDepth(node.alternate),
      );
    case 'call': {
      let maxChild = 0;
      for (const a of node.args || []) {
        const d = measureAstDepth(a);
        if (d > maxChild) maxChild = d;
      }
      return 1 + maxChild;
    }
    default:
      return 1;
  }
}

/**
 * Compile a pure numeric/boolean expression into a bounded AST.
 * Returns `{ ast, deps: Set<string>, nodeCount, maxDepth }`.
 */
export function compileSafeExpression(expr) {
  const tokens = tokenizeExpression(expr);
  let pos = 0;
  let nodeCount = 0;
  let parseNesting = 0;
  const MAX_PARSE_NESTING = 96;
  const deps = new Set();

  function track(node) {
    nodeCount += 1;
    if (nodeCount > LIMITS.DECLARATIVE_MAX_AST_NODES) {
      throw new Error(`表达式复杂度超限（AST 节点 > ${LIMITS.DECLARATIVE_MAX_AST_NODES}）`);
    }
    return node;
  }

  function enterNesting() {
    parseNesting += 1;
    if (parseNesting > MAX_PARSE_NESTING) {
      throw new Error(`表达式嵌套深度超限（> ${LIMITS.DECLARATIVE_MAX_AST_DEPTH}）`);
    }
  }

  function exitNesting() {
    parseNesting -= 1;
  }

  function peek() {
    return tokens[pos] || null;
  }

  function consume() {
    return tokens[pos++] || null;
  }

  function parseTernary() {
    const cond = parseOr();
    if (peek()?.kind === '?') {
      consume();
      enterNesting();
      try {
        const consequent = parseTernary();
        if (consume()?.kind !== ':') throw new Error('三目表达式缺少 ":"');
        const alternate = parseTernary();
        return track({ type: 'ternary', cond, consequent, alternate });
      } finally {
        exitNesting();
      }
    }
    return cond;
  }

  function parseOr() {
    let left = parseAnd();
    while (peek()?.kind === 'op' && peek().value === '||') {
      consume();
      const right = parseAnd();
      left = track({ type: 'binary', op: '||', left, right });
    }
    return left;
  }

  function parseAnd() {
    let left = parseEquality();
    while (peek()?.kind === 'op' && peek().value === '&&') {
      consume();
      const right = parseEquality();
      left = track({ type: 'binary', op: '&&', left, right });
    }
    return left;
  }

  function parseEquality() {
    let left = parseComparison();
    while (peek()?.kind === 'op' && (peek().value === '==' || peek().value === '!=')) {
      const op = consume().value;
      const right = parseComparison();
      left = track({ type: 'binary', op, left, right });
    }
    return left;
  }

  function parseComparison() {
    let left = parseAdditive();
    while (peek()?.kind === 'op' && (peek().value === '>' || peek().value === '>=' || peek().value === '<' || peek().value === '<=')) {
      const op = consume().value;
      const right = parseAdditive();
      left = track({ type: 'binary', op, left, right });
    }
    return left;
  }

  function parseAdditive() {
    let left = parseMultiplicative();
    while (peek()?.kind === 'op' && (peek().value === '+' || peek().value === '-')) {
      const op = consume().value;
      const right = parseMultiplicative();
      left = track({ type: 'binary', op, left, right });
    }
    return left;
  }

  function parseMultiplicative() {
    let left = parseUnary();
    while (peek()?.kind === 'op' && (peek().value === '*' || peek().value === '/' || peek().value === '%')) {
      const op = consume().value;
      const right = parseUnary();
      left = track({ type: 'binary', op, left, right });
    }
    return left;
  }

  function parseUnary() {
    if (peek()?.kind === 'op' && (peek().value === '+' || peek().value === '-' || peek().value === '!')) {
      const op = consume().value;
      enterNesting();
      try {
        const arg = parseUnary();
        return track({ type: 'unary', op, arg });
      } finally {
        exitNesting();
      }
    }
    return parsePrimary();
  }

  function parsePrimary() {
    const tok = peek();
    if (!tok) throw new Error('表达式意外结束');
    if (tok.kind === 'num') {
      consume();
      return track({ type: 'num', value: tok.value });
    }
    if (tok.kind === 'ident') {
      consume();
      if (peek()?.kind === '(') {
        const fnSpec = Object.hasOwn(SAFE_MATH_FNS, tok.value) ? SAFE_MATH_FNS[tok.value] : null;
        if (!fnSpec) throw new Error(`不允许的函数 "${tok.value}"`);
        consume(); // '('
        enterNesting();
        try {
          const args = [];
          if (peek()?.kind !== ')') {
            while (true) {
              args.push(parseTernary());
              if (peek()?.kind === ',') {
                consume();
                continue;
              }
              break;
            }
          }
          if (consume()?.kind !== ')') throw new Error(`函数 "${tok.value}" 缺少右括号`);
          if (args.length < fnSpec.minArgs || args.length > fnSpec.maxArgs) {
            throw new Error(`函数 "${tok.value}" 参数个数不合法（需要 ${fnSpec.minArgs}–${fnSpec.maxArgs} 个）`);
          }
          return track({ type: 'call', name: tok.value, args });
        } finally {
          exitNesting();
        }
      }
      if (RESERVED_IDENT_WORDS.has(tok.value)) {
        throw new Error(`禁止使用保留标识符 "${tok.value}"`);
      }
      deps.add(tok.value);
      return track({ type: 'ident', name: tok.value });
    }
    if (tok.kind === '(') {
      consume();
      enterNesting();
      try {
        const inner = parseTernary();
        if (consume()?.kind !== ')') throw new Error('缺少右括号 ")"');
        return inner;
      } finally {
        exitNesting();
      }
    }
    throw new Error(`意外符号 "${tok.value}"`);
  }

  const ast = parseTernary();
  if (pos < tokens.length) {
    throw new Error(`表达式存在多余内容 "${tokens[pos].value}"`);
  }
  const maxDepth = measureAstDepth(ast);
  if (maxDepth > LIMITS.DECLARATIVE_MAX_AST_DEPTH) {
    throw new Error(`表达式嵌套深度超限（> ${LIMITS.DECLARATIVE_MAX_AST_DEPTH}）`);
  }
  return { ast, deps, nodeCount, maxDepth };
}

function evalAstNode(node, env, budget) {
  budget.ops += 1;
  if (budget.ops > budget.maxOps) {
    budget.exceeded = true;
    return Number.NaN;
  }
  switch (node.type) {
    case 'num':
      return node.value;
    case 'ident': {
      const v = Object.hasOwn(env, node.name) ? env[node.name] : Number.NaN;
      return isFiniteNum(v) ? v : Number.NaN;
    }
    case 'unary': {
      const v = evalAstNode(node.arg, env, budget);
      if (budget.exceeded || !isFiniteNum(v)) return Number.NaN;
      if (node.op === '!') return v === 0 ? 1 : 0;
      return node.op === '-' ? -v : +v;
    }
    case 'ternary': {
      const c = evalAstNode(node.cond, env, budget);
      if (budget.exceeded || !isFiniteNum(c)) return Number.NaN;
      return c !== 0 ? evalAstNode(node.consequent, env, budget) : evalAstNode(node.alternate, env, budget);
    }
    case 'binary': {
      if (node.op === '&&') {
        const l = evalAstNode(node.left, env, budget);
        if (budget.exceeded || !isFiniteNum(l)) return Number.NaN;
        if (l === 0) return 0;
        const r = evalAstNode(node.right, env, budget);
        if (budget.exceeded || !isFiniteNum(r)) return Number.NaN;
        return r !== 0 ? 1 : 0;
      }
      if (node.op === '||') {
        const l = evalAstNode(node.left, env, budget);
        if (budget.exceeded || !isFiniteNum(l)) return Number.NaN;
        if (l !== 0) return 1;
        const r = evalAstNode(node.right, env, budget);
        if (budget.exceeded || !isFiniteNum(r)) return Number.NaN;
        return r !== 0 ? 1 : 0;
      }
      const l = evalAstNode(node.left, env, budget);
      const r = evalAstNode(node.right, env, budget);
      if (!isFiniteNum(l) || !isFiniteNum(r)) return Number.NaN;
      switch (node.op) {
        case '+': return l + r;
        case '-': return l - r;
        case '*': return l * r;
        case '/': return r === 0 ? Number.NaN : l / r;
        case '%': return r === 0 ? Number.NaN : l % r;
        case '>': return l > r ? 1 : 0;
        case '>=': return l >= r ? 1 : 0;
        case '<': return l < r ? 1 : 0;
        case '<=': return l <= r ? 1 : 0;
        case '==': return Math.abs(l - r) < 1e-9 ? 1 : 0;
        case '!=': return Math.abs(l - r) >= 1e-9 ? 1 : 0;
        default: return Number.NaN;
      }
    }
    case 'call': {
      const fnSpec = SAFE_MATH_FNS[node.name];
      if (!fnSpec) return Number.NaN;
      if (node.name === 'if') {
        const cond = evalAstNode(node.args[0], env, budget);
        if (budget.exceeded || !isFiniteNum(cond)) return Number.NaN;
        const branch = cond !== 0
          ? evalAstNode(node.args[1], env, budget)
          : evalAstNode(node.args[2], env, budget);
        return isFiniteNum(branch) ? branch : Number.NaN;
      }
      const args = node.args.map((a) => evalAstNode(a, env, budget));
      if (budget.exceeded) return Number.NaN;
      if (args.some((a) => !isFiniteNum(a))) return Number.NaN;
      const res = fnSpec.fn(...args);
      return isFiniteNum(res) ? res : Number.NaN;
    }
    default:
      return Number.NaN;
  }
}

function evalCompiled(compiled, env, budget) {
  const raw = evalAstNode(compiled.ast, env, budget);
  return isFiniteNum(raw) ? raw : null;
}

/**
 * Strictly validate a declarative interactive artifact (`cn-artifact-interactive/v1`).
 */
export function validateDeclarativeSpec(rawInput) {
  const errors = [];
  const warnings = [];
  let parsed = null;

  if (typeof rawInput === 'string') {
    const byteLen = utf8ByteLength(rawInput);
    if (byteLen > LIMITS.MAX_DECLARATIVE_BYTES) {
      return {
        ok: false,
        code: ERROR_CODES.DECLARATIVE_SCHEMA_INVALID,
        errors: [`声明式产物大小（${byteLen} 字节）超过上限 ${LIMITS.MAX_DECLARATIVE_BYTES} 字节`],
        reason: '声明式产物超过大小安全上限，已降级显示源码',
      };
    }
    if (RAW_PROTO_KEY_RE.test(rawInput)) {
      return {
        ok: false,
        code: ERROR_CODES.DECLARATIVE_SCHEMA_INVALID,
        errors: ['JSON 包含禁止的原型污染键（__proto__ / constructor / prototype）'],
        reason: '声明式产物未通过安全校验（检测到原型污染键），已降级显示源码',
      };
    }
    try {
      parsed = JSON.parse(rawInput);
    } catch (err) {
      return {
        ok: false,
        code: ERROR_CODES.DECLARATIVE_SCHEMA_INVALID,
        errors: [`JSON 解析失败：${sanitizePlainDisplayText(err?.message || '语法错误', 120)}`],
        reason: '声明式产物 JSON 语法无效，已降级显示源码',
      };
    }
  } else if (isPlainObject(rawInput)) {
    parsed = rawInput;
  } else {
    return {
      ok: false,
      code: ERROR_CODES.DECLARATIVE_SCHEMA_INVALID,
      errors: ['声明式产物必须为合法 JSON 对象'],
      reason: '声明式产物格式不合法，已降级显示源码',
    };
  }

  if (!isPlainObject(parsed)) {
    return {
      ok: false,
      code: ERROR_CODES.DECLARATIVE_SCHEMA_INVALID,
      errors: ['声明式产物顶层必须为 JSON 对象'],
      reason: '声明式产物顶层结构不合法，已降级显示源码',
    };
  }

  checkJsonSafety(parsed, 1, errors);
  if (errors.length > 0) {
    return {
      ok: false,
      code: ERROR_CODES.DECLARATIVE_SCHEMA_INVALID,
      errors,
      reason: errors[0],
    };
  }

  if (typeof rawInput !== 'string') {
    let serialized = '';
    try {
      serialized = JSON.stringify(parsed);
    } catch {
      return {
        ok: false,
        code: ERROR_CODES.DECLARATIVE_SCHEMA_INVALID,
        errors: ['声明式产物对象无法序列化为纯 JSON'],
        reason: '声明式产物包含不可序列化对象，已降级显示源码',
      };
    }
    const byteLen = utf8ByteLength(serialized);
    if (byteLen > LIMITS.MAX_DECLARATIVE_BYTES) {
      return {
        ok: false,
        code: ERROR_CODES.DECLARATIVE_SCHEMA_INVALID,
        errors: [`声明式产物大小（${byteLen} 字节）超过上限 ${LIMITS.MAX_DECLARATIVE_BYTES} 字节`],
        reason: '声明式产物超过大小安全上限，已降级显示源码',
      };
    }
  }

  checkUnknownKeys(parsed, ALLOWED_TOP_KEYS, '顶层', errors);
  if (parsed.images !== undefined && !Array.isArray(parsed.images)) {
    errors.push('images 必须是本地位图路径数组');
  }
  // Keep the slot but never forward a malformed reference to the image service.
  const imagePath = p => typeof p === 'string' && p.length <= 2048 && /\.(?:jpe?g|png|webp|gif)$/i.test(p)
    && !/^(?:[a-z]{2,}:|[\\/]{2})|(?:^|[\\/])\.\.(?:[\\/]|$)|[\0-\x1f]/i.test(p) ? p : '';

  if (parsed.schema !== DECLARATIVE_SCHEMA_ID) {
    errors.push(`schema 必须为 "${DECLARATIVE_SCHEMA_ID}"`);
  }
  if (!DECLARATIVE_KINDS.includes(parsed.kind)) {
    errors.push(`kind 仅支持 ${DECLARATIVE_KINDS.join(' / ')}（首批不支持看板筛选或其他类型）`);
  }

  const title = sanitizePlainDisplayText(parsed.title, 80);
  if (!title) errors.push('title 必须为非空纯文本（≤80 字）');
  const summary = sanitizePlainDisplayText(
    typeof parsed.summary === 'string' ? parsed.summary : (typeof parsed.subtitle === 'string' ? parsed.subtitle : ''),
    180,
  );

  // 1. Controls (1..16)
  const controls = [];
  const controlIds = new Set();
  const controlMap = new Map();
  if (!Array.isArray(parsed.controls) || parsed.controls.length < 1) {
    errors.push('controls 必须至少包含 1 个可调参数控件');
  } else if (parsed.controls.length > LIMITS.DECLARATIVE_MAX_CONTROLS) {
    errors.push(`controls 数量超过上限（最多 ${LIMITS.DECLARATIVE_MAX_CONTROLS} 个）`);
  } else {
    for (let i = 0; i < parsed.controls.length; i++) {
      const c = parsed.controls[i];
      const labelPrefix = `controls[${i}]`;
      if (!isPlainObject(c)) {
        errors.push(`${labelPrefix} 必须为对象`);
        continue;
      }
      if (!ALLOWED_CONTROL_TYPES.has(c.type)) {
        errors.push(`${labelPrefix}.type 仅支持 slider / number / select`);
        continue;
      }
      checkUnknownKeys(
        c,
        c.type === 'select' ? ALLOWED_SELECT_CONTROL_KEYS : ALLOWED_RANGE_CONTROL_KEYS,
        labelPrefix,
        errors,
      );
      if (!isValidIdent(c.id)) {
        errors.push(`${labelPrefix}.id "${safeLabelValue(c.id)}" 非法`);
        continue;
      }
      if (controlIds.has(c.id)) {
        errors.push(`${labelPrefix}.id "${c.id}" 重复`);
        continue;
      }
      const cLabel = sanitizePlainDisplayText(c.label, 48);
      if (!cLabel) errors.push(`${labelPrefix}.label 不能为空`);
      const unit = sanitizePlainDisplayText(c.unit || '', 12);
      if (c.type === 'select') {
        if (!Array.isArray(c.options) || c.options.length < 2 || c.options.length > 12) {
          errors.push(`${labelPrefix}.options 须包含 2–12 个选项`);
          continue;
        }
        const cleanOptions = [];
        for (let j = 0; j < c.options.length; j++) {
          const opt = c.options[j];
          if (!isPlainObject(opt)) {
            errors.push(`${labelPrefix}.options[${j}] 必须为对象`);
            continue;
          }
          checkUnknownKeys(opt, ALLOWED_OPTION_KEYS, `${labelPrefix}.options[${j}]`, errors);
          const optLabel = sanitizePlainDisplayText(opt.label, 40);
          if (!optLabel || !isFiniteNum(opt.value)) {
            errors.push(`${labelPrefix}.options[${j}] 需要有效 label 与有限数值 value`);
            continue;
          }
          cleanOptions.push({ label: optLabel, value: opt.value });
        }
        const defVal = isFiniteNum(c.default) ? c.default : cleanOptions[0]?.value;
        if (!cleanOptions.some((o) => o.value === defVal)) {
          errors.push(`${labelPrefix}.default 必须命中 options 中的某个 value`);
          continue;
        }
        const cleanCtrl = { id: c.id, label: cLabel, type: 'select', options: cleanOptions, default: defVal, unit };
        controls.push(cleanCtrl);
        controlIds.add(c.id);
        controlMap.set(c.id, cleanCtrl);
      } else {
        if (!isFiniteNum(c.min) || !isFiniteNum(c.max) || !(c.min < c.max) || !Number.isFinite(c.max - c.min)) {
          errors.push(`${labelPrefix} 需要有限数值且 min < max（跨度不可溢出）`);
          continue;
        }
        const step = c.step === undefined ? (c.max - c.min) / 100 : c.step;
        if (!isFiniteNum(step) || step <= 0) {
          errors.push(`${labelPrefix}.step 必须为正有限数值`);
          continue;
        }
        if (!isFiniteNum(c.default) || c.default < c.min || c.default > c.max) {
          errors.push(`${labelPrefix}.default 必须在 [min, max] 范围内`);
          continue;
        }
        const cleanCtrl = {
          id: c.id,
          label: cLabel,
          type: c.type,
          min: c.min,
          max: c.max,
          step,
          default: c.default,
          unit,
        };
        controls.push(cleanCtrl);
        controlIds.add(c.id);
        controlMap.set(c.id, cleanCtrl);
      }
    }
  }

  // 2. Presets (optional, 0..8)
  const presets = [];
  if (parsed.presets !== undefined) {
    if (!Array.isArray(parsed.presets) || parsed.presets.length > LIMITS.DECLARATIVE_MAX_PRESETS) {
      errors.push(`presets 必须为数组且不超过 ${LIMITS.DECLARATIVE_MAX_PRESETS} 项`);
    } else {
      for (let i = 0; i < parsed.presets.length; i++) {
        const p = parsed.presets[i];
        const lp = `presets[${i}]`;
        if (!isPlainObject(p)) {
          errors.push(`${lp} 必须为对象`);
          continue;
        }
        checkUnknownKeys(p, ALLOWED_PRESET_KEYS, lp, errors);
        const pLabel = sanitizePlainDisplayText(p.label, 32);
        if (!pLabel || !isPlainObject(p.values)) {
          errors.push(`${lp} 需要有效 label 与 values 对象`);
          continue;
        }
        const cleanValues = {};
        for (const [k, v] of Object.entries(p.values)) {
          if (!controlMap.has(k) || !isFiniteNum(v)) {
            errors.push(`${lp}.values.${k} 必须引用已定义控件且为有限数值`);
          } else {
            cleanValues[k] = v;
          }
        }
        presets.push({ label: pLabel, values: cleanValues });
      }
    }
  }

  // 3. Formulas (optional, 0..24) + strict acyclic DAG topological sort
  const rawFormulas = [];
  const formulaIds = new Set();
  if (parsed.formulas !== undefined) {
    if (!Array.isArray(parsed.formulas) || parsed.formulas.length > LIMITS.DECLARATIVE_MAX_FORMULAS) {
      errors.push(`formulas 必须为数组且不超过 ${LIMITS.DECLARATIVE_MAX_FORMULAS} 项`);
    } else {
      for (let i = 0; i < parsed.formulas.length; i++) {
        const f = parsed.formulas[i];
        const lp = `formulas[${i}]`;
        if (!isPlainObject(f)) {
          errors.push(`${lp} 必须为对象`);
          continue;
        }
        checkUnknownKeys(f, ALLOWED_FORMULA_KEYS, lp, errors);
        if (!isValidIdent(f.id)) {
          errors.push(`${lp}.id "${safeLabelValue(f.id)}" 非法`);
          continue;
        }
        if (controlIds.has(f.id) || formulaIds.has(f.id)) {
          errors.push(`${lp}.id "${f.id}" 与已有控件或公式重名`);
          continue;
        }
        try {
          const compiled = compileSafeExpression(f.expr);
          rawFormulas.push({ id: f.id, expr: f.expr.trim(), compiled });
          formulaIds.add(f.id);
        } catch (err) {
          errors.push(`${lp}.expr 不合法：${err.message}`);
        }
      }
    }
  }

  // Topological sort for formulas (reject cycles and unknown symbols)
  const knownSymbols = new Set([...controlIds, ...formulaIds]);
  const sortedFormulas = [];
  if (rawFormulas.length > 0) {
    const indegree = new Map();
    const adj = new Map();
    const byId = new Map();
    for (const f of rawFormulas) {
      byId.set(f.id, f);
      indegree.set(f.id, 0);
      adj.set(f.id, []);
    }
    for (const f of rawFormulas) {
      for (const dep of f.compiled.deps) {
        if (!knownSymbols.has(dep)) {
          errors.push(`公式 "${f.id}" 引用了未定义变量 "${dep}"`);
        } else if (formulaIds.has(dep)) {
          if (dep === f.id) {
            errors.push(`公式 "${f.id}" 存在自循环依赖`);
          } else {
            adj.get(dep).push(f.id);
            indegree.set(f.id, (indegree.get(f.id) || 0) + 1);
          }
        }
      }
    }
    const queue = [];
    for (const [id, deg] of indegree.entries()) {
      if (deg === 0) queue.push(id);
    }
    while (queue.length > 0) {
      const id = queue.shift();
      sortedFormulas.push(byId.get(id));
      for (const next of adj.get(id) || []) {
        const nd = indegree.get(next) - 1;
        indegree.set(next, nd);
        if (nd === 0) queue.push(next);
      }
    }
    if (sortedFormulas.length !== rawFormulas.length) {
      errors.push('formulas 存在循环依赖（已拒绝）');
    }
  }

  function validateExprField(expr, pathLabel, extraSymbols = null) {
    try {
      const compiled = compileSafeExpression(expr);
      for (const dep of compiled.deps) {
        if (!knownSymbols.has(dep) && !(extraSymbols && extraSymbols.has(dep))) {
          errors.push(`${pathLabel} 引用了未定义变量 "${dep}"`);
        }
      }
      return { expr: expr.trim(), compiled };
    } catch (err) {
      errors.push(`${pathLabel} 不合法：${err.message}`);
      return null;
    }
  }

  // 4. Metrics (optional, 0..12)
  const metrics = [];
  if (parsed.metrics !== undefined) {
    if (!Array.isArray(parsed.metrics) || parsed.metrics.length > LIMITS.DECLARATIVE_MAX_METRICS) {
      errors.push(`metrics 必须为数组且不超过 ${LIMITS.DECLARATIVE_MAX_METRICS} 项`);
    } else {
      for (let i = 0; i < parsed.metrics.length; i++) {
        const m = parsed.metrics[i];
        const lp = `metrics[${i}]`;
        if (!isPlainObject(m)) {
          errors.push(`${lp} 必须为对象`);
          continue;
        }
        checkUnknownKeys(m, ALLOWED_METRIC_KEYS, lp, errors);
        const mLabel = sanitizePlainDisplayText(m.label, 48);
        if (!mLabel) errors.push(`${lp}.label 不能为空`);
        const format = m.format === undefined ? 'number' : m.format;
        if (!ALLOWED_FORMATS.has(format)) errors.push(`${lp}.format 不合法`);
        const emphasis = m.emphasis === undefined ? 'neutral' : m.emphasis;
        if (!ALLOWED_EMPHASIS.has(emphasis)) errors.push(`${lp}.emphasis 不合法`);
        const decimals = m.decimals === undefined ? 2 : m.decimals;
        if (!Number.isInteger(decimals) || decimals < 0 || decimals > 4) {
          errors.push(`${lp}.decimals 必须为 0–4 的整数`);
        }
        const unit = sanitizePlainDisplayText(m.unit || '', 16);
        const exprObj = validateExprField(m.expr, `${lp}.expr`);
        if (exprObj) {
          metrics.push({ label: mLabel, expr: exprObj.expr, format, unit, decimals, emphasis });
        }
      }
    }
  }

  // 5. Notice (optional)
  let notice = null;
  if (parsed.notice !== undefined && parsed.notice !== null) {
    if (!isPlainObject(parsed.notice)) {
      errors.push('notice 必须为对象');
    } else {
      checkUnknownKeys(parsed.notice, ALLOWED_NOTICE_KEYS, 'notice', errors);
      const nText = sanitizePlainDisplayText(parsed.notice.text, 200);
      const tone = parsed.notice.tone === undefined ? 'info' : parsed.notice.tone;
      if (!nText) errors.push('notice.text 不能为空');
      if (!ALLOWED_NOTICE_TONES.has(tone)) errors.push('notice.tone 仅支持 info / warn');
      const whenObj = validateExprField(parsed.notice.when, 'notice.when');
      if (whenObj && nText) {
        notice = { when: whenObj.expr, text: nText, tone };
      }
    }
  }

  // 6. Breakdown bar (optional)
  let breakdown = null;
  if (parsed.breakdown !== undefined && parsed.breakdown !== null) {
    if (!isPlainObject(parsed.breakdown)) {
      errors.push('breakdown 必须为对象');
    } else {
      checkUnknownKeys(parsed.breakdown, ALLOWED_BREAKDOWN_KEYS, 'breakdown', errors);
      const bTitle = sanitizePlainDisplayText(parsed.breakdown.title || '', 60);
      if (!Array.isArray(parsed.breakdown.items) || parsed.breakdown.items.length < 2 || parsed.breakdown.items.length > 4) {
        errors.push('breakdown.items 必须包含 2–4 项');
      } else {
        const items = [];
        for (let i = 0; i < parsed.breakdown.items.length; i++) {
          const it = parsed.breakdown.items[i];
          const lp = `breakdown.items[${i}]`;
          if (!isPlainObject(it)) {
            errors.push(`${lp} 必须为对象`);
            continue;
          }
          checkUnknownKeys(it, ALLOWED_BREAKDOWN_ITEM_KEYS, lp, errors);
          const itLabel = sanitizePlainDisplayText(it.label, 36);
          const tone = it.tone === undefined ? ['a', 'b', 'c', 'd'][i] : it.tone;
          if (!itLabel) errors.push(`${lp}.label 不能为空`);
          if (!ALLOWED_TONES.has(tone)) errors.push(`${lp}.tone 仅支持 a / b / c / d`);
          const exprObj = validateExprField(it.expr, `${lp}.expr`);
          if (exprObj && itLabel) items.push({ label: itLabel, expr: exprObj.expr, tone });
        }
        breakdown = { title: bTitle, items };
      }
    }
  }

  // 7. Sensitivity sweep table (optional)
  let table = null;
  if (parsed.table !== undefined && parsed.table !== null) {
    if (!isPlainObject(parsed.table)) {
      errors.push('table 必须为对象');
    } else {
      checkUnknownKeys(parsed.table, ALLOWED_TABLE_KEYS, 'table', errors);
      const tTitle = sanitizePlainDisplayText(parsed.table.title || '', 60);
      if (!controlMap.has(parsed.table.sweepControl)) {
        errors.push('table.sweepControl 必须引用已定义的控件 id');
      }
      if (
        !Array.isArray(parsed.table.values) ||
        parsed.table.values.length < 2 ||
        parsed.table.values.length > LIMITS.DECLARATIVE_MAX_TABLE_ROWS ||
        !parsed.table.values.every(isFiniteNum)
      ) {
        errors.push(`table.values 必须为 2–${LIMITS.DECLARATIVE_MAX_TABLE_ROWS} 个有限数值`);
      }
      const cols = [];
      if (!Array.isArray(parsed.table.columns) || parsed.table.columns.length < 1 || parsed.table.columns.length > 6) {
        errors.push('table.columns 必须包含 1–6 列');
      } else {
        for (let i = 0; i < parsed.table.columns.length; i++) {
          const col = parsed.table.columns[i];
          const lp = `table.columns[${i}]`;
          if (!isPlainObject(col)) {
            errors.push(`${lp} 必须为对象`);
            continue;
          }
          checkUnknownKeys(col, ALLOWED_TABLE_COL_KEYS, lp, errors);
          const cLabel = sanitizePlainDisplayText(col.label, 32);
          const format = col.format === undefined ? 'number' : col.format;
          const decimals = col.decimals === undefined ? 2 : col.decimals;
          const unit = sanitizePlainDisplayText(col.unit || '', 12);
          if (!cLabel) errors.push(`${lp}.label 不能为空`);
          if (!ALLOWED_FORMATS.has(format)) errors.push(`${lp}.format 不合法`);
          if (!Number.isInteger(decimals) || decimals < 0 || decimals > 4) errors.push(`${lp}.decimals 必须为 0–4 整数`);
          const exprObj = validateExprField(col.expr, `${lp}.expr`);
          if (exprObj && cLabel) cols.push({ label: cLabel, expr: exprObj.expr, format, unit, decimals });
        }
      }
      if (cols.length > 0 && Array.isArray(parsed.table.values)) {
        table = {
          title: tTitle,
          sweepControl: parsed.table.sweepControl,
          values: [...parsed.table.values],
          includeCurrent: parsed.table.includeCurrent !== false,
          columns: cols,
        };
      }
    }
  }

  // 8. Whitelist parameter chart (required for param-chart, optional for calculator)
  let chart = null;
  if (parsed.kind === 'param-chart' && !isPlainObject(parsed.chart)) {
    errors.push('kind="param-chart" 必须提供白名单 chart 定义');
  }
  if (parsed.chart !== undefined && parsed.chart !== null) {
    if (!isPlainObject(parsed.chart)) {
      errors.push('chart 必须为对象');
    } else {
      checkUnknownKeys(parsed.chart, ALLOWED_CHART_KEYS, 'chart', errors);
      if (!DECLARATIVE_CHART_TYPES.includes(parsed.chart.type)) {
        errors.push(`chart.type 仅支持宿主白名单类型：${DECLARATIVE_CHART_TYPES.join(' / ')}`);
      }
      const cTitle = sanitizePlainDisplayText(parsed.chart.title || '', 72);
      const yLabel = sanitizePlainDisplayText(parsed.chart.yLabel || '', 32);
      const yUnit = sanitizePlainDisplayText(parsed.chart.yUnit || '', 12);
      const yFormat = parsed.chart.yFormat === undefined ? 'number' : parsed.chart.yFormat;
      if (!ALLOWED_FORMATS.has(yFormat)) errors.push('chart.yFormat 不合法');

      let xSpec = null;
      const extraChartSyms = new Set();
      if (!isPlainObject(parsed.chart.x)) {
        errors.push('chart.x 必须为对象');
      } else {
        checkUnknownKeys(parsed.chart.x, ALLOWED_CHART_X_KEYS, 'chart.x', errors);
        const xParam = parsed.chart.x.param;
        if (!isValidIdent(xParam)) {
          errors.push('chart.x.param 必须为合法标识符');
        } else {
          extraChartSyms.add(xParam);
        }
        const xLabel = sanitizePlainDisplayText(parsed.chart.x.label || (typeof xParam === 'string' ? xParam : ''), 32);
        const xUnit = sanitizePlainDisplayText(parsed.chart.x.unit || '', 12);
        const min = parsed.chart.x.min;
        const max = parsed.chart.x.max;
        const steps = parsed.chart.x.steps;
        if (!isFiniteNum(min) || !isFiniteNum(max) || !(min < max) || !Number.isFinite(max - min)) {
          errors.push('chart.x 需要有限数值且 min < max（跨度不可溢出）');
        }
        if (!Number.isInteger(steps) || steps < 2 || steps > LIMITS.DECLARATIVE_MAX_SERIES_POINTS) {
          errors.push(`chart.x.steps 必须为 2–${LIMITS.DECLARATIVE_MAX_SERIES_POINTS} 的整数`);
        }
        xSpec = { param: xParam, label: xLabel, min, max, steps, unit: xUnit };
      }

      const markerControl = parsed.chart.markerControl || null;
      if (markerControl !== null && (typeof markerControl !== 'string' || !controlMap.has(markerControl))) {
        errors.push(`chart.markerControl "${safeLabelValue(markerControl)}" 必须引用已定义控件 id`);
      }

      const series = [];
      if (
        !Array.isArray(parsed.chart.series) ||
        parsed.chart.series.length < 1 ||
        parsed.chart.series.length > LIMITS.DECLARATIVE_MAX_SERIES
      ) {
        errors.push(`chart.series 必须包含 1–${LIMITS.DECLARATIVE_MAX_SERIES} 条系列`);
      } else {
        for (let i = 0; i < parsed.chart.series.length; i++) {
          const s = parsed.chart.series[i];
          const lp = `chart.series[${i}]`;
          if (!isPlainObject(s)) {
            errors.push(`${lp} 必须为对象`);
            continue;
          }
          checkUnknownKeys(s, ALLOWED_CHART_SERIES_KEYS, lp, errors);
          const sName = sanitizePlainDisplayText(s.name, 40);
          const tone = s.tone === undefined ? ['a', 'b', 'c', 'd'][i] : s.tone;
          if (!sName) errors.push(`${lp}.name 不能为空`);
          if (!ALLOWED_TONES.has(tone)) errors.push(`${lp}.tone 仅支持 a / b / c / d`);
          const exprObj = validateExprField(s.expr, `${lp}.expr`, extraChartSyms);
          if (exprObj && sName) series.push({ name: sName, expr: exprObj.expr, tone });
        }
      }

      if (xSpec && series.length > 0) {
        chart = {
          type: parsed.chart.type,
          title: cTitle,
          x: xSpec,
          yLabel,
          yUnit,
          yFormat,
          markerControl,
          series,
        };
      }
    }
  }

  if (metrics.length === 0 && !chart && !table) {
    errors.push('至少需要提供 metrics、chart 或 table 之一以呈现计算结果');
  }

  if (errors.length > 0) {
    return {
      ok: false,
      code: ERROR_CODES.DECLARATIVE_SCHEMA_INVALID,
      errors: errors.slice(0, 12),
      reason: `声明式交互 Schema 校验未通过（${errors[0]}），已降级显示源码`,
    };
  }

  const spec = {
    ...(parsed.images ? { images: parsed.images.map(imagePath) } : {}),
    schema: DECLARATIVE_SCHEMA_ID,
    kind: parsed.kind,
    title,
    summary,
    controls,
    presets,
    formulas: sortedFormulas.map((f) => ({ id: f.id, expr: f.expr })),
    metrics,
    notice,
    breakdown,
    table,
    chart,
  };

  return { ok: true, spec, warnings };
}

export function getInitialControlValues(spec) {
  const out = Object.create(null);
  for (const ctrl of spec?.controls || []) {
    out[ctrl.id] = ctrl.default;
  }
  return out;
}

export function clampControlValue(ctrl, rawVal) {
  const num = Number(rawVal);
  if (!Number.isFinite(num)) return ctrl.default;
  if (ctrl.type === 'select') {
    return ctrl.options.some((o) => o.value === num) ? num : ctrl.default;
  }
  return Math.min(ctrl.max, Math.max(ctrl.min, num));
}

export function formatDeclarativeValue(value, { format = 'number', unit = '', decimals = 2 } = {}) {
  if (!isFiniteNum(value)) return '—';
  const d = Number.isInteger(decimals) ? Math.min(4, Math.max(0, decimals)) : 2;
  if (format === 'duration_ms') {
    const abs = Math.abs(value);
    const sign = value < 0 ? '-' : '';
    if (abs >= 3_600_000) return `${sign}${(abs / 3_600_000).toFixed(1)} 小时`;
    if (abs >= 60_000) return `${sign}${(abs / 60_000).toFixed(1)} 分钟`;
    if (abs >= 1_000) return `${sign}${(abs / 1_000).toFixed(2)} 秒`;
    return `${sign}${abs.toFixed(abs >= 100 ? 0 : 1)} ms`;
  }
  if (format === 'percent') {
    return `${value.toFixed(d)}%`;
  }
  if (format === 'ratio') {
    return `${value.toFixed(d)}×`;
  }
  if (format === 'integer') {
    return `${Math.round(value).toLocaleString('zh-CN')}${unit ? ` ${unit}` : ''}`;
  }
  if (format === 'currency') {
    return `${unit || '¥'}${value.toLocaleString('zh-CN', { minimumFractionDigits: d, maximumFractionDigits: d })}`;
  }
  const formatted = Number(value.toFixed(d)).toLocaleString('zh-CN', {
    minimumFractionDigits: d > 0 && Math.abs(value) < 1000 ? d : 0,
    maximumFractionDigits: d,
  });
  return unit ? `${formatted} ${unit}` : formatted;
}

function buildCompiledCache(spec) {
  const formulas = (spec.formulas || []).map((f) => ({ id: f.id, compiled: compileSafeExpression(f.expr) }));
  const metrics = (spec.metrics || []).map((m) => ({ ...m, compiled: compileSafeExpression(m.expr) }));
  const notice = spec.notice ? { ...spec.notice, compiled: compileSafeExpression(spec.notice.when) } : null;
  const breakdown = spec.breakdown
    ? {
        ...spec.breakdown,
        items: spec.breakdown.items.map((it) => ({ ...it, compiled: compileSafeExpression(it.expr) })),
      }
    : null;
  const table = spec.table
    ? {
        ...spec.table,
        columns: spec.table.columns.map((c) => ({ ...c, compiled: compileSafeExpression(c.expr) })),
      }
    : null;
  const chart = spec.chart
    ? {
        ...spec.chart,
        series: spec.chart.series.map((s) => ({ ...s, compiled: compileSafeExpression(s.expr) })),
      }
    : null;
  return { formulas, metrics, notice, breakdown, table, chart };
}

const COMPILED_CACHE = new WeakMap();

function getCompiled(spec) {
  let hit = COMPILED_CACHE.get(spec);
  if (!hit) {
    hit = buildCompiledCache(spec);
    COMPILED_CACHE.set(spec, hit);
  }
  return hit;
}

function evaluateEnvForControls(compiled, baseValues, overrides, totalBudget) {
  const env = Object.assign(Object.create(null), baseValues, overrides || null);
  for (const f of compiled.formulas) {
    const exprBudget = { ops: 0, maxOps: LIMITS.DECLARATIVE_MAX_EVAL_OPS, exceeded: false };
    const val = evalCompiled(f.compiled, env, exprBudget);
    totalBudget.ops += exprBudget.ops;
    env[f.id] = val === null ? Number.NaN : val;
  }
  return env;
}

/**
 * Pure, side-effect-free evaluation of a validated declarative spec for current control values.
 * Never throws; bounded by strict op budgets.
 */
export function evaluateDeclarativeState(spec, rawControlValues = {}) {
  try {
    const compiled = getCompiled(spec);
    const values = Object.create(null);
    for (const ctrl of spec.controls || []) {
      values[ctrl.id] = clampControlValue(
        ctrl,
        Object.hasOwn(rawControlValues || {}, ctrl.id) ? rawControlValues[ctrl.id] : ctrl.default,
      );
    }

    const totalBudget = { ops: 0 };
    const env = evaluateEnvForControls(compiled, values, null, totalBudget);

    const metrics = compiled.metrics.map((m) => {
      const b = { ops: 0, maxOps: LIMITS.DECLARATIVE_MAX_EVAL_OPS, exceeded: false };
      const value = evalCompiled(m.compiled, env, b);
      totalBudget.ops += b.ops;
      return {
        label: m.label,
        value,
        formatted: formatDeclarativeValue(value, m),
        emphasis: m.emphasis,
      };
    });

    let notice = null;
    if (compiled.notice) {
      const b = { ops: 0, maxOps: LIMITS.DECLARATIVE_MAX_EVAL_OPS, exceeded: false };
      const flag = evalCompiled(compiled.notice.compiled, env, b);
      totalBudget.ops += b.ops;
      notice = {
        active: Boolean(flag && flag !== 0),
        text: compiled.notice.text,
        tone: compiled.notice.tone,
      };
    }

    let breakdown = null;
    if (compiled.breakdown) {
      const evaluated = compiled.breakdown.items.map((it) => {
        const b = { ops: 0, maxOps: LIMITS.DECLARATIVE_MAX_EVAL_OPS, exceeded: false };
        const raw = evalCompiled(it.compiled, env, b);
        totalBudget.ops += b.ops;
        const val = isFiniteNum(raw) && raw > 0 ? raw : 0;
        return { label: it.label, value: val, tone: it.tone };
      });
      const sum = evaluated.reduce((acc, it) => acc + it.value, 0);
      breakdown = {
        title: compiled.breakdown.title,
        items: evaluated.map((it) => ({
          ...it,
          pct: sum > 0 ? (it.value / sum) * 100 : 0,
        })),
      };
    }

    let table = null;
    if (compiled.table) {
      const curVal = values[compiled.table.sweepControl];
      const merged = [...compiled.table.values];
      if (compiled.table.includeCurrent && isFiniteNum(curVal)) {
        if (!merged.some((v) => Math.abs(v - curVal) < 1e-9)) {
          merged.push(curVal);
        }
      }
      merged.sort((a, b) => a - b);
      const bounded = merged.slice(0, LIMITS.DECLARATIVE_MAX_TABLE_ROWS);
      const rows = bounded.map((sweepVal) => {
        const rowEnv = evaluateEnvForControls(
          compiled,
          values,
          { [compiled.table.sweepControl]: sweepVal },
          totalBudget,
        );
        const cells = compiled.table.columns.map((col) => {
          const b = { ops: 0, maxOps: LIMITS.DECLARATIVE_MAX_EVAL_OPS, exceeded: false };
          const v = evalCompiled(col.compiled, rowEnv, b);
          totalBudget.ops += b.ops;
          return {
            value: v,
            formatted: formatDeclarativeValue(v, col),
          };
        });
        return {
          sweepValue: sweepVal,
          isCurrent: isFiniteNum(curVal) && Math.abs(sweepVal - curVal) < 1e-9,
          cells,
        };
      });
      table = {
        title: compiled.table.title,
        headers: compiled.table.columns.map((c) => c.label),
        rows,
      };
    }

    let chart = null;
    if (compiled.chart) {
      const { x, series, type, title, yLabel, yUnit, yFormat, markerControl } = compiled.chart;
      const steps = Math.min(x.steps, LIMITS.DECLARATIVE_MAX_SERIES_POINTS);
      const xValues = [];
      const xSpan = x.max - x.min;
      for (let i = 0; i < steps; i++) {
        const ratio = steps === 1 ? 0 : i / (steps - 1);
        xValues.push(Number.isFinite(xSpan) ? x.min + xSpan * ratio : x.min);
      }
      const seriesOut = series.map((s) => ({
        name: s.name,
        tone: s.tone,
        points: [],
      }));

      let minY = Infinity;
      let maxY = -Infinity;
      for (let i = 0; i < xValues.length; i++) {
        const xv = xValues[i];
        const ptEnv = evaluateEnvForControls(compiled, values, { [x.param]: xv }, totalBudget);
        for (let si = 0; si < series.length; si++) {
          const b = { ops: 0, maxOps: LIMITS.DECLARATIVE_MAX_EVAL_OPS, exceeded: false };
          const yv = evalCompiled(series[si].compiled, ptEnv, b);
          totalBudget.ops += b.ops;
          seriesOut[si].points.push({ x: xv, y: yv });
          if (isFiniteNum(yv)) {
            if (yv < minY) minY = yv;
            if (yv > maxY) maxY = yv;
          }
        }
      }
      let yRangeUnplottable = false;
      if (!Number.isFinite(minY) || !Number.isFinite(maxY) || !Number.isFinite(maxY - minY)) {
        yRangeUnplottable = true;
      } else if (minY === maxY) {
        if (minY === 0) {
          minY = 0;
          maxY = 1;
        } else if (minY > 0) {
          minY = 0;
          const padded = maxY * 1.2;
          maxY = Number.isFinite(padded) && padded > maxY ? padded : maxY;
        } else {
          const padded = minY * 1.2;
          minY = Number.isFinite(padded) && padded < minY ? padded : minY;
          maxY = 0;
        }
      } else if (type === 'bar' || type === 'area') {
        minY = Math.min(0, minY);
        maxY = Math.max(0, maxY);
      }
      if (yRangeUnplottable || !Number.isFinite(maxY - minY) || maxY <= minY) {
        for (const s of seriesOut) {
          for (const pt of s.points) pt.y = null;
        }
        minY = 0;
        maxY = 1;
      }

      const markerX = markerControl && isFiniteNum(values[markerControl]) ? values[markerControl] : null;
      chart = {
        type,
        title,
        x,
        yLabel,
        yUnit,
        yFormat,
        minY,
        maxY,
        markerX,
        series: seriesOut,
      };
    }

    return {
      ok: true,
      values: { ...values },
      metrics,
      notice,
      breakdown,
      table,
      chart,
      opsUsed: totalBudget.ops,
    };
  } catch (err) {
    return {
      ok: false,
      error: sanitizePlainDisplayText(err?.message || '计算过程异常', 120),
      values: {},
      metrics: [],
      notice: null,
      breakdown: null,
      table: null,
      chart: null,
      opsUsed: 0,
    };
  }
}
