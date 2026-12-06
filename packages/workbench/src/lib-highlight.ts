/**
 * Rule-based code colouring for reply code blocks and the Files preview pane.
 * Single-pass and lossless: every character of the input appears verbatim in
 * order, and anything unrecognised stays plain text.
 */

export type TokenKind =
  | 'plain'
  | 'com'
  | 'str'
  | 'num'
  | 'kw'
  | 'lit'
  | 'type'
  | 'fn'
  | 'prop'
  | 'tag'
  | 'add'
  | 'del'
  | 'meta';
export type Token = { k: TokenKind; v: string };

type Lang = {
  line?: string[];
  block?: [string, string][];
  quotes: string[];
  keywords: Set<string>;
  literals?: Set<string>;
  builtins?: Set<string>;
  fnKeywords?: Set<string>;
  /** Identifier characters, e.g. "$" for shells. */
  ident?: RegExp;
  jsx?: boolean;
};

const words = (list: string) => new Set(list.split(/\s+/).filter(Boolean));
const C_LITERALS = words('true false null nullptr NULL nil undefined NaN Infinity');
const TS_BUILTINS = words('string number boolean void never unknown any object symbol bigint');
const CSS_VALUES = words(
  'none auto inherit initial unset revert flex inline-flex grid inline-grid block inline-block inline contents table flow-root center start end flex-start flex-end space-between space-around space-evenly stretch baseline normal bold italic oblique underline line-through transparent currentColor currentcolor srgb oklch hsl rgb rgba solid dashed dotted double hidden visible scroll clip nowrap wrap pre pre-wrap break-word anywhere ellipsis relative absolute fixed sticky static pointer default text move grab grabbing col-resize row-resize zoom-in zoom-out both forwards backwards infinite linear ease ease-in ease-out ease-in-out tabular-nums lining-nums subgrid contain thin border-box content-box padding-box left right top bottom',
);

const LANGS: Record<string, Lang> = {
  python: {
    line: ['#'],
    quotes: ['"""', "'''", '"', "'"],
    keywords: words(
      'and as assert async await break class continue def del elif else except finally for from global if import in is lambda nonlocal not or pass raise return try while with yield match case self cls',
    ),
    literals: words('True False None'),
    builtins: words('str int float bool bytes list dict set tuple object Any Optional Union'),
    fnKeywords: words('def'),
  },
  js: {
    line: ['//'],
    block: [['/*', '*/']],
    quotes: ['"', "'", '`'],
    keywords: words(
      'async await break case catch class const continue debugger default delete do else export extends finally for from function get if import in instanceof let new of return set static super switch this throw try typeof var void while with yield interface type enum implements private protected public readonly abstract declare namespace keyof as satisfies',
    ),
    literals: C_LITERALS,
    builtins: TS_BUILTINS,
    fnKeywords: words('function'),
    jsx: true,
  },
  json: {
    quotes: ['"'],
    keywords: new Set(),
    literals: words('true false null'),
  },
  shell: {
    line: ['#'],
    quotes: ['"', "'"],
    keywords: words(
      'if then else elif fi for while do done case esac in function return export local set unset echo cd source exit sudo npm npx node git python pip',
    ),
    literals: words('true false'),
    ident: /[\w$-]/,
  },
  powershell: {
    line: ['#'],
    block: [['<#', '#>']],
    quotes: ['"', "'"],
    keywords: words(
      'if else elseif foreach for while do switch function param return try catch finally throw begin process end in',
    ),
    literals: words('$true $false $null'),
    fnKeywords: words('function'),
    ident: /[\w$-]/,
  },
  c: {
    line: ['//'],
    block: [['/*', '*/']],
    quotes: ['"', "'"],
    keywords: words(
      'auto break case catch char class const constexpr continue default delete do double else enum extern final float for fn func go goto if impl import include int let long loop match mod move mut namespace new package private protected public return self short signed sizeof static struct super switch template this throw trait try type typedef union unsigned use using var virtual void volatile where while bool string defer chan map range select interface override async await',
    ),
    literals: C_LITERALS,
    fnKeywords: words('fn func'),
  },
  sql: {
    line: ['--'],
    block: [['/*', '*/']],
    quotes: ["'", '"'],
    keywords: words(
      'select from where and or not insert into values update set delete create table index view drop alter add primary key foreign references join left right inner outer on group by order having limit offset as distinct union all case when then else end is in like between exists begin commit rollback SELECT FROM WHERE AND OR NOT INSERT INTO VALUES UPDATE SET DELETE CREATE TABLE INDEX VIEW DROP ALTER ADD PRIMARY KEY FOREIGN REFERENCES JOIN LEFT RIGHT INNER OUTER ON GROUP BY ORDER HAVING LIMIT OFFSET AS DISTINCT UNION ALL CASE WHEN THEN ELSE END IS IN LIKE BETWEEN EXISTS BEGIN COMMIT ROLLBACK',
    ),
    literals: words('null true false NULL TRUE FALSE'),
  },
  yaml: {
    line: ['#'],
    quotes: ['"', "'"],
    keywords: new Set(),
    literals: words('true false null yes no on off ~'),
  },
};

const ALIASES: Record<string, string> = {
  py: 'python',
  python3: 'python',
  javascript: 'js',
  jsx: 'js',
  ts: 'js',
  typescript: 'js',
  tsx: 'js',
  mjs: 'js',
  cjs: 'js',
  jsonc: 'json',
  json5: 'json',
  bash: 'shell',
  sh: 'shell',
  zsh: 'shell',
  shell: 'shell',
  console: 'shell',
  ps1: 'powershell',
  pwsh: 'powershell',
  cpp: 'c',
  'c++': 'c',
  cc: 'c',
  h: 'c',
  hpp: 'c',
  cs: 'c',
  csharp: 'c',
  java: 'c',
  kotlin: 'c',
  kt: 'c',
  go: 'c',
  golang: 'c',
  rust: 'c',
  rs: 'c',
  swift: 'c',
  css: 'css',
  scss: 'css',
  less: 'css',
  yml: 'yaml',
  toml: 'yaml',
  ini: 'yaml',
};

export function languageOf(lang: string) {
  const key = lang.toLowerCase();
  if (key === 'diff' || key === 'patch') return 'diff';
  if (['html', 'xml', 'svg', 'vue'].includes(key)) return 'markup';
  if (key === 'css' || key === 'scss' || key === 'less') return 'css';
  return ALIASES[key] ?? (LANGS[key] ? key : null);
}

function push(out: Token[], k: TokenKind, v: string) {
  if (!v) return;
  const last = out[out.length - 1];
  if (last && last.k === k) last.v += v;
  else out.push({ k, v });
}

function isPascalType(word: string) {
  return /^[A-Z][A-Za-z0-9]*[a-z][A-Za-z0-9]*$/.test(word);
}

function diff(code: string): Token[] {
  const out: Token[] = [];
  code.split('\n').forEach((line, index) => {
    if (index) push(out, 'plain', '\n');
    const k: TokenKind =
      line.startsWith('+') && !line.startsWith('+++')
        ? 'add'
        : line.startsWith('-') && !line.startsWith('---')
          ? 'del'
          : line.startsWith('@@') || line.startsWith('diff ') || /^(\+\+\+|---) /.test(line)
            ? 'meta'
            : 'plain';
    push(out, k, line);
  });
  return out;
}

function markup(code: string, initialState = 0): Token[] {
  const out: Token[] = [];
  let startOffset = 0;
  if (initialState === 1) {
    const end = code.indexOf('-->', 0);
    const stop = end < 0 ? code.length : end + 3;
    push(out, 'com', code.slice(0, stop));
    if (stop >= code.length) return out;
    startOffset = stop;
  }
  const rest = startOffset > 0 ? code.slice(startOffset) : code;
  const pattern =
    /(<!--[\s\S]*?(?:-->|$))|(<\/?)([A-Za-z][\w:-]*)|("[^"]*"|'[^']*')|(\s+)([A-Za-z_:][\w:.-]*)(?=\s*=)|(\/?>)/g;
  let last = 0;
  for (const match of rest.matchAll(pattern)) {
    push(out, 'plain', rest.slice(last, match.index));
    if (match[1]) push(out, 'com', match[1]);
    else if (match[2] && match[3]) {
      push(out, 'plain', match[2]);
      push(out, 'tag', match[3]);
    } else if (match[4]) push(out, 'str', match[4]);
    else if (match[5] && match[6]) {
      push(out, 'plain', match[5]);
      push(out, 'prop', match[6]);
    } else if (match[7]) push(out, 'plain', match[7]);
    last = match.index! + match[0].length;
  }
  push(out, 'plain', rest.slice(last));
  return out;
}

const NUMBER = /(?:0[xob][\da-f_]+|\d[\d_]*(?:\.\d+)?(?:e[+-]?\d+)?)[a-z%]*/iy;
const CSS_NUMBER = /-?(?:\d+(?:\.\d+)?|\.\d+)(?:[a-z]+|%)?/iy;
const CSS_HEX = /#[\da-f]{3,8}\b/iy;

function looksLikeCssDeclaration(code: string, colonIndex: number): boolean {
  // Distinguish `color: red;` (declaration) from `.a:hover {` (pseudo-class selector).
  let k = colonIndex + 1;
  while (k < code.length && (code[k] === ' ' || code[k] === '\t')) k++;
  if (code[k] === ':') return false;
  for (let p = colonIndex + 1; p < code.length; p++) {
    const ch = code[p];
    if (ch === ';' || ch === '}' || ch === '\n') return true;
    if (ch === '{') return false;
  }
  return true;
}

function highlightCss(code: string, initialState = 0): Token[] {
  const out: Token[] = [];
  let i = 0;
  let braceDepth = initialState >>> 1;
  let inValue = false;
  let inAttr = false;

  if ((initialState & 1) === 1) {
    const end = code.indexOf('*/', 0);
    const stop = end < 0 ? code.length : end + 2;
    push(out, 'com', code.slice(0, stop));
    i = stop;
  }

  while (i < code.length) {
    if (code.startsWith('/*', i)) {
      const end = code.indexOf('*/', i + 2);
      const stop = end < 0 ? code.length : end + 2;
      push(out, 'com', code.slice(i, stop));
      i = stop;
      continue;
    }
    if (code.startsWith('//', i)) {
      const end = code.indexOf('\n', i);
      const stop = end < 0 ? code.length : end;
      push(out, 'com', code.slice(i, stop));
      i = stop;
      continue;
    }
    const ch = code[i];
    if (ch === '"' || ch === "'") {
      let j = i + 1;
      while (j < code.length && code[j] !== ch) {
        if (code[j] === '\\') j++;
        else if (code[j] === '\n') break;
        j++;
      }
      const stop = Math.min(code.length, code[j] === ch ? j + 1 : j);
      push(out, 'str', code.slice(i, stop));
      i = stop;
      continue;
    }
    if (ch === '{') {
      braceDepth++;
      inValue = false;
      push(out, 'plain', ch);
      i++;
      continue;
    }
    if (ch === '}') {
      braceDepth = Math.max(0, braceDepth - 1);
      inValue = false;
      push(out, 'plain', ch);
      i++;
      continue;
    }
    if (ch === ';') {
      inValue = false;
      push(out, 'plain', ch);
      i++;
      continue;
    }
    if (ch === '[') {
      inAttr = true;
      push(out, 'plain', ch);
      i++;
      continue;
    }
    if (ch === ']') {
      inAttr = false;
      push(out, 'plain', ch);
      i++;
      continue;
    }
    if (ch === '@' && /[A-Za-z-]/.test(code[i + 1] ?? '')) {
      let j = i + 1;
      while (j < code.length && /[\w-]/.test(code[j])) j++;
      push(out, 'kw', code.slice(i, j));
      i = j;
      continue;
    }
    if (code.startsWith('!important', i) && !/[\w-]/.test(code[i + 10] ?? '')) {
      push(out, 'kw', '!important');
      i += 10;
      continue;
    }
    if (inValue && ch === '#') {
      CSS_HEX.lastIndex = i;
      const hex = CSS_HEX.exec(code);
      if (hex) {
        push(out, 'num', hex[0]);
        i += hex[0].length;
        continue;
      }
    }
    if (
      inValue &&
      ((ch >= '0' && ch <= '9') ||
        (ch === '.' && code[i + 1] >= '0' && code[i + 1] <= '9') ||
        (ch === '-' &&
          ((code[i + 1] >= '0' && code[i + 1] <= '9') ||
            (code[i + 1] === '.' && code[i + 2] >= '0' && code[i + 2] <= '9')) &&
          !/[\w)-]/.test(code[i - 1] ?? '')))
    ) {
      CSS_NUMBER.lastIndex = i;
      const num = CSS_NUMBER.exec(code);
      if (num && !/[\w-]/.test(code[i - 1] ?? '')) {
        push(out, 'num', num[0]);
        i += num[0].length;
        continue;
      }
    }
    if (ch === '-' && code[i + 1] === '-' && /[\w-]/.test(code[i + 2] ?? '')) {
      let j = i + 2;
      while (j < code.length && /[\w-]/.test(code[j])) j++;
      let after = j;
      while (code[after] === ' ' || code[after] === '\t') after++;
      const isDecl = !inValue && braceDepth > 0 && code[after] === ':' && looksLikeCssDeclaration(code, after);
      push(out, isDecl ? 'prop' : 'type', code.slice(i, j));
      if (isDecl) inValue = true;
      i = j;
      continue;
    }
    if (!inValue && !inAttr && ch === ':' && /[A-Za-z:-]/.test(code[i + 1] ?? '')) {
      let j = i + 1;
      if (code[j] === ':') j++;
      while (j < code.length && /[\w-]/.test(code[j])) j++;
      push(out, 'kw', code.slice(i, j));
      i = j;
      continue;
    }
    if (!inValue && !inAttr && (ch === '.' || ch === '#') && /[A-Za-z_-]/.test(code[i + 1] ?? '')) {
      let j = i + 1;
      while (j < code.length && /[\w-]/.test(code[j])) j++;
      push(out, 'type', code.slice(i, j));
      i = j;
      continue;
    }
    if (/[A-Za-z_-]/.test(ch)) {
      let j = i;
      while (j < code.length && /[\w-]/.test(code[j])) j++;
      const word = code.slice(i, j);
      if (inAttr) {
        push(out, 'prop', word);
      } else if (inValue) {
        if (code[j] === '(') push(out, 'fn', word);
        else if (CSS_VALUES.has(word)) push(out, 'lit', word);
        else push(out, 'plain', word);
      } else {
        let after = j;
        while (code[after] === ' ' || code[after] === '\t') after++;
        if (braceDepth > 0 && code[after] === ':' && looksLikeCssDeclaration(code, after)) {
          push(out, 'prop', word);
          inValue = true;
        } else {
          push(out, 'type', word);
        }
      }
      i = j;
      continue;
    }
    if (ch === ':' && braceDepth > 0 && !inValue && looksLikeCssDeclaration(code, i)) {
      inValue = true;
    }
    push(out, 'plain', ch);
    i++;
  }
  return out;
}

const JSX_BEFORE_CHAR = new Set(['', '(', '[', '{', ',', ';', '=', ':', '?', '&', '|', '!', '>']);
const JSX_BEFORE_WORD = new Set(['return', 'case', 'yield', 'await', 'default', 'else', 'of', 'in']);

interface MultiLineState {
  kind: 'com' | 'str';
  close: string;
}

const MULTI_LINE_STATES = new Map<string, MultiLineState[]>();

function multiLineStatesFor(name: string, spec: Lang): MultiLineState[] {
  const cached = MULTI_LINE_STATES.get(name);
  if (cached) return cached;
  const list: MultiLineState[] = [];
  if (spec.block) {
    for (const [, close] of spec.block) list.push({ kind: 'com', close });
  }
  for (const quote of spec.quotes) {
    if (quote.length > 1 || quote === '`') list.push({ kind: 'str', close: quote });
  }
  MULTI_LINE_STATES.set(name, list);
  return list;
}

export function highlight(code: string, lang: string, initialState = 0): Token[] {
  const name = languageOf(lang);
  if (!name) return [{ k: 'plain', v: code }];
  if (name === 'diff') return diff(code);
  if (name === 'markup') return markup(code, initialState);
  if (name === 'css') return highlightCss(code, initialState);
  const spec = LANGS[name];
  const ident = spec.ident ?? /[\w$]/;
  const out: Token[] = [];
  let i = 0;
  let prevSig = '';
  let prevWord = '';
  // Track JSX tag state and nested `{...}` expressions inside JSX attributes.
  const jsxStack: Array<{ braceDepth: number }> = [];
  let braceDepth = 0;

  if (initialState > 0) {
    const mlStates = multiLineStatesFor(name, spec);
    const active = mlStates[initialState - 1];
    if (active) {
      if (active.kind === 'com') {
        const end = code.indexOf(active.close, 0);
        const stop = end < 0 ? code.length : end + active.close.length;
        push(out, 'com', code.slice(0, stop));
        i = stop;
      } else {
        let j = 0;
        while (j < code.length && !code.startsWith(active.close, j)) {
          if (code[j] === '\\') j++;
          j++;
        }
        const stop = Math.min(
          code.length,
          code.startsWith(active.close, j) ? j + active.close.length : j,
        );
        push(out, 'str', code.slice(0, stop));
        prevSig = active.close[0];
        prevWord = '';
        i = stop;
      }
    }
  }

  while (i < code.length) {
    // Match at an index rather than slicing: replies can carry very large code blocks.
    const line = spec.line?.find((start) => code.startsWith(start, i));
    if (line && !(name === 'shell' && /[\w$]/.test(code[i - 1] ?? ''))) {
      const end = code.indexOf('\n', i);
      const stop = end < 0 ? code.length : end;
      push(out, 'com', code.slice(i, stop));
      i = stop;
      continue;
    }
    const block = spec.block?.find(([start]) => code.startsWith(start, i));
    if (block) {
      const end = code.indexOf(block[1], i + block[0].length);
      const stop = end < 0 ? code.length : end + block[1].length;
      push(out, 'com', code.slice(i, stop));
      i = stop;
      continue;
    }
    const quote = spec.quotes.find((q) => code.startsWith(q, i));
    if (quote) {
      let j = i + quote.length;
      while (j < code.length && !code.startsWith(quote, j)) {
        if (code[j] === '\\') j++;
        else if (code[j] === '\n' && quote.length === 1 && quote !== '`') break;
        j++;
      }
      const stop = Math.min(code.length, code.startsWith(quote, j) ? j + quote.length : j);
      let kind: TokenKind = 'str';
      if (name === 'json') {
        let after = stop;
        while (code[after] === ' ' || code[after] === '\t') after++;
        if (code[after] === ':') kind = 'prop';
      }
      push(out, kind, code.slice(i, stop));
      prevSig = quote[0];
      prevWord = '';
      i = stop;
      continue;
    }

    const inJsxTag = jsxStack.length > 0 && jsxStack[jsxStack.length - 1].braceDepth === braceDepth;

    // JSX opening & closing tags in JS/TS/JSX/TSX
    if (spec.jsx && code[i] === '<') {
      if (code[i + 1] === '/' && /[A-Za-z]/.test(code[i + 2] ?? '')) {
        let j = i + 2;
        while (j < code.length && /[\w.-]/.test(code[j])) j++;
        push(out, 'plain', '</');
        push(out, 'tag', code.slice(i + 2, j));
        prevSig = '>';
        prevWord = '';
        i = j;
        continue;
      }
      if (
        /[A-Za-z]/.test(code[i + 1] ?? '') &&
        (JSX_BEFORE_CHAR.has(prevSig) || JSX_BEFORE_WORD.has(prevWord))
      ) {
        let j = i + 1;
        while (j < code.length && /[\w.-]/.test(code[j])) j++;
        const nextCh = code[j] ?? '';
        if (nextCh === '>' || nextCh === '/' || nextCh === ' ' || nextCh === '\t' || nextCh === '\n' || nextCh === '\r') {
          push(out, 'plain', '<');
          push(out, 'tag', code.slice(i + 1, j));
          jsxStack.push({ braceDepth });
          prevSig = '<';
          prevWord = '';
          i = j;
          continue;
        }
      }
    }

    if (inJsxTag && code[i] === '>') {
      jsxStack.pop();
      push(out, 'plain', '>');
      prevSig = '>';
      prevWord = '';
      i++;
      continue;
    }

    NUMBER.lastIndex = i;
    const number = NUMBER.exec(code);
    if (number && !ident.test(code[i - 1] ?? '')) {
      push(out, 'num', number[0]);
      prevSig = '0';
      prevWord = '';
      i += number[0].length;
      continue;
    }

    if (ident.test(code[i])) {
      let j = i;
      while (j < code.length && ident.test(code[j])) j++;
      const word = code.slice(i, j);
      let after = j;
      while (code[after] === ' ' || code[after] === '\t') after++;
      const lineStart = code.lastIndexOf('\n', i - 1) + 1;
      let kind: TokenKind = 'plain';

      if (name === 'yaml' && code[after] === ':' && /^\s*(- )?$/.test(code.slice(lineStart, i))) {
        kind = 'prop';
      } else if (inJsxTag && code[after] === '=') {
        kind = 'prop';
      } else if (spec.literals?.has(word)) {
        kind = 'lit';
      } else if (spec.keywords.has(word)) {
        kind = 'kw';
      } else if (spec.builtins?.has(word)) {
        kind = 'type';
      } else if (spec.fnKeywords?.has(prevWord)) {
        kind = 'fn';
      } else if (
        name === 'js' &&
        code[after] === ':' &&
        code[after + 1] !== ':' &&
        prevWord !== 'case' &&
        (prevSig === '{' || prevSig === ',' || prevSig === ';' || prevSig === '(' || /^\s*$/.test(code.slice(lineStart, i)))
      ) {
        kind = 'prop';
      } else if (isPascalType(word)) {
        kind = 'type';
      } else if (code[after] === '(' && name !== 'shell' && name !== 'yaml' && name !== 'json') {
        kind = 'fn';
      }

      push(out, kind, word);
      prevSig = 'a';
      prevWord = word;
      i = j;
      continue;
    }

    const ch = code[i];
    if (ch === '{') braceDepth++;
    else if (ch === '}') braceDepth = Math.max(0, braceDepth - 1);
    push(out, 'plain', ch);
    if (ch !== ' ' && ch !== '\t' && ch !== '\r' && ch !== '\n') {
      prevSig = ch;
      prevWord = '';
    }
    i++;
  }
  return out;
}

/** Single-line tokenize cap aligned with Shiki / CCD to keep minified bundles instant. */
export const HIGHLIGHT_MAX_LINE_LENGTH = 2000;

/** Total byte/char cap for single-pass highlighting of inline chat code blocks (CCD Jd = 204800). */
export const HIGHLIGHT_BLOCK_MAX_CHARS = 204_800;

/** Split a flat token stream into per-line token arrays without losing empty lines. */
export function splitTokenLines(tokens: readonly Token[]): Token[][] {
  const lines: Token[][] = [[]];
  for (const token of tokens) {
    if (!token.v.includes('\n')) {
      if (token.v) lines[lines.length - 1].push(token);
      continue;
    }
    const parts = token.v.split('\n');
    for (let index = 0; index < parts.length; index++) {
      if (index > 0) lines.push([]);
      if (parts[index]) lines[lines.length - 1].push({ k: token.k, v: parts[index] });
    }
  }
  return lines;
}

/**
 * Precompute the exact multi-line lexical state (block comment, Python triple-quoted string,
 * JS template literal, CSS comment/brace depth, HTML comment) entering each line.
 * Runs in one lightweight linear pass so virtualized scrolling never inverts delimiter parity.
 */
export function buildHighlightLineStates(
  rawLines: readonly string[],
  lang: string,
  limit = rawLines.length,
): Uint32Array | null {
  const count = Math.max(0, Math.min(limit, rawLines.length));
  if (count === 0) return null;
  const name = languageOf(lang);
  if (!name || name === 'diff') return null;

  if (name === 'markup') {
    const states = new Uint32Array(count);
    let inComment = 0;
    for (let lineIdx = 0; lineIdx < count; lineIdx++) {
      states[lineIdx] = inComment;
      const line = rawLines[lineIdx];
      if (line.length > HIGHLIGHT_MAX_LINE_LENGTH) continue;
      let i = 0;
      while (i < line.length) {
        if (inComment) {
          const end = line.indexOf('-->', i);
          if (end < 0) break;
          inComment = 0;
          i = end + 3;
        } else {
          const start = line.indexOf('<!--', i);
          if (start < 0) break;
          inComment = 1;
          i = start + 4;
        }
      }
    }
    return states;
  }

  if (name === 'css') {
    const states = new Uint32Array(count);
    let inComment = 0;
    let braceDepth = 0;
    for (let lineIdx = 0; lineIdx < count; lineIdx++) {
      states[lineIdx] = ((braceDepth & 0x3fffffff) << 1) | inComment;
      const line = rawLines[lineIdx];
      if (line.length > HIGHLIGHT_MAX_LINE_LENGTH) continue;
      let i = 0;
      while (i < line.length) {
        if (inComment) {
          const end = line.indexOf('*/', i);
          if (end < 0) break;
          inComment = 0;
          i = end + 2;
          continue;
        }
        if (line.startsWith('/*', i)) {
          inComment = 1;
          i += 2;
          continue;
        }
        if (line.startsWith('//', i)) break;
        const ch = line[i];
        if (ch === '"' || ch === "'") {
          let j = i + 1;
          while (j < line.length && line[j] !== ch) {
            if (line[j] === '\\') j++;
            j++;
          }
          i = Math.min(line.length, line[j] === ch ? j + 1 : j);
          continue;
        }
        if (ch === '{') braceDepth++;
        else if (ch === '}') braceDepth = Math.max(0, braceDepth - 1);
        i++;
      }
    }
    return states;
  }

  const spec = LANGS[name];
  const mlStates = multiLineStatesFor(name, spec);
  if (mlStates.length === 0) return null;

  const blockEntries: Array<[string, string, number]> = [];
  const quoteStateIds = new Map<string, number>();
  let nextId = 1;
  if (spec.block) {
    for (const [open, close] of spec.block) {
      blockEntries.push([open, close, nextId++]);
    }
  }
  for (const quote of spec.quotes) {
    if (quote.length > 1 || quote === '`') {
      quoteStateIds.set(quote, nextId++);
    }
  }

  const states = new Uint32Array(count);
  let state = 0;
  for (let lineIdx = 0; lineIdx < count; lineIdx++) {
    states[lineIdx] = state;
    const line = rawLines[lineIdx];
    if (line.length > HIGHLIGHT_MAX_LINE_LENGTH) continue;
    let i = 0;
    while (i < line.length) {
      if (state > 0) {
        const active = mlStates[state - 1];
        if (active.kind === 'com') {
          const end = line.indexOf(active.close, i);
          if (end < 0) break;
          state = 0;
          i = end + active.close.length;
          continue;
        }
        while (i < line.length) {
          if (line.startsWith(active.close, i)) {
            state = 0;
            i += active.close.length;
            break;
          }
          if (line[i] === '\\') {
            i += 2;
            continue;
          }
          i++;
        }
        continue;
      }

      const lineComment = spec.line?.find((start) => line.startsWith(start, i));
      if (lineComment && !(name === 'shell' && /[\w$]/.test(line[i - 1] ?? ''))) break;

      const block = blockEntries.find(([open]) => line.startsWith(open, i));
      if (block) {
        state = block[2];
        i += block[0].length;
        continue;
      }

      const quote = spec.quotes.find((q) => line.startsWith(q, i));
      if (quote) {
        const mlId = quoteStateIds.get(quote);
        if (mlId !== undefined) {
          state = mlId;
          i += quote.length;
          continue;
        }
        let j = i + quote.length;
        while (j < line.length && !line.startsWith(quote, j)) {
          if (line[j] === '\\') j++;
          j++;
        }
        i = Math.min(line.length, line.startsWith(quote, j) ? j + quote.length : j);
        continue;
      }

      i++;
    }
  }
  return states;
}

/**
 * Highlight a contiguous window `[start, end)` of lines using exact per-line lexical state
 * so multi-line docstrings, template literals, and block comments never invert while scrolling.
 * Lines longer than `HIGHLIGHT_MAX_LINE_LENGTH` stay plain so minified lines never stall.
 */
export function highlightLinesWindow(
  rawLines: readonly string[],
  start: number,
  end: number,
  lang: string,
  lineStatesOrLookback?: Uint32Array | null | number,
): Token[][] {
  const safeStart = Math.max(0, Math.min(start, rawLines.length));
  const safeEnd = Math.max(safeStart, Math.min(end, rawLines.length));
  if (safeStart === safeEnd) return [];

  if (!languageOf(lang)) {
    const plain: Token[][] = [];
    for (let i = safeStart; i < safeEnd; i++) {
      const line = rawLines[i];
      plain.push(line ? [{ k: 'plain', v: line }] : []);
    }
    return plain;
  }

  const states =
    lineStatesOrLookback instanceof Uint32Array
      ? lineStatesOrLookback
      : lineStatesOrLookback === null
        ? null
        : buildHighlightLineStates(rawLines, lang, safeEnd);

  const out: Token[][] = [];
  let cursor = safeStart;
  while (cursor < safeEnd) {
    if (rawLines[cursor].length > HIGHLIGHT_MAX_LINE_LENGTH) {
      const line = rawLines[cursor];
      out.push(line ? [{ k: 'plain', v: line }] : []);
      cursor++;
      continue;
    }
    const runStart = cursor;
    while (cursor < safeEnd && rawLines[cursor].length <= HIGHLIGHT_MAX_LINE_LENGTH) cursor++;
    const initState = states && runStart < states.length ? states[runStart] : 0;
    const tokenized = splitTokenLines(
      highlight(rawLines.slice(runStart, cursor).join('\n'), lang, initState),
    );
    for (let index = runStart; index < cursor; index++) {
      out.push(tokenized[index - runStart] ?? []);
    }
  }
  return out;
}

/**
 * Lossless highlighting for inline chat code blocks: falls back to plain text when
 * the block exceeds CCD's 200 KiB threshold or contains an ultra-long minified line.
 */
export function highlightSafe(code: string, lang: string): Token[] {
  if (!code || code.length > HIGHLIGHT_BLOCK_MAX_CHARS || !languageOf(lang)) {
    return code ? [{ k: 'plain', v: code }] : [];
  }
  // Quick scan for any single minified line above HIGHLIGHT_MAX_LINE_LENGTH.
  let lineStart = 0;
  while (lineStart < code.length) {
    const nl = code.indexOf('\n', lineStart);
    const lineEnd = nl < 0 ? code.length : nl;
    if (lineEnd - lineStart > HIGHLIGHT_MAX_LINE_LENGTH) {
      const rawLines = code.split('\n');
      const perLine = highlightLinesWindow(rawLines, 0, rawLines.length, lang, 0);
      const flat: Token[] = [];
      for (let i = 0; i < perLine.length; i++) {
        if (i > 0) push(flat, 'plain', '\n');
        for (const token of perLine[i]) push(flat, token.k, token.v);
      }
      return flat;
    }
    lineStart = lineEnd + 1;
  }
  return highlight(code, lang);
}
