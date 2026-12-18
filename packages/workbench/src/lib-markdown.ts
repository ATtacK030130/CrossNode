/**
 * Small Markdown parser for assistant replies. It produces a plain syntax tree; rendering
 * turns it into React elements, so no reply text is ever interpreted as HTML.
 *
 * Covers what agents actually emit: ATX headings, paragraphs (single newlines and <br> tags kept
 * as line breaks), fenced code (an unclosed fence while streaming is still code), display and
 * inline LaTeX math ($$...$$, \[...\], $...$, \(...\)), nested bullet / ordered / task lists,
 * block quotes, GFM tables, rules, and inline code, strong, emphasis, strikethrough, links,
 * autolinks, bare URLs and images.
 */

import { fileName, fileRefFromHref, lineSuffix } from "./lib-file-refs.ts";

export type Inline =
  | { t: "text"; v: string }
  | { t: "code"; v: string }
  | { t: "math"; v: string; display: boolean }
  | { t: "strong" | "em" | "del"; c: Inline[] }
  | { t: "link"; href: string; c: Inline[] }
  | { t: "img"; src: string; alt: string }
  | { t: "br" };

export type Align = "left" | "center" | "right" | null;

export type ListItem = { checked: boolean | null; blocks: Block[] };

export type Block =
  | { t: "heading"; level: number; c: Inline[] }
  | { t: "para"; c: Inline[] }
  | { t: "code"; lang: string; text: string; open: boolean }
  | { t: "math"; text: string; open: boolean }
  | {
      t: "list";
      ordered: boolean;
      start: number;
      tight: boolean;
      items: ListItem[];
    }
  | { t: "quote"; blocks: Block[] }
  | { t: "table"; align: Align[]; head: Inline[][]; rows: Inline[][][] }
  | { t: "hr" };

const FENCE = /^ {0,3}(`{3,}|~{3,})[ \t]*([^\s`]*)[^`]*$/;
const MATH_OPEN_DOLLAR = /^ {0,3}\$\$(.*)$/;
const MATH_OPEN_BRACKET = /^ {0,3}\\\[(.*)$/;
const HEADING = /^ {0,3}(#{1,6})(?:[ \t]+(.*?))?(?:[ \t]+#+)?[ \t]*$/;
const RULE = /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/;
const QUOTE = /^ {0,3}> ?(.*)$/;
const ITEM = /^( *)([-*+]|\d{1,9}[.)])(?:[ \t]+(.*)|[ \t]*$)/;
const TABLE_DELIMITER = /^ *\|? *:?-+:? *(?:\| *:?-+:? *)*\|? *$/;

const indentOf = (line: string) => line.length - line.trimStart().length;
const blank = (line: string) => !line.trim();

function findUnescapedToken(text: string, from: number, token: string) {
  for (let j = from; j <= text.length - token.length; j++) {
    if (text.startsWith(token, j)) {
      let backslashes = 0;
      for (let k = j - 1; k >= from && text[k] === "\\"; k--) backslashes++;
      if (backslashes % 2 === 0) return j;
    }
  }
  return -1;
}

function matchInlineMath(
  text: string,
  i: number,
): { v: string; display: boolean; next: number } | null {
  const ch = text[i];
  if (ch === "\\" && (text[i + 1] === "(" || text[i + 1] === "[")) {
    const display = text[i + 1] === "[";
    const close = display ? "\\]" : "\\)";
    const end = findUnescapedToken(text, i + 2, close);
    if (end > i + 2) {
      const v = text.slice(i + 2, end).trim();
      if (v) return { v, display, next: end + 2 };
    }
    return null;
  }
  if (ch === "$") {
    if (text[i + 1] === "$") {
      const end = findUnescapedToken(text, i + 2, "$$");
      if (end > i + 2) {
        const v = text.slice(i + 2, end).trim();
        if (v) return { v, display: true, next: end + 2 };
      }
      return null;
    }
    const prev = text[i - 1] ?? " ";
    const after = text[i + 1] ?? "";
    if (/[A-Za-z0-9$]/.test(prev) || !after || /\s/.test(after)) return null;
    for (let j = i + 1; j < text.length; j++) {
      if (text[j] === "\\") {
        j++;
        continue;
      }
      if (text[j] === "$") {
        const beforeClose = text[j - 1] ?? " ";
        const afterClose = text[j + 1] ?? "";
        if (
          !/\s/.test(beforeClose) &&
          afterClose !== "$" &&
          !/[A-Za-z0-9_]/.test(afterClose)
        ) {
          const v = text.slice(i + 1, j).trim();
          if (v) return { v, display: false, next: j + 1 };
        }
        // Unescaped `$` is never valid inside `$...$`; abort so currency like `$5 ... $x$` won't swallow `$x$`.
        return null;
      }
    }
  }
  return null;
}

function hasClosingMathLine(lines: string[], start: number, closeToken: "$$" | "\\]") {
  for (let k = start; k < lines.length; k++) {
    const idx = findUnescapedToken(lines[k], 0, closeToken);
    if (idx >= 0 && !lines[k].slice(idx + closeToken.length).trim()) return true;
  }
  return false;
}

function matchBlockMath(
  lines: string[],
  i: number,
): { text: string; open: boolean; next: number } | null {
  const line = lines[i];
  const dollar = MATH_OPEN_DOLLAR.exec(line);
  const bracket = dollar ? null : MATH_OPEN_BRACKET.exec(line);
  const match = dollar ?? bracket;
  if (!match) return null;
  const closeToken: "$$" | "\\]" = dollar ? "$$" : "\\]";
  const rest = match[1];
  const sameLineClose = findUnescapedToken(rest, 0, closeToken);
  if (sameLineClose >= 0) {
    if (rest.slice(sameLineClose + closeToken.length).trim()) return null;
    const inner = rest.slice(0, sameLineClose).trim();
    if (!inner) return null;
    return { text: inner, open: false, next: i + 1 };
  }
  if (rest.trim() && !hasClosingMathLine(lines, i + 1, closeToken)) return null;
  const body: string[] = rest.trim() ? [rest.trim()] : [];
  let open = true;
  let j = i + 1;
  while (j < lines.length) {
    const closeIdx = findUnescapedToken(lines[j], 0, closeToken);
    if (closeIdx >= 0 && !lines[j].slice(closeIdx + closeToken.length).trim()) {
      const before = lines[j].slice(0, closeIdx).trimEnd();
      if (before.trim()) body.push(before);
      open = false;
      j++;
      break;
    }
    body.push(lines[j]);
    j++;
  }
  return { text: body.join("\n").trim(), open, next: j };
}

function splitRow(line: string) {
  let row = line.trim();
  if (row.startsWith("|")) row = row.slice(1);
  if (row.endsWith("|") && !row.endsWith("\\|")) row = row.slice(0, -1);
  const cells: string[] = [];
  let cell = "";
  let inCode = false;
  for (let i = 0; i < row.length; i++) {
    const ch = row[i];
    if (!inCode) {
      const math = matchInlineMath(row, i);
      if (math) {
        cell += row.slice(i, math.next);
        i = math.next - 1;
        continue;
      }
    }
    if (ch === "\\" && row[i + 1] === "|") {
      cell += "|";
      i++;
    } else if (ch === "`") {
      inCode = !inCode;
      cell += ch;
    } else if (ch === "|" && !inCode) {
      cells.push(cell.trim());
      cell = "";
    } else cell += ch;
  }
  cells.push(cell.trim());
  return cells;
}

function isTableStart(lines: string[], i: number) {
  return (
    i + 1 < lines.length &&
    lines[i].includes("|") &&
    TABLE_DELIMITER.test(lines[i + 1]) &&
    lines[i + 1].includes("-")
  );
}

/** Lines that end a paragraph (a list only interrupts with "1." or a bullet). */
function startsBlock(lines: string[], i: number) {
  const line = lines[i];
  if (
    FENCE.test(line) ||
    HEADING.test(line) ||
    RULE.test(line) ||
    QUOTE.test(line) ||
    matchBlockMath(lines, i) !== null
  )
    return true;
  const item = ITEM.exec(line);
  if (
    item &&
    item[3] !== undefined &&
    (!/\d/.test(item[2]) || /^1[.)]$/.test(item[2]))
  )
    return true;
  return isTableStart(lines, i);
}

export interface IncrementalMarkdownState {
  source: string;
  lines: string[];
  blocks: Block[];
  ranges: Array<{ start: number; end: number }>;
}

function normalizeLines(source: string): string[] {
  return source
    .replace(/\r\n?/g, "\n")
    .replace(/\t/g, "    ")
    .split("\n");
}

function hasDanglingMathOpener(
  previous: IncrementalMarkdownState,
  stableCount: number,
): boolean {
  for (let b = 0; b < stableCount; b++) {
    const block = previous.blocks[b];
    if (block.t === "code" || block.t === "math") continue;
    const range = previous.ranges[b];
    for (let ln = range.start; ln < range.end; ln++) {
      const line = previous.lines[ln];
      if (MATH_OPEN_DOLLAR.test(line) || MATH_OPEN_BRACKET.test(line)) {
        return true;
      }
    }
  }
  return false;
}

export function parseMarkdown(source: string): Block[] {
  return parseBlocks(normalizeLines(source));
}

export function parseMarkdownIncremental(
  previous: IncrementalMarkdownState | null,
  source: string,
): IncrementalMarkdownState {
  if (previous && previous.source === source) return previous;

  const isAppend = Boolean(previous && source.startsWith(previous.source));
  let lines: string[];
  if (isAppend && previous && !previous.source.endsWith("\r")) {
    const delta = source.slice(previous.source.length);
    const deltaLines = normalizeLines(delta);
    lines = previous.lines.slice();
    lines[lines.length - 1] += deltaLines[0];
    for (let k = 1; k < deltaLines.length; k++) {
      lines.push(deltaLines[k]);
    }
  } else {
    lines = normalizeLines(source);
  }

  if (isAppend && previous && previous.blocks.length >= 2) {
    const immutableLimit = previous.lines.length - 1;
    const delta = source.slice(previous.source.length);
    const maybeClosesMath = delta.includes("$$") || delta.includes("\\]");

    let stableCount = 0;
    let reparseFrom = 0;
    for (let candidate = previous.blocks.length - 1; candidate >= 1; candidate--) {
      const lastStable = previous.blocks[candidate - 1];
      const lastRange = previous.ranges[candidate - 1];
      const nextRange = previous.ranges[candidate];
      const candidateReparseFrom = nextRange.start;

      if (lastRange.end > immutableLimit) continue;
      if ("open" in lastStable && lastStable.open) continue;
      if (lastStable.t === "list") continue;
      if (candidateReparseFrom > immutableLimit) continue;

      const selfTerminating =
        lastStable.t === "code" ||
        lastStable.t === "math" ||
        lastStable.t === "heading" ||
        lastStable.t === "hr";
      if (candidateReparseFrom <= lastRange.end && !selfTerminating) continue;

      if (maybeClosesMath && hasDanglingMathOpener(previous, candidate)) {
        continue;
      }

      stableCount = candidate;
      reparseFrom = candidateReparseFrom;
      break;
    }

    if (stableCount > 0) {
      const tail = parseBlocksWithRanges(lines, reparseFrom);
      return {
        source,
        lines,
        blocks: [...previous.blocks.slice(0, stableCount), ...tail.blocks],
        ranges: [...previous.ranges.slice(0, stableCount), ...tail.ranges],
      };
    }
  }

  const full = parseBlocksWithRanges(lines, 0);
  return {
    source,
    lines,
    blocks: full.blocks,
    ranges: full.ranges,
  };
}

function parseBlocks(lines: string[]): Block[] {
  return parseBlocksWithRanges(lines, 0).blocks;
}

function parseBlocksWithRanges(
  lines: string[],
  startLine = 0,
): { blocks: Block[]; ranges: Array<{ start: number; end: number }> } {
  const blocks: Block[] = [];
  const ranges: Array<{ start: number; end: number }> = [];
  let i = startLine;
  while (i < lines.length) {
    const line = lines[i];
    if (blank(line)) {
      i++;
      continue;
    }
    const blockStart = i;
    const fence = FENCE.exec(line);
    if (fence) {
      const marker = fence[1];
      const indent = indentOf(line);
      const body: string[] = [];
      let open = true;
      i++;
      while (i < lines.length) {
        const close = lines[i].trim();
        if (
          close.length >= marker.length &&
          close[0] === marker[0] &&
          /^(`+|~+)$/.test(close) &&
          indentOf(lines[i]) <= 3
        ) {
          open = false;
          i++;
          break;
        }
        body.push(lines[i].slice(Math.min(indent, indentOf(lines[i]))));
        i++;
      }
      const lang = fence[2].toLowerCase();
      if (lang === "math") {
        blocks.push({
          t: "math",
          text: body.join("\n").trim(),
          open,
        });
      } else {
        blocks.push({
          t: "code",
          lang,
          text: body.join("\n"),
          open,
        });
      }
      ranges.push({ start: blockStart, end: i });
      continue;
    }
    const mathBlock = matchBlockMath(lines, i);
    if (mathBlock) {
      blocks.push({
        t: "math",
        text: mathBlock.text,
        open: mathBlock.open,
      });
      i = mathBlock.next;
      ranges.push({ start: blockStart, end: i });
      continue;
    }
    const heading = HEADING.exec(line);
    if (heading) {
      blocks.push({
        t: "heading",
        level: heading[1].length,
        c: parseInline(heading[2] ?? ""),
      });
      i++;
      ranges.push({ start: blockStart, end: i });
      continue;
    }
    if (RULE.test(line)) {
      blocks.push({ t: "hr" });
      i++;
      ranges.push({ start: blockStart, end: i });
      continue;
    }
    if (QUOTE.test(line)) {
      const inner: string[] = [];
      while (i < lines.length && !blank(lines[i])) {
        const quoted = QUOTE.exec(lines[i]);
        if (quoted) inner.push(quoted[1]);
        else if (startsBlock(lines, i)) break;
        else inner.push(lines[i]);
        i++;
      }
      blocks.push({ t: "quote", blocks: parseBlocks(inner) });
      ranges.push({ start: blockStart, end: i });
      continue;
    }
    if (isTableStart(lines, i)) {
      const head = splitRow(line);
      const align: Align[] = splitRow(lines[i + 1]).map((cell) =>
        cell.startsWith(":") && cell.endsWith(":")
          ? "center"
          : cell.endsWith(":")
            ? "right"
            : cell.startsWith(":")
              ? "left"
              : null,
      );
      i += 2;
      const rows: Inline[][][] = [];
      while (i < lines.length && !blank(lines[i]) && lines[i].includes("|")) {
        const cells = splitRow(lines[i]);
        rows.push(head.map((_, index) => parseInline(cells[index] ?? "")));
        i++;
      }
      blocks.push({
        t: "table",
        align,
        head: head.map((cell) => parseInline(cell)),
        rows,
      });
      ranges.push({ start: blockStart, end: i });
      continue;
    }
    const item = ITEM.exec(line);
    if (item) {
      i = parseList(lines, i, blocks);
      ranges.push({ start: blockStart, end: i });
      continue;
    }
    const para: string[] = [line.trim()];
    i++;
    while (i < lines.length && !blank(lines[i]) && !startsBlock(lines, i)) {
      para.push(lines[i].trim());
      i++;
    }
    blocks.push({ t: "para", c: parseInline(para.join("\n")) });
    ranges.push({ start: blockStart, end: i });
  }
  return { blocks, ranges };
}

function parseList(lines: string[], start: number, out: Block[]) {
  const first = ITEM.exec(lines[start])!;
  const base = first[1].length;
  const ordered = /\d/.test(first[2]);
  const bulletChar = ordered ? first[2].slice(-1) : first[2];
  const items: ListItem[] = [];
  let tight = true;
  let i = start;
  while (i < lines.length) {
    const match = ITEM.exec(lines[i]);
    if (
      !match ||
      match[1].length !== base ||
      /\d/.test(match[2]) !== ordered ||
      (ordered ? match[2].slice(-1) : match[2]) !== bulletChar
    )
      break;
    const contentIndent = base + match[2].length + 1;
    const body: string[] = [match[3] ?? ""];
    i++;
    let sawBlank = false;
    while (i < lines.length) {
      const next = lines[i];
      if (blank(next)) {
        body.push("");
        sawBlank = true;
        i++;
        continue;
      }
      const indent = indentOf(next);
      if (indent > base && indent >= Math.min(contentIndent, base + 2)) {
        if (sawBlank) tight = false;
        body.push(next.slice(Math.min(indent, contentIndent)));
        sawBlank = false;
        i++;
        continue;
      }
      // Lazy continuation of the item's paragraph.
      if (
        !sawBlank &&
        indent <= base &&
        !startsBlock(lines, i) &&
        !ITEM.test(next)
      ) {
        body.push(next.trim());
        i++;
        continue;
      }
      break;
    }
    while (body.length && blank(body[body.length - 1])) body.pop();
    if (
      sawBlank &&
      i < lines.length &&
      ITEM.exec(lines[i])?.[1].length === base
    )
      tight = false;
    let checked: boolean | null = null;
    const task = /^\[([ xX])\][ \t]+/.exec(body[0]);
    if (task) {
      checked = task[1] !== " ";
      body[0] = body[0].slice(task[0].length);
    }
    items.push({ checked, blocks: parseBlocks(body) });
  }
  out.push({
    t: "list",
    ordered,
    start: ordered ? Number.parseInt(first[2], 10) : 1,
    tight,
    items,
  });
  return i;
}

const PUNCTUATION = /[!-/:-@[-`{-~]/;
const WORD = /[\p{L}\p{N}]/u;
const URL_TAIL = /[.,;:!?'")\]]+$/;

function closing(text: string, from: number, marker: string) {
  for (let j = from; j <= text.length - marker.length; j++) {
    if (text[j] === "\\") {
      j++;
      continue;
    }
    if (text[j] === "`") {
      const run = /^`+/.exec(text.slice(j))![0];
      const end = text.indexOf(run, j + run.length);
      if (end > 0) j = end + run.length - 1;
      continue;
    }
    const math = matchInlineMath(text, j);
    if (math) {
      j = math.next - 1;
      continue;
    }
    if (text.startsWith(marker, j) && !/\s/.test(text[j - 1] ?? " ")) {
      if (marker[0] === "_" && WORD.test(text[j + marker.length] ?? ""))
        continue;
      if (marker.length === 1 && text[j + 1] === marker) {
        j++;
        continue;
      }
      return j;
    }
  }
  return -1;
}

/** Find the "]" that closes a "[" at `open`, respecting nesting and escapes. */
function bracketEnd(text: string, open: number) {
  let depth = 0;
  for (let j = open; j < text.length; j++) {
    if (text[j] === "\\") j++;
    else if (text[j] === "[") depth++;
    else if (text[j] === "]" && --depth === 0) return j;
  }
  return -1;
}

/** Parse "(url "title")" right after a link label; returns the url and the end index. */
function destination(text: string, at: number) {
  if (text[at] !== "(") return null;
  let depth = 0;
  for (let j = at; j < text.length; j++) {
    if (text[j] === "\\") j++;
    else if (text[j] === "(") depth++;
    else if (text[j] === ")" && --depth === 0) {
      const inner = text.slice(at + 1, j).trim();
      const url = /^<([^>]*)>|^(\S*)/.exec(inner)!;
      return { url: (url[1] ?? url[2] ?? "").trim(), end: j + 1 };
    }
  }
  return null;
}

const FILE_CITATION = ":codex-file-citation{";

/** Read a complete, single-line directive. Its path and label are literal, not nested Markdown. */
function fileCitation(text: string, at: number): { node: Inline; end: number } | null {
  const attribute =
    /([\w-]+)[ \t]*=[ \t]*("(?:[^"\\\r\n]|\\.)*"|'(?:[^'\\\r\n]|\\.)*'|[^\s"'{}]+)(?=[ \t}])/y;
  let cursor = at + FILE_CITATION.length;
  let path = "";
  while (true) {
    while (text[cursor] === " " || text[cursor] === "\t") cursor++;
    if (text[cursor] === "}") break;
    attribute.lastIndex = cursor;
    const match = attribute.exec(text);
    if (!match) return null;
    if (match[1] === "path") {
      const value = match[2];
      const quote = value[0];
      path = quote === '"' || quote === "'"
        ? value.slice(1, -1).replaceAll("\\" + quote, quote)
        : value;
      // Accept both raw and doubled Windows separators. Preserve a raw UNC prefix.
      if (!/^\\\\[^\\]/.test(path)) path = path.replaceAll("\\\\", "\\");
    }
    cursor = attribute.lastIndex;
  }

  const end = cursor + 1;
  // The shared file-link resolver decodes URLs. Keep literal % and # in filesystem paths.
  const href = /^file:\/\//i.test(path)
    ? path
    : path.replaceAll("%", "%25").replace(/#(?!L\d+(?:-L?\d+)?$)/g, "%23");
  const ref = fileRefFromHref(href);
  if (!ref) return { node: { t: "text", v: text.slice(at, end) }, end };
  const label = fileName(ref.path) + lineSuffix(ref);
  return { node: { t: "link", href, c: [{ t: "text", v: label }] }, end };
}

export function parseInline(text: string): Inline[] {
  const out: Inline[] = [];
  let buffer = "";
  const flush = () => {
    if (buffer) out.push({ t: "text", v: buffer });
    buffer = "";
  };
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    const prev = text[i - 1] ?? " ";
    const math = matchInlineMath(text, i);
    if (math) {
      flush();
      out.push({ t: "math", v: math.v, display: math.display });
      i = math.next;
      continue;
    }
    if (ch === "\\" && PUNCTUATION.test(text[i + 1] ?? "")) {
      buffer += text[i + 1];
      i += 2;
      continue;
    }
    if (ch === "\\" && text[i + 1] === "\n") {
      flush();
      out.push({ t: "br" });
      i += 2;
      continue;
    }
    if (ch === "\n") {
      buffer = buffer.replace(/ +$/, "");
      flush();
      out.push({ t: "br" });
      i++;
      while (text[i] === " ") i++;
      continue;
    }
    if (ch === "`") {
      const run = /^`+/.exec(text.slice(i))![0];
      const end = text.indexOf(run, i + run.length);
      if (end > 0 && text[end + run.length] !== "`") {
        let code = text.slice(i + run.length, end).replace(/\n/g, " ");
        if (/^ .* $/.test(code) && code.trim()) code = code.slice(1, -1);
        flush();
        out.push({ t: "code", v: code });
        i = end + run.length;
        continue;
      }
      buffer += run;
      i += run.length;
      continue;
    }
    if (ch === ":" && text.startsWith(FILE_CITATION, i)) {
      const citation = fileCitation(text, i);
      if (citation) {
        flush();
        out.push(citation.node);
        i = citation.end;
        continue;
      }
    }
    if (ch === "!" && text[i + 1] === "[") {
      const end = bracketEnd(text, i + 1);
      const dest = end > 0 ? destination(text, end + 1) : null;
      if (dest) {
        flush();
        out.push({ t: "img", src: dest.url, alt: text.slice(i + 2, end) });
        i = dest.end;
        continue;
      }
    }
    if (ch === "[") {
      const end = bracketEnd(text, i);
      const dest = end > 0 ? destination(text, end + 1) : null;
      if (dest) {
        flush();
        out.push({
          t: "link",
          href: dest.url,
          c: parseInline(text.slice(i + 1, end)),
        });
        i = dest.end;
        continue;
      }
    }
    if (ch === "<") {
      const br = /^<br\s*\/?>/i.exec(text.slice(i));
      if (br) {
        buffer = buffer.replace(/ +$/, "");
        flush();
        out.push({ t: "br" });
        i += br[0].length;
        while (text[i] === " ") i++;
        continue;
      }
      const auto = /^<((?:https?:\/\/|mailto:)[^\s<>]+)>/i.exec(text.slice(i));
      if (auto) {
        flush();
        out.push({ t: "link", href: auto[1], c: [{ t: "text", v: auto[1] }] });
        i += auto[0].length;
        continue;
      }
    }
    if ((ch === "h" || ch === "H") && !/[A-Za-z0-9]/.test(prev)) {
      // CJK text often follows a URL without a space; stop the URL there.
      const bare = /^https?:\/\/[^\s<>"'`　-〿＀-￯\p{Script=Han}]+/iu.exec(
        text.slice(i),
      );
      if (bare) {
        let url = bare[0];
        // Keep a closing ")" that balances an opening one inside the URL.
        const tail = URL_TAIL.exec(url);
        if (tail) {
          let cut = tail[0];
          if (
            cut.startsWith(")") &&
            (url.match(/\(/g)?.length ?? 0) >= (url.match(/\)/g)?.length ?? 0)
          )
            cut = cut.slice(1);
          url = url.slice(0, url.length - cut.length);
        }
        flush();
        out.push({ t: "link", href: url, c: [{ t: "text", v: url }] });
        i += url.length;
        continue;
      }
    }
    if (ch === "~" && text[i + 1] === "~" && !/\s/.test(text[i + 2] ?? " ")) {
      const end = closing(text, i + 2, "~~");
      if (end > 0) {
        flush();
        out.push({ t: "del", c: parseInline(text.slice(i + 2, end)) });
        i = end + 2;
        continue;
      }
    }
    if (ch === "*" || ch === "_") {
      const double = text[i + 1] === ch;
      const marker = double ? ch + ch : ch;
      const after = text[i + marker.length] ?? " ";
      const leftOk = !/\s/.test(after) && !(ch === "_" && WORD.test(prev));
      if (leftOk) {
        const end = closing(text, i + marker.length, marker);
        if (end > i + marker.length) {
          flush();
          out.push({
            t: double ? "strong" : "em",
            c: parseInline(text.slice(i + marker.length, end)),
          });
          i = end + marker.length;
          continue;
        }
      }
      buffer += marker;
      i += marker.length;
      continue;
    }
    buffer += ch;
    i++;
  }
  flush();
  return out;
}

/** Only these link targets become clickable; everything else stays text. */
export function safeHref(href: string) {
  const value = href.trim();
  return /^(https?:\/\/|mailto:)/i.test(value) ? value : null;
}

/** Inline images are shown only for embedded raster data the page's CSP allows. */
export function embeddedImage(src: string) {
  return /^data:image\/(png|jpe?g|gif|webp);base64,[a-z0-9+/=\s]+$/i.test(
    src.trim(),
  )
    ? src.trim()
    : null;
}
